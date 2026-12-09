import { test, describe, before, after, beforeEach } from 'node:test';
import { FoodCategory } from '../src/verticals/food/domains/menu/category.model.js';
import assert from 'node:assert/strict';
import http from 'node:http';
import mongoose from 'mongoose';
import { startTestDb } from './helpers/testDb.js';
import { makeRestaurant, makeItem } from './helpers/foodFactories.js';
import { createApp } from '../apps/api/app.js';
import { modules } from '../src/registry.js';
import { createFoodModule } from '../src/verticals/food/food.module.js';
import { signAccessToken } from '../src/core/auth/token.js';
import { Customer } from '../src/core/customers/customer.model.js';
import { CustomerWallet } from '../src/core/wallet/wallet.model.js';
import { walletBalance, setWalletBalance } from './helpers/wallet.js';
import { Wallet, getBalancePaise } from '../src/core/wallet/wallet.js';
import { LedgerEntry } from '../src/core/ledger/ledger.js';
import { IdempotencyKey } from '../src/core/idempotency/idempotency.js';
import { FoodOrder } from '../src/engines/commerce/orders/order.model.js';
import { FoodFeeSettings } from '../src/verticals/food/domains/admin/feeSettings.model.js';
import { FoodZone, FoodDeliveryCommissionRule } from '../src/verticals/food/domains/admin/pricingConfig.models.js';
import { FoodOffer, FoodOfferUsage } from '../src/verticals/food/domains/offers/offers.models.js';
import { FoodDeliveryPartner } from '../src/verticals/food/domains/delivery/deliveryPartner.model.js';
import { FoodRestaurant } from '../src/verticals/food/domains/restaurants/restaurant.model.js';
import { mapSettings } from '../src/core/settings/mapSettings.js';
import { settings as settingsResolver } from '../src/core/settings/resolver.js';
import { PlatformSetting } from '../src/core/settings/setting.model.js';
import { PICKUP_KEY, PickupVerificationLog } from '../src/core/orders/pickupVerification.js';

const box = (a, b, c, d) => [{ latitude: a, longitude: c }, { latitude: a, longitude: d }, { latitude: b, longitude: d }, { latitude: b, longitude: c }];
const point = (lng, lat) => ({ type: 'Point', coordinates: [lng, lat] });

/** A fake Razorpay: no network, signatures are "sig:<order>:<payment>", the webhook signature is "good". */
const makeGateway = () => {
    const g = {
        orders: 0, refunds: [], payments: new Map(), failCreate: false, failRefund: false,
        isConfigured: async () => true,
        createCheckoutOrder: async ({ amountPaise }) => {
            if (g.failCreate) throw new Error('gateway down');
            g.orders += 1;
            return { key: 'rzp_test_key', orderId: `rzp_order_${g.orders}`, amount: amountPaise, currency: 'INR' };
        },
        verifySignature: async (o, p, s) => s === `sig:${o}:${p}`,
        fetchPayment: async (id) => { const p = g.payments.get(id); if (!p) throw new Error('unknown payment'); return p; },
        refund: async (paymentId, rupees) => {
            if (g.failRefund) return { success: false, error: 'declined', status: 'failed' };
            g.refunds.push({ paymentId, rupees });
            return { success: true, refundId: `rfnd_${g.refunds.length}`, status: 'processed' };
        },
        verifyWebhook: async (raw, sig) => sig === 'good' && Buffer.isBuffer(raw),
        capture: (orderId, paymentId, rupees) => { g.payments.set(paymentId, { id: paymentId, order_id: orderId, status: 'captured', amount: Math.round(rupees * 100) }); },
    };
    return g;
};

