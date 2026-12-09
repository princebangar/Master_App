import mongoose from 'mongoose';
import { z } from 'zod';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { FoodRestaurant } from '../restaurants/restaurant.model.js';
import { FoodCategory } from '../menu/category.model.js';
import { FoodItem } from '../menu/food.model.js';
import { usableBrandId, listActiveBrands } from '../menu/itemBrands.js';

// the brand a dish has now, or the one a waiting (not yet approved) edit gives it
const waitingBrand = (doc) => doc.itemBrandId || doc.pendingEdit?.changes?.itemBrandId || null;
import { FoodAddon } from '../menu/addon.model.js';
import { normalizeAddonIdsInput, assertVariantAddonsOwned } from '../menu/addons.js';
import { normalizeOrderQuantityInput, assertOrderQuantityRange } from '../menu/quantityRules.js';
import { normalizeAvailabilityScheduleInput, normalizeAvailableDaysInput, normalizeMealTimesInput } from '../menu/availability.js';
import { images as defaultImages } from './images.js';
import { categorySchema, addonSchema, parseWith, isObjectId } from './partner.validators.js';
import { buildTemplate, readSheet, rowToDish, keepSizes } from './bulkMenu.js';
import { FOOD_INSTANT, CATEGORY_STAGED, stagedChanges, restage, overlay, photosOf } from '../menu/pendingEdit.js';
import { readStore99 } from '../menu/store99.js';
import { FoodOffer, FoodBogoOffer, FoodFreebieOffer } from '../offers/offers.models.js';
import { tellAdmins } from '../admin/lib/adminNotice.js';

/**
 * A restaurant partner's menu: categories (with sub-categories), dishes (with sizes and add-ons), add-ons, availability.
 *
 * OWNERSHIP. Every query carries the restaurant id from the token. A dish, category or add-on id that belongs to someone
 * else answers 404, never 403, so ids cannot be probed. Categories a restaurant may USE are its own plus the platform's
 * approved global ones; it may only EDIT its own, and only until an admin makes one global (`globalizedAt`).
 *
 * APPROVAL. A new dish, category or add-on is `pending` until an admin approves it, and customers see only approved ones.
 * An edit to an APPROVED dish or category (name, photo, price, sizes, category...) does not touch the live one: it waits as
 * `pendingEdit` and the live dish keeps selling as it is until an admin approves it (menu/pendingEdit.js). Stock on / off,
 * on / off the menu and serving hours apply at once. The owner sees their waiting values and a `review` state on top.
 * A dish can be created for several of the owner's outlets at once; each outlet gets its own pending copy for the admin.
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
const sentFile = (files, field) => Array.isArray(files) && files.some((x) => x.field === field); // a photo sent as a file has no text field beside it
// the same name whatever the case and however many spaces sit between the words
const nameRe = (name) => new RegExp(`^\\s*${String(name || '').trim().split(/\s+/).map((w) => esc(w)).join('\\s+')}\\s*$`, 'i');
const esc = (s) => String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const money = z.union([z.number(), z.string().trim().min(1)]).transform(Number).pipe(z.number().finite().min(0).max(MAX_PRICE));
const flag = z.union([z.boolean(), z.enum(['true', 'false'])]).transform((v) => v === true || v === 'true');
const idList = z.array(z.union([z.string(), z.object({}).passthrough()])).max(100);

const variantSchema = z.object({
    _id: z.string().optional(), name: z.string().trim().min(1).max(60),
    price: money.optional(), basePrice: money.nullish(),
    minOrderQuantity: z.union([z.null(), z.literal(''), z.number(), z.string()]).optional(), maxOrderQuantity: z.union([z.null(), z.literal(''), z.number(), z.string()]).optional(),
    addons: z.array(z.object({ addonId: z.string(), price: z.union([z.null(), money]).optional() }).strip()).max(50).optional(),
    addonIds: z.array(z.string()).max(50).optional(),
}).strip();

const foodSchema = z.object({
    name: z.string().trim().min(2).max(120), description: z.string().trim().max(1000), basePrice: money.nullish(), price: money.nullish(),
    variants: z.array(variantSchema).max(20), variantsEnabled: flag,
    image: z.any(), images: z.any(), foodType: z.enum(['Veg', 'Non-Veg']), isAvailable: flag, isActive: flag, isRecommended: flag,
    preparationTime: z.string().trim().max(40), categoryId: z.union([z.literal(''), z.string()]), categoryName: z.string().trim().max(100),
    // the Brand dropdown: a brand id, or '' / null for none
    itemBrandId: z.union([z.literal(''), z.string(), z.null()]),
    discountPercent: z.union([z.number(), z.string()]).transform(Number).pipe(z.number().min(0).max(100)),
    packagingCharge: z.object({ isEnabled: flag, amount: money, unitsPerCharge: z.union([z.number(), z.string()]).transform(Number).pipe(z.number().int().min(1).max(999)) }).partial(),
    priceIncludesGst: flag, freeDelivery: flag,
    // the 99 Store: put this dish on the shelf at a special price (never above its normal price or the admin's ceiling)
    showIn99Store: flag, store99Price: money.nullish(),
    availabilitySchedule: z.any(), availableDays: z.any(), mealTimes: z.any(), addonIds: z.any(), suggestedItemIds: idList,
    minOrderQuantity: z.any(), maxOrderQuantity: z.any(),
}).partial().strip();

/**
 * A deleted dish must not stay named by anything that points at it: other dishes' suggestions, the BOGO list, the free-item ladder
 * and dish-only coupons. A coupon that was for this one dish alone is switched off (it would otherwise turn into a coupon for every dish).
 */
