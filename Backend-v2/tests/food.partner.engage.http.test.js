import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestDb } from './helpers/testDb.js';
import { startPartnerApp } from './helpers/partnerHarness.js';
import { makeRestaurant } from './helpers/foodFactories.js';
import { signAccessToken } from '../src/core/auth/token.js';
import { FoodRestaurant } from '../src/verticals/food/domains/restaurants/restaurant.model.js';
import { FoodOrder } from '../src/engines/commerce/orders/order.model.js';
import { AuthSession } from '../src/core/auth/sessions.js';
import { Customer } from '../src/core/customers/customer.model.js';

describe('restaurant partner: answering reviews and the monthly statements (real app, real replica set)', () => {
    let db; let app; let a; let b; let ta; let user;
    before(async () => {
        db = await startTestDb();
        await Promise.all([FoodRestaurant.init(), FoodOrder.init(), AuthSession.init()]);
        app = await startPartnerApp();
    }, { timeout: 180000 });
    after(async () => { await app?.close(); await db?.stop(); });
    beforeEach(async () => {
        await db.clear();
        a = await makeRestaurant({ restaurantName: 'Spice Garden' });
        b = await makeRestaurant({ restaurantName: 'Somebody Else' });
        ta = signAccessToken({ userId: String(a._id), role: 'RESTAURANT' });
        user = await Customer.create({ phone: '9400000301', name: 'Asha Rao' });
    });
    const R = (method, path, body, token = ta) => app.call(method, `/food/restaurant${path}`, { auth: token, body });
    const order = (restaurantId, over = {}) => FoodOrder.create({
        userId: user._id, restaurantId, customerName: 'Asha Rao', customerPhone: '9400000301', items: [{ itemId: 'i1', name: 'Dal', price: 200, quantity: 1 }],
        deliveryAddress: { street: '12 MG Road', city: 'Indore', state: 'MP' }, pricing: { subtotal: 200, total: 200 }, payment: { method: 'cash', status: 'cod_pending' }, orderStatus: 'delivered', ...over,
    });

    describe('reviews', () => {
        test('the owner answers a rating; the reply is saved, shown to the owner and to the public, and can be edited', async () => {
            const o = await order(a._id, { ratings: { restaurant: { rating: 5, comment: 'Lovely dal' } } });
            const r = await R('POST', `/reviews/${o._id}/reply`, { reply: 'Thank you Asha!' });
            assert.equal(r.status, 200, r.text);
            assert.equal(r.body.data.reply, 'Thank you Asha!');
            const got = (await R('GET', '/reviews')).body.data;
            const list = got.reviews;
            assert.deepEqual([list[0].comment, list[0].reply], ['Lovely dal', 'Thank you Asha!']);
            assert.deepEqual(got.summary.breakdown, { 1: 0, 2: 0, 3: 0, 4: 0, 5: 1 });
            await FoodRestaurant.updateOne({ _id: a._id }, { $set: { status: 'approved' } });
            const pub = await app.call('GET', `/food/restaurant/restaurants/${a._id}/reviews`, {});
            assert.equal(pub.body.data.reviews[0].reply, 'Thank you Asha!');
            assert.equal((await R('POST', `/reviews/${o._id}/reply`, { reply: 'Thanks again, come back soon' })).status, 200);
            assert.equal((await R('GET', '/reviews')).body.data.reviews[0].reply, 'Thanks again, come back soon');
        });

        test('refused: a reply that is empty or too long, an unrated order, another restaurant\'s review, a made-up id, and no sign-in', async () => {
            const rated = await order(a._id, { ratings: { restaurant: { rating: 2, comment: 'Cold' } } });
            const unrated = await order(a._id);
            const theirs = await order(b._id, { ratings: { restaurant: { rating: 4, comment: 'Fine' } } });
            assert.equal((await R('POST', `/reviews/${rated._id}/reply`, { reply: '' })).status, 400);
            assert.equal((await R('POST', `/reviews/${rated._id}/reply`, { reply: 'x'.repeat(501) })).status, 400);
            assert.equal((await R('POST', `/reviews/${unrated._id}/reply`, { reply: 'Hello there' })).status, 404);
            assert.equal((await R('POST', `/reviews/${theirs._id}/reply`, { reply: 'Hello there' })).status, 404);
            assert.equal((await R('POST', '/reviews/nope/reply', { reply: 'Hello there' })).status, 404);
            assert.equal((await app.call('POST', `/food/restaurant/reviews/${rated._id}/reply`, { body: { reply: 'Hello there' } })).status, 401);
            assert.equal((await FoodOrder.findById(theirs._id).lean()).ratings.restaurant.reply, '', 'nothing leaked to another restaurant');
        });
    });

    describe('statements', () => {
        const at = (days) => new Date(Date.now() - days * 86_400_000);
        test('one statement per month, newest first: orders and sales from delivered orders only, this month open and earlier ones closed', async () => {
            await order(a._id, { deliveryState: { deliveredAt: new Date() }, pricing: { subtotal: 300, total: 300 } });
            await order(a._id, { deliveryState: { deliveredAt: new Date() }, pricing: { subtotal: 100, total: 100 } });
            await order(a._id, { deliveryState: { deliveredAt: at(45) }, pricing: { subtotal: 500, total: 500 } });
            await order(a._id, { orderStatus: 'cancelled_by_user', deliveryState: { deliveredAt: new Date() }, pricing: { subtotal: 999, total: 999 } });
            await order(b._id, { deliveryState: { deliveredAt: new Date() }, pricing: { subtotal: 777, total: 777 } });
            const r = await R('GET', '/invoices?months=3');
            assert.equal(r.status, 200, r.text);
            const list = r.body.data.invoices;
            assert.equal(list.length, 3);
            assert.deepEqual([list[0].status, list[0].orders, list[0].sales], ['open', 2, 400]);
            assert.ok(list.slice(1).every((x) => x.status === 'closed'));
            assert.equal(list.reduce((n, x) => n + x.orders, 0), 3, 'only this restaurant\'s delivered orders');
            assert.ok(list[0].month.match(/^[A-Z][a-z]+ \d{4}$/));
            assert.ok(list.every((x) => x.earnings <= x.sales + 1e-9 && x.commission >= 0));
        });

        test('months is clamped and a restaurant with no orders still gets empty statements; no sign-in is 401', async () => {
            const r = await R('GET', '/invoices?months=999');
            assert.equal(r.body.data.invoices.length, 12);
            assert.ok(r.body.data.invoices.every((x) => x.orders === 0 && x.sales === 0));
            assert.equal((await app.call('GET', '/food/restaurant/invoices', {})).status, 401);
        });
    });

    describe('the earnings and sales report', () => {
        const at = (days) => new Date(Date.now() - days * 86_400_000);
        const day = (d) => new Date(d.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10);
        let a2;
        beforeEach(async () => {
            a2 = await makeRestaurant({ restaurantName: 'Spice Garden - Rau', ownerPhone: a.ownerPhone });
            await order(a._id, { deliveryState: { deliveredAt: new Date() }, pricing: { subtotal: 300, total: 300 }, items: [{ itemId: 'i1', name: 'Dal', price: 100, quantity: 3 }] });
            await order(a._id, { deliveryState: { deliveredAt: at(3) }, pricing: { subtotal: 200, total: 200 }, items: [{ itemId: 'i2', name: 'Naan', price: 50, quantity: 4 }] });
            await order(a2._id, { deliveryState: { deliveredAt: at(3) }, pricing: { subtotal: 500, total: 500 }, items: [{ itemId: 'i1', name: 'Dal', price: 100, quantity: 5 }], payment: { method: 'razorpay', status: 'paid' } });
            await order(a._id, { deliveryState: { deliveredAt: at(20) }, pricing: { subtotal: 1000, total: 1000 } });
            await order(a._id, { orderStatus: 'cancelled_by_user', cancelledAt: new Date(), pricing: { subtotal: 99, total: 99 } });
        });

        test('today / week / month / custom and one outlet or all: totals, series, best sellers, hours, payment mix and the outlets side by side', async () => {
            const today = (await R('GET', '/report?range=today&outlet=all')).body.data;
            assert.deepEqual([today.totals.orders, today.totals.sales, today.totals.cancelled], [1, 300, 1]);
            assert.equal(today.series.length, 1);

            const week = (await R('GET', '/report?range=week')).body.data;
            assert.deepEqual([week.totals.orders, week.totals.sales], [3, 1000], 'this outlet and its sibling, the last 7 days');
            assert.equal(week.series.length, 7);
            assert.equal(week.byOutlet.length, 2);
            assert.deepEqual(week.byOutlet.map((x) => x.sales), [500, 500]);
            assert.equal(week.topItems[0].name, 'Dal');
            assert.equal(week.topItems[0].quantity, 8);
            assert.ok(week.peakHours.length >= 1 && week.paymentMix.length === 2);
            assert.equal(week.outlets.length, 2);

            const one = (await R('GET', `/report?range=week&outlet=${a._id}`)).body.data;
            assert.deepEqual([one.totals.orders, one.totals.sales, one.byOutlet.length, one.outlet], [2, 500, 0, String(a._id)]);

            const month = (await R('GET', '/report?range=month')).body.data;
            assert.ok(month.totals.orders >= 1, 'the month so far holds at least today');
            const custom = (await R('GET', `/report?range=custom&from=${day(at(25))}&to=${day(new Date())}`)).body.data;
            assert.deepEqual([custom.totals.orders, custom.totals.sales], [4, 2000]);
            assert.equal(custom.series.length, 26);
            const year = (await R('GET', '/report?range=year')).body.data;
            assert.equal(year.period.range, 'year');
        });

        test('the period just before is compared: change in percent, or null when there was nothing before', async () => {
            await order(a._id, { deliveryState: { deliveredAt: at(9) }, pricing: { subtotal: 250, total: 250 } });
            const week = (await R('GET', '/report?range=week&outlet=' + a._id)).body.data;
            assert.equal(week.previous.sales, 250);
            assert.equal(week.change.sales, 100, 'sales doubled: 500 against 250');
            const first = (await R('GET', `/report?range=custom&from=${day(at(40))}&to=${day(at(30))}`)).body.data;
            assert.equal(first.change.sales, null);
        });

        test('refused: a custom period with no dates, backwards, longer than a year, another owner outlet, and no sign-in', async () => {
            for (const bad of ['range=custom', `range=custom&from=${day(new Date())}&to=${day(at(2))}`, 'range=custom&from=2020-01-01&to=2026-01-01', 'range=custom&from=nope&to=nope']) {
                assert.equal((await R('GET', `/report?${bad}`)).status, 400, bad);
            }
            assert.equal((await R('GET', `/report?range=week&outlet=${b._id}`)).status, 403);
            assert.equal((await app.call('GET', '/food/restaurant/report', {})).status, 401);
        });
    });

    describe('the rules screen', () => {
        test('commission, the free-delivery rule, tax and payout rules in one place, with a worked example, read only', async () => {
            await FoodRestaurant.updateOne({ _id: a._id }, { $set: { commissionPercent: 15, serviceRadiusKm: 6, freeDeliveryRule: { mode: 'custom', maxDistanceKm: 3, minOrderAmount: 300 } } });
            const r = await R('GET', '/rules');
            assert.equal(r.status, 200, r.text);
            const d = r.body.data;
            assert.deepEqual([d.commission.percent, d.commission.label, d.commission.example], [15, '15%', { orderValue: 500, platformKeeps: 75, youEarn: 425 }]);
            assert.deepEqual([d.delivery.freeDelivery.mode, d.delivery.freeDelivery.maxDistanceKm, d.delivery.freeDelivery.minOrderAmount], ['custom', 3, 300]);
            assert.equal(d.delivery.radius.serviceRadiusKm, 6);
            assert.deepEqual([d.payouts.withdrawalsEnabled, d.payouts.bankChangeHoldHours, d.payouts.minimumWithdrawal > 0], [true, 24, true]);
            assert.equal(typeof d.tax.gstRate, 'number');
            assert.equal((await app.call('GET', '/food/restaurant/rules', {})).status, 401);
        });
        test('a restaurant with no commission set says so', async () => {
            const d = (await R('GET', '/rules')).body.data;
            assert.deepEqual([d.commission.percent, d.commission.label, d.commission.example.platformKeeps], [0, 'No commission', 0]);
        });
    });

    describe('orders across outlets (a listing only)', () => {
        test('the open outlet by default; outlet=all lists every outlet of the owner with its name and whether it can be acted on here; one chosen outlet; another owner is refused', async () => {
            const a2 = await makeRestaurant({ restaurantName: 'Spice Garden - Rau', ownerPhone: a.ownerPhone });
            await order(a._id, { orderStatus: 'created' });
            await order(a2._id, { orderStatus: 'created' });
            await order(b._id, { orderStatus: 'created' });
            const own = (await R('GET', '/orders')).body.data.orders;
            assert.equal(own.length, 1);
            assert.equal(own[0].canAct, undefined, 'the plain list is unchanged');
            const all = (await R('GET', '/orders?outlet=all')).body.data.orders;
            assert.deepEqual(all.map((o) => o.canAct).sort(), [false, true]);
            assert.ok(all.every((o) => o.outletName));
            assert.equal(all.length, 2, 'not another owner orders');
            const one = (await R('GET', `/orders?outlet=${a2._id}`)).body.data.orders;
            assert.deepEqual([one.length, one[0].outletId, one[0].canAct], [1, String(a2._id), false]);
            assert.equal((await R('GET', `/orders?outlet=${b._id}`)).status, 403);
            const acting = await R('PATCH', `/orders/${all.find((o) => !o.canAct).id}/status`, { orderStatus: 'preparing' });
            assert.equal(acting.status, 404, 'actions stay scoped to the signed-in outlet');
        });
    });
});
