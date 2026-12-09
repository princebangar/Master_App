import { ApiError } from '../../../../platform/errors/ApiError.js';

/**
 * "Spend ₹200, get a free dish." Pure.
 *
 * A restaurant sets one or more thresholds, each giving away something when the order reaches it: a
 * menu item, an add-on, or a free-text name for a reward that is not a catalogue row. Whether a tier is
 * EARNED is always resolved by the server from the order's own subtotal: a customer cannot claim a
 * threshold they have not reached. Claiming an earned one is the customer's own choice, though:
 * earning it only unlocks an Add button.
 *
 *  - The threshold is measured on what the customer PAYS for: the item subtotal before fees and before
 *    the freebie itself. Counting the freebie would let a ₹0 line push an order over a threshold it
 *    never reached, and with two tiers it could cascade.
 *  - When several tiers qualify the HIGHEST wins, and only that one. A ₹500 order on a ₹200/₹300 ladder
 *    earns the ₹300 reward, not both.
 */

const round2 = (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;

const toFiniteNumber = (value) => {
    if (value === null || value === undefined || value === '' || typeof value === 'boolean') return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
};

export const FREEBIE_REWARD_TYPES = Object.freeze(['item', 'addon', 'manual']);

/** Max tiers a restaurant may configure. A ladder longer than this is a menu, not an offer. */
export const MAX_FREEBIE_TIERS = 10;

/**
 * Validate and tidy the tier list a form submitted. Sorted ascending and de-duplicated by threshold, so
 * the resolver can rely on ordering and a restaurant cannot configure two rewards at the same amount
 * (the freebie would depend on array order). Returns undefined when the body does not mention tiers, so
 * a partial update leaves the stored ladder alone.
 */
export function normalizeFreebieTiersInput(body = {}) {
    if (body?.tiers === undefined) return undefined;

    const raw = Array.isArray(body.tiers) ? body.tiers : [];
    if (raw.length > MAX_FREEBIE_TIERS) throw ApiError.badRequest(`At most ${MAX_FREEBIE_TIERS} reward tiers can be configured`);

    const seen = new Set();
    const tiers = [];
    for (const entry of raw) {
        const minOrderValue = toFiniteNumber(entry?.minOrderValue);
        if (minOrderValue === null || minOrderValue <= 0) throw ApiError.badRequest('Each reward tier needs an order amount greater than 0');

        const rewardType = String(entry?.rewardType || 'item').trim().toLowerCase();
        if (!FREEBIE_REWARD_TYPES.includes(rewardType)) throw ApiError.badRequest('A reward must be a menu item, an add-on, or a manual name');

        const key = round2(minOrderValue);
        if (seen.has(key)) throw ApiError.badRequest(`Two rewards are set for orders over ${key}. Use one reward per amount.`);
        seen.add(key);

        if (rewardType === 'manual') {
            // No catalogue row backs this one: whatever the admin typed IS the reward.
            const rewardName = String(entry?.rewardName || '').trim();
            if (!rewardName) throw ApiError.badRequest('A manual reward needs a name');
            tiers.push({ minOrderValue: key, rewardType, rewardItemId: null, rewardAddonId: null, rewardName: rewardName.slice(0, 120) });
            continue;
        }

        const rewardId = String((rewardType === 'addon' ? entry?.rewardAddonId : entry?.rewardItemId) ?? entry?.rewardId ?? '').trim();
        if (!rewardId) throw ApiError.badRequest('Each reward tier needs an item or add-on to give away');
        tiers.push({
            minOrderValue: key,
            rewardType,
            rewardItemId: rewardType === 'item' ? rewardId : null,
            rewardAddonId: rewardType === 'addon' ? rewardId : null,
            rewardName: '',
        });
    }

    tiers.sort((a, b) => a.minOrderValue - b.minOrderValue);
    return { tiers };
}

/** The tier an order of this size earns, or null. */
export function resolveFreebieTier(tiers = [], subtotal = 0) {
    const amount = toFiniteNumber(subtotal) ?? 0;
    if (amount <= 0) return null;
    let best = null;
    for (const tier of tiers || []) {
        const min = toFiniteNumber(tier?.minOrderValue);
        if (min === null || min <= 0 || amount < min) continue;
        if (!best || min > best.minOrderValue) best = { ...tier, minOrderValue: min };
    }
    return best;
}

/** The next tier not yet reached and what it would take: the "add ₹40 more for a free Gulab Jamun" nudge. Null when the top tier is earned. */
export function describeNextFreebieTier(tiers = [], subtotal = 0) {
    const amount = toFiniteNumber(subtotal) ?? 0;
    let next = null;
    for (const tier of tiers || []) {
        const min = toFiniteNumber(tier?.minOrderValue);
        if (min === null || min <= 0 || amount >= min) continue;
        if (!next || min < next.minOrderValue) next = { ...tier, minOrderValue: min };
    }
    return next ? { ...next, amountAway: round2(next.minOrderValue - amount) } : null;
}

/**
 * The order line for an earned reward: priced at 0 and flagged, not discounted, so the kitchen sees it,
 * the customer sees why it costs nothing, and commission (taken on the subtotal) is not charged on it.
 * Null when the reward no longer resolves to something sellable: a freebie is a bonus, so a withdrawn
 * one quietly stops being offered instead of blocking an order.
 */
export function buildFreebieLine(tier, reward) {
    if (!tier || !reward) return null;
    const name = String(reward.name || '').trim();
    if (!name) return null;
    return {
        itemId: reward._id,
        name,
        price: 0,
        quantity: 1,
        variantName: '',
        addons: [],
        addonsTotal: 0,
        foodPackagingCharge: 0,
        isFreebie: true,
        freebie: { minOrderValue: round2(tier.minOrderValue), rewardType: tier.rewardType },
    };
}
