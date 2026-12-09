import express from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { requireRoles, ROLES } from '../../../../core/auth/guards.js';
import { verifyAccessToken } from '../../../../core/auth/token.js';
import { loadAdmin, need } from '../../../../core/identity/adminGuard.js';
import { recordAudit } from '../../../../core/audit/audit.js';
import { CmsPage, LandingSettings, ShowcaseItem } from '../../../../core/content/cms.models.js';
import { sanitizeHtml } from '../../../../core/content/sanitizeHtml.js';
import { multipartBody } from '../../../../core/files/multipart.js';
import { fileStorage } from '../../../../core/files/storage.js';
import { FoodRestaurant } from '../restaurants/restaurant.model.js';
import { loadCoverage } from '../restaurants/coverage.js';
import { readConfig, writeConfig } from '../admin/adminConfig.model.js';
import { ok, parse, oid, isId, qs, pageOf } from '../admin/lib/kit.js';

const text = (max = 200) => z.string().trim().max(max);
const link = z.string().trim().max(500).refine((v) => v === '' || /^(https?:\/\/|\/|app:|mailto:|tel:)/i.test(v), 'Must be a link starting with http(s)://, / , app:, mailto: or tel:');
const PAGE_KEY = /^[a-z][a-z0-9_]{1,50}$/;
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

/** Clean every string inside structured page data (FAQs, feature lists), and bound its size and depth. */
const cleanData = (v, depth = 0) => {
    if (depth > 6) throw ApiError.badRequest('That content is nested too deeply');
    if (typeof v === 'string') return sanitizeHtml(v).slice(0, 20_000);
    if (Array.isArray(v)) return v.slice(0, 200).map((x) => cleanData(x, depth + 1));
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).slice(0, 100).filter(([k]) => !k.startsWith('$') && !k.includes('.') && k !== '__proto__').map(([k, x]) => [k, cleanData(x, depth + 1)]));
    return v;
};

const pageView = (p, key) => ({ ...(p?.data || {}), key, title: p?.title || '', content: p?.content || '', updatedAt: p?.updatedAt || null });

/**
 * Optional admin: a request with a valid admin token gets `req.admin`; anyone else carries on as a visitor. Lets one URL
 * serve the public (live items only) and the panel (everything) without the visitor path ever touching admin data.
 */
const optionalAdmin = (auth) => (req, res, next) => {
    const header = req.headers.authorization || '';
    if (!header.startsWith('Bearer ')) return next();
    let decoded;
    try { decoded = verifyAccessToken(header.slice(7).trim()); } catch { return next(); }
    if (!['ADMIN', 'SUPER_ADMIN'].includes(String(decoded.role).toUpperCase())) return next();
    return auth.authenticate(req, res, (err) => (err ? next() : loadAdmin(req, res, () => next())));
};

/** CMS pages for the admin panel: `/food/admin/pages-social-media/:key` (GET, PUT). */
export const createCmsAdminRouter = () => {
    const r = express.Router();
    const keyOf = (req) => {
        const k = String(req.params.key || '').toLowerCase().replace(/-/g, '_');
        if (!PAGE_KEY.test(k)) throw ApiError.badRequest('Unknown page');
        return k;
    };
    r.get('/pages-social-media/:key', need('cms'), asyncHandler(async (req, res) => {
        const key = keyOf(req);
        ok(res, pageView(await CmsPage.findOne({ key }).lean(), key));
    }));
    r.put('/pages-social-media/:key', need('cms', 'write'), asyncHandler(async (req, res) => {
        const key = keyOf(req);
        const body = parse(z.object({ title: text(200).optional(), content: z.string().max(300_000).optional() }).passthrough(), req.body);
        const { title, content, key: _k, updatedAt: _u, ...rest } = body;
        const before = await CmsPage.findOne({ key }).lean();
        const set = { updatedBy: req.admin.id };
        if (title !== undefined) set.title = title;
        if (content !== undefined) set.content = sanitizeHtml(content);
        if (Object.keys(rest).length) {
            const data = cleanData(rest);
            if (JSON.stringify(data).length > 200_000) throw ApiError.badRequest('That page is too large');
            set.data = { ...(before?.data || {}), ...data };
        }
        const page = await CmsPage.findOneAndUpdate({ key }, { $set: set, $setOnInsert: { key } }, { upsert: true, new: true, runValidators: true }).lean();
        await recordAudit(req, 'cms.page_update', { entity: 'cms_page', entityId: key, meta: { fields: Object.keys(set).filter((k) => k !== 'updatedBy'), contentLength: page.content.length } });
        ok(res, pageView(page, key), 'Page saved');
    }));
    return r;
};

