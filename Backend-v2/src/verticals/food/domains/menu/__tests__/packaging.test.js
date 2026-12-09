import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
    PACKAGING_MODES, normalizePackagingConfig, computeFoodPackagingFee,
    resolveItemPackagingAmount, resolveItemPackagingUnits,
} from '../packaging.js';

const cfg = (over = {}) => normalizePackagingConfig({ packagingCharge: { isEnabled: true, ...over } });
const line = (over = {}) => ({ itemId: 'a', quantity: 1, foodPackagingCharge: 5, foodPackagingUnits: 1, ...over });

describe('normalizePackagingConfig', () => {
    test('never saved means off, and defaults to the platform-owned mode', () => {
        assert.deepEqual(normalizePackagingConfig(null), { isEnabled: false, mode: 'ADMIN', adminChargePerOrder: 0, adminItemsPerCharge: 0 });
    });
    test('mode is case-insensitive; anything else is ADMIN', () => {
        assert.equal(cfg({ mode: 'restaurant' }).mode, 'RESTAURANT');
        assert.equal(cfg({ mode: 'bogus' }).mode, 'ADMIN');
    });
    test('negative and garbage amounts become 0', () => {
        const c = cfg({ adminChargePerOrder: -5, adminItemsPerCharge: 'x' });
        assert.equal(c.adminChargePerOrder, 0);
        assert.equal(c.adminItemsPerCharge, 0);
    });
});

describe('computeFoodPackagingFee: ADMIN mode', () => {
    test('a flat charge once per order', () => {
        const r = computeFoodPackagingFee({ items: [line({ quantity: 7 })], config: cfg({ mode: 'ADMIN', adminChargePerOrder: 10 }) });
        assert.deepEqual(r, { packagingFee: 10, packagingMode: PACKAGING_MODES.ADMIN });
    });
    test('per N items charges in blocks: 1-3 one charge, 4-6 two, 7 three', () => {
        const c = cfg({ mode: 'ADMIN', adminChargePerOrder: 10, adminItemsPerCharge: 3 });
        const fee = (qty) => computeFoodPackagingFee({ items: [line({ quantity: qty })], config: c }).packagingFee;
        assert.equal(fee(1), 10);
        assert.equal(fee(3), 10);
        assert.equal(fee(4), 20);
        assert.equal(fee(6), 20);
        assert.equal(fee(7), 30);
    });
    test('quantity is counted across all lines', () => {
        const c = cfg({ mode: 'ADMIN', adminChargePerOrder: 10, adminItemsPerCharge: 3 });
        const r = computeFoodPackagingFee({ items: [line({ quantity: 2 }), line({ itemId: 'b', quantity: 2 })], config: c });
        assert.equal(r.packagingFee, 20);
    });
});

describe('computeFoodPackagingFee: RESTAURANT mode', () => {
    const c = cfg({ mode: 'RESTAURANT' });

    test('per unit by default', () => {
        assert.equal(computeFoodPackagingFee({ items: [line({ quantity: 3 })], config: c }).packagingFee, 15);
    });
    test('one charge covers N units, in blocks', () => {
        const items = [line({ quantity: 4, foodPackagingUnits: 3 })];
        assert.equal(computeFoodPackagingFee({ items, config: c }).packagingFee, 10);
    });
    test('one item in two sizes is pooled: 2 small + 1 large at "per 3" is one charge, not two', () => {
        const items = [
            line({ itemId: 'pizza', quantity: 2, foodPackagingUnits: 3 }),
            line({ itemId: 'pizza', quantity: 1, foodPackagingUnits: 3 }),
        ];
        assert.equal(computeFoodPackagingFee({ items, config: c }).packagingFee, 5);
    });
    test('different items are not pooled together', () => {
        const items = [line({ itemId: 'a', quantity: 1, foodPackagingUnits: 3 }), line({ itemId: 'b', quantity: 1, foodPackagingUnits: 3 })];
        assert.equal(computeFoodPackagingFee({ items, config: c }).packagingFee, 10);
    });
    test('an item with no charge adds nothing', () => {
        const items = [line({ foodPackagingCharge: 0 }), line({ itemId: 'b', quantity: 2 })];
        assert.equal(computeFoodPackagingFee({ items, config: c }).packagingFee, 10);
    });
    test('the mode is reported so the payout knows who keeps the money', () => {
        assert.equal(computeFoodPackagingFee({ items: [line()], config: c }).packagingMode, 'RESTAURANT');
    });
});

describe('computeFoodPackagingFee: nothing to charge', () => {
    test('disabled config, no lines, or no config is zero with no mode', () => {
        const none = { packagingFee: 0, packagingMode: '' };
        assert.deepEqual(computeFoodPackagingFee({ items: [line()], config: normalizePackagingConfig(null) }), none);
        assert.deepEqual(computeFoodPackagingFee({ items: [], config: cfg({ adminChargePerOrder: 10 }) }), none);
        assert.deepEqual(computeFoodPackagingFee({ items: [line()] }), none);
        assert.deepEqual(computeFoodPackagingFee(), none);
    });
    test('negative and garbage quantities are ignored', () => {
        const c = cfg({ mode: 'RESTAURANT' });
        assert.equal(computeFoodPackagingFee({ items: [line({ quantity: -4 }), line({ itemId: 'b', quantity: 'x' })], config: c }).packagingFee, 0);
    });
});

describe('item packaging helpers', () => {
    test('amount is 0 unless the item opted in', () => {
        assert.equal(resolveItemPackagingAmount(null), 0);
        assert.equal(resolveItemPackagingAmount({ packagingCharge: { isEnabled: false, amount: 9 } }), 0);
        assert.equal(resolveItemPackagingAmount({ packagingCharge: { isEnabled: true, amount: 9 } }), 9);
        assert.equal(resolveItemPackagingAmount({ packagingCharge: { isEnabled: true, amount: -9 } }), 0);
    });
    test('units default to 1 and never go below it', () => {
        assert.equal(resolveItemPackagingUnits(null), 1);
        assert.equal(resolveItemPackagingUnits({ packagingCharge: { unitsPerCharge: 4 } }), 4);
        assert.equal(resolveItemPackagingUnits({ packagingCharge: { unitsPerCharge: 0 } }), 1);
        assert.equal(resolveItemPackagingUnits({ packagingCharge: { unitsPerCharge: -2 } }), 1);
    });
});
