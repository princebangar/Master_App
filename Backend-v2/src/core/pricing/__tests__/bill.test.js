import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { computeBill, billAddsUp, normalizeTip, MAX_TIP, DEFAULT_PLATFORM_FEE_GST_RATE } from '../bill.js';

const close = (actual, expected, msg) =>
    assert.ok(Math.abs(actual - expected) < 0.005, `${msg ?? ''} expected ${expected}, got ${actual}`);

describe('computeBill: the documented example', () => {
    const base = { itemAmount: 200, packagingFee: 15, gstRate: 5, deliveryFee: 25, surgeAmount: 10, platformFee: 10 };

    test('adds up line by line, rounds once at the end', () => {
        const b = computeBill(base);
        close(b.gstOnItems, 10.75, 'GST on food + packaging');
        close(b.platformFeeGst, 1.8, 'GST on platform fee (18%)');
        close(b.totalBeforeTip, 272.55);
        assert.equal(b.grandTotal, 273);
        close(b.roundOff, 0.45);
        assert.ok(billAddsUp(b));
    });

    test('surge is folded into the one delivery line the customer sees', () => {
        const b = computeBill(base);
        close(b.deliveryFee, 35);
        assert.equal(b.surgeAmount, 0);
        close(b.deliveryFeeBeforeSurge, 25);
        close(b.surgeIncludedInDeliveryFee, 10);
    });

    test('a tip is added after tax and is never taxed', () => {
        const b = computeBill({ ...base, tip: 10 });
        close(b.gstOnItems, 10.75);
        close(b.payableBeforeRounding, 282.55);
        assert.equal(b.grandTotal, 283);
        assert.equal(b.tip, 10);
        assert.ok(billAddsUp(b));
    });

    test('delivery, surge and tip are never taxed', () => {
        const without = computeBill({ ...base, deliveryFee: 0, surgeAmount: 0, tip: 0 });
        const withRider = computeBill({ ...base, tip: 50 });
        close(withRider.gstOnItems, without.gstOnItems);
        close(withRider.platformFeeGst, without.platformFeeGst);
    });
});

describe('computeBill: GST inclusive prices', () => {
    test('tax is extracted, not added: 200 incl. 5% is 190.48 + 9.52, customer pays 200', () => {
        const b = computeBill({ itemAmount: 200, gstRate: 5, pricesIncludeGst: true });
        close(b.netItemAmount, 190.48);
        close(b.gstOnItems, 9.52);
        assert.equal(b.grandTotal, 200);
        assert.equal(b.pricesIncludeGst, true);
        assert.ok(billAddsUp(b));
    });

    test('commission base is the food net of the GST inside it', () => {
        const b = computeBill({ itemAmount: 200, gstRate: 5, pricesIncludeGst: true });
        close(b.commissionBase, 190.48);
    });

    test('an inclusive restaurant has its own packaging treated as inclusive too', () => {
        const b = computeBill({ itemAmount: 200, packagingFee: 21, gstRate: 5, pricesIncludeGst: true, packagingBelongsToRestaurant: true });
        close(b.netPackagingFee, 20);
        close(b.gstOnItems, 9.52 + 1);
        assert.equal(b.grandTotal, 221);
    });

    test('a cart mixing inclusive and exclusive dishes taxes each half its own way', () => {
        const b = computeBill({ itemAmount: 300, gstInclusiveItemAmount: 100, gstRate: 5 });
        close(b.netItemAmount, 95.24 + 200);
        close(b.gstOnItems, 4.76 + 10);
        assert.equal(b.grandTotal, 310);
        assert.equal(b.pricesIncludeGst, false);
        close(b.gstInclusiveItemAmount, 100);
        assert.ok(billAddsUp(b));
    });

    test('gstInclusiveItemAmount larger than the food is clamped to the food', () => {
        const b = computeBill({ itemAmount: 100, gstInclusiveItemAmount: 999, gstRate: 5 });
        close(b.gstInclusiveItemAmount, 100);
        assert.equal(b.grandTotal, 100);
    });
});

