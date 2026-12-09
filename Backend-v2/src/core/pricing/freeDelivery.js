/**
 * Platform-funded free delivery: "order Rs 300 or more from a restaurant within 3 km, and
 * delivery is free."
 *
 * Two conditions, both required. Distance alone would give away long trips on tiny
 * baskets; order value alone would give away a 20 km run because someone spent enough.
 *
 * Admin-only: waiving the fee costs the platform, not the restaurant. The rider is still
 * paid in full and the difference is absorbed centrally.
 *
 * Pure. The distance handed in must be the same road distance the delivery slab was
 * priced from, never a straight line, or a customer would be quoted a hill-road fee and
 * judged against a crow-flies radius.
 */

export const DEFAULT_FREE_DELIVERY_RULE = Object.freeze({
    isEnabled: false,
    maxDistanceKm: 3,
    minOrderAmount: 300,
});

/**
 * A distance that was never measured. Number(null) is 0, so without this an absent
 * coordinate would read as "zero kilometres away" and qualify, turning every geocoding
 * failure into free delivery.
 */
const isUnmeasured = (value) =>
    value === null || value === undefined || value === '' || typeof value === 'boolean';

const toNonNegative = (value, fallback) => {
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 ? n : fallback;
};

/** Fill in whatever the settings document is missing so pricing never reasons about a half-configured rule. */
export function normalizeFreeDeliveryRule(raw = null) {
    const source = raw && typeof raw === 'object' ? raw : {};
    return {
        isEnabled: source.isEnabled === true,
        maxDistanceKm: toNonNegative(source.maxDistanceKm, DEFAULT_FREE_DELIVERY_RULE.maxDistanceKm),
        minOrderAmount: toNonNegative(source.minOrderAmount, DEFAULT_FREE_DELIVERY_RULE.minOrderAmount),
    };
}

/** Validate what an admin typed. Returns a reason instead of throwing so the panel can show it. */
export function validateFreeDeliveryRule(raw = {}) {
    const rule = normalizeFreeDeliveryRule(raw);
    if (!rule.isEnabled) return { ok: true, reason: '', rule };

    if (!(rule.maxDistanceKm > 0)) {
        return { ok: false, reason: 'Set a radius above zero, or switch the rule off.', rule };
    }
    // A radius wider than the platform delivers is free delivery on everything: almost
    // certainly a typo for 5 rather than 50.
    if (rule.maxDistanceKm > 50) {
        return { ok: false, reason: 'That radius looks too large. Use 50 km or less.', rule };
    }
    if (!(rule.minOrderAmount > 0)) {
        return { ok: false, reason: 'Set a minimum order amount above zero, or switch the rule off.', rule };
    }
    return { ok: true, reason: '', rule };
}

/**
 * Does this order qualify? A null distance means it could not be measured, which does
 * NOT qualify. Inclusive at both edges: "within 3 km" and "Rs 300 and above" are read
 * that way by the admin who set them and the customer who was shown them.
 */
export function qualifiesForFreeDelivery({ rule, distanceKm, subtotal } = {}) {
    const normalized = normalizeFreeDeliveryRule(rule);
    if (!normalized.isEnabled) return false;
    if (!(normalized.maxDistanceKm > 0) || !(normalized.minOrderAmount > 0)) return false;

    if (isUnmeasured(distanceKm) || isUnmeasured(subtotal)) return false;
    const km = Number(distanceKm);
    const value = Number(subtotal);
    if (!Number.isFinite(km) || km < 0) return false;
    if (!Number.isFinite(value)) return false;

    return km <= normalized.maxDistanceKm && value >= normalized.minOrderAmount;
}

/**
 * How a single restaurant relates to the platform-wide rule. 'inherit' is the default.
 * 'off' is its own state rather than a disabled custom rule: excluding one restaurant
 * from a platform promotion says something different from a custom radius later switched
 * off, and merging the two loses the numbers the admin had typed.
 */
export const RESTAURANT_FREE_DELIVERY_MODES = Object.freeze(['inherit', 'off', 'custom']);

export const DEFAULT_RESTAURANT_FREE_DELIVERY = Object.freeze({
    mode: 'inherit',
    maxDistanceKm: 3,
    minOrderAmount: 300,
});

