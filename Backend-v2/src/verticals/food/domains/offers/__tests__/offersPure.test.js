import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
    normalizeBogoOffersInput, isBogoOfferLive, computeFreeUnits, splitBogoLine, describeNextBogoUnits, describeBogoOffer, describeBogoSaving, MAX_BOGO_OFFERS,
} from '../bogo.js';
import {
    normalizeFreebieTiersInput, resolveFreebieTier, describeNextFreebieTier, buildFreebieLine, MAX_FREEBIE_TIERS,
} from '../freebie.js';
import { evaluateCoupon, computeCouponDiscount, normalizeCouponCode } from '../couponRules.js';

const badRequest = (fn, re) => assert.throws(fn, (e) => e.statusCode === 400 && re.test(e.message));
const ID1 = '64b7f0f2a1b2c3d4e5f60711';
const ID2 = '64b7f0f2a1b2c3d4e5f60722';

describe('BOGO: how many units are free', () => {
    const classic = { buyQty: 1, getQty: 1 };
    test('floor(qty / (buy + get)) * get: 2 gives 1, 3 gives 1, 4 gives 2 (the spare is paid for)', () => {
        for (const [qty, free] of [[0, 0], [1, 0], [2, 1], [3, 1], [4, 2], [5, 2], [6, 3], [99, 49]]) assert.equal(computeFreeUnits(qty, classic), free, `qty ${qty}`);
    });
    test('buy 2 get 1: nothing until three, then 1 per three', () => {
        const o = { buyQty: 2, getQty: 1 };
        for (const [qty, free] of [[2, 0], [3, 1], [5, 1], [6, 2]]) assert.equal(computeFreeUnits(qty, o), free, `qty ${qty}`);
    });
    test('buy 1 get 2', () => {
        assert.equal(computeFreeUnits(3, { buyQty: 1, getQty: 2 }), 2);
        assert.equal(computeFreeUnits(5, { buyQty: 1, getQty: 2 }), 2);
    });
    test('the per-order cap limits it, and an exhausted cap gives none', () => {
        assert.equal(computeFreeUnits(10, classic, 2), 2);
        assert.equal(computeFreeUnits(10, classic, 0), 0);
        assert.equal(computeFreeUnits(10, classic, -4), 0);
        assert.equal(computeFreeUnits(10, classic, null), 5);
        assert.equal(computeFreeUnits(10, classic, 2.9), 2, 'a fractional allowance rounds down');
    });
    test('missing ratio means the classic offer; a broken ratio gives nothing', () => {
        assert.equal(computeFreeUnits(2, {}), 1);
        assert.equal(computeFreeUnits(2, undefined), 1);
        for (const bad of [{ buyQty: 0 }, { getQty: -1 }, { buyQty: 1.5 }, { getQty: 'x' }]) assert.equal(computeFreeUnits(10, bad), 0, JSON.stringify(bad));
    });
    test('bad quantities give nothing', () => {
        for (const q of [null, undefined, '', 'abc', NaN, -5, true]) assert.equal(computeFreeUnits(q, classic), 0, String(q));
    });
    test('never more free than paid: the free count is always below the quantity', () => {
        for (let q = 0; q <= 60; q += 1) for (const [b, g] of [[1, 1], [2, 1], [1, 2], [3, 2]]) assert.ok(computeFreeUnits(q, { buyQty: b, getQty: g }) < Math.max(q, 1), `${q} ${b}/${g}`);
    });
});

