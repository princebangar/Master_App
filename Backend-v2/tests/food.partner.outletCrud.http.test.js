import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestDb } from './helpers/testDb.js';
import { startPartnerApp } from './helpers/partnerHarness.js';
import { signAccessToken } from '../src/core/auth/token.js';
import { FoodRestaurant } from '../src/verticals/food/domains/restaurants/restaurant.model.js';
import { FoodOutlet } from '../src/verticals/food/domains/restaurants/outlet.model.js';
import { FoodZone } from '../src/verticals/food/domains/admin/pricingConfig.models.js';
import { AuthSession } from '../src/core/auth/sessions.js';
import { Customer } from '../src/core/customers/customer.model.js';
import { FoodOrder } from '../src/engines/commerce/orders/order.model.js';

const OWNER = '9811111111';
const box = (a, b, c, d) => [{ latitude: a, longitude: c }, { latitude: a, longitude: d }, { latitude: b, longitude: d }, { latitude: b, longitude: c }];
const PIN = { latitude: 22.72, longitude: 75.86 };
const NEW = { outletName: 'Palasia', addressLine1: '5 Palasia Square', city: 'Indore', ...PIN };

describe('restaurant partner: add, remove and online / offline for outlets (real app, real replica set)', () => {
    let db; let app; let a; let b; let other; let tokenA;
    before(async () => {
        db = await startTestDb();
        await Promise.all([FoodRestaurant.init(), FoodOutlet.init(), AuthSession.init(), FoodZone.init(), FoodOrder.init()]);
        app = await startPartnerApp();
    }, { timeout: 180000 });
    after(async () => { await app?.close(); await db?.stop(); });
    beforeEach(async () => {
        await db.clear();
        await FoodZone.create({ name: 'Indore', coordinates: box(22.6, 22.85, 75.7, 76.0) });
        a = await FoodRestaurant.create({
            restaurantName: 'Spice Garden', ownerName: 'Ravi', ownerEmail: 'ravi@example.com', ownerPhone: OWNER, status: 'approved',
            panNumber: 'ABCDE1234F', fssaiNumber: '12345678901234', bankName: 'HDFC', accountNumber: '1234567890', ifscCode: 'HDFC0001234', cuisines: ['North Indian'],
        });
        b = await FoodRestaurant.create({ restaurantName: 'Spice Garden - Rau', outletName: 'Rau', ownerName: 'Ravi', ownerPhone: OWNER, status: 'approved' });
        other = await FoodRestaurant.create({ restaurantName: 'Somebody Else', ownerName: 'Sam', ownerPhone: '9822222222', status: 'approved' });
        tokenA = signAccessToken({ userId: String(a._id), role: 'RESTAURANT' });
    });
    const R = (token, method, path, body) => app.call(method, `/food/restaurant${path}`, { auth: token, body });
    const order = async (restaurantId, orderStatus) => {
        const user = await Customer.create({ phone: '9400000301', name: 'Asha' });
        return FoodOrder.create({
            userId: user._id, restaurantId, customerName: 'Asha', customerPhone: '9400000301', items: [{ itemId: 'i1', name: 'Dish', price: 200, quantity: 1 }],
            deliveryAddress: { street: '12 MG Road', city: 'Indore', state: 'MP' }, pricing: { subtotal: 200, total: 200 }, payment: { method: 'cash', status: 'cod_pending' }, orderStatus,
        });
    };

    test('adding an outlet makes a pending restaurant on the same owner, with the business copied and the zone found from the pin', async () => {
        const r = await R(tokenA, 'POST', '/outlets', NEW);
        assert.equal(r.status, 201, r.text);
        const made = await FoodRestaurant.findById(r.body.data.created).lean();
        assert.equal(made.status, 'pending');
        assert.equal(made.restaurantName, 'Spice Garden - Palasia');
        assert.equal(made.ownerPhoneLast10, OWNER);
        assert.deepEqual([made.ownerName, made.panNumber, made.bankName, made.cuisines[0]], ['Ravi', 'ABCDE1234F', 'HDFC', 'North Indian']);
        assert.ok(made.zoneId, 'the zone comes from the pin');
        assert.deepEqual(made.location.coordinates, [75.86, 22.72]);
        const row = r.body.data.outlets.find((o) => o.id === r.body.data.created);
        assert.deepEqual([row.status, row.canSwitch], ['pending', false], 'it has no portal until the admin approves');
        assert.equal(r.body.data.outlets.length, 3);
        const sw = await R(tokenA, 'POST', '/outlets/switch', { restaurantId: r.body.data.created });
        assert.equal(sw.status, 409);
    });

    test('a second outlet with the same name is refused', async () => {
        const first = await R(tokenA, 'POST', '/outlets', NEW);
        assert.equal(first.status, 201);
        const again = await R(tokenA, 'POST', '/outlets', NEW);
        assert.equal(again.status, 409);
        assert.equal(again.body.code, 'OUTLET_EXISTS');
        assert.equal(await FoodRestaurant.countDocuments({ ownerPhoneLast10: OWNER }), 3);
    });

    test('refused: no pin, a pin outside every zone, a missing name, no sign-in, and another role', async () => {
        assert.equal((await R(tokenA, 'POST', '/outlets', { ...NEW, latitude: undefined })).status, 400);
        const far = await R(tokenA, 'POST', '/outlets', { ...NEW, latitude: 10, longitude: 10 });
        assert.equal(far.status, 400); assert.equal(far.body.code, 'OUT_OF_SERVICE');
        assert.equal((await R(tokenA, 'POST', '/outlets', { ...NEW, outletName: '' })).status, 400);
        assert.equal((await R(tokenA, 'POST', '/outlets', { ...NEW, latitude: 999 })).status, 400);
        assert.equal((await app.call('POST', '/food/restaurant/outlets', { body: NEW })).status, 401);
        const customer = await Customer.create({ phone: '9400000302', name: 'Asha' });
        assert.equal((await R(signAccessToken({ userId: String(customer._id), role: 'USER' }), 'POST', '/outlets', NEW)).status, 403);
        assert.equal(await FoodRestaurant.countDocuments({ ownerPhoneLast10: OWNER }), 2, 'nothing was created');
    });

    test('at most five outlets can wait for approval at once', async () => {
        for (let i = 0; i < 5; i += 1) assert.equal((await R(tokenA, 'POST', '/outlets', { ...NEW, outletName: `Branch ${i}` })).status, 201);
        const r = await R(tokenA, 'POST', '/outlets', { ...NEW, outletName: 'Branch 6' });
        assert.equal(r.status, 409); assert.equal(r.body.code, 'TOO_MANY_PENDING');
    });

    test('removing closes the outlet (kept in the database), drops it from the list and ends its sessions', async () => {
        const r = await R(tokenA, 'DELETE', `/outlets/${b._id}`);
        assert.equal(r.status, 200, r.text);
        assert.deepEqual(r.body.data.outlets.map((o) => o.id), [String(a._id)]);
        const row = await FoodRestaurant.findById(b._id).lean();
        assert.ok(row.deletedAt, 'kept for its orders and accounting');
        assert.equal(row.isAcceptingOrders, false);
        assert.equal((await R(tokenA, 'POST', '/outlets/switch', { restaurantId: String(b._id) })).status, 403, 'a removed outlet is gone');
    });

    test('a pending outlet can be withdrawn too', async () => {
        const made = (await R(tokenA, 'POST', '/outlets', NEW)).body.data.created;
        const r = await R(tokenA, 'DELETE', `/outlets/${made}`);
        assert.equal(r.status, 200, r.text);
        assert.ok((await FoodRestaurant.findById(made).lean()).deletedAt);
    });

    test('removing is refused for the outlet you are on, one with open orders, another owner\'s and a made-up id', async () => {
        const cur = await R(tokenA, 'DELETE', `/outlets/${a._id}`);
        assert.equal(cur.status, 409); assert.equal(cur.body.code, 'CURRENT_OUTLET');
        await order(b._id, 'preparing');
        const open = await R(tokenA, 'DELETE', `/outlets/${b._id}`);
        assert.equal(open.status, 409); assert.equal(open.body.code, 'OPEN_ORDERS');
        assert.equal((await R(tokenA, 'DELETE', `/outlets/${other._id}`)).status, 403);
        assert.equal((await R(tokenA, 'DELETE', '/outlets/nope')).status, 403);
        assert.equal((await app.call('DELETE', `/food/restaurant/outlets/${b._id}`, {})).status, 401);
        assert.equal(await FoodRestaurant.countDocuments({ ownerPhoneLast10: OWNER, deletedAt: null }), 2, 'nothing was removed');
        await FoodOrder.updateMany({ restaurantId: b._id }, { $set: { orderStatus: 'delivered' } });
        assert.equal((await R(tokenA, 'DELETE', `/outlets/${b._id}`)).status, 200, 'once the orders are done it can go');
    });

    test('online / offline: the owner sets any approved outlet without switching; pending, other owners and non-booleans are refused', async () => {
        const off = await R(tokenA, 'PATCH', `/outlets/${b._id}/accepting`, { isAcceptingOrders: false });
        assert.equal(off.status, 200, off.text);
        assert.equal((await FoodRestaurant.findById(b._id).lean()).isAcceptingOrders, false);
        assert.equal((await FoodRestaurant.findById(a._id).lean()).isAcceptingOrders, true, 'only that outlet changed');
        assert.equal((await R(tokenA, 'PATCH', `/outlets/${b._id}/accepting`, { isAcceptingOrders: true })).status, 200);
        assert.equal((await R(tokenA, 'PATCH', `/outlets/${b._id}/accepting`, { isAcceptingOrders: 'yes' })).status, 400);
        assert.equal((await R(tokenA, 'PATCH', `/outlets/${other._id}/accepting`, { isAcceptingOrders: false })).status, 403);
        const made = (await R(tokenA, 'POST', '/outlets', NEW)).body.data.created;
        const p = await R(tokenA, 'PATCH', `/outlets/${made}/accepting`, { isAcceptingOrders: false });
        assert.equal(p.status, 409); assert.equal(p.body.code, 'OUTLET_NOT_APPROVED');
    });
});
