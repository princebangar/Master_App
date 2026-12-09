import { ApiError } from '../../../../platform/errors/ApiError.js';

/**
 * Self-drive rental: the money and time rules, pure (no database, no clock of its own).
 *
 * The flow (from the old app, with the prices worked out HERE instead of trusted from the phone):
 *   pickup and return time + a package of the vehicle  ->  the package price is the booking's cost, and the advance is a share of it
 *   the store hands the vehicle over (meter and fuel noted)  ->  the clock starts
 *   the customer ends the rental, the store takes it back (meter and fuel noted)  ->  the final charge is worked out and the rest is paid
 *
 * The final charge: the package price covers `durationHours` and `includedKm`. Past the hours (after a short grace) every started extra
 * hour costs `extraHourPrice`; past the km (read from the two meter readings) every extra km costs `extraKmPrice`.
 */
export const BOOKING_STATUS = Object.freeze({
    PENDING: 'pending', // asked for; waiting for the store to confirm
    CONFIRMED: 'confirmed', // the store has it ready
    ASSIGNED: 'assigned', // handed over: the customer has the vehicle
    END_REQUESTED: 'end_requested', // the customer says they are done; the store has to take it back
    COMPLETED: 'completed',
    CANCELLED: 'cancelled',
});
const S = BOOKING_STATUS;
export const ACTIVE_STATUSES = Object.freeze([S.PENDING, S.CONFIRMED, S.ASSIGNED, S.END_REQUESTED]);
/** Where a booking may go from each status (the store and the admin move it; the customer only cancels or ends). */
export const TRANSITIONS = Object.freeze({
    [S.PENDING]: [S.CONFIRMED, S.CANCELLED],
    [S.CONFIRMED]: [S.ASSIGNED, S.CANCELLED],
    [S.ASSIGNED]: [S.END_REQUESTED, S.COMPLETED],
    [S.END_REQUESTED]: [S.COMPLETED],
    [S.COMPLETED]: [],
    [S.CANCELLED]: [],
});
export const canMove = (from, to) => (TRANSITIONS[from] || []).includes(to);

const HOUR = 3600_000;
const nonNeg = (v) => Math.max(0, Number(v) || 0);
export const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

export const MIN_LEAD_MS = 30 * 60_000; // a pickup at least half an hour from now
export const MAX_AHEAD_MS = 90 * 24 * HOUR; // and at most 90 days away
export const MAX_RENTAL_MS = 30 * 24 * HOUR; // a rental lasts at most 30 days
export const GRACE_MINUTES = 15; // late by up to this long is not an extra hour

/** The package of a vehicle the customer chose (an active one, found by its id), or a 400. */
export const resolvePackage = (vehicle, packageId) => {
    const list = Array.isArray(vehicle?.pricing) ? vehicle.pricing : [];
    const pkg = list.find((p) => String(p.id) === String(packageId) && p.active !== false);
    if (!pkg) throw ApiError.badRequest('Choose one of the packages of this vehicle.');
    return pkg;
};

/** What is paid at booking: nothing, all of it, a percentage of it, or a fixed amount (never more than the package price). */
export const advanceFor = (advancePayment, packagePrice) => {
    const price = nonNeg(packagePrice);
    if (!advancePayment || advancePayment.enabled !== true) return 0;
    const amount = nonNeg(advancePayment.amount);
    switch (advancePayment.paymentMode) {
        case 'full': return round2(price);
        case 'fixed': return round2(Math.min(amount, price));
        default: return round2(Math.min((price * Math.min(amount, 100)) / 100, price));
    }
};

/** The pickup and return times of a request, checked. Returns { pickup, returnAt, requestedHours }. */
export const checkWindow = ({ pickup, returnAt, now = Date.now() }) => {
    const from = new Date(pickup); const to = new Date(returnAt);
    if (Number.isNaN(from.getTime())) throw ApiError.badRequest('Choose a valid pickup date and time.');
    if (Number.isNaN(to.getTime())) throw ApiError.badRequest('Choose a valid return date and time.');
    if (from.getTime() < now + MIN_LEAD_MS) throw ApiError.badRequest('Choose a pickup time at least 30 minutes from now.');
    if (from.getTime() > now + MAX_AHEAD_MS) throw ApiError.badRequest('You can book up to 90 days ahead.');
    if (to.getTime() <= from.getTime()) throw ApiError.badRequest('The return time must be after the pickup time.');
    if (to.getTime() - from.getTime() > MAX_RENTAL_MS) throw ApiError.badRequest('A rental can be at most 30 days.');
    return { pickup: from, returnAt: to, requestedHours: round2((to.getTime() - from.getTime()) / HOUR) };
};