export function normalizeRestaurantFreeDelivery(raw = null) {
    const source = raw && typeof raw === 'object' ? raw : {};
    const mode = RESTAURANT_FREE_DELIVERY_MODES.includes(source.mode)
        ? source.mode
        : DEFAULT_RESTAURANT_FREE_DELIVERY.mode;
    return {
        mode,
        maxDistanceKm: toNonNegative(source.maxDistanceKm, DEFAULT_RESTAURANT_FREE_DELIVERY.maxDistanceKm),
        minOrderAmount: toNonNegative(source.minOrderAmount, DEFAULT_RESTAURANT_FREE_DELIVERY.minOrderAmount),
    };
}

/**
 * Merge what an admin just submitted over what is stored, so switching a restaurant to
 * 'inherit' or 'off' does not throw away its radius and minimum. A non-positive number
 * counts as absent: no valid rule uses zero, so a panel sending 0 for a disabled input
 * is saying "nothing here".
 */
export function mergeRestaurantFreeDelivery(incoming = {}, stored = null) {
    const current = normalizeRestaurantFreeDelivery(stored);
    const source = incoming && typeof incoming === 'object' ? incoming : {};

    const keep = (value, fallback) => {
        const n = Number(value);
        return Number.isFinite(n) && n > 0 ? n : fallback;
    };

    return {
        mode: RESTAURANT_FREE_DELIVERY_MODES.includes(source.mode) ? source.mode : current.mode,
        maxDistanceKm: keep(source.maxDistanceKm, current.maxDistanceKm),
        minOrderAmount: keep(source.minOrderAmount, current.minOrderAmount),
    };
}

export function validateRestaurantFreeDelivery(raw = {}) {
    const setting = normalizeRestaurantFreeDelivery(raw);
    // Only a custom rule has numbers worth checking; inherit and off carry whatever was
    // last typed, so validating them would block saving an opt-out.
    if (setting.mode !== 'custom') return { ok: true, reason: '', setting };

    const verdict = validateFreeDeliveryRule({ ...setting, isEnabled: true });
    return { ok: verdict.ok, reason: verdict.reason, setting };
}

/**
 * Which rule governs this order, and where it came from. A restaurant's own setting wins
 * when it is not 'inherit', so an explicit 'off' beats an enabled platform rule. `source`
 * is returned so reconciliation can tell a platform promotion from a per-restaurant one.
 */
export function resolveEffectiveFreeDeliveryRule({ restaurant = null, platform = null } = {}) {
    const setting = normalizeRestaurantFreeDelivery(restaurant);

    if (setting.mode === 'off') {
        return { rule: { ...DEFAULT_FREE_DELIVERY_RULE, isEnabled: false }, source: 'restaurant_off' };
    }
    if (setting.mode === 'custom') {
        return {
            rule: { isEnabled: true, maxDistanceKm: setting.maxDistanceKm, minOrderAmount: setting.minOrderAmount },
            source: 'restaurant',
        };
    }
    const platformRule = normalizeFreeDeliveryRule(platform);
    return { rule: platformRule, source: platformRule.isEnabled ? 'platform' : 'none' };
}

/** Menu and checkout copy: "Free delivery within 3 km on orders of ₹300 or more". */
export function describeFreeDeliveryRule(raw = null) {
    const rule = normalizeFreeDeliveryRule(raw);
    if (!rule.isEnabled) return '';
    return `Free delivery within ${rule.maxDistanceKm} km on orders of ₹${rule.minOrderAmount} or more`;
}

/**
 * How much more the customer needs to spend to earn it, when they are already close
 * enough. Null when the rule cannot apply at this distance, so checkout never nudges
 * toward something unreachable.
 */
export function describeFreeDeliveryGap({ rule, distanceKm, subtotal } = {}) {
    const normalized = normalizeFreeDeliveryRule(rule);
    if (!normalized.isEnabled) return null;

    if (isUnmeasured(distanceKm)) return null;
    const km = Number(distanceKm);
    if (!Number.isFinite(km) || km < 0 || km > normalized.maxDistanceKm) return null;

    const value = Number(subtotal) || 0;
    if (value >= normalized.minOrderAmount) return null;

    const shortBy = Math.round((normalized.minOrderAmount - value) * 100) / 100;
    return { shortBy, minOrderAmount: normalized.minOrderAmount, maxDistanceKm: normalized.maxDistanceKm };
}