describe('BOGO: splitting a line keeps the money right', () => {
    const line = { itemId: ID1, name: 'Margherita', price: 200, quantity: 2, addons: [{ name: 'Cheese', price: 20 }], addonsTotal: 20, foodPackagingCharge: 5 };

    test('a paid half and a zero-priced free half, paid first', () => {
        const [paid, free] = splitBogoLine(line, 1, { buyQty: 1, getQty: 1 });
        assert.deepEqual([paid.quantity, paid.price, free.quantity, free.price, free.isBogoFree], [1, 200, 1, 0, true]);
        assert.deepEqual(free.bogo, { buyQty: 1, getQty: 1, sourceItemId: ID1 });
    });
    test('add-ons and packaging ride along at their real values on the free half', () => {
        const [, free] = splitBogoLine(line, 1);
        assert.equal(free.addonsTotal, 20);
        assert.equal(free.foodPackagingCharge, 5);
        assert.deepEqual(free.addons, line.addons);
    });
    test('the paid and free quantities always add up to what was ordered, and only the item price is given away', () => {
        for (const qty of [2, 3, 4, 7, 10]) {
            const free = computeFreeUnits(qty, { buyQty: 1, getQty: 1 });
            const parts = splitBogoLine({ ...line, quantity: qty }, free);
            assert.equal(parts.reduce((s, p) => s + p.quantity, 0), qty);
            assert.equal(parts.reduce((s, p) => s + p.price * p.quantity, 0), 200 * (qty - free));
        }
    });
    test('nothing free returns the line untouched; an ENTIRE line is never made free', () => {
        assert.deepEqual(splitBogoLine(line, 0), [line]);
        assert.deepEqual(splitBogoLine(line, -3), [line]);
        assert.deepEqual(splitBogoLine(line, 2), [line], 'free == quantity is a malformed offer: costs the restaurant nothing');
        assert.deepEqual(splitBogoLine(line, 99), [line]);
        assert.deepEqual(splitBogoLine(line, 'x'), [line]);
    });
    test('the input line is not mutated', () => {
        const copy = JSON.parse(JSON.stringify(line));
        splitBogoLine(line, 1);
        assert.deepEqual(JSON.parse(JSON.stringify(line)), copy);
    });
});

describe('BOGO: nudges, badges and the saving', () => {
    test('"add 1 more": one pizza is one tap from a free second; two is a clean pair (no nagging)', () => {
        assert.deepEqual(describeNextBogoUnits(1, { buyQty: 1, getQty: 1 }), { unitsAway: 1, freeQuantity: 1 });
        assert.equal(describeNextBogoUnits(2, { buyQty: 1, getQty: 1 }), null);
        assert.deepEqual(describeNextBogoUnits(3, { buyQty: 1, getQty: 1 }), { unitsAway: 1, freeQuantity: 1 });
        assert.deepEqual(describeNextBogoUnits(1, { buyQty: 2, getQty: 1 }), { unitsAway: 2, freeQuantity: 1 });
    });
    test('a dish that hit its cap is not offered another', () => {
        assert.equal(describeNextBogoUnits(1, { buyQty: 1, getQty: 1 }, 0), null);
        assert.equal(describeNextBogoUnits(1, { buyQty: 1, getQty: 2 }, 1).freeQuantity, 1);
    });
    test('unusable input gives null', () => {
        assert.equal(describeNextBogoUnits(0, {}), null);
        assert.equal(describeNextBogoUnits('x', {}), null);
        assert.equal(describeNextBogoUnits(1, { buyQty: 0 }), null);
    });
    test('badge text is one phrasing everywhere', () => {
        assert.deepEqual(describeBogoOffer({ buyQty: 2, getQty: 1 }), { buyQty: 2, getQty: 1, label: 'Buy 2 Get 1 Free' });
        assert.equal(describeBogoOffer(null), null);
        assert.equal(describeBogoOffer({ buyQty: 0 }), null);
    });
    test('the saving is the item price only, rounded to paise', () => {
        assert.deepEqual(describeBogoSaving({ itemId: ID1, name: 'P', price: 199.99, addonsTotal: 50 }, 3), { itemId: ID1, name: 'P', variantName: '', freeQuantity: 3, savedAmount: 599.97 });
        assert.equal(describeBogoSaving({ price: 100 }, 0), null);
    });
});

