import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { startTestDb } from './helpers/testDb.js';
import { makeRestaurant, makeItem } from './helpers/qcFactories.js';
import { createApp } from '../apps/api/app.js';
import { modules } from '../src/registry.js';
import { createQuickCommerceModule } from '../src/verticals/quickCommerce/quickCommerce.module.js';
import { signAccessToken } from '../src/core/auth/token.js';
import { Customer } from '../src/core/customers/customer.model.js';
import { CustomerWallet } from '../src/core/wallet/wallet.model.js';
import { walletBalance } from './helpers/wallet.js';
import { Wallet, getBalancePaise } from '../src/core/wallet/wallet.js';
import { LedgerEntry } from '../src/core/ledger/ledger.js';
import { IdempotencyKey } from '../src/core/idempotency/idempotency.js';
import { QCOrder } from '../src/verticals/quickCommerce/domains/orders/order.model.js';
import { QCItem } from '../src/verticals/quickCommerce/domains/menu/food.model.js';
import { QCFeeSettings } from '../src/verticals/quickCommerce/domains/admin/feeSettings.model.js';
import { QCZone, QCDeliveryCommissionRule } from '../src/verticals/quickCommerce/domains/admin/pricingConfig.models.js';
import { QCDeliveryPartner } from '../src/verticals/quickCommerce/domains/delivery/deliveryPartner.model.js';
import { QCReturn, QCReturnPhotoUpload } from '../src/verticals/quickCommerce/domains/returns/return.model.js';
import { PNG } from './helpers/partnerHarness.js';
import { createReturnsService } from '../src/verticals/quickCommerce/domains/returns/returns.service.js';
import { returnableLines } from '../src/verticals/quickCommerce/domains/returns/returnPolicy.js';
import { mapSettings } from '../src/core/settings/mapSettings.js';

const box = (a, b, c, d) => [{ latitude: a, longitude: c }, { latitude: a, longitude: d }, { latitude: b, longitude: d }, { latitude: b, longitude: c }];
const point = (lng, lat) => ({ type: 'Point', coordinates: [lng, lat] });

