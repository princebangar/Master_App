import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeBulkSetting, classifyOrder, BULK_DEFAULTS } from '../bulkSetting.js';
import { SETTINGS } from '../../settings/registry.js';

const on = (extra = {}) => normalizeBulkSetting({ enabled: true, minAmount: 3000, minQuantity: 20, ...extra });

describe('bulk setting: validation', () => {
    test('nothing sent is a switched-off setting with the shipped defaults', () => {
        const s = normalizeBulkSetting(undefined);
        assert.equal(s.enabled, false);
        assert.equal(s.requiresApproval, true);
        assert.equal(s.approvalTimeoutMin, BULK_DEFAULTS.approvalTimeoutMin);
        assert.equal(s.maxDiscountPercent, BULK_DEFAULTS.maxDiscountPercent);
        assert.deepEqual(s.allowedVehicleTypes, []);
    });
    test('turning it on needs at least one trigger', () => {
        assert.throws(() => normalizeBulkSetting({ enabled: true }), /minimum order amount or a minimum quantity/);
        assert.doesNotThrow(() => normalizeBulkSetting({ enabled: true, minAmount: 500 }));
        assert.doesNotThrow(() => normalizeBulkSetting({ enabled: true, minQuantity: 10 }));
    });
    test('numbers are range-checked with a message the admin can act on', () => {
        assert.throws(() => normalizeBulkSetting({ minAmount: 0 }), /Minimum order amount/);
        assert.throws(() => normalizeBulkSetting({ minQuantity: 1 }), /Minimum quantity/);
        assert.throws(() => normalizeBulkSetting({ minQuantity: 2.5 }), /whole number/);
        assert.throws(() => normalizeBulkSetting({ approvalTimeoutMin: 0 }), /Approval time limit/);
        assert.throws(() => normalizeBulkSetting({ maxDiscountPercent: 95 }), /Maximum slab discount/);
        assert.throws(() => normalizeBulkSetting({ bulkDeliveryFee: -1 }), /Bulk delivery fee/);
    });
    test('vehicle types are trimmed, lower-cased and de-duplicated', () => {
        assert.deepEqual(normalizeBulkSetting({ allowedVehicleTypes: [' Auto ', 'auto', 'CAB', ''] }).allowedVehicleTypes, ['auto', 'cab']);
        assert.throws(() => normalizeBulkSetting({ allowedVehicleTypes: 'auto' }), /must be a list/);
    });
    test('a vehicle type no rider can have is refused, with the real ones listed', () => {
        assert.throws(() => normalizeBulkSetting({ allowedVehicleTypes: ['pickup'] }), /Unknown vehicle type: pickup\. Choose from: .*auto/);
        assert.deepEqual(normalizeBulkSetting({ allowedVehicleTypes: ['Auto', 'three_wheeler', 'cab'] }).allowedVehicleTypes, ['auto', 'three_wheeler', 'cab']);
    });
    test('approval stays on unless it is explicitly switched off', () => {
        assert.equal(normalizeBulkSetting({}).requiresApproval, true);
        assert.equal(normalizeBulkSetting({ requiresApproval: false }).requiresApproval, false);
    });
    test('is registered, off by default, and overridable per zone and per store', () => {
        const def = SETTINGS['orders.bulk'];
        assert.ok(def, 'orders.bulk is in the registry');
        assert.equal(def.default, null);
        assert.deepEqual([...def.scopes].sort(), ['global', 'partner', 'vertical', 'zone']);
        assert.equal(def.validate({ enabled: true, minAmount: 100 }).minAmount, 100);
    });
});

describe('bulk setting: is this order bulk?', () => {
    test('switched off: never bulk, however big', () => {
        assert.deepEqual(classifyOrder({ enabled: false, minAmount: 1 }, { subtotal: 99999, lines: [{ quantity: 999 }] }), { bulk: false, reason: null });
        assert.deepEqual(classifyOrder(undefined, { subtotal: 99999 }), { bulk: false, reason: null });
    });
    test('amount trigger: just under is normal, exactly at the line is bulk', () => {
        assert.equal(classifyOrder(on(), { subtotal: 2999.99, lines: [{ quantity: 1 }] }).bulk, false);
        assert.deepEqual(classifyOrder(on(), { subtotal: 3000, lines: [{ quantity: 1 }] }), { bulk: true, reason: 'amount' });
    });
    test('quantity trigger is per line: 20 different items of 1 each is NOT bulk', () => {
        const twentyDifferent = Array.from({ length: 20 }, () => ({ quantity: 1 }));
        assert.equal(classifyOrder(on(), { subtotal: 500, lines: twentyDifferent }).bulk, false);
        assert.deepEqual(classifyOrder(on(), { subtotal: 500, lines: [{ quantity: 1 }, { quantity: 20 }] }), { bulk: true, reason: 'quantity' });
        assert.equal(classifyOrder(on(), { subtotal: 500, lines: [{ quantity: 19 }] }).bulk, false);
    });
    test('a trigger that is not set is ignored', () => {
        const amountOnly = normalizeBulkSetting({ enabled: true, minAmount: 1000 });
        assert.equal(classifyOrder(amountOnly, { subtotal: 100, lines: [{ quantity: 500 }] }).bulk, false);
    });
    test('an empty or junk order is normal', () => {
        assert.equal(classifyOrder(on(), {}).bulk, false);
        assert.equal(classifyOrder(on(), { subtotal: 'abc', lines: [null, {}] }).bulk, false);
    });
});
