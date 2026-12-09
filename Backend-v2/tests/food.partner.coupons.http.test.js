import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestDb } from './helpers/testDb.js';
import { startPartnerApp } from './helpers/partnerHarness.js';
import { makeRestaurant, makeItem } from './helpers/foodFactories.js';
import { signAccessToken } from '../src/core/auth/token.js';
import { FoodRestaurant } from '../src/verticals/food/domains/restaurants/restaurant.model.js';
import { FoodOffer } from '../src/verticals/food/domains/offers/offers.models.js';
import { FoodItem } from '../src/verticals/food/domains/menu/food.model.js';
import { AuthSession } from '../src/core/auth/sessions.js';
import { evaluateCoupon } from '../src/verticals/food/domains/offers/couponRules.js';

const OWNER = '9811111111';
const COUPON = { couponCode: 'SAVE20', discountType: 'percentage', discountValue: 20, minOrderValue: 100 };

describe('restaurant partner: coupons for one outlet, several outlets, or particular dishes (real app, real replica set)', () => {
    let db; let app; let a; let b; let other; let ta; let tb;
    before(async () => {
        db = await startTestDb();
        await Promise.all([FoodRestaurant.init(), FoodOffer.init(), FoodItem.init(), AuthSession.init()]);
        app = await startPartnerApp();
    }, { timeout: 180000 });
    after(async () => { await app?.close(); await db?.stop(); });
    beforeEach(async () => {
        await db.clear();
        a = await makeRestaurant({ restaurantName: 'Spice Garden - Vijay Nagar', ownerPhone: OWNER });
        b = await makeRestaurant({ restaurantName: 'Spice Garden - Rau', ownerPhone: OWNER });
        other = await makeRestaurant({ restaurantName: 'Somebody Else' });
        ta = signAccessToken({ userId: String(a._id), role: 'RESTAURANT' });
        tb = signAccessToken({ userId: String(b._id), role: 'RESTAURANT' });
    });
    const R = (method, path, body, token = ta) => app.call(method, `/food/restaurant${path}`, { auth: token, body });

    test('a plain coupon works in this outlet only; "all outlets" and a chosen list work in more; the owner manages them from any outlet', async () => {
        const one = await R('POST', '/my-deals', COUPON);
        assert.equal(one.status, 201, one.text);
        assert.deepEqual(one.body.data.offer.restaurantIds, []);
        const all = await R('POST', '/my-deals', { ...COUPON, couponCode: 'ALLOUTLETS', outletIds: 'all' });
        assert.equal(all.status, 201, all.text);
        assert.deepEqual(all.body.data.offer.restaurantIds.sort(), [String(a._id), String(b._id)].sort());
        const some = await R('POST', '/my-deals', { ...COUPON, couponCode: 'JUSTRAU', outletIds: [String(b._id)] });
        assert.equal(some.status, 201, some.text);

        const fromB = (await R('GET', '/my-deals', undefined, tb)).body.data.offers.map((x) => x.couponCode).sort();
        assert.deepEqual(fromB, ['ALLOUTLETS', 'JUSTRAU'], 'Rau sees the coupons that work in Rau, not the Vijay Nagar-only one');
        assert.deepEqual((await R('GET', '/my-deals')).body.data.offers.map((x) => x.couponCode).sort(), ['ALLOUTLETS', 'SAVE20'], 'Vijay Nagar sees its own and the shared one, not the Rau-only one');
        const names = (await R('GET', '/my-deals')).body.data.offers.find((x) => x.couponCode === 'ALLOUTLETS').outletNames.sort();
        assert.deepEqual(names, ['Spice Garden - Rau', 'Spice Garden - Vijay Nagar']);

        // a sibling outlet can pause and delete a coupon that works in it
        const id = all.body.data.offer.id;
        assert.equal((await R('PATCH', `/my-deals/${id}/status`, { status: 'paused' }, tb)).status, 200);
        assert.equal((await R('DELETE', `/my-deals/${id}`, undefined, tb)).status, 200);
        assert.equal(await FoodOffer.countDocuments({ couponCode: 'ALLOUTLETS' }), 0);
    });

    test('another owner\'s outlet in the list is refused and nothing is created; another owner cannot see or touch the coupon', async () => {
        const bad = await R('POST', '/my-deals', { ...COUPON, couponCode: 'SNEAKY', outletIds: [String(other._id)] });
        assert.equal(bad.status, 400); assert.equal(bad.body.code, 'BAD_OUTLET');
        assert.equal(await FoodOffer.countDocuments({ couponCode: 'SNEAKY' }), 0);
        const made = (await R('POST', '/my-deals', { ...COUPON, outletIds: 'all' })).body.data.offer;
        const tother = signAccessToken({ userId: String(other._id), role: 'RESTAURANT' });
        assert.equal((await R('GET', '/my-deals', undefined, tother)).body.data.offers.length, 0);
        assert.equal((await R('PATCH', `/my-deals/${made.id}/status`, { status: 'paused' }, tother)).status, 404);
        assert.equal((await R('DELETE', `/my-deals/${made.id}`, undefined, tother)).status, 404);
    });

    test('a coupon for particular dishes: the dishes must be this outlet\'s own, it is valid here only, and it is stored with them', async () => {
        const dal = await makeItem(a._id, { name: 'Dal', price: 100 });
        const theirs = await makeItem(b._id, { name: 'Rau Dal', price: 100 });
        const r = await R('POST', '/my-deals', { ...COUPON, couponCode: 'DALONLY', itemIds: [String(dal._id)], outletIds: 'all' });
        assert.equal(r.status, 201, r.text);
        assert.deepEqual(r.body.data.offer.itemIds, [String(dal._id)]);
        assert.deepEqual(r.body.data.offer.restaurantIds, [], 'dish ids are this outlet\'s own, so it works here only');
        const bad = await R('POST', '/my-deals', { ...COUPON, couponCode: 'THEIRDAL', itemIds: [String(theirs._id)] });
        assert.equal(bad.status, 400, 'a dish of another outlet');
        assert.equal((await R('POST', '/my-deals', { ...COUPON, couponCode: 'JUNKDISH', itemIds: ['nope'] })).status, 400);
    });

    test('the discount rules: outlets and dishes decide where a coupon applies, and a dish coupon discounts only those lines', () => {
        const aId = String(a._id); const bId = String(b._id);
        const base = { discountType: 'percentage', discountValue: 20, minOrderValue: 0, status: 'active', restaurantScope: 'selected' };
        const lines = [{ itemId: 'dal', amount: 200 }, { itemId: 'naan', amount: 100 }];
        const multi = { ...base, restaurantId: a._id, restaurantIds: [a._id, b._id] };
        assert.equal(evaluateCoupon({ offer: multi, restaurantId: aId, subtotal: 300 }).discount, 60);
        assert.equal(evaluateCoupon({ offer: multi, restaurantId: bId, subtotal: 300 }).discount, 60);
        assert.equal(evaluateCoupon({ offer: multi, restaurantId: String(other._id), subtotal: 300 }).allowed, false);
        const single = { ...base, restaurantId: a._id };
        assert.equal(evaluateCoupon({ offer: single, restaurantId: bId, subtotal: 300 }).allowed, false, 'a one-outlet coupon is unchanged');
        const dish = { ...single, itemIds: ['dal'] };
        assert.equal(evaluateCoupon({ offer: dish, restaurantId: aId, subtotal: 300, itemLines: lines }).discount, 40, '20% of the dal line only');
        const none = evaluateCoupon({ offer: dish, restaurantId: aId, subtotal: 100, itemLines: [{ itemId: 'naan', amount: 100 }] });
        assert.equal(none.allowed, false); assert.match(none.reason, /particular dishes/);
        const withMin = { ...dish, minOrderValue: 250 };
        assert.equal(evaluateCoupon({ offer: withMin, restaurantId: aId, subtotal: 300, itemLines: lines }).allowed, false, 'the minimum counts those dishes only');
    });
});
