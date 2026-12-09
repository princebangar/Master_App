import mongoose from 'mongoose';
import { ApiError } from '../../../../platform/errors/ApiError.js';

/**
 * Add-ons chosen for one order line.
 *
 * Add-ons are a restaurant-wide pool, and a dish opts into the ones that make sense for it via
 * `addonIds`. Four things must hold before one can be charged, and the client is trusted for none:
 *
 *   1. it belongs to the restaurant the order is with;
 *   2. it is approved, available, not deleted, and has a published version;
 *   3. THIS dish actually offers it;
 *   4. the price comes from the published record, never from the request.
 *
 * (4) is the one with money in it: without it a crafted request could add a ₹0 "Extra Cheese", or an
 * add-on from a different restaurant. Priced per unit of the item: two burgers with extra cheese is two
 * lots of it.
 */

const toId = (value) => String(value ?? '').trim();

/** Most of one add-on on one unit of a dish ("Ketchup x2" is 2). */
export const MAX_ADDON_QUANTITY = 10;

/**
 * Add-on ids a client asked for on one line, validated in shape. An id repeated N times means N of that
 * add-on (the app sends "Ketchup x2" as the id twice), as does `{ addonId, quantity: N }`; each is capped
 * at MAX_ADDON_QUANTITY. Returned with the repeats, in first-asked order.
 */
export function normalizeRequestedAddonIds(rawLine = {}) {
    const raw = rawLine.addonIds ?? rawLine.addons ?? [];
    const list = Array.isArray(raw) ? raw : [raw];

    const counts = new Map();
    for (const entry of list) {
        const isObject = entry && typeof entry === 'object';
        const id = isObject ? toId(entry.addonId ?? entry.id ?? entry._id) : toId(entry);
        if (!id) continue;
        const qty = isObject && entry.quantity !== undefined && Number.isFinite(Number(entry.quantity)) ? Math.floor(Number(entry.quantity)) : 1;
        if (qty < 1) continue;
        counts.set(id, Math.min(MAX_ADDON_QUANTITY, (counts.get(id) || 0) + qty));
    }

    if ([...counts.keys()].some((id) => !mongoose.Types.ObjectId.isValid(id))) {
        throw ApiError.badRequest('One or more selected add-ons are not valid');
    }
    return [...counts].flatMap(([id, qty]) => Array(qty).fill(id));
}

/**
 * The add-ons a line may offer, given the variant chosen. The item's own list applies to every variant
 * (an add-on valid for the whole dish is set once, not per size) and the chosen variant adds any extras
 * of its own. With no variant selected only the item's list applies, deliberately: a variant-only add-on
 * must not become orderable by omitting the variant.
 */
export function resolveAllowedAddonIds(menuItem, variantId = null) {
    const allowed = new Set((menuItem?.addonIds || []).map((id) => String(id)));
    if (variantId) {
        const variant = (menuItem?.variants || []).find((v) => String(v?._id) === String(variantId));
        for (const id of variant?.addonIds || []) allowed.add(String(id));
    }
    return allowed;
}

/**
 * Price overrides the chosen variant defines for its add-ons. The price of an add-on is really the price
 * of a pairing (extra cheese on a large burger is more cheese than on a small one), so a variant may carry
 * its own figure per add-on. Only the CHOSEN variant's overrides apply; anything else is charged at the
 * add-on's own price.
 */
export function resolveVariantAddonPriceOverrides(menuItem, variantId = null) {
    const overrides = new Map();
    if (!variantId) return overrides;
    const variant = (menuItem?.variants || []).find((v) => String(v?._id) === String(variantId));
    for (const pair of variant?.addons || []) {
        const id = String(pair?.addonId ?? '');
        const price = Number(pair?.price);
        if (id && pair?.price !== null && pair?.price !== undefined && typeof pair.price !== 'boolean' && Number.isFinite(price) && price >= 0) {
            overrides.set(id, Math.round(price * 100) / 100);
        }
    }
    return overrides;
}

/**
 * Turn requested ids into priced, snapshotted add-ons for a line.
 * @returns {{ addons: Array<{addonId, name, price, quantity}>, addonsTotal: number }} `addonsTotal` is PER UNIT of the item.
 */