describe('computeBill: coupons', () => {
    test('a coupon reduces what is charged but GST stays on the pre-coupon price', () => {
        const b = computeBill({ itemAmount: 200, packagingFee: 5, gstRate: 5, discount: 50 });
        close(b.gstOnItems, 10.25, 'GST unchanged by the coupon');
        close(b.netItemAmount, 150);
        close(b.netPackagingFee, 5);
        assert.equal(b.grandTotal, 165);
        assert.ok(billAddsUp(b));
    });

    test('a coupon bigger than the food is capped at food + packaging', () => {
        const b = computeBill({ itemAmount: 100, packagingFee: 20, gstRate: 5, discount: 500 });
        close(b.discount, 120);
        close(b.netItemAmount, 0);
        close(b.netPackagingFee, 0);
        assert.ok(b.netItemAmount >= 0 && b.netPackagingFee >= 0);
        assert.ok(billAddsUp(b));
    });

    test('a coupon comes off the food first and only the excess touches packaging', () => {
        const b = computeBill({ itemAmount: 100, packagingFee: 20, discount: 110 });
        close(b.netItemAmount, 0);
        close(b.netPackagingFee, 10);
    });

    test('a coupon cannot reduce delivery, surge, platform fee or tip', () => {
        const b = computeBill({ itemAmount: 50, deliveryFee: 30, platformFee: 10, tip: 20, discount: 999 });
        close(b.deliveryFee, 30);
        close(b.platformFee, 10);
        assert.equal(b.tip, 20);
        assert.equal(b.grandTotal, Math.round(30 + 10 + 1.8 + 20));
    });

    test('discount shared proportionally across inclusive and exclusive halves', () => {
        const b = computeBill({ itemAmount: 200, gstInclusiveItemAmount: 100, gstRate: 5, discount: 40 });
        assert.ok(billAddsUp(b));
        close(b.discountOnNet + b.netItemAmount + b.netPackagingFee, b.netItemAmountBeforeDiscount + b.netPackagingFeeBeforeDiscount);
    });

    test('a negative or NaN coupon is no coupon', () => {
        assert.equal(computeBill({ itemAmount: 100, discount: -50 }).discount, 0);
        assert.equal(computeBill({ itemAmount: 100, discount: NaN }).discount, 0);
    });

    test('the platform-funded flag is recorded and does not move the tax', () => {
        const a = computeBill({ itemAmount: 200, gstRate: 5, discount: 50, discountFundedByPlatform: true });
        const b = computeBill({ itemAmount: 200, gstRate: 5, discount: 50, discountFundedByPlatform: false });
        close(a.gstOnItems, b.gstOnItems);
        assert.equal(a.discountFundedByPlatform, true);
        assert.equal(b.discountFundedByPlatform, false);
    });
});

describe('computeBill: free delivery and surge', () => {
    test('when delivery is free a surge keeps its own line, so it is shown rather than hidden', () => {
        const b = computeBill({ itemAmount: 100, deliveryFee: 0, surgeAmount: 10 });
        assert.equal(b.deliveryFee, 0);
        close(b.surgeAmount, 10);
        close(b.surgeIncludedInDeliveryFee, 0);
        assert.ok(billAddsUp(b));
    });
});

describe('computeBill: platform fee', () => {
    test('is taxed at the default 18% unless a rate is given', () => {
        assert.equal(DEFAULT_PLATFORM_FEE_GST_RATE, 18);
        close(computeBill({ platformFee: 10 }).platformFeeGst, 1.8);
        close(computeBill({ platformFee: 10, platformFeeGstRate: 0 }).platformFeeGst, 0);
        close(computeBill({ platformFee: 10, platformFeeGstRate: 12 }).platformFeeGst, 1.2);
    });
});

describe('computeBill: bad input never produces NaN, negatives or a crash', () => {
    const garbage = [undefined, null, '', 'abc', NaN, Infinity, -Infinity, -5, {}, [], true];

    for (const g of garbage) {
        test(`every field set to ${JSON.stringify(g) ?? String(g)}`, () => {
            const b = computeBill({
                itemAmount: g, packagingFee: g, deliveryFee: g, platformFee: g, surgeAmount: g,
                discount: g, tip: g, gstRate: g, platformFeeGstRate: g, gstInclusiveItemAmount: g,
            });
            for (const [k, v] of Object.entries(b)) {
                if (typeof v === 'number') assert.ok(Number.isFinite(v), `${k} is ${v}`);
            }
            assert.ok(b.grandTotal >= 0);
        });
    }

    test('an empty call is a zero bill', () => {
        const b = computeBill();
        assert.equal(b.grandTotal, 0);
        assert.ok(billAddsUp(b));
    });

    test('a GST rate above 100 is clamped to 100, below 0 to 0', () => {
        assert.equal(computeBill({ itemAmount: 100, gstRate: 500 }).gstRate, 100);
        assert.equal(computeBill({ itemAmount: 100, gstRate: -3 }).gstRate, 0);
    });
});

