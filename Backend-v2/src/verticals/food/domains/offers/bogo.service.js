import { FoodBogoOffer } from './offers.models.js';
import {
    computeFreeUnits, describeBogoOffer, describeBogoSaving, describeNextBogoUnits, isBogoOfferLive, splitBogoLine,
} from './bogo.js';

/**
 * Apply a restaurant's buy-one-get-one rows to an order's lines. Kept out of the pricing service so
 * the same resolution serves the order path, the cart preview and the menu nudge: three callers that
 * must agree, because a customer promised a free second pizza in the cart and then charged for it on
 * the order has been lied to twice by the same system.
 */

const EMPTY_BOGO = Object.freeze({ totalFreeUnits: 0, savings: 0, lines: [], next: [] });

export const getBogoOffer = async (restaurantId) => (restaurantId ? FoodBogoOffer.findOne({ restaurantId }).lean() : null);

/**
 * Every dish currently on offer across a set of restaurants, keyed by item id: ONE query for the whole
 * set (a per-restaurant lookup would turn one feed render into a query per kitchen on it), live rows of
 * active documents only so a caller can badge whatever comes back without re-checking a window.
 */
export async function getLiveBogoOffersByItem(restaurantIds = [], now = new Date()) {
    const ids = [...new Set((restaurantIds || []).map((id) => String(id || '')).filter(Boolean))];
    const byItem = new Map();
    if (!ids.length) return byItem;

    const docs = await FoodBogoOffer.find({ restaurantId: { $in: ids }, isActive: { $ne: false } }).lean();
    for (const doc of docs || []) {
        for (const offer of doc.offers || []) {
            if (offer?.itemId && isBogoOfferLive(offer, now)) byItem.set(String(offer.itemId), offer);
        }
    }
    return byItem;
}

/** The badge for one dish, given a map from getLiveBogoOffersByItem. */
export const describeBogoBadge = (offersByItem, itemId) =>
    (offersByItem && itemId ? describeBogoOffer(offersByItem.get(String(itemId))) || null : null);

/**
 * Split every qualifying line into its paid and free halves. Runs on lines already resolved from the
 * live menu, so prices, quantities and variants are the server's own; that is why nothing is
 * re-validated here.
 *
 * Matching is per line on the item AND its variant (falls out of splitting in place): a free large
 * pizza can only accompany a paid large pizza, so one small plus one large earns nothing.
 */
export async function applyBogoToItems(restaurantId, items, now = new Date()) {
    const list = Array.isArray(items) ? items : [];
    if (!restaurantId || !list.length) return { items: list, bogo: EMPTY_BOGO };

    const doc = await getBogoOffer(restaurantId);
    if (!doc || doc.isActive === false) return { items: list, bogo: EMPTY_BOGO };

    const liveOffers = new Map();
    for (const offer of doc.offers || []) {
        if (offer?.itemId && isBogoOfferLive(offer, now)) liveOffers.set(String(offer.itemId), offer);
    }
    if (!liveOffers.size) return { items: list, bogo: EMPTY_BOGO };

    // Free units already granted per dish, so a per-order cap is shared across that dish's variants
    // rather than applied afresh to each: two lines of one pizza must not each get the full allowance.
    const grantedByItem = new Map();
    const nextItems = [];
    const savingLines = [];
    // The qualifying lines, kept so the nudge is worked out in a SECOND pass: a later line of the same
    // dish may still consume the cap, which would leave an earlier line advertising a free unit that no
    // longer exists by the time the loop ends.
    const nudgeCandidates = [];
    let totalFreeUnits = 0;
    let savings = 0;

    for (const line of list) {
        const offer = liveOffers.get(String(line?.itemId || ''));
        // A line already priced at nothing is a reward another rule granted: splitting it would make a
        // freebie into a freebie and a freer one.
        const alreadyFree = line?.isFreebie === true || line?.isBogoFree === true;
        if (!offer || alreadyFree) { nextItems.push(line); continue; }

        const cap = offer.maxFreeUnitsPerOrder;
        const allowance = cap === null || cap === undefined ? null : Math.max(0, Number(cap) - (grantedByItem.get(String(line.itemId)) || 0));
        nudgeCandidates.push({ line, offer });

        const freeUnits = computeFreeUnits(line?.quantity, offer, allowance);
        if (freeUnits <= 0) { nextItems.push(line); continue; }

        nextItems.push(...splitBogoLine(line, freeUnits, offer));
        grantedByItem.set(String(line.itemId), (grantedByItem.get(String(line.itemId)) || 0) + freeUnits);

        const saving = describeBogoSaving(line, freeUnits);
        if (saving) {
            savingLines.push(saving);
            totalFreeUnits += saving.freeQuantity;
            savings += saving.savedAmount;
        }
    }

    const next = [];
    for (const { line, offer } of nudgeCandidates) {
        const cap = offer.maxFreeUnitsPerOrder;
        const remaining = cap === null || cap === undefined ? null : Math.max(0, Number(cap) - (grantedByItem.get(String(line.itemId)) || 0));
        const step = describeNextBogoUnits(line?.quantity, offer, remaining);
        if (!step) continue;
        next.push({ itemId: String(line.itemId), name: String(line.name || ''), variantName: String(line.variantName || ''), unitsAway: step.unitsAway, freeQuantity: step.freeQuantity });
    }

    return { items: nextItems, bogo: { totalFreeUnits, savings: Math.round(savings * 100) / 100, lines: savingLines, next } };
}

/** Save the rows from either panel. Upserts on restaurantId (unique), so the two panels cannot create rival documents. */
export async function saveBogoOffer(restaurantId, { offers, isActive, updatedByRole }) {
    const update = { updatedByRole: updatedByRole || 'RESTAURANT' };
    if (offers !== undefined) update.offers = offers;
    if (isActive !== undefined) update.isActive = isActive !== false;
    return FoodBogoOffer.findOneAndUpdate(
        { restaurantId },
        { $set: update, $setOnInsert: { restaurantId } },
        { upsert: true, new: true, setDefaultsOnInsert: true, runValidators: true },
    ).lean();
}
