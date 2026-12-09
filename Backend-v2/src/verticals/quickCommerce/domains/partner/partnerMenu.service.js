import mongoose from 'mongoose';
import { z } from 'zod';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { QCSeller } from '../restaurants/restaurant.model.js';
import { QCCategory } from '../menu/category.model.js';
import { QCItem } from '../menu/food.model.js';
import { QCAddon } from '../menu/addon.model.js';
import { normalizeAddonIdsInput, assertVariantAddonsOwned } from '../menu/addons.js';
import { normalizeOrderQuantityInput, assertOrderQuantityRange } from '../menu/quantityRules.js';
import { mergeSlabs } from '../../../../core/pricing/bulkSlabs.js';
import { resolveBulkSetting } from '../../../../core/orders/bulkResolve.js';
import { normalizeAvailabilityScheduleInput } from '../menu/availability.js';
import { images as defaultImages } from './images.js';
import { categorySchema, addonSchema, parseWith, isObjectId } from './partner.validators.js';
import { buildTemplate, readSheet, rowToDish, keepSizes } from './bulkMenu.js';
import { FOOD_INSTANT, CATEGORY_STAGED, stagedChanges, restage, overlay, photosOf } from '../menu/pendingEdit.js';
import { adjustStock } from '../stock/stock.service.js';
import { tellAdmins } from '../admin/lib/adminNotice.js';

/**
 * A restaurant partner's menu: categories (with sub-categories), dishes (with sizes and add-ons), add-ons, availability.
 *
 * OWNERSHIP. Every query carries the restaurant id from the token. A dish, category or add-on id that belongs to someone
 * else answers 404, never 403, so ids cannot be probed. Categories a restaurant may USE are its own plus the platform's
 * approved global ones; it may only EDIT its own, and only until an admin makes one global (`globalizedAt`).
 *
 * APPROVAL. A new dish, category or add-on is `pending` until an admin approves it, and customers see only approved ones.
 * An edit to an APPROVED product or category (name, photo, price, sizes, category...) does not touch the live one: it waits as
 * `pendingEdit` and the live product keeps selling as it is until an admin approves it (menu/pendingEdit.js). Stock on / off,
 * on / off the shelf and serving hours apply at once. The seller sees their waiting values and a `review` state on top.
 * A seller has exactly one store, so there is no per-outlet copy.
 *
 * PRICES. The panel sends `basePrice` (and `price` on sizes). The stored `price` is the amount charged, derived here from the
 * base and the dish's standing discount, never taken from the request.
 */
const MAX_ITEMS = 2000;
const MAX_CATEGORIES = 200;
const MAX_ADDONS = 500;
const MAX_PRICE = 100_000;
const oid = (v) => new mongoose.Types.ObjectId(String(v));
const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const APPROVED = [{ approvalStatus: 'approved' }, { approvalStatus: { $exists: false }, isApproved: { $ne: false } }];
const GLOBAL = [{ restaurantId: { $exists: false } }, { restaurantId: null }];
const esc = (s) => String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const money = z.union([z.number(), z.string().trim().min(1)]).transform(Number).pipe(z.number().finite().min(0).max(MAX_PRICE));
const MAX_COUNT = 10_000_000;
/** A shelf count: a whole number 0 or more; null or '' = not tracked. */
const count = (label) => z.union([z.null(), z.string(), z.number()]).transform((v, ctx) => {
    if (v === null || (typeof v === 'string' && v.trim() === '')) return null;
    const n = typeof v === 'number' ? v : Number(v.trim());
    if (!Number.isInteger(n) || n < 0 || n > MAX_COUNT) { ctx.addIssue({ code: 'custom', message: `${label} must be a whole number, 0 or more` }); return z.NEVER; }
    return n;
});
const flag = z.union([z.boolean(), z.enum(['true', 'false'])]).transform((v) => v === true || v === 'true');
const idList = z.array(z.union([z.string(), z.object({}).passthrough()])).max(100);

const variantSchema = z.object({
    _id: z.string().optional(), name: z.string().trim().min(1).max(60),
    price: money.optional(), basePrice: money.nullish(),
    minOrderQuantity: z.union([z.null(), z.literal(''), z.number(), z.string()]).optional(), maxOrderQuantity: z.union([z.null(), z.literal(''), z.number(), z.string()]).optional(),
    addons: z.array(z.object({ addonId: z.string(), price: z.union([z.null(), money]).optional() }).strip()).max(50).optional(),
    addonIds: z.array(z.string()).max(50).optional(),
    stockQty: count('Stock').optional(), lowStockThreshold: count('Low-stock level').optional(), sku: z.string().trim().max(60).optional(),
    // Bulk slabs for this size. Left out = keep what the size has; null or [] = clear. Checked in buildVariants against the price and the admin's discount limit.
    bulkSlabs: z.array(z.object({ minQty: z.coerce.number(), unitPrice: z.coerce.number() }).strip()).max(10).nullish(),
}).strip();

const foodSchema = z.object({
    name: z.string().trim().min(2).max(120), description: z.string().trim().max(1000), basePrice: money.nullish(), price: money.nullish(),
    variants: z.array(variantSchema).max(20), variantsEnabled: flag,
    image: z.any(), images: z.any(), foodType: z.enum(['Veg', 'Non-Veg']), isAvailable: flag, isActive: flag, isRecommended: flag,
    preparationTime: z.string().trim().max(40), categoryId: z.union([z.literal(''), z.string()]), categoryName: z.string().trim().max(100),
    discountPercent: z.union([z.number(), z.string()]).transform(Number).pipe(z.number().min(0).max(100)),
    packagingCharge: z.object({ isEnabled: flag, amount: money, unitsPerCharge: z.union([z.number(), z.string()]).transform(Number).pipe(z.number().int().min(1).max(999)) }).partial(),
    priceIncludesGst: flag, freeDelivery: flag,
    availabilitySchedule: z.any(), addonIds: z.any(), suggestedItemIds: idList,
    minOrderQuantity: z.any(), maxOrderQuantity: z.any(),
    // Bulk slabs for a product sold without sizes (a sized product has them on each size). Left out = keep; null or [] = clear.
    bulkSlabs: z.array(z.object({ minQty: z.coerce.number(), unitPrice: z.coerce.number() }).strip()).max(10).nullish(),
    brand: z.string().trim().max(80), unitLabel: z.string().trim().max(40), barcode: z.string().trim().max(40), sku: z.string().trim().max(60),
    stockQty: count('Stock'), lowStockThreshold: count('Low-stock level'),
    isReturnable: flag, returnDays: z.union([z.number(), z.string()]).transform(Number).pipe(z.number().int().min(0).max(30)),
}).partial().strip();

