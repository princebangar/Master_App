import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    normalizeComboComponents, validateComboComposition, computeComponentTotal, validateComboPrice, allocateComboPrice, resolveComboState, componentKey,
} from '../combo.js';

const A = '64b000000000000000000001'; const B = '64b000000000000000000002'; const C = '64b000000000000000000003'; const R = '64b0000000000000000000aa';

test('duplicate rows merge by adding quantities; empty rows are dropped; manual rows are kept', () => {
    const c = normalizeComboComponents([{ itemId: A }, { itemId: A, quantity: 2 }, {}, { manualName: ' Toy ', manualPrice: '9.999' }, null]);
    assert.deepEqual(c, [{ itemId: A, variantId: null, quantity: 3 }, { itemId: null, variantId: null, manualName: 'Toy', manualPrice: 10, quantity: 1 }]);
});

test('composition: at least two DIFFERENT dishes, at most 10 rows and 20 units', () => {
    assert.equal(validateComboComposition(normalizeComboComponents([{ itemId: A }, { itemId: A }])).ok, false);
    assert.equal(validateComboComposition(normalizeComboComponents([{ itemId: A }, { itemId: B }])).ok, true);
    assert.equal(validateComboComposition([{ itemId: A, quantity: 15 }, { itemId: B, quantity: 6 }]).ok, false);
});

test('price: above zero and strictly below the parts', () => {
    assert.equal(validateComboPrice(0, 100).ok, false);
    assert.equal(validateComboPrice(100, 100).ok, false);
    assert.equal(validateComboPrice(99.99, 100).ok, true);
    assert.equal(validateComboPrice(10, 0).ok, false);
});

test('the split always sums to the combo price exactly, in paise, with the remainder on the largest line', () => {
    const comps = [{ itemId: A, variantId: null, quantity: 1 }, { itemId: B, variantId: null, quantity: 3 }, { itemId: C, variantId: null, quantity: 1 }];
    const prices = new Map([[componentKey(comps[0]), 249.99], [componentKey(comps[1]), 33.33], [componentKey(comps[2]), 0.01]]);
    for (const price of [0.01, 1, 99.99, 199, 333.33, 349.97]) {
        const rows = allocateComboPrice(comps, prices, price);
        assert.equal(rows.reduce((s, r) => s + Math.round(r.comboLineTotal * 100), 0), Math.round(price * 100), `price ${price}`);
    }
    assert.equal(computeComponentTotal(comps, prices), 349.99);
});

test('state: a delisted, unapproved, foreign or size-less part hides the combo; out of stock only greys it; manual parts never block', () => {
    const combo = { restaurantId: R, comboComponents: [{ itemId: A, nameSnapshot: 'A' }, { itemId: B, variantId: C, nameSnapshot: 'B' }, { itemId: null, nameSnapshot: 'Toy' }] };
    const ok = { restaurantId: R, isActive: true, isAvailable: true, approvalStatus: 'approved', variantIds: [C] };
    const state = (a, b) => resolveComboState(combo, new Map([[A, a], [B, b]].filter(([, v]) => v)));
    assert.deepEqual([state(ok, ok).hidden, state(ok, ok).available], [false, true]);
    assert.equal(state({ ...ok, isAvailable: false }, ok).hidden, false);
    assert.equal(state({ ...ok, isAvailable: false }, ok).available, false);
    for (const broken of [null, { ...ok, isActive: false }, { ...ok, approvalStatus: 'pending' }, { ...ok, restaurantId: B }]) assert.equal(state(broken, ok).hidden, true);
    assert.equal(state(ok, { ...ok, variantIds: [] }).hidden, true, 'the chosen size was removed');
});