describe('qc returns: product rule, request, approval, rider pickup, refund to wallet', () => {
    let db; let server; let base;
    let uid; let token; let restaurant; let shirt; let milk; let rToken; let rider; let riderToken; let rider2Token;

    before(async () => {
        db = await startTestDb();
        await Promise.all([Customer.init(), CustomerWallet.init(), LedgerEntry.init(), Wallet.init(), IdempotencyKey.init(), QCOrder.init(), QCDeliveryPartner.init(), QCReturn.init()]);
        const mods = modules.map((m) => (m.name === 'qc' ? createQuickCommerceModule({}) : m));
        server = http.createServer(createApp({ modules: mods, healthCheck: async () => ({ status: 'UP' }), rateLimit: false }));
        await new Promise((r) => server.listen(0, r));
        base = `http://127.0.0.1:${server.address().port}/api/v1/qc`;
    }, { timeout: 180000 });
    after(async () => { await new Promise((r) => server?.close(r)); await db?.stop(); });

    beforeEach(async () => {
        await db.clear();
        mapSettings.invalidateCache();
        uid = String((await Customer.create({ phone: '9400000001', name: 'Asha' }))._id);
        token = signAccessToken({ userId: uid, role: 'USER' });
        const zone = await QCZone.create({ name: 'Indore', coordinates: box(22.6, 22.85, 75.7, 76.0) });
        restaurant = await makeRestaurant({ location: point(75.86, 22.72), zoneId: zone._id });
        shirt = await makeItem(restaurant._id, { name: 'Shirt', price: 200, isReturnable: true, returnDays: 3, stockQty: 10 });
        milk = await makeItem(restaurant._id, { name: 'Milk', price: 60 });
        rToken = signAccessToken({ userId: String(restaurant._id), role: 'RESTAURANT' });
        await QCFeeSettings.create({ platformFee: 10, gstRate: 5, platformFeeGstRate: 18 });
        await QCDeliveryCommissionRule.create({ name: 'All', minDistance: 0, maxDistance: null, userDeliveryFee: 20, commissionPerKm: 0, basePayout: 15 });
        const mk = (phone, lng) => QCDeliveryPartner.create({ phone, name: `Rider ${phone}`, status: 'approved', isOnline: true, location: point(lng, 22.72), lastLocationAt: new Date() });
        rider = await mk('9500000001', 75.861);
        const rider2 = await mk('9500000002', 75.862);
        riderToken = signAccessToken({ userId: String(rider._id), role: 'DELIVERY_PARTNER' });
        rider2Token = signAccessToken({ userId: String(rider2._id), role: 'DELIVERY_PARTNER' });
    });

    const call = async (method, path, { body, auth = token } = {}) => {
        const h = { 'content-type': 'application/json' };
        if (auth) h.authorization = `Bearer ${auth}`;
        const res = await fetch(`${base}${path}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
        return { status: res.status, body: await res.json().catch(() => null) };
    };
    const ok = async (method, path, opts) => {
        const r = await call(method, path, opts);
        assert.ok(r.status < 300, `${method} ${path} -> ${r.status} ${JSON.stringify(r.body)}`);
        return r.body.data;
    };
    const walletOf = async () => (await walletBalance(uid));

    /** A cash order of 2 shirts + 1 milk taken all the way to delivered. */
    const delivered = async () => {
        const { order } = await ok('POST', '/orders', { body: {
            restaurantId: String(restaurant._id), paymentMethod: 'cash',
            items: [{ itemId: String(shirt._id), quantity: 2 }, { itemId: String(milk._id), quantity: 1 }],
            address: { street: '12 MG Road', city: 'Indore', state: 'MP', location: point(75.87, 22.73) },
        } });
        const id = order._id;
        for (const orderStatus of ['confirmed', 'preparing', 'ready_for_pickup']) await ok('PATCH', `/restaurant/orders/${id}/status`, { auth: rToken, body: { orderStatus } });
        await QCOrder.updateOne({ _id: id }, { $set: { 'dispatch.offeredTo': [{ partnerId: rider._id, at: new Date(), action: 'offered' }] } });
        await ok('PATCH', `/delivery/orders/${id}/accept`, { auth: riderToken });
        await ok('PATCH', `/delivery/orders/${id}/reached-pickup`, { auth: riderToken });
        const secrets = await QCOrder.findById(id).select('+pickupOtp').lean();
        await ok('PATCH', `/delivery/orders/${id}/confirm-pickup`, { auth: riderToken, body: { pickupOtp: secrets.pickupOtp } });
        await ok('PATCH', `/delivery/orders/${id}/reached-drop`, { auth: riderToken });
        const { deliveryOtp } = await QCOrder.findById(id).select('+deliveryOtp').lean();
        await ok('POST', `/delivery/orders/${id}/verify-drop-otp`, { auth: riderToken, body: { otp: deliveryOtp } });
        await ok('PATCH', `/delivery/orders/${id}/complete`, { auth: riderToken, body: {} });
        return id;
    };
    const ask = (id, over = {}) => call('POST', `/orders/${id}/returns`, { body: { items: [{ lineIndex: 0, quantity: 1 }], reason: 'Wrong size', ...over } });

    test('the order keeps the product rule; only returnable lines are offered', async () => {
        const id = await delivered();
        await QCItem.updateOne({ _id: shirt._id }, { isReturnable: false }); // switching it off later takes nothing back
        const o = await ok('GET', `/orders/${id}/return-options`);
        assert.equal(o.canReturn, true);
        assert.deepEqual(o.lines.map((l) => [l.name, l.eligible, l.returnableQuantity]), [['Shirt', true, 2], ['Milk', false, 0]]);
        assert.equal((await ask(id, { items: [{ lineIndex: 1, quantity: 1 }] })).status, 409);
        assert.equal((await ask(id, { items: [{ lineIndex: 0, quantity: 3 }] })).status, 400);
        assert.equal((await ask(id, { reason: '' })).status, 400);
        const late = returnableLines((await QCOrder.findById(id).lean()), [], new Date(Date.now() + 4 * 86_400_000));
        assert.equal(late[0].reason, 'The return window has ended');
    });

    test('return photos: at most 8 uploads per order, counted atomically; a refused file does not use a slot', async () => {
        const id = await delivered();
        const up = (body) => call('POST', `/orders/${id}/return-photos`, { body });
        assert.equal((await up({ base64: 'bm90IGFuIGltYWdl' })).status, 400, 'not a picture');
        assert.equal((await QCReturnPhotoUpload.findOne({ orderId: id }).lean())?.count || 0, 0, 'a refused file does not use a slot');
        const burst = await Promise.all(Array.from({ length: 12 }, () => up({ base64: PNG.toString('base64') })));
        assert.equal(burst.filter((r) => r.status === 200 || r.status === 201).length, 8);
        assert.equal(burst.filter((r) => r.status === 429).length, 4);
        assert.equal((await QCReturnPhotoUpload.findOne({ orderId: id }).lean()).count, 8);
    });

    test('the pickup code: a burst of wrong guesses is counted atomically (at most 5 get through), then even the right code is locked out', async () => {
        const id = await delivered();
        const ret = (await ask(id)).body.data.return;
        await ok('PATCH', `/restaurant/returns/${ret.id}/approve`, { auth: rToken });
        await ok('PATCH', `/delivery/returns/${ret.id}/accept`, { auth: riderToken });
        const { returns } = await ok('GET', `/orders/${id}/return-options`);
        const right = returns[0].pickupOtp;
        const wrong = ['0000', '1111', '2222', '3333'].find((c) => c !== right);
        const burst = await Promise.all(Array.from({ length: 25 }, () => call('PATCH', `/delivery/returns/${ret.id}/pickup`, { auth: riderToken, body: { otp: wrong } })));
        assert.equal(burst.filter((r) => r.status === 400).length, 5, 'exactly five guesses are answered as wrong codes');
        assert.equal(burst.filter((r) => r.status === 429).length, 20, 'the rest are locked out');
        assert.equal((await QCReturn.findById(ret.id).lean()).otpAttempts, 5);
        assert.equal((await call('PATCH', `/delivery/returns/${ret.id}/pickup`, { auth: riderToken, body: { otp: right } })).status, 429);
        assert.equal((await QCReturn.findById(ret.id).lean()).status, 'pickup_assigned');
    });

    test('full flow: double tap files one return, the rider collects with the code, the money moves once', async () => {
        const id = await delivered();
        const stockBefore = (await QCItem.findById(shirt._id).lean()).stockQty;
        const storeBefore = await getBalancePaise('RESTAURANT', restaurant._id);
        const riderBefore = await getBalancePaise('DELIVERY_PARTNER', rider._id);

        const [a, b] = await Promise.all([ask(id), ask(id)]);
        assert.deepEqual([a.status, b.status].sort(), [200, 409]);
        assert.equal(await QCReturn.countDocuments(), 1);
        const ret = (a.status === 200 ? a : b).body.data.return;
        assert.equal(ret.status, 'requested');
        assert.equal(ret.refundAmount, 210); // 200 + 5% GST; no delivery or platform fee

        const list = await ok('GET', '/restaurant/returns?status=open', { auth: rToken });
        assert.equal(list.actionNeeded, 1);
        assert.equal(list.returns[0].pickupOtp, undefined);
        await ok('PATCH', `/restaurant/returns/${ret.id}/approve`, { auth: rToken });
        await ok('PATCH', `/restaurant/returns/${ret.id}/approve`, { auth: rToken });

        const avail = await ok('GET', '/delivery/returns/available', { auth: riderToken });
        assert.equal(avail.returns.length, 1);
        assert.equal(avail.returns[0].pickupOtp, undefined);
        await ok('PATCH', `/delivery/returns/${ret.id}/accept`, { auth: riderToken });
        assert.equal((await call('PATCH', `/delivery/returns/${ret.id}/accept`, { auth: rider2Token })).status, 409);
        assert.equal((await call('PATCH', `/restaurant/returns/${ret.id}/received`, { auth: rToken, body: {} })).status, 409);

        assert.equal((await call('PATCH', `/delivery/returns/${ret.id}/pickup`, { auth: riderToken, body: { otp: 'abcd' } })).status, 400);
        const { returns } = await ok('GET', `/orders/${id}/return-options`);
        assert.match(returns[0].pickupOtp, /^\d{4}$/);
        await ok('PATCH', `/delivery/returns/${ret.id}/pickup`, { auth: riderToken, body: { otp: returns[0].pickupOtp } });
        assert.equal((await call('PATCH', `/orders/returns/${ret.id}/cancel`)).status, 409);
        assert.equal(await walletOf(), 0);
        await ok('PATCH', `/delivery/returns/${ret.id}/drop`, { auth: riderToken });

        await Promise.all([1, 2].map(() => call('PATCH', `/restaurant/returns/${ret.id}/received`, { auth: rToken, body: { restock: true } })));
        const done = await QCReturn.findById(ret.id).lean();
        assert.equal(done.status, 'refunded');
        assert.equal(await walletOf(), 210);
        assert.equal((await QCItem.findById(shirt._id).lean()).stockQty, stockBefore + 1);
        assert.equal((await QCOrder.findById(id).lean()).payment.refund.amount, 210);
        assert.equal(storeBefore - await getBalancePaise('RESTAURANT', restaurant._id), Math.round(done.money.storeShare * 100));
        assert.ok(done.money.storeShare > 0 && done.money.storeShare <= 210);
        assert.equal(await getBalancePaise('DELIVERY_PARTNER', rider._id) - riderBefore, Math.round(done.money.riderPay * 100));
        const legs = await LedgerEntry.find({ postingKey: `return:${ret.id}` }).lean();
        const sum = (d) => legs.filter((l) => l.direction === d).reduce((s, l) => s + l.amountPaise, 0);
        assert.equal(sum('debit'), 21000);
        assert.equal(sum('credit'), 21000);

        // The second shirt can still be returned; the returned one cannot.
        const again = await ok('GET', `/orders/${id}/return-options`);
        assert.equal(again.lines[0].returnableQuantity, 1);
    });

    test('a rejected return moves no money and cannot be asked again; a cancelled one can', async () => {
        const id = await delivered();
        const first = (await ask(id, { items: [{ lineIndex: 0, quantity: 2 }] })).body.data.return;
        await ok('PATCH', `/orders/returns/${first.id}/cancel`);
        const second = (await ask(id, { items: [{ lineIndex: 0, quantity: 2 }] })).body.data.return;
        assert.equal((await call('PATCH', `/restaurant/returns/${second.id}/reject`, { auth: rToken, body: {} })).status, 400);
        await ok('PATCH', `/restaurant/returns/${second.id}/reject`, { auth: rToken, body: { reason: 'Used item' } });
        assert.equal((await ask(id)).status, 409);
        assert.equal(await walletOf(), 0);
    });

    test('someone else cannot see or act on a return', async () => {
        const id = await delivered();
        const ret = (await ask(id)).body.data.return;
        const other = signAccessToken({ userId: String((await Customer.create({ phone: '9400000009' }))._id), role: 'USER' });
        assert.equal((await call('GET', `/orders/${id}/return-options`, { auth: other })).status, 404);
        assert.equal((await call('PATCH', `/orders/returns/${ret.id}/cancel`, { auth: other })).status, 404);
        const otherStore = signAccessToken({ userId: String((await makeRestaurant())._id), role: 'RESTAURANT' });
        assert.equal((await call('PATCH', `/restaurant/returns/${ret.id}/approve`, { auth: otherStore })).status, 404);
        assert.equal((await call('GET', `/delivery/returns/${ret.id}`, { auth: riderToken })).status, 404);
    });

    test('the sweep refunds a return the store never confirmed, once, without restocking', async () => {
        const id = await delivered();
        const ret = (await ask(id)).body.data.return;
        await QCReturn.updateOne({ _id: ret.id }, { $set: { status: 'at_store', riderId: rider._id, atStoreAt: new Date(Date.now() - 49 * 3_600_000) } });
        const stockBefore = (await QCItem.findById(shirt._id).lean()).stockQty;
        const service = createReturnsService();
        await service.sweep();
        await service.sweep();
        assert.equal((await QCReturn.findById(ret.id).lean()).status, 'refunded');
        assert.equal((await QCReturn.findById(ret.id).lean()).autoClosed, true, 'flagged for review');
        assert.equal(await walletOf(), 210);
        assert.equal((await QCItem.findById(shirt._id).lean()).stockQty, stockBefore);
    });

    test('the seller sets the rule on a product; returnable needs 1 to 30 days', async () => {
        const make = (extra) => call('POST', '/restaurant/foods', { auth: rToken, body: { name: `Jeans ${Math.random().toString(36).slice(2, 8)}`, price: 500, ...extra } });
        assert.equal((await make({ isReturnable: true })).status, 400);
        assert.equal((await make({ isReturnable: true, returnDays: 40 })).status, 400);
        const r = await make({ isReturnable: true, returnDays: 7 });
        assert.ok(r.status < 300, JSON.stringify(r.body));
        assert.equal(r.body.data.food.returnDays, 7);
        const off = await make({});
        assert.equal(off.body.data.food.isReturnable, false);
    });
});
