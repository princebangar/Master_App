import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSlabs, priceForQuantity, priceLine } from '../bulkSlabs.js';

const SLABS = [{ minQty: 6, unitPrice: 240 }, { minQty: 12, unitPrice: 230 }];

describe('bulk slabs: pricing', () => {
    test('below the first slab the normal price applies', () => {
        assert.equal(priceForQuantity(SLABS, 250, 1), 250);
        assert.equal(priceForQuantity(SLABS, 250, 5), 250);
    });
    test('the slab boundary: 5 normal, 6 first slab, 11 first slab, 12 second slab', () => {
        assert.equal(priceForQuantity(SLABS, 250, 6), 240);
        assert.equal(priceForQuantity(SLABS, 250, 11), 240);
        assert.equal(priceForQuantity(SLABS, 250, 12), 230);
        assert.equal(priceForQuantity(SLABS, 250, 500), 230);
    });
    test('no slabs, or junk, gives the normal price', () => {
        assert.equal(priceForQuantity([], 250, 50), 250);
        assert.equal(priceForQuantity(undefined, 250, 50), 250);
        assert.equal(priceForQuantity(SLABS, 250, NaN), 250);
    });
    test('a stray slab above the price can never raise it', () => {
        assert.equal(priceForQuantity([{ minQty: 2, unitPrice: 999 }], 250, 10), 250);
    });
    test('a line reports its total, its saving and the slab applied', () => {
        assert.deepEqual(priceLine(SLABS, 250, 12), { unitPrice: 230, lineTotal: 2760, saving: 240, slab: 12 });
        assert.deepEqual(priceLine(SLABS, 250, 3), { unitPrice: 250, lineTotal: 750, saving: 0, slab: null });
    });
});

describe('bulk slabs: validation', () => {
    const opts = { basePrice: 250, maxDiscountPercent: 15 };
    test('sorts the slabs and keeps them', () => {
        assert.deepEqual(normalizeSlabs([{ minQty: 12, unitPrice: 230 }, { minQty: 6, unitPrice: 240 }], opts), SLABS);
    });
    test('nothing sent means no slabs', () => {
        assert.deepEqual(normalizeSlabs(undefined, opts), []);
        assert.deepEqual(normalizeSlabs([], opts), []);
    });
    test('a slab must be cheaper than the normal price and than the slab before it', () => {
        assert.throws(() => normalizeSlabs([{ minQty: 6, unitPrice: 250 }], opts), /lower than 250/);
        assert.throws(() => normalizeSlabs([{ minQty: 6, unitPrice: 240 }, { minQty: 12, unitPrice: 245 }], opts), /lower than 240/);
    });
    test('the discount ceiling is enforced (15% off 250 = 212.5)', () => {
        assert.doesNotThrow(() => normalizeSlabs([{ minQty: 6, unitPrice: 212.5 }], opts));
        assert.throws(() => normalizeSlabs([{ minQty: 6, unitPrice: 212 }], opts), /more than the allowed 15%/);
    });
    test('no ceiling set means any price below the normal one is fine', () => {
        assert.doesNotThrow(() => normalizeSlabs([{ minQty: 6, unitPrice: 1 }], { basePrice: 250 }));
    });
    test('quantity must be a whole number of 2 or more, and not repeated', () => {
        assert.throws(() => normalizeSlabs([{ minQty: 1, unitPrice: 200 }], opts), /2 or more/);
        assert.throws(() => normalizeSlabs([{ minQty: 2.5, unitPrice: 200 }], opts), /whole number/);
        assert.throws(() => normalizeSlabs([{ minQty: 6, unitPrice: 240 }, { minQty: 6, unitPrice: 230 }], opts), /Two slabs start at 6/);
    });
    test('bad prices, a non-list and too many slabs are refused', () => {
        assert.throws(() => normalizeSlabs([{ minQty: 6, unitPrice: -1 }], opts), /0 or more/);
        assert.throws(() => normalizeSlabs([{ minQty: 6, unitPrice: 'abc' }], opts), /0 or more/);
        assert.throws(() => normalizeSlabs('x', opts), /list of slabs/);
        const many = Array.from({ length: 11 }, (_, i) => ({ minQty: i + 2, unitPrice: 240 - i }));
        assert.throws(() => normalizeSlabs(many, opts), /at most 10/);
    });
    test('the normal price is required to check against', () => {
        assert.throws(() => normalizeSlabs([{ minQty: 6, unitPrice: 240 }], {}), /normal price is needed/);
    });
});
