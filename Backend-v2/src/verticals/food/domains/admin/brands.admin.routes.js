import express from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { need, zoneScope } from '../../../../core/identity/adminGuard.js';
import { recordAudit } from '../../../../core/audit/audit.js';
import { FoodRestaurant } from '../restaurants/restaurant.model.js';
import { FoodBrand } from '../restaurants/brand.model.js';
import { FoodOrder } from '../../../../engines/commerce/orders/order.model.js';
import { CANCELLED_STATUSES } from '../../../../engines/commerce/orders/orderStatus.js';
import { ok, parse, oid, isId, qs, pageOf, metaOf, searchRe, dateRange } from './lib/kit.js';
import { copyMenu } from './brandMenuCopy.js';

/**
 * Brands and their outlets (admin). A brand groups the restaurants of one business; an outlet is a restaurant with `brandId` (see
 * restaurants/brand.model.js). Everything here is under /v1/food/admin/brands and needs the `restaurants` permission.
 *
 *   GET    /brands                              list, with outlet counts          ?search= &status= &page= &limit=
 *   POST   /brands                              create (optionally with existing restaurants as outlets)
 *   GET    /brands/:id                          the brand, its outlets, and order / revenue totals
 *   PATCH  /brands/:id                          name, logo, owner contact, status
 *   DELETE /brands/:id                          remove (refused while it still has outlets)
 *   POST   /brands/:id/outlets                  attach restaurants   { outlets: [{ restaurantId, outletName? }], move? }
 *   PATCH  /brands/:id/outlets/:rid             rename an outlet     { outletName }
 *   DELETE /brands/:id/outlets/:rid             take an outlet out of the brand (it becomes standalone)
 *   PATCH  /brands/:id/availability             open / close outlets { isAcceptingOrders, restaurantIds? }
 *   PUT    /brands/:id/commission               one commission % on outlets { commissionPercent, restaurantIds? }
 *   POST   /brands/:id/menu-copy                copy one outlet's menu to others { fromRestaurantId, toRestaurantIds, mode }
 *   GET    /brands/:id/report                   per-outlet orders and revenue  ?fromDate= &toDate=
 *
 * A sub-admin limited to some zones sees and changes only the outlets in those zones; changing the BRAND itself (rename, status, delete) is
 * for admins with no zone limit, because it affects outlets they cannot see.
 */
const text = (max = 200) => z.string().trim().max(max);
const phone = text(20).regex(/^[0-9+\-\s()]{6,20}$/, 'Invalid phone number');
const brandFields = {
    name: text(100).min(2), description: text(500), logo: text(500), ownerName: text(100),
    ownerPhone: phone.or(z.literal('')), ownerEmail: text(254).email().or(z.literal('')), status: z.enum(['active', 'inactive']),
};
const patchSchema = z.object(Object.fromEntries(Object.entries(brandFields).map(([k, v]) => [k, v.optional()])));
const createSchema = patchSchema.extend({
    name: brandFields.name,
    outlets: z.array(z.object({ restaurantId: z.string(), outletName: text(100).optional() })).max(200).optional(),
});
const idList = z.array(z.string().refine(isId, 'Invalid restaurant id')).max(500);
const BRAND_KEYS = Object.keys(brandFields);
const pickBrand = (b) => Object.fromEntries(BRAND_KEYS.filter((k) => b[k] !== undefined).map((k) => [k, b[k]]));

