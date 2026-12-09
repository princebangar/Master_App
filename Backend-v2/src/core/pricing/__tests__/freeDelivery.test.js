import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
    normalizeFreeDeliveryRule, validateFreeDeliveryRule, qualifiesForFreeDelivery,
    normalizeRestaurantFreeDelivery, mergeRestaurantFreeDelivery, validateRestaurantFreeDelivery,
    resolveEffectiveFreeDeliveryRule, describeFreeDeliveryRule, describeFreeDeliveryGap,
} from '../freeDelivery.js';

const rule = { isEnabled: true, maxDistanceKm: 3, minOrderAmount: 300 };

describe('qualifiesForFreeDelivery', () => {
    test('needs both the distance and the order value', () => {
        assert.equal(qualifiesForFreeDelivery({ rule, distanceKm: 2, subtotal: 350 }), true);
        assert.equal(qualifiesForFreeDelivery({ rule, distanceKm: 5, subtotal: 350 }), false, 'too far');
        assert.equal(qualifiesForFreeDelivery({ rule, distanceKm: 2, subtotal: 100 }), false, 'too small');
    });

    test('both edges are inclusive', () => {
        assert.equal(qualifiesForFreeDelivery({ rule, distanceKm: 3, subtotal: 300 }), true);
        assert.equal(qualifiesForFreeDelivery({ rule, distanceKm: 3.01, subtotal: 300 }), false);
        assert.equal(qualifiesForFreeDelivery({ rule, distanceKm: 3, subtotal: 299.99 }), false);
    });

    test('an unmeasured distance never qualifies (a geocoding failure must not give free delivery)', () => {
        for (const d of [null, undefined, '', true, false, NaN, 'abc', -1]) {
            assert.equal(qualifiesForFreeDelivery({ rule, distanceKm: d, subtotal: 999 }), false, String(d));
        }
    });

    test('an unmeasured subtotal never qualifies', () => {
        for (const s of [null, undefined, '', NaN, false]) {
            assert.equal(qualifiesForFreeDelivery({ rule, distanceKm: 1, subtotal: s }), false, String(s));
        }
    });

    test('0 km is a real distance and qualifies (customer is at the restaurant)', () => {
        assert.equal(qualifiesForFreeDelivery({ rule, distanceKm: 0, subtotal: 300 }), true);
    });

    test('a disabled, missing or zero-valued rule never qualifies', () => {
        assert.equal(qualifiesForFreeDelivery({ rule: { ...rule, isEnabled: false }, distanceKm: 1, subtotal: 999 }), false);
        assert.equal(qualifiesForFreeDelivery({ distanceKm: 1, subtotal: 999 }), false);
        assert.equal(qualifiesForFreeDelivery({ rule: { isEnabled: true, maxDistanceKm: 0, minOrderAmount: 300 }, distanceKm: 0, subtotal: 999 }), false);
        assert.equal(qualifiesForFreeDelivery({ rule: { isEnabled: true, maxDistanceKm: 3, minOrderAmount: 0 }, distanceKm: 1, subtotal: 999 }), false);
    });

    test('called with nothing is false, not a crash', () => {
        assert.equal(qualifiesForFreeDelivery(), false);
    });
});

describe('validateFreeDeliveryRule', () => {
    test('a disabled rule is always valid', () => {
        assert.equal(validateFreeDeliveryRule({ isEnabled: false, maxDistanceKm: -9 }).ok, true);
    });
    test('an enabled rule needs a radius, a sane radius, and a minimum', () => {
        assert.match(validateFreeDeliveryRule({ isEnabled: true, maxDistanceKm: 0, minOrderAmount: 100 }).reason, /radius above zero/);
        assert.match(validateFreeDeliveryRule({ isEnabled: true, maxDistanceKm: 80, minOrderAmount: 100 }).reason, /too large/);
        assert.match(validateFreeDeliveryRule({ isEnabled: true, maxDistanceKm: 3, minOrderAmount: 0 }).reason, /minimum order/);
        assert.equal(validateFreeDeliveryRule({ isEnabled: true, maxDistanceKm: 50, minOrderAmount: 1 }).ok, true);
    });
});

describe('normalizeFreeDeliveryRule', () => {
    test('fills defaults and rejects garbage', () => {
        assert.deepEqual(normalizeFreeDeliveryRule(null), { isEnabled: false, maxDistanceKm: 3, minOrderAmount: 300 });
        assert.deepEqual(normalizeFreeDeliveryRule({ isEnabled: 'true', maxDistanceKm: -2, minOrderAmount: 'x' }), { isEnabled: false, maxDistanceKm: 3, minOrderAmount: 300 });
    });
});

