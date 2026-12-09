import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeFormula, priceDelivery, pickSlab, bandFee, slabRiderEarning, riderIncentive } from '../delivery.js';

const simple = {
    mode: 'simple',
    customer: { base: 20, includedKm: 2, perKm: 5 },
    rider: { base: 15, includedKm: 2, perKm: 4 },
    minFee: null,
    maxFee: null,
    bands: [],
};

describe('priceDelivery (formula)', () => {
    test('inside the included km: just the base on both sides', () => {
        const p = priceDelivery(simple, 1.5);
        assert.equal(p.customerFee, 20);
        assert.equal(p.riderPay, 15);
        assert.equal(p.platformKeeps, 5);
    });

    test('past the included km: per-km on the extra distance only', () => {
        const p = priceDelivery(simple, 5);
        assert.equal(p.customerFee, 35); // 20 + 5 * 3
        assert.equal(p.riderPay, 27);    // 15 + 4 * 3
        assert.equal(p.platformKeeps, 8);
    });

    test('min and max clamp the customer fee but never the rider pay', () => {
        const clamped = { ...simple, minFee: 30, maxFee: 40 };
        assert.equal(priceDelivery(clamped, 0).customerFee, 30);
        assert.equal(priceDelivery(clamped, 0).riderPay, 15);
        assert.equal(priceDelivery(clamped, 50).customerFee, 40);
        assert.equal(priceDelivery(clamped, 50).riderPay, 15 + 4 * 48);
    });

    test('the platform can keep a negative amount: customer subsidised below rider pay', () => {
        const p = priceDelivery({ ...simple, customer: { base: 10, includedKm: 0, perKm: 0 } }, 3);
        assert.equal(p.platformKeeps, 10 - (15 + 4));
    });

    test('an unmeasured, negative or NaN distance prices as 0 km, never NaN', () => {
        for (const d of [undefined, null, -3, NaN, 'abc', Infinity]) {
            const p = priceDelivery(simple, d);
            assert.ok(Number.isFinite(p.customerFee) && Number.isFinite(p.riderPay), String(d));
        }
        assert.equal(priceDelivery(simple, -3).customerFee, 20);
    });

    test('a missing formula prices at zero instead of throwing', () => {
        assert.deepEqual(
            (({ customerFee, riderPay }) => ({ customerFee, riderPay }))(priceDelivery(undefined, 4)),
            { customerFee: 0, riderPay: 0 },
        );
    });

    test('money is rounded to paise', () => {
        const p = priceDelivery({ ...simple, customer: { base: 0, includedKm: 0, perKm: 3.333 } }, 3);
        assert.equal(p.customerFee, 10);
    });
});

describe('priceDelivery (bands)', () => {
    const bands = normalizeFormula({
        mode: 'bands',
        bands: [
            { fromKm: 0, toKm: 3, customerFee: 20, customerPerKm: 0, riderPay: 15, riderPerKm: 0 },
            { fromKm: 3, toKm: 6, customerFee: 30, customerPerKm: 4, riderPay: 22, riderPerKm: 3 },
            { fromKm: 6, toKm: null, customerFee: 50, customerPerKm: 6, riderPay: 40, riderPerKm: 5 },
        ],
    });

    test('picks the band the trip falls in, measured from the band start', () => {
        assert.equal(priceDelivery(bands, 2).customerFee, 20);
        assert.equal(priceDelivery(bands, 4).customerFee, 34);  // 30 + 4 * 1
        assert.equal(priceDelivery(bands, 4).riderPay, 25);     // 22 + 3 * 1
    });

    test('a band edge belongs to the upper band', () => {
        assert.equal(priceDelivery(bands, 3).customerFee, 30);
        assert.equal(priceDelivery(bands, 6).customerFee, 50);
    });

    test('an open-ended last band keeps charging per km, so 45 km is not priced like 6 km', () => {
        const near = priceDelivery(bands, 6.5).customerFee;
        const far = priceDelivery(bands, 45).customerFee;
        assert.equal(far, 50 + 6 * 39);
        assert.ok(far > near);
    });
});

describe('normalizeFormula validation', () => {
    test('rejects a missing or negative value with a readable reason', () => {
        assert.throws(() => normalizeFormula(null), /missing/);
        assert.throws(() => normalizeFormula({ customer: { base: -1 }, rider: {} }), /Customer: base must be 0 or more/);
        assert.throws(() => normalizeFormula({ customer: {}, rider: { perKm: 'x' } }), /Rider: per km/);
    });

    test('max fee must not be below min fee', () => {
        assert.throws(() => normalizeFormula({ customer: {}, rider: {}, minFee: 30, maxFee: 20 }), /at least the minimum/);
    });

    test('bands must start at 0, join up, and only the last may be open', () => {
        const mk = (bands) => () => normalizeFormula({ mode: 'bands', bands });
        const row = (fromKm, toKm) => ({ fromKm, toKm, customerFee: 1, customerPerKm: 0, riderPay: 1, riderPerKm: 0 });
        assert.throws(mk([]), /at least one/);
        assert.throws(mk([row(1, 3)]), /start at 0 km/);
        assert.throws(mk([row(0, 3), row(4, null)]), /must start where band 1 ends/);
        assert.throws(mk([row(0, null), row(3, null)]), /only the last band can be open ended/);
        assert.throws(mk([row(0, 0)]), /"to" must be more than "from"/);
    });

    test('unsorted bands are sorted', () => {
        const row = (fromKm, toKm) => ({ fromKm, toKm, customerFee: 1, customerPerKm: 0, riderPay: 1, riderPerKm: 0 });
        const f = normalizeFormula({ mode: 'bands', bands: [row(3, null), row(0, 3)] });
        assert.deepEqual(f.bands.map((b) => b.fromKm), [0, 3]);
    });
});

