import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import mongoose from 'mongoose';
import { startTestDb } from './helpers/testDb.js';
import { makeRestaurant, makeItem } from './helpers/qcFactories.js';
import { createApp } from '../apps/api/app.js';
import { modules } from '../src/registry.js';
import { createQuickCommerceModule } from '../src/verticals/quickCommerce/quickCommerce.module.js';
import { signAccessToken } from '../src/core/auth/token.js';
import { Customer } from '../src/core/customers/customer.model.js';
import { CustomerWallet } from '../src/core/wallet/wallet.model.js';
import { walletBalance, setWalletBalance } from './helpers/wallet.js';
import { Wallet } from '../src/core/wallet/wallet.js';
import { LedgerEntry } from '../src/core/ledger/ledger.js';
import { IdempotencyKey } from '../src/core/idempotency/idempotency.js';
import { QCOrder } from '../src/verticals/quickCommerce/domains/orders/order.model.js';
import { QCItem } from '../src/verticals/quickCommerce/domains/menu/food.model.js';
import { QCFeeSettings } from '../src/verticals/quickCommerce/domains/admin/feeSettings.model.js';
import { QCZone, QCDeliveryCommissionRule } from '../src/verticals/quickCommerce/domains/admin/pricingConfig.models.js';
import { QCOffer, QCOfferUsage } from '../src/verticals/quickCommerce/domains/offers/offers.models.js';
import { QCDeliveryPartner } from '../src/verticals/quickCommerce/domains/delivery/deliveryPartner.model.js';
import { mapSettings } from '../src/core/settings/mapSettings.js';
import { settings } from '../src/core/settings/resolver.js';
import { createOrderLifecycle } from '../src/verticals/quickCommerce/domains/orders/orderLifecycle.service.js';

const box = (a, b, c, d) => [{ latitude: a, longitude: c }, { latitude: a, longitude: d }, { latitude: b, longitude: d }, { latitude: b, longitude: c }];
const point = (lng, lat) => ({ type: 'Point', coordinates: [lng, lat] });

const makeGateway = () => {
    const g = {
        orders: 0, refunds: [], payments: new Map(),
        isConfigured: async () => true,
        createCheckoutOrder: async ({ amountPaise }) => { g.orders += 1; return { key: 'rzp_test_key', orderId: `rzp_order_${g.orders}`, amount: amountPaise, currency: 'INR' }; },
        verifySignature: async (o, p, s) => s === `sig:${o}:${p}`,
        fetchPayment: async (id) => { const p = g.payments.get(id); if (!p) throw new Error('unknown payment'); return p; },
        refund: async (paymentId, rupees) => { g.refunds.push({ paymentId, rupees }); return { success: true, refundId: `rfnd_${g.refunds.length}`, status: 'processed' }; },
        verifyWebhook: async () => false,
        capture: (orderId, paymentId, rupees) => { g.payments.set(paymentId, { id: paymentId, order_id: orderId, status: 'captured', amount: Math.round(rupees * 100) }); },
    };
    return g;
};

