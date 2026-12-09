import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { slabsToRows, rowsToSlabs, slabsKey, slabProblem, percentOff } from '../src/utils/bulkSlabs.js';
// The same rules the server enforces (Backend-v2/src/core/pricing/bulkSlabs.js), so a row refused there is flagged here first.
import { normalizeSlabs } from '../../Backend-v2/src/core/pricing/bulkSlabs.js';

const rows = (...pairs) => pairs.map(([qty, price]) => ({ qty: String(qty), price: String(price) }));

describe('partner app bulk price rows', () => {
    test('rows from the server and back again are the same list', () => {
        const server = [{ minQty: 6, unitPrice: 240 }, { minQty: 12, unitPrice: 230 }];
        assert.deepEqual(rowsToSlabs(slabsToRows(server)), server);
        assert.deepEqual(slabsToRows(undefined), []);
        assert.deepEqual(slabsToRows(null), []);
    });

    test('an untouched list has the same key; an edit, an added row and a removed row change it', () => {
        const base = rows([6, 240], [12, 230]);
        const key = slabsKey(base);
        assert.equal(slabsKey(slabsToRows(rowsToSlabs(base))), key);
        assert.notEqual(slabsKey(rows([6, 240], [12, 229])), key);
        assert.notEqual(slabsKey([...base, { qty: '24', price: '220' }]), key);
        assert.notEqual(slabsKey(base.slice(0, 1)), key);
    });

    test('an empty row the seller added and left blank is not sent and does not count as a change', () => {
        assert.deepEqual(rowsToSlabs([{ qty: '', price: '' }]), []);
        assert.equal(slabsKey([{ qty: '', price: '' }]), slabsKey([]));
    });

    test('no problem for a good list', () => {
        assert.equal(slabProblem(rows([6, 240], [12, 230]), 250, 15), '');
        assert.equal(slabProblem([], 250, 15), '');
        assert.equal(slabProblem(rows([12, 212.5]), 250, 15), '', '15% off is the edge');
    });

    test('each thing the server refuses is caught here with the row named', () => {
        assert.match(slabProblem(rows([1, 240]), 250, 15), /Row 1: the quantity must be a whole number of 2 or more/);
        assert.match(slabProblem(rows([2.5, 240]), 250, 15), /Row 1: the quantity/);
        assert.match(slabProblem([{ qty: '6', price: '' }], 250, 15), /Row 1: enter the price/);
        assert.match(slabProblem([{ qty: '', price: '200' }], 250, 15), /Row 1: the quantity/);
        assert.match(slabProblem(rows([6, 250]), 250, 15), /Row 1: the price must be lower than 250/);
        assert.match(slabProblem(rows([6, 240], [12, 245]), 250, 15), /Row 2: the price must be lower than 240/);
        assert.match(slabProblem(rows([12, 240], [6, 230]), 250, 15), /Row 2: the quantity must be more than the row above/);
        assert.match(slabProblem(rows([6, 200]), 250, 15), /Row 1: that is more than 15% off\. The lowest price allowed is 212.5/);
    });

    test('no ceiling known: depth is not judged here (the server still does)', () => {
        assert.equal(slabProblem(rows([6, 10]), 250, null), '');
    });

    test('no unit price typed yet: only the shape of each row is judged', () => {
        assert.equal(slabProblem(rows([6, 240]), '', 15), '');
        assert.match(slabProblem(rows([1, 240]), '', 15), /Row 1: the quantity/);
    });

    test('whatever this accepts, the server accepts (a grid of lists against the real server rule)', () => {
        const prices = [250];
        const lists = [];
        for (const q1 of [2, 6, 12]) for (const p1 of [260, 250, 240, 213, 212.5, 200]) for (const q2 of [3, 6, 12, 24]) for (const p2 of [245, 230, 212, 211]) {
            lists.push(rows([q1, p1], [q2, p2]), rows([q1, p1]));
        }
        let accepted = 0;
        for (const price of prices) {
            for (const list of lists) {
                if (slabProblem(list, price, 15) !== '') continue;
                accepted += 1;
                assert.doesNotThrow(() => normalizeSlabs(rowsToSlabs(list), { basePrice: price, maxDiscountPercent: 15 }), JSON.stringify(list));
            }
        }
        assert.ok(accepted > 5, 'the grid exercised some accepted lists');
    });

    test('percent off', () => {
        assert.equal(percentOff('230', '250'), '8% off');
        assert.equal(percentOff('212.5', '250'), '15% off');
        assert.equal(percentOff('250', '250'), '');
        assert.equal(percentOff('', '250'), '');
        assert.equal(percentOff('100', ''), '');
    });
});
