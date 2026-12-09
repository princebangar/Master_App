import express from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { need, zoneScope } from '../../../../core/identity/adminGuard.js';
import { recordAudit } from '../../../../core/audit/audit.js';
import { QCCategory } from '../menu/category.model.js';
import { approveStaged, rejectStaged, foodEdits, categoryEdits, photosOf } from '../menu/pendingEdit.js';
import { tellOwner } from './lib/ownerNotice.js';
import { QCItem } from '../menu/food.model.js';
import { QCAddon } from '../menu/addon.model.js';
import { QCSeller } from '../restaurants/restaurant.model.js';
import { applySellerScope, sellerIdsOfStoreType } from '../shared/storeScope.js';
import { QCZone } from './pricingConfig.models.js';
import { QCFeeSettings } from './feeSettings.model.js';
import { normalizePackagingConfig } from '../menu/packaging.js';
import { mergeSlabs } from '../../../../core/pricing/bulkSlabs.js';
import { ok, parse, oid, isId, qs, pageOf, metaOf, searchRe, pick } from './lib/kit.js';
import { createPriceAdjustments } from './priceAdjustment.service.js';

const text = (max = 200) => z.string().trim().max(max);
const id = z.string().refine(isId, 'Invalid id');
const price = z.number().finite().min(0).max(1_000_000);
const APPROVED_CAT = [{ approvalStatus: 'approved' }, { approvalStatus: { $exists: false }, isApproved: { $ne: false } }];

const categoryBody = z.object({
    name: text(80).min(1), image: text(500).optional(), type: text(40).optional(),
    foodTypeScope: z.enum(['Veg', 'Non-Veg', 'Both']).optional(), zoneId: id.nullable().optional(), parentId: id.nullable().optional(),
    isActive: z.boolean().optional(), sortOrder: z.number().int().min(-100000).max(100000).optional(),
});
// The admin form says `status` for the on/off switch and "global" for no zone; the stored fields are isActive and no zoneId.
const tidyCategory = (body = {}) => {
    const b = { ...body };
    if (b.status !== undefined && b.isActive === undefined) b.isActive = Boolean(b.status);
    delete b.status;
    if (b.zoneId === 'global' || b.zoneId === '') b.zoneId = null;
    if (b.parentId === '') b.parentId = null;
    if (b.image === '') delete b.image;
    return b;
};
const escapeRe = (v) => String(v).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const scheduleBody = z.object({
    isEnabled: z.boolean().optional(), timezone: text(60).optional(),
    days: z.array(z.object({ day: z.enum(['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']), isAvailable: z.boolean().optional(), startTime: text(5).optional(), endTime: text(5).optional(), mode: z.enum(['available', 'unavailable']).optional() })).max(7).optional(),
}).nullable();
const count = z.number().int().min(0).max(10_000_000).nullable();
const variantBody = z.object({ name: text(80).min(1), price, basePrice: price.nullable().optional(), stock: z.any().optional(), stockQty: count.optional(), lowStockThreshold: count.optional(), sku: text(60).optional() }).passthrough();
const foodFields = {
    name: text(120).min(1), description: text(2000), price, basePrice: price.nullable(), discountPercent: z.number().min(0).max(100),
    formulationPercent: z.number().min(-90).max(300), mrp: price.nullable(), otherPrice: price, priceIncludesGst: z.boolean().nullable(),
    image: text(500), images: z.array(text(500)).max(6), foodType: z.enum(['Veg', 'Non-Veg']), isActive: z.boolean(), isAvailable: z.boolean(), isRecommended: z.boolean(), freeDelivery: z.boolean(),
    categoryId: id.nullable(), categoryName: text(80), preparationTime: text(40), minOrderQuantity: z.number().int().min(0).max(999), maxOrderQuantity: z.number().int().min(0).max(9999),
    variantsEnabled: z.boolean(), variants: z.array(variantBody).max(30), addonIds: z.array(id).max(100), suggestedItemIds: z.array(id).max(50),
    packagingCharge: z.object({ isEnabled: z.boolean(), amount: price, unitsPerCharge: z.number().int().min(1).max(999) }).partial(),
    showIn99Store: z.boolean(), availabilitySchedule: scheduleBody,
    // Bulk slabs for a product sold without sizes. Left out = keep; null or [] = clear.
    bulkSlabs: z.array(z.object({ minQty: z.coerce.number(), unitPrice: z.coerce.number() })).max(10).nullable(),
    // Grocery product facts. `stockQty` is the OPENING count on create only; afterwards stock moves through /stock (see keepLiveStock).
    sku: text(60), brand: text(80), unitLabel: text(40), barcode: text(40), lowStockThreshold: count, stockQty: count,
    isReturnable: z.boolean(), returnDays: z.number().int().min(0).max(30),
};
/**
 * Saving a product must never overwrite live stock with a stale number from the edit form. For a size that already exists (matched by its
 * id) the stored count wins; a brand-new size takes the opening count the form sent. Only the stock screen and orders change a count.
 */
