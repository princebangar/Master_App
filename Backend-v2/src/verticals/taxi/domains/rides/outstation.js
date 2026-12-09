import { ApiError } from '../../../../platform/errors/ApiError.js';
import { computeRideFare, money } from './fare.js';

/**
 * Outstation: a trip from the passenger's city to ANOTHER place, one way or there-and-back over several days. It rides on the same ride
 * engine as a city ride (`serviceType: 'outstation'`); what differs is here:
 *
 *   - the trip is described by `outstation` { tripType, returnAt, days, passengers } (validated by `normalizeOutstationTrip`);
 *   - the fare uses the rule's OUTSTATION rates (`outstation_base_price`, `outstation_base_distance`, `outstation_price_per_distance`)
 *     and, for a round trip, a minimum number of km for every day away plus a driver allowance per day (`computeOutstationFare`);
 *   - the ride is offered only to drivers who switched Outstation on.
 *
 * Pure: no database, no clock of its own.
 */
export const TRIP_TYPES = Object.freeze(['one_way', 'round_trip']);
const DAY_MS = 24 * 60 * 60 * 1000;
export const MAX_TRIP_DAYS = 30;
export const MIN_STAY_MS = 60 * 60 * 1000; // a round trip must come back at least an hour after it leaves

const nonNeg = (v) => Math.max(0, Number(v) || 0);

/**
 * The trip the passenger described, checked.
 *   input              the `outstation` object from the request (any shape; only these keys are read)
 *   pickupAt           when the trip leaves (a Date): the scheduled time, or now
 *   roundTripEnabled   the admin's switch (general setting `enable_outstation_round_trip`)
 * Returns { tripType, returnAt, days, passengers }. Throws a 400 with a message the passenger can act on.
 */
export const normalizeOutstationTrip = ({ input, pickupAt, roundTripEnabled = true } = {}) => {
    const o = input && typeof input === 'object' ? input : {};
    const raw = String(o.tripType || 'one_way').trim().toLowerCase().replace(/[\s-]+/g, '_');
    if (!TRIP_TYPES.includes(raw)) throw ApiError.badRequest('Choose one way or round trip.');
    const passengers = o.passengers === undefined || o.passengers === null || o.passengers === '' ? 1 : Number(o.passengers);
    if (!Number.isInteger(passengers) || passengers < 1 || passengers > 12) throw ApiError.badRequest('Passengers must be a whole number from 1 to 12.');
    if (raw === 'one_way') return { tripType: 'one_way', returnAt: null, days: 1, passengers };

    if (!roundTripEnabled) throw ApiError.badRequest('Round trips are not available right now. Book a one way trip.');
    if (o.returnAt === undefined || o.returnAt === null || o.returnAt === '') throw ApiError.badRequest('Choose when you want to come back.');
    const returnAt = new Date(o.returnAt);
    if (Number.isNaN(returnAt.getTime())) throw ApiError.badRequest('Choose a valid return time.');
    const leave = pickupAt instanceof Date ? pickupAt : new Date(pickupAt);
    const away = returnAt.getTime() - leave.getTime();
    if (away < MIN_STAY_MS) throw ApiError.badRequest('The return time must be at least an hour after the trip starts.');
    if (away > MAX_TRIP_DAYS * DAY_MS) throw ApiError.badRequest(`A round trip can be at most ${MAX_TRIP_DAYS} days.`);
    return { tripType: 'round_trip', returnAt, days: Math.max(1, Math.ceil(away / DAY_MS)), passengers };
};

/**
 * The fare of an outstation trip from the outstation part of a fare rule.
 *   one way      the rule's base price covers `outstation_base_distance` km; beyond it each km costs `outstation_price_per_distance`
 *   round trip   the km billed are the larger of there-and-back (2 x the one-way distance) and `days` x `outstation_min_km_per_day`;
 *                the driver's allowance (`outstation_driver_allowance_per_day` x days) is added at the end, untaxed
 * Tax and the platform fee come out of the same arithmetic as a city ride (computeRideFare). No surge on outstation. Returns null
 * when the rule has no outstation price to charge from (the vehicle is then not offered).
 */
export const computeOutstationFare = ({ rule, distanceMeters = 0, tripType = 'one_way', days = 1 } = {}) => {
    if (!rule) return null;
    const round = tripType === 'round_trip';
    const stayDays = round ? Math.max(1, Math.floor(Number(days)) || 1) : 1;
    const oneWayKm = nonNeg(distanceMeters) / 1000;
    const minKm = nonNeg(rule.outstation_min_km_per_day);
    const billableKm = round ? Math.max(2 * oneWayKm, stayDays * minKm) : oneWayKm;

    // The same fare arithmetic as a city ride, fed the outstation rates.
    const asRide = {
        base_price: rule.outstation_base_price, base_distance: rule.outstation_base_distance, price_per_distance: rule.outstation_price_per_distance, time_price: 0,
        service_tax: rule.service_tax, admin_commision_type: rule.admin_commision_type, admin_commision: rule.admin_commision,
    };
    const priced = computeRideFare({ rule: asRide, distanceMeters: billableKm * 1000, durationMinutes: 0, surgeAmount: 0 });
    if (!priced) return null;
    const driverAllowance = round ? money(stayDays * nonNeg(rule.outstation_driver_allowance_per_day)) : 0;
    return {
        ...priced,
        ...(driverAllowance > 0 ? { driverAllowance, total: money(priced.total + driverAllowance) } : {}),
        outstation: { tripType, days: stayDays, oneWayKm: money(oneWayKm), billableKm: money(billableKm) },
    };
};

/** What the passenger and the admin see of the stored trip. */
export const outstationPublic = (o) => (o ? {
    tripType: o.tripType, returnAt: o.returnAt || null, days: Number(o.days) || 1, passengers: Number(o.passengers) || 1,
    fromAddress: o.fromAddress || '', toAddress: o.toAddress || '',
} : null);

/** What the offer shows a driver before they accept: that it is outstation, how long, and when it leaves. */
export const outstationOffer = (o) => (o ? { tripType: o.tripType, days: Number(o.days) || 1, returnAt: o.returnAt || null, passengers: Number(o.passengers) || 1, toAddress: o.toAddress || '' } : null);
