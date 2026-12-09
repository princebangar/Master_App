/**
 * The rules of a promo code as PURE functions (no database, no clock of their own), so what the passenger sees when a code is
 * validated, what the quote shows, and what a booking charges come from one place.
 *
 * Money is rupees with two decimals, like the legacy taxi fare. A discount is rounded DOWN to the paisa (never more than the
 * rule gives), can never exceed the fare, and always leaves at least MIN_PAYABLE rupees to pay (a Rs 0 online payment cannot
 * be taken, and a free ride would settle with nothing to settle on).
 */
export const MIN_PAYABLE = 1;
export const IST_OFFSET_MS = 5.5 * 3600_000;

const floor2 = (n) => Math.floor(Number(n) * 100 + 1e-9) / 100;
const round2 = (n) => Math.round(Number(n) * 100) / 100;
const nonNeg = (v) => Math.max(0, Number(v) || 0);
export const money2 = round2;

/**
 * The platform's request filter (xss-clean) turns every `<` in a body into `&lt;` before a route sees it. Text that is stored as PLAIN text
 * or run through the tag whitelist below is decoded first, so the whitelist, not the filter's escaping, decides what survives.
 */
export const decodeLt = (v) => String(v ?? '').replace(/&lt;/gi, '<');

export const normalizeCode = (v) => String(v ?? '').trim().toUpperCase();

/**
 * A date the panel sends. A plain `YYYY-MM-DD` is a calendar day in India: the start of that day (from) or its last
 * millisecond (to), so a code "to 31 Oct" works through the whole of 31 Oct IST, not until 5:30 in the morning UTC.
 * Anything else with a time in it (an ISO string) is taken as written.
 */
export const parseDay = (value, edge) => {
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
    const s = String(value ?? '').trim();
    if (!s) return null;
    const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    if (day) {
        const [y, m, d] = [Number(day[1]), Number(day[2]), Number(day[3])];
        const utc = Date.UTC(y, m - 1, d);
        if (new Date(utc).getUTCDate() !== d) return null; // 31 Feb
        return new Date(edge === 'to' ? utc + 24 * 3600_000 - 1 - IST_OFFSET_MS : utc - IST_OFFSET_MS);
    }
    const t = new Date(s);
    return Number.isNaN(t.getTime()) ? null : t;
};

/** The promo's own locations: the list, or the single old field. */
export const promoLocationIds = (promo) => {
    const list = Array.isArray(promo?.service_location_ids) && promo.service_location_ids.length ? promo.service_location_ids : promo?.service_location_id ? [promo.service_location_id] : [];
    return [...new Set(list.map(String))];
};

export const audienceOf = (promo) => {
    const a = String(promo?.audience_type || '').toLowerCase();
    if (['all', 'specific_user', 'new_users'].includes(a)) return a;
    return promo?.user_specific === true ? 'specific_user' : 'all';
};

/**
 * What a code gives on a fare of `fareTotal` rupees (surge included, before insurance and any later charge).
 * `used` is what this passenger already holds against the code's cumulative cap.
 */
export const computeDiscount = ({ promo, fareTotal, used = 0 }) => {
    const total = round2(nonNeg(fareTotal));
    const flat = String(promo?.discount_type || 'percentage') === 'flat';
    const raw = flat ? nonNeg(promo?.discount_amount) : (total * Math.min(100, nonNeg(promo?.discount_percentage))) / 100;
    const cap = nonNeg(promo?.maximum_discount_amount);
    let discount = cap > 0 ? Math.min(raw, cap) : raw;
    const cum = nonNeg(promo?.cumulative_max_discount_amount);
    if (cum > 0) discount = Math.min(discount, Math.max(0, cum - nonNeg(used)));
    discount = Math.min(discount, Math.max(0, total - MIN_PAYABLE));
    discount = Math.max(0, floor2(discount));
    return { discount, payable: round2(total - discount), raw: round2(raw) };
};

/** Why a code cannot be used here, or null. Everything that needs no database; the service adds the new-user check and the limits. */
export const refusalFor = ({ promo, userId = '', fareTotal, context = {}, now }) => {
    if (!promo) return { reason: 'NOT_FOUND', message: 'Promo code not found.' };
    if (promo.active === false) return { reason: 'INACTIVE', message: 'This promo code is not active.' };
    const at = now instanceof Date ? now : new Date(now);
    if (promo.from_date && at < new Date(promo.from_date)) return { reason: 'NOT_STARTED', message: 'This promo code is not active yet.' };
    if (promo.to_date && at > new Date(promo.to_date)) return { reason: 'EXPIRED', message: 'This promo code has expired.' };
    const t = String(promo.transport_type || 'all').toLowerCase();
    if (t !== 'all' && t !== 'taxi') return { reason: 'TRANSPORT_TYPE_MISMATCH', message: 'This promo code is not valid for taxi rides.' };

    const locations = promoLocationIds(promo);
    if (locations.length && !(context.serviceLocationId && locations.includes(String(context.serviceLocationId)))) return { reason: 'SERVICE_LOCATION_MISMATCH', message: 'This promo code is not valid in this area.' };
    const zones = (promo.zone_ids || []).map(String);
    if (zones.length && !(context.zoneId && zones.includes(String(context.zoneId)))) return { reason: 'ZONE_MISMATCH', message: 'This promo code is not valid in this area.' };
    const vehicles = (promo.vehicle_type_ids || []).map(String);
    if (vehicles.length && !(context.vehicleTypeId && vehicles.includes(String(context.vehicleTypeId)))) return { reason: 'VEHICLE_MISMATCH', message: 'This promo code is not valid for this vehicle type.' };
    const methods = (promo.payment_methods || []).map((m) => String(m).toLowerCase());
    if (methods.length && context.paymentMethod && !methods.includes(String(context.paymentMethod).toLowerCase())) return { reason: 'PAYMENT_METHOD_MISMATCH', message: `This promo code is only valid for ${methods.join(' or ')} payment.` };

    if (audienceOf(promo) === 'specific_user' && String(promo.user_id || '') !== String(userId)) return { reason: 'USER_MISMATCH', message: 'This promo code is not valid for your account.' };

    const min = nonNeg(promo.minimum_trip_amount);
    if (nonNeg(fareTotal) < min) return { reason: 'MIN_TRIP', message: `This promo code needs a trip fare of at least Rs ${min}.` };
    return null;
};
