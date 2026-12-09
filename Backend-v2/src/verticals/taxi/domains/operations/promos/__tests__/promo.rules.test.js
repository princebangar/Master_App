import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { parseDay, computeDiscount, refusalFor, normalizeCode, MIN_PAYABLE } from '../promo.rules.js';
import { safeRich } from '../referral.routes.js';

const IST = 5.5 * 3600_000;

describe('promo dates are calendar days in India', () => {
    test('from = the start of that day IST, to = its last millisecond IST', () => {
        assert.equal(parseDay('2026-01-05', 'from').getTime(), Date.UTC(2026, 0, 5) - IST);
        assert.equal(parseDay('2026-01-05', 'to').getTime(), Date.UTC(2026, 0, 6) - IST - 1);
    });
    test('an impossible day or garbage is null; an instant with a time is taken as written', () => {
        assert.equal(parseDay('2026-02-31', 'from'), null);
        assert.equal(parseDay('tomorrow', 'to'), null);
        assert.equal(parseDay('', 'to'), null);
        assert.equal(parseDay('2026-01-05T10:00:00.000Z', 'from').toISOString(), '2026-01-05T10:00:00.000Z');
    });
});

describe('the discount', () => {
    const pct = (p, extra = {}) => ({ discount_type: 'percentage', discount_percentage: p, ...extra });
    test('percent of the fare, rounded down to the paisa', () => {
        assert.deepEqual(computeDiscount({ promo: pct(10), fareTotal: 200 }), { discount: 20, payable: 180, raw: 20 });
        assert.equal(computeDiscount({ promo: pct(10), fareTotal: 33.33 }).discount, 3.33);
    });
    test('the per-ride cap, the cumulative cap per passenger and the fare all limit it', () => {
        assert.equal(computeDiscount({ promo: pct(100, { maximum_discount_amount: 50 }), fareTotal: 200 }).discount, 50);
        assert.equal(computeDiscount({ promo: pct(50, { cumulative_max_discount_amount: 120 }), fareTotal: 200, used: 100 }).discount, 20);
        assert.equal(computeDiscount({ promo: pct(50, { cumulative_max_discount_amount: 120 }), fareTotal: 200, used: 120 }).discount, 0);
    });
    test('a flat discount never takes the fare below the minimum payable', () => {
        assert.deepEqual(computeDiscount({ promo: { discount_type: 'flat', discount_amount: 500 }, fareTotal: 200 }), { discount: 200 - MIN_PAYABLE, payable: MIN_PAYABLE, raw: 500 });
        assert.equal(computeDiscount({ promo: pct(100), fareTotal: 0.5 }).discount, 0);
    });
    test('a percent over 100 or a negative amount is clamped, never more than the rule says', () => {
        assert.equal(computeDiscount({ promo: pct(250), fareTotal: 100 }).discount, 99);
        assert.equal(computeDiscount({ promo: { discount_type: 'flat', discount_amount: -5 }, fareTotal: 100 }).discount, 0);
    });
});

describe('who may use a code here', () => {
    const base = { code: 'X', active: true, from_date: new Date('2026-01-01'), to_date: new Date('2026-12-31'), minimum_trip_amount: 100 };
    const at = new Date('2026-06-01');
    const why = (promo, over = {}) => refusalFor({ promo, userId: 'u1', fareTotal: 200, context: {}, now: at, ...over })?.reason ?? null;
    test('a good code passes; the first failing rule names itself', () => {
        assert.equal(why(base), null);
        assert.equal(why(null), 'NOT_FOUND');
        assert.equal(why({ ...base, active: false }), 'INACTIVE');
        assert.equal(why(base, { now: new Date('2025-12-31') }), 'NOT_STARTED');
        assert.equal(why(base, { now: new Date('2027-01-01') }), 'EXPIRED');
        assert.equal(why(base, { fareTotal: 99 }), 'MIN_TRIP');
        assert.equal(why({ ...base, transport_type: 'delivery' }), 'TRANSPORT_TYPE_MISMATCH');
    });
    test('location, zone, vehicle, payment method and a specific passenger restrict it; empty lists mean everyone', () => {
        assert.equal(why({ ...base, service_location_ids: ['a'] }, { context: { serviceLocationId: 'b' } }), 'SERVICE_LOCATION_MISMATCH');
        assert.equal(why({ ...base, service_location_ids: ['a'] }, { context: { serviceLocationId: 'a' } }), null);
        assert.equal(why({ ...base, zone_ids: ['z1'] }, { context: { zoneId: 'z2' } }), 'ZONE_MISMATCH');
        assert.equal(why({ ...base, vehicle_type_ids: ['v1'] }, { context: { vehicleTypeId: 'v2' } }), 'VEHICLE_MISMATCH');
        assert.equal(why({ ...base, payment_methods: ['cash'] }, { context: { paymentMethod: 'online' } }), 'PAYMENT_METHOD_MISMATCH');
        assert.equal(why({ ...base, audience_type: 'specific_user', user_id: 'u2' }), 'USER_MISMATCH');
        assert.equal(why({ ...base, audience_type: 'specific_user', user_id: 'u1' }), null);
    });
    test('the code is compared in upper case, trimmed', () => assert.equal(normalizeCode('  save10 '), 'SAVE10'));
});

describe('referral translations cannot carry markup that runs', () => {
    test('scripts, attributes and unknown tags are cut; plain formatting stays', () => {
        assert.equal(safeRich('<b onclick="x()">Hi</b> <script>alert(1)</script><img src=x onerror=y>there'), '<b>Hi</b> there');
        assert.equal(safeRich('<p>one</p><ul><li>two</li></ul>'), '<p>one</p><ul><li>two</li></ul>');
        assert.ok(!safeRich('a < b <iframe src=x>').includes('<iframe'));
    });
});