export const dropDishReferences = async (restaurantId, dishId) => {
    const rid = new mongoose.Types.ObjectId(String(restaurantId)); const id = new mongoose.Types.ObjectId(String(dishId));
    await Promise.all([
        FoodItem.updateMany({ restaurantId: rid, suggestedItemIds: id }, { $pull: { suggestedItemIds: id } }),
        FoodBogoOffer.updateOne({ restaurantId: rid }, { $pull: { offers: { itemId: id } } }),
        FoodFreebieOffer.updateOne({ restaurantId: rid }, { $pull: { tiers: { rewardItemId: id } } }),
        FoodOffer.updateMany({ itemIds: [id] }, { $set: { status: 'inactive' } }),
    ]);
    await FoodOffer.updateMany({ itemIds: id }, { $pull: { itemIds: id } });
};

export const createPartnerMenu = ({ images = defaultImages, now = () => new Date() } = {}) => {
    const restaurant = async (rid) => {
        const r = await FoodRestaurant.findOne({ _id: oid(rid), deletedAt: null }).select('pureVegRestaurant').lean();
        if (!r) throw ApiError.notFound('Restaurant not found');
        return r;
    };

    // ------------------------------------------------------------------ categories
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
        const rows = await FoodCategory.find(filter).sort({ sortOrder: 1, name: 1 }).limit(limit).lean();
        if (q.compact === 'true' || q.compact === true) return { categories: rows.map((c) => ({ id: c._id, _id: c._id, name: c.name, parentId: c.parentId || null })) };
        let counts = new Map();
        if (q.withCounts === 'true' || q.withCounts === true) {
            const agg = await FoodItem.aggregate([{ $match: { restaurantId: oid(rid), categoryId: { $in: rows.map((c) => c._id) } } }, { $group: { _id: '$categoryId', n: { $sum: 1 } } }]);
            counts = new Map(agg.map((a) => [String(a._id), a.n]));
        }
        return { categories: rows.map((c) => ({ ...serializeCategory(c, q.withCounts ? counts.get(String(c._id)) || 0 : null) })).map((c) => ({ ...c, canDelete: c.canEdit && !(c.itemCount > 0) })) };
    };

    const checkParent = async (rid, parentId, selfId = null) => {
        if (!parentId) return null;
        if (!isObjectId(String(parentId))) throw ApiError.badRequest('Choose a valid parent category');
        if (selfId && String(selfId) === String(parentId)) throw ApiError.badRequest('A category cannot be its own parent');
        const parent = await FoodCategory.findOne({ _id: parentId, $or: [{ restaurantId: oid(rid) }, { $and: [{ $or: GLOBAL }, { $or: APPROVED }] }] }).lean();
        if (!parent) throw ApiError.badRequest('That parent category does not exist');
        if (parent.parentId) throw ApiError.badRequest('Categories can only be two levels deep');
        return parent._id;
    };

    // Against the restaurant's own categories AND the platform's approved ones it may already use (a second "Main Course" next to the admin's is a duplicate).
    const duplicateName = async (rid, name, exceptId = null, parentId = null) => FoodCategory.exists({
        $or: [{ restaurantId: oid(rid) }, { $and: [{ $or: GLOBAL }, { $or: APPROVED }] }], name: nameRe(name), parentId: parentId || null, ...(exceptId ? { _id: { $ne: exceptId } } : {}),
    });

    const createCategory = async (rid, body, files = []) => {
        await restaurant(rid);
        const c = parseWith(categorySchema, body);
        if (!c.name) throw ApiError.badRequest('Category name is required');
        if ((await FoodCategory.countDocuments({ restaurantId: oid(rid) })) >= MAX_CATEGORIES) throw ApiError.badRequest('You have reached the category limit');
        const parentId = await checkParent(rid, c.parentId);
        if (await duplicateName(rid, c.name, null, parentId)) throw ApiError.conflict('You already have a category with this name');
        const image = await images.one({ files, field: 'image', ref: c.image, folder: 'categories' });
        const doc = await FoodCategory.create({
            name: c.name, type: c.type || '', image: image || '', foodTypeScope: c.foodTypeScope || 'Both', isActive: c.isActive !== false, sortOrder: c.sortOrder || 0,
            parentId: parentId || undefined, restaurantId: oid(rid), createdByRestaurantId: oid(rid),
            approvalStatus: 'pending', isApproved: false, requestedAt: now(),
        });
        await tellAdmins('category', { name: doc.name, restaurantName: (await FoodRestaurant.findById(rid).select('restaurantName').lean())?.restaurantName, entityId: doc._id });
        return { category: serializeCategory(doc.toObject()) };
    };

    const ownCategory = async (rid, id) => {
        if (!isObjectId(String(id))) throw ApiError.notFound('Category not found');
        const c = await FoodCategory.findOne({ _id: id, restaurantId: oid(rid) });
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
        if (u.image !== undefined || sentFile(files, 'image')) set.image = await images.one({ files, field: 'image', ref: u.image, folder: 'categories', current: [c.image, ...(c.pendingEdit?.changes?.image ? [c.pendingEdit.changes.image] : [])].filter(Boolean) });
        for (const k of ['type', 'foodTypeScope']) if (u[k] !== undefined) set[k] = u[k];
        if (u.parentId !== undefined) {
            const parentId = await checkParent(rid, u.parentId || null, c._id);
            if (parentId && (await FoodCategory.exists({ parentId: c._id }))) throw ApiError.badRequest('This category has sub-categories, so it cannot go under another one');
            set.parentId = parentId || undefined;
        }
        for (const k of ['isActive', 'sortOrder']) if (u[k] !== undefined) c[k] = u[k]; // running the menu: applies at once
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
        const hadWaiting = c.pendingEdit?.status === 'pending';
        await c.save();
        if (!hadWaiting && c.pendingEdit?.status === 'pending') await tellAdmins('category', { name: c.name, restaurantName: (await FoodRestaurant.findById(rid).select('restaurantName').lean())?.restaurantName, entityId: c._id });
        return { category: serializeCategory(c.toObject()) };
    };

    const deleteCategory = async (rid, id) => {
        const c = await ownCategory(rid, id);
        if (c.globalizedAt) throw ApiError.forbidden('An admin controls this category now', { code: 'ADMIN_CONTROLLED' });
        if (await FoodItem.exists({ restaurantId: oid(rid), categoryId: c._id })) throw ApiError.conflict('Remove or move the dishes in this category first');
        if (await FoodCategory.exists({ parentId: c._id })) throw ApiError.conflict('Delete its sub-categories first');
        await FoodCategory.deleteOne({ _id: c._id, restaurantId: oid(rid) });
        return { deleted: true };
    };

    // ------------------------------------------------------------------ dishes
    const serializeFood = (raw) => {
        const { shown: it, review } = overlay(raw);
        return { ...it, images: photosOf(it), id: String(it._id), review, variants: (it.variants || []).map((v) => ({ ...v, id: String(v._id) })) };
    };

    const usableCategory = async (rid, categoryId) => {
        if (!isObjectId(String(categoryId))) throw ApiError.badRequest('Choose a valid category');
        const c = await FoodCategory.findOne({ _id: categoryId, $or: [{ restaurantId: oid(rid) }, { $and: [{ $or: GLOBAL }, { $or: APPROVED }] }] }).lean();
        if (!c) throw ApiError.badRequest('That category does not exist');
        return c;
    };

    const buildVariants = async (rid, input, existing = [], discount = 0, liveDiscount = 0) => {
        const seen = new Set();
        const known = new Map(existing.map((v) => [String(v._id), v]));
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
            // Same price and discount as the live size: keep what is charged (a stored price may be rounded), so nothing looks changed.
            const charged = prior && prior.price > 0 && Number(prior.basePrice) === base && discount === liveDiscount ? prior.price : round2(base * (1 - discount / 100));
            const ids = [...new Set([...(v.addonIds || []), ...pairs.map((p) => p.addonId)])];
            return {
                ...(prior ? { _id: prior._id } : {}), name: v.name, price: charged, basePrice: round2(base),
                minOrderQuantity: nullable(limits.minOrderQuantity ?? (v.minOrderQuantity === '' ? null : undefined)) ?? prior?.minOrderQuantity ?? null,
                maxOrderQuantity: nullable(limits.maxOrderQuantity ?? (v.maxOrderQuantity === '' ? null : undefined)) ?? prior?.maxOrderQuantity ?? null,
                addons: pairs, addonIds: ids,
            };
        });
        await assertVariantAddonsOwned(FoodAddon, rid, out);
        return out;
    };

    const applyFood = async (rid, doc, body, files, { creating }) => {
        const r = await restaurant(rid);
        const f = parseWith(foodSchema, body);
        const set = {};

        if (f.name !== undefined) set.name = f.name;
        if (f.description !== undefined) set.description = f.description;
        if (f.foodType !== undefined) {
            if (r.pureVegRestaurant && f.foodType !== 'Veg') throw ApiError.badRequest('A pure-veg restaurant can only add veg dishes');
            set.foodType = f.foodType;
        } else if (creating && r.pureVegRestaurant) set.foodType = 'Veg';
        for (const k of ['isAvailable', 'isActive', 'isRecommended', 'preparationTime', 'priceIncludesGst', 'freeDelivery']) if (f[k] !== undefined) set[k] = f[k];
        if (f.discountPercent !== undefined) set.discountPercent = f.discountPercent;

        if (f.categoryId !== undefined) {
            if (f.categoryId === '') { set.categoryId = undefined; set.categoryName = ''; }
            else {
                const c = await usableCategory(rid, f.categoryId);
                set.categoryId = c._id; set.categoryName = c.name;
            }
        }
        if (f.itemBrandId !== undefined) {
            // the dish's current brand (or the one waiting for approval) is accepted as it is, so editing other fields never fails
            set.itemBrandId = await usableBrandId(f.itemBrandId, { keepId: waitingBrand(doc) });
        }
        // Photos: `images` (up to 6, cover first) wins; a lone `image` replaces the cover and keeps the other photos. `image` is always images[0].
        const waitingPhotos = doc.pendingEdit?.status === 'pending' ? doc.pendingEdit.changes || {} : {};
        const knownPhotos = [...(doc.images || []), doc.image, ...(waitingPhotos.images || []), waitingPhotos.image].filter(Boolean);
        const livePhotos = photosOf(doc.toObject?.() || doc);
        if (f.images !== undefined || sentFile(files, 'images')) {
            const list = await images.many({ files, field: 'images', refs: f.images, folder: 'dishes', current: knownPhotos, max: 6 });
            if (JSON.stringify(list) !== JSON.stringify(livePhotos) || (doc.image || '') !== (list[0] || '')) { set.images = list; set.image = list[0] || ''; }
        } else if (f.image !== undefined || sentFile(files, 'image')) {
            const image = await images.one({ files, field: 'image', ref: f.image, folder: 'dishes', current: knownPhotos });
            set.image = image;
            const rest = livePhotos.filter((x) => x !== doc.image && x !== image);
            if (image && rest.length) set.images = [image, ...rest].slice(0, 6);
            else if (image && (doc.images || []).length) set.images = [image];
        }

        const variantsEnabled = f.variantsEnabled ?? (f.variants ? f.variants.length > 0 : doc.variantsEnabled);
        // what the owner sees now: the live values with any waiting change on top (a discount alone must not be applied to stale numbers)
        const waiting = doc.pendingEdit?.status === 'pending' ? doc.pendingEdit.changes || {} : {};
        const discount = f.discountPercent ?? waiting.discountPercent ?? doc.discountPercent ?? 0;
        if (f.variants !== undefined || f.variantsEnabled !== undefined || (variantsEnabled && f.discountPercent !== undefined)) {
            if (variantsEnabled) {
                const current = waiting.variants ?? (doc.variants || []).map((v) => v.toObject?.() || v);
                // the charged price of every size follows the dish's standing discount, as on the admin form
                const built = await buildVariants(rid, f.variants ?? current, doc.variants || [], discount, doc.discountPercent ?? 0);
                if (!built.length) throw ApiError.badRequest('Add at least one size, or turn sizes off');
                set.variants = built; set.variantsEnabled = true;
                set.basePrice = Math.min(...built.map((v) => v.basePrice)); set.price = Math.min(...built.map((v) => v.price));
            } else {
                set.variants = []; set.variantsEnabled = false;
            }
        }
        const discountOnly = f.basePrice === undefined && f.price === undefined && f.discountPercent !== undefined && !creating;
        const keptBase = discountOnly ? (waiting.basePrice ?? doc.basePrice ?? null) : null;
        if (!variantsEnabled && (f.basePrice !== undefined || f.price !== undefined || creating || (discountOnly && keptBase > 0))) {
            const base = f.basePrice ?? f.price ?? keptBase;
            if (base === undefined || base === null || !(base > 0)) throw ApiError.badRequest('Set a price greater than zero');
            set.basePrice = round2(base);
            // A form or sheet that sends the live price and discount back must not re-round what is charged.
            const unchanged = !creating && !doc.variantsEnabled && doc.price > 0 && Number(doc.basePrice) === base && discount === (doc.discountPercent ?? 0);
            set.price = unchanged ? doc.price : round2(base * (1 - discount / 100));
        }

        // ---- the 99 Store: on or off, and the special price (checked against the admin's ceiling and the dish's own price)
        if (f.showIn99Store !== undefined || f.store99Price !== undefined) {
            const store = await readStore99();
            const on = f.showIn99Store ?? doc.showIn99Store === true;
            if (!on) { set.showIn99Store = false; set.store99Price = null; }
            else {
                if (!store.active) throw ApiError.badRequest(`The ${store.name} is switched off right now.`, { code: 'STORE99_OFF' });
                if (doc.isCombo === true) throw ApiError.badRequest('A combo cannot be put on the shelf.', { code: 'STORE99_COMBO' });
                if (variantsEnabled) throw ApiError.badRequest('A dish sold by sizes cannot be put on the shelf. Turn sizes off, or sell one size.', { code: 'STORE99_VARIANTS' });
                if (doc.ninetyNineStoreExcluded === true) throw ApiError.badRequest('An admin has removed this dish from the shelf.', { code: 'STORE99_EXCLUDED' });
                const special = f.store99Price ?? doc.store99Price;
                if (special === undefined || special === null || !(special > 0)) throw ApiError.badRequest('Enter the special price for the shelf.', { code: 'STORE99_PRICE' });
                if (special > store.maxPrice) throw ApiError.badRequest(`The special price cannot be more than ₹${store.maxPrice}, the ceiling for the ${store.name}.`, { code: 'STORE99_CEILING' });
                const normal = set.price ?? doc.price;
                if (normal && special > normal) throw ApiError.badRequest('The special price cannot be more than the normal price.', { code: 'STORE99_ABOVE_NORMAL' });
                set.showIn99Store = true; set.store99Price = round2(special);
            }
        }

        const quantity = normalizeOrderQuantityInput(f);
        if (quantity) Object.assign(set, quantity);
        assertOrderQuantityRange({ minOrderQuantity: set.minOrderQuantity ?? doc.minOrderQuantity, maxOrderQuantity: set.maxOrderQuantity ?? doc.maxOrderQuantity }, { label: set.name || doc.name });
        if (f.packagingCharge) set.packagingCharge = { ...(doc.packagingCharge?.toObject?.() || {}), ...f.packagingCharge };
        const schedule = normalizeAvailabilityScheduleInput(f.availabilitySchedule);
        if (schedule !== undefined) set.availabilitySchedule = schedule;
        const servedDays = normalizeAvailableDaysInput(f.availableDays);
        if (servedDays !== undefined) set.availableDays = servedDays;
        const servedMeals = normalizeMealTimesInput(f.mealTimes);
        if (servedMeals !== undefined) set.mealTimes = servedMeals;
        const addons = await normalizeAddonIdsInput(FoodAddon, rid, f);
        if (addons) set.addonIds = addons.addonIds;
        if (f.suggestedItemIds !== undefined) {
            const ids = [...new Set(f.suggestedItemIds.map((x) => (typeof x === 'string' ? x : String(x?._id ?? x?.id ?? ''))).filter(Boolean))];
            if (ids.some((x) => !isObjectId(x))) throw ApiError.badRequest('One or more suggested dishes are not valid');
            if (ids.length && (await FoodItem.countDocuments({ _id: { $in: ids }, restaurantId: oid(rid) })) !== ids.length) throw ApiError.badRequest('Suggested dishes must be your own dishes');
            set.suggestedItemIds = ids;
        }

        if (!creating && (set.name !== undefined || 'categoryId' in set)) {
            // A rename (or a move) must not land on another dish of the same name in the same category, as when creating.
            const name = set.name ?? doc.name; const categoryId = 'categoryId' in set ? set.categoryId : doc.categoryId;
            if (String(name).toLowerCase() !== String(doc.name).toLowerCase() || String(categoryId ?? '') !== String(doc.categoryId ?? '')) {
                if (await FoodItem.exists({ _id: { $ne: doc._id }, restaurantId: oid(rid), name: nameRe(name), categoryId: categoryId ?? null })) throw ApiError.conflict('You already have a dish with this name in this category');
            }
        }

        if (!Object.keys(set).length) throw ApiError.badRequest('Nothing to update');
        if (!creating && doc.approvalStatus === 'approved') {
            // A live dish keeps selling as it is; what changed waits for the admin, and only the day-to-day switches apply now.
            const { changed, same } = stagedChanges(doc, set, FOOD_INSTANT);
            doc.set(Object.fromEntries(Object.entries(set).filter(([k]) => FOOD_INSTANT.has(k))));
            restage(doc, changed, same, now());
            return doc;
        }
        if (creating || doc.approvalStatus === 'rejected') Object.assign(set, { approvalStatus: 'pending', requestedAt: now(), rejectionReason: '' });
        doc.set(set);
        return doc;
    };

    const createFood = async (rid, body, files = []) => {
        if ((await FoodItem.countDocuments({ restaurantId: oid(rid) })) >= MAX_ITEMS) throw ApiError.badRequest('You have reached the dish limit');
        const doc = new FoodItem({ restaurantId: oid(rid), name: 'pending', price: 0 });
        await applyFood(rid, doc, body, files, { creating: true });
        const dupe = await FoodItem.exists({ restaurantId: oid(rid), name: nameRe(doc.name), categoryId: doc.categoryId ?? null });
        if (dupe) throw ApiError.conflict('You already have a dish with this name in this category');
        await doc.save();
        await tellAdmins('dish', { name: doc.name, restaurantName: (await FoodRestaurant.findById(rid).select('restaurantName').lean())?.restaurantName, entityId: doc._id });
        return { food: serializeFood(doc.toObject()) };
    };

    const ownFood = async (rid, id) => {
        if (!isObjectId(String(id))) throw ApiError.notFound('Dish not found');
        const doc = await FoodItem.findOne({ _id: id, restaurantId: oid(rid) });
        if (!doc) throw ApiError.notFound('Dish not found');
        return doc;
    };

    const updateFood = async (rid, id, body, files = []) => {
        const doc = await ownFood(rid, id);
        const hadWaiting = doc.pendingEdit?.status === 'pending' || doc.approvalStatus === 'pending';
        await applyFood(rid, doc, body, files, { creating: false });
        await doc.save();
        if (!hadWaiting && (doc.pendingEdit?.status === 'pending' || doc.approvalStatus === 'pending')) await tellAdmins('dish', { name: doc.name, restaurantName: (await FoodRestaurant.findById(rid).select('restaurantName').lean())?.restaurantName, entityId: doc._id });
        return { food: serializeFood(doc.toObject()) };
    };

    const deleteFood = async (rid, id) => {
        const doc = await ownFood(rid, id);
        await FoodItem.deleteOne({ _id: doc._id, restaurantId: oid(rid) });
        await dropDishReferences(rid, doc._id);
        return { deleted: true };
    };

    /** The owner's whole menu in the sections shape the panels read: a section per category, sub-categories nested. */
    const menu = async (rid, q = {}) => {
        await restaurant(rid);
        const items = await FoodItem.find({ restaurantId: oid(rid) }).sort({ name: 1 }).lean();
        const cats = await FoodCategory.find({ _id: { $in: [...new Set(items.map((i) => i.categoryId && String(i.categoryId)).filter(Boolean))] } }).lean();
        const parentIds = [...new Set(cats.map((c) => c.parentId && String(c.parentId)).filter(Boolean))];
        const parents = parentIds.length ? await FoodCategory.find({ _id: { $in: parentIds } }).lean() : [];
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
        return { menu: { sections: out } };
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
        const [rows, total] = await Promise.all([FoodAddon.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(), FoodAddon.countDocuments(filter)]);
        return { addons: rows.map(serializeAddon), pagination: { total, page, limit, pages: Math.max(1, Math.ceil(total / limit)) } };
    };

    const duplicateAddon = async (rid, name, exceptId = null) => FoodAddon.exists({
        restaurantId: oid(rid), isDeleted: { $ne: true }, $or: [{ 'draft.name': nameRe(name) }, { 'published.name': nameRe(name) }], ...(exceptId ? { _id: { $ne: exceptId } } : {}),
    });

    const addonPayload = async (a, current, files, rid) => {
        const image = a.image !== undefined || sentFile(files, 'image') ? await images.one({ files, field: 'image', ref: a.image, folder: 'addons', current: [current?.image].filter(Boolean) }) : current?.image || '';
        const list = a.images !== undefined ? await images.many({ files: [], field: 'images', refs: a.images, folder: 'addons', current: current?.images || [], max: 5 }) : current?.images || [];
        return { name: a.name ?? current?.name, description: a.description ?? current?.description ?? '', price: a.price ?? current?.price, image: image || list[0] || '', images: list.length ? list : image ? [image] : [] };
    };

    const createAddon = async (rid, body, files = []) => {
        await restaurant(rid);
        const a = parseWith(addonSchema, body);
        if (!a.name || a.price === undefined) throw ApiError.badRequest('An add-on needs a name and a price');
        if ((await FoodAddon.countDocuments({ restaurantId: oid(rid), isDeleted: { $ne: true } })) >= MAX_ADDONS) throw ApiError.badRequest('You have reached the add-on limit');
        if (await duplicateAddon(rid, a.name)) throw ApiError.conflict('You already have an add-on with this name');
        const doc = await FoodAddon.create({ restaurantId: oid(rid), draft: await addonPayload(a, null, files, rid), approvalStatus: 'pending', requestedAt: now(), isAvailable: a.isAvailable !== false });
        await tellAdmins('dish', { name: `${a.name} (add-on)`, restaurantName: (await FoodRestaurant.findById(rid).select('restaurantName').lean())?.restaurantName, entityId: doc._id });
        return { addon: serializeAddon(doc.toObject()) };
    };

    const ownAddon = async (rid, id) => {
        if (!isObjectId(String(id))) throw ApiError.notFound('Add-on not found');
        const doc = await FoodAddon.findOne({ _id: id, restaurantId: oid(rid), isDeleted: { $ne: true } });
        if (!doc) throw ApiError.notFound('Add-on not found');
        return doc;
    };

    const updateAddon = async (rid, id, body, files = []) => {
        const doc = await ownAddon(rid, id);
        const a = parseWith(addonSchema, body);
        if (a.name !== undefined && nameRe(a.name).test(doc.draft?.name || '') === false && (await duplicateAddon(rid, a.name, doc._id))) throw ApiError.conflict('You already have an add-on with this name');
        const contentChanged = ['name', 'description', 'price', 'image', 'images'].some((k) => a[k] !== undefined) || sentFile(files, 'image');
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
        await FoodItem.updateMany({ restaurantId: oid(rid) }, { $pull: { addonIds: doc._id, 'variants.$[].addonIds': doc._id, 'variants.$[].addons': { addonId: doc._id } } });
        return { deleted: true };
    };

    // ------------------------------------------------------------------ bulk menu upload (sheet)
    /** GET /bulk-upload/template[?format=csv]: the old sheet, pre-filled with the restaurant's dishes. */
    const bulkTemplate = async (rid, format = 'xlsx') => {
        await restaurant(rid);
        const items = await FoodItem.find({ restaurantId: oid(rid) }).sort({ categoryName: 1, name: 1 }).limit(MAX_ITEMS).lean();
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
        const all = await FoodItem.find({ restaurantId: oid(rid) }).limit(MAX_ITEMS + 1);
        const byName = new Map();
        for (const d of all) { if (d.isCombo) continue; const k = d.name.trim().toLowerCase(); byName.set(k, [...(byName.get(k) || []), d]); }
        const cats = await FoodCategory.find({ $or: [{ restaurantId: oid(rid) }, { $and: [{ $or: GLOBAL }, { $or: APPROVED }] }], isActive: { $ne: false } }).lean();
        const catByName = new Map();
        // the restaurant's own category wins over a global one of the same name (own ones are set last)
        for (const c of [...cats].sort((a, b) => (a.restaurantId ? 1 : 0) - (b.restaurantId ? 1 : 0))) catByName.set(c.name.trim().toLowerCase(), c);
        const newCats = new Map();
        const ownCatCount = await FoodCategory.countDocuments({ restaurantId: oid(rid) });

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
            const doc = existing || new FoodItem({ restaurantId: oid(rid), name: 'pending', price: 0 });
            try {
                await applyFood(rid, doc, body, [], { creating: !existing });
                if (cat.planned) {
                    const moved = String(doc.categoryId || '') !== String(cat._id);
                    // A live dish moved to another category waits for the admin like any other change; it keeps its category meanwhile.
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
        if (catDocs.length) await FoodCategory.insertMany(catDocs);
        try {
            if (creates.length) await FoodItem.insertMany(creates.map((c) => c.doc), { ordered: true });
        } catch (err) {
            await FoodItem.deleteMany({ _id: { $in: creates.map((c) => c.doc._id) }, restaurantId: oid(rid) });
            if (catDocs.length) await FoodCategory.deleteMany({ _id: { $in: catDocs.map((c) => c._id) }, restaurantId: oid(rid) });
            throw err;
        }
        for (const u of updates) await u.doc.save();
        return {
            applied: true, total, success: creates.length + updates.length, failed: 0, created: creates.length, updated: updates.length,
            categoriesCreated: catDocs.length, pendingApproval: [...creates, ...updates].filter((x) => x.doc.approvalStatus === 'pending').length,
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
        'preparationTime', 'categoryId', 'discountPercent', 'packagingCharge', 'priceIncludesGst', 'freeDelivery', 'availabilitySchedule', 'availableDays', 'mealTimes', 'addonIds',
        'suggestedItemIds', 'minOrderQuantity', 'maxOrderQuantity'];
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
                if (!doc.isModified()) continue;
                await doc.validate();
                changed.push(doc);
            } catch (err) {
                if (!(err instanceof ApiError) && err?.name !== 'ValidationError') throw err;
                errors.push({ index, id, name: raw?.name || '', error: err.message });
            }
        }
        if (errors.length) throw ApiError.badRequest(`${errors.length} dish${errors.length === 1 ? '' : 'es'} could not be saved; nothing was changed`, { code: 'MENU_INVALID', details: { errors } });
        for (const d of changed) await d.save();
        return { updated: changed.length, pendingApproval: changed.filter((d) => d.approvalStatus === 'pending' || d.pendingEdit?.status === 'pending').length, ...(await menu(rid)) };
    };

    // ------------------------------------------------------------------ the same category or dish for several outlets
    /** The owner's OTHER approved outlets (same phone): the ones a category or dish can also be created for. */
    const siblingOutlets = async (rid) => {
        const me = await FoodRestaurant.findOne({ _id: oid(rid), deletedAt: null }).select('ownerPhoneLast10').lean();
        if (!me) throw ApiError.notFound('Restaurant not found');
        if (!me.ownerPhoneLast10) return [];
        return FoodRestaurant.find({ ownerPhoneLast10: me.ownerPhoneLast10, deletedAt: null, status: 'approved', _id: { $ne: me._id } }).select('restaurantName outletName').sort({ restaurantName: 1 }).lean();
    };

    /** `outletIds` is 'all' or a list of ids; every one must be another approved outlet of this owner, or nothing is created. */
    const targetOutlets = async (rid, outletIds) => {
        if (!outletIds || (Array.isArray(outletIds) && !outletIds.length)) return [];
        const sibs = await siblingOutlets(rid);
        if (outletIds === 'all') return sibs;
        const by = new Map(sibs.map((o) => [String(o._id), o]));
        const out = [];
        for (const id of new Set(outletIds.map(String))) {
            if (!by.has(id)) throw ApiError.badRequest('One of the chosen outlets is not an approved outlet on your account', { code: 'BAD_OUTLET' });
            out.push(by.get(id));
        }
        return out;
    };

    /** The category in the target outlet that matches `cat`: a global one is shared as it is; an own one is found by name, else created there (pending). */
    const categoryFor = async (targetId, cat) => {
        if (!cat) return '';
        if (!cat.restaurantId) return String(cat._id);
        const parent = cat.parentId ? await FoodCategory.findById(cat.parentId).lean() : null;
        const parentId = parent ? await categoryFor(targetId, parent) : null;
        const found = await FoodCategory.findOne({ restaurantId: oid(targetId), name: new RegExp(`^${esc(cat.name)}$`, 'i'), parentId: parentId || null }).lean();
        if (found) return String(found._id);
        const made = await createCategory(targetId, { name: cat.name, type: cat.type || '', foodTypeScope: cat.foodTypeScope || 'Both', image: cat.image || '', ...(parentId ? { parentId } : {}) });
        return String(made.category.id);
    };

    const copyResult = async (targets, make) => {
        const copies = [];
        for (const t of targets) {
            const base = { outletId: String(t._id), name: t.restaurantName };
            try { copies.push({ ...base, ok: true, ...(await make(t)) }); } catch (err) {
                if (!(err instanceof ApiError) && err?.name !== 'ValidationError') throw err;
                copies.push({ ...base, ok: false, error: err.message });
            }
        }
        return copies;
    };

    /** POST /categories with `outletIds`: the category here, and a pending copy in each chosen outlet. Chosen outlets are checked first. */
    const createCategoryEverywhere = async (rid, body, files, outletIds) => {
        const targets = await targetOutlets(rid, outletIds);
        const first = await createCategory(rid, body, files);
        const raw = await FoodCategory.findById(first.category.id).lean();
        const copies = await copyResult(targets, async (t) => ({ id: await categoryFor(t._id, raw) }));
        return { ...first, copies };
    };

    /**
     * POST /foods with `outletIds`: the dish here, and a pending copy in each chosen outlet (each is approved on its own). A copy gets the
     * same name, picture, price and sizes, in the matching category of that outlet. Add-ons belong to one outlet, so they are not copied.
     */
    const createFoodEverywhere = async (rid, body, files, outletIds) => {
        const targets = await targetOutlets(rid, outletIds);
        const first = await createFood(rid, body, files);
        const f = first.food;
        const cat = f.categoryId ? await FoodCategory.findById(f.categoryId).lean() : null;
        const copies = await copyResult(targets, async (t) => {
            const variants = (f.variants || []).map((v) => ({ name: v.name, basePrice: v.basePrice ?? v.price, minOrderQuantity: v.minOrderQuantity ?? '', maxOrderQuantity: v.maxOrderQuantity ?? '' }));
            const made = await createFood(t._id, {
                name: f.name, description: f.description || '', foodType: f.foodType, image: f.image || '', images: f.images || [], preparationTime: f.preparationTime || '',
                categoryId: await categoryFor(t._id, cat), discountPercent: f.discountPercent || 0, priceIncludesGst: f.priceIncludesGst ?? false,
                ...(f.variantsEnabled ? { variantsEnabled: true, variants } : { basePrice: f.basePrice ?? f.price }),
                minOrderQuantity: f.minOrderQuantity, maxOrderQuantity: f.maxOrderQuantity, packagingCharge: f.packagingCharge || {},
            }, []);
            return { id: String(made.food.id) };
        });
        return { ...first, copies };
    };

    /** POST /item-extras with `outletIds`: the add-on here, and a pending copy in each chosen outlet (each is approved on its own). */
    const createAddonEverywhere = async (rid, body, files, outletIds) => {
        const targets = await targetOutlets(rid, outletIds);
        const first = await createAddon(rid, body, files);
        const a = first.addon;
        const copies = await copyResult(targets, async (t) => {
            const made = await createAddon(t._id, { name: a.name, description: a.description || '', price: a.price, image: a.image || '', isAvailable: a.isAvailable }, []);
            return { id: String(made.addon.id) };
        });
        return { ...first, copies };
    };

    return {
        bulkTemplate, bulkUpload, saveMenu,
        siblingOutlets, createCategoryEverywhere, createFoodEverywhere, createAddonEverywhere,
        listCategories, createCategory, updateCategory, deleteCategory,
        createFood, updateFood, deleteFood, menu,
        listAddons, createAddon, updateAddon, deleteAddon,
    };
};
