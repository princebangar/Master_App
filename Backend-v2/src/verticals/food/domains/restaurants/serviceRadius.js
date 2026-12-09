/**
 * How far a restaurant delivers: "we serve within 10 km of the kitchen." Pure.
 *
 * One rule, one place. The number lives on the restaurant document (`serviceRadiusKm`). The
 * restaurant app and the admin panel both write it through one service that validates it here, so
 * neither side can store something the other would refuse. Everything that reads it (the customer
 * listing, the cart quote, order placement) resolves it here too, so a restaurant can never be
 * listed by one rule and refused by another.
 *
 * The radius narrows the zone; it does not replace it. An address must be inside the zone the
 * admin drew AND within the restaurant's radius.
 *
 * The platform ceiling (`maxRadiusKm`) is admin-owned. It bounds what can be saved AND what is
 * enforced: an admin who lowers the ceiling to 8 km does not have to chase every restaurant that
 * saved 12; they are served at 8 until they choose otherwise, and their own 12 is kept, so raising
 * the ceiling again restores it.
 */

export const SERVICE_RADIUS_LIMITS = Object.freeze({
    /** Below this a typo (0.1 for 10) would hide a restaurant from nearly everyone. */
    MIN_KM: 1,
    /** The ceiling when an admin has never set one. */
    DEFAULT_MAX_KM: 20,
    /** The highest ceiling an admin may set. A radius wider than this is not a radius. */
    ABSOLUTE_MAX_KM: 100,
});

const round2 = (n) => Math.round(Number(n) * 100) / 100;
const isBlank = (value) => value === null || value === undefined || value === '';
// Number([5]) is 5 and Number(true) is 1: a JSON body can carry either, and neither is a radius.
const toNumber = (value) => (typeof value === 'object' || typeof value === 'boolean' ? NaN : Number(value));

/** Fill in whatever the settings document is missing. */
export function normalizeServiceRadiusSettings(raw = null) {
    const source = raw && typeof raw === 'object' ? raw : {};
    const max = isBlank(source.maxRadiusKm) ? NaN : toNumber(source.maxRadiusKm);
    return {
        maxRadiusKm: Number.isFinite(max) && max >= SERVICE_RADIUS_LIMITS.MIN_KM && max <= SERVICE_RADIUS_LIMITS.ABSOLUTE_MAX_KM
            ? round2(max)
            : SERVICE_RADIUS_LIMITS.DEFAULT_MAX_KM,
    };
}

/** Validate the platform ceiling an admin typed. Returns a reason rather than throwing. */
export function validateServiceRadiusSettings(raw = {}) {
    const max = isBlank(raw?.maxRadiusKm) ? NaN : toNumber(raw.maxRadiusKm);
    if (!Number.isFinite(max)) return { ok: false, reason: 'Enter the largest delivery radius a restaurant may set, in km.' };
    if (max < SERVICE_RADIUS_LIMITS.MIN_KM) return { ok: false, reason: `The largest radius must be at least ${SERVICE_RADIUS_LIMITS.MIN_KM} km.` };
    if (max > SERVICE_RADIUS_LIMITS.ABSOLUTE_MAX_KM) return { ok: false, reason: `The largest radius cannot be more than ${SERVICE_RADIUS_LIMITS.ABSOLUTE_MAX_KM} km.` };
    return { ok: true, reason: '', settings: { maxRadiusKm: round2(max) } };
}

/**
 * Validate a radius a restaurant or an admin typed. Blank clears it (back to "the zone decides").
 * The same bounds apply to both sides on purpose: if an admin could save 30 km under a 20 km
 * ceiling, the restaurant would open its settings, see a value it cannot save, and be unable to
 * change anything else on that screen.
 */
export function validateServiceRadius(value, settings = null) {
    if (isBlank(value)) return { ok: true, reason: '', radiusKm: null };
    const { maxRadiusKm } = normalizeServiceRadiusSettings(settings);
    const km = toNumber(value);
    if (!Number.isFinite(km)) return { ok: false, reason: 'Enter the delivery radius as a number of km.' };
    if (km < SERVICE_RADIUS_LIMITS.MIN_KM) return { ok: false, reason: `The delivery radius must be at least ${SERVICE_RADIUS_LIMITS.MIN_KM} km.` };
    if (km > maxRadiusKm) return { ok: false, reason: `The delivery radius cannot be more than ${maxRadiusKm} km.` };
    return { ok: true, reason: '', radiusKm: round2(km) };
}

/**
 * The radius actually enforced today. A restaurant with no radius of its own gets the platform's
 * (`isDefault`): it used to get none, so the admin's radius bound only the restaurants that had set
 * one and the rest delivered at any distance. A restaurant's own radius can only narrow it.
 * `capped` is true when the ceiling holds it below what it saved, so both panels can say so.
 */
export function resolveEffectiveServiceRadius({ restaurantRadiusKm = null, settings = null } = {}) {
    const { maxRadiusKm } = normalizeServiceRadiusSettings(settings);
    const saved = isBlank(restaurantRadiusKm) ? NaN : toNumber(restaurantRadiusKm);
    if (!Number.isFinite(saved) || saved <= 0) {
        return { radiusKm: maxRadiusKm, savedRadiusKm: null, maxRadiusKm, capped: false, isDefault: true };
    }
    const radiusKm = round2(Math.min(saved, maxRadiusKm));
    return { radiusKm, savedRadiusKm: round2(saved), maxRadiusKm, capped: radiusKm < saved, isDefault: false };
}

const toKm = (value) => {
    if (isBlank(value)) return null;
    const n = toNumber(value);
    return Number.isFinite(n) && n >= 0 ? round2(n) : null;
};

/**
 * Does this restaurant deliver to this address? Judged on the SAME road distance the fee was priced
 * from, so a cart showing "8.4 km" can never be refused by a 10 km restaurant because the check
 * measured something else.
 *
 * A distance that was never measured does NOT pass when a radius is set: Number(null) is 0, and
 * reading "unknown" as "zero km away" would let every geocoding failure through the one check the
 * restaurant asked for. Inclusive at the edge ("within 10 km" includes 10.0).
 */
export function judgeServiceRadius({ radiusKm = null, distanceKm = null, measured = true } = {}) {
    const limit = isBlank(radiusKm) ? NaN : toNumber(radiusKm);
    if (!Number.isFinite(limit) || limit <= 0) {
        return { applies: false, deliverable: true, radiusKm: null, distanceKm: toKm(distanceKm), reason: '' };
    }
    const km = measured ? toKm(distanceKm) : null;
    if (km === null) {
        return {
            applies: true, deliverable: false, radiusKm: round2(limit), distanceKm: null, code: 'DISTANCE_UNKNOWN',
            reason: `This restaurant only delivers within ${round2(limit)} km, and we could not work out how far your address is. Please pick a delivery address with a location.`,
        };
    }
    if (km > limit) {
        return {
            applies: true, deliverable: false, radiusKm: round2(limit), distanceKm: km, code: 'OUTSIDE_SERVICE_RADIUS',
            reason: `This restaurant only delivers within ${round2(limit)} km. Your address is ${km} km away.`,
        };
    }
    return { applies: true, deliverable: true, radiusKm: round2(limit), distanceKm: km, reason: '' };
}