describe('bulk orders: placing, approval, rejection, timeout (real app, real replica set)', () => {
    let db; let server; let base; let gw;
    let uid; let token; let zone; let store; let atta; let sToken; let rider;
    const BULK_ON = { enabled: true, minAmount: 3000, approvalTimeoutMin: 10 };

    before(async () => {
        db = await startTestDb();
        await Promise.all([Customer.init(), CustomerWallet.init(), LedgerEntry.init(), Wallet.init(), IdempotencyKey.init(), QCOrder.init(), QCDeliveryPartner.init(), QCOffer.init(), QCOfferUsage.init()]);
        gw = makeGateway();
        const mods = modules.map((m) => (m.name === 'qc' ? createQuickCommerceModule({ gateway: gw }) : m));
        server = http.createServer(createApp({ modules: mods, healthCheck: async () => ({ status: 'UP' }), rateLimit: false }));
        await new Promise((r) => server.listen(0, r));
        base = `http://127.0.0.1:${server.address().port}/api/v1/qc`;
    }, { timeout: 180000 });
    after(async () => { await new Promise((r) => server?.close(r)); await db?.stop(); });

    beforeEach(async () => {
        await db.clear();
        mapSettings.invalidateCache();
        gw.orders = 0; gw.refunds.length = 0; gw.payments.clear();
        uid = String((await Customer.create({ phone: '9400000001', name: 'Neha' }))._id);
        token = signAccessToken({ userId: uid, role: 'USER' });
        zone = await QCZone.create({ name: 'Indore', coordinates: box(22.6, 22.85, 75.7, 76.0) });
        store = await makeRestaurant({ location: point(75.86, 22.72), zoneId: zone._id, restaurantName: 'Ramesh Kirana' });
        sToken = signAccessToken({ userId: String(store._id), role: 'RESTAURANT' });
        atta = await makeItem(store._id, {
            name: 'Atta', price: 250, variantsEnabled: true,
            variants: [{ name: '5 kg', price: 250, basePrice: 250, stockQty: 100, bulkSlabs: [{ minQty: 6, unitPrice: 240 }, { minQty: 12, unitPrice: 230 }] }],
        });
        await QCFeeSettings.create({ platformFee: 0, gstRate: 0 });
        await QCDeliveryCommissionRule.create({ name: 'All', minDistance: 0, maxDistance: null, userDeliveryFee: 20, commissionPerKm: 0, basePayout: 15 });
        rider = await QCDeliveryPartner.create({ phone: '9500000001', name: 'Ramu', status: 'approved', isOnline: true, location: point(75.861, 22.72) });
        await settings.set('orders.bulk', { level: 'vertical', scopeId: 'quickCommerce', value: BULK_ON });
    });
    // The setting lives in the shared resolver; leave it clean for other files.
    after(async () => { await settings.set('orders.bulk', { level: 'vertical', scopeId: 'quickCommerce', value: null }).catch(() => {}); });

    const call = async (method, path, { body, auth = token } = {}) => {
        const h = { 'content-type': 'application/json' };
        if (auth) h.authorization = `Bearer ${auth}`;
        const res = await fetch(`${base}${path}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
        return { status: res.status, body: await res.json().catch(() => null) };
    };
    const vid = () => String(atta.variants[0]._id);
    const cart = (qty, over = {}) => ({
        restaurantId: String(store._id),
        items: [{ itemId: String(atta._id), variantId: vid(), quantity: qty }],
        address: { street: '12 MG Road', city: 'Indore', state: 'MP', location: point(75.9, 22.75) },
        ...over,
    });
    const place = (method, qty, over = {}) => call('POST', '/orders', { body: { ...cart(qty), paymentMethod: method, ...over } });
    const placed = async (method, qty, over) => { const r = await place(method, qty, over); assert.equal(r.status, 201, JSON.stringify(r.body)); return r.body.data; };
    const doc = (id) => QCOrder.findById(id).lean();
    const stock = async () => (await QCItem.findById(atta._id).lean()).variants[0].stockQty;
    const fund = (amount) => setWalletBalance(uid, amount);
    const balance = async () => (await walletBalance(uid));
    const status = (id, orderStatus, auth = sToken) => call('PATCH', `/restaurant/orders/${id}/status`, { auth, body: { orderStatus } });
    // Raw writes (the model would refuse to touch createdAt): the id has to be an ObjectId, the API hands it back as a string.
    const setRaw = (id, $set) => QCOrder.collection.updateOne({ _id: new mongoose.Types.ObjectId(String(id)) }, { $set });
    const sweep = () => createOrderLifecycle({ gateway: gw }).expireStale();

    describe('what a bulk order is made of', () => {
        test('an order under the line is an ordinary order: no bulk record at all', async () => {
            const { order } = await placed('cash', 2);
            assert.equal(order.orderType, 'normal');
            assert.equal((await doc(order._id)).bulk, undefined);
        });

        test('a bulk cash order: slab price, orderType bulk, waits in `created` for the store, deadline from the setting', async () => {
            const before = Date.now();
            const { order } = await placed('cash', 14); // 14 x 230 = 3220
            assert.equal(order.orderStatus, 'created');
            assert.equal(order.orderType, 'bulk');
            assert.equal(order.pricing.subtotal, 3220);
            assert.equal(order.items[0].price, 230);
            const d = await doc(order._id);
            assert.deepEqual([d.bulk.approvalRequired, d.bulk.approvalStatus, d.bulk.reason, d.bulk.savings], [true, 'pending', 'amount', 280]);
            const mins = (new Date(d.bulk.approvalDeadline).getTime() - before) / 60_000;
            assert.ok(mins > 9.9 && mins < 10.1, `deadline is about 10 minutes out, got ${mins}`);
        });

        test('the stock is claimed when the bulk order is placed', async () => {
            await placed('cash', 14);
            assert.equal(await stock(), 86);
        });

        test('more than the shelf holds is refused and nothing is taken', async () => {
            const r = await place('cash', 101);
            assert.equal(r.status, 400, JSON.stringify(r.body));
            assert.equal(await stock(), 100);
            assert.equal(await QCOrder.countDocuments({}), 0);
        });

        test('the client cannot make an order bulk, or normal, by saying so', async () => {
            const small = await placed('cash', 2, { orderType: 'bulk', bulk: { approvalStatus: 'accepted' } });
            assert.equal(small.order.orderType, 'normal');
            assert.equal((await doc(small.order._id)).bulk, undefined);
            const big = await placed('cash', 14, { orderType: 'normal' });
            assert.equal(big.order.orderType, 'bulk');
        });

        test('a coupon on a bulk order is not applied and costs the coupon nothing', async () => {
            await QCOffer.create({ couponCode: 'SAVE50', discountType: 'flat-price', discountValue: 50 });
            const { order } = await placed('cash', 14, { couponCode: 'SAVE50' });
            assert.equal(order.pricing.discount, 0);
            assert.equal(await QCOfferUsage.countDocuments({}), 0);
            const normal = await placed('cash', 2, { couponCode: 'SAVE50' });
            assert.equal(normal.order.pricing.discount, 50, 'a normal order still gets it');
        });

        test('bulk switched off: the same cart is a normal order at the normal price', async () => {
            await settings.set('orders.bulk', { level: 'vertical', scopeId: 'quickCommerce', value: null });
            const { order } = await placed('cash', 14);
            assert.equal(order.orderType, 'normal');
            assert.equal(order.items[0].price, 250);
        });

        test('with approval off the order is bulk but needs no approval, and keeps the usual wait', async () => {
            await settings.set('orders.bulk', { level: 'vertical', scopeId: 'quickCommerce', value: { ...BULK_ON, requiresApproval: false } });
            const { order } = await placed('cash', 14);
            const d = await doc(order._id);
            assert.deepEqual([d.orderType, d.bulk.approvalRequired, d.bulk.approvalStatus, d.bulk.approvalDeadline], ['bulk', false, 'none', null]);
        });

        test('a later change to the setting does not reclassify an order already placed', async () => {
            const { order } = await placed('cash', 14);
            await settings.set('orders.bulk', { level: 'vertical', scopeId: 'quickCommerce', value: { enabled: false } });
            assert.equal((await doc(order._id)).orderType, 'bulk');
        });

        test('the pickup proof for a bulk order is the bulk method, a normal order keeps the normal one', async () => {
            await settings.set('orders.pickupVerification', { level: 'global', value: { enabled: true, method: 'otp', bulkMethod: 'qr' } });
            try {
                const bulk = await placed('cash', 14);
                const normal = await placed('cash', 2);
                assert.equal((await doc(bulk.order._id)).pickupVerification.method, 'qr');
                assert.equal((await doc(normal.order._id)).pickupVerification.method, 'otp');
            } finally { await settings.set('orders.pickupVerification', { level: 'global', value: null }); }
        });
    });

    describe('the store answers', () => {
        test('no rider is offered a bulk order until the store approves it; approving records it and offers it', async () => {
            const { order } = await placed('cash', 14);
            const waiting = await doc(order._id);
            assert.equal((waiting.dispatch?.offeredTo || []).length, 0, 'no rider offer while it waits');
            const r = await status(order._id, 'preparing');
            assert.equal(r.status, 200, JSON.stringify(r.body));
            const d = await doc(order._id);
            assert.equal(d.orderStatus, 'preparing');
            assert.deepEqual([d.bulk.approvalStatus, Boolean(d.bulk.decidedAt)], ['accepted', true]);
            assert.ok((d.dispatch.offeredTo || []).some((x) => String(x.partnerId) === String(rider._id)), 'the rider was offered it after approval');
        });

        test('approving twice records the approval once and changes nothing the second time', async () => {
            const { order } = await placed('cash', 14);
            await status(order._id, 'confirmed');
            const first = (await doc(order._id)).bulk.decidedAt;
            const again = await status(order._id, 'confirmed');
            assert.equal(again.status, 200, JSON.stringify(again.body));
            assert.equal(String((await doc(order._id)).bulk.decidedAt), String(first));
        });

        test('rejecting: cancelled by the store, recorded as rejected, stock back, a wallet payment refunded in full', async () => {
            await fund(5000);
            const { order } = await placed('wallet', 14);
            assert.equal(await balance(), 5000 - order.pricing.total);
            assert.equal(await stock(), 86);
            const r = await status(order._id, 'cancelled_by_restaurant');
            assert.equal(r.status, 200, JSON.stringify(r.body));
            const d = await doc(order._id);
            assert.deepEqual([d.orderStatus, d.bulk.approvalStatus], ['cancelled_by_restaurant', 'rejected']);
            assert.equal(await stock(), 100, 'the stock is back');
            assert.equal(await balance(), 5000, 'the customer is refunded in full');
        });

        test('the customer cancelling while it waits is recorded as cancelled, not rejected', async () => {
            const { order } = await placed('cash', 14);
            const r = await call('PATCH', `/orders/${order._id}/cancel`, { body: { reason: 'changed my mind' } });
            assert.equal(r.status, 200, JSON.stringify(r.body));
            assert.deepEqual([(await doc(order._id)).bulk.approvalStatus, await stock()], ['cancelled', 100]);
        });
    });

    describe('which riders are offered a bulk order', () => {
        let bike; let auto;
        beforeEach(async () => {
            await QCDeliveryPartner.updateOne({ _id: rider._id }, { vehicleType: 'bike' });
            bike = rider;
            auto = await QCDeliveryPartner.create({ phone: '9500000002', name: 'Auto Ramu', status: 'approved', isOnline: true, vehicleType: 'auto', location: point(75.863, 22.72) });
            await settings.set('orders.bulk', { level: 'vertical', scopeId: 'quickCommerce', value: { ...BULK_ON, allowedVehicleTypes: ['auto', 'cab'] } });
        });
        const offeredTo = async (id) => ((await doc(id)).dispatch.offeredTo || []).map((x) => String(x.partnerId));

        test('only a rider on an allowed vehicle is offered it: the auto, not the nearer bike', async () => {
            const { order } = await placed('cash', 14);
            assert.deepEqual((await doc(order._id)).bulk.allowedVehicleTypes, ['auto', 'cab']);
            await status(order._id, 'confirmed');
            const got = await offeredTo(order._id);
            assert.deepEqual(got, [String(auto._id)]);
            assert.ok(!got.includes(String(bike._id)));
        });

        test('the bike rider cannot see it among his available orders, the auto rider can', async () => {
            const { order } = await placed('cash', 14);
            await status(order._id, 'confirmed');
            const forBike = await call('GET', '/delivery/orders/available', { auth: signAccessToken({ userId: String(bike._id), role: 'DELIVERY_PARTNER' }) });
            const forAuto = await call('GET', '/delivery/orders/available', { auth: signAccessToken({ userId: String(auto._id), role: 'DELIVERY_PARTNER' }) });
            const ids = (r) => JSON.stringify(r.body);
            assert.ok(!ids(forBike).includes(order._id), 'not offered to the bike rider');
            assert.ok(ids(forAuto).includes(order._id), 'offered to the auto rider');
        });

        test('an ordinary order is still offered to the bike rider: the limit is only for bulk', async () => {
            const { order } = await placed('cash', 2);
            await status(order._id, 'confirmed');
            assert.ok((await offeredTo(order._id)).includes(String(bike._id)));
        });

        test('the limit is copied when the order is placed: a later change does not move an order already waiting', async () => {
            const { order } = await placed('cash', 14);
            await settings.set('orders.bulk', { level: 'vertical', scopeId: 'quickCommerce', value: { ...BULK_ON, allowedVehicleTypes: [] } });
            await status(order._id, 'confirmed');
            assert.deepEqual(await offeredTo(order._id), [String(auto._id)], 'still only the auto');
        });

        test('with no limit set any rider is offered a bulk order', async () => {
            await settings.set('orders.bulk', { level: 'vertical', scopeId: 'quickCommerce', value: BULK_ON });
            const { order } = await placed('cash', 14);
            await status(order._id, 'confirmed');
            assert.ok((await offeredTo(order._id)).includes(String(bike._id)));
            assert.equal((await doc(order._id)).bulk.noRiderSince, null);
        });

        test('no rider on an allowed vehicle: nobody is offered it, and the order says so (once) for the admin to find', async () => {
            await QCDeliveryPartner.updateOne({ _id: auto._id }, { isOnline: false });
            const { order } = await placed('cash', 14);
            await status(order._id, 'confirmed');
            assert.deepEqual(await offeredTo(order._id), []);
            const first = (await doc(order._id)).bulk.noRiderSince;
            assert.ok(first, 'noRiderSince is set');
            // The dispatch sweep looks again every minute; the time of the FIRST failure is kept.
            const { createDispatchService } = await import('../src/verticals/quickCommerce/domains/delivery/dispatch.service.js');
            await createDispatchService({}).sweep();
            assert.equal(String((await doc(order._id)).bulk.noRiderSince), String(first));
        });

        test('when an auto rider comes online the next sweep offers it and clears the flag', async () => {
            await QCDeliveryPartner.updateOne({ _id: auto._id }, { isOnline: false });
            const { order } = await placed('cash', 14);
            await status(order._id, 'confirmed');
            assert.ok((await doc(order._id)).bulk.noRiderSince);
            await QCDeliveryPartner.updateOne({ _id: auto._id }, { isOnline: true });
            const { createDispatchService } = await import('../src/verticals/quickCommerce/domains/delivery/dispatch.service.js');
            await createDispatchService({}).sweep();
            assert.deepEqual(await offeredTo(order._id), [String(auto._id)]);
            assert.equal((await doc(order._id)).bulk.noRiderSince, null);
        });

    });

    describe('the store never answers', () => {
        const ago = (ms) => new Date(Date.now() - ms);

        test('past its deadline the sweep cancels it, records a timeout, restocks and refunds', async () => {
            await fund(5000);
            const { order } = await placed('wallet', 14);
            await setRaw(order._id, { 'bulk.approvalDeadline': ago(60_000) });
            const n = await sweep();
            assert.equal(n, 1);
            const d = await doc(order._id);
            assert.deepEqual([d.orderStatus, d.bulk.approvalStatus], ['cancelled_by_admin', 'timeout']);
            assert.match(d.cancellationReason, /did not approve the bulk order in time/);
            assert.equal(await stock(), 100);
            assert.equal(await balance(), 5000);
        });

        test('inside its deadline it survives the sweep even when it is older than the ordinary 15-minute wait', async () => {
            const { order } = await placed('cash', 14);
            await setRaw(order._id, { createdAt: ago(3600_000) }); // placed an hour ago, deadline still ahead
            assert.equal(await sweep(), 0);
            assert.equal((await doc(order._id)).orderStatus, 'created');
        });

        test('an ordinary unanswered order is still swept on the ordinary wait, next to a bulk one', async () => {
            const bulk = await placed('cash', 14);
            const normal = await placed('cash', 2);
            await setRaw(normal.order._id, { createdAt: ago(3600_000) });
            assert.equal(await sweep(), 1);
            assert.equal((await doc(normal.order._id)).orderStatus, 'cancelled_by_admin');
            assert.equal((await doc(bulk.order._id)).orderStatus, 'created');
        });

        test('a late approval after the timeout is refused and the order stays cancelled', async () => {
            const { order } = await placed('cash', 14);
            await setRaw(order._id, { 'bulk.approvalDeadline': ago(60_000) });
            await sweep();
            const late = await status(order._id, 'preparing');
            assert.equal(late.status, 409, JSON.stringify(late.body));
            const d = await doc(order._id);
            assert.deepEqual([d.orderStatus, d.bulk.approvalStatus], ['cancelled_by_admin', 'timeout']);
        });

        test('running the sweep twice cancels, restocks and refunds once', async () => {
            await fund(5000);
            const { order } = await placed('wallet', 14);
            await setRaw(order._id, { 'bulk.approvalDeadline': ago(60_000) });
            assert.equal(await sweep(), 1);
            assert.equal(await sweep(), 0);
            assert.equal(await stock(), 100);
            assert.equal(await balance(), 5000);
        });

        test('approval wins a race with the sweep: an approved order is never timed out', async () => {
            const { order } = await placed('cash', 14);
            await status(order._id, 'confirmed');
            await setRaw(order._id, { 'bulk.approvalDeadline': ago(60_000) });
            assert.equal(await sweep(), 0);
            assert.equal((await doc(order._id)).orderStatus, 'confirmed');
        });
    });

    describe('online payment', () => {
        test('the approval clock starts when the order is paid, not when it was placed', async () => {
            const r = await place('razorpay', 14);
            assert.equal(r.status, 201, JSON.stringify(r.body));
            const { order, razorpay } = r.body.data;
            let d = await doc(order._id);
            assert.deepEqual([d.orderStatus, d.bulk.approvalStatus, d.bulk.approvalDeadline], ['pending_payment', 'pending', null]);
            gw.capture(razorpay.orderId, 'pay_1', order.pricing.total);
            const before = Date.now();
            const v = await call('POST', '/orders/verify-payment', { body: { orderId: order._id, razorpayOrderId: razorpay.orderId, razorpayPaymentId: 'pay_1', razorpaySignature: `sig:${razorpay.orderId}:pay_1` } });
            assert.equal(v.status, 200, JSON.stringify(v.body));
            d = await doc(order._id);
            assert.equal(d.orderStatus, 'created');
            const mins = (new Date(d.bulk.approvalDeadline).getTime() - before) / 60_000;
            assert.ok(mins > 9.9 && mins < 10.1, `deadline is about 10 minutes after payment, got ${mins}`);
        });

        test('an unpaid bulk online order is cancelled by the unpaid sweep, not recorded as a store timeout', async () => {
            const { order } = (await place('razorpay', 14)).body.data;
            await setRaw(order._id, { createdAt: new Date(Date.now() - 2 * 3600_000) });
            assert.equal(await sweep(), 1);
            const d = await doc(order._id);
            assert.equal(d.orderStatus, 'cancelled_by_admin');
            assert.notEqual(d.bulk.approvalStatus, 'timeout');
            assert.equal(await stock(), 100);
        });
    });

    test('the customer and the store both see it is a bulk order and where the approval stands', async () => {
        const { order } = await placed('cash', 14);
        const mine = await call('GET', `/orders/${order._id}`);
        assert.equal(mine.body.data.order.orderType, 'bulk');
        assert.equal(mine.body.data.order.bulk.approvalStatus, 'pending');
        const theirs = await call('GET', `/restaurant/orders/${order._id}`, { auth: sToken });
        assert.equal(theirs.status, 200, JSON.stringify(theirs.body));
        const o = theirs.body.data.order || theirs.body.data;
        assert.equal(o.orderType, 'bulk');
        assert.equal(o.bulk.approvalStatus, 'pending');
    });
});
