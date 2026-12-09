import express from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../../../../platform/http/asyncHandler.js';
import { ApiError } from '../../../../../platform/errors/ApiError.js';
import { recordAudit } from '../../../../../core/audit/audit.js';
import { ok, parse, isId, oid, qs, pageOf, paginatorOf, withId, adminChain, needAny, flag, idList } from '../../catalog/lib.js';
import { settingsService } from '../../settings/settings.service.js';
import { Banner } from './promo.models.js';
import { parseDay } from './promo.rules.js';

/**
 * Banners: `/admin/banners` for the panel (`taxi_promotions` or `taxi_cms`) and a public read the apps use (`/banners`: active,
 * inside its schedule, for the place and audience asked). The image arrives as an uploaded URL or an inline image the server stores
 * (settings upload, 5 MB max); a `javascript:` or any other odd link is refused, links are https only.
 */
const resources = ['taxi_promotions', 'taxi_cms'];
const read = needAny(resources, 'read');
const write = needAny(resources, 'write');

const httpsUrl = z.string().trim().max(500).refine((u) => u === '' || /^https:\/\/[^\s<>"']+$/i.test(u), 'Links must start with https://');
const mediaRef = z.string().trim().max(2_800_000);
const body = z.object({
    title: z.string().trim().max(100).optional(), image: mediaRef.optional(), image_url: mediaRef.optional(), use_url: flag.optional(),
    link_type: z.enum(['external_link', 'deep_link']).optional(), external_link: httpsUrl.optional(), redirect_url: httpsUrl.optional(),
    deep_link: z.string().trim().max(200).regex(/^[a-z0-9_:/\-?=&.#%]*$/i, 'Invalid deep link').optional(),
    service_location_ids: idList.optional(), audience: z.enum(['users', 'drivers', 'all']).optional(),
    from: z.string().trim().max(40).optional(), to: z.string().trim().max(40).optional(), sort_order: z.coerce.number().int().min(0).max(100000).optional(), active: flag.optional(),
}).passthrough();

/** The image to store: an uploaded URL/path, or an inline image that the server stores and replaces with its URL. */
const imageOf = async (b, { required }) => {
    const raw = b.use_url === true ? (b.image_url || b.image) : (b.image || b.image_url);
    if (!raw) { if (required) throw ApiError.badRequest('Upload a banner image'); return undefined; }
    if (raw.startsWith('data:')) return settingsService.inlineToUrl(raw, 'taxi-banners');
    if (!/^(https:\/\/|\/)[^\s<>"']+$/i.test(raw)) throw ApiError.badRequest('The image must be an uploaded file or an https:// link');
    return raw;
};

const view = (b) => withId({ ...b, from: b.from_date || null, to: b.to_date || null });

const toDoc = async (b, { required }) => {
    const doc = {};
    for (const k of ['title', 'link_type', 'external_link', 'redirect_url', 'deep_link', 'audience', 'sort_order', 'active']) if (b[k] !== undefined) doc[k] = b[k];
    const image = await imageOf(b, { required }); if (image !== undefined) doc.image = image;
    if (b.service_location_ids !== undefined) doc.service_location_ids = [...new Set(b.service_location_ids)].map((i) => oid(i));
    if (b.from !== undefined) { doc.from_date = b.from ? parseDay(b.from, 'from') : null; if (b.from && !doc.from_date) throw ApiError.badRequest('from: not a valid date'); }
    if (b.to !== undefined) { doc.to_date = b.to ? parseDay(b.to, 'to') : null; if (b.to && !doc.to_date) throw ApiError.badRequest('to: not a valid date'); }
    if (doc.from_date && doc.to_date && doc.to_date < doc.from_date) throw ApiError.badRequest('The end date cannot be before the start date');
    if (required && !doc.title) doc.title = 'Banner';
    return doc;
};

export const createBannerAdminRouter = ({ auth }) => {
    const r = express.Router();
    r.use(adminChain(auth));
    r.get('/', read, asyncHandler(async (req, res) => {
        const { page, limit, skip } = pageOf(req.query, { def: 100, max: 200 });
        const [rows, total] = await Promise.all([Banner.find({}).sort({ sort_order: 1, createdAt: -1 }).skip(skip).limit(limit).lean(), Banner.countDocuments({})]);
        ok(res, { results: rows.map(view), paginator: paginatorOf(total, page, limit) });
    }));
    r.post('/', write, asyncHandler(async (req, res) => {
        const doc = await toDoc(parse(body, req.body), { required: true });
        const created = await Banner.create(doc);
        await recordAudit(req, 'taxi.banner.create', { entity: 'taxi_banner', entityId: created._id, after: { title: created.title, active: created.active } });
        ok(res, view(created.toObject()), 'Banner created successfully', 201);
    }));
    const load = async (req) => { if (!isId(req.params.id)) throw ApiError.notFound('Banner not found'); const b = await Banner.findById(req.params.id).lean(); if (!b) throw ApiError.notFound('Banner not found'); return b; };
    r.patch('/:id', write, asyncHandler(async (req, res) => {
        const cur = await load(req);
        const doc = await toDoc(parse(body.partial(), req.body), { required: false });
        const updated = await Banner.findByIdAndUpdate(cur._id, { $set: doc }, { new: true }).lean();
        await recordAudit(req, 'taxi.banner.update', { entity: 'taxi_banner', entityId: cur._id, before: { active: cur.active }, after: { active: updated.active, fields: Object.keys(doc) } });
        ok(res, view(updated), 'Banner updated successfully');
    }));
    r.delete('/:id', write, asyncHandler(async (req, res) => {
        const cur = await load(req);
        await Banner.deleteOne({ _id: cur._id });
        await recordAudit(req, 'taxi.banner.delete', { entity: 'taxi_banner', entityId: cur._id, before: { title: cur.title } });
        ok(res, null, 'Banner deleted successfully');
    }));
    return r;
};

/** What the apps read: only active banners inside their schedule, never the admin fields. */
export const createBannerPublicRouter = ({ now = Date.now, limiters = {} } = {}) => {
    const r = express.Router();
    if (limiters.apiRateLimiter) r.use(limiters.apiRateLimiter);
    r.get('/', asyncHandler(async (req, res) => {
        const at = new Date(now());
        const loc = qs(req.query, 'service_location_id', 30);
        const aud = qs(req.query, 'audience', 10);
        const and = [
            { active: true }, { $or: [{ from_date: null }, { from_date: { $lte: at } }] }, { $or: [{ to_date: null }, { to_date: { $gte: at } }] },
            { $or: [{ service_location_ids: { $size: 0 } }, ...(isId(loc) ? [{ service_location_ids: oid(loc) }] : [])] },
            ...(aud === 'users' || aud === 'drivers' ? [{ audience: { $in: ['all', aud] } }] : []),
        ];
        const rows = await Banner.find({ $and: and }).sort({ sort_order: 1, createdAt: -1 }).limit(30).lean();
        ok(res, { results: rows.map((b) => ({ id: String(b._id), _id: String(b._id), title: b.title, image: b.image, link_type: b.link_type, external_link: b.external_link, deep_link: b.deep_link, redirect_url: b.redirect_url })) });
    }));
    return r;
};
