import { ApiError } from '../../../../platform/errors/ApiError.js';

/**
 * Per-menu-item order quantity limits, set by the restaurant (or admin) on the item.
 *
 *   minOrderQuantity  smallest quantity a customer may order (default 1). e.g. Rasgulla priced
 *                     per piece with a minimum of 4.
 *   maxOrderQuantity  largest quantity per order; 0 means "no item-specific cap", in which case
 *                     the platform ceiling applies.
 *
 * Enforced server-side at every write: cart add, cart update, cart hydrate and order creation.
 * The UIs mirror these rules but are never the authority. Pure.
 */

export const DEFAULT_MIN_ORDER_QUANTITY = 1;
/** Platform ceiling; also the cart's hard per-line cap. */
export const ABSOLUTE_MAX_ORDER_QUANTITY = 99;

const toInt = (value) => {
    // Number(null), Number('') and Number([]) are all 0 and Number(true) is 1: none is a quantity.
    if (value === null || value === undefined || value === '' || typeof value === 'boolean' || Array.isArray(value)) return NaN;
    const num = Number(value);
    return Number.isFinite(num) ? Math.floor(num) : NaN;
};

/**
 * `ceiling` is the platform-wide cap an admin can set under fee settings. An unset, zero or
 * nonsense value means the constant this has always been, so a caller that passes nothing
 * behaves exactly as before.
 */
export const resolveCeiling = (ceiling) => {
    const value = toInt(ceiling);
    return Number.isFinite(value) && value > 0 ? value : ABSOLUTE_MAX_ORDER_QUANTITY;
};

/**
 * A dish's sizes do not sell alike: a half plate may go out in ones while a family pack is
 * capped at two. So a variant may set its own limits, and each bound falls back to the dish
 * INDEPENDENTLY: a variant that sets only a maximum keeps the dish's minimum. null or absent
 * means "this size sets none"; zero keeps the meaning it has everywhere else (for a max, no cap
 * of its own).
 */
export function resolveVariantQuantityLimits(foodDoc = null, variantId = null) {
    const fallback = { minOrderQuantity: foodDoc?.minOrderQuantity, maxOrderQuantity: foodDoc?.maxOrderQuantity };
    if (!variantId) return fallback;
    // A dish with variants switched off limits itself from its own fields, whatever the stored
    // rows still say: the same rule pricing follows.
    if (foodDoc?.variantsEnabled === false) return fallback;

    const rows = Array.isArray(foodDoc?.variants) ? foodDoc.variants : [];
    const variant = rows.find((v) => String(v?._id ?? v?.id ?? '') === String(variantId));
    if (!variant) return fallback;

    return {
        minOrderQuantity: variant.minOrderQuantity ?? fallback.minOrderQuantity,
        maxOrderQuantity: variant.maxOrderQuantity ?? fallback.maxOrderQuantity,
    };
}

/**
 * Effective limits. `max` is always a usable number (the ceiling when the item sets no cap).
 * `hasMin`/`hasCap` say whether the item set one itself.
 */
export function resolveOrderQuantityRules(foodDoc = null, ceiling = ABSOLUTE_MAX_ORDER_QUANTITY, variantId = null) {
    const cap = resolveCeiling(ceiling);
    const limits = resolveVariantQuantityLimits(foodDoc, variantId);

    const rawMin = toInt(limits.minOrderQuantity);
    const hasMin = Number.isFinite(rawMin) && rawMin > 0;
    const min = hasMin ? Math.min(rawMin, cap) : DEFAULT_MIN_ORDER_QUANTITY;

    const rawMax = toInt(limits.maxOrderQuantity);
    const hasCap = Number.isFinite(rawMax) && rawMax > 0;
    const max = hasCap ? Math.min(Math.max(rawMax, min), cap) : cap;

    // The ceiling travels on the result so assertOrderQuantity can enforce it for items that set
    // no cap of their own without every caller passing it twice.
    return { min, max, hasMin, hasCap, ceiling: cap };
}

/**
 * The STORED shape for clients: 0 means "not set" on both ends, so an editor shows what was
 * saved rather than the effective figure (returning the effective min of 1 meant 0 could never
 * be entered and never stayed).
 */