describe('BOGO: the run window and the admin form', () => {
    test('the window: absent is always on, the start is inclusive, the end is EXCLUSIVE', () => {
        const now = new Date('2026-10-28T12:00:00Z');
        assert.equal(isBogoOfferLive({}, now), true);
        assert.equal(isBogoOfferLive({ startDate: '2026-10-28T12:00:00Z' }, now), true);
        assert.equal(isBogoOfferLive({ startDate: '2026-10-28T12:00:01Z' }, now), false);
        assert.equal(isBogoOfferLive({ endDate: '2026-10-28T12:00:00Z' }, now), false);
        assert.equal(isBogoOfferLive({ endDate: '2026-10-28T12:00:01Z' }, now), true);
        assert.equal(isBogoOfferLive(null, now), false);
        assert.equal(isBogoOfferLive({}, 'not a date'), false);
    });
    test('form input: untouched when not mentioned, tidied when given', () => {
        assert.equal(normalizeBogoOffersInput({}), undefined);
        assert.equal(normalizeBogoOffersInput({ isActive: false }), undefined);
        assert.deepEqual(normalizeBogoOffersInput({ offers: [{ itemId: ID1 }] }), { offers: [{ itemId: ID1, buyQty: 1, getQty: 1, maxFreeUnitsPerOrder: null, startDate: null, endDate: null }] });
        assert.deepEqual(normalizeBogoOffersInput({ offers: [] }), { offers: [] });
        assert.deepEqual(normalizeBogoOffersInput({ offers: 'nope' }), { offers: [] });
    });
    test('form input: every mistake gets a message', () => {
        badRequest(() => normalizeBogoOffersInput({ offers: [{}] }), /needs a dish/);
        badRequest(() => normalizeBogoOffersInput({ offers: [{ itemId: ID1 }, { itemId: ID1 }] }), /listed twice/);
        badRequest(() => normalizeBogoOffersInput({ offers: [{ itemId: ID1, buyQty: 0 }] }), /Buy quantity/);
        badRequest(() => normalizeBogoOffersInput({ offers: [{ itemId: ID1, buyQty: 1.5 }] }), /Buy quantity/);
        badRequest(() => normalizeBogoOffersInput({ offers: [{ itemId: ID1, getQty: -1 }] }), /Free quantity/);
        badRequest(() => normalizeBogoOffersInput({ offers: [{ itemId: ID1, maxFreeUnitsPerOrder: 0 }] }), /Maximum free units/);
        badRequest(() => normalizeBogoOffersInput({ offers: [{ itemId: ID1, startDate: 'nope' }] }), /start date is not valid|not a valid date/);
        badRequest(() => normalizeBogoOffersInput({ offers: [{ itemId: ID1, startDate: '2026-02-01', endDate: '2026-01-01' }] }), /after its start/);
        badRequest(() => normalizeBogoOffersInput({ offers: Array.from({ length: MAX_BOGO_OFFERS + 1 }, (_, i) => ({ itemId: `i${i}` })) }), /At most 25/);
    });
    test('an unset cap and a blank cap both mean uncapped', () => {
        for (const cap of [undefined, null, '']) assert.equal(normalizeBogoOffersInput({ offers: [{ itemId: ID1, maxFreeUnitsPerOrder: cap }] }).offers[0].maxFreeUnitsPerOrder, null);
        assert.equal(normalizeBogoOffersInput({ offers: [{ itemId: ID1, maxFreeUnitsPerOrder: '3' }] }).offers[0].maxFreeUnitsPerOrder, 3);
    });
});