export function resolveLineAddons(menuItem, requestedIds = [], addonsById = new Map(), variantId = null) {
    if (!requestedIds.length) return { addons: [], addonsTotal: 0 };

    const label = menuItem?.name || 'This item';
    const allowed = resolveAllowedAddonIds(menuItem, variantId);
    const priceOverrides = resolveVariantAddonPriceOverrides(menuItem, variantId);

    const quantities = new Map();
    for (const id of requestedIds) quantities.set(String(id), (quantities.get(String(id)) || 0) + 1);

    const addons = [...quantities].map(([id, quantity]) => {
        const doc = addonsById.get(String(id));
        // Same message whether the add-on is unknown, another restaurant's, or withdrawn: the customer can
        // act on it either way, and it does not narrate the catalogue to someone probing ids.
        if (!doc) throw ApiError.badRequest(`A selected add-on is no longer available for "${label}"`);
        if (!allowed.has(String(id))) throw ApiError.badRequest(`"${doc.name}" cannot be added to "${label}"`);
        // The pairing's price wins: it is what the restaurant set for this size and what the menu advertised.
        const override = priceOverrides.get(String(id));
        return { addonId: doc._id, name: doc.name, price: override !== undefined ? override : (Number(doc.price) || 0), quantity };
    });

    const addonsTotal = Math.round(addons.reduce((sum, a) => sum + a.price * (a.quantity || 1), 0) * 100) / 100;
    return { addons, addonsTotal };
}

/**
 * Load the add-ons a restaurant may currently sell, keyed by id. PUBLISHED values only: `draft` is what the
 * restaurant is editing and admin has not approved, so charging from it would sell an unapproved price.
 */
export async function loadSellableAddons(FoodAddon, restaurantId, ids = []) {
    if (!ids.length) return new Map();
    const docs = await FoodAddon.find({
        _id: { $in: [...new Set(ids.map(String))].map((id) => new mongoose.Types.ObjectId(id)) },
        restaurantId: new mongoose.Types.ObjectId(String(restaurantId)),
        isDeleted: { $ne: true },
        // Whatever has a PUBLISHED version is sellable: an approved add-on whose edit is waiting (or was turned down) is still sold as it was approved.
        // A new add-on has no published version until an admin approves it.
        isAvailable: true,
        published: { $ne: null },
    }).select('_id published').lean();

    return new Map((docs || []).filter((d) => d?.published).map((d) => [String(d._id), {
        _id: d._id,
        name: d.published.name || '',
        price: Number(d.published.price) || 0,
    }]));
}

/**
 * Normalize the add-on list a menu-item form submitted, refusing ids that are not this restaurant's (so a
 * dish cannot offer another shop's add-on). Approval state is deliberately NOT required: a restaurant may
 * attach one still awaiting approval, and the order path filters on approval at the moment of sale.
 * Returns undefined when nothing was sent, so a partial update leaves the stored list alone.
 */
export async function normalizeAddonIdsInput(FoodAddon, restaurantId, body = {}) {
    if (body?.addonIds === undefined) return undefined;

    const raw = Array.isArray(body.addonIds) ? body.addonIds : [body.addonIds];
    const ids = [...new Set(raw.map((v) => (v && typeof v === 'object' ? toId(v._id ?? v.id) : toId(v))).filter(Boolean))];
    if (!ids.length) return { addonIds: [] };
    if (ids.some((v) => !mongoose.Types.ObjectId.isValid(v))) throw ApiError.badRequest('One or more selected add-ons are not valid');

    const owned = await FoodAddon.find({
        _id: { $in: ids.map((v) => new mongoose.Types.ObjectId(v)) },
        restaurantId: new mongoose.Types.ObjectId(String(restaurantId)),
        isDeleted: { $ne: true },
    }).select('_id').lean();

    if ((owned || []).length !== ids.length) throw ApiError.badRequest('One or more selected add-ons do not belong to this restaurant');
    return { addonIds: owned.map((d) => d._id) };
}

/** Refuse variant add-ons that are not this restaurant's (told while configuring, not at checkout). */
export async function assertVariantAddonsOwned(FoodAddon, restaurantId, variants = []) {
    // Both shapes are read even though the normaliser keeps them in sync: a caller that bypasses it
    // must not be able to smuggle a pairing through.
    const ids = [...new Set((variants || []).flatMap((v) => [
        ...(v?.addonIds || []).map((id) => String(id)),
        ...(v?.addons || []).map((pair) => String(pair?.addonId ?? '')),
    ]).filter(Boolean))];
    if (!ids.length) return;
    if (ids.some((v) => !mongoose.Types.ObjectId.isValid(v))) throw ApiError.badRequest('One or more add-ons selected for a variant are not valid');

    const owned = await FoodAddon.find({
        _id: { $in: ids.map((v) => new mongoose.Types.ObjectId(v)) },
        restaurantId: new mongoose.Types.ObjectId(String(restaurantId)),
        isDeleted: { $ne: true },
    }).select('_id').lean();

    if ((owned || []).length !== ids.length) throw ApiError.badRequest('One or more add-ons selected for a variant do not belong to this restaurant');
}
