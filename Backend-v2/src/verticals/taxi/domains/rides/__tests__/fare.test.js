import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { computeRideFare, resolvePlatformFee, minuteOfWeek, pickSurgeSlot, resolveRideSurge, surgeFromPercent, premiumFor, availablePlans, computeWaitingCharge, computeCancellationFee } from '../fare.js';
import { measureTripStraight, measureTrip, toLatLng, normalizeStops, MAX_STOPS } from '../trip.js';
import { canMove, fromStatesFor, TRANSITIONS, isFinal, STATUS_OF } from '../ride.state.js';
import { radiusAt } from '../dispatch.service.js';

const RULE = { base_price: 50, base_distance: 2, price_per_distance: 10, time_price: 1, service_tax: 5, admin_commision_type: 1, admin_commision: 2 };

describe('taxi fare: the arithmetic (pure)', () => {
    test('base + per-km past the base + per-minute, tax on that, platform fee on top, whole rupees', () => {
        const f = computeRideFare({ rule: RULE, distanceMeters: 7000, durationMinutes: 20 });
        assert.equal(f.baseFare, 50);
        assert.equal(f.distanceFare, 50); // (7 - 2) km x 10
        assert.equal(f.timeFare, 20);
        assert.equal(f.subtotal, 120);
        assert.equal(f.serviceTax, 6); // 5% of 120
        assert.equal(f.platformFee, 2.4); // 2% of 120, untaxed
        assert.equal(f.fareBeforeSurge, 128); // 128.4 rounded to a whole rupee
        assert.equal(f.roundOff, -0.4); // the printed lines add up to the total to the paisa
        assert.equal(f.total, 128);
    });
    test('within the base distance the fare is the base price alone (no per-minute either)', () => {
        const f = computeRideFare({ rule: RULE, distanceMeters: 1500, durationMinutes: 40 });
        assert.equal(f.subtotal, 50);
        assert.equal(f.distanceFare, 0);
        assert.equal(f.timeFare, 0);
        assert.equal(f.total, 54); // 50 + 2.5 tax + 1 fee = 53.5, rounded up
    });
    test('a flat platform fee (type 0) is the amount itself; a zero or missing fee adds nothing', () => {
        assert.equal(resolvePlatformFee({ admin_commision_type: 0, admin_commision: 5 }, 120), 5);
        assert.equal(resolvePlatformFee({ admin_commision_type: 1, admin_commision: 10 }, 120), 12);
        assert.equal(resolvePlatformFee({ admin_commision: 0 }, 120), 0);
        assert.equal(resolvePlatformFee({}, 120), 0);
        assert.equal(resolvePlatformFee({ admin_commision_type: 2, admin_commision: 3 }, 120), 3); // the panel once saved "fixed" as 2: still flat
        assert.equal(computeRideFare({ rule: { ...RULE, admin_commision_type: 0, admin_commision: 5 }, distanceMeters: 7000, durationMinutes: 20 }).total, 131);
    });
    test('surge is added AFTER rounding and is not taxed', () => {
        const f = computeRideFare({ rule: RULE, distanceMeters: 7000, durationMinutes: 20, surgeAmount: surgeFromPercent(128, 25) });
        assert.equal(f.surge, 32);
        assert.equal(f.fareBeforeSurge, 128);
        assert.equal(f.total, 160);
    });
    test('no rule, or a rule with nothing to charge, is null: the ride must be refused, never priced from the app', () => {
        assert.equal(computeRideFare({ rule: null, distanceMeters: 5000 }), null);
        assert.equal(computeRideFare({ rule: {}, distanceMeters: 5000, durationMinutes: 10 }), null);
        assert.equal(computeRideFare({ rule: { base_price: 0, price_per_distance: 0, time_price: 0 }, distanceMeters: 9000, durationMinutes: 30 }), null);
    });
    test('negative or junk inputs cannot lower a fare', () => {
        const f = computeRideFare({ rule: { ...RULE, price_per_distance: -5, time_price: 'x', service_tax: -3 }, distanceMeters: 7000, durationMinutes: 20 });
        assert.equal(f.distanceFare, 0);
        assert.equal(f.timeFare, 0);
        assert.equal(f.serviceTax, 0);
        assert.ok(f.total >= 50);
    });
});