describe('Freebie ladder', () => {
    const tiers = [{ minOrderValue: 200, rewardType: 'item', rewardItemId: ID1 }, { minOrderValue: 500, rewardType: 'item', rewardItemId: ID2 }];

    test('the HIGHEST tier reached wins, and only that one', () => {
        assert.equal(resolveFreebieTier(tiers, 199.99), null);
        assert.equal(resolveFreebieTier(tiers, 200).rewardItemId, ID1);
        assert.equal(resolveFreebieTier(tiers, 499.99).rewardItemId, ID1);
        assert.equal(resolveFreebieTier(tiers, 500).rewardItemId, ID2);
        assert.equal(resolveFreebieTier(tiers, 5000).rewardItemId, ID2);
    });
    test('order of the tiers in storage does not matter', () => {
        assert.equal(resolveFreebieTier([...tiers].reverse(), 300).rewardItemId, ID1);
    });
    test('an empty cart, a bad subtotal, or broken tiers earn nothing', () => {
        for (const s of [0, -50, NaN, 'abc', null, undefined, true]) assert.equal(resolveFreebieTier(tiers, s), null, String(s));
        assert.equal(resolveFreebieTier([{ minOrderValue: 0 }, { minOrderValue: -5 }, { minOrderValue: 'x' }, null], 100), null);
        assert.equal(resolveFreebieTier(null, 100), null);
    });
    test('the next-tier nudge: how far away, and nothing once the top tier is earned', () => {
        assert.equal(describeNextFreebieTier(tiers, 160).amountAway, 40);
        assert.equal(describeNextFreebieTier(tiers, 160).minOrderValue, 200);
        assert.equal(describeNextFreebieTier(tiers, 200).minOrderValue, 500);
        assert.equal(describeNextFreebieTier(tiers, 200).amountAway, 300);
        assert.equal(describeNextFreebieTier(tiers, 500), null);
        assert.equal(describeNextFreebieTier(tiers, 0).minOrderValue, 200);
        assert.equal(describeNextFreebieTier(tiers, 100.55).amountAway, 99.45, 'rounded to paise');
        assert.equal(describeNextFreebieTier([], 100), null);
    });
    test('the free line is priced 0, flagged, and has no add-ons or packaging', () => {
        const line = buildFreebieLine({ minOrderValue: 200, rewardType: 'item' }, { _id: ID1, name: 'Cold Drink' });
        assert.deepEqual(line, { itemId: ID1, name: 'Cold Drink', price: 0, quantity: 1, variantName: '', addons: [], addonsTotal: 0, foodPackagingCharge: 0, isFreebie: true, freebie: { minOrderValue: 200, rewardType: 'item' } });
    });
    test('a reward that no longer resolves quietly stops being offered', () => {
        assert.equal(buildFreebieLine({ minOrderValue: 200 }, null), null);
        assert.equal(buildFreebieLine(null, { name: 'x' }), null);
        assert.equal(buildFreebieLine({ minOrderValue: 200 }, { _id: ID1, name: '  ' }), null);
    });
    test('form input: sorted, de-duplicated by amount, one reward per amount', () => {
        assert.equal(normalizeFreebieTiersInput({}), undefined);
        const out = normalizeFreebieTiersInput({ tiers: [{ minOrderValue: 500, rewardItemId: ID2 }, { minOrderValue: 200, rewardType: 'item', rewardId: ID1 }, { minOrderValue: 350, rewardType: 'manual', rewardName: ' Sticker ' }] });
        assert.deepEqual(out.tiers.map((t) => t.minOrderValue), [200, 350, 500]);
        assert.deepEqual(out.tiers[1], { minOrderValue: 350, rewardType: 'manual', rewardItemId: null, rewardAddonId: null, rewardName: 'Sticker' });
        assert.equal(out.tiers[0].rewardItemId, ID1);
        const addon = normalizeFreebieTiersInput({ tiers: [{ minOrderValue: 100, rewardType: 'ADDON', rewardAddonId: ID1 }] });
        assert.deepEqual([addon.tiers[0].rewardType, addon.tiers[0].rewardAddonId, addon.tiers[0].rewardItemId], ['addon', ID1, null]);
    });
    test('form input: every mistake gets a message', () => {
        badRequest(() => normalizeFreebieTiersInput({ tiers: [{ minOrderValue: 0, rewardItemId: ID1 }] }), /greater than 0/);
        badRequest(() => normalizeFreebieTiersInput({ tiers: [{ minOrderValue: 'x', rewardItemId: ID1 }] }), /greater than 0/);
        badRequest(() => normalizeFreebieTiersInput({ tiers: [{ minOrderValue: 100, rewardType: 'gold' }] }), /menu item, an add-on, or a manual/);
        badRequest(() => normalizeFreebieTiersInput({ tiers: [{ minOrderValue: 100 }] }), /item or add-on to give away/);
        badRequest(() => normalizeFreebieTiersInput({ tiers: [{ minOrderValue: 100, rewardType: 'manual', rewardName: '  ' }] }), /needs a name/);
        badRequest(() => normalizeFreebieTiersInput({ tiers: [{ minOrderValue: 100, rewardItemId: ID1 }, { minOrderValue: 100, rewardItemId: ID2 }] }), /Two rewards are set/);
        badRequest(() => normalizeFreebieTiersInput({ tiers: Array.from({ length: MAX_FREEBIE_TIERS + 1 }, (_, i) => ({ minOrderValue: i + 1, rewardItemId: ID1 })) }), /At most 10/);
    });
    test('a manual reward name is capped at 120 characters', () => {
        assert.equal(normalizeFreebieTiersInput({ tiers: [{ minOrderValue: 100, rewardType: 'manual', rewardName: 'x'.repeat(500) }] }).tiers[0].rewardName.length, 120);
    });
});