export const createBrandsAdminRouter = () => {
    const r = express.Router();
    const limited = (req) => Boolean(zoneScope(req));
    const outletScope = (req, f = {}) => { const z_ = zoneScope(req); return z_ ? { ...f, zoneId: { $in: z_ } } : f; };
    const needWholeBrand = (req) => { if (limited(req)) throw ApiError.forbidden('Your access is limited to some zones, so you cannot change a brand as a whole.'); };

    const load = async (id) => {
        const b = await FoodBrand.findOne({ _id: oid(id, 'brand id'), deletedAt: null }).lean();
        if (!b) throw ApiError.notFound('Brand not found');
        return b;
    };
    const present = (b, extra = {}) => ({ ...b, id: String(b._id), ...extra });
    const outletRow = (o) => ({
        id: String(o._id), name: o.restaurantName, outletName: o.outletName || '', status: o.status, isAcceptingOrders: o.isAcceptingOrders !== false,
        city: o.city || o.location?.city || '', area: o.area || o.location?.area || '', zoneId: o.zoneId ? String(o.zoneId._id || o.zoneId) : null, zone: o.zoneId?.name || o.zoneId?.zoneName || '',
        ownerPhone: o.ownerPhone || '', rating: o.rating || 0, totalRatings: o.totalRatings || 0, commissionPercent: o.commissionPercent ?? null, profileImage: o.profileImage || '',
    });
    const brandName = (name, outletName) => `${name} - ${outletName}`;
    // An update does not run a model's normaliser, so every rename here sets the duplicate-name key itself.
    const norm = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
    const nameSet = (name) => ({ restaurantName: name, restaurantNameNormalized: norm(name) });
    /** The name a restaurant shows customers inside a brand: the brand and its outlet ("Spice Garden - Vijay Nagar"). */
    const displayName = (brand, outletName, fallback) => (outletName ? brandName(brand.name, outletName) : fallback);

    const attach = async (req, brand, outlets, { move = false } = {}) => {
        const ids = [...new Set(outlets.map((o) => o.restaurantId))];
        for (const id of ids) if (!isId(id)) throw ApiError.badRequest('Invalid restaurant id');
        const rows = await FoodRestaurant.find(outletScope(req, { _id: { $in: ids }, deletedAt: null })).select('restaurantName brandId outletName status').lean();
        if (rows.length !== ids.length) throw ApiError.notFound('One of those restaurants was not found (or is outside your zones)');
        const taken = rows.filter((x) => x.brandId && String(x.brandId) !== String(brand._id));
        if (taken.length && !move) throw ApiError.conflict(`${taken.map((x) => x.restaurantName).join(', ')} already belong${taken.length === 1 ? 's' : ''} to another brand. Move them explicitly to change that.`, { code: 'OUTLET_IN_OTHER_BRAND' });
        const nameOf = new Map(outlets.map((o) => [o.restaurantId, (o.outletName || '').trim()]));
        for (const row of rows) {
            const outletName = nameOf.get(String(row._id)) || row.outletName || '';
            const set = { brandId: brand._id, outletName };
            // Giving an outlet a name also names it for customers: "<brand> - <outlet>" (it keeps its old name when no outlet name is given).
            if (outletName && nameOf.get(String(row._id))) Object.assign(set, nameSet(displayName(brand, outletName, row.restaurantName)));
            try { await FoodRestaurant.updateOne({ _id: row._id }, { $set: set }); } catch (err) {
                if (err?.code === 11000) throw ApiError.conflict(`Another restaurant of this owner is already called "${set.restaurantName}". Choose a different outlet name.`, { code: 'DUPLICATE_OUTLET_NAME' });
                throw err;
            }
        }
        return rows.length;
    };

    // ------------------------------------------------------------------------------------------------ list
    r.get('/brands', need('restaurants'), asyncHandler(async (req, res) => {
        const { page, limit, skip } = pageOf(req.query, { def: 20, max: 200 });
        const filter = { deletedAt: null };
        const status = qs(req.query, 'status', 12);
        if (['active', 'inactive'].includes(status)) filter.status = status;
        const search = searchRe(qs(req.query, 'search'));
        if (search) filter.$or = [{ name: search }, { ownerName: search }, { ownerPhone: search }];
        const [rows, total, active, inactive] = await Promise.all([
            FoodBrand.find(filter).sort({ name: 1 }).skip(skip).limit(limit).lean(), FoodBrand.countDocuments(filter),
            FoodBrand.countDocuments({ deletedAt: null, status: 'active' }), FoodBrand.countDocuments({ deletedAt: null, status: 'inactive' }),
        ]);
        const counts = await FoodRestaurant.aggregate([
            { $match: outletScope(req, { brandId: { $in: rows.map((x) => x._id) }, deletedAt: null }) },
            { $group: { _id: '$brandId', total: { $sum: 1 }, approved: { $sum: { $cond: [{ $eq: ['$status', 'approved'] }, 1, 0] } }, pending: { $sum: { $cond: [{ $eq: ['$status', 'pending'] }, 1, 0] } },
                open: { $sum: { $cond: [{ $and: [{ $eq: ['$status', 'approved'] }, { $ne: ['$isAcceptingOrders', false] }] }, 1, 0] } } } },
        ]);
        const by = new Map(counts.map((c) => [String(c._id), c]));
        ok(res, { brands: rows.map((b) => present(b, { outlets: { total: by.get(String(b._id))?.total || 0, approved: by.get(String(b._id))?.approved || 0, pending: by.get(String(b._id))?.pending || 0, open: by.get(String(b._id))?.open || 0 } })), total, page, limit, meta: metaOf(total, page, limit), counts: { active, inactive, all: active + inactive } });
    }));

    // ------------------------------------------------------------------------------------------------ create
    r.post('/brands', need('restaurants', 'write'), asyncHandler(async (req, res) => {
        needWholeBrand(req);
        const b = parse(createSchema, req.body);
        let brand;
        try { brand = await FoodBrand.create(pickBrand(b)); } catch (err) {
            if (err?.code === 11000) throw ApiError.conflict('A brand with this name already exists', { code: 'DUPLICATE_BRAND' });
            throw err;
        }
        let attached = 0;
        if (b.outlets?.length) attached = await attach(req, brand.toObject(), b.outlets);
        await recordAudit(req, 'brand.create', { entity: 'brand', entityId: brand._id, after: { name: brand.name, outlets: attached } });
        ok(res, { brand: present(brand.toObject(), { outlets: { total: attached } }) }, 'Brand created', 201);
    }));

    // ------------------------------------------------------------------------------------------------ one brand
    r.get('/brands/:id', need('restaurants'), asyncHandler(async (req, res) => {
        const brand = await load(req.params.id);
        const outlets = await FoodRestaurant.find(outletScope(req, { brandId: brand._id, deletedAt: null })).select('-portalPassword -fcmTokens -fcmTokenMobile').populate('zoneId', 'name zoneName').sort({ outletName: 1, restaurantName: 1 }).lean();
        const ids = outlets.map((o) => o._id);
        const since = new Date(Date.now() - 30 * 86_400_000);
        const money = ids.length ? await FoodOrder.aggregate([
            { $match: { restaurantId: { $in: ids }, orderStatus: { $nin: ['pending_payment'] } } },
            { $group: { _id: '$restaurantId', orders: { $sum: 1 }, delivered: { $sum: { $cond: [{ $eq: ['$orderStatus', 'delivered'] }, 1, 0] } },
                revenue: { $sum: { $cond: [{ $eq: ['$orderStatus', 'delivered'] }, '$pricing.total', 0] } },
                orders30: { $sum: { $cond: [{ $gte: ['$createdAt', since] }, 1, 0] } },
                revenue30: { $sum: { $cond: [{ $and: [{ $eq: ['$orderStatus', 'delivered'] }, { $gte: ['$createdAt', since] }] }, '$pricing.total', 0] } } } },
        ]) : [];
        const m = new Map(money.map((x) => [String(x._id), x]));
        const rows = outlets.map((o) => ({ ...outletRow(o), orders: m.get(String(o._id))?.orders || 0, delivered: m.get(String(o._id))?.delivered || 0, revenue: Math.round((m.get(String(o._id))?.revenue || 0) * 100) / 100, orders30: m.get(String(o._id))?.orders30 || 0, revenue30: Math.round((m.get(String(o._id))?.revenue30 || 0) * 100) / 100 }));
        const sum = (k) => rows.reduce((a, x) => a + (x[k] || 0), 0);
        ok(res, {
            brand: present(brand), outlets: rows,
            totals: { outlets: rows.length, approved: rows.filter((o) => o.status === 'approved').length, open: rows.filter((o) => o.status === 'approved' && o.isAcceptingOrders).length, orders: sum('orders'), delivered: sum('delivered'), revenue: Math.round(sum('revenue') * 100) / 100, orders30: sum('orders30'), revenue30: Math.round(sum('revenue30') * 100) / 100 },
            limitedView: limited(req),
        });
    }));

    r.patch('/brands/:id', need('restaurants', 'write'), asyncHandler(async (req, res) => {
        needWholeBrand(req);
        const before = await load(req.params.id);
        const set = pickBrand(parse(patchSchema, req.body));
        if (!Object.keys(set).length) throw ApiError.badRequest('Nothing to update');
        if (set.name !== undefined) set.nameNormalized = norm(set.name);
        if (set.ownerPhone !== undefined) set.ownerPhoneLast10 = String(set.ownerPhone).replace(/\D/g, '').slice(-10);
        let updated;
        try { updated = await FoodBrand.findOneAndUpdate({ _id: before._id, deletedAt: null }, { $set: set }, { new: true, runValidators: true }); } catch (err) {
            if (err?.code === 11000) throw ApiError.conflict('A brand with this name already exists', { code: 'DUPLICATE_BRAND' });
            throw err;
        }
        // A renamed brand renames its outlets for customers too ("<new brand> - <outlet>"); outlets with no outlet name keep their own name.
        let renamed = 0;
        if (set.name && set.name !== before.name) {
            const outlets = await FoodRestaurant.find({ brandId: before._id, outletName: { $ne: '' }, deletedAt: null }).select('outletName').lean();
            for (const o of outlets) {
                try { await FoodRestaurant.updateOne({ _id: o._id }, { $set: nameSet(brandName(set.name, o.outletName)) }); renamed += 1; } catch (err) { if (err?.code !== 11000) throw err; }
            }
        }
        await recordAudit(req, 'brand.update', { entity: 'brand', entityId: before._id, before: Object.fromEntries(Object.keys(set).map((k) => [k, before[k]])), after: set, meta: { outletsRenamed: renamed } });
        ok(res, { brand: present(updated.toObject()), outletsRenamed: renamed }, 'Brand updated');
    }));

    r.delete('/brands/:id', need('restaurants', 'write'), asyncHandler(async (req, res) => {
        needWholeBrand(req);
        const brand = await load(req.params.id);
        const n = await FoodRestaurant.countDocuments({ brandId: brand._id, deletedAt: null });
        if (n > 0) throw ApiError.conflict(`This brand still has ${n} outlet${n === 1 ? '' : 's'}. Take them out of the brand first.`, { code: 'BRAND_HAS_OUTLETS' });
        await FoodBrand.updateOne({ _id: brand._id }, { $set: { deletedAt: new Date() } });
        await recordAudit(req, 'brand.delete', { entity: 'brand', entityId: brand._id, before: { name: brand.name } });
        ok(res, null, 'Brand removed');
    }));

    // ------------------------------------------------------------------------------------------------ outlets
    r.post('/brands/:id/outlets', need('restaurants', 'write'), asyncHandler(async (req, res) => {
        const brand = await load(req.params.id);
        if (brand.status !== 'active') throw ApiError.conflict('This brand is inactive. Activate it before adding outlets.', { code: 'BRAND_INACTIVE' });
        const b = parse(z.object({ outlets: z.array(z.object({ restaurantId: z.string(), outletName: text(100).optional() })).min(1).max(200), move: z.boolean().optional() }), req.body);
        const n = await attach(req, brand, b.outlets, { move: b.move === true });
        await recordAudit(req, 'brand.attach_outlets', { entity: 'brand', entityId: brand._id, after: { restaurantIds: b.outlets.map((o) => o.restaurantId), moved: b.move === true } });
        ok(res, { attached: n }, `${n} outlet${n === 1 ? '' : 's'} added`);
    }));

    r.patch('/brands/:id/outlets/:rid', need('restaurants', 'write'), asyncHandler(async (req, res) => {
        const brand = await load(req.params.id);
        const { outletName } = parse(z.object({ outletName: text(100).min(1) }), req.body);
        const o = await FoodRestaurant.findOne(outletScope(req, { _id: oid(req.params.rid, 'restaurant id'), brandId: brand._id, deletedAt: null })).select('restaurantName outletName').lean();
        if (!o) throw ApiError.notFound('Outlet not found in this brand');
        try { await FoodRestaurant.updateOne({ _id: o._id }, { $set: { outletName, ...nameSet(brandName(brand.name, outletName)) } }); } catch (err) {
            if (err?.code === 11000) throw ApiError.conflict('Another restaurant of this owner already has that name', { code: 'DUPLICATE_OUTLET_NAME' });
            throw err;
        }
        await recordAudit(req, 'brand.rename_outlet', { entity: 'restaurant', entityId: o._id, before: { outletName: o.outletName, name: o.restaurantName }, after: { outletName } });
        ok(res, { id: String(o._id), outletName, name: brandName(brand.name, outletName) }, 'Outlet renamed');
    }));

    r.delete('/brands/:id/outlets/:rid', need('restaurants', 'write'), asyncHandler(async (req, res) => {
        const brand = await load(req.params.id);
        const o = await FoodRestaurant.findOne(outletScope(req, { _id: oid(req.params.rid, 'restaurant id'), brandId: brand._id })).select('restaurantName').lean();
        if (!o) throw ApiError.notFound('Outlet not found in this brand');
        await FoodRestaurant.updateOne({ _id: o._id }, { $set: { brandId: null, outletName: '' } }); // keeps its name, menu, wallet and orders: it is just standalone again
        await recordAudit(req, 'brand.detach_outlet', { entity: 'restaurant', entityId: o._id, before: { brandId: brand._id } });
        ok(res, null, 'Outlet taken out of the brand');
    }));

    // ------------------------------------------------------------------------------------------------ bulk actions
    const targets = async (req, brand, restaurantIds, extra = {}) => {
        const filter = outletScope(req, { brandId: brand._id, deletedAt: null, ...extra });
        if (restaurantIds?.length) filter._id = { $in: restaurantIds.map((x) => oid(x, 'restaurant id')) };
        return FoodRestaurant.find(filter).select('restaurantName isAcceptingOrders commissionPercent').lean();
    };

    r.patch('/brands/:id/availability', need('restaurants', 'write'), asyncHandler(async (req, res) => {
        const brand = await load(req.params.id);
        const b = parse(z.object({ isAcceptingOrders: z.boolean(), restaurantIds: idList.optional() }), req.body);
        const rows = await targets(req, brand, b.restaurantIds, { status: 'approved' }); // only live outlets: a pending or rejected one is not "open"
        if (!rows.length) throw ApiError.notFound('No approved outlets to change');
        const res2 = await FoodRestaurant.updateMany({ _id: { $in: rows.map((x) => x._id) } }, { $set: { isAcceptingOrders: b.isAcceptingOrders } });
        await recordAudit(req, 'brand.availability', { entity: 'brand', entityId: brand._id, after: { isAcceptingOrders: b.isAcceptingOrders, outlets: rows.length } });
        ok(res, { changed: res2.modifiedCount, outlets: rows.length }, b.isAcceptingOrders ? 'Outlets opened' : 'Outlets closed');
    }));

    r.put('/brands/:id/commission', need('restaurants', 'write'), asyncHandler(async (req, res) => {
        const brand = await load(req.params.id);
        const b = parse(z.object({ commissionPercent: z.number().finite().min(0).max(100), restaurantIds: idList.optional() }), req.body);
        const rows = await targets(req, brand, b.restaurantIds);
        if (!rows.length) throw ApiError.notFound('No outlets to change');
        await FoodRestaurant.updateMany({ _id: { $in: rows.map((x) => x._id) } }, { $set: { commissionPercent: b.commissionPercent } });
        await recordAudit(req, 'brand.commission', { entity: 'brand', entityId: brand._id, before: { commissions: rows.map((x) => ({ id: String(x._id), pct: x.commissionPercent ?? null })) }, after: { commissionPercent: b.commissionPercent, outlets: rows.length } });
        ok(res, { outlets: rows.length, commissionPercent: b.commissionPercent }, 'Commission set on the outlets');
    }));

    r.post('/brands/:id/menu-copy', need('foods', 'write'), asyncHandler(async (req, res) => {
        const brand = await load(req.params.id);
        const b = parse(z.object({ fromRestaurantId: z.string().refine(isId, 'Invalid restaurant id'), toRestaurantIds: idList.min(1), mode: z.enum(['skip', 'update']).optional() }), req.body);
        const wanted = [b.fromRestaurantId, ...b.toRestaurantIds];
        const rows = await FoodRestaurant.find(outletScope(req, { _id: { $in: wanted.map(oid) }, brandId: brand._id, deletedAt: null })).select('_id').lean();
        if (rows.length !== new Set(wanted).size) throw ApiError.badRequest('Every outlet must belong to this brand (and be within your zones)');
        const out = await copyMenu({ fromId: b.fromRestaurantId, toIds: [...new Set(b.toRestaurantIds)], mode: b.mode || 'skip' });
        await recordAudit(req, 'brand.menu_copy', { entity: 'brand', entityId: brand._id, after: { from: b.fromRestaurantId, to: b.toRestaurantIds, mode: out.mode, results: out.targets.map((t) => ({ id: t.restaurantId, copied: t.copied, updated: t.updated, skipped: t.skipped })) } });
        ok(res, out, 'Menu copied');
    }));

    // ------------------------------------------------------------------------------------------------ report
    r.get('/brands/:id/report', need('restaurants'), asyncHandler(async (req, res) => {
        const brand = await load(req.params.id);
        const outlets = await FoodRestaurant.find(outletScope(req, { brandId: brand._id, deletedAt: null })).select('restaurantName outletName rating totalRatings status').lean();
        const range = dateRange(req.query, 'fromDate', 'toDate');
        const match = { restaurantId: { $in: outlets.map((o) => o._id) }, orderStatus: { $ne: 'pending_payment' } };
        if (range) match.createdAt = range;
        const rows = outlets.length ? await FoodOrder.aggregate([
            { $match: match },
            { $group: { _id: '$restaurantId', orders: { $sum: 1 }, delivered: { $sum: { $cond: [{ $eq: ['$orderStatus', 'delivered'] }, 1, 0] } },
                cancelled: { $sum: { $cond: [{ $in: ['$orderStatus', CANCELLED_STATUSES] }, 1, 0] } }, revenue: { $sum: { $cond: [{ $eq: ['$orderStatus', 'delivered'] }, '$pricing.total', 0] } } } },
        ]) : [];
        const m = new Map(rows.map((x) => [String(x._id), x]));
        const r2 = (n) => Math.round((n || 0) * 100) / 100;
        const outletsOut = outlets.map((o) => { const x = m.get(String(o._id)) || {}; return { id: String(o._id), name: o.restaurantName, outletName: o.outletName || '', status: o.status, rating: o.rating || 0, orders: x.orders || 0, delivered: x.delivered || 0, cancelled: x.cancelled || 0, revenue: r2(x.revenue), avgOrderValue: x.delivered ? r2(x.revenue / x.delivered) : 0 }; });
        const total = (k) => outletsOut.reduce((a, x) => a + x[k], 0);
        ok(res, { brand: present(brand), outlets: outletsOut, totals: { orders: total('orders'), delivered: total('delivered'), cancelled: total('cancelled'), revenue: r2(total('revenue')) } });
    }));

    return r;
};