const settingsBody = z.object({
    video_url: link, logo_url: link, hero_title: text(200), hero_description: text(1000), hero_image_url: link, why_us_image_url: link,
    social_links: z.object({ facebook: link, twitter: link, instagram: link, linkedin: link, youtube: link }).partial(),
    contact_email: text(254).email().or(z.literal('')), contact_phone: text(30), contact_address: text(300),
    contact_location: z.object({ lat: z.coerce.number().finite().min(-90).max(90).nullable(), lng: z.coerce.number().finite().min(-180).max(180).nullable() }).partial(),
    play_store_url: link, app_store_url: link, ninetyNineStoreMaxPrice: z.coerce.number().int().min(1).max(10000),
    ninetyNineStoreName: text(60).min(2), ninetyNineStoreBanner: link, ninetyNineStoreDescription: text(300), ninetyNineStoreActive: z.boolean(),
    faqs: z.array(z.object({ question: text(300).min(1), answer: text(3000).min(1) })).max(100),
    pages: z.object({ about_us: z.string().max(100_000), careers: z.string().max(100_000), newsroom: z.string().max(100_000), terms_conditions: z.string().max(100_000), privacy_policy: z.string().max(100_000), refund_policy: z.string().max(100_000), cancellation_policy: z.string().max(100_000) }).partial(),
}).partial();

const flatten = (obj, prefix = '') => Object.entries(obj).flatMap(([k, v]) => (v && typeof v === 'object' && !Array.isArray(v) ? flatten(v, `${prefix}${k}.`) : [[`${prefix}${k}`, v]]));

