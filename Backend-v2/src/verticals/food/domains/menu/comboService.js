import mongoose from 'mongoose';
import { z } from 'zod';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { FoodItem } from './food.model.js';
import { FoodCategory } from './category.model.js';
import { FoodRestaurant } from '../restaurants/restaurant.model.js';
import { stagedChanges, mergePending, overlay } from './pendingEdit.js';
import { tellAdmins } from '../admin/lib/adminNotice.js';
import {
    MAX_COMBOS_PER_RESTAURANT, componentKey, normalizeComboComponents, validateComboComposition, computeComponentTotal,
    validateComboPrice, computeComboSaving, allocateComboPrice, resolveComboState,
} from './combo.js';

/**
 * Combos as stored: an ordinary FoodItem (collection food_items) with `isCombo: true` and `comboComponents`, so menu, cart,
 * checkout, commission and POS treat it as the one dish the customer ordered (old behaviour, same fields).
 *
 * A restaurant's save (create or edit) puts the combo in the normal approval queue (`pending`), exactly like a new dish; an
 * admin's save is approved at once. Price rules: above zero, strictly cheaper than the components bought separately;
 * every catalogue component must be one of THIS restaurant's dishes, not itself a combo, and on the menu.
 *
 * Visibility is decided when the menu is READ (not by a sync job), so it can never drift: a component that is deleted,
 * delisted, unapproved or lost its size hides the combo; one out of stock shows the combo as unavailable; checkout refuses
 * both (`assertCombosOrderable`).
 */
const oid = (v) => new mongoose.Types.ObjectId(String(v));
const isId = (v) => mongoose.Types.ObjectId.isValid(String(v ?? '')) && String(v).length === 24;
const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const GLOBAL = [{ restaurantId: { $exists: false } }, { restaurantId: null }];
const APPROVED = [{ approvalStatus: 'approved' }, { approvalStatus: { $exists: false }, isApproved: { $ne: false } }];

const comboBody = z.object({
    name: z.string().trim().min(2, 'Give the combo a name.').max(120),
    description: z.string().trim().max(1000).optional().default(''),
    comboPrice: z.union([z.number(), z.string().trim().min(1)]).transform(Number),
    components: z.array(z.any()).max(100),
    // the selling window, the stock and the on / off switch (all optional; an edit that leaves them out keeps what is stored)
    startDate: z.union([z.string().trim(), z.null()]).optional(), endDate: z.union([z.string().trim(), z.null()]).optional(),
    availableQuantity: z.union([z.number(), z.string().trim(), z.null()]).optional(),
    isActive: z.union([z.boolean(), z.enum(['true', 'false'])]).transform((v) => v === true || v === 'true').optional(),
    image: z.any().optional(),
    categoryId: z.union([z.literal(''), z.string()]).optional(),
    isAvailable: z.union([z.boolean(), z.enum(['true', 'false'])]).transform((v) => v === true || v === 'true').optional(),
}).strip();

// ------------------------------------------------------------------------------------------------ read-time state
/** The live state of every catalogue dish the given combos are made of, one query for all of them. */
export const componentStates = async (combos = []) => {
    const ids = [...new Set(combos.flatMap((c) => (c.comboComponents || []).map((x) => x.itemId && String(x.itemId)).filter(Boolean)))].filter(isId);
    if (!ids.length) return new Map();
    const rows = await FoodItem.find({ _id: { $in: ids } }).select('restaurantId isActive isAvailable approvalStatus variants._id').lean();
    return new Map(rows.map((r) => [String(r._id), { ...r, variantIds: (r.variants || []).map((v) => String(v._id)) }]));
};

/** combo id -> { hidden, available, blockedBy } for every combo in `items` (non-combos are ignored). */
export const comboStates = async (items = [], at = new Date()) => {
    const combos = items.filter((i) => i?.isCombo === true);
    if (!combos.length) return new Map();
    const states = await componentStates(combos);
    return new Map(combos.map((c) => [String(c._id), resolveComboState(c, states, at)]));
};

