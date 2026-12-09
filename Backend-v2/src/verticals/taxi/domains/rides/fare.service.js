import mongoose from 'mongoose';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { TaxiZone } from '../catalog/models/geo.models.js';
import { TaxiSetPrice, TaxiSurgeSlot, TaxiRideInsurancePlan } from '../catalog/models/pricing.models.js';
import { TaxiVehicle } from '../catalog/models/vehicle.models.js';
import { toLatLng, toLngLat, normalizeStops, measureTrip } from './trip.js';
import { computeRideFare, resolveRideSurge, availablePlans, insuranceSnapshot, money } from './fare.js';
import { resolveGoods } from './parcel.js';
import { computeOutstationFare } from './outstation.js';

/**
 * Prices a trip for the vehicles a rider may choose. ONE code path serves the quote the app shows (`POST /rides/quote`)
 * and the booking (`POST /rides`): both call `priceVehicle` on the same context, so for the same inputs at the same moment
 * the figure shown and the figure charged cannot differ.
 *
 * A vehicle with no fare rule of its own in the pickup zone is not offered (no borrowed price, no figure from the app).
 * `service_tax`, `admin_commision*` (the platform fee) and the surge are applied exactly as the old backend did (fare.js).
 */
// A vehicle is offered for a trip type when its own transport type is that one (or 'both'): passengers see taxi vehicles, parcels see delivery vehicles.
const SERVED_TRANSPORT = new Set(['taxi', 'delivery']);
const offeredFor = (transportType) => new Set([transportType, 'both']);
const asId = (v) => (mongoose.Types.ObjectId.isValid(String(v || '')) ? new mongoose.Types.ObjectId(String(v)) : null);

/** The values a settled ride needs later, copied from the rule so a rule edit never changes an existing ride. */
const RULE_FIELDS = [
    'base_price', 'base_distance', 'price_per_distance', 'time_price', 'service_tax', 'waiting_charge', 'free_waiting_before', 'free_waiting_after',
    'admin_commision_type', 'admin_commision', 'admin_commission_type_from_driver', 'admin_commission_from_driver', 'admin_commission_type_for_owner', 'admin_commission_for_owner',
    'enable_cancellation_charge', 'free_cancellation_time', 'fixed_cancellation_charge', 'percentage_cancellation_charge', 'charge_after_driver_accepted',
    'charge_after_driver_reached_pickup', 'charge_after_otp', 'max_cancellation_fee', 'user_cancellation_fee_type', 'user_cancellation_fee',
    'driver_cancellation_fee_type', 'driver_cancellation_fee', 'cancellation_fee_goes_to', 'payment_type',
];

export const normalizePaymentMethods = (types = []) => {
    const raw = Array.isArray(types) ? types : typeof types === 'string' ? types.split(',') : [];
    const out = [...new Set(raw.map((t) => String(t || '').trim().toLowerCase()).map((t) => (t === 'cash' ? 'cash' : t === 'online' || t === 'wallet' ? 'online' : null)).filter(Boolean))];
    return out.length ? out : ['cash', 'online'];
};