describe('taxi fare: surge slots, in Kolkata time (pure)', () => {
    const ZONE = '665f1f77bcf86cd799439011'; const V1 = '665f1f77bcf86cd799439021'; const V2 = '665f1f77bcf86cd799439022';
    const mon = (h, m = 0) => new Date(Date.UTC(2026, 0, 5, h, m)); // Monday 5 Jan 2026, UTC
    const slot = (over = {}) => ({ _id: 's1', name: 'Morning', zone_ids: [ZONE], vehicle_type_ids: [], days: [1], start_time: '09:00', end_time: '11:00', percent: 25, active: true, ...over });

    test('minute of week starts on Sunday 00:00 Kolkata time', () => {
        assert.equal(minuteOfWeek(new Date(Date.UTC(2026, 0, 4, 18, 30))), 1440); // Mon 00:00 IST
        assert.equal(minuteOfWeek(mon(10, 0)), 1440 + 15 * 60 + 30); // Mon 15:30 IST
    });
    test('a slot covers its start minute and not its end minute', () => {
        assert.ok(pickSurgeSlot([slot()], { zoneId: ZONE, vehicleTypeId: V1, at: mon(3, 30) })); // 09:00 IST
        assert.ok(pickSurgeSlot([slot()], { zoneId: ZONE, vehicleTypeId: V1, at: mon(5, 29) })); // 10:59 IST
        assert.equal(pickSurgeSlot([slot()], { zoneId: ZONE, vehicleTypeId: V1, at: mon(5, 30) }), null); // 11:00 IST
        assert.equal(pickSurgeSlot([slot()], { zoneId: ZONE, vehicleTypeId: V1, at: mon(10) }), null); // 15:30 IST
    });
    test('an overnight slot runs past midnight', () => {
        const night = slot({ start_time: '22:00', end_time: '02:00' });
        assert.ok(pickSurgeSlot([night], { zoneId: ZONE, vehicleTypeId: V1, at: mon(19, 30) })); // Tue 01:00 IST
        assert.equal(pickSurgeSlot([night], { zoneId: ZONE, vehicleTypeId: V1, at: mon(21, 0) }), null); // Tue 02:30 IST
    });
    test('zone, vehicle, day and the active flag all have to match; two slots: the higher percent wins, never both', () => {
        const at = mon(4, 0);
        assert.equal(pickSurgeSlot([slot({ zone_ids: ['665f1f77bcf86cd799439099'] })], { zoneId: ZONE, vehicleTypeId: V1, at }), null);
        assert.equal(pickSurgeSlot([slot({ vehicle_type_ids: [V2] })], { zoneId: ZONE, vehicleTypeId: V1, at }), null);
        assert.equal(pickSurgeSlot([slot({ days: [2] })], { zoneId: ZONE, vehicleTypeId: V1, at }), null);
        assert.equal(pickSurgeSlot([slot({ active: false })], { zoneId: ZONE, vehicleTypeId: V1, at }), null);
        assert.equal(pickSurgeSlot([slot(), slot({ _id: 's2', percent: 40 })], { zoneId: ZONE, vehicleTypeId: V1, at })._id, 's2');
    });
    test('a slot replaces the zone flat surge; outside every slot the flat surge applies only when the zone has it on', () => {
        const zoneOn = { _id: ZONE, ride_surge_enabled: true }; const rule = { ride_surge_amount: 15 };
        assert.deepEqual(resolveRideSurge({ zone: zoneOn, rule, slots: [slot()], vehicleTypeId: V1, fareBeforeSurge: 128, at: mon(4) }).amount, 32);
        assert.equal(resolveRideSurge({ zone: zoneOn, rule, slots: [slot()], vehicleTypeId: V1, fareBeforeSurge: 128, at: mon(10) }).amount, 15);
        assert.equal(resolveRideSurge({ zone: { _id: ZONE, ride_surge_enabled: false }, rule, slots: [], vehicleTypeId: V1, fareBeforeSurge: 128, at: mon(10) }).amount, 0);
    });
});