const keepLiveStock = (variants, existing = []) => variants.map((v) => {
    const prior = existing.find((e) => String(e._id) === String(v._id ?? v.id));
    if (!prior) return { ...v, stockQty: v.stockQty ?? null };
    return { ...v, stockQty: prior.stockQty ?? null, lowStockThreshold: v.lowStockThreshold !== undefined ? v.lowStockThreshold : (prior.lowStockThreshold ?? null) };
});
const QC_KEYS = Object.keys(foodFields);
/** `images` (up to 6, cover first) wins and `image` follows it; a lone `image` becomes the cover and the other photos stay. */
const syncPhotos = (b, existing = null) => {
    if (b.images !== undefined) {
        b.images = [...new Set(b.images.filter(Boolean))].slice(0, 6);
        b.image = b.images[0] || '';
    } else if (b.image !== undefined) {
        const rest = (existing?.images || []).filter((x) => x !== existing?.image && x !== b.image);
        if (b.image && (rest.length || !existing || (existing.images || []).length)) b.images = [b.image, ...rest].slice(0, 6);
    }
    return b;
};
const foodPatch = z.object(Object.fromEntries(QC_KEYS.map((k) => [k, foodFields[k].optional()])));
const foodCreate = foodPatch.extend({ restaurantId: id, name: foodFields.name });
const r2 = (n) => Math.round(n * 100) / 100;
/**
 * The admin form sends the BASE price (and per-size base prices); what a customer is charged is derived here from the dish's
 * standing discount, the way the old panel did. An explicit `price` (API callers) is kept. A dish sold by sizes is listed at its
 * cheapest size.
 */
const priceFood = (b, existing = {}) => {
    const discount = b.discountPercent ?? existing.discountPercent ?? 0;
    const charged = (base) => r2(base * (1 - discount / 100));
    const out = {};
    const variants = b.variants ?? existing.variants ?? [];
    const sized = (b.variantsEnabled ?? existing.variantsEnabled) === true && variants.length > 0;
    if (b.variants) {
        out.variants = b.variants.map((v) => {
            const base = v.basePrice ?? v.price;
            const addons = Array.isArray(v.addons) ? v.addons.filter((a) => isId(a?.addonId)).map((a) => ({ addonId: a.addonId, price: a.price ?? null })) : undefined;
            const price = charged(base);
            const prior = (existing.variants || []).find((e) => String(e._id) === String(v._id ?? v.id));
            // Bulk slabs: a form that does not send them keeps what the size has; one that sends them is checked against this price.
            // (The admin is not held to the seller discount ceiling.)
            const bulkSlabs = mergeSlabs({ sent: v.bulkSlabs === null ? [] : v.bulkSlabs, prior: prior?.bulkSlabs, price });
            return { ...v, basePrice: base, price, bulkSlabs, ...(addons ? { addons, addonIds: addons.map((a) => a.addonId) } : {}) };
        });
        out.variants = keepLiveStock(out.variants, existing.variants || []);
    }
    if (sized) {
        const list = out.variants || variants;
        out.price = Math.min(...list.map((v) => v.price));
        out.basePrice = Math.min(...list.map((v) => v.basePrice ?? v.price));
    } else if (b.basePrice != null) {
        out.basePrice = b.basePrice; out.price = b.price ?? charged(b.basePrice);
    } else if (b.price !== undefined) {
        out.price = b.price;
        if (existing.basePrice == null || b.discountPercent === undefined) out.basePrice = discount ? r2(b.price / (1 - discount / 100)) : b.price;
    } else if (b.discountPercent !== undefined && existing.basePrice != null) {
        out.price = charged(existing.basePrice);
    }
    // Slabs on an unsized product (a sized one has them per size). Checked against the price the customer pays; the admin is not held to the seller discount ceiling.
    if (sized) {
        if ((existing.bulkSlabs || []).length || (b.bulkSlabs || []).length) out.bulkSlabs = [];
    } else if (b.bulkSlabs !== undefined) {
        out.bulkSlabs = mergeSlabs({ sent: b.bulkSlabs === null ? [] : b.bulkSlabs, prior: existing.bulkSlabs, price: out.price ?? existing.price ?? b.price });
    }
    return out;
};
const addonPatch = z.object({ name: text(80).min(1).optional(), description: text(500).optional(), price: price.optional(), image: text(500).optional(), isAvailable: z.boolean().optional() });
const reasonBody = z.object({ reason: text(500).min(3, 'Give a reason') });

/**
 * Categories (with sub-categories), dishes and add-ons from the admin's side, including the approval queue.
 * Approve/reject are conditional updates: an item already in the target state is returned as-is (no second audit entry)
 * and a rejection always carries a reason. A sub-category must hang under a TOP-LEVEL category (two levels only).
 */