describe('resolveEffectiveFreeDeliveryRule', () => {
    const platform = { isEnabled: true, maxDistanceKm: 4, minOrderAmount: 250 };

    test('inherit uses the platform rule and says so', () => {
        const r = resolveEffectiveFreeDeliveryRule({ restaurant: { mode: 'inherit' }, platform });
        assert.equal(r.source, 'platform');
        assert.equal(r.rule.maxDistanceKm, 4);
    });
    test('no restaurant setting at all behaves as inherit', () => {
        assert.equal(resolveEffectiveFreeDeliveryRule({ platform }).source, 'platform');
    });
    test('inherit with the platform rule off reports none', () => {
        assert.equal(resolveEffectiveFreeDeliveryRule({ platform: { isEnabled: false } }).source, 'none');
    });
    test('an explicit restaurant OFF beats an enabled platform rule', () => {
        const r = resolveEffectiveFreeDeliveryRule({ restaurant: { mode: 'off' }, platform });
        assert.equal(r.rule.isEnabled, false);
        assert.equal(r.source, 'restaurant_off');
    });
    test('a custom restaurant rule wins and is always enabled', () => {
        const r = resolveEffectiveFreeDeliveryRule({ restaurant: { mode: 'custom', maxDistanceKm: 2, minOrderAmount: 150 }, platform: { isEnabled: false } });
        assert.deepEqual(r, { rule: { isEnabled: true, maxDistanceKm: 2, minOrderAmount: 150 }, source: 'restaurant' });
    });
    test('an unknown mode falls back to inherit', () => {
        assert.equal(normalizeRestaurantFreeDelivery({ mode: 'weird' }).mode, 'inherit');
    });
});

describe('mergeRestaurantFreeDelivery', () => {
    const stored = { mode: 'custom', maxDistanceKm: 5, minOrderAmount: 400 };

    test('switching to off keeps the typed numbers so switching back restores them', () => {
        const off = mergeRestaurantFreeDelivery({ mode: 'off' }, stored);
        assert.deepEqual(off, { mode: 'off', maxDistanceKm: 5, minOrderAmount: 400 });
        assert.deepEqual(mergeRestaurantFreeDelivery({ mode: 'custom' }, off), stored);
    });
    test('a 0 from a disabled input counts as absent, not as "make it zero"', () => {
        assert.deepEqual(mergeRestaurantFreeDelivery({ maxDistanceKm: 0, minOrderAmount: 0 }, stored), stored);
    });
    test('new positive values override', () => {
        assert.equal(mergeRestaurantFreeDelivery({ maxDistanceKm: 2 }, stored).maxDistanceKm, 2);
    });
    test('works with nothing stored and nothing sent', () => {
        assert.deepEqual(mergeRestaurantFreeDelivery(undefined, null), { mode: 'inherit', maxDistanceKm: 3, minOrderAmount: 300 });
    });
});

describe('validateRestaurantFreeDelivery', () => {
    test('only a custom rule is validated, so saving an opt-out is never blocked', () => {
        assert.equal(validateRestaurantFreeDelivery({ mode: 'off', maxDistanceKm: 0 }).ok, true);
        assert.equal(validateRestaurantFreeDelivery({ mode: 'inherit', maxDistanceKm: 999 }).ok, true);
        assert.equal(validateRestaurantFreeDelivery({ mode: 'custom', maxDistanceKm: 999, minOrderAmount: 100 }).ok, false);
    });
});

describe('customer-facing copy', () => {
    test('describeFreeDeliveryRule', () => {
        assert.equal(describeFreeDeliveryRule(rule), 'Free delivery within 3 km on orders of ₹300 or more');
        assert.equal(describeFreeDeliveryRule({ isEnabled: false }), '');
    });
    test('describeFreeDeliveryGap tells how much more to spend, only when it is reachable', () => {
        assert.deepEqual(describeFreeDeliveryGap({ rule, distanceKm: 2, subtotal: 240 }), { shortBy: 60, minOrderAmount: 300, maxDistanceKm: 3 });
        assert.equal(describeFreeDeliveryGap({ rule, distanceKm: 2, subtotal: 300 }), null, 'already earned');
        assert.equal(describeFreeDeliveryGap({ rule, distanceKm: 4, subtotal: 100 }), null, 'unreachable: too far');
        assert.equal(describeFreeDeliveryGap({ rule, distanceKm: null, subtotal: 100 }), null, 'unmeasured');
        assert.equal(describeFreeDeliveryGap({ rule: { isEnabled: false }, distanceKm: 1, subtotal: 1 }), null);
    });
});