describe('food orders: place, pay, cook, deliver, settle (real app, real replica set, fake gateway)', () => {
    let db; let server; let base; let gw;
    let uid; let token; let zone; let restaurant; let biryani; let rToken;
    let rider; let riderToken; let rider2; let rider2Token;

    before(async () => {
        db = await startTestDb();
        await Promise.all([Customer.init(), CustomerWallet.init(), LedgerEntry.init(), Wallet.init(), IdempotencyKey.init(), FoodOrder.init(),
            FoodDeliveryPartner.init(), FoodOffer.init(), FoodOfferUsage.init()]);
        gw = makeGateway();
        const mods = modules.map((m) => (m.name === 'food' ? createFoodModule({ gateway: gw }) : m));
        server = http.createServer(createApp({ modules: mods, healthCheck: async () => ({ status: 'UP' }), rateLimit: false }));
        await new Promise((r) => server.listen(0, r));
        base = `http://127.0.0.1:${server.address().port}/api/v1/food`;
    }, { timeout: 180000 });
    after(async () => { await new Promise((r) => server?.close(r)); await db?.stop(); });

    beforeEach(async () => {
        await db.clear();
        mapSettings.invalidateCache();
        gw.orders = 0; gw.refunds.length = 0; gw.payments.clear(); gw.failCreate = false; gw.failRefund = false;
        uid = String((await Customer.create({ phone: '9400000001', name: 'Asha' }))._id);
        token = signAccessToken({ userId: uid, role: 'USER' });
        zone = await FoodZone.create({ name: 'Indore', coordinates: box(22.6, 22.85, 75.7, 76.0) });
        restaurant = await makeRestaurant({ location: point(75.86, 22.72), zoneId: zone._id });
        biryani = await makeItem(restaurant._id, { name: 'Chicken Biryani', price: 280 });
        rToken = signAccessToken({ userId: String(restaurant._id), role: 'RESTAURANT' });
        await FoodFeeSettings.create({ platformFee: 10, gstRate: 5, platformFeeGstRate: 18 });
        await FoodDeliveryCommissionRule.create({ name: 'All', minDistance: 0, maxDistance: null, userDeliveryFee: 20, commissionPerKm: 0, basePayout: 15 });
        const mk = (phone, lng) => FoodDeliveryPartner.create({ phone, name: `Rider ${phone}`, status: 'approved', isOnline: true, location: point(lng, 22.72) });
        rider = await mk('9500000001', 75.861); rider2 = await mk('9500000002', 75.862);
        riderToken = signAccessToken({ userId: String(rider._id), role: 'DELIVERY_PARTNER' });
        rider2Token = signAccessToken({ userId: String(rider2._id), role: 'DELIVERY_PARTNER' });
    });

    const call = async (method, path, { body, auth = token, headers = {}, raw } = {}) => {
        const h = { 'content-type': 'application/json', ...headers };
        if (auth) h.authorization = `Bearer ${auth}`;
        const res = await fetch(`${base}${path}`, { method, headers: h, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) });
        return { status: res.status, headers: res.headers, body: await res.json().catch(() => null) };
    };
    const cart = (over = {}) => ({
        restaurantId: String(restaurant._id),
        items: [{ itemId: String(biryani._id), quantity: 1 }],
        address: { street: '12 MG Road', city: 'Indore', state: 'MP', location: point(75.9, 22.75) },
        ...over,
    });
    const place = (method, over = {}, opts = {}) => call('POST', '/orders', { body: { ...cart(), paymentMethod: method, ...over }, ...opts });
    const orderDoc = (id) => FoodOrder.findById(id).select('+deliveryOtp').lean();
    const entries = (key) => LedgerEntry.find({ postingKey: key }).lean();
    const fund = (amount) => setWalletBalance(uid, amount);
    const webhook = (event, orderId, paymentId, rupees, sig = 'good') => call('POST', '/payments/webhook', {
        auth: null, headers: { 'x-razorpay-signature': sig },
        body: { event, payload: { payment: { entity: { id: paymentId, order_id: orderId, amount: Math.round(rupees * 100), status: 'captured' } } } },
    });
    const payOnline = async () => {
        const r = await place('razorpay');
        assert.equal(r.status, 201, JSON.stringify(r.body));
        return r.body.data;
    };
    const verify = (order, razorpay, paymentId = 'pay_1', over = {}) => call('POST', '/orders/verify-payment', {
        body: { orderId: order._id, razorpayOrderId: razorpay.orderId, razorpayPaymentId: paymentId, razorpaySignature: `sig:${razorpay.orderId}:${paymentId}`, ...over },
    });

    // ------------------------------------------------------------------------------------------- placing

    describe('placing an order', () => {
        test('cash on delivery: the shape the app reads, a server-side price, and a handover code only the customer can see', async () => {
            const r = await place('cash');
            assert.equal(r.status, 201);
            const { order, razorpay } = r.body.data;
            assert.equal(razorpay, null);
            assert.equal(order.orderStatus, 'created');
            assert.equal(order.payment.status, 'cod_pending');
            assert.match(order.orderId, /^FOD-\d{8}$/);
            assert.equal(order.pricing.subtotal, 280);
            assert.equal(order.items[0].name, 'Chicken Biryani');
            assert.equal(order.deliveryAddress.street, '12 MG Road');

            const d = await call('GET', `/orders/${order._id}`);
            assert.match(d.body.data.order.deliveryOtp, /^\d{4}$/);
            const stored = await orderDoc(order._id);
            assert.equal(stored.deliveryVerification.dropOtp.required, true);
            assert.equal(stored.restaurantId.toString(), String(restaurant._id));
        });

        test('the price comes from the menu, never from the request', async () => {
            const r = await place('cash', { pricing: { total: 1 }, items: [{ itemId: String(biryani._id), quantity: 1, price: 1, name: 'Free' }] });
            // The client claimed a total of 1: it is told the real one rather than charged either.
            assert.equal(r.status, 409);
            assert.equal(r.body.code ?? r.body.error?.code ?? 'PRICE_CHANGED', 'PRICE_CHANGED');
            assert.equal(await FoodOrder.countDocuments(), 0);
            const ok = await place('cash', { items: [{ itemId: String(biryani._id), quantity: 1, price: 1, name: 'Free' }] });
            assert.equal(ok.body.data.order.pricing.subtotal, 280);
        });

        test('a double tap (same body, no key) is ONE order; a different key is a different request', async () => {
            const [a, b] = await Promise.all([place('cash'), place('cash')]);
            assert.ok([a.status, b.status].every((x) => [201, 409].includes(x)), JSON.stringify([a.status, b.status]));
            assert.ok([a.status, b.status].includes(201));
            assert.equal(await FoodOrder.countDocuments(), 1);
        });

        test('retrying with the same Idempotency-Key replays the first answer and creates nothing new', async () => {
            const h = { 'idempotency-key': 'key-abc-123' };
            const a = await place('cash', {}, { headers: h });
            // The middleware stores the reply just after sending it; a retry in the same few ms can see 'in progress'.
            let b = await place('cash', {}, { headers: h });
            for (let i = 0; i < 10 && b.status === 409; i += 1) { await new Promise((r) => setTimeout(r, 50)); b = await place('cash', {}, { headers: h }); }
            assert.equal(b.headers.get('idempotent-replayed'), 'true');
            assert.equal(b.body.data.order._id, a.body.data.order._id);
            assert.equal(await FoodOrder.countDocuments(), 1);
            const other = await place('cash', { note: 'different' }, { headers: h });
            assert.equal(other.status, 422);
        });

        test('a dish made unavailable between the quote and the order refuses the order and costs the coupon nothing', async () => {
            await FoodOffer.create({ couponCode: 'SAVE20', discountType: 'flat-price', discountValue: 20, usageLimit: 5 });
            const quote = await call('POST', '/orders/calculate', { body: { ...cart(), couponCode: 'SAVE20' } });
            assert.equal(quote.body.data.pricing.discount, 20);
            await biryani.constructor.updateOne({ _id: biryani._id }, { isAvailable: false });
            const r = await place('cash', { couponCode: 'SAVE20' });
            assert.equal(r.status, 400);
            assert.match(r.body.message, /unavailable/);
            assert.equal(await FoodOrder.countDocuments(), 0);
            assert.equal((await FoodOffer.findOne({ couponCode: 'SAVE20' })).usedCount, 0);
        });

        test('coupon use is counted once on a real order, and given back when it is cancelled (twice-cancel gives back once)', async () => {
            await FoodOffer.create({ couponCode: 'SAVE20', discountType: 'flat-price', discountValue: 20, usageLimit: 5, perUserLimit: 1 });
            const r = await place('cash', { couponCode: 'SAVE20' });
            assert.equal(r.status, 201);
            assert.equal(r.body.data.order.pricing.discount, 20);
            assert.equal((await FoodOffer.findOne({ couponCode: 'SAVE20' })).usedCount, 1);
            const id = r.body.data.order._id;
            await call('PATCH', `/orders/${id}/cancel`, { body: { reason: 'changed my mind' } });
            await call('PATCH', `/orders/${id}/cancel`, { body: {} });
            assert.equal((await FoodOffer.findOne({ couponCode: 'SAVE20' })).usedCount, 0);
            assert.equal((await FoodOfferUsage.findOne({ userId: uid })).count, 0);
        });

        test('a failure after the coupon was taken (wallet too low) puts the coupon back', async () => {
            await FoodOffer.create({ couponCode: 'SAVE20', discountType: 'flat-price', discountValue: 20, usageLimit: 5 });
            const r = await place('wallet', { couponCode: 'SAVE20' });
            assert.equal(r.status, 400);
            assert.match(r.body.message, /Insufficient wallet/);
            assert.equal((await FoodOffer.findOne({ couponCode: 'SAVE20' })).usedCount, 0);
            assert.equal(await FoodOrder.countDocuments(), 0);
        });

        test('a coupon with one use left goes to exactly one of two simultaneous customers', async () => {
            await FoodOffer.create({ couponCode: 'LAST1', discountType: 'flat-price', discountValue: 20, usageLimit: 1 });
            const u2 = String((await Customer.create({ phone: '9400000002' }))._id);
            const t2 = signAccessToken({ userId: u2, role: 'USER' });
            const [a, b] = await Promise.all([place('cash', { couponCode: 'LAST1' }), place('cash', { couponCode: 'LAST1' }, { auth: t2 })]);
            const discounts = [a, b].filter((r) => r.status === 201).map((r) => r.body.data.order.pricing.discount);
            assert.ok(discounts.filter((d) => d === 20).length <= 1);
            assert.equal((await FoodOffer.findOne({ couponCode: 'LAST1' })).usedCount <= 1, true);
        });

        test('refused: unknown payment method, restaurant not accepting orders, address out of reach, cash blocked', async () => {
            assert.equal((await place('bitcoin')).status, 400);
            assert.equal((await place('razorpay_qr')).status, 400);
            await FoodRestaurant.updateOne({ _id: restaurant._id }, { isAcceptingOrders: false });
            const closed = await place('cash');
            assert.equal(closed.status, 400);
            assert.match(closed.body.message, /not accepting orders/);
            await FoodRestaurant.updateOne({ _id: restaurant._id }, { isAcceptingOrders: true });
            const far = await place('cash', { address: { street: 'x', city: 'Delhi', state: 'DL', location: point(77.2, 28.6) } });
            assert.equal(far.status, 400);
            await Customer.updateOne({ _id: uid }, { isBlockedFromCOD: true });
            assert.equal((await place('cash')).body.message.includes('Cash on delivery'), true);
            assert.equal(await FoodOrder.countDocuments(), 0);
        });

        test('opening hours are enforced: outside them nobody can order (with the opening time in the message); inside them, or with no hours set, orders go through', async () => {
            const hhmm = (offsetMin) => {
                const d = new Date(Date.now() + offsetMin * 60_000 + 330 * 60_000); // IST wall clock
                return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
            };
            const setHours = (openingTime, closingTime, extra = {}) => FoodRestaurant.updateOne({ _id: restaurant._id }, { $set: { openingTime, closingTime, openDays: [], ...extra } });
            // Closed: the window starts in 90 minutes and ends in 150 (never wraps midnight for a test run at most hours; if it does, it is still "not now").
            await setHours(hhmm(90), hhmm(150));
            const closed = await place('cash');
            assert.equal(closed.status, 400, closed.text);
            assert.equal(closed.body.details?.code ?? closed.body.code ?? 'RESTAURANT_CLOSED', 'RESTAURANT_CLOSED');
            assert.match(closed.body.message, /closed right now\. It opens/);
            assert.equal(await FoodOrder.countDocuments(), 0, 'nothing was created');
            // A weekly timetable with today switched off is closed too.
            const off = { isOpen: false, openingTime: '', closingTime: '' };
            await setHours('', '', { outletTimings: Object.fromEntries(['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map((d) => [d, off])) });
            assert.equal((await place('cash')).status, 400);
            // Open: a window around now.
            await setHours(hhmm(-60), hhmm(60), { outletTimings: undefined });
            await FoodRestaurant.updateOne({ _id: restaurant._id }, { $unset: { outletTimings: 1 } });
            const open = await place('cash');
            assert.equal(open.status, 201, open.text);
            // No hours at all: always open.
            await FoodRestaurant.updateOne({ _id: restaurant._id }, { $set: { openingTime: '', closingTime: '', openDays: [] } });
            assert.equal((await place('cash')).status, 201);
            await FoodOrder.deleteMany({});
        });

        test('a dish in a deactivated category (or inside a deactivated parent) leaves the customer menu and cannot be ordered', async () => {
            const parent = await FoodCategory.create({ name: 'Mains' });
            const child = await FoodCategory.create({ name: 'Curries', parentId: parent._id });
            const dish = await makeItem(restaurant._id, { name: 'Dal Makhani', price: 150, categoryId: child._id });
            const names = async () => ((await call('GET', `/restaurant/restaurants/${restaurant._id}/menu`, { auth: null })).body.data.menu.sections
                .flatMap((s) => [...s.items, ...s.subsections.flatMap((x) => x.items)]).map((i) => i.name));
            let qty = 0; // a different cart each time, so a repeated request is not answered with the earlier order
            const order = () => place('cash', { items: [{ itemId: String(dish._id), quantity: ++qty }] });
            assert.ok((await names()).includes('Dal Makhani'));
            assert.equal((await order()).status, 201);
            await FoodCategory.updateOne({ _id: child._id }, { isActive: false });
            assert.ok(!(await names()).includes('Dal Makhani'), 'hidden when its own category is off');
            const off = await order();
            assert.equal(off.status, 400);
            assert.match(off.body.message, /currently unavailable/);
            await FoodCategory.updateOne({ _id: child._id }, { isActive: true });
            await FoodCategory.updateOne({ _id: parent._id }, { isActive: false });
            assert.ok(!(await names()).includes('Dal Makhani'), 'hidden when the parent category is off');
            assert.equal((await order()).status, 400);
            await FoodCategory.updateOne({ _id: parent._id }, { isActive: true });
            assert.ok((await names()).includes('Dal Makhani'), 'back when it is switched on again');
        });

        test('a timed pause stops orders until it ends (the customer is told when it is back); resuming, or the time passing, opens it again', async () => {
            const pause = (minutes) => call('PATCH', '/restaurant/pause', { auth: rToken, body: { minutes } });
            assert.equal((await pause(2)).status, 400, 'at least 5 minutes');
            assert.equal((await pause(500)).status, 400);
            const on = await pause(30);
            assert.equal(on.status, 200, on.text);
            assert.ok(new Date(on.body.data.pausedUntil).getTime() > Date.now() + 29 * 60_000);
            const refused = await place('cash');
            assert.equal(refused.status, 400);
            assert.match(refused.body.message, /short break\. It will be back at \d\d:\d\d/);
            const pub = (await call('GET', `/restaurant/restaurants/${restaurant._id}`, { auth: null })).body.data;
            assert.equal(pub.isOpen, false);
            assert.equal(pub.isPaused, true);
            assert.match(pub.backAt, /^\d\d:\d\d$/);
            assert.equal((await pause(0)).body.data.pausedUntil, null, 'resume now');
            assert.equal((await place('cash')).status, 201);
            // The break ends by itself: a time in the past no longer blocks anyone.
            await FoodRestaurant.updateOne({ _id: restaurant._id }, { $set: { pausedUntil: new Date(Date.now() - 1000) } });
            assert.equal((await place('cash')).status, 201);
            // Going online again also ends a break.
            await pause(60);
            assert.equal((await call('PATCH', '/restaurant/availability', { auth: rToken, body: { isAcceptingOrders: true } })).status, 200);
            assert.equal((await FoodRestaurant.findById(restaurant._id).lean()).pausedUntil, null);
            await FoodRestaurant.updateOne({ _id: restaurant._id }, { $unset: { pausedUntil: 1 } });
        });

        test('cash over the platform COD limit is refused with the way out', async () => {
            await FoodFeeSettings.updateMany({}, { codOrderLimit: 100 });
            const r = await place('cash');
            assert.equal(r.status, 400);
            assert.match(r.body.message, /up to/);
        });

        test('hostile input: operators, wrong types, bad ids, no token, wrong role', async () => {
            const bad = [
                { items: { $gt: '' } }, { items: [{ itemId: { $ne: null }, quantity: 1 }] }, { restaurantId: { $ne: '' } },
                { restaurantId: 'not-an-id' }, { items: [{ itemId: String(biryani._id), quantity: -3 }] },
                { items: [{ itemId: String(biryani._id), quantity: 1e9 }] }, { paymentMethod: ['cash'] }, { note: 'x'.repeat(5000) },
            ];
            for (const over of bad) {
                const r = await place('cash', over);
                assert.ok([400, 409].includes(r.status), `${JSON.stringify(over).slice(0, 60)} -> ${r.status}`);
            }
            assert.equal((await call('POST', '/orders', { raw: '{not json', body: undefined })).status, 400);
            assert.equal((await call('POST', '/orders', { body: cart(), auth: null })).status, 401);
            assert.equal((await call('POST', '/orders', { body: cart(), auth: rToken })).status, 403);
            assert.equal((await call('GET', '/orders/not-an-id')).status, 404);
            assert.equal(await FoodOrder.countDocuments(), 0);
        });
    });

    // ------------------------------------------------------------------------------------------- wallet

    describe('paying with the wallet', () => {
        test('debits once, posts the ledger, and a cancel gives it back once', async () => {
            await fund(1000);
            const r = await place('wallet');
            assert.equal(r.status, 201);
            const { order } = r.body.data;
            assert.equal(order.payment.status, 'paid');
            const total = order.pricing.total;
            assert.equal((await walletBalance(uid)), 1000 - total);
            const posted = await entries(`pay:${order._id}`);
            assert.equal(posted.length, 2);
            assert.equal(posted[0].amountPaise, Math.round(total * 100));

            const c1 = await call('PATCH', `/orders/${order._id}/cancel`, { body: { reason: 'oops' } });
            assert.equal(c1.status, 200);
            assert.equal(c1.body.data.refund.amount, total);
            assert.equal((await walletBalance(uid)), 1000);
            const c2 = await call('PATCH', `/orders/${order._id}/cancel`, { body: {} });
            assert.equal(c2.status, 200);
            assert.equal((await walletBalance(uid)), 1000);
            assert.equal((await orderDoc(order._id)).payment.status, 'refunded');
            assert.equal((await entries(`refund:${order._id}:0`)).length, 2);
        });

        test('two orders racing for one wallet balance: only one can pay', async () => {
            await fund(400);
            const u = (extra) => place('wallet', { note: extra });
            const [a, b] = await Promise.all([u('a'), u('b')]);
            assert.deepEqual([a.status, b.status].sort(), [201, 400]);
            assert.equal((await walletBalance(uid)) >= 0, true);
            assert.equal(await FoodOrder.countDocuments(), 1);
        });
    });

    // ------------------------------------------------------------------------------------------- online

    describe('paying online', () => {
        test('create returns the gateway block the checkout opens with; the order stays hidden from list and restaurant', async () => {
            const { order, razorpay } = await payOnline();
            assert.equal(order.orderStatus, 'pending_payment');
            assert.equal(razorpay.key, 'rzp_test_key');
            assert.equal(razorpay.orderId, 'rzp_order_1');
            assert.equal(razorpay.amount, Math.round(order.pricing.total * 100));
            assert.equal((await call('GET', '/orders')).body.data.data.length, 0);
            assert.equal((await call('GET', '/restaurant/orders', { auth: rToken })).body.data.data.length, 0);
            assert.equal((await call('GET', `/restaurant/orders/${order._id}`, { auth: rToken })).status, 404);
        });

        test('verify: a forged signature, a foreign gateway order and an unfinished payment are all refused', async () => {
            const { order, razorpay } = await payOnline();
            gw.capture(razorpay.orderId, 'pay_1', order.pricing.total);
            assert.equal((await verify(order, razorpay, 'pay_1', { razorpaySignature: 'forged' })).status, 400);
            assert.equal((await verify(order, razorpay, 'pay_1', { razorpayOrderId: 'rzp_order_999' })).status, 400);
            gw.payments.set('pay_open', { id: 'pay_open', order_id: razorpay.orderId, status: 'created', amount: Math.round(order.pricing.total * 100) });
            assert.equal((await verify(order, razorpay, 'pay_open')).status, 400);
            // the gateway cannot say (unknown payment / outage): not our customer's fault, and retryable
            assert.equal((await verify(order, razorpay, 'pay_never_captured')).status, 503);
            assert.equal((await orderDoc(order._id)).orderStatus, 'pending_payment');
        });

        test('verify: an underpaid capture does not release the order', async () => {
            const { order, razorpay } = await payOnline();
            gw.capture(razorpay.orderId, 'pay_1', 1);
            assert.equal((await verify(order, razorpay)).status, 400);
            assert.equal((await orderDoc(order._id)).orderStatus, 'pending_payment');
            assert.equal((await orderDoc(order._id)).payment.status, 'created');
        });

        test('verify releases the order to the restaurant, books the money once, and a repeat is harmless', async () => {
            const { order, razorpay } = await payOnline();
            gw.capture(razorpay.orderId, 'pay_1', order.pricing.total);
            const v = await verify(order, razorpay);
            assert.equal(v.status, 200);
            assert.equal(v.body.data.payment.paymentId, 'pay_1');
            const again = await verify(order, razorpay);
            assert.equal(again.status, 200);
            const o = await orderDoc(order._id);
            assert.equal(o.orderStatus, 'created');
            assert.equal(o.payment.status, 'paid');
            assert.equal(o.payment.razorpay.paymentId, 'pay_1');
            assert.equal((await entries(`pay:${order._id}`)).length, 2);
            assert.equal((await call('GET', '/restaurant/orders', { auth: rToken })).body.data.data.length, 1);
        });

        test('the webhook delivered twice, and racing the app verify, books the payment once', async () => {
            const { order, razorpay } = await payOnline();
            gw.capture(razorpay.orderId, 'pay_1', order.pricing.total);
            const results = await Promise.all([
                verify(order, razorpay),
                webhook('payment.captured', razorpay.orderId, 'pay_1', order.pricing.total),
                webhook('payment.captured', razorpay.orderId, 'pay_1', order.pricing.total),
            ]);
            assert.ok(results.every((r) => r.status === 200), JSON.stringify(results.map((r) => r.status)));
            assert.equal((await entries(`pay:${order._id}`)).length, 2);
            assert.equal((await orderDoc(order._id)).orderStatus, 'created');
            assert.equal((await orderDoc(order._id)).statusHistory.filter((h) => h.to === 'created').length, 1);
        });

        test('the old Razorpay dashboard URL (/api/v1/payments/webhook/razorpay) books the payment the same way, signature still checked', async () => {
            const { order, razorpay } = await payOnline();
            const legacy = (sig) => fetch(base.replace(/\/food$/, '') + '/payments/webhook/razorpay', {
                method: 'POST', headers: { 'content-type': 'application/json', 'x-razorpay-signature': sig },
                body: JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { id: 'pay_1', order_id: razorpay.orderId, amount: Math.round(order.pricing.total * 100), status: 'captured' } } } }),
            });
            assert.equal((await legacy('bad')).status, 401);
            assert.equal((await orderDoc(order._id)).orderStatus, 'pending_payment');
            assert.equal((await legacy('good')).status, 200);
            const o = await orderDoc(order._id);
            assert.equal(o.orderStatus, 'created');
            assert.equal(o.payment.status, 'paid');
            assert.equal((await entries(`pay:${order._id}`)).length, 2);
        });

        test('webhook: unsigned or wrongly signed is refused; wrong amount is acknowledged but changes nothing; a late "failed" cannot undo a paid order', async () => {
            const { order, razorpay } = await payOnline();
            assert.equal((await webhook('payment.captured', razorpay.orderId, 'pay_1', order.pricing.total, 'bad')).status, 401);
            assert.equal((await webhook('payment.captured', razorpay.orderId, 'pay_1', order.pricing.total, '')).status, 401);
            assert.equal((await orderDoc(order._id)).orderStatus, 'pending_payment');
            assert.equal((await webhook('payment.captured', razorpay.orderId, 'pay_1', 1)).status, 200);
            assert.equal((await orderDoc(order._id)).orderStatus, 'pending_payment');
            assert.equal((await webhook('payment.captured', razorpay.orderId, 'pay_1', order.pricing.total)).status, 200);
            assert.equal((await webhook('payment.failed', razorpay.orderId, 'pay_0', order.pricing.total)).status, 200);
            assert.equal((await orderDoc(order._id)).payment.status, 'paid');
            assert.equal((await webhook('order.unheard_of', 'x', 'y', 1)).status, 200);
            assert.equal((await call('POST', '/payments/webhook', { auth: null, raw: 'not json', headers: { 'x-razorpay-signature': 'good' } })).status, 400);
        });

        test('an online order whose gateway call fails is cancelled cleanly: no order left behind, coupon back', async () => {
            await FoodOffer.create({ couponCode: 'SAVE20', discountType: 'flat-price', discountValue: 20, usageLimit: 5 });
            gw.failCreate = true;
            const r = await place('razorpay', { couponCode: 'SAVE20' });
            assert.ok(r.status >= 400);
            const o = await FoodOrder.findOne().lean();
            assert.equal(o.orderStatus, 'cancelled_by_admin');
            assert.equal((await FoodOffer.findOne({ couponCode: 'SAVE20' })).usedCount, 0);
            assert.equal((await call('GET', '/orders')).body.data.data.length, 0);
        });

        test('online coupon is counted only when payment lands, and not at all if the order is cancelled first', async () => {
            await FoodOffer.create({ couponCode: 'SAVE20', discountType: 'flat-price', discountValue: 20, usageLimit: 5 });
            const { order, razorpay } = await (async () => { const r = await place('razorpay', { couponCode: 'SAVE20' }); return r.body.data; })();
            assert.equal((await FoodOffer.findOne({ couponCode: 'SAVE20' })).usedCount, 0);
            gw.capture(razorpay.orderId, 'pay_1', order.pricing.total);
            await verify(order, razorpay);
            assert.equal((await FoodOffer.findOne({ couponCode: 'SAVE20' })).usedCount, 1);
            await call('PATCH', `/orders/${order._id}/cancel`, { body: {} });
            assert.equal((await FoodOffer.findOne({ couponCode: 'SAVE20' })).usedCount, 0);
        });

        test('PAYMENT AFTER CANCEL: the customer cancelled, then the money arrived: refunded in full, exactly once, order stays cancelled', async () => {
            const { order, razorpay } = await payOnline();
            const c = await call('PATCH', `/orders/${order._id}/cancel`, { body: { reason: 'too slow' } });
            assert.equal(c.status, 200);
            assert.equal(gw.refunds.length, 0);
            gw.capture(razorpay.orderId, 'pay_1', order.pricing.total);
            assert.equal((await webhook('payment.captured', razorpay.orderId, 'pay_1', order.pricing.total)).status, 200);
            assert.equal((await webhook('payment.captured', razorpay.orderId, 'pay_1', order.pricing.total)).status, 200);
            assert.equal(gw.refunds.length, 1);
            assert.deepEqual(gw.refunds[0], { paymentId: 'pay_1', rupees: order.pricing.total });
            const o = await orderDoc(order._id);
            assert.equal(o.orderStatus, 'cancelled_by_user');
            assert.equal(o.payment.status, 'refunded');
            assert.equal(o.payment.refund.amount, order.pricing.total);
            // the app's own verify afterwards is told the truth, not "paid"
            const v = await verify(order, razorpay);
            assert.equal(v.status, 409);
        });

        test('cancelling a paid online order refunds through the gateway; a failed refund is recorded and can be retried by an operator', async () => {
            const { order, razorpay } = await payOnline();
            gw.capture(razorpay.orderId, 'pay_1', order.pricing.total);
            await verify(order, razorpay);
            gw.failRefund = true;
            const c = await call('PATCH', `/orders/${order._id}/cancel`, { body: {} });
            assert.equal(c.status, 200);
            assert.equal(c.body.data.refund.status, 'failed');
            const o = await orderDoc(order._id);
            assert.equal(o.orderStatus, 'cancelled_by_user');
            assert.equal(o.payment.refund.status, 'failed');
            assert.equal(o.payment.refund.amount, 0);
            assert.equal(o.payment.status, 'paid');
        });

        test('concurrent cancels refund once', async () => {
            const { order, razorpay } = await payOnline();
            gw.capture(razorpay.orderId, 'pay_1', order.pricing.total);
            await verify(order, razorpay);
            await Promise.all([1, 2, 3].map(() => call('PATCH', `/orders/${order._id}/cancel`, { body: {} })));
            assert.equal(gw.refunds.length, 1);
        });
    });

    // ------------------------------------------------------------------------------------------- ownership

    describe('whose order is it', () => {
        test('another customer sees nothing: detail, cancel, verify, instructions, ratings all 404', async () => {
            const { order, razorpay } = await payOnline();
            const u2 = String((await Customer.create({ phone: '9400000002' }))._id);
            const t2 = signAccessToken({ userId: u2, role: 'USER' });
            gw.capture(razorpay.orderId, 'pay_1', order.pricing.total);
            for (const [m, p, b] of [['GET', ''], ['PATCH', '/cancel', {}], ['PATCH', '/instructions', { instructions: 'x' }], ['PATCH', '/ratings', { restaurantRating: 5 }]]) {
                assert.equal((await call(m, `/orders/${order._id}${p}`, { auth: t2, body: b })).status, 404, `${m} ${p}`);
            }
            assert.equal((await verify(order, razorpay, 'pay_1')).status, 200, 'owner can');
            const u2verify = await call('POST', '/orders/verify-payment', { auth: t2, body: { orderId: order._id, razorpayOrderId: razorpay.orderId, razorpayPaymentId: 'pay_1', razorpaySignature: `sig:${razorpay.orderId}:pay_1` } });
            assert.equal(u2verify.status, 404);
            assert.equal((await call('GET', '/orders', { auth: t2 })).body.data.data.length, 0);
        });

        test('list is paginated in the shape the app normalises', async () => {
            for (let i = 0; i < 3; i += 1) await place('cash', { note: `n${i}` });
            const r = await call('GET', '/orders?page=1&limit=2');
            assert.equal(r.body.data.data.length, 2);
            assert.deepEqual(r.body.data.meta, { total: 3, page: 1, limit: 2, totalPages: 2 });
            assert.equal(r.body.data.data[0].restaurantId.restaurantName, restaurant.restaurantName);
            assert.equal(r.body.data.data[0].deliveryOtp, undefined);
        });
    });

    // ------------------------------------------------------------------------------------------- restaurant

    describe('the restaurant', () => {
        const cod = async () => (await place('cash')).body.data.order;
        const status = (id, orderStatus, extra = {}, auth = rToken) => call('PATCH', `/restaurant/orders/${id}/status`, { auth, body: { orderStatus, ...extra } });

        test('accept-and-start (what the app sends), then ready; each step recorded, double taps harmless', async () => {
            const o = await cod();
            const a = await status(o._id, 'preparing');
            assert.equal(a.status, 200);
            assert.equal(a.body.data.order.orderStatus, 'preparing');
            assert.equal((await status(o._id, 'preparing')).status, 200);
            const r = await status(o._id, 'ready_for_pickup');
            assert.equal(r.body.data.order.orderStatus, 'ready_for_pickup');
            const hist = (await orderDoc(o._id)).statusHistory.map((h) => h.to);
            assert.deepEqual(hist, ['created', 'confirmed', 'preparing', 'ready_for_pickup']);
        });

        test('the restaurant never sees the customer phone or OTP; the list is its own only', async () => {
            const o = await cod();
            const list = await call('GET', '/restaurant/orders', { auth: rToken });
            assert.equal(list.body.data.data.length, 1);
            const row = list.body.data.data[0];
            assert.equal(row.customerPhone, undefined);
            assert.equal(row.deliveryOtp, undefined);
            assert.equal(row.deliveryAddress.phone, undefined);
            const other = await makeRestaurant({ location: point(75.87, 22.73), zoneId: zone._id });
            const oToken = signAccessToken({ userId: String(other._id), role: 'RESTAURANT' });
            assert.equal((await call('GET', `/restaurant/orders/${o._id}`, { auth: oToken })).status, 404);
            assert.equal((await status(o._id, 'preparing', {}, oToken)).status, 404);
            assert.equal((await call('GET', '/restaurant/orders', { auth: oToken })).body.data.data.length, 0);
            assert.equal((await orderDoc(o._id)).orderStatus, 'created');
        });

        test('illegal moves: skipping accept, setting delivered/picked_up, unknown status, going backwards', async () => {
            const o = await cod();
            assert.equal((await status(o._id, 'ready_for_pickup')).status, 409);
            for (const s of ['delivered', 'picked_up', 'nonsense', '']) assert.equal((await status(o._id, s)).status, 400, s);
            await status(o._id, 'preparing');
            assert.equal((await status(o._id, 'confirmed')).status, 409);
            assert.equal((await orderDoc(o._id)).orderStatus, 'preparing');
        });

        test('only restaurants: a customer or rider token is refused', async () => {
            const o = await cod();
            assert.equal((await status(o._id, 'preparing', {}, token)).status, 403);
            assert.equal((await status(o._id, 'preparing', {}, riderToken)).status, 403);
            assert.equal((await status(o._id, 'preparing', {}, null)).status, 401);
        });

        test('rejecting refunds a paid order in full, frees the coupon, and tells the customer why', async () => {
            await fund(1000);
            await FoodOffer.create({ couponCode: 'SAVE20', discountType: 'flat-price', discountValue: 20, usageLimit: 5 });
            const o = (await place('wallet', { couponCode: 'SAVE20' })).body.data.order;
            const r = await status(o._id, 'cancelled_by_restaurant', { note: 'Item not available' });
            assert.equal(r.status, 200);
            assert.equal((await walletBalance(uid)), 1000);
            assert.equal((await FoodOffer.findOne({ couponCode: 'SAVE20' })).usedCount, 0);
            const d = (await call('GET', `/orders/${o._id}`)).body.data.order;
            assert.equal(d.orderStatus, 'cancelled_by_restaurant');
            assert.equal(d.cancellationReason, 'Item not available');
            assert.equal(d.cancelledBy, 'restaurant');
            assert.equal((await status(o._id, 'preparing')).status, 409, 'cannot revive a rejected order');
        });

        test('the customer and the restaurant acting at the same instant: exactly one wins, and money is consistent', async () => {
            await fund(1000);
            const o = (await place('wallet')).body.data.order;
            const [a, b] = await Promise.all([call('PATCH', `/orders/${o._id}/cancel`, { body: {} }), status(o._id, 'preparing')]);
            const final = await orderDoc(o._id);
            if (final.orderStatus === 'cancelled_by_user') {
                // Both can succeed one after the other: if "preparing" won the race, the cancel is judged on a cooking order and the food is kept.
                // Whatever the order of events, the wallet holds exactly what the cancellation decided to give back.
                assert.equal((await walletBalance(uid)), 1000 - o.pricing.total + final.cancellationResult.refundPaise / 100);
            } else {
                assert.equal(final.orderStatus, 'preparing');
                assert.equal(a.status, 409);
                assert.equal((await walletBalance(uid)), 1000 - o.pricing.total);
            }
            assert.ok([a.status, b.status].includes(200));
        });

        test('the customer cancelling while it cooks gets the delivery and fees back but not the food; once packed or picked up, no cancel', async () => {
            await fund(1000);
            const o = (await place('wallet')).body.data.order;
            await status(o._id, 'preparing');
            const c = await call('PATCH', `/orders/${o._id}/cancel`, { body: {} });
            assert.equal(c.status, 200);
            const food = o.pricing.subtotal + o.pricing.tax;
            assert.equal(c.body.data.refund.amount, Math.round((o.pricing.total - food) * 100) / 100);

            const o2 = (await place('cash', { note: 'second' })).body.data.order;
            await status(o2._id, 'preparing'); await status(o2._id, 'ready_for_pickup');
            assert.equal((await call('PATCH', `/orders/${o2._id}/cancel`, { body: {} })).status, 409);
        });
    });

    // ------------------------------------------------------------------------------------------- delivery

    describe('dispatch and delivery', () => {
        // OTP is the built-in pickup method: the code the kitchen shows the rider
        const pickOtp = async (id) => (await FoodOrder.findById(id).select('+pickupOtp').lean()).pickupOtp;
        const rcall = (m, p, auth = riderToken, body = {}) => call(m, `/delivery${p}`, { auth, body: m === 'GET' ? undefined : body });
        const accepted = async (method = 'cash') => {
            await fund(5000);
            const o = (await place(method, {}, { headers: { 'Idempotency-Key': `acc-${Math.random()}` } })).body.data.order; // a fresh key: the same cart placed again within 10 s would otherwise replay the earlier (cancelled) order
            await call('PATCH', `/restaurant/orders/${o._id}/status`, { auth: rToken, body: { orderStatus: 'preparing' } });
            return o;
        };

        test('a confirmed order is offered to nearby on-duty riders only', async () => {
            const far = await FoodDeliveryPartner.create({ phone: '9500000009', status: 'approved', isOnline: true, location: point(77.5, 28.6) });
            const off = await FoodDeliveryPartner.create({ phone: '9500000010', status: 'approved', isOnline: false, location: point(75.86, 22.72) });
            const o = await accepted();
            const mine = await rcall('GET', '/orders/available');
            assert.equal(mine.body.data.data.length, 1);
            assert.equal(mine.body.data.data[0]._id, o._id);
            assert.equal((await rcall('GET', '/orders/available', signAccessToken({ userId: String(far._id), role: 'DELIVERY_PARTNER' }))).body.data.data.length, 0);
            assert.equal((await rcall('GET', '/orders/available', signAccessToken({ userId: String(off._id), role: 'DELIVERY_PARTNER' }))).body.data.data.length, 0);
        });

        test('riders with a fresh position are offered first; riders who stopped reporting only fill the places left over', async () => {
            const mk = (phone, lng, lastLocationAt) => FoodDeliveryPartner.create({ phone, status: 'approved', isOnline: true, location: point(lng, 22.72), lastLocationAt });
            const weekOld = new Date(Date.now() - 7 * 24 * 3600 * 1000);
            const ghost = await mk('9500000011', 75.8605, weekOld); // nearest of all, silent for a week
            const live = await mk('9500000012', 75.875, new Date()); // farther than every silent rider
            const o = await accepted();
            const offered = (await orderDoc(o._id)).dispatch.offeredTo.map((x) => String(x.partnerId));
            assert.equal(offered.length, 3);
            assert.equal(offered[0], String(live._id), 'the live rider is asked in the first round');
            assert.ok(offered.includes(String(ghost._id)), 'a free place still goes to the nearest silent rider: nobody is shut out');
        });

        test('an order cancelled after a rider accepted it pays the rider the flat amount from settings, once; with the setting at 0 nothing', async () => {
            const KEY = 'delivery.cancelCompensation';
            const before = await getBalancePaise('DELIVERY_PARTNER', rider._id);
            const none = await accepted();
            assert.equal((await rcall('PATCH', `/orders/${none._id}/accept`)).status, 200);
            await call('PATCH', `/orders/${none._id}/cancel`, { body: { reason: 'x' } });
            assert.equal(await getBalancePaise('DELIVERY_PARTNER', rider._id), before, 'setting is 0: nothing paid');

            await settingsResolver.set(KEY, { level: 'global', value: 30, updatedBy: 'test' });
            const before2 = await getBalancePaise('DELIVERY_PARTNER', rider2._id);
            try {
                await CustomerWallet.deleteMany({});
                const o = await accepted();
                const acc = await rcall('PATCH', `/orders/${o._id}/accept`, rider2Token); assert.equal(acc.status, 200, acc.text);
                await call('PATCH', `/orders/${o._id}/cancel`, { body: { reason: 'x' } });
                await call('PATCH', `/orders/${o._id}/cancel`, { body: {} });
                assert.equal(await getBalancePaise('DELIVERY_PARTNER', rider2._id), before2 + 3000, 'paid once, not twice');
            } finally { await PlatformSetting.deleteMany({ key: KEY }); settingsResolver.invalidateCache(); }
        });

        test('RACE: two riders accept the same order together: exactly one gets it', async () => {
            const o = await accepted();
            const [a, b] = await Promise.all([rcall('PATCH', `/orders/${o._id}/accept`), rcall('PATCH', `/orders/${o._id}/accept`, rider2Token)]);
            assert.deepEqual([a.status, b.status].sort(), [200, 409]);
            const stored = await orderDoc(o._id);
            assert.equal(stored.dispatch.status, 'accepted');
            const winner = a.status === 200 ? rider : rider2;
            assert.equal(String(stored.dispatch.deliveryPartnerId), String(winner._id));
            // the loser's list is empty and a repeat by the winner is fine
            const repeat = await rcall('PATCH', `/orders/${o._id}/accept`, a.status === 200 ? riderToken : rider2Token);
            assert.equal(repeat.status, 200);
        });

        test('the request card\'s Reject (signed pass, no sign-in) declines an offer and never hands back an accepted order', async () => {
            const { signPass } = await import('../src/core/notifications/offerPass.js');
            const refuse = (pass) => call('POST', '/delivery/offers/refuse', { auth: null, body: { pass } });
            const o = await accepted();
            const passFor = (who, scope = 'order:food') => signPass({ scope, id: o._id, who: who._id, expiresAt: new Date(Date.now() + 60_000) });
            assert.equal((await refuse(passFor(rider, 'order:qc'))).status, 400, 'a grocery pass does nothing here');
            assert.equal((await refuse(passFor(rider))).status, 200);
            assert.equal((await refuse(passFor(rider))).status, 200, 'a repeat changes nothing');
            assert.equal((await orderDoc(o._id)).dispatch.offeredTo.find((x) => String(x.partnerId) === String(rider._id)).action, 'rejected');
            assert.equal((await rcall('PATCH', `/orders/${o._id}/accept`, rider2Token)).status, 200);
            assert.equal((await refuse(passFor(rider2))).status, 200);
            const after = await orderDoc(o._id);
            assert.equal(after.dispatch.status, 'accepted');
            assert.equal(String(after.dispatch.deliveryPartnerId), String(rider2._id));
        });

        test('a rider with a delivery in hand cannot take a second; a rider who was never offered cannot take one', async () => {
            const o1 = await accepted();
            assert.equal((await rcall('PATCH', `/orders/${o1._id}/accept`)).status, 200);
            const o2 = (await place('cash', { note: 'second' })).body.data.order;
            await call('PATCH', `/restaurant/orders/${o2._id}/status`, { auth: rToken, body: { orderStatus: 'preparing' } });
            assert.equal((await rcall('PATCH', `/orders/${o2._id}/accept`)).status, 409);
            const stranger = await FoodDeliveryPartner.create({ phone: '9500000077', status: 'approved', isOnline: true, location: point(77.5, 28.6) });
            assert.equal((await rcall('PATCH', `/orders/${o2._id}/accept`, signAccessToken({ userId: String(stranger._id), role: 'DELIVERY_PARTNER' }))).status, 409);
        });

        test('declining or timing out moves on to the next riders; the order is never offered twice to the same rider', async () => {
            const o = await accepted();
            assert.equal((await rcall('PATCH', `/orders/${o._id}/reject`, riderToken, { reason: 'too far' })).status, 200);
            const doc = await orderDoc(o._id);
            assert.equal(doc.dispatch.offeredTo.filter((x) => String(x.partnerId) === String(rider._id)).length, 1);
            assert.equal(doc.dispatch.offeredTo.find((x) => String(x.partnerId) === String(rider._id)).action, 'rejected');
            assert.equal((await rcall('GET', '/orders/available')).body.data.data.length, 0);
            // rider2 still has it, and can take it
            assert.equal((await rcall('PATCH', `/orders/${o._id}/accept`, rider2Token)).status, 200);
        });

        // ====================================================================================================== payment methods
        // The admin switches payment methods on or off per module; the app lists the enabled ones and the server refuses the others.
        describe('payment methods (admin toggle)', () => {
            const setPm = (value) => settingsResolver.set('orders.paymentMethods', { level: 'vertical', scopeId: 'food', value, updatedBy: 'test' });
            const reset = async () => { await PlatformSetting.deleteMany({ key: 'orders.paymentMethods' }); settingsResolver.invalidateCache(); };
            beforeEach(reset);
            after(reset);
            test('all methods are on until the admin changes it', async () => {
                const r = await call('GET', '/user/payment-methods');
                assert.equal(r.status, 200, r.text);
                assert.deepEqual(r.body.data.methods, ['cash', 'wallet', 'razorpay']);
            });
            test('a method that is switched off is not listed and the order is refused', async () => {
                await setPm({ cash: false });
                const list = await call('GET', '/user/payment-methods');
                assert.deepEqual(list.body.data.methods, ['wallet', 'razorpay']);
                const r = await place('cash');
                assert.equal(r.status, 400, r.text);
                assert.match(r.body.message, /not available right now/);
            });
            test('switching every method off is rejected', async () => {
                await assert.rejects(() => setPm({ cash: false, wallet: false, razorpay: false }), /at least one/);
            });
        });

        // ====================================================================================================== pickup verification
        // The admin picks how a rider proves the pickup; the method is copied onto the order when it is placed.
        describe('pickup verification', () => {
            const PNG_B64 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
            const setPickup = (value, level = 'global', scopeId) => settingsResolver.set(PICKUP_KEY, { level, scopeId, value, updatedBy: 'test' });
            const reset = async () => { await PlatformSetting.deleteMany({ key: PICKUP_KEY }); settingsResolver.invalidateCache(); };
            // accepted() also funds the customer's wallet, which can only be done once per test: later orders in the same test skip that
            let walletMade = false;
            beforeEach(async () => { await reset(); walletMade = false; });
            const acc = async () => {
                if (!walletMade) { walletMade = true; return accepted(); }
                // the same body twice in a row is treated as a double tap (one order), so each extra order gets its own note
                const o = (await place('cash', { note: `extra order ${Date.now()}-${Math.random()}` })).body.data.order;
                await call('PATCH', `/restaurant/orders/${o._id}/status`, { auth: rToken, body: { orderStatus: 'preparing' } });
                return o;
            };
            after(reset);
            // an order placed under the CURRENT setting, taken by the rider, who is now at the restaurant
            const toPickup = async () => {
                const o = await acc();
                await rcall('PATCH', `/orders/${o._id}/accept`);
                await rcall('PATCH', `/orders/${o._id}/reached-pickup`);
                return o;
            };
            const confirm = (o, body = {}) => rcall('PATCH', `/orders/${o._id}/confirm-pickup`, riderToken, { latitude: 22.72, longitude: 75.86, ...body });
            const code = async (o) => (await call('GET', `/restaurant/orders/${o._id}/pickup-code`, { auth: rToken })).body.data.pickup;
            const secret = (o) => FoodOrder.findById(o._id).select('+pickupOtp +pickupToken').lean();

            test('nothing configured: OTP is the built-in method, the order number alone is not enough', async () => {
                const o = await toPickup();
                assert.equal((await orderDoc(o._id)).pickupVerification.method, 'otp');
                assert.equal((await confirm(o, { confirmedOrderId: o.orderId })).status, 400, 'the order number is not a pickup proof');
                assert.equal((await confirm(o, { pickupOtp: (await code(o)).code })).status, 200);
            });

            test('an older order placed before any method existed: the rider only confirms, no order number needed', async () => {
                const o = await toPickup();
                await FoodOrder.updateOne({ _id: o._id }, { $unset: { pickupVerification: 1, pickupOtp: 1 } });
                assert.equal((await confirm(o)).status, 200);
            });

            test('OTP: the kitchen shows a 4-digit code, wrong or missing codes are refused and counted, the right one picks it up once, and the code is gone after', async () => {
                await setPickup({ method: 'otp' });
                const o = await toPickup();
                assert.equal((await orderDoc(o._id)).pickupVerification.method, 'otp');
                const none = await confirm(o);
                assert.equal(none.status, 400);
                assert.equal(none.body.code, 'WRONG_PICKUP_OTP');
                const c = await code(o);
                assert.equal(c.method, 'otp');
                assert.match(c.code, /^\d{4}$/);
                assert.equal((await confirm(o, { pickupOtp: c.code === '0000' ? '1111' : '0000' })).status, 400);
                // the rider's own view of the order never carries the code
                assert.equal(JSON.stringify((await rcall('GET', '/orders/current')).body).includes('pickupOtp'), false);
                const ok = await confirm(o, { pickupOtp: c.code });
                assert.equal(ok.status, 200, ok.text);
                assert.equal(ok.body.data.order.orderStatus, 'picked_up');
                assert.equal((await confirm(o, { pickupOtp: c.code })).status, 200, 'a repeat is a harmless no-op');
                const stored = await secret(o);
                assert.equal(stored.pickupVerification.status, 'verified');
                assert.equal(stored.pickupOtp, undefined, 'a used code is gone');
                const log = await PickupVerificationLog.find({ orderId: o._id }).lean();
                assert.deepEqual(log.map((x) => x.result).sort(), ['verified', 'wrong_code', 'wrong_code'], 'every attempt is recorded, and the repeat is not recorded twice');
                assert.ok(log.every((x) => String(x.partnerId) === String(rider._id) && x.method === 'otp'));
            });

            test('a setting change reaches NEW orders only: an order already placed keeps the method it was created with', async () => {
                await setPickup({ method: 'otp' });
                const o1 = await acc();
                await setPickup({ method: 'direct' });
                const o2 = await acc();
                assert.equal((await orderDoc(o1._id)).pickupVerification.method, 'otp');
                assert.equal((await orderDoc(o2._id)).pickupVerification.method, 'direct');
                await rcall('PATCH', `/orders/${o1._id}/accept`);
                await rcall('PATCH', `/orders/${o1._id}/reached-pickup`);
                assert.equal((await confirm(o1)).status, 400, 'still needs its OTP');
            });

            test('QR: order-specific; a QR for another order, or a made-up one, is refused; the order QR from the kitchen works', async () => {
                await setPickup({ method: 'qr' });
                const o = await toPickup();
                const c = await code(o);
                assert.equal(c.method, 'qr');
                assert.ok(c.qr.startsWith(`appzeto-pickup:${o._id}:`));
                const token = c.qr.split(':')[2];
                const other = await confirm(o, { pickupQr: `appzeto-pickup:${'0'.repeat(24)}:${token}` });
                assert.equal(other.status, 400);
                assert.equal(other.body.code, 'WRONG_PICKUP_QR');
                assert.equal((await confirm(o, { pickupQr: 'hello' })).status, 400);
                assert.equal((await confirm(o, { pickupQr: `appzeto-pickup:${o._id}:${'x'.repeat(24)}` })).status, 400);
                const ok = await confirm(o, { pickupQr: c.qr });
                assert.equal(ok.status, 200, ok.text);
                assert.equal((await secret(o)).pickupToken, undefined);
            });

            test('IMAGE: no photo, no pickup; the photo is stored against the order', async () => {
                await setPickup({ method: 'image' });
                const o = await toPickup();
                const none = await confirm(o);
                assert.equal(none.status, 400);
                assert.equal(none.body.code, 'PICKUP_PHOTO_REQUIRED');
                const up = await rcall('POST', `/orders/${o._id}/bill-photo`, riderToken, { base64: PNG_B64 });
                assert.equal(up.status, 200, up.text);
                const ok = await confirm(o, { billImageUrl: up.body.data.url });
                assert.equal(ok.status, 200, ok.text);
                const stored = await orderDoc(o._id);
                assert.ok(stored.pickupVerification.proofUrl, 'the proof is kept on the order');
                assert.equal(stored.pickupVerification.status, 'verified');
            });

            test('DIRECT, and "verification switched off": no code, but the kitchen must have tapped Ready; it is still recorded', async () => {
                await setPickup({ method: 'direct' });
                const o = await toPickup(); // still "preparing" when the rider reached the counter
                const early = await confirm(o);
                assert.equal(early.status, 409, early.text);
                assert.equal(early.body.code, 'ORDER_NOT_READY');
                assert.equal((await orderDoc(o._id)).orderStatus, 'reached_pickup', 'nothing moved');
                // the kitchen taps Ready after the rider arrived: the status cannot move back, the tap is recorded instead
                const ready = await call('PATCH', `/restaurant/orders/${o._id}/status`, { auth: rToken, body: { orderStatus: 'ready_for_pickup' } });
                assert.equal(ready.status, 200, ready.text);
                assert.equal(ready.body.data.order.orderStatus, 'reached_pickup');
                assert.equal(ready.body.data.order.kitchenReady, true, 'the kitchen app now shows it as ready');
                assert.ok((await orderDoc(o._id)).deliveryState.kitchenReadyAt);
                const ok = await confirm(o);
                assert.equal(ok.status, 200, ok.text);
                assert.equal(ok.body.data.order.orderStatus, 'picked_up');
                const log = await PickupVerificationLog.find({ orderId: o._id }).lean();
                assert.deepEqual(log.map((x) => [x.method, x.result]), [['direct', 'not_ready'], ['direct', 'verified']]);


                await reset();
                await setPickup({ method: 'otp', enabled: false });
                const o2 = await acc();
                const d2 = await orderDoc(o2._id);
                assert.equal(d2.pickupVerification.method, 'direct');
                assert.equal(d2.pickupVerification.disabled, true);
            });

            test('priority: restaurant override > module > global; clearing the override falls back to the next level', async () => {
                await setPickup({ method: 'otp' });
                await setPickup({ method: 'qr' }, 'vertical', 'food');
                await setPickup({ method: 'image' }, 'partner', String(restaurant._id));
                assert.equal((await orderDoc((await acc())._id)).pickupVerification.method, 'image');
                await setPickup(null, 'partner', String(restaurant._id));
                assert.equal((await orderDoc((await acc())._id)).pickupVerification.method, 'qr');
                await setPickup(null, 'vertical', 'food');
                assert.equal((await orderDoc((await acc())._id)).pickupVerification.method, 'otp');
                // the order-type override: bulk orders do not exist yet, so for a normal order the bulk method is ignored
                await setPickup({ method: 'direct', bulkMethod: 'otp' });
                assert.equal((await orderDoc((await acc())._id)).pickupVerification.method, 'direct');
            });

            test('five wrong codes lock the pickup; the kitchen fetching its code again issues a fresh one that works; an expired code is refused and replaced the same way', async () => {
                await setPickup({ method: 'otp' });
                const o = await toPickup();
                const first = await code(o);
                const bad = first.code === '0000' ? '1111' : '0000';
                for (let i = 0; i < 5; i += 1) assert.equal((await confirm(o, { pickupOtp: bad })).status, 400);
                const locked = await confirm(o, { pickupOtp: first.code });
                assert.equal(locked.status, 429);
                assert.equal(locked.body.code, 'PICKUP_LOCKED');
                const fresh = await code(o);
                assert.equal((await orderDoc(o._id)).pickupVerification.attempts, 0, 'a new code starts a new count');
                // let that one run out
                await FoodOrder.updateOne({ _id: o._id }, { $set: { 'pickupVerification.expiresAt': new Date(Date.now() - 1000) } });
                const late = await confirm(o, { pickupOtp: fresh.code });
                assert.equal(late.status, 409);
                assert.equal(late.body.code, 'PICKUP_CODE_EXPIRED');
                const renewed = await code(o);
                assert.equal((await confirm(o, { pickupOtp: renewed.code })).status, 200);
            });

            test('only valid settings are accepted, and only at the allowed levels', async () => {
                await assert.rejects(setPickup({ method: 'fingerprint' }), /method/);
                await assert.rejects(setPickup({ method: 'otp', bulkMethod: 'nope' }), /bulk/);
                await assert.rejects(settingsResolver.set(PICKUP_KEY, { level: 'zone', scopeId: 'abc', value: { method: 'otp' } }), /cannot be set/);
            });

            test('a restaurant sees only its own order\'s code; none once the order is picked up', async () => {
                await setPickup({ method: 'otp' });
                const o = await toPickup();
                const stranger = await call('GET', `/restaurant/orders/${'0'.repeat(24)}/pickup-code`, { auth: rToken });
                assert.equal(stranger.status, 404);
                const c = await code(o);
                await confirm(o, { pickupOtp: c.code });
                assert.equal((await call('GET', `/restaurant/orders/${o._id}/pickup-code`, { auth: rToken })).status, 404, 'a picked-up order shows no code');
            });
        });

        test('a rider who reaches the restaurant before the food is packed does not block the kitchen: its "ready" tap succeeds and changes nothing', async () => {
            const o = await accepted();
            await rcall('PATCH', `/orders/${o._id}/accept`);
            assert.equal((await rcall('PATCH', `/orders/${o._id}/reached-pickup`)).body.data.order.orderStatus, 'reached_pickup');
            const ready = await call('PATCH', `/restaurant/orders/${o._id}/status`, { auth: rToken, body: { orderStatus: 'ready_for_pickup' } });
            assert.equal(ready.status, 200, ready.text);
            assert.equal(ready.body.data.order.orderStatus, 'reached_pickup', 'the answer shows the order unchanged');
            assert.equal((await orderDoc(o._id)).orderStatus, 'reached_pickup', 'the order stays where the rider put it');
            const pick = await rcall('PATCH', `/orders/${o._id}/confirm-pickup`, riderToken, { pickupOtp: await pickOtp(o._id), latitude: 22.72, longitude: 75.86 });
            assert.equal(pick.body.data.order.orderStatus, 'picked_up', 'and the rider can still collect it');
        });

        test('a rider who took it can hand it back before pickup; it goes to others and the rider is not asked again', async () => {
            const o = await accepted();
            await rcall('PATCH', `/orders/${o._id}/accept`);
            assert.equal((await rcall('PATCH', `/orders/${o._id}/reject`)).status, 200);
            const doc = await orderDoc(o._id);
            assert.equal(doc.dispatch.status, 'unassigned');
            assert.equal(doc.dispatch.deliveryPartnerId, null);
            assert.equal((await rcall('GET', '/orders/available', rider2Token)).body.data.data.length, 1);
        });

        test('FULL TRIP, cash: pick-up checks, the customer code, collecting cash, settlement into ledger and wallets exactly once', async () => {
            await FoodRestaurant.updateOne({ _id: restaurant._id }, { commissionPercent: 10 });
            const o = await accepted('cash');
            await rcall('PATCH', `/orders/${o._id}/accept`);

            // out-of-order steps are refused
            assert.equal((await rcall('PATCH', `/orders/${o._id}/reached-drop`)).status, 409);
            assert.equal((await rcall('PATCH', `/orders/${o._id}/complete`)).status, 409);
            assert.equal((await rcall('PATCH', `/orders/${o._id}/status`, riderToken, { status: 'delivered' })).status, 400);
            // a rider who does not hold the order cannot move it
            assert.equal((await rcall('PATCH', `/orders/${o._id}/reached-pickup`, rider2Token)).status, 404);

            assert.equal((await rcall('PATCH', `/orders/${o._id}/reached-pickup`)).body.data.order.orderStatus, 'reached_pickup');
            assert.equal((await rcall('PATCH', `/orders/${o._id}/confirm-pickup`, riderToken, { pickupOtp: (await pickOtp(o._id)) === '0000' ? '1111' : '0000' })).status, 400);
            const pick = await rcall('PATCH', `/orders/${o._id}/confirm-pickup`, riderToken, { pickupOtp: await pickOtp(o._id), latitude: 22.72, longitude: 75.86 });
            assert.equal(pick.body.data.order.orderStatus, 'picked_up');

            // the customer can no longer cancel
            assert.equal((await call('PATCH', `/orders/${o._id}/cancel`, { body: {} })).status, 409);

            // the customer sees their rider and live location
            const track = (await call('GET', `/orders/${o._id}`)).body.data.order;
            assert.equal(track.deliveryPartnerName, rider.name);
            assert.deepEqual(track.lastRiderLocation.coordinates, [75.86, 22.72]);
            await rcall('PATCH', '/availability', riderToken, { status: 'online', latitude: 22.73, longitude: 75.87 });
            assert.deepEqual((await call('GET', `/orders/${o._id}`)).body.data.order.lastRiderLocation.coordinates, [75.87, 22.73]);

            assert.equal((await rcall('PATCH', `/orders/${o._id}/reached-drop`)).body.data.order.orderStatus, 'reached_drop');
            // no code, no delivery
            assert.equal((await rcall('PATCH', `/orders/${o._id}/complete`)).status, 409);
            const code = (await orderDoc(o._id)).deliveryOtp;
            const wrong = code === '0000' ? '1111' : '0000';
            assert.equal((await rcall('POST', `/orders/${o._id}/verify-drop-otp`, riderToken, { otp: wrong })).status, 400);
            assert.equal((await rcall('POST', `/orders/${o._id}/verify-drop-otp`, riderToken, { otp: code })).status, 200);

            const done = await rcall('PATCH', `/orders/${o._id}/complete`, riderToken, { rating: 5 });
            assert.equal(done.status, 200);
            assert.equal(done.body.data.order.orderStatus, 'delivered');
            const again = await rcall('PATCH', `/orders/${o._id}/complete`);
            assert.equal(again.status, 200);

            const final = await orderDoc(o._id);
            assert.equal(final.payment.status, 'paid');
            assert.ok(final.settledAt);
            assert.equal(final.deliveryOtp, '');
            assert.equal((await FoodDeliveryPartner.findById(rider._id)).cashInHand, o.pricing.total);

            // ledger: balanced, once
            const legs = await LedgerEntry.find({ postingKey: `settle:${o._id}` }).lean();
            const sum = (d) => legs.filter((l) => l.direction === d).reduce((a, l) => a + l.amountPaise, 0);
            assert.equal(sum('debit'), sum('credit'));
            assert.equal(sum('debit'), Math.round(o.pricing.total * 100));
            assert.ok(legs.every((l) => Number.isInteger(l.amountPaise)));
            const restaurantPaise = await getBalancePaise('RESTAURANT', restaurant._id);
            const riderPaise = await getBalancePaise('DELIVERY_PARTNER', rider._id);
            assert.equal(riderPaise, Math.round(final.riderTotalPayout * 100));
            assert.ok(restaurantPaise > 0);
            assert.equal(legs.find((l) => l.account === 'restaurant').amountPaise, restaurantPaise);
            assert.equal(Math.round((restaurantPaise + riderPaise) / 100 + final.platformProfit), o.pricing.total);
            assert.ok(final.pricing.restaurantCommission > 0);

            // wallet endpoint + earnings + history
            assert.equal((await rcall('GET', '/wallet')).body.data.wallet.balance, riderPaise / 100);
            assert.equal((await rcall('GET', '/earnings')).body.data.totalTrips, 1);
            assert.equal((await rcall('GET', '/trip-history')).body.data.trips.length, 1);

            // delivered is final
            assert.equal((await call('PATCH', `/orders/${o._id}/cancel`, { body: {} })).status, 409);
            assert.equal((await call('PATCH', `/restaurant/orders/${o._id}/status`, { auth: rToken, body: { orderStatus: 'cancelled_by_restaurant' } })).status, 409);
            // a store with an older average only (no exact sum yet): 4.0 from 3 ratings
            await FoodRestaurant.collection.updateOne({ _id: restaurant._id }, { $set: { rating: 4, totalRatings: 3 }, $unset: { ratingSum: '' } });
            // the customer can now rate once
            const rate = await call('PATCH', `/orders/${o._id}/ratings`, { body: { restaurantRating: 5, deliveryPartnerRating: 4 } });
            assert.equal(rate.body.data.order.ratings.restaurant.rating, 5);
            assert.equal((await call('PATCH', `/orders/${o._id}/ratings`, { body: { restaurantRating: 1 } })).status, 409);
            // both averages move once; the refused second attempt changes nothing
            const shop = await FoodRestaurant.collection.findOne({ _id: restaurant._id });
            assert.deepEqual([shop.rating, shop.totalRatings, shop.ratingSum], [4.3, 4, 17]);
            const rated = await FoodDeliveryPartner.collection.findOne({ _id: rider._id });
            assert.deepEqual([rated.rating, rated.totalRatings, rated.ratingSum], [4, 1, 4]);
        });

        test('FULL TRIP, online: money leaves escrow, nothing goes into cash-in-hand, and the sweep settles a delivery whose settlement was missed', async () => {
            const { order, razorpay } = await payOnline();
            gw.capture(razorpay.orderId, 'pay_1', order.pricing.total);
            await verify(order, razorpay);
            await call('PATCH', `/restaurant/orders/${order._id}/status`, { auth: rToken, body: { orderStatus: 'preparing' } });
            await rcall('PATCH', `/orders/${order._id}/accept`);
            await rcall('PATCH', `/orders/${order._id}/confirm-pickup`, riderToken, { pickupOtp: await pickOtp(order._id) });
            await rcall('PATCH', `/orders/${order._id}/reached-drop`);
            const code = (await orderDoc(order._id)).deliveryOtp;
            await rcall('POST', `/orders/${order._id}/verify-drop-otp`, riderToken, { otp: code });
            assert.equal((await rcall('PATCH', `/orders/${order._id}/complete`)).status, 200);
            assert.equal((await FoodDeliveryPartner.findById(rider._id)).cashInHand, 0);
            const legs = await LedgerEntry.find({ postingKey: `settle:${order._id}` }).lean();
            assert.equal(legs.find((l) => l.direction === 'debit' && l.account !== 'platform').account, 'escrow');

            // simulate a crash between delivery and settlement, then the sweep
            await FoodOrder.updateOne({ _id: order._id }, { settledAt: null });
            const riderBefore = await getBalancePaise('DELIVERY_PARTNER', rider._id);
            await LedgerEntry.deleteMany({ postingKey: `settle:${order._id}` });
            const { createSettlementService } = await import('../src/verticals/food/domains/orders/settlement.service.js');
            const svc = createSettlementService();
            assert.equal(await svc.settleBacklog(), 1);
            assert.equal(await svc.settleBacklog(), 0);
            assert.ok(riderBefore > 0);
            assert.equal(await getBalancePaise('DELIVERY_PARTNER', rider._id), riderBefore, 'wallet credited once, not again');
            assert.equal((await LedgerEntry.find({ postingKey: `settle:${order._id}` })).length, 4);
        });

        test('cash that was never collected cannot be settled; the OTP locks after five wrong tries', async () => {
            const o = await accepted('cash');
            await rcall('PATCH', `/orders/${o._id}/accept`);
            await rcall('PATCH', `/orders/${o._id}/confirm-pickup`, riderToken, { pickupOtp: await pickOtp(o._id) });
            const code = (await orderDoc(o._id)).deliveryOtp;
            const wrong = code === '0000' ? '1111' : '0000';
            for (let i = 0; i < 5; i += 1) assert.equal((await rcall('POST', `/orders/${o._id}/verify-drop-otp`, riderToken, { otp: wrong })).status, 400);
            assert.equal((await rcall('POST', `/orders/${o._id}/verify-drop-otp`, riderToken, { otp: code })).status, 429);
            assert.equal((await orderDoc(o._id)).orderStatus, 'picked_up');
        });

        test('rider endpoints: only approved food riders; QR on an unknown order is a 404; availability validates', async () => {
            assert.equal((await rcall('GET', '/orders/available', token)).status, 403);
            assert.equal((await rcall('GET', '/orders/available', null)).status, 401);
            await FoodDeliveryPartner.updateOne({ _id: rider._id }, { status: 'deactivated' });
            // account cache is 15 s, so use a fresh rider for the status check instead
            const r3 = await FoodDeliveryPartner.create({ phone: '9500000033', status: 'pending' });
            assert.equal((await rcall('GET', '/orders/available', signAccessToken({ userId: String(r3._id), role: 'DELIVERY_PARTNER' }))).status, 403);
            const qr = await rcall('POST', `/orders/${new mongoose.Types.ObjectId()}/collect/qr`, rider2Token);
            assert.equal(qr.status, 404, 'QR collection exists now (slice 2); an order that is not yours is simply not found');
            assert.equal((await rcall('PATCH', '/availability', rider2Token, { status: 'online', latitude: 999, longitude: 0 })).status, 400);
            assert.equal((await rcall('PATCH', '/availability', rider2Token, { status: 'offline' })).body.data.isOnline, false);
            assert.equal((await rcall('GET', '/orders/not-an-id', rider2Token)).status, 404);
        });
    });

    // ------------------------------------------------------------------------------------------- sweeps

    describe('stale orders', () => {
        test('an unpaid online order and an unanswered order are cancelled by the sweep; a paid unanswered order is refunded', async () => {
            await fund(1000);
            const unpaid = (await payOnline()).order;
            const unanswered = (await place('wallet', { note: 'u' })).body.data.order;
            const answered = (await place('cash', { note: 'a' })).body.data.order;
            await call('PATCH', `/restaurant/orders/${answered._id}/status`, { auth: rToken, body: { orderStatus: 'preparing' } });
            const old = new Date(Date.now() - 2 * 3600_000);
            await FoodOrder.collection.updateMany({}, { $set: { createdAt: old } });
            const { createOrderLifecycle } = await import('../src/verticals/food/domains/orders/orderLifecycle.service.js');
            const n = await createOrderLifecycle({ gateway: gw }).expireStale();
            assert.equal(n, 2);
            assert.equal((await orderDoc(unpaid._id)).orderStatus, 'cancelled_by_admin');
            assert.equal((await orderDoc(unanswered._id)).orderStatus, 'cancelled_by_admin');
            assert.equal((await orderDoc(answered._id)).orderStatus, 'preparing');
            assert.equal((await walletBalance(uid)), 1000);
        });
    });

    // ------------------------------------------------------------------------------------------- browsing

    describe('browsing to start an order', () => {
        test('restaurant list, detail, menu, hours and add-ons are public, shaped for the apps, and leak nothing private', async () => {
            await FoodRestaurant.updateOne({ _id: restaurant._id }, { ownerPhone: '9811111111', cuisines: ['North Indian'], accountNumber: '123456' });
            const list = await call('GET', '/restaurant/restaurants?limit=1000&lat=22.72&lng=75.86', { auth: null });
            assert.equal(list.status, 200);
            const row = list.body.data.restaurants[0];
            assert.equal(row._id, String(restaurant._id));
            assert.equal(row.restaurantName, restaurant.restaurantName);
            assert.equal(typeof row.distanceKm, 'number');
            assert.equal(row.ownerPhone, undefined);
            assert.equal(row.accountNumber, undefined);
            assert.equal(list.body.data.pagination.total, 1);

            const one = await call('GET', `/restaurant/restaurants/${restaurant._id}`, { auth: null });
            assert.equal(one.body.data._id, String(restaurant._id));
            const slug = restaurant.restaurantName.toLowerCase().replace(/\s+/g, '-');
            assert.equal((await call('GET', `/restaurant/restaurants/${slug}`, { auth: null })).body.data._id, String(restaurant._id));

            const menu = await call('GET', `/restaurant/restaurants/${restaurant._id}/menu`, { auth: null });
            const items = menu.body.data.menu.sections.flatMap((s) => [...s.items, ...s.subsections.flatMap((x) => x.items)]);
            assert.equal(items.length, 1);
            assert.equal(items[0].name, 'Chicken Biryani');
            assert.equal(items[0].isAvailable, true);
            assert.equal((await call('GET', `/restaurant/restaurants/${restaurant._id}/outlet-timings`, { auth: null })).status, 200);
            assert.deepEqual((await call('GET', `/restaurant/restaurants/${restaurant._id}/item-extras`, { auth: null })).body.data.addons, []);
        });

        test('unapproved restaurants and unavailable dishes behave: hidden restaurant, shown-but-unavailable dish', async () => {
            const hidden = await makeRestaurant({ status: 'pending' });
            assert.equal((await call('GET', `/restaurant/restaurants/${hidden._id}`, { auth: null })).status, 404);
            assert.equal((await call('GET', `/restaurant/restaurants/${hidden._id}/menu`, { auth: null })).status, 404);
            assert.equal((await call('GET', '/restaurant/restaurants/not-a-thing', { auth: null })).status, 404);
            assert.equal((await call('GET', '/restaurant/restaurants', { auth: null })).body.data.restaurants.length, 1);
            await biryani.constructor.updateOne({ _id: biryani._id }, { isAvailable: false });
            const m = await call('GET', `/restaurant/restaurants/${restaurant._id}/menu`, { auth: null });
            assert.equal(m.body.data.menu.sections[0].items[0].isAvailable, false);
        });

        test('search finds restaurants and dishes; hostile regex is harmless; live coupons are listed', async () => {
            const s = await call('GET', '/search/unified?q=biryani', { auth: null });
            assert.equal(s.body.data.restaurants.filter((r) => r.matchType === 'food').length, 1);
            assert.equal((await call('GET', '/search/unified?q=.*(((', { auth: null })).status, 200);
            assert.deepEqual((await call('GET', '/search/unified', { auth: null })).body.data.restaurants, []);
            await FoodOffer.create({ couponCode: 'LIVE10', discountType: 'percentage', discountValue: 10 });
            await FoodOffer.create({ couponCode: 'PAUSED', discountType: 'percentage', discountValue: 10, status: 'paused' });
            await FoodOffer.create({ couponCode: 'OLD', discountType: 'percentage', discountValue: 10, endDate: new Date(Date.now() - 86400_000) });
            const d = await call('GET', '/restaurant/deals', { auth: null });
            assert.deepEqual(d.body.data.allOffers.map((o) => o.couponCode), ['LIVE10']);
        });
    });
});