/** Landing page content. Public read (`/common/landing-page/settings`); admin read/write (`/admin/landing-page/settings`). */
export const createLandingMounts = ({ auth }) => {
    const guard = [auth.authenticate, requireRoles(ROLES.ADMIN), loadAdmin];

    const publicRouter = express.Router();
    publicRouter.get('/settings', asyncHandler(async (_req, res) => {
        const doc = await LandingSettings.findById('landing').select('-updatedBy -_id').lean();
        res.setHeader('Cache-Control', 'public, max-age=60');
        ok(res, doc || {});
    }));

    const foodLandingPublic = express.Router();
    // The customer home reads its section heading and the admin's recommended restaurants from here too.
    foodLandingPublic.get('/public', asyncHandler(async (_req, res) => {
        const [doc, hero] = await Promise.all([LandingSettings.findById('landing').select('ninetyNineStoreMaxPrice ninetyNineStoreName ninetyNineStoreBanner ninetyNineStoreDescription ninetyNineStoreActive').lean(), readConfig('landing_hero', {})]);
        const ids = (Array.isArray(hero.recommendedRestaurantIds) ? hero.recommendedRestaurantIds : []).filter(isId);
        const found = ids.length ? await FoodRestaurant.find({ _id: { $in: ids }, status: 'approved', deletedAt: null })
            .select('restaurantName area city profileImage coverImages menuImages rating cuisines pureVegRestaurant').lean() : [];
        const by = new Map(found.map((r) => [String(r._id), r]));
        res.setHeader('Cache-Control', 'public, max-age=30');
        ok(res, {
            ninetyNineStoreMaxPrice: doc?.ninetyNineStoreMaxPrice || 99,
            ninetyNineStore: { name: doc?.ninetyNineStoreName || '99 Store', banner: doc?.ninetyNineStoreBanner || '', description: doc?.ninetyNineStoreDescription || '', active: doc?.ninetyNineStoreActive !== false, maxPrice: doc?.ninetyNineStoreMaxPrice || 99 },
            exploreMoreHeading: hero.exploreMoreHeading || '',
            recommendedRestaurantIds: ids.filter((id) => by.has(id)),
            recommendedRestaurants: ids.map((id) => by.get(id)).filter(Boolean),
        });
    }));

    const adminRouter = express.Router();
    adminRouter.get('/settings', need('cms'), asyncHandler(async (_req, res) => ok(res, (await LandingSettings.findById('landing').select('-_id').lean()) || {})));
    adminRouter.patch('/settings', need('cms', 'write'), asyncHandler(async (req, res) => {
        const b = parse(settingsBody, req.body);
        const set = {};
        for (const [path, v] of flatten(b)) set[path] = path.startsWith('pages.') ? sanitizeHtml(v) : v;
        if (!Object.keys(set).length) throw ApiError.badRequest('Nothing to update');
        set.updatedBy = req.admin.id;
        const doc = await LandingSettings.findOneAndUpdate({ _id: 'landing' }, { $set: set }, { upsert: true, new: true, setDefaultsOnInsert: true, runValidators: true }).select('-_id').lean();
        await recordAudit(req, 'cms.landing_update', { entity: 'cms', entityId: 'landing', meta: { fields: Object.keys(set).filter((k) => k !== 'updatedBy') } });
        ok(res, doc, 'Landing page updated');
    }));

    const pagesRouter = express.Router(); // /food/pages/:key (public)
    pagesRouter.get('/:key', asyncHandler(async (req, res) => {
        const key = String(req.params.key).toLowerCase().replace(/-/g, '_');
        if (!PAGE_KEY.test(key)) throw ApiError.notFound('Page not found');
        const p = await CmsPage.findOne({ key }).lean();
        if (!p) throw ApiError.notFound('Page not found');
        res.setHeader('Cache-Control', 'public, max-age=60');
        ok(res, pageView(p, key));
    }));

    // ------------------------------------------------------------------------------------------ showcase items
    const showcase = express.Router();
    showcase.use(optionalAdmin(auth));
    const adminOnly = (action = 'write') => [(req, _res, next) => (req.admin ? next() : next(ApiError.unauthorized('Admin sign-in required'))), need('cms', action)];

    const view = (x) => ({ ...x, id: String(x._id), image: x.imageUrl, imageUrl: x.imageUrl, link: x.ctaLink });
    const liveFilter = (req, section) => {
        const f = { section };
        if (req.admin) return f;
        const now = new Date();
        f.isActive = true;
        f.$and = [{ $or: [{ startDate: null }, { startDate: { $lte: now } }] }, { $or: [{ endDate: null }, { endDate: { $gte: now } }] }];
        const zone = qs(req.query, 'zoneId', 24);
        if (isId(zone)) f.$and.push({ $or: [{ zoneId: null }, { zoneId: new mongoose.Types.ObjectId(zone) }] });
        return f;
    };
    const itemBody = z.object({
        title: text(120).optional(), label: text(120).optional(), imageUrl: z.string().trim().max(500).optional(), ctaLink: link.optional(), link: link.optional(), ctaText: text(60).optional(), module: text(30).optional(),
        serviceId: z.string().refine(isId).nullable().optional().or(z.literal('').transform(() => null)),
        zoneId: z.string().refine(isId).nullable().optional().or(z.literal('').transform(() => null)), startDate: z.coerce.date().nullable().optional().or(z.literal('').transform(() => null)), endDate: z.coerce.date().nullable().optional().or(z.literal('').transform(() => null)),
        order: z.coerce.number().int().min(0).max(100000).optional(),
        isActive: z.union([z.boolean(), z.enum(['true', 'false']).transform((v) => v === 'true')]).optional(),
        // the words on a home banner (see ShowcaseItem): multipart sends everything as text, so the checkbox may arrive as 'true'/'false'
        badge: text(30).optional(),
        textPosition: z.enum(['top-left', 'top-center', 'top-right', 'center-left', 'center', 'center-right', 'bottom-left', 'bottom-center', 'bottom-right']).optional(),
        textColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
        accentColor: z.string().regex(/^(#[0-9a-fA-F]{6})?$/).optional(),
        overlay: z.enum(['none', 'dark', 'gradient', 'light']).optional(),
        showCountdown: z.union([z.boolean(), z.enum(['true', 'false']).transform((v) => v === 'true')]).optional(),
    });
    /** Body + at most one image: multipart (the panel's forms) or JSON with an `imageUrl`. */
    const readItem = async (req) => {
        const b = parse(itemBody, req.body);
        const file = (req.files || [])[0];
        if (file) b.imageUrl = (await fileStorage.put({ buffer: file.buffer, folder: 'showcase', visibility: 'public', allow: IMAGE_TYPES })).url;
        if (b.link !== undefined && b.ctaLink === undefined) b.ctaLink = b.link;
        delete b.link;
        if (b.serviceId && !b.ctaLink) b.ctaLink = `/services/${b.serviceId}`;
        if (!b.serviceId && b.ctaLink) {
            const m = /^\/services\/([a-f\d]{24})$/i.exec(b.ctaLink);
            if (m) b.serviceId = m[1];
        }
        if (b.startDate && b.endDate && b.endDate <= b.startDate) throw ApiError.badRequest('The end date must be after the start date');
        if (b.imageUrl && !/^(https?:\/\/|\/)/i.test(b.imageUrl)) throw ApiError.badRequest('The image must be an uploaded file or a link');
        return b;
    };
    const mp = multipartBody({ maxFileBytes: 3 * 1024 * 1024, maxFiles: 10 });

    const mountSection = (path, section, listKey, { needImage = true } = {}) => {
        showcase.get(path || '/', asyncHandler(async (req, res) => {
            const { page, limit, skip } = pageOf(req.query, { def: 200, max: 500 });
            const rows = await ShowcaseItem.find(liveFilter(req, section)).sort({ order: 1, createdAt: -1 }).skip(skip).limit(limit).lean();
            const list = rows.map(view);
            ok(res, { [listKey]: list, page, limit }, 'OK', 200, { [listKey]: list });
        }));
        showcase.post(path || '/', ...adminOnly(), mp, asyncHandler(async (req, res) => {
            const b = await readItem(req);
            if (needImage && !b.imageUrl) throw ApiError.badRequest('Add a picture');
            const count = await ShowcaseItem.countDocuments({ section });
            const item = await ShowcaseItem.create({ ...b, section, order: b.order ?? count });
            await recordAudit(req, `cms.${section}_create`, { entity: 'showcase_item', entityId: item._id, after: { title: item.title || item.label } });
            ok(res, { item: view(item.toObject()), banner: view(item.toObject()), category: view(item.toObject()) }, 'Created', 201);
        }));
        showcase.patch(`${path}/:id/status`, ...adminOnly(), asyncHandler(async (req, res) => {
            const id = oid(req.params.id);
            const wanted = typeof req.body?.isActive === 'boolean' ? req.body.isActive : null;
            const item = await ShowcaseItem.findOneAndUpdate({ _id: id, section }, wanted === null ? [{ $set: { isActive: { $not: ['$isActive'] } } }] : { $set: { isActive: wanted } }, { new: true }).lean();
            if (!item) throw ApiError.notFound('Item not found');
            await recordAudit(req, `cms.${section}_status`, { entity: 'showcase_item', entityId: id, after: { isActive: item.isActive } });
            ok(res, { item: view(item) }, item.isActive ? 'Activated' : 'Deactivated');
        }));
        showcase.patch(`${path}/:id/order`, ...adminOnly(), asyncHandler(async (req, res) => {
            const { order } = parse(z.object({ order: z.coerce.number().int().min(0).max(100000) }), req.body);
            const item = await ShowcaseItem.findOneAndUpdate({ _id: oid(req.params.id), section }, { $set: { order } }, { new: true }).lean();
            if (!item) throw ApiError.notFound('Item not found');
            ok(res, { item: view(item) }, 'Order saved');
        }));
        showcase.patch(`${path}/:id`, ...adminOnly(), mp, asyncHandler(async (req, res) => {
            const id = oid(req.params.id);
            const b = await readItem(req);
            if (!Object.keys(b).length) throw ApiError.badRequest('Nothing to update');
            const item = await ShowcaseItem.findOneAndUpdate({ _id: id, section }, { $set: b }, { new: true, runValidators: true }).lean();
            if (!item) throw ApiError.notFound('Item not found');
            await recordAudit(req, `cms.${section}_update`, { entity: 'showcase_item', entityId: id, after: { ...b } });
            ok(res, { item: view(item) }, 'Updated');
        }));
        showcase.delete(`${path}/:id`, ...adminOnly(), asyncHandler(async (req, res) => {
            const id = oid(req.params.id);
            const item = await ShowcaseItem.findOneAndDelete({ _id: id, section }).lean();
            if (!item) throw ApiError.notFound('Item not found');
            await recordAudit(req, `cms.${section}_delete`, { entity: 'showcase_item', entityId: id, before: { title: item.title || item.label } });
            ok(res, null, 'Deleted');
        }));
    };

    // The landing-page settings come first: `/landing/settings` must not be read as `/:id`.
    const heroSettings = asyncHandler(async (req, res) => {
        if (req.method === 'GET') return ok(res, { settings: { exploreMoreHeading: '', recommendedRestaurantIds: [], ...(await readConfig('landing_hero', {})) } });
        if (!req.admin) throw ApiError.unauthorized('Admin sign-in required');
        const b = parse(z.object({ exploreMoreHeading: text(120).optional(), recommendedRestaurantIds: z.array(z.string().refine(isId)).max(100).optional() }), req.body);
        if (b.recommendedRestaurantIds?.length && (await FoodRestaurant.countDocuments({ _id: { $in: b.recommendedRestaurantIds }, status: 'approved' })) !== new Set(b.recommendedRestaurantIds).size) throw ApiError.badRequest('Every recommended restaurant must be an approved restaurant');
        const saved = await writeConfig('landing_hero', { ...(await readConfig('landing_hero', {})), ...b }, req.admin.id);
        await recordAudit(req, 'cms.landing_hero', { entity: 'cms', entityId: 'landing-hero', after: { heading: b.exploreMoreHeading, recommended: b.recommendedRestaurantIds?.length } });
        return ok(res, { settings: saved.value }, 'Saved');
    });
    const heroRouter = express.Router();
    heroRouter.use(optionalAdmin(auth));
    heroRouter.get('/landing/settings', heroSettings);
    heroRouter.patch('/landing/settings', (req, _res, next) => (req.admin ? next() : next(ApiError.unauthorized('Admin sign-in required'))), need('cms', 'write'), heroSettings);
    showcase.get('/landing/settings', heroSettings);
    showcase.patch('/landing/settings', ...adminOnly(), heroSettings);

    // Several pictures at once (the panel's multi-upload): one item per picture.
    const mountMultiple = (path, section) => showcase.post(`${path}/multiple`, ...adminOnly(), mp, asyncHandler(async (req, res) => {
        const files = req.files || [];
        if (!files.length) throw ApiError.badRequest('Add at least one picture');
        const base = await readItem({ ...req, files: [] });
        const banners = [];
        for (const f of files) {
            const url = (await fileStorage.put({ buffer: f.buffer, folder: 'showcase', visibility: 'public', allow: IMAGE_TYPES })).url;
            const item = await ShowcaseItem.create({ ...base, imageUrl: url, section, order: base.order ?? await ShowcaseItem.countDocuments({ section }) });
            banners.push(view(item.toObject()));
        }
        await recordAudit(req, `cms.${section}_create`, { entity: 'showcase_item', meta: { count: banners.length } });
        ok(res, { banners, results: banners.map((banner) => ({ banner })) }, 'Created', 201);
    }));
    mountMultiple('/under-250', 'under-250');
    mountMultiple('/dining', 'dining');
    mountSection('/under-250', 'under-250', 'banners');
    mountSection('/dining', 'dining', 'banners');
    // The customer app's dining page reads the same list as a guest.
    showcase.get('/dining/public', asyncHandler(async (req, res) => {
        const rows = await ShowcaseItem.find(liveFilter({ query: req.query }, 'dining')).sort({ order: 1, createdAt: -1 }).limit(50).lean();
        ok(res, { banners: rows.map(view) });
    }));

    // ------------------------------------------------------------------------------------------ the customer app's reads
    // Guest reads with the `/public` names the apps call. Always the LIVE list (active, inside its dates, the visitor's
    // zone or every zone), even when an admin token rides along: the app must show exactly what customers see.
    const guest = (req) => ({ query: req.query });
    const moduleFilter = (req) => {
        const m = qs(req.query, 'module', 30).toLowerCase();
        // Items saved before the module field existed belong to food.
        return !m || m === 'food' ? { $or: [{ module: 'food' }, { module: { $exists: false } }, { module: null }, { module: '' }] } : { module: m };
    };
    const live = (req, section, extra = {}) => {
        const f = liveFilter(guest(req), section);
        f.$and = [...(f.$and || []), extra];
        return ShowcaseItem.find(f).sort({ order: 1, createdAt: -1 }).limit(100).lean();
    };
    const PUBLIC_RESTAURANT = '_id restaurantName area city rating cuisines profileImage coverImages menuImages pureVegRestaurant offer estimatedDeliveryTime location zoneId';
    const isVideo = (url) => /\.(mp4|webm|mov|m3u8)(\?|$)/i.test(String(url || ''));

    // Home slider. Each banner carries the restaurants it links to, for the click-through.
    // Zone-wise: the app sends the customer's point (?lat&lng); the zone it falls in picks the banners (that zone's + the ones for every zone).
    // A customer whose point is in no zone, or who has none yet, sees only the every-zone banners, never another zone's.
    showcase.get('/public', asyncHandler(async (req, res) => {
        const lat = Number(req.query.lat); const lng = Number(req.query.lng);
        const point = req.query.lat != null && req.query.lng != null && Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
        const zoneId = isId(qs(req.query, 'zoneId', 24)) ? qs(req.query, 'zoneId', 24) : (await loadCoverage(point)).zoneId;
        const scoped = { query: { ...req.query, zoneId: zoneId || undefined } };
        const rows = await live(scoped, 'banner', zoneId ? moduleFilter(scoped) : { $and: [moduleFilter(scoped), { zoneId: null }] });
        const ids = [...new Set(rows.flatMap((x) => (x.linkedRestaurantIds || []).map(String)))];
        const rs = ids.length ? await FoodRestaurant.find({ _id: { $in: ids }, status: 'approved', deletedAt: null }).select(PUBLIC_RESTAURANT).lean() : [];
        const by = new Map(rs.map((r) => [String(r._id), r]));
        // A banner that points to restaurants is for the places those restaurants deliver: a customer in a zone sees it only if one of them is in that zone.
        const here = (x) => !zoneId || !(x.linkedRestaurantIds || []).length || (x.linkedRestaurantIds || []).some((id) => { const r = by.get(String(id)); return r && (!r.zoneId || String(r.zoneId) === String(zoneId)); });
        const banners = rows.filter((x) => !isVideo(x.imageUrl) && here(x)).map((x) => ({ ...view(x), module: x.module || 'food', linkedRestaurants: (x.linkedRestaurantIds || []).map((id) => by.get(String(id))).filter(Boolean) }));
        res.setHeader('Cache-Control', 'public, max-age=30');
        ok(res, { banners });
    }));
    // The video behind the home header: home banners whose file is a video. None means the app shows its images.
    showcase.get('/home-header-video/public', asyncHandler(async (req, res) => {
        const rows = (await live(req, 'banner', moduleFilter(req))).filter((x) => isVideo(x.imageUrl));
        const videos = rows.map((x) => ({ _id: String(x._id), gifUrl: x.imageUrl, sourceUrl: x.imageUrl }));
        res.setHeader('Cache-Control', 'public, max-age=30');
        ok(res, { videos, video: videos[0] || null }, 'Home header videos');
    }));
    for (const [path, section] of [['/under-250/public', 'under-250'], ['/home-promotion/public', 'home-promotion']]) {
        showcase.get(path, asyncHandler(async (req, res) => {
            const rows = await live(req, section);
            res.setHeader('Cache-Control', 'public, max-age=30');
            ok(res, { banners: rows.map(view) });
        }));
    }
    // Gourmet as the customer sees it: the featured restaurants themselves, in the admin's order, approved ones only.
    showcase.get('/gourmet/public', asyncHandler(async (req, res) => {
        const rows = await live(req, 'gourmet');
        const rs = await FoodRestaurant.find({ _id: { $in: rows.map((x) => x.restaurantId).filter(Boolean) }, status: 'approved', deletedAt: null }).select(PUBLIC_RESTAURANT).lean();
        const by = new Map(rs.map((r) => [String(r._id), r]));
        const restaurants = rows.map((x) => {
            const r = by.get(String(x.restaurantId));
            return r ? { ...r, _id: String(r._id), id: String(r._id), restaurantId: String(r._id), name: r.restaurantName, priority: x.order ?? 0 } : null;
        }).filter(Boolean);
        res.setHeader('Cache-Control', 'public, max-age=30');
        ok(res, { restaurants });
    }));
    // Explore icons on the home screen are the "Explore more" items the admin manages.
    const exploreIcons = express.Router();
    exploreIcons.get('/public', asyncHandler(async (req, res) => {
        const rows = await live(req, 'explore-more');
        res.setHeader('Cache-Control', 'public, max-age=30');
        ok(res, { items: rows.map((x) => ({ ...view(x), label: x.label || x.title, name: x.label || x.title, iconUrl: x.imageUrl, order: x.order ?? 0 })) }, 'Explore icons fetched');
    }));

    // Gourmet: restaurants the admin features. Each entry points at an approved restaurant and carries its own order and switch.
    const gourmetView = (x, r) => ({
        ...x, id: String(x._id),
        restaurant: r ? { _id: String(r._id), id: String(r._id), name: r.restaurantName, rating: r.rating || 0, profileImage: typeof r.profileImage === 'string' ? { url: r.profileImage } : r.profileImage, coverImages: r.coverImages || [], menuImages: r.menuImages || [] } : null,
    });
    showcase.get('/gourmet', asyncHandler(async (req, res) => {
        const rows = await ShowcaseItem.find(liveFilter(req, 'gourmet')).sort({ order: 1, createdAt: -1 }).limit(200).lean();
        const rs = await FoodRestaurant.find({ _id: { $in: rows.map((x) => x.restaurantId).filter(Boolean) } }).select('restaurantName rating profileImage coverImages menuImages').lean();
        const by = new Map(rs.map((x) => [String(x._id), x]));
        ok(res, { restaurants: rows.map((x) => gourmetView(x, by.get(String(x.restaurantId)))) });
    }));
    showcase.post('/gourmet', ...adminOnly(), asyncHandler(async (req, res) => {
        const { restaurantId } = parse(z.object({ restaurantId: z.string().refine(isId, 'Pick a restaurant') }), req.body);
        const rest = await FoodRestaurant.findOne({ _id: restaurantId, status: 'approved', deletedAt: null }).select('restaurantName rating profileImage coverImages menuImages').lean();
        if (!rest) throw ApiError.badRequest('Only an approved restaurant can be featured');
        if (await ShowcaseItem.exists({ section: 'gourmet', restaurantId })) throw ApiError.conflict('This restaurant is already in Gourmet');
        const item = await ShowcaseItem.create({ section: 'gourmet', restaurantId, title: rest.restaurantName, order: await ShowcaseItem.countDocuments({ section: 'gourmet' }) });
        await recordAudit(req, 'cms.gourmet_create', { entity: 'showcase_item', entityId: item._id, after: { restaurantId } });
        ok(res, { item: gourmetView(item.toObject(), rest), restaurant: gourmetView(item.toObject(), rest) }, 'Created', 201);
    }));
    showcase.patch('/gourmet/:id/status', ...adminOnly(), asyncHandler(async (req, res) => {
        const wanted = typeof req.body?.isActive === 'boolean' ? req.body.isActive : null;
        const item = await ShowcaseItem.findOneAndUpdate({ _id: oid(req.params.id), section: 'gourmet' }, wanted === null ? [{ $set: { isActive: { $not: ['$isActive'] } } }] : { $set: { isActive: wanted } }, { new: true }).lean();
        if (!item) throw ApiError.notFound('Entry not found');
        await recordAudit(req, 'cms.gourmet_status', { entity: 'showcase_item', entityId: item._id, after: { isActive: item.isActive } });
        ok(res, { item: gourmetView(item, null) }, item.isActive ? 'Activated' : 'Deactivated');
    }));
    showcase.patch('/gourmet/:id/order', ...adminOnly(), asyncHandler(async (req, res) => {
        const { order } = parse(z.object({ order: z.coerce.number().int().min(0).max(100000) }), req.body);
        const item = await ShowcaseItem.findOneAndUpdate({ _id: oid(req.params.id), section: 'gourmet' }, { $set: { order } }, { new: true }).lean();
        if (!item) throw ApiError.notFound('Entry not found');
        ok(res, { item: gourmetView(item, null) }, 'Order saved');
    }));
    showcase.delete('/gourmet/:id', ...adminOnly(), asyncHandler(async (req, res) => {
        const item = await ShowcaseItem.findOneAndDelete({ _id: oid(req.params.id), section: 'gourmet' }).lean();
        if (!item) throw ApiError.notFound('Entry not found');
        await recordAudit(req, 'cms.gourmet_delete', { entity: 'showcase_item', entityId: item._id, before: { restaurantId: item.restaurantId } });
        ok(res, null, 'Deleted');
    }));

    mountSection('/landing/categories', 'landing-category', 'categories');
    mountSection('/landing/explore-more', 'explore-more', 'items');
    mountSection('/home-promotion', 'home-promotion', 'banners');

    showcase.post('/multiple', ...adminOnly(), mp, asyncHandler(async (req, res) => {
        const files = req.files || [];
        if (!files.length) throw ApiError.badRequest('Add at least one picture');
        const base = await readItem({ ...req, files: [] });
        const results = [];
        for (const f of files) {
            const url = (await fileStorage.put({ buffer: f.buffer, folder: 'showcase', visibility: 'public', allow: IMAGE_TYPES })).url;
            const item = await ShowcaseItem.create({ ...base, imageUrl: url, section: 'banner', order: await ShowcaseItem.countDocuments({ section: 'banner' }) });
            results.push({ banner: view(item.toObject()) });
        }
        await recordAudit(req, 'cms.banner_create', { entity: 'showcase_item', meta: { count: results.length } });
        ok(res, { results }, 'Created', 201);
    }));
    showcase.patch('/:id/link-restaurants', ...adminOnly(), asyncHandler(async (req, res) => {
        const { restaurantIds } = parse(z.object({ restaurantIds: z.array(z.string().refine(isId)).max(200) }), req.body);
        const ids = restaurantIds.map((x) => new mongoose.Types.ObjectId(x));
        if (ids.length && (await FoodRestaurant.countDocuments({ _id: { $in: ids } })) !== new Set(restaurantIds).size) throw ApiError.badRequest('One or more restaurants do not exist');
        const item = await ShowcaseItem.findOneAndUpdate({ _id: oid(req.params.id), section: 'banner' }, { $set: { linkedRestaurantIds: ids } }, { new: true }).lean();
        if (!item) throw ApiError.notFound('Banner not found');
        await recordAudit(req, 'cms.banner_link', { entity: 'showcase_item', entityId: item._id, after: { restaurants: ids.length } });
        ok(res, { banner: view(item) }, 'Linked');
    }));
    mountSection('', 'banner', 'banners');
    // Banners: `/` paths above use '' + '/:id...' so ids never clash with the fixed paths registered first.

    return {
        guard,
        mounts: [
            { path: '/v1/common/landing-page', handlers: [publicRouter] },
            { path: '/v1/food/landing/settings', handlers: [foodLandingPublic] },
            { path: '/v1/admin/landing-page', handlers: [...guard, adminRouter] },
            { path: '/v1/food/pages', handlers: [pagesRouter] },
            { path: '/v1/food/showcase-items', handlers: [showcase] },
            // The old path of the same router (the apps used it before the ad-blocker-safe name): same reads and writes.
            { path: '/v1/food/hero-banners', handlers: [heroRouter, showcase] },
            { path: '/v1/food/explore-icons', handlers: [exploreIcons] },
        ],
    };
};