/**
 * The final charge when the vehicle comes back.
 *   pkg            the booking's frozen package { price, durationHours, includedKm, extraHourPrice, extraKmPrice }
 *   handoverAt     when the vehicle was handed over (the clock starts here)
 *   returnedAt     when it came back
 *   meterStart/End the two meter readings in km (either missing: the km are not judged)
 * Returns { base, extraHours, extraHourCharge, kmDriven, extraKm, extraKmCharge, elapsedMinutes, total }.
 */
export const computeFinalCharge = ({ pkg, handoverAt, returnedAt, meterStart = null, meterEnd = null }) => {
    const base = nonNeg(pkg?.price);
    const start = new Date(handoverAt).getTime(); const end = new Date(returnedAt).getTime();
    const elapsedMs = Number.isFinite(start) && Number.isFinite(end) ? Math.max(0, end - start) : 0;
    const elapsedMinutes = Math.ceil(elapsedMs / 60_000);
    const includedMinutes = nonNeg(pkg?.durationHours) * 60;
    const lateMinutes = Math.max(0, elapsedMinutes - includedMinutes - GRACE_MINUTES);
    const extraHours = lateMinutes > 0 ? Math.ceil(Math.max(0, elapsedMinutes - includedMinutes) / 60) : 0;
    const extraHourCharge = round2(extraHours * nonNeg(pkg?.extraHourPrice));

    const haveMeters = meterStart !== null && meterStart !== undefined && meterEnd !== null && meterEnd !== undefined && Number.isFinite(Number(meterStart)) && Number.isFinite(Number(meterEnd));
    const kmDriven = haveMeters ? Math.max(0, round2(Number(meterEnd) - Number(meterStart))) : null;
    const includedKm = nonNeg(pkg?.includedKm);
    const extraKm = kmDriven !== null && includedKm > 0 ? Math.max(0, round2(kmDriven - includedKm)) : 0;
    const extraKmCharge = round2(extraKm * nonNeg(pkg?.extraKmPrice));
    return { base: round2(base), extraHours, extraHourCharge, kmDriven, extraKm, extraKmCharge, elapsedMinutes, total: round2(base + extraHourCharge + extraKmCharge) };
};

/**
 * What a customer gets back for cancelling before the vehicle is handed over: all the advance when it is far enough ahead of the pickup,
 * otherwise the advance less the vehicle's cancellation fee. Returns { refund, fee, reason }.
 */
export const cancellationRefund = ({ advancePaid, pickupAt, now = Date.now(), policy = {} }) => {
    const paid = nonNeg(advancePaid);
    if (!(paid > 0)) return { refund: 0, fee: 0, reason: 'nothing was paid' };
    const freeBefore = policy.freeBeforeHours === undefined || policy.freeBeforeHours === null ? 24 : nonNeg(policy.freeBeforeHours);
    const hoursAhead = (new Date(pickupAt).getTime() - now) / HOUR;
    if (hoursAhead >= freeBefore) return { refund: round2(paid), fee: 0, reason: `cancelled ${freeBefore} hours or more before pickup` };
    const feePercent = Math.min(100, nonNeg(policy.feePercent === undefined || policy.feePercent === null ? 20 : policy.feePercent));
    const fee = round2((paid * feePercent) / 100);
    return { refund: round2(paid - fee), fee, reason: `cancelled less than ${freeBefore} hours before pickup` };
};

// ------------------------------------------------------------------------------------------------- tracking
const EARTH_M = 6_371_000;
export const distanceMeters = (a, b) => {
    if (!Array.isArray(a) || !Array.isArray(b)) return null;
    const [lng1, lat1] = a.map(Number); const [lng2, lat2] = b.map(Number);
    if (![lng1, lat1, lng2, lat2].every(Number.isFinite)) return null;
    const rad = (d) => (d * Math.PI) / 180;
    const h = Math.sin(rad(lat2 - lat1) / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lng2 - lng1) / 2) ** 2;
    return 2 * EARTH_M * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
};

/** inside | outside | unknown: where the vehicle is against the store's allowed radius. */
export const zoneStatusOf = ({ point, store, radiusMeters }) => {
    const d = distanceMeters(point, store);
    if (d === null) return 'unknown';
    return d <= nonNeg(radiusMeters) ? 'inside' : 'outside';
};

export const LOCATION_STALE_MS = 2 * 60_000;
/** active (a fresh position), location_off (the app has stopped sending), inactive (not out on a rental). */
export const trackingStatusOf = ({ status, lastLocationAt, now = Date.now() }) => {
    if (status !== S.ASSIGNED && status !== S.END_REQUESTED) return 'inactive';
    const t = lastLocationAt ? new Date(lastLocationAt).getTime() : NaN;
    return Number.isFinite(t) && now - t <= LOCATION_STALE_MS ? 'active' : 'location_off';
};
