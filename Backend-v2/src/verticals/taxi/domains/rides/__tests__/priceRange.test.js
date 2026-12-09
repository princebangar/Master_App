import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { priceRangeFor, offerChange } from '../priceRange.js';

const cfg = { riderLowPercent: 10, riderHighPercent: 20, riderStepAmount: 10 };

describe('the price a passenger may ask for before booking', () => {
    test('the range is the admin percentages around the rule fare', () => {
        assert.deepEqual(priceRangeFor(134, cfg), { suggested: 134, min: 121, max: 160, step: 10 });
        assert.deepEqual(priceRangeFor(100, cfg), { suggested: 100, min: 90, max: 120, step: 10 });
    });
    test('no range when there is no fare, and the minimum never drops below one rupee', () => {
        assert.equal(priceRangeFor(0, cfg), null);
        assert.equal(priceRangeFor(5, { ...cfg, riderLowPercent: 100 }).min, 1);
    });
    test('an offer inside the range is a signed change; none means as quoted', () => {
        assert.equal(offerChange(undefined, 100, cfg), 0);
        assert.equal(offerChange(100, 100, cfg), 0);
        assert.equal(offerChange(90, 100, cfg), -10);
        assert.equal(offerChange(120, 100, cfg), 20);
    });
    test('an offer outside the range is refused, so a client cannot ride for ₹10', () => {
        assert.throws(() => offerChange(10, 100, cfg), /between ₹90 and ₹120/);
        assert.throws(() => offerChange(121, 100, cfg), /between/);
        assert.throws(() => offerChange('abc', 100, cfg), /not valid/);
    });
});