export const createMenuAdminRouter = () => {
    const priceAdjustments = createPriceAdjustments();
    const r = express.Router();

    // ------------------------------------------------------------------------------------------------ categories
    const catView = (c) => ({
        ...c, id: String(c._id), approvalStatus: c.approvalStatus || (c.isApproved === false ? 'pending' : 'approved'),
        status: c.isActive !== false, isGlobal: !c.restaurantId,
    });
    // What the list shows beside each category: dishes, sub-categories, parent, zone and who made it.
    const decorateCategories = async (rows) => {
        const ids = rows.map((x) => x._id);
        const parentIds = [...new Set(rows.flatMap((x) => [x.parentId, x.pendingEdit?.status === 'pending' ? x.pendingEdit.changes?.parentId : null]).filter(Boolean).map(String))];
        const zoneIds = [...new Set(rows.map((x) => x.zoneId).filter(Boolean).map(String))];
        const restIds = [...new Set(rows.flatMap((x) => [x.createdByRestaurantId, x.restaurantId]).filter(Boolean).map(String))];
        const [counts, kids, parents, zones, rests] = await Promise.all([
            QCItem.aggregate([{ $match: { categoryId: { $in: ids } } }, { $group: { _id: '$categoryId', n: { $sum: 1 } } }]),
            QCCategory.aggregate([{ $match: { parentId: { $in: ids } } }, { $group: { _id: '$parentId', n: { $sum: 1 } } }]),
            parentIds.length ? QCCategory.find({ _id: { $in: parentIds } }).select('name').lean() : [],
            zoneIds.length ? QCZone.find({ _id: { $in: zoneIds } }).select('name zoneName').lean() : [],
            restIds.length ? QCSeller.find({ _id: { $in: restIds } }).select('restaurantName').lean() : [],
        ]);
        const n = (list) => new Map(list.map((x) => [String(x._id), x.n]));
        const itemCount = n(counts); const subCount = n(kids);
        const parentName = new Map(parents.map((x) => [String(x._id), x.name]));
        const zoneName = new Map(zones.map((x) => [String(x._id), x.name || x.zoneName]));
        const restName = new Map(rests.map((x) => [String(x._id), x.restaurantName]));
        return rows.map((c) => {
            const by = restName.get(String(c.createdByRestaurantId || c.restaurantId || ''));
            const waiting = c.pendingEdit?.status === 'pending';
            // A change waiting on a live category: show the new values, flagged as an edit with each field next to what is live.
            const view = waiting ? { ...catView({ ...c, ...Object.fromEntries(Object.entries(c.pendingEdit.changes || {}).map(([k, v]) => [k, v === null && k === 'parentId' ? undefined : v])) }), approvalStatus: 'pending', isEdit: true, liveStatus: 'approved', edits: categoryEdits(c, c.pendingEdit, (pid) => parentName.get(String(pid || '')) || '') } : { ...catView(c), isEdit: false };
            return {
                ...view, itemCount: itemCount.get(String(c._id)) || 0, subCount: subCount.get(String(c._id)) || 0,
                parentName: parentName.get(String(c.parentId || '')) || '', zoneName: zoneName.get(String(c.zoneId || '')) || '',
                createdByRestaurant: by ? { name: by } : null,
            };
        });
    };

    r.get('/categories', need('categories'), asyncHandler(async (req, res) => {
        const { page, limit, skip } = pageOf(req.query, { def: 500, max: 1000 });
        const filter = {};
        const search = searchRe(qs(req.query, 'search'));
        if (search) filter.name = search;
        const st = qs(req.query, 'approvalStatus', 20);
        // A live category with a change waiting counts as pending too: the admin decides on the change.
        if (st === 'pending') filter.$or = [{ approvalStatus: 'pending' }, { 'pendingEdit.status': 'pending' }];
        else if (st === 'rejected') filter.approvalStatus = st;
        else if (st === 'approved') filter.$or = APPROVED_CAT;
        const scope = qs(req.query, 'scope', 12);
        if (scope === 'global') filter.restaurantId = null;
        const parent = qs(req.query, 'parentId', 24);
        if (isId(parent)) filter.parentId = new mongoose.Types.ObjectId(parent);
        const [rows, total] = await Promise.all([
            QCCategory.find(filter).sort({ sortOrder: 1, createdAt: -1 }).skip(skip).limit(limit).lean(),
            QCCategory.countDocuments(filter),
        ]);
        ok(res, { categories: await decorateCategories(rows), total, page, limit, meta: metaOf(total, page, limit) });
    }));

    const checkParent = async (parentId, selfId = null) => {
        if (!parentId) return;
        if (selfId && String(parentId) === String(selfId)) throw ApiError.badRequest('A category cannot be its own parent');
        const p = await QCCategory.findById(parentId).select('parentId').lean();
        if (!p) throw ApiError.badRequest('Parent category not found');
        if (p.parentId) throw ApiError.badRequest('Only two levels are supported: pick a top-level category as the parent');
        if (selfId && (await QCCategory.exists({ parentId: selfId }))) throw ApiError.badRequest('This category has sub-categories, so it cannot become one');
    };
    const checkZone = async (zoneId) => { if (zoneId && !(await QCZone.exists({ _id: zoneId }))) throw ApiError.badRequest('Zone not found'); };

    r.post('/categories', need('categories', 'write'), asyncHandler(async (req, res) => {
        const b = parse(categoryBody, tidyCategory(req.body));
        await checkParent(b.parentId); await checkZone(b.zoneId);
        if (await QCCategory.exists({ name: new RegExp(`^${escapeRe(b.name)}$`, 'i'), parentId: b.parentId ? new mongoose.Types.ObjectId(b.parentId) : { $exists: false }, restaurantId: { $exists: false } })) throw ApiError.conflict('A category with this name already exists here');
        const c = await QCCategory.create({ ...Object.fromEntries(Object.entries(pick(b, ['name', 'image', 'type', 'foodTypeScope', 'zoneId', 'parentId', 'isActive', 'sortOrder'])).filter(([, v]) => v !== null)), approvalStatus: 'approved', isApproved: true, approvedAt: new Date() });
        await recordAudit(req, 'category.create', { entity: 'category', entityId: c._id, after: { name: c.name, parentId: c.parentId } });
        ok(res, { category: (await decorateCategories([c.toObject()]))[0] }, 'Category created', 201);
    }));

    r.patch('/categories/:id', need('categories', 'write'), asyncHandler(async (req, res) => {
        const b = parse(categoryBody.partial(), tidyCategory(req.body));
        const cid = oid(req.params.id, 'category id');
        const before = await QCCategory.findById(cid).lean();
        if (!before) throw ApiError.notFound('Category not found');
        if (b.parentId !== undefined) await checkParent(b.parentId, cid);
        await checkZone(b.zoneId);
        const set = pick(b, ['name', 'image', 'type', 'foodTypeScope', 'zoneId', 'parentId', 'isActive', 'sortOrder']);
        const unset = {};
        for (const k of ['zoneId', 'parentId']) if (set[k] === null) { delete set[k]; unset[k] = 1; }
        if (!Object.keys(set).length && !Object.keys(unset).length) throw ApiError.badRequest('Nothing to update');
        const c = await QCCategory.findByIdAndUpdate(cid, { ...(Object.keys(set).length ? { $set: set } : {}), ...(Object.keys(unset).length ? { $unset: unset } : {}) }, { new: true, runValidators: true }).lean();
        await recordAudit(req, 'category.update', { entity: 'category', entityId: cid, before: pick(before, [...Object.keys(set), ...Object.keys(unset)]), after: { ...set, ...Object.fromEntries(Object.keys(unset).map((k) => [k, null])) } });
        ok(res, { category: (await decorateCategories([c]))[0] }, 'Category updated');
    }));

    r.patch('/categories/:id/toggle', need('categories', 'write'), asyncHandler(async (req, res) => {
        const c = await QCCategory.findOneAndUpdate({ _id: oid(req.params.id, 'category id') }, [{ $set: { isActive: { $not: [{ $ifNull: ['$isActive', true] }] } } }], { new: true }).lean();
        if (!c) throw ApiError.notFound('Category not found');
        await recordAudit(req, 'category.toggle', { entity: 'category', entityId: c._id, after: { isActive: c.isActive } });
        ok(res, { category: catView(c) }, c.isActive ? 'Category activated' : 'Category deactivated');
    }));

    const decideCategory = async (req, res, to, extra = {}) => {
        const cid = oid(req.params.id, 'category id');
        const cur = await QCCategory.findById(cid).lean();
        if (!cur) throw ApiError.notFound('Category not found');
        if (cur.pendingEdit?.status === 'pending') {
            // A change to a live category: approving puts it on file, rejecting keeps the live one and tells the seller why.
            const c = to === 'approved' ? await approveStaged(QCCategory, cid) : await rejectStaged(QCCategory, cid, extra.reason);
            if (!c) return ok(res, { category: catView(cur), changed: false }, 'Already decided');
            await recordAudit(req, `category.edit_${to === 'approved' ? 'approve' : 'reject'}`, { entity: 'category', entityId: cid, after: { fields: Object.keys(cur.pendingEdit.changes || {}), reason: extra.reason } });
            await tellOwner(cur.restaurantId || cur.createdByRestaurantId, 'category', { approved: to === 'approved', name: c.name, reason: extra.reason, edit: true, entityId: cid });
            return ok(res, { category: catView(c), changed: true }, `Category changes ${to}`);
        }
        const curStatus = catView(cur).approvalStatus;
        if (curStatus === to) return ok(res, { category: catView(cur), changed: false }, `Category already ${to}`);
        const set = to === 'approved'
            ? { approvalStatus: 'approved', isApproved: true, approvedAt: new Date(), rejectionReason: '' }
            : { approvalStatus: 'rejected', isApproved: false, rejectedAt: new Date(), rejectionReason: extra.reason };
        const c = await QCCategory.findOneAndUpdate({ _id: cid, approvalStatus: { $ne: to } }, { $set: set }, { new: true }).lean();
        if (!c) return ok(res, { category: catView(cur), changed: false }, `Category already ${to}`);
        await recordAudit(req, `category.${to === 'approved' ? 'approve' : 'reject'}`, { entity: 'category', entityId: cid, before: { status: curStatus }, after: { status: to, reason: extra.reason } });
        await tellOwner(c.restaurantId || c.createdByRestaurantId, 'category', { approved: to === 'approved', name: c.name, reason: extra.reason, entityId: cid });
        return ok(res, { category: catView(c), changed: true }, `Category ${to}`);
    };
    r.patch('/categories/:id/approve', need('categories', 'write'), asyncHandler((req, res) => decideCategory(req, res, 'approved')));
    r.patch('/categories/:id/reject', need('categories', 'write'), asyncHandler(async (req, res) => decideCategory(req, res, 'rejected', parse(reasonBody, req.body))));

    r.patch('/categories/:id/make-global', need('categories', 'write'), asyncHandler(async (req, res) => {
        const cid = oid(req.params.id, 'category id');
        const cur = await QCCategory.findById(cid).lean();
        if (!cur) throw ApiError.notFound('Category not found');
        if (!cur.restaurantId) return ok(res, { category: catView(cur), changed: false }, 'Category is already global');
        const c = await QCCategory.findByIdAndUpdate(cid, { $unset: { restaurantId: 1 }, $set: { globalizedAt: new Date(), approvalStatus: 'approved', isApproved: true, approvedAt: new Date() } }, { new: true }).lean();
        await recordAudit(req, 'category.make_global', { entity: 'category', entityId: cid, before: { restaurantId: cur.restaurantId } });
        ok(res, { category: catView(c), changed: true }, 'Category is now shared by all restaurants');
    }));

    r.delete('/categories/:id', need('categories', 'write'), asyncHandler(async (req, res) => {
        const cid = oid(req.params.id, 'category id');
        const [inUse, kids] = await Promise.all([QCItem.countDocuments({ categoryId: cid }), QCCategory.countDocuments({ parentId: cid })]);
        if (inUse) throw ApiError.conflict(`${inUse} dish(es) use this category. Move them first, or deactivate the category instead.`);
        if (kids) throw ApiError.conflict('This category has sub-categories. Delete or move them first.');
        const c = await QCCategory.findByIdAndDelete(cid).lean();
        if (!c) throw ApiError.notFound('Category not found');
        await recordAudit(req, 'category.delete', { entity: 'category', entityId: cid, before: { name: c.name } });
        ok(res, null, 'Category deleted');
    }));

    // ------------------------------------------------------------------------------------------------ foods
    const restaurantScope = async (req) => {
        const scope = zoneScope(req);
        return scope ? QCSeller.distinct('_id', { zoneId: { $in: scope } }) : null;
    };
    const foodFilter = async (req, base = {}) => {
        const ids = await restaurantScope(req);
        return ids ? { ...base, restaurantId: base.restaurantId ? { $in: ids.filter((x) => String(x) === String(base.restaurantId)) } : { $in: ids } } : base;
    };
    const withRestaurantNames = async (rows) => {
        const rs = await QCSeller.find({ _id: { $in: [...new Set(rows.map((x) => String(x.restaurantId)))] } }).select('restaurantName ownerPhone').lean();
        const by = new Map(rs.map((x) => [String(x._id), x]));
        return rows.map((f) => {
            const rest = by.get(String(f.restaurantId));
            return { ...f, id: String(f._id), restaurantName: rest?.restaurantName || '', restaurant: rest ? { id: String(rest._id), name: rest.restaurantName, ownerPhone: rest.ownerPhone || '' } : null };
        });
    };

    const queueRow = (f, restaurantName, entityType = 'food') => entityType === 'addon'
        ? {
            id: String(f._id), _id: f._id, entityType, name: (f.draft || f.published)?.name || '', itemName: (f.draft || f.published)?.name || '', price: (f.draft || f.published)?.price ?? 0,
            description: (f.draft || f.published)?.description || '', image: (f.draft || f.published)?.image || '', images: (f.draft || f.published)?.images || [],
            category: '', foodType: '', restaurantRef: String(f.restaurantId), restaurantId: String(f.restaurantId), restaurantName,
            approvalStatus: f.approvalStatus, requestedAt: f.requestedAt || f.createdAt, isActionable: f.approvalStatus === 'pending', rejectionReason: f.rejectionReason || '',
        }
        : (() => {
            // A change waiting on a live product: the row shows the new values, flagged as an edit with each field next to what is live.
            const waiting = f.pendingEdit?.status === 'pending';
            const g = waiting ? { ...f, ...Object.fromEntries(Object.entries(f.pendingEdit.changes || {}).map(([k, v]) => [k, v === null && k === 'categoryId' ? undefined : v])) } : f;
            return {
                id: String(f._id), _id: f._id, entityType, name: g.name, itemName: g.name, price: g.price, basePrice: g.basePrice ?? g.price, description: g.description || '', image: g.image || '',
                images: photosOf(g), category: g.categoryName || '', foodType: g.foodType, restaurantRef: String(f.restaurantId), restaurantId: String(f.restaurantId), restaurantName,
                approvalStatus: waiting ? 'pending' : f.approvalStatus, requestedAt: waiting ? f.pendingEdit.submittedAt : f.requestedAt || f.createdAt, isActionable: waiting || f.approvalStatus === 'pending', rejectionReason: f.rejectionReason || '',
                isEdit: waiting, liveStatus: waiting ? 'approved' : undefined, edits: waiting ? foodEdits(f, f.pendingEdit) : [],
                packagingCharge: g.packagingCharge?.isEnabled ? { amount: g.packagingCharge.amount || 0, unitsPerCharge: g.packagingCharge.unitsPerCharge || 1, billed: false } : null,
            };
        })();

    r.get('/foods/pending-approvals', need('foods'), asyncHandler(async (req, res) => {
        const { page, limit, skip } = pageOf(req.query, { def: 200, max: 1000 });
        const filter = await foodFilter(req, { $or: [{ approvalStatus: 'pending' }, { 'pendingEdit.status': 'pending' }] });
        const scopeIds = await restaurantScope(req);
        const addonFilter = { approvalStatus: 'pending', isDeleted: { $ne: true }, ...(scopeIds ? { restaurantId: { $in: scopeIds } } : {}) };
        const [rows, total, fee, addons, addonTotal] = await Promise.all([
            QCItem.find(filter).sort({ requestedAt: 1, createdAt: 1 }).skip(skip).limit(limit).lean(),
            QCItem.countDocuments(filter),
            QCFeeSettings.findOne({ isActive: true }).sort({ createdAt: -1 }).lean(),
            // Add-ons are few next to dishes: they ride along on the first page.
            page === 1 ? QCAddon.find(addonFilter).sort({ requestedAt: 1, createdAt: 1 }).limit(500).lean() : [],
            QCAddon.countDocuments(addonFilter),
        ]);
        const config = normalizePackagingConfig(fee);
        const all = [...rows.map((x) => [x, 'food']), ...addons.map((x) => [x, 'addon'])];
        const named = await withRestaurantNames(all.map(([x]) => x));
        const requests = all.map(([x, kind], i) => {
            const row = queueRow(x, named[i].restaurantName, kind);
            return row.packagingCharge ? { ...row, packagingCharge: { ...row.packagingCharge, billed: config.isEnabled && config.mode === 'RESTAURANT' } } : row;
        });
        ok(res, { requests, total: total + addonTotal, page, limit, hasMore: skip + rows.length < total, packagingMode: config.mode });
    }));

    // Approve everything pending (dishes and add-ons), or one restaurant's. Scoped to the admin's zones like the list.
    r.post('/foods/bulk-approve', need('foods', 'write'), asyncHandler(async (req, res) => {
        const { restaurantId } = parse(z.object({ restaurantId: id.optional() }), req.body || {});
        const filter = await foodFilter(req, { ...(restaurantId ? { restaurantId: new mongoose.Types.ObjectId(restaurantId) } : {}), approvalStatus: 'pending' });
        const scopeIds = await restaurantScope(req);
        const addonFilter = { approvalStatus: 'pending', isDeleted: { $ne: true } };
        if (restaurantId) addonFilter.restaurantId = scopeIds ? { $in: scopeIds.filter((x) => String(x) === restaurantId) } : new mongoose.Types.ObjectId(restaurantId);
        else if (scopeIds) addonFilter.restaurantId = { $in: scopeIds };
        const waiting = await QCItem.find(await foodFilter(req, { ...(restaurantId ? { restaurantId: new mongoose.Types.ObjectId(restaurantId) } : {}), 'pendingEdit.status': 'pending' })).select('_id restaurantId').lean();
        let edits = 0;
        const perStore = new Map(); // store -> how many of its items were approved, for one message each
        const count = (rid, n = 1) => perStore.set(String(rid), (perStore.get(String(rid)) || 0) + n);
        for (const w of waiting) if (await approveStaged(QCItem, w._id)) { edits += 1; count(w.restaurantId); }
        for (const x of await QCItem.find(filter).select('restaurantId').lean()) count(x.restaurantId);
        const [foods, addons] = await Promise.all([
            QCItem.updateMany(filter, { $set: { approvalStatus: 'approved', approvedAt: new Date(), rejectionReason: '' } }),
            QCAddon.updateMany(addonFilter, [{ $set: { published: '$draft', approvalStatus: 'approved', approvedAt: '$$NOW', rejectionReason: '' } }]),
        ]);
        const approved = foods.modifiedCount + addons.modifiedCount + edits;
        for (const [rid, n] of perStore) await tellOwner(rid, 'product', { approved: true, name: `${n} item${n === 1 ? '' : 's'}`, entityId: rid });
        await recordAudit(req, 'food.bulk_approve', { entity: 'restaurant', entityId: restaurantId || 'all', after: { dishes: foods.modifiedCount, addons: addons.modifiedCount } });
        ok(res, { approved, dishes: foods.modifiedCount, addons: addons.modifiedCount }, `${approved} item(s) approved`);
    }));

    r.get('/foods', need('foods'), asyncHandler(async (req, res) => {
        const { page, limit, skip } = pageOf(req.query, { def: 200, max: 1000 });
        const base = {};
        const rid = qs(req.query, 'restaurantId', 24);
        if (isId(rid)) base.restaurantId = new mongoose.Types.ObjectId(rid);
        const cid = qs(req.query, 'categoryId', 24);
        if (isId(cid)) base.categoryId = new mongoose.Types.ObjectId(cid);
        const st = qs(req.query, 'approvalStatus', 20);
        if (['pending', 'approved', 'rejected'].includes(st)) base.approvalStatus = st;
        const search = searchRe(qs(req.query, 'search'));
        if (search) base.name = search;
        const filter = applySellerScope(await foodFilter(req, base), await sellerIdsOfStoreType(QCSeller, req.query.storeType));
        const [rows, total] = await Promise.all([QCItem.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(), QCItem.countDocuments(filter)]);
        ok(res, { foods: await withRestaurantNames(rows), total, page, limit, meta: metaOf(total, page, limit) });
    }));

    const checkQCRefs = async (b, restaurantId) => {
        if (b.categoryId) {
            const cat = await QCCategory.findById(b.categoryId).select('name').lean();
            if (!cat) throw ApiError.badRequest('Category not found');
            if (!b.categoryName) b.categoryName = cat.name;
        }
        const wanted = [...(b.addonIds || []), ...(b.variants || []).flatMap((v) => [...(v.addonIds || []), ...(v.addons || []).map((a) => a?.addonId)]).filter(isId)];
        if (wanted.length) {
            const n = await QCAddon.countDocuments({ _id: { $in: wanted }, restaurantId, isDeleted: { $ne: true } });
            if (n !== new Set(wanted.map(String)).size) throw ApiError.badRequest('Every add-on must belong to this restaurant');
        }
    };
    const checkVariants = (b) => {
        const names = (b.variants || []).map((v) => v.name.toLowerCase());
        if (new Set(names).size !== names.length) throw ApiError.badRequest('Variant names must be different from each other');
    };

    r.post('/foods', need('foods', 'write'), asyncHandler(async (req, res) => {
        const b = syncPhotos(parse(foodCreate, req.body));
        checkVariants(b);
        const rid = oid(b.restaurantId);
        const restaurant = await QCSeller.findOne({ _id: rid, ...(zoneScope(req) ? { zoneId: { $in: zoneScope(req) } } : {}) }).select('_id').lean();
        if (!restaurant) throw ApiError.notFound('Restaurant not found');
        await checkQCRefs(b, rid);
        if (b.price === undefined && b.basePrice == null && !(b.variantsEnabled && b.variants?.length)) throw ApiError.badRequest('Price is required');
        const doc = await QCItem.create({ ...pick(b, QC_KEYS), ...priceFood(b), restaurantId: rid, approvalStatus: 'approved', approvedAt: new Date() });
        await recordAudit(req, 'food.create', { entity: 'food', entityId: doc._id, after: { name: doc.name, price: doc.price, restaurantId: rid } });
        ok(res, { food: { ...doc.toObject(), id: String(doc._id) } }, 'Food created', 201);
    }));

    const ownedFood = async (req, fid) => {
        const f = await QCItem.findOne(await foodFilter(req, { _id: fid })).lean();
        if (!f) throw ApiError.notFound('Food not found');
        return f;
    };

    r.patch('/foods/:id', need('foods', 'write'), asyncHandler(async (req, res) => {
        const b = parse(foodPatch, req.body);
        checkVariants(b);
        const fid = oid(req.params.id, 'food id');
        const before = await ownedFood(req, fid);
        syncPhotos(b, before);
        await checkQCRefs(b, before.restaurantId);
        const set = { ...pick(b, QC_KEYS), ...priceFood(b, before) };
        delete set.stockQty; // an edit form never changes the live count of the item itself
        if (set.availabilitySchedule === null) set.availabilitySchedule = { isEnabled: false, days: [] };
        if (set.packagingCharge) { for (const [k, v] of Object.entries(set.packagingCharge)) set[`packagingCharge.${k}`] = v; delete set.packagingCharge; }
        if (!Object.keys(set).length) throw ApiError.badRequest('Nothing to update');
        const f = await QCItem.findByIdAndUpdate(fid, { $set: set }, { new: true, runValidators: true }).lean();
        await recordAudit(req, 'food.update', { entity: 'food', entityId: fid, before: pick(before, Object.keys(set)), after: set });
        ok(res, { food: { ...f, id: String(f._id) } }, 'Food updated');
    }));

    r.delete('/foods/:id', need('foods', 'write'), asyncHandler(async (req, res) => {
        const fid = oid(req.params.id, 'food id');
        const before = await ownedFood(req, fid);
        await QCItem.deleteOne({ _id: fid });
        await recordAudit(req, 'food.delete', { entity: 'food', entityId: fid, before: { name: before.name, restaurantId: before.restaurantId } });
        ok(res, null, 'Food deleted');
    }));

    const decideFood = async (req, res, to, extra = {}) => {
        const fid = oid(req.params.id, 'food id');
        const cur = await ownedFood(req, fid);
        if (cur.pendingEdit?.status === 'pending') {
            // A change to a live product: approving puts it on file, rejecting keeps the live product and tells the seller why.
            const f = to === 'approved' ? await approveStaged(QCItem, fid) : await rejectStaged(QCItem, fid, extra.reason);
            if (!f) return ok(res, { food: { ...cur, id: String(cur._id) }, changed: false }, 'Already decided');
            await recordAudit(req, `food.edit_${to === 'approved' ? 'approve' : 'reject'}`, { entity: 'food', entityId: fid, after: { fields: Object.keys(cur.pendingEdit.changes || {}), reason: extra.reason } });
            await tellOwner(cur.restaurantId, 'product', { approved: to === 'approved', name: f.name, reason: extra.reason, edit: true, entityId: fid });
            return ok(res, { food: { ...f, id: String(f._id) }, changed: true }, `Food changes ${to}`);
        }
        if (cur.approvalStatus === to) return ok(res, { food: { ...cur, id: String(cur._id) }, changed: false }, `Food already ${to}`);
        const set = to === 'approved' ? { approvalStatus: 'approved', approvedAt: new Date(), rejectionReason: '' } : { approvalStatus: 'rejected', rejectedAt: new Date(), rejectionReason: extra.reason };
        const f = await QCItem.findOneAndUpdate({ _id: fid, approvalStatus: { $ne: to } }, { $set: set }, { new: true }).lean();
        if (!f) return ok(res, { food: { ...cur, id: String(cur._id) }, changed: false }, `Food already ${to}`);
        await recordAudit(req, `food.${to === 'approved' ? 'approve' : 'reject'}`, { entity: 'food', entityId: fid, before: { status: cur.approvalStatus }, after: { status: to, reason: extra.reason } });
        await tellOwner(f.restaurantId, 'product', { approved: to === 'approved', name: f.name, reason: extra.reason, entityId: fid });
        // The approval choice "join the price adjustment standing over this menu" (off unless asked): the dish goes live at what its neighbours carry.
        let out = f; let standingAdjustment = null;
        if (to === 'approved' && req.body?.applyGlobalPricing === true) {
            standingAdjustment = await priceAdjustments.joinStanding(fid);
            if (standingAdjustment.applied) {
                out = await QCItem.findById(fid).lean();
                await recordAudit(req, 'food.join_price_adjustment', { entity: 'food', entityId: fid, before: { price: f.price, basePrice: f.basePrice }, after: { price: out.price, basePrice: out.basePrice, netPercent: standingAdjustment.netPercent } });
            }
        }
        return ok(res, { food: { ...out, id: String(out._id) }, changed: true, ...(standingAdjustment ? { standingAdjustment } : {}) }, `Food ${to}`);
    };
    r.patch('/foods/:id/approve', need('foods', 'write'), asyncHandler((req, res) => decideFood(req, res, 'approved')));
    r.patch('/foods/:id/reject', need('foods', 'write'), asyncHandler((req, res) => decideFood(req, res, 'rejected', parse(reasonBody, req.body))));

    // ------------------------------------------------------------------------------------------------ add-ons ("item extras")
    const addonView = (a) => ({ ...a, id: String(a._id), name: (a.published || a.draft)?.name, price: (a.published || a.draft)?.price });

    r.get('/item-extras', need('foods'), asyncHandler(async (req, res) => {
        const { page, limit, skip } = pageOf(req.query, { def: 200, max: 1000 });
        const filter = { isDeleted: { $ne: true } };
        const st = qs(req.query, 'approvalStatus', 20);
        if (['pending', 'approved', 'rejected'].includes(st)) filter.approvalStatus = st;
        const rid = qs(req.query, 'restaurantId', 24);
        const ids = await restaurantScope(req);
        if (isId(rid)) filter.restaurantId = ids ? { $in: ids.filter((x) => String(x) === rid) } : new mongoose.Types.ObjectId(rid);
        else if (ids) filter.restaurantId = { $in: ids };
        const search = searchRe(qs(req.query, 'search'));
        if (search) filter.$or = [{ 'draft.name': search }, { 'published.name': search }];
        const [rows, total] = await Promise.all([QCAddon.find(filter).sort({ requestedAt: -1, createdAt: -1 }).skip(skip).limit(limit).lean(), QCAddon.countDocuments(filter)]);
        const named = await withRestaurantNames(rows);
        ok(res, { addons: named.map(addonView), total, page, limit, meta: metaOf(total, page, limit) });
    }));

    const ownedAddon = async (req, aid) => {
        const ids = await restaurantScope(req);
        const a = await QCAddon.findOne({ _id: aid, isDeleted: { $ne: true }, ...(ids ? { restaurantId: { $in: ids } } : {}) }).lean();
        if (!a) throw ApiError.notFound('Add-on not found');
        return a;
    };

    // An admin may add an add-on for a restaurant: it is the admin's own, so it goes live without a review.
    r.post('/item-extras', need('foods', 'write'), asyncHandler(async (req, res) => {
        const b = parse(addonPatch.extend({ restaurantId: id, name: text(80).min(1), price }), req.body);
        const rid = oid(b.restaurantId);
        const scopeIds = await restaurantScope(req);
        if (!(await QCSeller.exists({ _id: rid, ...(scopeIds ? { zoneId: { $in: zoneScope(req) } } : {}) }))) throw ApiError.notFound('Restaurant not found');
        if (await QCAddon.exists({ restaurantId: rid, isDeleted: { $ne: true }, 'draft.name': new RegExp(`^${escapeRe(b.name)}$`, 'i') })) throw ApiError.conflict('This restaurant already has an add-on with this name');
        const payload = { name: b.name, description: b.description || '', price: b.price, image: b.image || '' };
        const a = await QCAddon.create({ restaurantId: rid, draft: payload, published: payload, approvalStatus: 'approved', approvedAt: new Date(), isAvailable: b.isAvailable !== false });
        await recordAudit(req, 'addon.create', { entity: 'addon', entityId: a._id, after: { name: b.name, price: b.price, restaurantId: rid } });
        const [named] = await withRestaurantNames([a.toObject()]);
        ok(res, { addon: addonView(named) }, 'Add-on created', 201);
    }));
    r.patch('/item-extras/:id/approve', need('foods', 'write'), asyncHandler(async (req, res) => {
        const aid = oid(req.params.id, 'add-on id');
        const cur = await ownedAddon(req, aid);
        // Approving publishes the draft; an already-approved add-on with no newer draft is left alone.
        if (cur.approvalStatus === 'approved') return ok(res, { addon: addonView(cur), changed: false }, 'Add-on already approved');
        const a = await QCAddon.findOneAndUpdate({ _id: aid, approvalStatus: { $ne: 'approved' } }, [{ $set: { published: '$draft', approvalStatus: 'approved', approvedAt: '$$NOW', rejectionReason: '' } }], { new: true }).lean();
        if (!a) return ok(res, { addon: addonView(cur), changed: false }, 'Add-on already approved');
        await recordAudit(req, 'addon.approve', { entity: 'addon', entityId: aid, after: { name: a.published?.name, price: a.published?.price } });
        ok(res, { addon: addonView(a), changed: true }, 'Add-on approved');
    }));
    r.patch('/item-extras/:id/reject', need('foods', 'write'), asyncHandler(async (req, res) => {
        const { reason } = parse(reasonBody, req.body);
        const aid = oid(req.params.id, 'add-on id');
        const cur = await ownedAddon(req, aid);
        if (cur.approvalStatus === 'rejected') return ok(res, { addon: addonView(cur), changed: false }, 'Add-on already rejected');
        const a = await QCAddon.findOneAndUpdate({ _id: aid, approvalStatus: { $ne: 'rejected' } }, { $set: { approvalStatus: 'rejected', rejectedAt: new Date(), rejectionReason: reason } }, { new: true }).lean();
        if (!a) return ok(res, { addon: addonView(cur), changed: false }, 'Add-on already rejected');
        await recordAudit(req, 'addon.reject', { entity: 'addon', entityId: aid, after: { reason } });
        ok(res, { addon: addonView(a), changed: true }, 'Add-on rejected');
    }));
    r.patch('/item-extras/:id', need('foods', 'write'), asyncHandler(async (req, res) => {
        const b = parse(addonPatch, req.body);
        const aid = oid(req.params.id, 'add-on id');
        const cur = await ownedAddon(req, aid);
        const set = {};
        for (const k of ['name', 'description', 'price', 'image']) if (b[k] !== undefined) { set[`draft.${k}`] = b[k]; if (cur.published) set[`published.${k}`] = b[k]; }
        if (b.isAvailable !== undefined) set.isAvailable = b.isAvailable;
        if (!Object.keys(set).length) throw ApiError.badRequest('Nothing to update');
        const a = await QCAddon.findByIdAndUpdate(aid, { $set: set }, { new: true, runValidators: true }).lean();
        await recordAudit(req, 'addon.update', { entity: 'addon', entityId: aid, after: set });
        ok(res, { addon: addonView(a) }, 'Add-on updated');
    }));
    r.delete('/item-extras/:id', need('foods', 'write'), asyncHandler(async (req, res) => {
        const aid = oid(req.params.id, 'add-on id');
        await ownedAddon(req, aid);
        await QCAddon.updateOne({ _id: aid }, { $set: { isDeleted: true, isAvailable: false } });
        await recordAudit(req, 'addon.delete', { entity: 'addon', entityId: aid });
        ok(res, null, 'Add-on deleted');
    }));

    return r;
};