describe('taxi fare: insurance, waiting, cancellation (pure)', () => {
    test('insurance premium: flat, or a percent of the fare; plans filter by vehicle and zone', () => {
        assert.equal(premiumFor({ premium_type: 'flat', premium_value: 12.4 }, 500), 12);
        assert.equal(premiumFor({ premium_type: 'percent', premium_value: 3 }, 128), 4);
        const plans = [{ _id: 'p1', name: 'A', premium_type: 'flat', premium_value: 10, vehicle_type_ids: ['v1'], zone_ids: [], sort_order: 2 }, { _id: 'p2', name: 'B', premium_type: 'flat', premium_value: 5, vehicle_type_ids: [], zone_ids: [], sort_order: 1 }, { _id: 'p3', name: 'C', premium_type: 'flat', premium_value: 5, active: false }];
        assert.deepEqual(availablePlans(plans, { vehicleTypeId: 'v1', zoneId: 'z', fare: 100 }).map((p) => p.id), ['p2', 'p1']);
        assert.deepEqual(availablePlans(plans, { vehicleTypeId: 'v2', zoneId: 'z', fare: 100 }).map((p) => p.id), ['p2']);
    });
    test('waiting: minutes between arrival and start, past the free minutes, at the rate; measured from timestamps only', () => {
        const arrivedAt = new Date('2026-01-05T10:00:00Z');
        assert.equal(computeWaitingCharge({ arrivedAt, startedAt: new Date('2026-01-05T10:08:00Z'), ratePerMinute: 2, freeMinutes: 3 }), 10);
        assert.equal(computeWaitingCharge({ arrivedAt, startedAt: new Date('2026-01-05T10:02:30Z'), ratePerMinute: 2, freeMinutes: 3 }), 0);
        assert.equal(computeWaitingCharge({ arrivedAt, startedAt: new Date('2026-01-05T10:03:01Z'), ratePerMinute: 2, freeMinutes: 3 }), 2); // a started minute is a minute
        assert.equal(computeWaitingCharge({ arrivedAt: null, startedAt: new Date(), ratePerMinute: 2, freeMinutes: 0 }), 0);
        assert.equal(computeWaitingCharge({ arrivedAt, startedAt: new Date('2026-01-05T09:00:00Z'), ratePerMinute: 2, freeMinutes: 0 }), 0);
    });
    describe('cancellation fee', () => {
        const base = { enable_cancellation_charge: true, free_cancellation_time: 2, fixed_cancellation_charge: 20, percentage_cancellation_charge: 0, charge_after_driver_accepted: true, charge_after_driver_reached_pickup: true, max_cancellation_fee: 0 };
        const acceptedAt = new Date('2026-01-05T10:00:00Z');
        const ride = (over = {}) => ({ acceptedAt, liveStatus: 'accepted', arrivedAt: null, fare: 200, baseFare: 200, ...over });
        const after = (min) => new Date(acceptedAt.getTime() + min * 60000);
        test('free inside the window, charged after it', () => {
            assert.equal(computeCancellationFee({ rule: base, ride: ride(), at: after(1.9) }).fee, 0);
            assert.equal(computeCancellationFee({ rule: base, ride: ride(), at: after(2) }).fee, 20);
        });
        test('no driver yet, or the charge switched off, is free', () => {
            assert.equal(computeCancellationFee({ rule: base, ride: ride({ acceptedAt: null }), at: after(10) }).fee, 0);
            assert.equal(computeCancellationFee({ rule: { ...base, enable_cancellation_charge: false }, ride: ride(), at: after(10) }).fee, 0);
        });
        test('the stage flags decide: after accept, and after reaching the pickup', () => {
            assert.equal(computeCancellationFee({ rule: { ...base, charge_after_driver_accepted: false, charge_after_driver_reached_pickup: false }, ride: ride(), at: after(10) }).fee, 0);
            assert.equal(computeCancellationFee({ rule: { ...base, charge_after_driver_accepted: false }, ride: ride(), at: after(10) }).fee, 0);
            assert.equal(computeCancellationFee({ rule: { ...base, charge_after_driver_accepted: false }, ride: ride({ liveStatus: 'arriving', arrivedAt: acceptedAt }), at: after(10) }).fee, 20);
        });
        test('a fixed charge wins over a percent; a percent is of the larger of fare and base fare; the cap applies', () => {
            assert.equal(computeCancellationFee({ rule: { ...base, percentage_cancellation_charge: 50 }, ride: ride(), at: after(10) }).fee, 20);
            assert.equal(computeCancellationFee({ rule: { ...base, fixed_cancellation_charge: 0, percentage_cancellation_charge: 10 }, ride: ride(), at: after(10) }).fee, 20);
            assert.equal(computeCancellationFee({ rule: { ...base, fixed_cancellation_charge: 0, percentage_cancellation_charge: 10 }, ride: ride({ fare: 100, baseFare: 400 }), at: after(10) }).fee, 40);
            assert.equal(computeCancellationFee({ rule: { ...base, fixed_cancellation_charge: 90, max_cancellation_fee: 30 }, ride: ride(), at: after(10) }).fee, 30);
            assert.equal(computeCancellationFee({ rule: { ...base, fixed_cancellation_charge: 0 }, ride: ride(), at: after(10) }).fee, 0);
        });
    });
});

