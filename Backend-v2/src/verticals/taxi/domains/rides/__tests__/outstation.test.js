import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeOutstationTrip, computeOutstationFare, outstationPublic, outstationOffer } from '../outstation.js';

const LEAVE = new Date('2026-01-05T10:00:00Z');
const at = (hours) => new Date(LEAVE.getTime() + hours * 3600_000).toISOString();
const badRequest = (fn, re) => assert.throws(fn, (e) => e.statusCode === 400 && re.test(e.message));

describe('outstation: the trip a passenger describes', () => {
    test('nothing said is a one way trip for one passenger', () => {
        assert.deepEqual(normalizeOutstationTrip({ pickupAt: LEAVE }), { tripType: 'one_way', returnAt: null, days: 1, passengers: 1 });
        assert.deepEqual(normalizeOutstationTrip({ input: { tripType: 'one_way', passengers: '3' }, pickupAt: LEAVE }), { tripType: 'one_way', returnAt: null, days: 1, passengers: 3 });
    });

    test('spelling of the trip type is forgiven; anything else is refused', () => {
        for (const t of ['Round Trip', 'round-trip', 'ROUND_TRIP']) assert.equal(normalizeOutstationTrip({ input: { tripType: t, returnAt: at(30) }, pickupAt: LEAVE }).tripType, 'round_trip');
        badRequest(() => normalizeOutstationTrip({ input: { tripType: 'sideways' }, pickupAt: LEAVE }), /one way or round trip/);
    });

    test('passengers: a whole number from 1 to 12', () => {
        for (const p of [0, 13, 2.5, 'x', -1]) badRequest(() => normalizeOutstationTrip({ input: { passengers: p }, pickupAt: LEAVE }), /Passengers/);
        assert.equal(normalizeOutstationTrip({ input: { passengers: 12 }, pickupAt: LEAVE }).passengers, 12);
    });

    test('a round trip counts the days away, rounding any started day up', () => {
        const days = (h) => normalizeOutstationTrip({ input: { tripType: 'round_trip', returnAt: at(h) }, pickupAt: LEAVE }).days;
        assert.equal(days(2), 1);
        assert.equal(days(24), 1, 'exactly one day');
        assert.equal(days(25), 2);
        assert.equal(days(49), 3);
        assert.equal(days(24 * 30), 30);
    });

    test('a round trip needs a valid return time that is at least an hour later and at most 30 days away', () => {
        const trip = (returnAt) => () => normalizeOutstationTrip({ input: { tripType: 'round_trip', returnAt }, pickupAt: LEAVE });
        badRequest(trip(undefined), /when you want to come back/);
        badRequest(trip(''), /when you want to come back/);
        badRequest(trip('tomorrow-ish'), /valid return time/);
        badRequest(trip(at(0.5)), /at least an hour after/);
        badRequest(trip(at(-5)), /at least an hour after/);
        badRequest(trip(at(24 * 30 + 1)), /at most 30 days/);
    });

    test('round trips can be switched off by the admin, one way still works', () => {
        badRequest(() => normalizeOutstationTrip({ input: { tripType: 'round_trip', returnAt: at(30) }, pickupAt: LEAVE, roundTripEnabled: false }), /Round trips are not available/);
        assert.equal(normalizeOutstationTrip({ input: { tripType: 'one_way' }, pickupAt: LEAVE, roundTripEnabled: false }).tripType, 'one_way');
    });
});

