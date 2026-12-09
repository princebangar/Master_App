import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_POLICY, normalizePolicy, normalizeStored, toEdge, mergeOverrides, policyHash, snapshotOf } from '../cancellationPolicy.js';
import { coerce } from '../registry.js';

describe('cancellation policy: shape and validation', () => {
    test('the default is the shipped behaviour: no fee, the food is kept while cooking, nothing once packed', () => {
        assert.deepEqual(DEFAULT_POLICY.customerCancelStates, ['pending_payment', 'created', 'confirmed', 'preparing']);
        assert.equal(DEFAULT_POLICY.feePercent, 0);
        assert.equal(DEFAULT_POLICY.feeFlatPaise, 0);
        assert.equal(DEFAULT_POLICY.restaurantCompensationPercent, 100);
        assert.equal(DEFAULT_POLICY.compensationBornBy, 'customer');
        assert.equal(DEFAULT_POLICY.refundDestination, 'original');
        assert.equal(DEFAULT_POLICY.riderAssignedDeliveryFee, 'refund');
    });

    test('rupees at the edge become integer paise inside, and come back as rupees', () => {
        const p = normalizePolicy({ feeFlat: 12.34, feeCap: 99.99, feePercent: 7.5 });
        assert.equal(p.feeFlatPaise, 1234);
        assert.equal(p.feeCapPaise, 9999);
        assert.equal(p.feePercent, 7.5);
        assert.deepEqual([toEdge(p).feeFlat, toEdge(p).feeCap], [12.34, 99.99]);
        assert.equal(normalizePolicy({ feeFlat: 0.1 + 0.2 }).feeFlatPaise, 30, 'floating point noise is rounded to the paisa');
        assert.equal(normalizePolicy({ feeFlat: '15' }).feeFlatPaise, 1500, 'a numeric string from a form is accepted');
        assert.equal(normalizePolicy({ feeFlatPaise: 2500 }).feeFlatPaise, 2500);
        assert.equal(normalizePolicy({ feeCap: null }, { ...DEFAULT_POLICY, feeCapPaise: 500 }).feeCapPaise, null, 'null clears the cap');
    });

    test('a partial update keeps what was not sent; the version is never taken from the caller', () => {
        const base = { ...normalizePolicy({ freeWindowMinutes: 5, feePercent: 10 }), version: 7 };
        const next = normalizePolicy({ feePercent: 20, version: 999 }, base);
        assert.equal(next.freeWindowMinutes, 5);
        assert.equal(next.feePercent, 20);
        assert.equal(next.version, 7);
    });

    test('pending_payment and created can never be taken away from the customer', () => {
        const p = normalizePolicy({ customerCancelStates: ['confirmed'] });
        assert.ok(p.customerCancelStates.includes('pending_payment') && p.customerCancelStates.includes('created'));
    });

    const bad = [
        ['an unknown field', { surprise: 1 }],
        ['a prototype key', JSON.parse('{"__proto__": {"x": 1}}')],
        ['percent above 100', { feePercent: 100.01 }],
        ['negative percent', { feePercent: -1 }],
        ['compensation above 100', { restaurantCompensationPercent: 101 }],
        ['NaN', { feePercent: 'abc' }],
        ['Infinity', { feeFlat: Infinity }],
        ['a boolean for a number', { feeFlat: true }],
        ['an array for a number', { feeFlat: [5] }],
        ['an object (operator injection)', { feeFlat: { $gt: 0 } }],
        ['a negative fee', { feeFlat: -1 }],
        ['a huge fee', { feeFlat: 10_000_001 }],
        ['rupees and paise together', { feeFlat: 1, feeFlatPaise: 100 }],
        ['fractional paise', { feeFlatPaise: 10.5 }],
        ['flat above cap', { feeFlat: 50, feeCap: 40 }],
        ['a status that is not cancellable', { customerCancelStates: ['picked_up'] }],
        ['a packed order (the engine never lets a customer cancel it)', { customerCancelStates: ['ready_for_pickup'] }],
        ['delivered in the list', { customerCancelStates: ['delivered'] }],
        ['states not a list', { customerCancelStates: 'created' }],
        ['a window of 0 minutes after accept', { afterAcceptWindowMinutes: 0 }],
        ['a window of 121 minutes', { afterAcceptWindowMinutes: 121 }],
        ['a fractional window', { freeWindowMinutes: 2.5 }],
        ['a bad payer', { compensationBornBy: 'restaurant' }],
        ['a bad rider-fee rule', { riderAssignedDeliveryFee: 'half' }],
        ['a bad destination', { refundDestination: 'bank' }],
        ['allow flag not a boolean', { allowAfterAccept: 'maybe' }],
    ];
    for (const [name, input] of bad) test(`refuses ${name}`, () => assert.throws(() => normalizePolicy(input)));
    test('refuses a non-object', () => { for (const v of [null, 5, 'x', [1]]) assert.throws(() => normalizePolicy(v)); });

    test('the registry validates through the same function, and stored policies round-trip', () => {
        const stored = coerce('orders.cancellationPolicy', { feeFlat: 10, freeWindowMinutes: 3 });
        assert.equal(stored.feeFlatPaise, 1000);
        assert.deepEqual(normalizeStored(stored), stored);
        assert.throws(() => coerce('orders.cancellationPolicy', { feePercent: 500 }), /between 0 and 100/);
        assert.equal(coerce('orders.cancellationPolicy', null), null, 'null clears the override');
        assert.deepEqual(normalizeStored(null), normalizeStored(undefined));
        assert.equal(normalizeStored({ feePercent: 'garbage' }).feePercent, 0, 'a corrupt stored value falls back to the default, never throws');
    });

    test('the Master keys, when set, lay over the policy; unset ones do not', () => {
        const p = normalizePolicy({ afterAcceptWindowMinutes: 10 });
        assert.equal(mergeOverrides(p, {}).afterAcceptWindowMinutes, 10);
        assert.equal(mergeOverrides(p, { 'orders.cancelWindowMinutes': 3 }).afterAcceptWindowMinutes, 3);
        assert.equal(mergeOverrides(p, { 'orders.cancelAfterAccept': false }).allowAfterAccept, false);
        assert.equal(mergeOverrides(p, { 'orders.cancelStopWhenPreparing': null }).stopWhenPreparing, false);
    });

    test('the snapshot carries version, a fingerprint of the effective policy, and the policy itself', () => {
        const a = normalizePolicy({ feeFlat: 10 }); const b = normalizePolicy({ feeFlat: 11 });
        assert.notEqual(policyHash(a), policyHash(b));
        assert.equal(policyHash(a), policyHash({ ...a }));
        const snap = snapshotOf({ ...a, version: 4 });
        assert.equal(snap.version, 4);
        assert.equal(snap.policy.feeFlatPaise, 1000);
    });
});