/** For customer reads: drop hidden combos, mark blocked ones unavailable. Returns a new array. */
export const applyComboVisibility = async (items = []) => {
    const states = await comboStates(items);
    if (!states.size) return items;
    return items.flatMap((i) => {
        const s = states.get(String(i._id));
        if (!s) return [i];
        if (s.hidden) return [];
        return [s.available ? i : { ...i, isAvailable: false, comboBlockedBy: s.blockedBy }];
    });
};

/** Checkout: a combo whose parts cannot all be made is refused, never half-delivered. */
export const assertCombosOrderable = async (items = []) => {
    const states = await comboStates(items);
    for (const i of items) {
        const s = states.get(String(i._id));
        if (s && !s.available) throw ApiError.badRequest(`"${i.name}" is currently unavailable`, { code: 'COMBO_UNAVAILABLE' });
    }
};

// ------------------------------------------------------------------------------------------------ combo stock
/**
 * Take stock for the combo lines of an order, atomically: `comboStock` only goes down when there is enough left, so two customers cannot both
 * get the last one. A combo with no limit (comboStock null) is not touched. Returns what was taken, for `giveBackComboStock`; when one combo
 * cannot be covered everything taken so far is given back and the order is refused with how many are left.
 */
export const takeComboStock = async (lines = []) => {
    const need = new Map();
    for (const l of lines) if (l?.isCombo === true && l.itemId) need.set(String(l.itemId), (need.get(String(l.itemId)) || 0) + (Number(l.quantity) || 1));
    const taken = [];
    for (const [id, qty] of need) {
        const r = await FoodItem.updateOne({ _id: id, isCombo: true, comboStock: { $ne: null, $gte: qty } }, { $inc: { comboStock: -qty } });
        if (r.modifiedCount) { taken.push({ id, qty }); continue; }
        const cur = await FoodItem.findById(id).select('comboStock name').lean();
        if (cur && cur.comboStock !== null && cur.comboStock !== undefined) {
            await giveBackComboStock(taken);
            throw ApiError.conflict(cur.comboStock > 0 ? `Only ${cur.comboStock} left of "${cur.name}"` : `"${cur.name}" is sold out`, { code: 'COMBO_SOLD_OUT', details: { itemId: id, left: cur.comboStock } });
        }
    }
    return taken;
};

/** Put stock back (a cancelled order, or an order that could not be placed). Never above the most the combo was set to. */
export const giveBackComboStock = async (taken = []) => {
    for (const t of taken) {
        await FoodItem.updateOne({ _id: t.id, comboStock: { $ne: null }, comboStockTotal: { $ne: null } }, [{ $set: { comboStock: { $min: [{ $add: ['$comboStock', t.qty] }, '$comboStockTotal'] } } }]);
        await FoodItem.updateOne({ _id: t.id, comboStock: { $ne: null }, comboStockTotal: null }, { $inc: { comboStock: t.qty } });
    }
};

/** The stock an order holds, from the order's own lines. */
export const comboLinesOf = (order) => (order?.items || []).filter((i) => i?.isCombo === true).map((i) => ({ id: String(i.itemId), qty: Number(i.quantity) || 1 }));