describe('pickSlab', () => {
    const slabs = [
        { name: 'near', minDistance: 0, maxDistance: 3 },
        { name: 'mid', minDistance: 3, maxDistance: 6 },
        { name: 'far', minDistance: 6, maxDistance: 10 },
    ];

    test('exact match, upper edge belongs to the next slab', () => {
        assert.equal(pickSlab(slabs, 1).name, 'near');
        assert.equal(pickSlab(slabs, 3).name, 'mid');
    });

    test('beyond the last slab falls back to the highest slab, not zero', () => {
        assert.equal(pickSlab(slabs, 40).name, 'far');
    });

    test('a gap in the table falls back to the highest slab below it', () => {
        const gap = [{ name: 'a', minDistance: 0, maxDistance: 2 }, { name: 'b', minDistance: 5, maxDistance: 8 }];
        assert.equal(pickSlab(gap, 3.5).name, 'a');
    });

    test('a table that does not start at 0 uses its lowest slab for short trips', () => {
        assert.equal(pickSlab([{ name: 'only', minDistance: 2, maxDistance: 5 }], 1).name, 'only');
    });

    test('unusable distance or table gives null', () => {
        assert.equal(pickSlab(slabs, -1), null);
        assert.equal(pickSlab(slabs, NaN), null);
        assert.equal(pickSlab([], 2), null);
        assert.equal(pickSlab(null, 2), null);
    });

    test('order of the table does not matter', () => {
        assert.equal(pickSlab([...slabs].reverse(), 4).name, 'mid');
    });
});

describe('bandFee', () => {
    test('a flat customer fee wins', () => {
        assert.deepEqual(bandFee({ userDeliveryFee: 30, commissionPerKm: 9 }, 4), { fee: 30, base: 30, extraKm: 0, extra: 0 });
    });

    test('with no flat fee, the per-km rate applies to the whole trip', () => {
        assert.equal(bandFee({ userDeliveryFee: 0, commissionPerKm: 8 }, 2.5).fee, 20);
    });

    test('extraPerKm charges only the km above the band start', () => {
        const r = bandFee({ userDeliveryFee: 30, extraPerKm: 4, minDistance: 6 }, 10);
        assert.equal(r.extraKm, 4);
        assert.equal(r.extra, 16);
        assert.equal(r.fee, 46);
    });

    test('extraPerKm 0 leaves a band exactly flat, so a 45 km trip equals a 6.5 km one', () => {
        const band = { userDeliveryFee: 30, extraPerKm: 0, minDistance: 6 };
        assert.equal(bandFee(band, 45).fee, bandFee(band, 6.5).fee);
    });

    test('a trip shorter than the band start adds no extra', () => {
        assert.equal(bandFee({ userDeliveryFee: 30, extraPerKm: 4, minDistance: 6 }, 2).extra, 0);
    });

    test('no band or a bad distance is zero, never NaN', () => {
        assert.equal(bandFee(null, 5).fee, 0);
        assert.equal(bandFee({ userDeliveryFee: 0, commissionPerKm: 8 }, 'x').fee, 0);
        assert.equal(bandFee({ userDeliveryFee: 0, commissionPerKm: 8 }, -4).fee, 0);
    });
});

describe('slabRiderEarning', () => {
    test('admin commission comes off the customer fee', () => {
        assert.deepEqual(slabRiderEarning(40, 25), {
            adminDeliveryCommissionPercent: 25,
            adminDeliveryCommissionAmount: 10,
            riderEarning: 30,
        });
    });
    test('0 percent leaves the rider the whole fee; 100 leaves nothing; out of range is clamped', () => {
        assert.equal(slabRiderEarning(40, 0).riderEarning, 40);
        assert.equal(slabRiderEarning(40, 100).riderEarning, 0);
        assert.equal(slabRiderEarning(40, 250).riderEarning, 0);
        assert.equal(slabRiderEarning(40, -10).riderEarning, 40);
        assert.equal(slabRiderEarning(40, 'x').riderEarning, 40);
    });
});

describe('riderIncentive', () => {
    const rule = { isEnabled: true, minOrderAmount: 300, incentivePercent: 5 };

    test('paid once the order reaches the minimum, inclusive', () => {
        assert.deepEqual(riderIncentive(rule, 300), { enabled: true, percent: 5, eligible: true, amount: 15 });
        assert.equal(riderIncentive(rule, 299.99).eligible, false);
        assert.equal(riderIncentive(rule, 299.99).amount, 0);
    });
    test('a disabled rule or a 0 percent rule pays nothing', () => {
        assert.equal(riderIncentive({ ...rule, isEnabled: false }, 1000).amount, 0);
        assert.equal(riderIncentive({ ...rule, incentivePercent: 0 }, 1000).eligible, false);
    });
    test('an out-of-range percent is clamped; NaN subtotal never pays', () => {
        assert.equal(riderIncentive({ ...rule, incentivePercent: 500 }, 1000).percent, 100);
        assert.equal(riderIncentive(rule, NaN).amount, 0);
    });
});