describe('taxi rides: trip measuring (pure)', () => {
    test('a point is read from [lng, lat] or { lat, lng }; junk is null', () => {
        assert.deepEqual(toLatLng([75.86, 22.72]), { lat: 22.72, lng: 75.86 });
        assert.deepEqual(toLatLng({ lat: '22.72', lng: '75.86' }), { lat: 22.72, lng: 75.86 });
        for (const bad of [null, undefined, [], [1], ['a', 'b'], [200, 10], [10, 95], { lat: 1 }, '12,34', [null, null], ['', '']]) assert.equal(toLatLng(bad), null, JSON.stringify(bad));
    });
    test('stops: unusable ones dropped, at most five', () => {
        const stops = normalizeStops([[75.8, 22.7], 'x', { lat: 22.71, lng: 75.81 }, ...Array.from({ length: 10 }, (_, i) => [75.8 + i / 1000, 22.7])]);
        assert.equal(stops.length, MAX_STOPS);
    });
    test('straight-line length through the stops, 25 km/h', () => {
        const direct = measureTripStraight({ pickup: [75.86, 22.72], drop: [75.86, 22.77] });
        assert.ok(Math.abs(direct.distanceMeters - 5566) < 10, String(direct.distanceMeters));
        assert.ok(Math.abs(direct.durationMinutes - (direct.distanceMeters / 1000 / 25) * 60) < 1e-9);
        const detour = measureTripStraight({ pickup: [75.86, 22.72], drop: [75.86, 22.77], stops: [[75.9, 22.745]] });
        assert.ok(detour.distanceMeters > direct.distanceMeters);
        assert.equal(measureTripStraight({ pickup: null, drop: [75.86, 22.77] }), null);
    });
    test('road distance wins when it is longer, falls back per leg when the provider fails, and is never shorter than the straight line', async () => {
        const trip = { pickup: [75.86, 22.72], drop: [75.86, 22.77] };
        const straight = measureTripStraight(trip).distanceMeters;
        const road = await measureTrip({ ...trip, resolver: { resolveDeliveryDistanceKm: async () => ({ km: (straight * 1.4) / 1000, source: 'road' }) } });
        assert.equal(road.source, 'road');
        assert.ok(Math.abs(road.distanceMeters - straight * 1.4) < 1);
        const broken = await measureTrip({ ...trip, resolver: { resolveDeliveryDistanceKm: async () => { throw new Error('down'); } } });
        assert.equal(broken.source, 'straight_line_estimated');
        assert.ok(Math.abs(broken.distanceMeters - straight) < 1);
        const shorter = await measureTrip({ ...trip, resolver: { resolveDeliveryDistanceKm: async () => ({ km: (straight * 0.5) / 1000, source: 'road' }) } });
        assert.ok(Math.abs(shorter.distanceMeters - straight) < 1);
    });
});

