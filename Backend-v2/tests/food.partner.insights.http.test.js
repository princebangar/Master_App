import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestDb } from './helpers/testDb.js';
import { startPartnerApp } from './helpers/partnerHarness.js';
import { signAccessToken } from '../src/core/auth/token.js';
import { FoodRestaurant } from '../src/verticals/food/domains/restaurants/restaurant.model.js';
import { Customer } from '../src/core/customers/customer.model.js';
import { FoodOrder } from '../src/engines/commerce/orders/order.model.js';

describe('restaurant partner: home screen insights (real app, real replica set)', () => {
    let db; let app; let r; let other; let token; let user;
    before(async () => {
        db = await startTestDb();
        await Promise.all([FoodRestaurant.init(), FoodOrder.init()]);
        app = await startPartnerApp();
    }, { timeout: 180000 });
    after(async () => { await app?.close(); await db?.stop(); });
    beforeEach(async () => {
        await db.clear();
        r = await FoodRestaurant.create({ restaurantName: 'Spice Garden', ownerName: 'Ravi', ownerPhone: '9811111111', status: 'approved' });
        other = await FoodRestaurant.create({ restaurantName: 'Elsewhere', ownerName: 'Sam', ownerPhone: '9822222222', status: 'approved' });
        token = signAccessToken({ userId: String(r._id), role: 'RESTAURANT' });
        user = await Customer.create({ phone: '9400000401', name: 'Asha' });
    });
    const get = (q = '', t = token) => app.call('GET', `/food/restaurant/insights${q}`, { auth: t });
    const minutesAgo = (m) => new Date(Date.now() - m * 60_000);
    const hourIst = (d) => new Date(d.getTime() + 5.5 * 3600_000).getUTCHours();
    const label = (h) => `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`;
    const order = (restaurantId, over = {}) => FoodOrder.create({
        userId: user._id, restaurantId, customerName: 'Asha', customerPhone: '9400000401',
        items: [{ itemId: 'i1', name: 'Biryani', price: 200, quantity: 1 }],
        deliveryAddress: { street: '12 MG Road', city: 'Indore', state: 'MP' }, pricing: { subtotal: 200, total: 200 }, payment: { method: 'cash', status: 'cod_pending' },
        orderStatus: 'delivered', deliveryOtp: '4821', createdAt: minutesAgo(30), ...over,
    });
    const cooked = (startMinutesAgo, takes) => [
        { at: minutesAgo(startMinutesAgo), byRole: 'RESTAURANT', from: 'confirmed', to: 'preparing' },
        { at: minutesAgo(startMinutesAgo - takes), byRole: 'RESTAURANT', from: 'preparing', to: 'ready_for_pickup' },
    ];

    test('a brand new restaurant: empty lists and no averages, not zeros that look like data', async () => {
        const d = (await get()).body.data;
        assert.deepEqual([d.days, d.orders, d.topItems, d.peakHours, d.avgPrepMinutes, d.acceptanceRate], [7, 0, [], [], null, null]);
        assert.equal(d.byHour.length, 24);
        assert.deepEqual(d.cancellations, { total: 0, byRestaurant: 0, byCustomer: 0, byAdmin: 0, today: 0, topReasons: [] });
    });

    test('best sellers, busiest hours, cancellations with reasons, prep time and acceptance, for this restaurant only', async () => {
        await order(r._id, { items: [{ itemId: 'i1', name: 'Biryani', price: 200, quantity: 2 }, { itemId: 'i2', name: 'Raita', price: 40, quantity: 1 }], statusHistory: cooked(60, 20) });
        await order(r._id, { items: [{ itemId: 'i1', name: 'Biryani', price: 200, quantity: 1 }], statusHistory: cooked(50, 30) });
        await order(r._id, { items: [{ itemId: 'i3', name: 'Paneer Tikka', price: 180, quantity: 2 }] });
        await order(r._id, { orderStatus: 'cancelled_by_restaurant', cancelledBy: 'restaurant', cancellationReason: 'Item out of stock', cancelledAt: minutesAgo(10) });
        await order(r._id, { orderStatus: 'cancelled_by_restaurant', cancelledBy: 'restaurant', cancellationReason: 'Item out of stock', cancelledAt: minutesAgo(9) });
        await order(r._id, { orderStatus: 'cancelled_by_user', cancelledBy: 'user', cancelledAt: minutesAgo(8) });
        await order(r._id, { orderStatus: 'pending_payment' }); // not an order yet
        await order(other._id, { items: [{ itemId: 'x', name: 'Not Mine', price: 999, quantity: 9 }] });

        const d = (await get()).body.data;
        assert.equal(d.orders, 6, 'pending payment and the other restaurant are not counted');
        assert.deepEqual(d.topItems.map((i) => [i.name, i.quantity, i.revenue]), [['Biryani', 3, 600], ['Paneer Tikka', 2, 360], ['Raita', 1, 40]]);
        assert.deepEqual(d.cancellations, { total: 3, byRestaurant: 2, byCustomer: 1, byAdmin: 0, today: 3, topReasons: [{ reason: 'Item out of stock', count: 2 }] });
        assert.equal(d.avgPrepMinutes, 25, '(20 + 30) / 2');
        assert.equal(d.prepSamples, 2);
        assert.equal(d.acceptanceRate, 66.67, '2 of 6 were turned away by the restaurant');
        const h = hourIst(minutesAgo(30));
        assert.ok(d.byHour[h] >= 1);
        assert.equal(d.byHour.reduce((a, b) => a + b, 0), 6);
        assert.ok(d.peakHours.length >= 1 && d.peakHours.length <= 3);
        assert.deepEqual(d.peakHours[0], { hour: d.peakHours[0].hour, label: label(d.peakHours[0].hour), orders: d.peakHours[0].orders });
    });

    test('the window: 7 days by default; older orders still shape the hourly pattern but not the rest; days=30 widens it', async () => {
        const tenDaysAgo = new Date(Date.now() - 10 * 86400_000);
        await order(r._id, { createdAt: tenDaysAgo, items: [{ itemId: 'i9', name: 'Old Special', price: 100, quantity: 5 }] });
        await order(r._id, { items: [{ itemId: 'i1', name: 'Biryani', price: 200, quantity: 1 }] });
        const week = (await get()).body.data;
        assert.deepEqual(week.topItems.map((i) => i.name), ['Biryani']);
        assert.equal(week.orders, 1);
        assert.equal(week.byHour.reduce((a, b) => a + b, 0), 2, 'the hourly pattern covers 30 days');
        const month = (await get('?days=30')).body.data;
        assert.equal(month.days, 30);
        assert.deepEqual(month.topItems.map((i) => i.name), ['Old Special', 'Biryani']);
        assert.equal((await get('?days=abc')).body.data.days, 7, 'garbage falls back to 7');
    });

    test('a prep time of many hours is a forgotten tap and is ignored; no token is 401; a customer token is refused', async () => {
        await order(r._id, { statusHistory: [{ at: minutesAgo(600), byRole: 'RESTAURANT', from: 'confirmed', to: 'preparing' }, { at: minutesAgo(30), byRole: 'RESTAURANT', from: 'preparing', to: 'ready_for_pickup' }] });
        const d = (await get()).body.data;
        assert.equal(d.avgPrepMinutes, null);
        assert.equal((await app.call('GET', '/food/restaurant/insights', {})).status, 401);
        assert.equal((await get('', signAccessToken({ userId: String(user._id), role: 'USER' }))).status, 403);
    });
});
