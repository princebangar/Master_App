import { SURGE_TIMEZONE, slotRanges } from '../catalog/surge.js';

/**
 * The money rules of a ride, as pure functions (no database, no clock of their own), so the quote the rider sees, the
 * booking, and completion cannot drift apart. Ported from the old backend's common/rideFare.js, platformFee.js,
 * surgeSlot.js and rideInsurance.js with the same arithmetic:
 *
 *   - within the base distance the fare is the base price alone;
 *   - past it: base + (km past the base) x per-km + minutes x per-minute;
 *   - service tax on that subtotal, then the platform fee on top (untaxed);
 *   - rounded to a whole rupee, then the zone's surge added (a time slot is a percent of the pre-surge fare and replaces
 *     the zone's flat surge; outside every slot the flat surge applies when the zone has it on).
 *
 * Rupees with two decimals, like the legacy taxi. Commission and settlement are not here (Slice 4); the rule values that
 * settlement needs are copied into the ride's `fareSnapshot` at booking by fare.service.js.
 */
export const money = (value) => Math.round(Number(value) * 100) / 100;
const nonNeg = (v) => Math.max(0, Number(v) || 0);

/** admin_commision_type: 1 = percent of the ride subtotal, anything else = flat. */
export const resolvePlatformFee = (rule, subtotal) => {
    const value = Number(rule?.admin_commision);
    if (!Number.isFinite(value) || value <= 0) return 0;
    const type = Number(rule?.admin_commision_type ?? 1);
    const base = Number.isFinite(Number(subtotal)) ? Math.max(0, Number(subtotal)) : 0;
    const fee = type === 1 ? (base * value) / 100 : value;
    return Number.isFinite(fee) && fee > 0 ? fee : 0;
};

/** The fare for a ride from its vehicle's fare rule; null when there is nothing to charge from (the ride must then be refused). */
export const computeRideFare = ({ rule, distanceMeters = 0, durationMinutes = 0, surgeAmount = 0 } = {}) => {
    if (!rule) return null;
    const basePrice = nonNeg(rule.base_price);
    const baseDistanceKm = nonNeg(rule.base_distance);
    const perKm = nonNeg(rule.price_per_distance);
    const perMinute = nonNeg(rule.time_price);
    const taxPercent = nonNeg(rule.service_tax);

    const distanceKm = nonNeg(distanceMeters) / 1000;
    const minutes = nonNeg(durationMinutes);
    const withinBase = baseDistanceKm > 0 && distanceKm <= baseDistanceKm;
    const distanceFare = withinBase ? 0 : Math.max(0, distanceKm - baseDistanceKm) * perKm;
    const timeFare = withinBase ? 0 : minutes * perMinute;
    const subtotal = basePrice + distanceFare + timeFare;
    if (!(subtotal > 0)) return null;

    const serviceTax = (subtotal * taxPercent) / 100;
    const platformFee = resolvePlatformFee(rule, subtotal);
    const fareBeforeSurge = Math.max(0, Math.round(subtotal + serviceTax + platformFee));
    const surge = money(nonNeg(surgeAmount));

    const lines = { baseFare: money(basePrice), distanceFare: money(distanceFare), timeFare: money(timeFare), serviceTax: money(serviceTax), platformFee: money(platformFee) };
    // Against the printed lines, so the rows a rider sees add up to the total to the paisa.
    const printed = Object.values(lines).reduce((sum, v) => sum + v, 0);
    return { ...lines, subtotal: money(subtotal), serviceTaxPercent: taxPercent, roundOff: money(fareBeforeSurge - printed), fareBeforeSurge, surge, total: money(fareBeforeSurge + surge) };
};

// ------------------------------------------------------------------------------------------------------- surge
/** Minutes since Sunday 00:00 in the surge time zone. */
export const minuteOfWeek = (at = new Date(), timeZone = SURGE_TIMEZONE) => {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(at);
    const get = (type) => parts.find((p) => p.type === type)?.value;
    const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday'));
    return day * 1440 + Number(get('hour')) * 60 + Number(get('minute'));
};

const slotCoversVehicle = (slot, vehicleTypeId) => {
    const ids = (slot.vehicle_type_ids || []).map(String);
    return ids.length === 0 || (vehicleTypeId != null && ids.includes(String(vehicleTypeId)));
};

/** The slot that applies to this vehicle in this zone at `at`. Should old data hold two overlapping slots the higher percent wins, never both. */
export const pickSurgeSlot = (slots = [], { zoneId, vehicleTypeId, at = new Date() } = {}) => {
    if (!zoneId) return null;
    const now = minuteOfWeek(at);
    let best = null;
    for (const slot of slots) {
        if (slot.active === false) continue;
        if (!(slot.zone_ids || []).map(String).includes(String(zoneId))) continue;
        if (!slotCoversVehicle(slot, vehicleTypeId)) continue;
        if (!slotRanges(slot).some(([from, to]) => now >= from && now < to)) continue;
        if (!best || Number(slot.percent) > Number(best.percent)) best = slot;
    }
    return best;
};

export const surgeFromPercent = (fareBeforeSurge, percent) => Math.max(0, Math.round((nonNeg(fareBeforeSurge) * nonNeg(percent)) / 100));