const sentFile = (files, field) => Array.isArray(files) && files.some((x) => x.field === field); // a photo sent as a file has no text field beside it

export const createPartnerMenu = ({ images = defaultImages, now = () => new Date() } = {}) => {
    const restaurant = async (rid) => {
        const r = await QCSeller.findOne({ _id: oid(rid), deletedAt: null }).select('pureVegRestaurant').lean();
        if (!r) throw ApiError.notFound('Restaurant not found');
        return r;
    };

    // ------------------------------------------------------------------ categories
    const storeName = async (rid) => (await QCSeller.findById(rid).select('restaurantName').lean())?.restaurantName;
    const serializeCategory = (raw, count = null) => {
        const { shown: c, review } = overlay(raw);
        return {
            id: c._id, _id: c._id, name: c.name, image: c.image || '', type: c.type || '', foodTypeScope: c.foodTypeScope || 'Both',
            parentId: c.parentId || null, isActive: c.isActive !== false, sortOrder: c.sortOrder || 0,
            approvalStatus: c.approvalStatus || 'approved', rejectionReason: c.rejectionReason || '', review,
            isGlobal: !c.restaurantId, canEdit: Boolean(c.restaurantId) && !c.globalizedAt,
            ...(count === null ? {} : { itemCount: count }),
            createdAt: c.createdAt, updatedAt: c.updatedAt,
        };
    };

    const listCategories = async (rid, q = {}) => {
        await restaurant(rid);
        const limit = Math.min(1000, Math.max(1, Math.floor(Number(q.limit)) || 1000));
        const own = { restaurantId: oid(rid) };
        const filter = { $or: [own, { $and: [{ $or: GLOBAL }, { $or: APPROVED }] }] };
        if (q.includeInactive !== 'true' && q.includeInactive !== true) filter.isActive = { $ne: false };
        const rows = await QCCategory.find(filter).sort({ sortOrder: 1, name: 1 }).limit(limit).lean();
        if (q.compact === 'true' || q.compact === true) return { categories: rows.map((c) => ({ id: c._id, _id: c._id, name: c.name, parentId: c.parentId || null })) };
        let counts = new Map();
        if (q.withCounts === 'true' || q.withCounts === true) {
            const agg = await QCItem.aggregate([{ $match: { restaurantId: oid(rid), categoryId: { $in: rows.map((c) => c._id) } } }, { $group: { _id: '$categoryId', n: { $sum: 1 } } }]);
            counts = new Map(agg.map((a) => [String(a._id), a.n]));
        }
        return { categories: rows.map((c) => ({ ...serializeCategory(c, q.withCounts ? counts.get(String(c._id)) || 0 : null) })).map((c) => ({ ...c, canDelete: c.canEdit && !(c.itemCount > 0) })) };
    };

    const checkParent = async (rid, parentId, selfId = null) => {
        if (!parentId) return null;
        if (!isObjectId(String(parentId))) throw ApiError.badRequest('Choose a valid parent category');
        if (selfId && String(selfId) === String(parentId)) throw ApiError.badRequest('A category cannot be its own parent');
        const parent = await QCCategory.findOne({ _id: parentId, $or: [{ restaurantId: oid(rid) }, { $and: [{ $or: GLOBAL }, { $or: APPROVED }] }] }).lean();
        if (!parent) throw ApiError.badRequest('That parent category does not exist');
        if (parent.parentId) throw ApiError.badRequest('Categories can only be two levels deep');
        return parent._id;
    };

    const duplicateName = async (rid, name, exceptId = null, parentId = null) => QCCategory.exists({
        restaurantId: oid(rid), name: new RegExp(`^${esc(name)}$`, 'i'), parentId: parentId || null, ...(exceptId ? { _id: { $ne: exceptId } } : {}),
    });

    const createCategory = async (rid, body, files = []) => {
        await restaurant(rid);
        const c = parseWith(categorySchema, body);
        if (!c.name) throw ApiError.badRequest('Category name is required');
        if ((await QCCategory.countDocuments({ restaurantId: oid(rid) })) >= MAX_CATEGORIES) throw ApiError.badRequest('You have reached the category limit');
        const parentId = await checkParent(rid, c.parentId);
        if (await duplicateName(rid, c.name, null, parentId)) throw ApiError.conflict('You already have a category with this name');
        const image = await images.one({ files, field: 'image', ref: c.image, folder: 'categories' });
        const doc = await QCCategory.create({
            name: c.name, type: c.type || '', image: image || '', foodTypeScope: c.foodTypeScope || 'Both', isActive: c.isActive !== false, sortOrder: c.sortOrder || 0,
            parentId: parentId || undefined, restaurantId: oid(rid), createdByRestaurantId: oid(rid),
            approvalStatus: 'pending', isApproved: false, requestedAt: now(),
        });
        await tellAdmins('category', { name: doc.name, storeName: await storeName(rid), entityId: doc._id });
        return { category: serializeCategory(doc.toObject()) };
    };

    const ownCategory = async (rid, id) => {
        if (!isObjectId(String(id))) throw ApiError.notFound('Category not found');
        const c = await QCCategory.findOne({ _id: id, restaurantId: oid(rid) });
        if (!c) throw ApiError.notFound('Category not found');
        return c;
    };

    const updateCategory = async (rid, id, body, files = []) => {
        const c = await ownCategory(rid, id);
        if (c.globalizedAt) throw ApiError.forbidden('An admin controls this category now', { code: 'ADMIN_CONTROLLED' });
        const u = parseWith(categorySchema, body);
        const live = (c.approvalStatus || (c.isApproved === false ? 'pending' : 'approved')) === 'approved';
        const set = {};
        if (u.name !== undefined) {
            if (u.name !== c.name && (await duplicateName(rid, u.name, c._id, c.parentId))) throw ApiError.conflict('You already have a category with this name');
            set.name = u.name;
        }
        if (u.image !== undefined) set.image = await images.one({ files, field: 'image', ref: u.image, folder: 'categories', current: [c.image, ...(c.pendingEdit?.changes?.image ? [c.pendingEdit.changes.image] : [])].filter(Boolean) });
        for (const k of ['type', 'foodTypeScope']) if (u[k] !== undefined) set[k] = u[k];
        if (u.parentId !== undefined) {
            const parentId = await checkParent(rid, u.parentId || null, c._id);
            if (parentId && (await QCCategory.exists({ parentId: c._id }))) throw ApiError.badRequest('This category has sub-categories, so it cannot go under another one');
            set.parentId = parentId || undefined;
        }
        for (const k of ['isActive', 'sortOrder']) if (u[k] !== undefined) c[k] = u[k]; // running the store: applies at once
        const staged = Object.fromEntries(Object.entries(set).filter(([k]) => CATEGORY_STAGED.has(k)));
        if (live) {
            // The live category keeps its name and picture until an admin approves the change.
            const { changed, same } = stagedChanges(c, staged, new Set());
            restage(c, changed, same, now());
        } else {
            const { changed } = stagedChanges(c, staged, new Set());
            c.set(staged);
            if (Object.keys(changed).length || c.approvalStatus === 'rejected') Object.assign(c, { approvalStatus: 'pending', isApproved: false, requestedAt: now(), rejectionReason: '' });
        }
        const hadWaiting = c.pendingEdit?.status === 'pending' || c.approvalStatus === 'pending';
        await c.save();
        if (!hadWaiting && (c.pendingEdit?.status === 'pending' || c.approvalStatus === 'pending')) await tellAdmins('category', { name: c.name, storeName: await storeName(rid), entityId: c._id });
        return { category: serializeCategory(c.toObject()) };
    };

    const deleteCategory = async (rid, id) => {
        const c = await ownCategory(rid, id);
        if (c.globalizedAt) throw ApiError.forbidden('An admin controls this category now', { code: 'ADMIN_CONTROLLED' });
        if (await QCItem.exists({ restaurantId: oid(rid), categoryId: c._id })) throw ApiError.conflict('Remove or move the dishes in this category first');
        if (await QCCategory.exists({ parentId: c._id })) throw ApiError.conflict('Delete its sub-categories first');
        await QCCategory.deleteOne({ _id: c._id, restaurantId: oid(rid) });
        return { deleted: true };
    };

    // ------------------------------------------------------------------ dishes
    const serializeFood = (raw) => {
        const { shown: it, review } = overlay(raw);
        return { ...it, images: photosOf(it), id: String(it._id), review, variants: (it.variants || []).map((v) => ({ ...v, id: String(v._id) })) };
    };

    const usableCategory = async (rid, categoryId) => {
        if (!isObjectId(String(categoryId))) throw ApiError.badRequest('Choose a valid category');
        const c = await QCCategory.findOne({ _id: categoryId, $or: [{ restaurantId: oid(rid) }, { $and: [{ $or: GLOBAL }, { $or: APPROVED }] }] }).lean();
        if (!c) throw ApiError.badRequest('That category does not exist');
        return c;
    };

    const buildVariants = async (rid, input, existing = [], { live = false, plan = [] } = {}) => {
        const seen = new Set();
        const known = new Map(existing.map((v) => [String(v._id), v]));
        const { maxDiscountPercent } = await resolveBulkSetting({ vertical: 'quickCommerce', restaurantId: rid });
        const out = input.map((v) => {
            const key = v.name.toLowerCase();
            if (seen.has(key)) throw ApiError.badRequest(`Two sizes are both called "${v.name}"`);
            seen.add(key);
            const base = v.basePrice ?? v.price;
            if (base === undefined || base === null || !(base > 0)) throw ApiError.badRequest(`Set a price for "${v.name}"`);
            const limits = normalizeOrderQuantityInput({ minOrderQuantity: v.minOrderQuantity, maxOrderQuantity: v.maxOrderQuantity }, { label: v.name }) || {};
            const nullable = (x) => (x === undefined || x === '' ? null : x);
            const prior = v._id && known.has(String(v._id)) ? known.get(String(v._id)) : null;
            const pairs = (v.addons || []).map((a) => ({ addonId: a.addonId, price: a.price ?? null }));
            const ids = [...new Set([...(v.addonIds || []), ...pairs.map((p) => p.addonId)])];
            // Units keep what they hold when the form leaves a field out. Stock changes only through the audited stock path (the plan), except a
            // brand-new size on a live product, which has no id to adjust yet and carries its first count with the change waiting for review.
            const stock = { stockQty: prior?.stockQty ?? null, lowStockThreshold: prior?.lowStockThreshold ?? null };
            if (prior) {
                if ((v.stockQty !== undefined && v.stockQty !== stock.stockQty) || (v.lowStockThreshold !== undefined && v.lowStockThreshold !== stock.lowStockThreshold)) plan.push({ variantId: String(prior._id), qty: v.stockQty, low: v.lowStockThreshold });
            } else if (live) { stock.stockQty = v.stockQty ?? null; stock.lowStockThreshold = v.lowStockThreshold ?? null; }
            else if (v.stockQty !== undefined || v.lowStockThreshold !== undefined) plan.push({ variantName: v.name, qty: v.stockQty, low: v.lowStockThreshold });
            // Same price as the live size: keep what is charged (a stored price may be rounded), so nothing looks changed.
            const charged = prior && prior.price > 0 && Number(prior.basePrice) === base ? prior.price : round2(base);
            return {
                ...(prior ? { _id: prior._id, formulationStrikePrice: prior.formulationStrikePrice ?? null, petpoojaVariantId: prior.petpoojaVariantId || '' } : {}),
                ...stock, sku: v.sku !== undefined ? v.sku : prior?.sku || '', name: v.name, price: charged, basePrice: round2(base),
                minOrderQuantity: nullable(limits.minOrderQuantity ?? (v.minOrderQuantity === '' ? null : undefined)) ?? prior?.minOrderQuantity ?? null,
                maxOrderQuantity: nullable(limits.maxOrderQuantity ?? (v.maxOrderQuantity === '' ? null : undefined)) ?? prior?.maxOrderQuantity ?? null,
                addons: pairs, addonIds: ids,
                bulkSlabs: mergeSlabs({ sent: v.bulkSlabs === null ? [] : v.bulkSlabs, prior: prior?.bulkSlabs, price: charged, maxDiscountPercent }),
            };
        });
        await assertVariantAddonsOwned(QCAddon, rid, out);
        return out;
    };

    const applyFood = async (rid, doc, body, files, { creating }) => {
        const r = await restaurant(rid);
        const f = parseWith(foodSchema, body);
        const set = {};
        const plan = []; // stock changes to make through the audited stock path once the record is saved

        if (f.name !== undefined) set.name = f.name;
        if (f.description !== undefined) set.description = f.description;
        if (f.foodType !== undefined) {
            if (r.pureVegRestaurant && f.foodType !== 'Veg') throw ApiError.badRequest('A pure-veg restaurant can only add veg dishes');
            set.foodType = f.foodType;
        } else if (creating && r.pureVegRestaurant) set.foodType = 'Veg';
        for (const k of ['isAvailable', 'isActive', 'isRecommended', 'preparationTime', 'priceIncludesGst', 'freeDelivery']) if (f[k] !== undefined) set[k] = f[k];
        if (f.discountPercent !== undefined) set.discountPercent = f.discountPercent;
        if (f.isReturnable !== undefined || f.returnDays !== undefined) {
            // A change still waiting for review counts as the current value, so sending only the days keeps the switch.
            const waiting = doc.pendingEdit?.status === 'pending' ? doc.pendingEdit.changes || {} : {};
            const on = f.isReturnable ?? (waiting.isReturnable ?? doc.isReturnable) === true;
            const days = on ? (f.returnDays ?? waiting.returnDays ?? doc.returnDays ?? 0) : 0;
            if (on && !(days >= 1)) throw ApiError.badRequest('Set the return window in days (1 to 30)');
            set.isReturnable = on; set.returnDays = days;
        }
        for (const k of ['brand', 'unitLabel', 'barcode', 'sku']) if (f[k] !== undefined) set[k] = f[k];
        if ((f.stockQty !== undefined && f.stockQty !== (doc.stockQty ?? null)) || (f.lowStockThreshold !== undefined && f.lowStockThreshold !== (doc.lowStockThreshold ?? null))) plan.push({ variantId: '', qty: f.stockQty, low: f.lowStockThreshold });

        if (f.categoryId !== undefined) {
            if (f.categoryId === '') { set.categoryId = undefined; set.categoryName = ''; }
            else {
                const c = await usableCategory(rid, f.categoryId);
                set.categoryId = c._id; set.categoryName = c.name;
            }
        }
        // Photos: `images` (up to 6, cover first) wins; a lone `image` replaces the cover and keeps the other photos. `image` is always images[0].
        const waitingPhotos = doc.pendingEdit?.status === 'pending' ? doc.pendingEdit.changes || {} : {};
        const knownPhotos = [...(doc.images || []), doc.image, ...(waitingPhotos.images || []), waitingPhotos.image].filter(Boolean);
        const livePhotos = photosOf(doc.toObject?.() || doc);
        if (f.images !== undefined || sentFile(files, 'images')) {
            const list = await images.many({ files, field: 'images', refs: f.images, folder: 'dishes', current: knownPhotos, max: 6 });
            if (JSON.stringify(list) !== JSON.stringify(livePhotos) || (doc.image || '') !== (list[0] || '')) { set.images = list; set.image = list[0] || ''; }
        } else if (f.image !== undefined) {
            const image = await images.one({ files, field: 'image', ref: f.image, folder: 'dishes', current: knownPhotos });
            set.image = image;
            const rest = livePhotos.filter((x) => x !== doc.image && x !== image);
            if (image && rest.length) set.images = [image, ...rest].slice(0, 6);
            else if (image && (doc.images || []).length) set.images = [image];
        }

        const variantsEnabled = f.variantsEnabled ?? (f.variants ? f.variants.length > 0 : doc.variantsEnabled);
        if (f.variants !== undefined || f.variantsEnabled !== undefined) {
            if (variantsEnabled) {
                const built = await buildVariants(rid, f.variants ?? (doc.variants || []).map((v) => v.toObject?.() || v), doc.variants || [], { live: !creating && doc.approvalStatus === 'approved', plan });
                if (!built.length) throw ApiError.badRequest('Add at least one size, or turn sizes off');
                set.variants = built; set.variantsEnabled = true;
                set.basePrice = Math.min(...built.map((v) => v.basePrice)); set.price = set.basePrice;
            } else {
                set.variants = []; set.variantsEnabled = false;
            }
        }
        if (!variantsEnabled && (f.basePrice !== undefined || f.price !== undefined || creating)) {
            const base = f.basePrice ?? f.price;
            if (base === undefined || base === null || !(base > 0)) throw ApiError.badRequest('Set a price greater than zero');
            const discount = set.discountPercent ?? doc.discountPercent ?? 0;
            set.basePrice = round2(base);
            // A form or sheet that sends the live price and discount back must not re-round what is charged.
            const unchanged = !creating && !doc.variantsEnabled && doc.price > 0 && Number(doc.basePrice) === base && discount === (doc.discountPercent ?? 0);
            set.price = unchanged ? doc.price : round2(base * (1 - discount / 100));
        }

        // Bulk slabs on an unsized product, checked against the price the customer pays and the admin's discount ceiling. A sized
        // product keeps its slabs on the sizes, so any left on the product itself are cleared when it becomes sized.
        if (variantsEnabled) {
            if ((doc.bulkSlabs || []).length) set.bulkSlabs = [];
        } else if (f.bulkSlabs !== undefined) {
            const { maxDiscountPercent } = await resolveBulkSetting({ vertical: 'quickCommerce', restaurantId: rid });
            set.bulkSlabs = mergeSlabs({ sent: f.bulkSlabs === null ? [] : f.bulkSlabs, prior: doc.bulkSlabs, price: set.price ?? doc.price, maxDiscountPercent });
        }

        const quantity = normalizeOrderQuantityInput(f);
        if (quantity) Object.assign(set, quantity);
        assertOrderQuantityRange({ minOrderQuantity: set.minOrderQuantity ?? doc.minOrderQuantity, maxOrderQuantity: set.maxOrderQuantity ?? doc.maxOrderQuantity }, { label: set.name || doc.name });
        if (f.packagingCharge) set.packagingCharge = { ...(doc.packagingCharge?.toObject?.() || {}), ...f.packagingCharge };
        const schedule = normalizeAvailabilityScheduleInput(f.availabilitySchedule);
        if (schedule !== undefined) set.availabilitySchedule = schedule;
        const addons = await normalizeAddonIdsInput(QCAddon, rid, f);
        if (addons) set.addonIds = addons.addonIds;
        if (f.suggestedItemIds !== undefined) {
            const ids = [...new Set(f.suggestedItemIds.map((x) => (typeof x === 'string' ? x : String(x?._id ?? x?.id ?? ''))).filter(Boolean))];
            if (ids.some((x) => !isObjectId(x))) throw ApiError.badRequest('One or more suggested dishes are not valid');
            if (ids.length && (await QCItem.countDocuments({ _id: { $in: ids }, restaurantId: oid(rid) })) !== ids.length) throw ApiError.badRequest('Suggested dishes must be your own dishes');
            set.suggestedItemIds = ids;
        }

        if (!Object.keys(set).length && !plan.length) throw ApiError.badRequest('Nothing to update');
        doc.$locals.stockPlan = plan;
        if (!creating && doc.approvalStatus === 'approved') {
            // A live product keeps selling as it is; what changed waits for the admin, and only the day-to-day switches apply now.
            const { changed, same } = stagedChanges(doc, set, FOOD_INSTANT);
            doc.set(Object.fromEntries(Object.entries(set).filter(([k]) => FOOD_INSTANT.has(k))));
            restage(doc, changed, same, now());
            return doc;
        }
        if (creating || doc.approvalStatus === 'rejected') Object.assign(set, { approvalStatus: 'pending', requestedAt: now(), rejectionReason: '' });
        doc.set(set);
        return doc;
    };

    /** After the record is saved: make each planned stock change through stock.service (movement written, availability kept in step). Only differing values are planned. */
    const applyStockPlan = async (rid, doc) => {
        const plan = doc.$locals.stockPlan || [];
        if (!plan.length) return false;
        let did = false;
        for (const p of plan) {
            const variantId = p.variantId ?? String((doc.variants || []).find((v) => v.name.toLowerCase() === p.variantName.toLowerCase())?._id || '');
            if (p.variantName && !variantId) continue;
            await adjustStock({ itemId: doc._id, variantId, mode: 'set', value: p.qty, lowStockThreshold: p.low, restaurantId: rid, actor: { role: 'store', id: String(rid), name: 'Store' }, reason: 'manual', note: 'Product form' });
            did = true;
        }
        doc.$locals.stockPlan = [];
        return did;
    };
    const fresh = async (rid, doc, changed) => serializeFood(changed ? await QCItem.findOne({ _id: doc._id, restaurantId: oid(rid) }).lean() : doc.toObject());

    const createFood = async (rid, body, files = []) => {
        if ((await QCItem.countDocuments({ restaurantId: oid(rid) })) >= MAX_ITEMS) throw ApiError.badRequest('You have reached the dish limit');
        const doc = new QCItem({ restaurantId: oid(rid), name: 'pending', price: 0 });
        await applyFood(rid, doc, body, files, { creating: true });
        const dupe = await QCItem.exists({ restaurantId: oid(rid), name: new RegExp(`^${esc(doc.name)}$`, 'i'), categoryId: doc.categoryId ?? null });
        if (dupe) throw ApiError.conflict('You already have a dish with this name in this category');
        await doc.save();
        const stocked = await applyStockPlan(rid, doc);
        await tellAdmins('product', { name: doc.name, storeName: await storeName(rid), entityId: doc._id });
        return { food: await fresh(rid, doc, stocked) };
    };

    const ownFood = async (rid, id) => {
        if (!isObjectId(String(id))) throw ApiError.notFound('Dish not found');
        const doc = await QCItem.findOne({ _id: id, restaurantId: oid(rid) });
        if (!doc) throw ApiError.notFound('Dish not found');
        return doc;
    };

    const updateFood = async (rid, id, body, files = []) => {
        const doc = await ownFood(rid, id);
        const hadWaiting = doc.pendingEdit?.status === 'pending' || doc.approvalStatus === 'pending';
        await applyFood(rid, doc, body, files, { creating: false });
        await doc.save();
        const stocked = await applyStockPlan(rid, doc);
        if (!hadWaiting && (doc.pendingEdit?.status === 'pending' || doc.approvalStatus === 'pending')) await tellAdmins('product', { name: doc.name, storeName: await storeName(rid), entityId: doc._id });
        return { food: await fresh(rid, doc, stocked) };
    };

    const deleteFood = async (rid, id) => {
        const doc = await ownFood(rid, id);
        await QCItem.deleteOne({ _id: doc._id, restaurantId: oid(rid) });
        return { deleted: true };
    };

    /** The owner's whole menu in the sections shape the panels read: a section per category, sub-categories nested. */
    const menu = async (rid, q = {}) => {
        await restaurant(rid);
        const items = await QCItem.find({ restaurantId: oid(rid) }).sort({ name: 1 }).lean();
        const cats = await QCCategory.find({ _id: { $in: [...new Set(items.map((i) => i.categoryId && String(i.categoryId)).filter(Boolean))] } }).lean();
        const parentIds = [...new Set(cats.map((c) => c.parentId && String(c.parentId)).filter(Boolean))];
        const parents = parentIds.length ? await QCCategory.find({ _id: { $in: parentIds } }).lean() : [];
        const byId = new Map([...cats, ...parents].map((c) => [String(c._id), c]));
        const sections = new Map();
        const section = (key, c) => { if (!sections.has(key)) sections.set(key, { id: key, categoryId: c ? String(c._id) : '', name: c?.name || 'Others', sortOrder: c?.sortOrder ?? 9999, items: [], subsections: new Map() }); return sections.get(key); };
        for (const it of items) {
            if (q.status && it.approvalStatus !== q.status) continue;
            const entry = serializeFood(it);
            const cat = it.categoryId ? byId.get(String(it.categoryId)) : null;
            if (!cat) { section('other', null).items.push(entry); continue; }
            const parent = cat.parentId ? byId.get(String(cat.parentId)) : null;
            if (!parent) { section(String(cat._id), cat).items.push(entry); continue; }
            const s = section(String(parent._id), parent);
            if (!s.subsections.has(String(cat._id))) s.subsections.set(String(cat._id), { id: String(cat._id), categoryId: String(cat._id), name: cat.name, items: [] });
            s.subsections.get(String(cat._id)).items.push(entry);
        }
        const out = [...sections.values()].sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name)).map(({ sortOrder, subsections, ...s }) => ({ ...s, subsections: [...subsections.values()] }));
        // Whether bulk prices apply to this store and the deepest discount the admin allows, so the app can show the slab editor and its limit.
        const bulk = await resolveBulkSetting({ vertical: 'quickCommerce', restaurantId: rid });
        return { menu: { sections: out }, bulk: { enabled: bulk.enabled, maxDiscountPercent: bulk.maxDiscountPercent } };
    };

    // ------------------------------------------------------------------ add-ons (item-extras)
    const serializeAddon = (a) => {
        const d = a.draft || a.published || {};
        return {
            id: a._id, _id: a._id, name: d.name, description: d.description || '', price: d.price, image: d.image || '', images: d.images || [],
            approvalStatus: a.approvalStatus, rejectionReason: a.rejectionReason || '', isAvailable: a.isAvailable !== false,
            published: a.published ? { name: a.published.name, price: a.published.price } : null, createdAt: a.createdAt, updatedAt: a.updatedAt,
        };
    };

    const listAddons = async (rid, q = {}) => {
        await restaurant(rid);
        const page = Math.max(1, Math.floor(Number(q.page)) || 1);
        const limit = Math.min(200, Math.max(1, Math.floor(Number(q.limit)) || 100));
        const filter = { restaurantId: oid(rid), isDeleted: { $ne: true } };
        const [rows, total] = await Promise.all([QCAddon.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(), QCAddon.countDocuments(filter)]);
        return { addons: rows.map(serializeAddon), pagination: { total, page, limit, pages: Math.max(1, Math.ceil(total / limit)) } };
    };

    const addonPayload = async (a, current, files, rid) => {
        const image = a.image !== undefined ? await images.one({ files, field: 'image', ref: a.image, folder: 'addons', current: [current?.image].filter(Boolean) }) : current?.image || '';
        const list = a.images !== undefined ? await images.many({ files: [], field: 'images', refs: a.images, folder: 'addons', current: current?.images || [], max: 5 }) : current?.images || [];
        return { name: a.name ?? current?.name, description: a.description ?? current?.description ?? '', price: a.price ?? current?.price, image: image || list[0] || '', images: list.length ? list : image ? [image] : [] };
    };

    const createAddon = async (rid, body, files = []) => {
        await restaurant(rid);
        const a = parseWith(addonSchema, body);
        if (!a.name || a.price === undefined) throw ApiError.badRequest('An add-on needs a name and a price');
        if ((await QCAddon.countDocuments({ restaurantId: oid(rid), isDeleted: { $ne: true } })) >= MAX_ADDONS) throw ApiError.badRequest('You have reached the add-on limit');
        const doc = await QCAddon.create({ restaurantId: oid(rid), draft: await addonPayload(a, null, files, rid), approvalStatus: 'pending', requestedAt: now(), isAvailable: a.isAvailable !== false });
        await tellAdmins('product', { name: `${a.name} (add-on)`, storeName: await storeName(rid), entityId: doc._id });
        return { addon: serializeAddon(doc.toObject()) };
    };

    const ownAddon = async (rid, id) => {
        if (!isObjectId(String(id))) throw ApiError.notFound('Add-on not found');
        const doc = await QCAddon.findOne({ _id: id, restaurantId: oid(rid), isDeleted: { $ne: true } });
        if (!doc) throw ApiError.notFound('Add-on not found');
        return doc;
    };

    const updateAddon = async (rid, id, body, files = []) => {
        const doc = await ownAddon(rid, id);
        const a = parseWith(addonSchema, body);
        const contentChanged = ['name', 'description', 'price', 'image', 'images'].some((k) => a[k] !== undefined);
        if (a.isAvailable !== undefined) doc.isAvailable = a.isAvailable;
        if (contentChanged) {
            // The new text and price wait for approval in `draft`; customers keep being charged `published`.
            doc.draft = await addonPayload(a, doc.draft?.toObject?.() || doc.draft, files, rid);
            Object.assign(doc, { approvalStatus: 'pending', requestedAt: now(), rejectionReason: '' });
        }
        await doc.save();
        return { addon: serializeAddon(doc.toObject()) };
    };

    const deleteAddon = async (rid, id) => {
        const doc = await ownAddon(rid, id);
        doc.isDeleted = true; doc.isAvailable = false;
        await doc.save();
        // A deleted add-on must not stay attached to dishes and sizes.
        await QCItem.updateMany({ restaurantId: oid(rid) }, { $pull: { addonIds: doc._id, 'variants.$[].addonIds': doc._id, 'variants.$[].addons': { addonId: doc._id } } });
        return { deleted: true };
    };

    // ------------------------------------------------------------------ bulk menu upload (sheet)
    /** GET /bulk-upload/template[?format=csv]: the old sheet, pre-filled with the restaurant's dishes. */
    const bulkTemplate = async (rid, format = 'xlsx') => {
        await restaurant(rid);
        const items = await QCItem.find({ restaurantId: oid(rid) }).sort({ categoryName: 1, name: 1 }).limit(MAX_ITEMS).lean();
        return buildTemplate(items, format === 'csv' ? 'csv' : 'xlsx');
    };

    /**
     * POST /bulk-upload (file field `file`, .xlsx or CSV). ALL OR NOTHING: every row is checked first with exactly the
     * rules of the dish endpoints (applyFood: charged price derived from base price and discount, pure-veg, sizes, limits,
     * approval); if any row is wrong NOTHING is written and every bad row is reported. A row whose Item Name matches one of
     * the restaurant's dishes updates that dish (old behaviour), otherwise it creates one in the approval queue. A category
     * the restaurant cannot use yet is created as its own category (pending review, like the category screen).
     * An image link is accepted only if this server issued it; an outside link is ignored with a warning (no remote fetch).
     */
    const bulkUpload = async (rid, file) => {
        await restaurant(rid);
        if (!file?.buffer) throw ApiError.badRequest('Please upload the menu sheet (.xlsx or .csv)');
        const rows = await readSheet(file.buffer);
        const all = await QCItem.find({ restaurantId: oid(rid) }).limit(MAX_ITEMS + 1);
        const byName = new Map();
        for (const d of all) { if (d.isCombo) continue; const k = d.name.trim().toLowerCase(); byName.set(k, [...(byName.get(k) || []), d]); }
        const cats = await QCCategory.find({ $or: [{ restaurantId: oid(rid) }, { $and: [{ $or: GLOBAL }, { $or: APPROVED }] }], isActive: { $ne: false } }).lean();
        const catByName = new Map();
        // the restaurant's own category wins over a global one of the same name (own ones are set last)
        for (const c of [...cats].sort((a, b) => (a.restaurantId ? 1 : 0) - (b.restaurantId ? 1 : 0))) catByName.set(c.name.trim().toLowerCase(), c);
        const newCats = new Map();
        const ownCatCount = await QCCategory.countDocuments({ restaurantId: oid(rid) });

        const errors = []; const warnings = []; const creates = []; const updates = []; const seen = new Set();
        for (const { row, values } of rows) {
            const parsed = rowToDish(values);
            if (parsed.error) { errors.push({ row, name: values.name || '', error: parsed.error }); continue; }
            const key = parsed.body.name.trim().toLowerCase();
            if (seen.has(key)) { errors.push({ row, name: parsed.body.name, error: 'This dish appears twice in the file' }); continue; }
            seen.add(key);
            const matches = byName.get(key) || [];
            if (matches.length > 1) { errors.push({ row, name: parsed.body.name, error: 'You have more than one dish with this name; edit it from the menu screen' }); continue; }
            const existing = matches[0] || null;
            const catKey = parsed.category.trim().toLowerCase();
            let cat = catByName.get(catKey) || newCats.get(catKey) || null;
            if (!cat) {
                cat = { _id: new mongoose.Types.ObjectId(), name: parsed.category.trim().slice(0, 100), planned: true };
                newCats.set(catKey, cat);
            }
            const body = { ...parsed.body, ...(cat.planned ? {} : { categoryId: String(cat._id) }) };
            if (existing && body.variants) body.variants = keepSizes(existing, body.variants);
            if (parsed.imageUrl) {
                try {
                    body.image = images.fromReference(parsed.imageUrl, { visibility: 'public', current: [existing?.image].filter(Boolean) });
                } catch { warnings.push({ row, name: parsed.body.name, warning: 'Image URL ignored: upload the photo from the menu screen' }); }
            }
            for (const w of parsed.warnings) warnings.push({ row, name: parsed.body.name, warning: w });
            const doc = existing || new QCItem({ restaurantId: oid(rid), name: 'pending', price: 0 });
            try {
                await applyFood(rid, doc, body, [], { creating: !existing });
                if (cat.planned) {
                    const moved = String(doc.categoryId || '') !== String(cat._id);
                    // A live product moved to another category waits for the admin like any other change; it keeps its category meanwhile.
                    if (existing && doc.approvalStatus === 'approved') { if (moved) restage(doc, { categoryId: cat._id, categoryName: cat.name }, [], now()); }
                    else doc.set({ categoryId: cat._id, categoryName: cat.name });
                }
                await doc.validate();
                (existing ? updates : creates).push({ row, doc });
            } catch (err) {
                if (!(err instanceof ApiError) && err?.name !== 'ValidationError') throw err;
                errors.push({ row, name: parsed.body.name, error: err.message });
            }
        }
        const dishCount = all.filter((d) => !d.isCombo).length;
        if (dishCount + creates.length > MAX_ITEMS) errors.push({ row: 'N/A', name: '', error: `This upload would take you past the dish limit (${MAX_ITEMS})` });
        if (ownCatCount + newCats.size > MAX_CATEGORIES) errors.push({ row: 'N/A', name: '', error: `This upload would take you past the category limit (${MAX_CATEGORIES})` });
        const total = rows.length;
        if (errors.length) {
            return { applied: false, total, success: 0, failed: errors.length, created: 0, updated: 0, categoriesCreated: 0, errors, warnings };
        }

        // Write: categories, then the new dishes in one insert, then the edits. If the insert fails, what this call created is removed.
        const at = now();
        const catDocs = [...newCats.values()].map((c) => ({
            _id: c._id, name: c.name, restaurantId: oid(rid), createdByRestaurantId: oid(rid), isActive: true, sortOrder: 0, foodTypeScope: 'Both',
            approvalStatus: 'pending', isApproved: false, requestedAt: at,
        }));
        if (catDocs.length) await QCCategory.insertMany(catDocs);
        try {
            if (creates.length) await QCItem.insertMany(creates.map((c) => c.doc), { ordered: true });
        } catch (err) {
            await QCItem.deleteMany({ _id: { $in: creates.map((c) => c.doc._id) }, restaurantId: oid(rid) });
            if (catDocs.length) await QCCategory.deleteMany({ _id: { $in: catDocs.map((c) => c._id) }, restaurantId: oid(rid) });
            throw err;
        }
        for (const u of updates) await u.doc.save();
        for (const x of [...creates, ...updates]) await applyStockPlan(rid, x.doc);
        return {
            applied: true, total, success: creates.length + updates.length, failed: 0, created: creates.length, updated: updates.length,
            categoriesCreated: catDocs.length, pendingApproval: [...creates, ...updates].filter((x) => x.doc.approvalStatus === 'pending' || x.doc.pendingEdit?.status === 'pending').length,
            errors: [], warnings,
        };
    };

    // ------------------------------------------------------------------ whole-menu save (old PATCH /menu)
    /**
     * PATCH /menu { sections: [{ items: [...], subsections: [{ items }] }] } or { items: [...] }: many dish edits in one
     * call. Each item names its dish (`id`/`_id`) and carries the fields PATCH /foods/:id takes; each goes through the same
     * rules (an identity change goes back to review; the charged price is derived, never sent). All or nothing: any bad
     * item and nothing is saved (400 with every problem in details.errors). Combos are edited on their own screen.
     * Sections themselves (names, order) are categories and are not changed here.
     */
    const MENU_FIELDS = ['name', 'description', 'basePrice', 'price', 'variants', 'variantsEnabled', 'image', 'images', 'foodType', 'isAvailable', 'isActive', 'isRecommended',
        'preparationTime', 'categoryId', 'discountPercent', 'packagingCharge', 'priceIncludesGst', 'freeDelivery', 'availabilitySchedule', 'addonIds',
        'suggestedItemIds', 'minOrderQuantity', 'maxOrderQuantity', 'brand', 'unitLabel', 'barcode', 'sku', 'stockQty', 'lowStockThreshold', 'isReturnable', 'returnDays'];
    const saveMenu = async (rid, body = {}) => {
        await restaurant(rid);
        const fromSections = (secs) => (Array.isArray(secs) ? secs.flatMap((sec) => [...(Array.isArray(sec?.items) ? sec.items : []), ...fromSections(sec?.subsections)]) : []);
        const list = [...fromSections(body?.sections ?? body?.menu?.sections), ...(Array.isArray(body?.items) ? body.items : [])];
        if (!list.length) throw ApiError.badRequest('Send the dishes to change (sections[].items[] or items[])');
        if (list.length > MAX_ITEMS) throw ApiError.badRequest(`At most ${MAX_ITEMS} dishes per save`);
        const errors = []; const changed = []; const seen = new Set();
        for (const [index, raw] of list.entries()) {
            const id = String(raw?.id ?? raw?._id ?? '');
            if (seen.has(id)) { errors.push({ index, id, error: 'This dish appears twice' }); continue; }
            seen.add(id);
            try {
                const doc = await ownFood(rid, id);
                if (doc.isCombo) throw ApiError.badRequest('Edit combos from the Combos screen');
                const patch = Object.fromEntries(MENU_FIELDS.filter((k) => raw[k] !== undefined).map((k) => [k, raw[k]]));
                if (!Object.keys(patch).length) continue;
                try { await applyFood(rid, doc, patch, [], { creating: false }); } catch (e) { if (e?.message === 'Nothing to update') continue; throw e; }
                if (!doc.isModified() && !doc.$locals.stockPlan?.length) continue;
                await doc.validate();
                changed.push(doc);
            } catch (err) {
                if (!(err instanceof ApiError) && err?.name !== 'ValidationError') throw err;
                errors.push({ index, id, name: raw?.name || '', error: err.message });
            }
        }
        if (errors.length) throw ApiError.badRequest(`${errors.length} dish${errors.length === 1 ? '' : 'es'} could not be saved; nothing was changed`, { code: 'MENU_INVALID', details: { errors } });
        for (const d of changed) { await d.save(); await applyStockPlan(rid, d); }
        return { updated: changed.length, pendingApproval: changed.filter((d) => d.approvalStatus === 'pending' || d.pendingEdit?.status === 'pending').length, ...(await menu(rid)) };
    };

    return {
        bulkTemplate, bulkUpload, saveMenu,
        listCategories, createCategory, updateCategory, deleteCategory,
        createFood, updateFood, deleteFood, menu,
        listAddons, createAddon, updateAddon, deleteAddon,
    };
};