describe('coupon discount arithmetic', () => {
    test('percentage: whole rupees (rounded DOWN), capped by maxDiscount, never above the subtotal', () => {
        const pct = (discountValue, maxDiscount) => ({ discountType: 'percentage', discountValue, maxDiscount });
        assert.equal(computeCouponDiscount(pct(10), 450), 45);
        assert.equal(computeCouponDiscount(pct(10), 455), 45, '45.5 floors');
        assert.equal(computeCouponDiscount(pct(10, 30), 450), 30);
        assert.equal(computeCouponDiscount(pct(10, 0), 450), 45, 'a cap of 0 means no cap');
        assert.equal(computeCouponDiscount(pct(10, null), 450), 45);
        assert.equal(computeCouponDiscount(pct(100), 450), 450);
        assert.equal(computeCouponDiscount(pct(250), 450), 450, 'a percentage above 100 cannot exceed the subtotal');
        assert.equal(computeCouponDiscount(pct(-10), 450), 0);
    });
    test('flat: whole rupees, never above the subtotal, never negative', () => {
        const flat = (discountValue) => ({ discountType: 'flat-price', discountValue });
        assert.equal(computeCouponDiscount(flat(50), 450), 50);
        assert.equal(computeCouponDiscount(flat(50.9), 450), 50);
        assert.equal(computeCouponDiscount(flat(500), 450), 450);
        assert.equal(computeCouponDiscount(flat(-5), 450), 0);
        assert.equal(computeCouponDiscount(flat('x'), 450), 0);
        assert.equal(computeCouponDiscount(flat(50), 0), 0);
        assert.equal(computeCouponDiscount(flat(50), -20), 0);
        assert.equal(computeCouponDiscount(flat(50), NaN), 0);
    });
    test('a code is trimmed and upper-cased; non-strings are empty', () => {
        assert.equal(normalizeCouponCode('  save20 '), 'SAVE20');
        for (const v of [null, undefined, {}, ['A']]) assert.equal(normalizeCouponCode(v), '');
        assert.equal(normalizeCouponCode(20), '20');
    });
});