export function formatOrderQuantityLimits(foodDoc = null, ceiling = ABSOLUTE_MAX_ORDER_QUANTITY, variantId = null) {
    const { min, max, hasMin, hasCap } = resolveOrderQuantityRules(foodDoc, ceiling, variantId);
    return { minOrderQuantity: hasMin ? min : 0, maxOrderQuantity: hasCap ? max : 0 };
}

/** Pull a quantity into range. Used when limits change under an existing cart. */
export function clampOrderQuantity(quantity, rules) {
    const { min, max } = rules || resolveOrderQuantityRules(null);
    const qty = toInt(quantity);
    if (!Number.isFinite(qty)) return min;
    return Math.min(max, Math.max(min, qty));
}

/**
 * Hard gate for explicit writes (cart update, checkout). Throws a message the customer can act
 * on rather than silently changing what they asked for. Returns the validated integer.
 */
export function assertOrderQuantity(quantity, rules, label = 'This item') {
    const { min, max, hasCap } = rules || resolveOrderQuantityRules(null);
    const qty = toInt(quantity);

    if (!Number.isFinite(qty) || qty <= 0) throw ApiError.badRequest(`Enter a valid quantity for "${label}"`);
    if (qty < min) throw ApiError.badRequest(`You need to order at least ${min} of "${label}".`, { code: 'MIN_ORDER_QUANTITY' });
    if (hasCap && qty > max) throw ApiError.badRequest(`You can order at most ${max} of "${label}".`, { code: 'MAX_ORDER_QUANTITY' });
    // The platform cap also covers items that set no cap of their own (hasCap is false for them).
    const platformCap = resolveCeiling(rules?.ceiling);
    if (qty > platformCap) {
        throw ApiError.badRequest(`You can order at most ${platformCap} of "${label}" in a single order.`, { code: 'MAX_ORDER_QUANTITY' });
    }
    return qty;
}

/**
 * Menu-item form input (restaurant/admin). Returns undefined for each field the caller did not
 * send, so a partial update never resets a stored limit; undefined overall when nothing was sent.
 */
export function normalizeOrderQuantityInput(body = {}, { label = 'This item', ceiling = ABSOLUTE_MAX_ORDER_QUANTITY } = {}) {
    const update = {};
    const cap = resolveCeiling(ceiling);
    const sent = (v) => v !== undefined && v !== null && v !== '';

    if (sent(body.minOrderQuantity)) {
        const min = toInt(body.minOrderQuantity);
        // 0 is allowed and means "no minimum", as it does for the maximum. Negative is nonsense.
        if (!Number.isFinite(min) || min < 0) {
            throw ApiError.badRequest(`"${label}": the smallest order quantity cannot be negative. Use 0 for no minimum.`);
        }
        if (min > cap) {
            throw ApiError.badRequest(`"${label}": the smallest order quantity cannot be more than ${cap}, which is the platform limit right now. An admin can change it under Fee Settings.`);
        }
        update.minOrderQuantity = min;
    } else if (body.minOrderQuantity === null || body.minOrderQuantity === '') {
        update.minOrderQuantity = DEFAULT_MIN_ORDER_QUANTITY;
    }

    if (sent(body.maxOrderQuantity)) {
        const max = toInt(body.maxOrderQuantity);
        if (!Number.isFinite(max) || max < 0) {
            throw ApiError.badRequest(`"${label}": the largest order quantity must be 0 or more. Use 0 for no limit.`);
        }
        if (max > cap) {
            throw ApiError.badRequest(`"${label}": the largest order quantity can be at most ${cap}, which is the platform limit right now. Enter ${cap} or less, or 0 for no limit. An admin can raise the limit under Fee Settings.`);
        }
        update.maxOrderQuantity = max;
    } else if (body.maxOrderQuantity === null || body.maxOrderQuantity === '') {
        update.maxOrderQuantity = 0;
    }

    return Object.keys(update).length ? update : undefined;
}

/** Cross-field check against the values that will actually be stored, so "max below min" cannot slip through a partial update. */
export function assertOrderQuantityRange(nextValues = {}, { label = 'This item' } = {}) {
    const min = toInt(nextValues.minOrderQuantity) || DEFAULT_MIN_ORDER_QUANTITY;
    const max = toInt(nextValues.maxOrderQuantity) || 0;
    if (max > 0 && max < min) {
        throw ApiError.badRequest(`Maximum order quantity for "${label}" must be greater than or equal to the minimum (${min})`);
    }
}