// ------------------------------------------------------------------------------------------------ the service
export const createComboService = ({ images, now = () => new Date() } = {}) => {
    const unitPriceFor = (doc, variantId) => {
        if (variantId) {
            if (doc.variantsEnabled === false) return null;
            const v = (doc.variants || []).find((x) => String(x._id) === String(variantId));
            return v && Number.isFinite(Number(v.price)) ? Number(v.price) : null;
        }
        return Number(doc.price) || 0;
    };

    const resolveComponents = async (rid, components) => {
        const real = components.filter((c) => c.itemId);
        if (real.some((c) => !isId(c.itemId) || (c.variantId && !isId(c.variantId)))) throw ApiError.badRequest('One of the chosen dishes is not valid.');
        const docs = real.length ? await FoodItem.find({ _id: { $in: [...new Set(real.map((c) => String(c.itemId)))] }, restaurantId: oid(rid) })
            .select('name price variants variantsEnabled isActive isAvailable approvalStatus isCombo categoryId categoryName foodType image').lean() : [];
        const byId = new Map(docs.map((d) => [String(d._id), d]));
        const priceByKey = new Map();
        for (const c of real) {
            const d = byId.get(String(c.itemId));
            // Another restaurant's dish answers exactly like a missing one: ids cannot be probed.
            if (!d || d.isActive === false) throw ApiError.badRequest('One of the chosen dishes is no longer on your menu. Remove it and try again.');
            if (d.isCombo) throw ApiError.badRequest(`"${d.name}" is itself a combo. A combo cannot contain another combo.`);
            const unit = unitPriceFor(d, c.variantId);
            if (unit === null) throw ApiError.badRequest(`That size is no longer available on "${d.name}".`);
            priceByKey.set(componentKey(c), unit);
        }
        return { byId, priceByKey };
    };

    const usableCategory = async (rid, categoryId) => {
        if (!isId(categoryId)) throw ApiError.badRequest('Choose a valid category');
        const c = await FoodCategory.findOne({ _id: categoryId, $or: [{ restaurantId: oid(rid) }, { $and: [{ $or: GLOBAL }, { $or: APPROVED }] }] }).lean();
        if (!c) throw ApiError.badRequest('That category does not exist');
        return c;
    };

    // The owner sees their waiting change on top of the live combo, with where that review stands.
    const view = (raw, state = null) => {
        const { shown: doc, review } = overlay(raw);
        return {
            ...doc, id: String(doc._id), review,
            saving: computeComboSaving(doc.formulationStrikePrice || 0, doc.price),
            ...(state ? { comboState: state } : {}),
        };
    };

    const list = async (rid) => {
        const rows = await FoodItem.find({ restaurantId: oid(rid), isCombo: true }).sort({ createdAt: -1 }).limit(MAX_COMBOS_PER_RESTAURANT * 2).lean();
        const states = await comboStates(rows);
        return { combos: rows.map((r) => view(r, states.get(String(r._id)))) };
    };

    const get = async (rid, comboId) => {
        if (!isId(comboId)) throw ApiError.notFound('Combo not found');
        const doc = await FoodItem.findOne({ _id: comboId, restaurantId: oid(rid), isCombo: true }).lean();
        if (!doc) throw ApiError.notFound('Combo not found');
        return doc;
    };

    /** Create (no comboId) or replace a combo. `role` ADMIN approves at once; RESTAURANT sends it for approval. */
    const save = async (rid, raw, { comboId = null, role = 'RESTAURANT' } = {}) => {
        // Unknown combo first (404), then what was sent (400).
        const existing = comboId ? await get(rid, comboId) : null;
        const parsed = comboBody.safeParse(raw || {});
        if (!parsed.success) throw ApiError.badRequest(parsed.error.issues[0]?.message || 'Check the combo details', { code: 'VALIDATION_ERROR' });
        const b = parsed.data;
        if (!existing && (await FoodItem.countDocuments({ restaurantId: oid(rid), isCombo: true })) >= MAX_COMBOS_PER_RESTAURANT) {
            throw ApiError.conflict(`You can have at most ${MAX_COMBOS_PER_RESTAURANT} combos. Delete one first.`, { code: 'COMBO_LIMIT' });
        }
        const components = normalizeComboComponents(b.components);
        const composition = validateComboComposition(components);
        if (!composition.ok) throw ApiError.badRequest(composition.reason, { code: 'COMBO_COMPOSITION' });
        const { byId, priceByKey } = await resolveComponents(rid, components);
        const componentTotal = computeComponentTotal(components, priceByKey);
        const priceCheck = validateComboPrice(b.comboPrice, componentTotal);
        if (!priceCheck.ok) throw ApiError.badRequest(priceCheck.reason, { code: 'COMBO_PRICE' });
        const price = round2(b.comboPrice);
        const allocation = allocateComboPrice(components, priceByKey, price);
        const share = new Map(allocation.map((a) => [a.key, a]));

        const firstDoc = components.filter((c) => c.itemId).map((c) => byId.get(String(c.itemId))).find(Boolean) || null;
        const category = b.categoryId ? await usableCategory(rid, b.categoryId) : null;
        const fallbackImage = existing?.image || firstDoc?.image || '';
        let image = fallbackImage;
        if (b.image !== undefined && b.image !== null && b.image !== '' && images) {
            image = await images.one({ files: [], field: 'image', ref: b.image, folder: 'dishes', current: [existing?.image, ...[...byId.values()].map((d) => d.image)].filter(Boolean) }) || fallbackImage;
        }

        const at = now();
        const when = (v, label) => {
            if (v === undefined) return undefined;
            if (v === null || v === '') return null;
            const d = new Date(v);
            if (Number.isNaN(d.getTime())) throw ApiError.badRequest(`${label} is not a valid date`, { code: 'COMBO_DATES' });
            return d;
        };
        const startDate = when(b.startDate, 'The start date');
        const endDate = when(b.endDate, 'The end date');
        const startNow = startDate === undefined ? existing?.comboStartDate ?? null : startDate;
        const endNow = endDate === undefined ? existing?.comboEndDate ?? null : endDate;
        if (startNow && endNow && endNow <= startNow) throw ApiError.badRequest('The end date must be after the start date', { code: 'COMBO_DATES' });
        if (endDate && endDate <= at) throw ApiError.badRequest('The end date has already passed', { code: 'COMBO_DATES' });
        let stock; // undefined: keep what is stored
        if (b.availableQuantity !== undefined) {
            if (b.availableQuantity === null || b.availableQuantity === '') stock = null;
            else {
                const n = Number(b.availableQuantity);
                if (!Number.isInteger(n) || n < 0 || n > 1_000_000) throw ApiError.badRequest('Available quantity must be a whole number, 0 or more', { code: 'COMBO_QUANTITY' });
                stock = n;
            }
        }
        const fields = {
            restaurantId: oid(rid), name: b.name, description: b.description, image,
            categoryId: category?._id || firstDoc?.categoryId || null, categoryName: category?.name || firstDoc?.categoryName || '',
            foodType: [...byId.values()].some((d) => d.foodType === 'Non-Veg') ? 'Non-Veg' : 'Veg',
            isCombo: true,
            comboComponents: components.map((c) => {
                const d = c.itemId ? byId.get(String(c.itemId)) : null;
                const v = d && c.variantId ? (d.variants || []).find((x) => String(x._id) === String(c.variantId)) : null;
                const s = share.get(componentKey(c));
                return {
                    itemId: c.itemId ? oid(c.itemId) : null, variantId: c.variantId ? oid(c.variantId) : null, quantity: c.quantity,
                    nameSnapshot: d?.name || c.manualName || '', variantNameSnapshot: v?.name || '',
                    listUnitPrice: s?.listUnitPrice ?? 0, allocatedLineTotal: s?.comboLineTotal ?? 0,
                };
            }),
            price, basePrice: price, formulationPrice: price, formulationStrikePrice: componentTotal, formulationPercent: 0,
            formulationMarkupPercent: 0, formulationDiscountPercent: 0,
            discountPercent: componentTotal > 0 ? Math.round(((componentTotal - price) / componentTotal) * 10000) / 100 : 0,
            variantsEnabled: false, variants: [], isActive: b.isActive ?? existing?.isActive ?? true,
            isAvailable: b.isAvailable === false ? false : true, comboAutoDisabled: false,
            comboStartDate: startNow, comboEndDate: endNow,
            ...(stock !== undefined ? { comboStock: stock, comboStockTotal: stock } : {}),
            ...(role === 'ADMIN'
                ? { approvalStatus: 'approved', approvedAt: at, rejectionReason: '' }
                : { approvalStatus: 'pending', requestedAt: at, rejectionReason: '' }),
        };
        // An owner's edit of a LIVE (approved) combo does not touch it: what the customer sees (name, picture, price, dishes) waits for the admin as `pendingEdit`
        // while the combo keeps selling as it is. The day-to-day switches (on / off, stock, the selling window) apply at once.
        let saved;
        if (existing && role !== 'ADMIN' && existing.approvalStatus === 'approved') {
            const INSTANT = ['isActive', 'isAvailable', 'comboStartDate', 'comboEndDate', 'comboStock', 'comboStockTotal', 'comboAutoDisabled'];
            const KEEP = new Set(['restaurantId', 'isCombo', 'approvalStatus', 'requestedAt', 'approvedAt', 'rejectionReason', 'variantsEnabled', 'variants', 'formulationMarkupPercent', 'formulationDiscountPercent', 'formulationPercent', 'formulationPrice']);
            const instant = Object.fromEntries(INSTANT.filter((k) => fields[k] !== undefined).map((k) => [k, fields[k]]));
            const reviewed = Object.fromEntries(Object.entries(fields).filter(([k]) => !INSTANT.includes(k) && !KEEP.has(k)));
            const { changed, same } = stagedChanges(existing, reviewed, new Set());
            const pending = mergePending(existing.pendingEdit, changed, same, at);
            saved = await FoodItem.findOneAndUpdate({ _id: existing._id, restaurantId: oid(rid), isCombo: true }, pending ? { $set: { ...instant, pendingEdit: pending } } : { $set: instant, $unset: { pendingEdit: 1 } }, { new: true, runValidators: true }).lean();
        } else {
            saved = existing
                ? await FoodItem.findOneAndUpdate({ _id: existing._id, restaurantId: oid(rid), isCombo: true }, { $set: fields, $unset: { pendingEdit: 1 } }, { new: true, runValidators: true }).lean()
                : (await FoodItem.create(fields)).toObject();
        }
        if (!saved) throw ApiError.notFound('Combo not found');
        const states = await comboStates([saved]);
        // Something is now waiting for an admin: a new combo, a turned-down one sent again, or a first change to a live one.
        if (role !== 'ADMIN' && (!existing || existing.approvalStatus !== 'approved' || (saved.pendingEdit?.status === 'pending' && existing.pendingEdit?.status !== 'pending'))) {
            await tellAdmins('combo', { name: saved.name, restaurantName: (await FoodRestaurant.findById(rid).select('restaurantName').lean())?.restaurantName, entityId: saved._id });
        }
        return { combo: view(saved, states.get(String(saved._id))), saving: computeComboSaving(componentTotal, price), allocation, before: existing };
    };

    /** Deactivate or reactivate a combo without deleting it (the admin and the restaurant both use this). */
    const setActive = async (rid, comboId, isActive) => {
        if (typeof isActive !== 'boolean') throw ApiError.badRequest('isActive must be true or false');
        const doc = await get(rid, comboId);
        const saved = await FoodItem.findOneAndUpdate({ _id: doc._id, restaurantId: oid(rid), isCombo: true }, { $set: { isActive, comboAutoDisabled: false } }, { new: true }).lean();
        const states = await comboStates([saved]);
        return { combo: view(saved, states.get(String(saved._id))) };
    };

    // ------------------------------------------------------------------ the same combo in several outlets
    /** The owner's OTHER approved outlets (same phone) a combo can also be created in. */
    const siblingOutlets = async (rid) => {
        const me = await FoodRestaurant.findOne({ _id: oid(rid), deletedAt: null }).select('ownerPhoneLast10').lean();
        if (!me) throw ApiError.notFound('Restaurant not found');
        if (!me.ownerPhoneLast10) return [];
        return FoodRestaurant.find({ ownerPhoneLast10: me.ownerPhoneLast10, deletedAt: null, status: 'approved', _id: { $ne: me._id } }).select('restaurantName').sort({ restaurantName: 1 }).lean();
    };
    const esc = (s) => String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    /** The target outlet's own dishes that match the combo's parts by name (and size name): a combo can only be made of that outlet's dishes. */
    const matchComponents = async (targetId, parts) => {
        const found = []; const missing = [];
        for (const p of parts) {
            const dish = p.nameSnapshot ? await FoodItem.findOne({ restaurantId: oid(targetId), name: new RegExp(`^${esc(p.nameSnapshot)}$`, 'i'), isCombo: { $ne: true }, isActive: { $ne: false } }).select('name variants variantsEnabled').lean() : null;
            if (!dish) { missing.push(p.nameSnapshot || 'a dish'); continue; }
            let variantId;
            if (p.variantNameSnapshot) {
                const v = (dish.variants || []).find((x) => String(x.name).toLowerCase() === String(p.variantNameSnapshot).toLowerCase());
                if (!v) { missing.push(`${dish.name} (${p.variantNameSnapshot})`); continue; }
                variantId = String(v._id);
            }
            found.push({ itemId: String(dish._id), ...(variantId ? { variantId } : {}), quantity: p.quantity || 1 });
        }
        return { found, missing };
    };
    /**
     * Create the combo here and in each chosen outlet (`outletIds`: 'all' or a list of the owner's other approved outlets). Each outlet's copy is built from
     * THAT outlet's dishes with the same names, goes to the admin on its own, and is reported on its own: a copy that cannot be made (a dish is missing, or the
     * combo price is not below that outlet's dish prices) does not stop the others. Chosen outlets are checked first; nothing is created for a bad list.
     */
    const saveEverywhere = async (rid, raw, outletIds, { role = 'RESTAURANT' } = {}) => {
        const sibs = await siblingOutlets(rid);
        let targets = sibs;
        if (outletIds !== 'all') {
            const by = new Map(sibs.map((o) => [String(o._id), o]));
            targets = [];
            for (const id of new Set((outletIds || []).map(String))) {
                if (!by.has(id)) throw ApiError.badRequest('One of the chosen outlets is not an approved outlet on your account', { code: 'BAD_OUTLET' });
                targets.push(by.get(id));
            }
        }
        const first = await save(rid, raw, { role });
        const copies = [];
        for (const t of targets) {
            const base = { outletId: String(t._id), name: t.restaurantName };
            try {
                const { found, missing } = await matchComponents(t._id, first.combo.comboComponents || []);
                if (missing.length) { copies.push({ ...base, ok: false, error: `This outlet has no dish named: ${[...new Set(missing)].join(', ')}` }); continue; }
                const made = await save(t._id, { ...raw, components: found, comboPrice: first.combo.price, image: first.combo.image || raw?.image }, { role });
                copies.push({ ...base, ok: true, id: String(made.combo.id) });
            } catch (err) {
                if (!(err instanceof ApiError)) throw err;
                copies.push({ ...base, ok: false, error: err.message });
            }
        }
        return { ...first, copies };
    };

    const remove = async (rid, comboId) => {
        const doc = await get(rid, comboId);
        const r = await FoodItem.deleteOne({ _id: doc._id, restaurantId: oid(rid), isCombo: true });
        if (!r.deletedCount) throw ApiError.notFound('Combo not found');
        return { deleted: true, combo: doc };
    };

    return { list, get, save, saveEverywhere, siblingOutlets, setActive, remove };
};