describe('taxi rides: the state table and dispatch radius (pure)', () => {
    test('allowed moves; completed and cancelled are final', () => {
        assert.equal(canMove('searching', 'accepted'), true);
        assert.equal(canMove('accepted', 'arriving'), true);
        assert.equal(canMove('arriving', 'started'), true);
        assert.equal(canMove('started', 'arrived'), true);
        assert.equal(canMove('arrived', 'completed'), true);
        for (const final of ['completed', 'cancelled']) { assert.equal(isFinal(final), true); assert.deepEqual(TRANSITIONS[final], []); }
    });
    test('forbidden moves: skipping the start, going back, completing early, cancelling a trip in progress', () => {
        for (const [from, to] of [['searching', 'started'], ['searching', 'completed'], ['accepted', 'completed'], ['accepted', 'arrived'], ['arriving', 'completed'], ['started', 'accepted'], ['started', 'cancelled'], ['arrived', 'cancelled'], ['arrived', 'started'], ['completed', 'cancelled'], ['cancelled', 'accepted']]) {
            assert.equal(canMove(from, to), false, `${from} -> ${to}`);
        }
        assert.equal(canMove('started', 'cancelled', { admin: true }), true); // only an admin may end a trip in progress
        assert.equal(canMove('completed', 'cancelled', { admin: true }), false);
    });
    test('the live status filter for a move is exactly the states the table allows', () => {
        assert.deepEqual(fromStatesFor('accepted'), ['searching']);
        assert.deepEqual(fromStatesFor('completed').sort(), ['arrived', 'started']);
        assert.deepEqual(fromStatesFor('cancelled').sort(), ['accepted', 'arriving', 'scheduled', 'searching']);
        assert.deepEqual(fromStatesFor('cancelled', { admin: true }).sort(), ['accepted', 'arrived', 'arriving', 'scheduled', 'searching', 'started']);
        assert.deepEqual(fromStatesFor('searching').sort(), ['accepted', 'arriving', 'scheduled']); // reopened after a driver cancel, or started from its scheduled time
    });
    test('status pairs with the live status as the apps expect', () => {
        assert.deepEqual([STATUS_OF.arriving, STATUS_OF.started, STATUS_OF.arrived, STATUS_OF.completed], ['accepted', 'ongoing', 'ongoing', 'completed']);
    });
    test('the search radius grows evenly with the time since the search began, from the first radius to the maximum, and no further', () => {
        const o = { initialKm: 5, maxKm: 15, expandMs: 45_000 };
        assert.deepEqual([0, 9_000, 22_500, 36_000, 45_000, 90_000].map((t) => radiusAt(t, o)), [5, 7, 10, 13, 15, 15]);
        assert.equal(radiusAt(-5, o), 5, 'never below where it starts');
        assert.equal(radiusAt(10_000, { initialKm: 5, maxKm: 15, expandMs: 0 }), 15, '0 seconds = the whole radius at once');
        assert.equal(radiusAt(10_000, { initialKm: 8, maxKm: 5, expandMs: 45_000 }), 8, 'a maximum below the start never shrinks the search');
    });
});