/** The surge for one vehicle in the pickup zone; `zone.ride_surge_enabled` switches on the flat `rule.ride_surge_amount` outside every slot. */
export const resolveRideSurge = ({ zone, rule, slots = [], vehicleTypeId, fareBeforeSurge, at = new Date() }) => {
    const slot = pickSurgeSlot(slots, { zoneId: zone?._id, vehicleTypeId, at });
    if (slot) return { amount: surgeFromPercent(fareBeforeSurge, slot.percent), percent: Number(slot.percent), slotId: slot._id || null, slotName: slot.name || `${slot.start_time}-${slot.end_time}` };
    return { amount: zone?.ride_surge_enabled ? nonNeg(rule?.ride_surge_amount) : 0, percent: 0, slotId: null, slotName: '' };
};

// ------------------------------------------------------------------------------------------------- insurance
const planApplies = (plan, { vehicleTypeId, zoneId }) => {
    if (!plan || plan.active === false) return false;
    const vehicles = (plan.vehicle_type_ids || []).map(String);
    const zones = (plan.zone_ids || []).map(String);
    if (vehicles.length && !(vehicleTypeId && vehicles.includes(String(vehicleTypeId)))) return false;
    if (zones.length && !(zoneId && zones.includes(String(zoneId)))) return false;
    return true;
};
/** The premium for a ride whose fare (surge included) is `fare`: whole rupees. */
export const premiumFor = (plan, fare) => {
    if (!plan) return 0;
    const value = nonNeg(plan.premium_value);
    return plan.premium_type === 'percent' ? Math.round((nonNeg(fare) * value) / 100) : Math.round(value);
};
export const availablePlans = (plans = [], { vehicleTypeId, zoneId, fare }) => plans
    .filter((p) => planApplies(p, { vehicleTypeId, zoneId }))
    .sort((a, b) => (Number(a.sort_order) || 0) - (Number(b.sort_order) || 0))
    .map((p) => ({ id: String(p._id), name: p.name, description: p.description || '', provider: p.provider || '', cover_amount: nonNeg(p.cover_amount), terms_url: p.terms_url || '', premium_type: p.premium_type, premium_value: nonNeg(p.premium_value), premium: premiumFor(p, fare) }));
/** The frozen record a booked ride carries: charged only when the ride completes, never discounted, no commission. */
export const insuranceSnapshot = (plan, fare) => ({ plan_id: plan._id, name: plan.name, provider: plan.provider || '', cover_amount: nonNeg(plan.cover_amount), premium_type: plan.premium_type, premium_value: nonNeg(plan.premium_value), premium: premiumFor(plan, fare) });

// ---------------------------------------------------------------------------------- waiting and cancellation
/** Rupees for the time the driver waited at pickup (arrival to trip start), past the free minutes. Measured from the ride's own timestamps. */
export const computeWaitingCharge = ({ arrivedAt, startedAt, ratePerMinute = 0, freeMinutes = 0 }) => {
    if (!arrivedAt || !startedAt) return 0;
    const waitedMs = new Date(startedAt).getTime() - new Date(arrivedAt).getTime();
    const waited = Number.isFinite(waitedMs) ? Math.max(0, Math.ceil(waitedMs / 60000)) : 0;
    return money(Math.max(0, waited - nonNeg(freeMinutes)) * nonNeg(ratePerMinute));
};

/**
 * What a passenger owes for cancelling, from the fare rule frozen on the ride. Free inside the window after the driver
 * accepted; after it, the stage flags decide (accepted / reached pickup / OTP stage); fixed charge wins over percent;
 * capped by `max_cancellation_fee`. Returns { fee, reason } (fee 0 with the reason it is free). Not charged here:
 * the amount is recorded on the ride and as a pending due (Slice 4 collects it).
 */
export const computeCancellationFee = ({ rule = {}, ride, at = new Date() }) => {
    if (rule.enable_cancellation_charge === false) return { fee: 0, reason: 'cancellation charge is switched off' };
    const acceptedAt = ride.acceptedAt ? new Date(ride.acceptedAt) : null;
    if (!acceptedAt) return { fee: 0, reason: 'no driver had accepted' };
    const minutes = (new Date(at).getTime() - acceptedAt.getTime()) / 60000;
    const freeWindow = Number(rule.free_cancellation_time ?? 2);
    if (minutes < freeWindow) return { fee: 0, reason: `within the free window of ${freeWindow} minutes` };

    const reachedPickup = Boolean(ride.arrivedAt) || ride.liveStatus === 'arriving';
    const applies = reachedPickup
        ? Boolean(rule.charge_after_driver_reached_pickup || rule.charge_after_otp || rule.charge_after_driver_accepted)
        : Boolean(rule.charge_after_driver_accepted);
    if (!applies) return { fee: 0, reason: 'no charge at this stage' };

    const base = Math.max(money(ride.fare || 0), money(ride.baseFare || 0), 0);
    const fixed = nonNeg(rule.fixed_cancellation_charge);
    const percent = nonNeg(rule.percentage_cancellation_charge);
    let fee = fixed > 0 ? fixed : percent > 0 ? money((base * percent) / 100) : 0;
    const cap = nonNeg(rule.max_cancellation_fee);
    if (cap > 0 && fee > cap) fee = cap;
    return { fee: money(fee), reason: fee > 0 ? 'cancellation charge applies' : 'no charge configured' };
};