describe('normalizeTip', () => {
    test('clamps and cleans', () => {
        assert.equal(normalizeTip(10), 10);
        assert.equal(normalizeTip(-4), 0);
        assert.equal(normalizeTip('abc'), 0);
        assert.equal(normalizeTip(1e9), MAX_TIP);
        assert.equal(normalizeTip(10.456), 10.46);
        assert.equal(normalizeTip(0), 0);
    });
});

describe('computeBill: property check over random bills', () => {
    // mulberry32: a small seeded PRNG so a failure is reproducible
    const prng = (seed) => () => {
        seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const rnd = prng(20260101);
    const money = (max) => Math.round(rnd() * max * 100) / 100;
    const pick = (arr) => arr[Math.floor(rnd() * arr.length)];

    test('3000 random bills all add up and keep their invariants', () => {
        for (let i = 0; i < 3000; i += 1) {
            const itemAmount = rnd() < 0.05 ? 0 : money(5000);
            const input = {
                itemAmount,
                packagingFee: rnd() < 0.5 ? 0 : money(200),
                deliveryFee: rnd() < 0.3 ? 0 : money(150),
                platformFee: rnd() < 0.3 ? 0 : money(30),
                surgeAmount: rnd() < 0.7 ? 0 : money(40),
                discount: rnd() < 0.5 ? 0 : money(6000),
                tip: rnd() < 0.6 ? 0 : money(300),
                gstRate: pick([0, 5, 12, 18]),
                pricesIncludeGst: rnd() < 0.4,
                gstInclusiveItemAmount: rnd() < 0.3 ? money(itemAmount * 1.2) : undefined,
                packagingBelongsToRestaurant: rnd() < 0.5,
            };
            const b = computeBill(input);
            const ctx = `#${i} ${JSON.stringify(input)}`;

            assert.ok(billAddsUp(b), `does not add up ${ctx}`);
            assert.ok(Number.isInteger(b.grandTotal) && b.grandTotal >= 0, `grandTotal ${b.grandTotal} ${ctx}`);
            assert.ok(Math.abs(b.roundOff) <= 0.5 + 1e-9, `roundOff ${b.roundOff} ${ctx}`);
            assert.ok(b.discount <= b.itemAmount + b.packagingFee + 0.005, `discount > food ${ctx}`);
            assert.ok(b.netItemAmount >= -0.005 && b.netPackagingFee >= -0.005, `negative net line ${ctx}`);
            assert.ok(b.gstOnItems >= -0.005, `negative GST ${ctx}`);
            assert.ok(b.commissionBase <= b.itemAmount + 0.005, `commission base above the food ${ctx}`);
            assert.ok(b.deliveryFee + b.surgeAmount >= 0);
            for (const [k, v] of Object.entries(b)) {
                if (typeof v === 'number') assert.ok(Number.isFinite(v), `${k}=${v} ${ctx}`);
            }
        }
    });

    test('on an all-exclusive cart, the coupon never changes the GST', () => {
        for (let i = 0; i < 500; i += 1) {
            const itemAmount = money(2000);
            const packagingFee = money(50);
            const gstRate = pick([5, 12, 18]);
            const none = computeBill({ itemAmount, packagingFee, gstRate });
            const some = computeBill({ itemAmount, packagingFee, gstRate, discount: money(3000) });
            close(some.gstOnItems, none.gstOnItems, `#${i}`);
        }
    });

    test('a bigger coupon never makes the customer pay more', () => {
        for (let i = 0; i < 500; i += 1) {
            const itemAmount = money(2000);
            const d1 = money(500);
            const d2 = d1 + money(500);
            const a = computeBill({ itemAmount, gstRate: 5, discount: d1 });
            const b = computeBill({ itemAmount, gstRate: 5, discount: d2 });
            assert.ok(b.payableBeforeRounding <= a.payableBeforeRounding + 0.005, `#${i}`);
        }
    });
});