export const createFareService = ({ distance = null, now = Date.now } = {}) => {
    /** The active zone containing a point (optionally inside one service location). */
    const zoneAt = (point, serviceLocationId = null) => TaxiZone.findOne({
        active: { $ne: false },
        ...(serviceLocationId ? { service_location_id: serviceLocationId } : {}),
        geometry: { $geoIntersects: { $geometry: { type: 'Point', coordinates: toLngLat(point) } } },
    }).select('_id name service_location_id ride_surge_enabled maximum_distance_for_outstation_rides').lean();

    const insideZone = async (zoneId, point) => Boolean(await TaxiZone.exists({ _id: zoneId, geometry: { $geoIntersects: { $geometry: { type: 'Point', coordinates: toLngLat(point) } } } }));

    /**
     * Outstation: the pickup is in a city we serve and the drop is somewhere ELSE. A drop inside the pickup's own city is a regular ride,
     * so it is refused here (outstation rates are for leaving the city). Stops are not zone-checked: the trip leaves the zone by design.
     */
    const locateOutstation = async ({ pickup, drop, serviceLocationId = null }) => {
        const from = toLatLng(pickup); const to = toLatLng(drop);
        if (!from) throw ApiError.badRequest('A valid pickup location is required');
        if (!to) throw ApiError.badRequest('A valid drop location is required');
        const zone = await zoneAt(from, serviceLocationId);
        if (!zone) throw ApiError.badRequest('Service is not available in the selected location.');
        // Inside the pickup's own zone, or inside any zone of the same city (service location): that is a regular ride.
        const staysInCity = (await insideZone(zone._id, to)) || (zone.service_location_id ? Boolean(await zoneAt(to, zone.service_location_id)) : false);
        if (staysInCity) throw ApiError.badRequest('This trip stays inside your city. Book a regular ride instead.');
        return { zone, from, to };
    };

    /** Pickup, drop and every stop must be in the pickup's service zone (an outstation trip is located by locateOutstation instead). */
    const locate = async ({ pickup, drop, stops = [], serviceLocationId = null }) => {
        const from = toLatLng(pickup); const to = toLatLng(drop);
        if (!from) throw ApiError.badRequest('A valid pickup location is required');
        if (!to) throw ApiError.badRequest('A valid drop location is required');
        const zone = await zoneAt(from, serviceLocationId);
        if (!zone) throw ApiError.badRequest('Service is not available in the selected location.');
        for (const p of [to, ...normalizeStops(stops)]) {
            if (!(await insideZone(zone._id, p))) throw ApiError.badRequest('The drop location and stops must be inside the pickup zone.');
        }
        return { zone, from, to };
    };

    /** The fare rule for a vehicle: zone, then service location, then global; the most recently edited wins within a level. */
    const resolveRule = async ({ vehicleTypeId, zoneId, serviceLocationId, transportType = 'taxi' }) => {
        const live = { vehicle_type: vehicleTypeId, active: { $ne: 0 }, status: { $ne: 'inactive' }, pricing_scope: { $in: ['ride', null, ''] }, transport_type: { $in: [transportType, 'both'] } };
        const tries = [
            { ...live, ...(zoneId ? { zone_id: zoneId } : {}) },
            { ...live, ...(serviceLocationId ? { service_location_id: serviceLocationId } : {}), zone_id: null },
            { ...live, zone_id: null },
        ];
        for (const filter of tries) {
            const hit = await TaxiSetPrice.findOne(filter).sort({ updatedAt: -1, createdAt: -1 }).lean();
            if (hit) return hit;
        }
        return null;
    };

    /** Everything priced from one trip: measured once, shared by every vehicle priced against it. */
    const buildContext = async ({ pickup, drop, stops = [], serviceLocationId = null, at = new Date(now()), outstation = false }) => {
        const { zone, from, to } = outstation ? await locateOutstation({ pickup, drop, serviceLocationId }) : await locate({ pickup, drop, stops, serviceLocationId });
        const trip = await measureTrip({ pickup: from, drop: to, stops, resolver: distance });
        if (outstation) {
            // The admin may cap how far an outstation trip from this zone can go (km; empty or 0 = no cap).
            const maxKm = Number(zone.maximum_distance_for_outstation_rides) || 0;
            if (maxKm > 0 && (trip?.distanceMeters || 0) / 1000 > maxKm) throw ApiError.badRequest(`Outstation trips from here can be at most ${maxKm} km.`);
        }
        const [slots, plans] = await Promise.all([
            TaxiSurgeSlot.find({ zone_ids: zone._id, active: true }).lean(),
            TaxiRideInsurancePlan.find({ active: true }).lean(),
        ]);
        return { zone, from, to, stops: normalizeStops(stops), trip, slots, plans, serviceLocationId: serviceLocationId || zone.service_location_id || null, at, outstation };
    };

    /** Price one vehicle in a context. `available: false` when the vehicle or its fare rule is not usable here. */
    const priceVehicle = async (ctx, vehicleTypeId, { transportType = 'taxi', extra = 0, outstation = null } = {}) => {
        const id = asId(vehicleTypeId);
        const base = { vehicleTypeId: id ? String(id) : String(vehicleTypeId || ''), available: false, fare: null, insuranceOptions: [], allowedPaymentMethods: ['cash', 'online'], measuredDistanceMeters: Math.round(ctx.trip?.distanceMeters || 0), measuredDurationMinutes: money(ctx.trip?.durationMinutes || 0), distanceSource: ctx.trip?.source || 'unknown' };
        if (!id || !ctx.trip) return base;
        const vehicle = await TaxiVehicle.findOne({ _id: id, active: { $ne: false }, status: { $ne: 0 } }).lean();
        if (!vehicle || !offeredFor(transportType).has(String(vehicle.transport_type || 'taxi'))) return base;
        const rule = await resolveRule({ vehicleTypeId: id, zoneId: ctx.zone._id, serviceLocationId: ctx.serviceLocationId, transportType });
        if (ctx.outstation) {
            // An outstation trip is priced from the rule's outstation rates, only where the admin switched outstation on for this vehicle; no surge.
            if (!outstation || rule?.enable_outstation_ride !== true) return base;
            const priced = computeOutstationFare({ rule, distanceMeters: ctx.trip.distanceMeters, tripType: outstation.tripType, days: outstation.days });
            if (!priced) return base;
            const surge = { amount: 0, percent: 0, slotId: null, slotName: '' };
            const fare = { ...priced, surgePercent: 0, surgeSlotName: '' };
            return {
                ...base, available: true, fare, vehicle, rule, surge,
                insuranceOptions: availablePlans(ctx.plans, { vehicleTypeId: id, zoneId: ctx.zone._id, fare: fare.total }),
                allowedPaymentMethods: normalizePaymentMethods(rule.payment_type),
            };
        }
        const pre = computeRideFare({ rule, distanceMeters: ctx.trip.distanceMeters, durationMinutes: ctx.trip.durationMinutes });
        if (!pre) return base;
        const surge = resolveRideSurge({ zone: ctx.zone, rule, slots: ctx.slots, vehicleTypeId: id, fareBeforeSurge: pre.fareBeforeSurge, at: ctx.at });
        const priced = computeRideFare({ rule, distanceMeters: ctx.trip.distanceMeters, durationMinutes: ctx.trip.durationMinutes, surgeAmount: surge.amount });
        // A parcel's weight band is an extra on top of the delivery fare: not taxed, not surged, added last (so the rows still add up).
        const goodsExtra = money(Math.max(0, Number(extra) || 0));
        const fare = { ...priced, ...(goodsExtra > 0 ? { goodsExtra, total: money(priced.total + goodsExtra) } : {}), surgePercent: surge.percent, surgeSlotName: surge.slotName };
        return {
            ...base, available: true, fare, vehicle, rule, surge,
            insuranceOptions: availablePlans(ctx.plans, { vehicleTypeId: id, zoneId: ctx.zone._id, fare: fare.total }),
            allowedPaymentMethods: normalizePaymentMethods(rule.payment_type),
        };
    };

    /**
     * The public quote: no vehicle internals, no rule values. With `promo` ({ userId, code, paymentMethod, evaluate }) every offered vehicle also
     * carries `promo` (the discount, or why the code does not apply) and `payable` (what a booking with the same inputs will charge):
     * `evaluate` is the booking's own check (Slice 5C), so the quote and the charge cannot differ. `payable` is the fare when there is no code.
     */
    const quote = async ({ pickup, drop, stops = [], vehicleTypeIds = [], transport_type = 'taxi', service_location_id = null, promo = null, goods = null, serviceType = 'ride', outstation = null }) => {
        const transportType = String(transport_type || 'taxi').toLowerCase();
        if (!SERVED_TRANSPORT.has(transportType)) throw ApiError.badRequest(`${transportType} rides are not available yet.`);
        // For a parcel the weight band (when the app has one chosen yet) adds its price; without one the quote is the vehicle's own fare.
        const extra = transportType === 'delivery' && goods?.goodsTypeId ? (await resolveGoods(goods)).extra : 0;
        const isOutstation = String(serviceType || '').toLowerCase() === 'outstation';
        if (isOutstation && (transportType !== 'taxi' || !outstation)) throw ApiError.badRequest('Describe the outstation trip: one way or round trip.');
        const ctx = await buildContext({ pickup, drop, stops, serviceLocationId: asId(service_location_id), outstation: isOutstation });
        const ids = [...new Set((Array.isArray(vehicleTypeIds) ? vehicleTypeIds : [vehicleTypeIds]).map(String).filter(Boolean))].slice(0, 20);
        const quotes = [];
        for (const id of ids) {
            const { vehicle, rule, surge, ...pub } = await priceVehicle(ctx, id, { transportType, extra, outstation: isOutstation ? outstation : null });
            pub.payable = pub.fare ? pub.fare.total : null;
            if (promo?.code && pub.available) {
                try {
                    const applied = await promo.evaluate({ userId: promo.userId, code: promo.code, fare: pub.fare, context: { zoneId: ctx.zone._id, serviceLocationId: ctx.serviceLocationId, vehicleTypeId: id, paymentMethod: promo.paymentMethod || null, at: ctx.at } });
                    pub.promo = applied; pub.payable = applied.payable;
                } catch (err) { pub.promo = { applied: false, code: promo.code, reason: err?.code || 'REFUSED', message: err?.message || 'This promo code cannot be used.' }; }
            }
            quotes.push(pub);
        }
        return { quotes, trip: { distanceMeters: Math.round(ctx.trip?.distanceMeters || 0), durationMinutes: money(ctx.trip?.durationMinutes || 0), source: ctx.trip?.source || 'unknown' }, zone: { id: String(ctx.zone._id), name: ctx.zone.name } };
    };

    /** The record a ride keeps of how it was priced (see TaxiRide.fareSnapshot). `insurancePlanId` is optional. */
    const snapshotFor = (ctx, priced, { insurancePlanId = null } = {}) => {
        const plan = insurancePlanId ? ctx.plans.find((p) => String(p._id) === String(insurancePlanId)) : null;
        if (insurancePlanId && !priced.insuranceOptions.some((o) => o.id === String(insurancePlanId))) throw ApiError.badRequest('That insurance plan is not available for this ride.');
        return {
            version: 1,
            quotedAt: new Date(now()),
            inputs: { distanceMeters: Math.round(ctx.trip.distanceMeters), durationMinutes: money(ctx.trip.durationMinutes), distanceSource: ctx.trip.source, stopCount: ctx.stops.length, zoneId: ctx.zone._id, serviceLocationId: ctx.serviceLocationId, vehicleTypeId: priced.vehicle._id },
            rule: Object.fromEntries(RULE_FIELDS.map((k) => [k, priced.rule[k] ?? null])),
            ruleId: priced.rule._id,
            fare: priced.fare,
            surge: { percent: priced.surge.percent, amount: priced.surge.amount, slotName: priced.surge.slotName },
            agreed_fare: priced.fare.total,
            ...(priced.fare.goodsExtra > 0 ? { parcel: { goodsExtra: priced.fare.goodsExtra } } : {}),
            ...(priced.fare.outstation ? { outstation: priced.fare.outstation } : {}),
            insurance: plan ? insuranceSnapshot(plan, priced.fare.total) : null,
        };
    };

    return { locate, zoneAt, buildContext, priceVehicle, quote, snapshotFor, resolveRule };
};
