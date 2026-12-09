import mongoose from 'mongoose';
import { z } from 'zod';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { QCItem } from './food.model.js';
import { QCCategory } from './category.model.js';
import { QCSeller } from '../restaurants/restaurant.model.js';
import { stagedChanges, mergePending, overlay } from './pendingEdit.js';
import { tellAdmins } from '../admin/lib/adminNotice.js';
import {
    MAX_COMBOS_PER_RESTAURANT, componentKey, normalizeComboComponents, validateComboComposition, computeComponentTotal,
    validateComboPrice, computeComboSaving, allocateComboPrice, resolveComboState,
} from './combo.js';

/**
 * Combos as stored: an ordinary QCItem (collection food_items) with `isCombo: true` and `comboComponents`, so menu, cart,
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
    image: z.any().optional(),
    categoryId: z.union([z.literal(''), z.string()]).optional(),
    isAvailable: z.union([z.boolean(), z.enum(['true', 'false'])]).transform((v) => v === true || v === 'true').optional(),
}).strip();

// ------------------------------------------------------------------------------------------------ read-time state
/** The live state of every catalogue dish the given combos are made of, one query for all of them. */
export const componentStates = async (combos = []) => {
    const ids = [...new Set(combos.flatMap((c) => (c.comboComponents || []).map((x) => x.itemId && String(x.itemId)).filter(Boolean)))].filter(isId);
    if (!ids.length) return new Map();
    const rows = await QCItem.find({ _id: { $in: ids } }).select('restaurantId isActive isAvailable approvalStatus variants._id').lean();
    return new Map(rows.map((r) => [String(r._id), { ...r, variantIds: (r.variants || []).map((v) => String(v._id)) }]));
};

/** combo id -> { hidden, available, blockedBy } for every combo in `items` (non-combos are ignored). */
export const comboStates = async (items = []) => {
    const combos = items.filter((i) => i?.isCombo === true);
    if (!combos.length) return new Map();
    const states = await componentStates(combos);
    return new Map(combos.map((c) => [String(c._id), resolveComboState(c, states)]));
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
        const docs = real.length ? await QCItem.find({ _id: { $in: [...new Set(real.map((c) => String(c.itemId)))] }, restaurantId: oid(rid) })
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
        const c = await QCCategory.findOne({ _id: categoryId, $or: [{ restaurantId: oid(rid) }, { $and: [{ $or: GLOBAL }, { $or: APPROVED }] }] }).lean();
        if (!c) throw ApiError.badRequest('That category does not exist');
        return c;
    };

    // The seller sees their waiting change on top of the live combo, with where that review stands.
    const view = (raw, state = null) => {
        const { shown: doc, review } = overlay(raw);
        return {
            ...doc, id: String(doc._id), review,
            saving: computeComboSaving(doc.formulationStrikePrice || 0, doc.price),
            ...(state ? { comboState: state } : {}),
        };
    };

    const list = async (rid) => {
        const rows = await QCItem.find({ restaurantId: oid(rid), isCombo: true }).sort({ createdAt: -1 }).limit(MAX_COMBOS_PER_RESTAURANT * 2).lean();
        const states = await comboStates(rows);
        return { combos: rows.map((r) => view(r, states.get(String(r._id)))) };
    };

    const get = async (rid, comboId) => {
        if (!isId(comboId)) throw ApiError.notFound('Combo not found');
        const doc = await QCItem.findOne({ _id: comboId, restaurantId: oid(rid), isCombo: true }).lean();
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
        if (!existing && (await QCItem.countDocuments({ restaurantId: oid(rid), isCombo: true })) >= MAX_COMBOS_PER_RESTAURANT) {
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
            variantsEnabled: false, variants: [], isActive: true,
            isAvailable: b.isAvailable === false ? false : true, comboAutoDisabled: false,
            ...(role === 'ADMIN'
                ? { approvalStatus: 'approved', approvedAt: at, rejectionReason: '' }
                : { approvalStatus: 'pending', requestedAt: at, rejectionReason: '' }),
        };
        // A seller's edit of a LIVE (approved) combo does not touch it: what the customer sees (name, picture, price, products) waits for the admin as `pendingEdit`
        // while the combo keeps selling as it is. The day-to-day switches (on / off the shelf) apply at once.
        let saved;
        if (existing && role !== 'ADMIN' && existing.approvalStatus === 'approved') {
            const INSTANT = ['isAvailable', 'comboAutoDisabled'];
            const KEEP = new Set(['restaurantId', 'isCombo', 'isActive', 'approvalStatus', 'requestedAt', 'approvedAt', 'rejectionReason', 'variantsEnabled', 'variants', 'formulationMarkupPercent', 'formulationDiscountPercent', 'formulationPercent', 'formulationPrice']);
            const instant = Object.fromEntries(INSTANT.filter((k) => fields[k] !== undefined).map((k) => [k, fields[k]]));
            const reviewed = Object.fromEntries(Object.entries(fields).filter(([k]) => !INSTANT.includes(k) && !KEEP.has(k)));
            const { changed, same } = stagedChanges(existing, reviewed, new Set());
            const pending = mergePending(existing.pendingEdit, changed, same, at);
            saved = await QCItem.findOneAndUpdate({ _id: existing._id, restaurantId: oid(rid), isCombo: true }, pending ? { $set: { ...instant, pendingEdit: pending } } : { $set: instant, $unset: { pendingEdit: 1 } }, { new: true, runValidators: true }).lean();
        } else {
            saved = existing
                ? await QCItem.findOneAndUpdate({ _id: existing._id, restaurantId: oid(rid), isCombo: true }, { $set: fields, $unset: { pendingEdit: 1 } }, { new: true, runValidators: true }).lean()
                : (await QCItem.create(fields)).toObject();
        }
        if (!saved) throw ApiError.notFound('Combo not found');
        const states = await comboStates([saved]);
        // Something is now waiting for an admin: a new combo, a turned-down one sent again, or a first change to a live one.
        if (role !== 'ADMIN' && (!existing || existing.approvalStatus !== 'approved' || (saved.pendingEdit?.status === 'pending' && existing.pendingEdit?.status !== 'pending'))) {
            await tellAdmins('product', { name: saved.name, storeName: (await QCSeller.findById(rid).select('restaurantName').lean())?.restaurantName, entityId: saved._id });
        }
        return { combo: view(saved, states.get(String(saved._id))), saving: computeComboSaving(componentTotal, price), allocation, before: existing };
    };

    const remove = async (rid, comboId) => {
        const doc = await get(rid, comboId);
        const r = await QCItem.deleteOne({ _id: doc._id, restaurantId: oid(rid), isCombo: true });
        if (!r.deletedCount) throw ApiError.notFound('Combo not found');
        return { deleted: true, combo: doc };
    };

    return { list, get, save, remove };
};
