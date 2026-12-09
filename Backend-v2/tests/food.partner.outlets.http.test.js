import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestDb } from './helpers/testDb.js';
import { startPartnerApp } from './helpers/partnerHarness.js';
import { signAccessToken } from '../src/core/auth/token.js';
import { FoodRestaurant } from '../src/verticals/food/domains/restaurants/restaurant.model.js';
import { FoodBrand } from '../src/verticals/food/domains/restaurants/brand.model.js';
import { AuthSession } from '../src/core/auth/sessions.js';
import { OtpChallenge, PhoneProof } from '../src/core/otp/otp.js';
import { Customer } from '../src/core/customers/customer.model.js';
import { FoodOrder } from '../src/engines/commerce/orders/order.model.js';

const OWNER = '9811111111';

describe('restaurant partner: one owner, several outlets (real app, real replica set)', () => {
    let db; let app; let brand; let a; let b; let waiting; let other; let tokenA; let user;
    before(async () => {
        db = await startTestDb();
        await Promise.all([FoodRestaurant.init(), FoodBrand.init(), AuthSession.init(), OtpChallenge.init(), PhoneProof.init(), FoodOrder.init()]);
        app = await startPartnerApp();
    }, { timeout: 180000 });
    after(async () => { await app?.close(); await db?.stop(); });
    beforeEach(async () => {
        await db.clear();
        app.sent.length = 0;
        brand = await FoodBrand.create({ name: 'Spice Garden', ownerPhone: OWNER });
        a = await FoodRestaurant.create({ restaurantName: 'Spice Garden - Vijay Nagar', outletName: 'Vijay Nagar', brandId: brand._id, ownerName: 'Ravi', ownerPhone: OWNER, status: 'approved' });
        b = await FoodRestaurant.create({ restaurantName: 'Spice Garden - Palasia', outletName: 'Palasia', brandId: brand._id, ownerName: 'Ravi', ownerPhone: OWNER, status: 'approved', isAcceptingOrders: false });
        waiting = await FoodRestaurant.create({ restaurantName: 'Spice Garden - Rau', outletName: 'Rau', brandId: brand._id, ownerName: 'Ravi', ownerPhone: OWNER, status: 'pending' });
        other = await FoodRestaurant.create({ restaurantName: 'Somebody Else', ownerName: 'Sam', ownerPhone: '9822222222', status: 'approved', brandId: brand._id });
        tokenA = signAccessToken({ userId: String(a._id), role: 'RESTAURANT' });
        user = await Customer.create({ phone: '9400000301', name: 'Asha' });
    });
    const R = (token, method, path, body) => app.call(method, `/food/restaurant${path}`, { auth: token, body });
    const order = (restaurantId, status = 'delivered', total = 200) => FoodOrder.create({
        userId: user._id, restaurantId, customerName: 'Asha', customerPhone: '9400000301', items: [{ itemId: 'i1', name: 'Dish', price: total, quantity: 1 }],
        deliveryAddress: { street: '12 MG Road', city: 'Indore', state: 'MP' }, pricing: { subtotal: total, total }, payment: { method: 'cash', status: 'cod_pending' }, orderStatus: status, deliveryOtp: '4821',
    });

    test('the owner lists every outlet on their phone (not another owner\'s, even in the same brand), with the current one marked', async () => {
        const r = await R(tokenA, 'GET', '/outlets');
        assert.equal(r.status, 200, r.text);
        assert.equal(r.body.data.current, String(a._id));
        const ids = r.body.data.outlets.map((o) => o.id);
        assert.deepEqual(ids.sort(), [String(a._id), String(b._id), String(waiting._id)].sort());
        assert.ok(!ids.includes(String(other._id)), 'a brand never lets one phone see another\'s outlet');
        const rau = r.body.data.outlets.find((o) => o.id === String(waiting._id));
        assert.deepEqual([rau.canSwitch, rau.brandName, rau.outletName], [false, 'Spice Garden', 'Rau']);
        assert.equal(r.body.data.outlets.find((o) => o.current).id, String(a._id));
    });

    test('switching gives a normal session for the other outlet: its /current and its own data answer with it', async () => {
        const sw = await R(tokenA, 'POST', '/outlets/switch', { restaurantId: String(b._id) });
        assert.equal(sw.status, 200, sw.text);
        assert.equal(sw.body.data.switched, true);
        assert.ok(sw.body.data.accessToken && sw.body.data.refreshToken);
        assert.equal(String(sw.body.data.restaurant.id), String(b._id));
        const cur = await R(sw.body.data.accessToken, 'GET', '/current');
        assert.equal(cur.status, 200, cur.text);
        assert.equal(String(cur.body.data.restaurant?._id || cur.body.data._id || cur.body.data.restaurant?.id), String(b._id));
        const back = await R(sw.body.data.accessToken, 'POST', '/outlets/switch', { restaurantId: String(a._id) });
        assert.equal(back.status, 200, 'and back again');
        const same = await R(tokenA, 'POST', '/outlets/switch', { restaurantId: String(a._id) });
        assert.equal(same.body.data.switched, false, 'switching to the outlet you are on is a no-op');
    });

    test('refused: another owner\'s outlet (403), a pending outlet (409), garbage and a removed outlet; no token is 401', async () => {
        assert.equal((await R(tokenA, 'POST', '/outlets/switch', { restaurantId: String(other._id) })).status, 403);
        const p = await R(tokenA, 'POST', '/outlets/switch', { restaurantId: String(waiting._id) });
        assert.equal(p.status, 409); assert.equal(p.body.code, 'OUTLET_NOT_APPROVED');
        assert.equal((await R(tokenA, 'POST', '/outlets/switch', { restaurantId: 'nope' })).status, 403);
        assert.equal((await R(tokenA, 'POST', '/outlets/switch', { restaurantId: { $ne: null } })).status, 403, 'an object is never a query');
        await FoodRestaurant.updateOne({ _id: b._id }, { $set: { deletedAt: new Date() } });
        assert.equal((await R(tokenA, 'POST', '/outlets/switch', { restaurantId: String(b._id) })).status, 403, 'a closed outlet is gone');
        assert.equal((await app.call('GET', '/food/restaurant/outlets', {})).status, 401);
        const customer = signAccessToken({ userId: String(user._id), role: 'USER' });
        assert.equal((await R(customer, 'GET', '/outlets')).status, 403);
    });

    test('summary: today and 30-day orders and revenue per outlet, what is waiting now, and totals across the owner\'s outlets', async () => {
        await order(a._id, 'delivered', 300); await order(a._id, 'created', 150); await order(b._id, 'delivered', 200); await order(b._id, 'cancelled_by_user', 999);
        await order(other._id, 'delivered', 5000); // another owner's money never shows here
        const s = (await R(tokenA, 'GET', '/outlets/summary')).body.data;
        const oa = s.outlets.find((o) => o.id === String(a._id)); const ob = s.outlets.find((o) => o.id === String(b._id));
        assert.deepEqual([oa.ordersToday, oa.revenueToday, oa.waiting], [2, 300, 1]);
        assert.deepEqual([ob.ordersToday, ob.revenueToday, ob.waiting], [2, 200, 0], 'a cancelled order is an order, not revenue');
        assert.deepEqual([s.totals.outlets, s.totals.open, s.totals.ordersToday, s.totals.revenueToday, s.totals.waiting], [3, 1, 4, 500, 1], 'open = approved and accepting');
    });

    test('a standalone restaurant (no brand, the only one on its phone) sees just itself', async () => {
        const solo = await FoodRestaurant.create({ restaurantName: 'Solo Dhaba', ownerName: 'S', ownerPhone: '9833333333', status: 'approved' });
        const r = (await R(signAccessToken({ userId: String(solo._id), role: 'RESTAURANT' }), 'GET', '/outlets')).body.data;
        assert.deepEqual(r.outlets.map((o) => [o.id, o.brandId, o.current]), [[String(solo._id), null, true]]);
    });

    test('the theme is saved once per owner: every outlet on the phone gets it (even a pending one), nobody else does, and a switch keeps it', async () => {
        assert.equal((await R(tokenA, 'GET', '/current')).body.data.restaurant.themeMode, 'light', 'light until the owner picks');
        assert.equal((await R(tokenA, 'PATCH', '/preferences', { themeMode: 'purple' })).status, 400);
        assert.equal((await R(tokenA, 'PATCH', '/preferences', {})).status, 400);
        const r = await R(tokenA, 'PATCH', '/preferences', { themeMode: 'dark' });
        assert.equal(r.status, 200);
        assert.equal(r.body.data.themeMode, 'dark');
        const modes = await FoodRestaurant.find({ _id: { $in: [a._id, b._id, waiting._id, other._id] } }).select('themeMode').lean();
        const by = Object.fromEntries(modes.map((m) => [String(m._id), m.themeMode]));
        assert.deepEqual([by[a._id], by[b._id], by[waiting._id], by[other._id]], ['dark', 'dark', 'dark', 'light']);
        const sw = (await R(tokenA, 'POST', '/outlets/switch', { restaurantId: String(b._id) })).body.data;
        assert.equal(sw.user.themeMode, 'dark', 'the other outlet opens in the same theme');
        assert.equal((await R(sw.accessToken, 'GET', '/current')).body.data.restaurant.themeMode, 'dark');
        assert.equal((await app.call('PATCH', '/food/restaurant/preferences', { body: { themeMode: 'light' } })).status, 401, 'needs a sign-in');
    });

    test('signing a phone out removes its push token from every outlet of the owner, and from no other owner', async () => {
        const tokenB = signAccessToken({ userId: String(b._id), role: 'RESTAURANT' });
        const tokenOther = signAccessToken({ userId: String(other._id), role: 'RESTAURANT' });
        const T = 'phone-token-1';
        for (const t of [tokenA, tokenB, tokenOther]) assert.equal((await app.call('POST', '/fcm-tokens/mobile/save', { auth: t, body: { token: T } })).status, 200);
        const has = async (r) => (await FoodRestaurant.findById(r._id).select('fcmTokenMobile').lean()).fcmTokenMobile.includes(T);
        assert.deepEqual([await has(a), await has(b), await has(other)], [true, true, true]);
        assert.equal((await app.call('DELETE', '/fcm-tokens/remove', { auth: tokenA, body: { token: T } })).status, 200);
        assert.deepEqual([await has(a), await has(b), await has(other)], [false, false, true]);
    });
});