describe('evaluateCoupon: the first failing rule is the reason shown', () => {
    const NOW = new Date('2026-10-28T12:00:00Z');
    const offer = (over = {}) => ({ couponCode: 'SAVE', status: 'active', discountType: 'flat-price', discountValue: 50, minOrderValue: 0, usedCount: 0, createdByRole: 'ADMIN', ...over });
    const run = (over = {}, ctx = {}) => evaluateCoupon({ offer: offer(over), restaurantId: ID1, subtotal: 400, now: NOW, ...ctx });

    test('a good coupon: allowed, with the discount and who funds it', () => {
        assert.deepEqual(run(), { allowed: true, discount: 50, reason: null, fundedByPlatform: true });
        assert.equal(run({ createdByRole: 'RESTAURANT' }).fundedByPlatform, false);
        assert.equal(run({ createdByRole: undefined }).fundedByPlatform, true, 'unknown funder is the platform (admin is the default)');
    });
    test('a code that does not exist', () => {
        assert.deepEqual(evaluateCoupon({ offer: null, subtotal: 400 }), { allowed: false, discount: 0, reason: 'This coupon code does not exist.', fundedByPlatform: false });
        assert.equal(evaluateCoupon().allowed, false);
    });
    test('expired, not started, paused', () => {
        assert.match(run({ endDate: '2026-10-28T12:00:00Z' }).reason, /expired/, 'the end is exclusive');
        assert.equal(run({ endDate: '2026-10-28T12:00:01Z' }).allowed, true);
        assert.match(run({ startDate: '2026-10-28T12:00:01Z' }).reason, /not active yet/);
        assert.equal(run({ startDate: '2026-10-28T12:00:00Z' }).allowed, true);
        assert.match(run({ status: 'paused' }).reason, /not available right now/);
        assert.match(run({ status: 'inactive' }).reason, /not available right now/);
        assert.match(run({ status: 'paused', endDate: '2026-01-01' }).reason, /expired/, 'expired wins over paused');
    });
    test('restaurant scope', () => {
        assert.equal(run({ restaurantScope: 'all' }).allowed, true);
        assert.equal(run({ restaurantScope: 'selected', restaurantId: ID1 }).allowed, true);
        assert.match(run({ restaurantScope: 'selected', restaurantId: ID2 }).reason, /not valid for this restaurant/);
        assert.match(run({ restaurantScope: 'selected' }).reason, /not valid for this restaurant/);
    });
    test('first-order coupons', () => {
        assert.equal(run({ customerScope: 'first-time' }, { previousOrders: 0 }).allowed, true);
        assert.match(run({ customerScope: 'first-time' }, { previousOrders: 1 }).reason, /only for your first order/);
        assert.match(run({ isFirstOrderOnly: true }, { previousOrders: 3 }).reason, /first order/);
        assert.equal(run({ customerScope: 'all' }, { previousOrders: 9 }).allowed, true);
    });
    test('minimum order says how much more to add, rounded UP', () => {
        assert.match(run({ minOrderValue: 500 }).reason, /Add items worth Rs 100 more.*minimum order Rs 500/);
        assert.match(run({ minOrderValue: 400.5 }).reason, /Rs 1 more/);
        assert.equal(run({ minOrderValue: 400 }).allowed, true, 'exactly the minimum is enough');
    });
    test('per-customer and total limits (already tightened by the platform ceiling)', () => {
        assert.match(run({}, { perUserLimit: 2, perUserUsed: 2 }).reason, /maximum number of times/);
        assert.equal(run({}, { perUserLimit: 2, perUserUsed: 1 }).allowed, true);
        assert.equal(run({}, { perUserLimit: null, perUserUsed: 99 }).allowed, true, 'null is unlimited');
        assert.match(run({ usedCount: 100 }, { usageLimit: 100 }).reason, /reached its usage limit/);
        assert.equal(run({ usedCount: 99 }, { usageLimit: 100 }).allowed, true);
        assert.equal(run({ usedCount: 9999 }, { usageLimit: null }).allowed, true);
    });
    test('rules are checked in the order the customer should hear them', () => {
        const everythingWrong = { status: 'paused', startDate: '2027-01-01', restaurantScope: 'selected', restaurantId: ID2, customerScope: 'first-time', minOrderValue: 9999, usedCount: 5 };
        const ctx = { previousOrders: 1, perUserLimit: 1, perUserUsed: 1, usageLimit: 1 };
        assert.match(run(everythingWrong, ctx).reason, /not available right now/);
        assert.match(run({ ...everythingWrong, status: 'active' }, ctx).reason, /not active yet/);
        assert.match(run({ ...everythingWrong, status: 'active', startDate: undefined }, ctx).reason, /not valid for this restaurant/);
        assert.match(run({ ...everythingWrong, status: 'active', startDate: undefined, restaurantScope: 'all' }, ctx).reason, /first order/);
        assert.match(run({ ...everythingWrong, status: 'active', startDate: undefined, restaurantScope: 'all', customerScope: 'all' }, ctx).reason, /Add items worth/);
    });
    test('a coupon that would take nothing off is not "applied"', () => {
        assert.match(run({ discountValue: 0 }).reason, /does not give a discount/);
        assert.match(run({ discountType: 'percentage', discountValue: 1 }, { subtotal: 40 }).reason, /does not give a discount/, '1% of 40 floors to 0');
        assert.equal(run({}, { subtotal: 0 }).allowed, false);
    });
    test('the discount never exceeds the subtotal, and the result is whole rupees', () => {
        assert.equal(run({ discountValue: 5000 }).discount, 400);
        assert.equal(Number.isInteger(run({ discountType: 'percentage', discountValue: 13 }).discount), true);
    });
    test('garbage in the offer document cannot produce NaN or a negative discount', () => {
        for (const bad of [{ discountValue: 'x' }, { discountValue: null }, { discountValue: -50 }, { maxDiscount: 'x' }, { minOrderValue: 'x' }]) {
            const r = run(bad);
            assert.ok(Number.isFinite(r.discount) && r.discount >= 0, JSON.stringify(bad));
        }
    });
});
