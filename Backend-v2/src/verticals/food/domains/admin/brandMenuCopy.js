import mongoose from 'mongoose';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { FoodItem } from '../menu/food.model.js';
import { FoodAddon } from '../menu/addon.model.js';
import { FoodCategory } from '../menu/category.model.js';

/**
 * Copy one outlet's menu onto other outlets of the same brand.
 *
 * What is copied: the source's APPROVED dishes (with their sizes, packaging, schedules, prices), the add-ons those dishes use, and any
 * category private to the source outlet (a global category is simply reused). The copies are created already approved: an admin is doing it,
 * on a menu the source outlet already had approved.
 *
 * Safe to repeat: a dish (or add-on, or private category) that the target already has, matched by name, is never duplicated. By default it is
 * left alone (`mode: 'skip'`); with `mode: 'update'` its price, discount, description, photo and diet type are brought in line with the source.
 * Nothing the target outlet has is ever deleted, and sizes are never rewritten on an existing dish (live carts hold their ids).
 *
 * Not copied: combos (their components point at specific dishes), the "Rs 99 store" flags, Petpooja ids, and stock-like state of the outlet.
 */
const MAX_ITEMS = 2000;
const same = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
const oid = (v) => new mongoose.Types.ObjectId(String(v));
const idStr = (v) => (v ? String(v) : '');

export const copyMenu = async ({ fromId, toIds, mode = 'skip', now = () => new Date() }) => {
    if (!['skip', 'update'].includes(mode)) throw ApiError.badRequest('mode must be skip or update');
    const source = oid(fromId);
    const [items, srcAddons] = await Promise.all([
        FoodItem.find({ restaurantId: source, approvalStatus: 'approved' }).lean(),
        FoodAddon.find({ restaurantId: source, isDeleted: { $ne: true }, approvalStatus: 'approved' }).lean(),
    ]);
    if (items.length > MAX_ITEMS) throw ApiError.badRequest(`This menu has more than ${MAX_ITEMS} dishes: copy it in parts.`);
    const regular = items.filter((i) => !i.isCombo);
    const skippedCombos = items.length - regular.length;

    // add-ons a copied dish actually uses (the dish's own list and each size's)
    const usedAddonIds = new Set();
    for (const i of regular) {
        (i.addonIds || []).forEach((a) => usedAddonIds.add(idStr(a)));
        for (const v of i.variants || []) {
            (v.addonIds || []).forEach((a) => usedAddonIds.add(idStr(a)));
            (v.addons || []).forEach((a) => usedAddonIds.add(idStr(a.addonId)));
        }
    }
    const addonsToCopy = srcAddons.filter((a) => usedAddonIds.has(idStr(a._id)));
    // categories private to the source outlet (and their private parents)
    const catIds = new Set(regular.map((i) => idStr(i.categoryId)).filter(Boolean));
    const srcCats = catIds.size ? await FoodCategory.find({ _id: { $in: [...catIds] } }).lean() : [];
    const privateCats = new Map(srcCats.filter((c) => idStr(c.restaurantId) === idStr(source)).map((c) => [idStr(c._id), c]));
    const parentIds = [...new Set([...privateCats.values()].map((c) => idStr(c.parentId)).filter((p) => p && !privateCats.has(p)))];
    if (parentIds.length) {
        for (const p of await FoodCategory.find({ _id: { $in: parentIds } }).lean()) if (idStr(p.restaurantId) === idStr(source)) privateCats.set(idStr(p._id), p);
    }

    const results = [];
    for (const toRaw of toIds) {
        const target = oid(toRaw);
        if (String(target) === String(source)) continue;
        const out = { restaurantId: String(target), copied: 0, updated: 0, skipped: 0, addonsCopied: 0, categoriesCreated: 0, skippedCombos };

        // categories: map source private category -> a target one with the same name (created when missing); global ones map to themselves
        const catMap = new Map();
        const ordered = [...privateCats.values()].sort((a, b) => (a.parentId ? 1 : 0) - (b.parentId ? 1 : 0)); // parents first
        const targetCats = await FoodCategory.find({ restaurantId: target }).lean();
        for (const c of ordered) {
            let mapped = targetCats.find((t) => same(t.name, c.name) && idStr(t.parentId || '') === idStr(catMap.get(idStr(c.parentId)) || ''));
            if (!mapped) {
                const { _id, createdAt, updatedAt, __v, ...rest } = c;
                mapped = await FoodCategory.create({ ...rest, restaurantId: target, createdByRestaurantId: target, parentId: c.parentId ? (catMap.get(idStr(c.parentId)) || undefined) : undefined, approvalStatus: 'approved', isApproved: true, approvedAt: now() });
                targetCats.push(mapped.toObject());
                out.categoriesCreated += 1;
            }
            catMap.set(idStr(c._id), mapped._id);
        }
        const catOf = (id) => (id ? (catMap.get(idStr(id)) || id) : id);

        // add-ons: reuse a same-named one on the target, otherwise copy it
        const targetAddons = await FoodAddon.find({ restaurantId: target, isDeleted: { $ne: true } }).lean();
        const addonMap = new Map();
        for (const a of addonsToCopy) {
            const payload = a.published || a.draft;
            let mapped = targetAddons.find((t) => same((t.published || t.draft)?.name, payload?.name));
            if (!mapped) {
                mapped = await FoodAddon.create({ restaurantId: target, draft: payload, published: payload, approvalStatus: 'approved', requestedAt: now(), approvedAt: now(), isAvailable: a.isAvailable !== false });
                targetAddons.push(mapped.toObject());
                out.addonsCopied += 1;
            }
            addonMap.set(idStr(a._id), mapped._id);
        }
        const addonOf = (id) => addonMap.get(idStr(id));
        const addonList = (list) => (list || []).map(addonOf).filter(Boolean);

        // dishes
        const existing = await FoodItem.find({ restaurantId: target }).select('name').lean();
        const existingByName = new Map(existing.map((e) => [String(e.name).trim().toLowerCase(), e]));
        const toInsert = [];
        for (const src of regular) {
            const key = String(src.name).trim().toLowerCase();
            const found = existingByName.get(key);
            if (found) {
                if (mode === 'update') {
                    const set = { price: src.price, basePrice: src.basePrice ?? null, discountPercent: src.discountPercent ?? 0, description: src.description || '', image: src.image || '', images: src.images || [], foodType: src.foodType, preparationTime: src.preparationTime || '' };
                    await FoodItem.updateOne({ _id: found._id }, { $set: set });
                    out.updated += 1;
                } else out.skipped += 1;
                continue;
            }
            const { _id, createdAt, updatedAt, __v, ...rest } = src;
            toInsert.push({
                ...rest,
                restaurantId: target,
                categoryId: catOf(src.categoryId),
                addonIds: addonList(src.addonIds),
                variants: (src.variants || []).map(({ _id: _v, ...v }) => ({ ...v, addonIds: addonList(v.addonIds), addons: (v.addons || []).map((a) => ({ addonId: addonOf(a.addonId), price: a.price ?? null })).filter((a) => a.addonId) })),
                suggestedItemIds: [], comboComponents: [], isCombo: false,
                showIn99Store: false, ninetyNineStoreExcluded: false, petpoojaItemId: '',
                approvalStatus: 'approved', approvedAt: now(), requestedAt: now(), rejectionReason: '',
            });
        }
        if (toInsert.length) {
            const created = await FoodItem.insertMany(toInsert, { ordered: false });
            out.copied = created.length;
        }
        results.push(out);
    }
    return { from: String(source), sourceDishes: regular.length, mode, targets: results };
};