describe('outstation: the fare, worked out by hand', () => {
    // 2000 covers the first 100 km, then 12 a km; 5% tax; a round trip bills at least 250 km for every day away and adds 500 a day for the driver.
    const rule = { outstation_base_price: 2000, outstation_base_distance: 100, outstation_price_per_distance: 12, outstation_min_km_per_day: 250, outstation_driver_allowance_per_day: 500, service_tax: 5 };
    const fare = (over) => computeOutstationFare({ rule, ...over });

    test('one way inside the base distance is the base price plus tax', () => {
        const f = fare({ distanceMeters: 80_000 });
        assert.deepEqual([f.baseFare, f.distanceFare, f.serviceTax, f.total], [2000, 0, 100, 2100]);
        assert.equal(f.driverAllowance, undefined, 'no allowance on a one way trip');
    });

    test('one way past the base distance pays the extra km: 150 km = 2000 + 50 x 12', () => {
        const f = fare({ distanceMeters: 150_000 });
        assert.deepEqual([f.baseFare, f.distanceFare, f.subtotal, f.serviceTax, f.total], [2000, 600, 2600, 130, 2730]);
        assert.deepEqual(f.outstation, { tripType: 'one_way', days: 1, oneWayKm: 150, billableKm: 150 });
    });

    test('a round trip bills the larger of there-and-back and the daily minimum, and adds the driver allowance last', () => {
        // 150 km each way, 2 days: 2 x 150 = 300 but 2 x 250 = 500 is more. 2000 + 400 x 12 = 6800; tax 340; allowance 2 x 500
        const f = fare({ distanceMeters: 150_000, tripType: 'round_trip', days: 2 });
        assert.deepEqual([f.distanceFare, f.subtotal, f.serviceTax, f.driverAllowance, f.total], [4800, 6800, 340, 1000, 8140]);
        assert.deepEqual(f.outstation, { tripType: 'round_trip', days: 2, oneWayKm: 150, billableKm: 500 });
    });

    test('a long round trip over a short stay bills the real there-and-back distance', () => {
        // 400 km each way, 3 days: 800 km beats 3 x 250 = 750. 2000 + 700 x 12 = 10400; tax 520; allowance 1500
        const f = fare({ distanceMeters: 400_000, tripType: 'round_trip', days: 3 });
        assert.deepEqual([f.outstation.billableKm, f.subtotal, f.serviceTax, f.driverAllowance, f.total], [800, 10400, 520, 1500, 12420]);
    });

    test('the rows add up: every printed line plus the round-off and the allowance is the total', () => {
        for (const args of [{ distanceMeters: 137_300 }, { distanceMeters: 91_000, tripType: 'round_trip', days: 2 }, { distanceMeters: 333_000, tripType: 'round_trip', days: 5 }]) {
            const f = fare(args);
            const lines = f.baseFare + f.distanceFare + f.timeFare + f.serviceTax + f.platformFee + f.roundOff + (f.driverAllowance || 0);
            assert.equal(Math.round(lines * 100) / 100, f.total, JSON.stringify(args));
        }
    });

    test('the platform fee comes out of the same rule fields as a city ride', () => {
        const f = computeOutstationFare({ rule: { ...rule, admin_commision_type: 1, admin_commision: 10 }, distanceMeters: 80_000 });
        assert.equal(f.platformFee, 200, '10% of 2000');
        assert.equal(f.total, 2300);
    });

    test('a rule with no outstation price cannot price a trip (the vehicle is not offered)', () => {
        assert.equal(computeOutstationFare({ rule: { outstation_base_price: 0, outstation_price_per_distance: 0 }, distanceMeters: 100_000 }), null);
        assert.equal(computeOutstationFare({ rule: null, distanceMeters: 100_000 }), null);
        assert.equal(computeOutstationFare({ rule: { base_price: 50, price_per_distance: 10 }, distanceMeters: 100_000 }), null, 'city rates are not outstation rates');
    });

    test('nonsense numbers never produce a negative or NaN fare', () => {
        for (const bad of [{ distanceMeters: -5 }, { distanceMeters: 'abc' }, { distanceMeters: 80_000, tripType: 'round_trip', days: -3 }, { distanceMeters: 80_000, tripType: 'round_trip', days: 'x' }]) {
            const f = fare(bad);
            assert.ok(f && Number.isFinite(f.total) && f.total >= 0, JSON.stringify(bad));
        }
    });
});

describe('outstation: what each side sees', () => {
    const stored = { tripType: 'round_trip', returnAt: '2026-01-07T10:00:00Z', days: 2, passengers: 3, fromAddress: 'Indore', toAddress: 'Bhopal', secret: 'x' };
    test('the passenger and admin view carries the trip, the driver offer carries a short version', () => {
        assert.deepEqual(outstationPublic(stored), { tripType: 'round_trip', returnAt: '2026-01-07T10:00:00Z', days: 2, passengers: 3, fromAddress: 'Indore', toAddress: 'Bhopal' });
        assert.deepEqual(outstationOffer(stored), { tripType: 'round_trip', days: 2, returnAt: '2026-01-07T10:00:00Z', passengers: 3, toAddress: 'Bhopal' });
    });
    test('an ordinary ride has none', () => {
        assert.equal(outstationPublic(undefined), null);
        assert.equal(outstationOffer(null), null);
    });
});
