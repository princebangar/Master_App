import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startAdminApp } from './helpers/adminHarness.js';
import { makeRestaurant, makeItem } from './helpers/foodFactories.js';
import { signAccessToken } from '../src/core/auth/token.js';
import { Customer } from '../src/core/customers/customer.model.js';
import { CustomerWallet } from '../src/core/wallet/wallet.model.js';
import { walletBalance, setWalletBalance } from './helpers/wallet.js';
import { Wallet, getBalancePaise } from '../src/core/wallet/wallet.js';
import { LedgerEntry } from '../src/core/ledger/ledger.js';
import { AuditLog } from '../src/core/audit/audit.js';
import { IdempotencyKey } from '../src/core/idempotency/idempotency.js';
import { FoodOrder } from '../src/engines/commerce/orders/order.model.js';
import { FoodFeeSettings } from '../src/verticals/food/domains/admin/feeSettings.model.js';
import { FoodZone, FoodDeliveryCommissionRule } from '../src/verticals/food/domains/admin/pricingConfig.models.js';
import { FoodDeliveryPartner } from '../src/verticals/food/domains/delivery/deliveryPartner.model.js';
import { settings } from '../src/core/settings/resolver.js';
import { createOrderLifecycle } from '../src/verticals/food/domains/orders/orderLifecycle.service.js';

const box = (a, b, c, d) => [{ latitude: a, longitude: c }, { latitude: a, longitude: d }, { latitude: b, longitude: d }, { latitude: b, longitude: c }];
const point = (lng, lat) => ({ type: 'Point', coordinates: [lng, lat] });
const paise = (n) => Math.round(n * 100);

/** A fake Razorpay: signatures are "sig:<order>:<payment>"; every refund is remembered. */
const makeGateway = () => {
    const g = {
        orders: 0, refunds: [], payments: new Map(), failRefund: false,
        isConfigured: async () => true,
        createCheckoutOrder: async ({ amountPaise }) => { g.orders += 1; return { key: 'rzp_test_key', orderId: `rzp_order_${g.orders}`, amount: amountPaise, currency: 'INR' }; },
        verifySignature: async (o, p, s) => s === `sig:${o}:${p}`,
        fetchPayment: async (id) => g.payments.get(id),
        refund: async (paymentId, rupees) => {
            if (g.failRefund) return { success: false, error: 'declined', status: 'failed' };
            g.refunds.push({ paymentId, rupees });
            return { success: true, refundId: `rfnd_${g.refunds.length}`, status: 'processed' };
        },
        verifyWebhook: async () => false,
        capture: (orderId, paymentId, rupees) => g.payments.set(paymentId, { id: paymentId, order_id: orderId, status: 'captured', amount: Math.round(rupees * 100) }),
    };
    return g;
};

describe('admin-configurable cancellation and refund policy (real app, real replica set, fake gateway)', () => {
    let app; let gw; let sa; let uid; let token; let zone; let restaurant; let biryani; let rToken; let rider; let seq = 0;

    before(async () => {
        gw = makeGateway();
        app = await startAdminApp({ gateway: gw });
        await Promise.all([Customer.init(), CustomerWallet.init(), LedgerEntry.init(), Wallet.init(), IdempotencyKey.init(), FoodOrder.init(), FoodDeliveryPartner.init()]);
    }, { timeout: 180000 });
    after(async () => { await app?.stop(); });

    beforeEach(async () => {
        await app.db.clear();
        settings.invalidateCache();
        gw.orders = 0; gw.refunds.length = 0; gw.payments.clear(); gw.failRefund = false;
        sa = await app.superAdmin();
        uid = String((await Customer.create({ phone: '9400000001', name: 'Asha' }))._id);
        token = signAccessToken({ userId: uid, role: 'USER' });
        zone = await FoodZone.create({ name: 'Indore', coordinates: box(22.6, 22.85, 75.7, 76.0) });
        restaurant = await makeRestaurant({ location: point(75.86, 22.72), zoneId: zone._id });
        biryani = await makeItem(restaurant._id, { name: 'Chicken Biryani', price: 280 });
        rToken = signAccessToken({ userId: String(restaurant._id), role: 'RESTAURANT' });
        await FoodFeeSettings.create({ platformFee: 10, gstRate: 5, platformFeeGstRate: 18 });
        await FoodDeliveryCommissionRule.create({ name: 'All', minDistance: 0, maxDistance: null, userDeliveryFee: 20, commissionPerKm: 0, basePayout: 15 });
        rider = await FoodDeliveryPartner.create({ phone: '9500000001', name: 'Rider', status: 'approved', isOnline: true, location: point(75.861, 22.72) });
    });

    // ------------------------------------------------------------------------------------------------- helpers
    const F = (method, path, { body, auth = token } = {}) => app.call(method, `/food${path}`, { body, token: auth });
    const ADM = (method, path, body, as = sa) => app.call(method, `/food/admin${path}`, { body, token: as.token });
    const PLATFORM = (method, path, body, as = sa) => app.call(method, `/platform/settings${path}`, { body, token: as.token });
    const cart = (over = {}) => ({
        restaurantId: String(restaurant._id), items: [{ itemId: String(biryani._id), quantity: 1 }],
        address: { street: '12 MG Road', city: 'Indore', state: 'MP', location: point(75.9, 22.75) }, ...over,
    });
    const place = (method, over = {}) => F('POST', '/orders', { body: { ...cart(), paymentMethod: method, note: `n${(seq += 1)}`, ...over } });
    const fund = async (amount) => { await setWalletBalance(uid, amount); };
    const wallet = async () => (await walletBalance(uid));
    const orderDoc = (id) => FoodOrder.findById(id).lean();
    const setStatus = (id, orderStatus, auth = rToken) => F('PATCH', `/restaurant/orders/${id}/status`, { body: { orderStatus }, auth });
    const cancel = (id, over = {}) => F('PATCH', `/orders/${id}/cancel`, { body: { reason: 'changed my mind', ...over } });
    const setPolicy = async (body, as = sa) => { const r = await ADM('PUT', '/order-cancellation', body, as); assert.equal(r.status, 200, r.text); return r.body.data; };
    const walletOrder = async (status) => {
        await fund(2000);
        const o = (await place('wallet')).body.data.order;
        if (status === 'confirmed') await setStatus(o._id, 'confirmed');
        if (status === 'preparing') await setStatus(o._id, 'preparing');
        return o;
    };
    const ago = async (id, { placedMin, acceptedMin }) => {
        const set = {};
        if (placedMin !== undefined) set.createdAt = new Date(Date.now() - placedMin * 60_000);
        if (Object.keys(set).length) await FoodOrder.collection.updateOne({ _id: (await orderDoc(id))._id }, { $set: set });
        if (acceptedMin !== undefined) {
            const o = await orderDoc(id);
            const history = o.statusHistory.map((h) => (h.to === 'confirmed' ? { ...h, at: new Date(Date.now() - acceptedMin * 60_000) } : h));
            await FoodOrder.collection.updateOne({ _id: o._id }, { $set: { statusHistory: history } });
        }
    };
    const food = (o) => paise(o.pricing.subtotal + o.pricing.tax);
    const net = async (account, orderId) => {
        const rows = await LedgerEntry.find({ account, orderId }).lean();
        return rows.reduce((a, r) => a + (r.direction === 'credit' ? r.amountPaise : -r.amountPaise), 0);
    };
    const everyPostingBalances = async (orderId) => {
        const rows = await LedgerEntry.find({ orderId }).lean();
        const byKey = new Map();
        for (const r of rows) byKey.set(r.postingKey, (byKey.get(r.postingKey) || 0) + (r.direction === 'credit' ? r.amountPaise : -r.amountPaise));
        for (const [k, v] of byKey) assert.equal(v, 0, `posting ${k} balances`);
        assert.ok(rows.every((r) => Number.isSafeInteger(r.amountPaise)), 'integer paise');
        return rows;
    };

    // =================================================================================================================
    describe('the admin endpoints', () => {
        test('the page reads the default policy in the shape OrderCancellation.jsx expects', async () => {
            const r = await ADM('GET', '/order-cancellation');
            assert.equal(r.status, 200);
            const d = r.body.data;
            assert.equal(d.allowAfterAccept, true);
            assert.equal(d.stopWhenPreparing, false);
            assert.equal(d.windowMinutes, 5, 'the page shows 5 when there is no limit');
            assert.equal(d.windowUnlimited, true);
            assert.deepEqual(d.overriddenByMaster, []);
            assert.deepEqual(d.inForce, { allowAfterAccept: true, windowMinutes: null, stopWhenPreparing: false });
            assert.equal(d.policy.feeFlat, 0);
            assert.equal(d.policy.restaurantCompensationPercent, 100);
            assert.equal(d.version, 0);
        });

        test('saving the three page fields works exactly as the page sends them; the rest of the policy is kept', async () => {
            await setPolicy({ feeFlat: 12.5, refundDestination: 'wallet' });
            const d = await setPolicy({ allowAfterAccept: true, stopWhenPreparing: true, windowMinutes: 7 });
            assert.equal(d.windowMinutes, 7);
            assert.equal(d.stopWhenPreparing, true);
            assert.equal(d.policy.afterAcceptWindowMinutes, 7);
            assert.equal(d.policy.feeFlat, 12.5, 'kept');
            assert.equal(d.policy.refundDestination, 'wallet', 'kept');
            assert.equal(d.version, 2);
        });

        test('rupees in, integer paise stored, rupees out', async () => {
            const d = await setPolicy({ feeFlat: 19.99, feeCap: 50, feePercent: 2.5 });
            assert.equal(d.policy.feeFlat, 19.99);
            const row = await settings.get('orders.cancellationPolicy');
            assert.equal(row.value.feeFlatPaise, 1999);
            assert.equal(row.value.feeCapPaise, 5000);
            assert.ok(Number.isInteger(row.value.feeFlatPaise));
        });

        test('only authorised admins can read or change it', async () => {
            const none = await app.makeAdmin({ permissions: [] });
            const reader = await app.makeAdmin({ permissions: ['settings.read'] });
            const orders = await app.makeAdmin({ permissions: ['orders.write'] });
            const writer = await app.makeAdmin({ permissions: ['settings.write'] });
            const zoned = await app.makeAdmin({ permissions: ['settings.write'], foodZoneIds: [zone._id] });
            assert.equal((await app.call('GET', '/food/admin/order-cancellation')).status, 401, 'no token');
            assert.equal((await app.call('PUT', '/food/admin/order-cancellation', { body: { feeFlat: 1 }, token: signAccessToken({ userId: uid, role: 'USER' }) })).status, 403, 'a customer token');
            assert.equal((await app.call('PUT', '/food/admin/order-cancellation', { body: { feeFlat: 1 }, token: rToken })).status, 403, 'a restaurant token');
            assert.equal((await ADM('GET', '/order-cancellation', undefined, none)).status, 403);
            assert.equal((await ADM('GET', '/order-cancellation', undefined, reader)).status, 200);
            assert.equal((await ADM('PUT', '/order-cancellation', { feeFlat: 1 }, reader)).status, 403, 'read-only');
            assert.equal((await ADM('PUT', '/order-cancellation', { feeFlat: 1 }, orders)).status, 403, 'a different resource');
            const z = await ADM('PUT', '/order-cancellation', { feeFlat: 1 }, zoned);
            assert.equal(z.status, 403, 'a zone-limited admin cannot change a platform-wide money rule');
            assert.equal((await PLATFORM('PUT', '/orders.cancellationPolicy', { level: 'global', value: { feeFlat: 1 } }, zoned)).status, 403, 'nor through the generic route');
            assert.equal((await PLATFORM('PUT', '/orders.cancelWindowMinutes', { level: 'global', value: 3 }, zoned)).status, 403);
            assert.equal((await ADM('PUT', '/order-cancellation', { feeFlat: 1 }, writer)).status, 200);
            assert.equal((await settings.get('orders.cancellationPolicy')).value.feeFlatPaise, 100);
            assert.equal((await ADM('GET', '/order-cancellation/history', undefined, none)).status, 403);
        });

        test('hostile and nonsense input is refused and changes nothing', async () => {
            const before = (await ADM('GET', '/order-cancellation')).body.data;
            const bad = [
                { feePercent: 101 }, { feePercent: -5 }, { feePercent: 'abc' }, { feeFlat: -1 }, { feeFlat: 1e12 }, { feeFlat: { $gt: 0 } }, { feeFlat: [1] }, { feeFlat: true },
                { restaurantCompensationPercent: 150 }, { windowMinutes: 0 }, { windowMinutes: 999 }, { windowMinutes: 2.5 }, { freeWindowMinutes: -1 },
                { allowAfterAccept: 'maybe' }, { customerCancelStates: ['delivered'] }, { customerCancelStates: ['picked_up', 'created'] }, { customerCancelStates: 'created' },
                { refundDestination: 'bank' }, { compensationBornBy: 'restaurant' }, { riderAssignedDeliveryFee: 'half' },
                { feeFlat: 50, feeCap: 10 }, { feeFlat: 1, feeFlatPaise: 100 }, { unknownField: 1 }, { __proto__: { admin: true }, constructor: 'x' }, { version: 'x' }, {},
            ];
            for (const b of bad) {
                const r = await app.call('PUT', '/food/admin/order-cancellation', { raw: JSON.stringify(b), token: sa.token, headers: {} });
                assert.equal(r.status, 400, `${JSON.stringify(b)} -> ${r.status} ${r.text.slice(0, 120)}`);
            }
            const raw = await app.call('PUT', '/food/admin/order-cancellation', { raw: '{"feeFlat":-1,"__proto__":{"polluted":true}}', token: sa.token });
            assert.equal(raw.status, 400);
            assert.equal(({}).polluted, undefined, 'no prototype pollution');
            assert.equal((await app.call('PUT', '/food/admin/order-cancellation', { raw: '{not json', token: sa.token })).status, 400);
            const after = (await ADM('GET', '/order-cancellation')).body.data;
            assert.deepEqual(after.policy, before.policy);
            assert.equal(after.version, 0, 'a refused save does not bump the version');
        });

        test('every change is versioned and audited with before and after; a stale save is refused', async () => {
            const a = await setPolicy({ feeFlat: 10 });
            const b = await setPolicy({ feeFlat: 20, reason: 'festival season' });
            assert.deepEqual([a.version, b.version], [1, 2]);
            const rows = await AuditLog.find({ action: 'cancellation_policy.update' }).sort({ createdAt: 1 }).lean();
            assert.equal(rows.length, 2);
            assert.equal(rows[1].before.feeFlat, 10);
            assert.equal(rows[1].after.feeFlat, 20);
            assert.equal(rows[1].meta.fromVersion, 1);
            assert.equal(rows[1].meta.toVersion, 2);
            assert.equal(rows[1].meta.reason, 'festival season');
            assert.equal(String(rows[1].actorId), String(sa.admin._id));
            const stale = await ADM('PUT', '/order-cancellation', { feeFlat: 30, version: 1 });
            assert.equal(stale.status, 409);
            assert.equal(stale.body.code ?? stale.body.error?.code ?? 'POLICY_CHANGED', 'POLICY_CHANGED');
            assert.equal((await ADM('GET', '/order-cancellation')).body.data.policy.feeFlat, 20);
            assert.equal((await ADM('PUT', '/order-cancellation', { feeFlat: 30, version: 2 })).status, 200);
            const hist = (await ADM('GET', '/order-cancellation/history')).body.data;
            assert.equal(hist.history.length, 3);
            // two admins saving at the same moment: one wins, the other is told to reload (no lost update)
            const rs = await Promise.all([ADM('PUT', '/order-cancellation', { feeFlat: 41, version: 3 }), ADM('PUT', '/order-cancellation', { feeFlat: 42, version: 3 })]);
            assert.deepEqual(rs.map((r) => r.status).sort(), [200, 409]);
        });

        test('the generic Master route also validates, stamps the version and audits', async () => {
            const bad = await PLATFORM('PUT', '/orders.cancellationPolicy', { level: 'global', value: { feePercent: 500 } });
            assert.equal(bad.status, 400);
            const ok = await PLATFORM('PUT', '/orders.cancellationPolicy', { level: 'global', value: { feeFlat: 5 } });
            assert.equal(ok.status, 200, ok.text);
            assert.equal(ok.body.data.value.version, 1);
            assert.equal(ok.body.data.value.feeFlatPaise, 500);
            assert.ok(await AuditLog.findOne({ action: 'settings.set', entityId: 'orders.cancellationPolicy' }));
            const bump = await PLATFORM('PUT', '/orders.cancellationPolicy', { level: 'global', value: { feeFlat: 6, version: 99 } });
            assert.equal(bump.status, 200);
            assert.equal((await settings.get('orders.cancellationPolicy')).value.version, 2, 'a caller-supplied version is ignored; the store stamps previous + 1');
        });

        test('the Master > Cancellation Policy page: overview, and its keys lay over the policy', async () => {
            let ov = (await PLATFORM('GET', '/cancellation/overview')).body.data.services[0];
            assert.equal(ov.vertical, 'food');
            assert.equal(ov.allowAfterAccept, true);
            assert.equal(Object.values(ov.source).includes('master'), false);
            assert.equal((await PLATFORM('PUT', '/orders.cancelWindowMinutes', { level: 'global', value: 3 })).status, 200);
            assert.equal((await PLATFORM('PUT', '/orders.cancelStopWhenPreparing', { level: 'global', value: true })).status, 200);
            ov = (await PLATFORM('GET', '/cancellation/overview')).body.data.services[0];
            assert.equal(ov.windowMinutes, 3);
            assert.equal(ov.stopWhenPreparing, true);
            assert.equal(ov.source.windowMinutes, 'master');
            const page = (await ADM('GET', '/order-cancellation')).body.data;
            assert.deepEqual(page.overriddenByMaster.sort(), ['afterAcceptWindowMinutes', 'stopWhenPreparing']);
            assert.equal(page.inForce.windowMinutes, 3);
            // and it is enforced on a new order: preparing is closed
            const o = await walletOrder('preparing');
            const c = await cancel(o._id);
            assert.equal(c.status, 409);
            assert.equal(c.body.code ?? c.body.error?.code, 'CANNOT_CANCEL');
            // clearing the Master key hands control back
            assert.equal((await PLATFORM('PUT', '/orders.cancelStopWhenPreparing', { level: 'global', value: null })).status, 200);
            const o2 = await walletOrder('preparing');
            assert.equal((await cancel(o2._id)).status, 200);
        });
    });

    // =================================================================================================================
    describe('the customer sees the cost before confirming', () => {
        test('the quote endpoint and the order detail carry the same figures; ownership is enforced', async () => {
            await setPolicy({ feeFlat: 10, feePercent: 10, feeCap: 30, restaurantCompensationPercent: 50 });
            const o = await walletOrder('preparing');
            const d = await orderDoc(o._id);
            const q = (await F('GET', `/orders/${o._id}/cancel-quote`)).body.data.quote;
            const comp = Math.round(food(d) * 0.5);
            assert.equal(q.allowed, true);
            assert.equal(q.fee, 30, 'flat 10 + 10% of the total, capped at 30');
            assert.equal(q.restaurantCompensation, comp / 100);
            assert.equal(q.refundAmount, (paise(o.pricing.total) - 3000 - comp) / 100);
            assert.equal(q.refundDestination, 'original');
            assert.equal(q.policyVersion, 1);
            const detail = (await F('GET', `/orders/${o._id}`)).body.data.order;
            assert.deepEqual({ ...detail.cancellation, until: null, freeUntil: null }, { ...q, until: null, freeUntil: null }, 'the detail carries the same quote');
            assert.equal(detail.cancellationPolicyVersion, 1);
            assert.equal(detail.cancellationPolicy, undefined, 'the snapshot itself is not sent to the app');
            // what the quote promised is what cancelling does
            const c = await cancel(o._id);
            assert.equal(c.body.data.refund.amount, q.refundAmount);
            assert.equal(c.body.data.charges.fee, 30);
            assert.equal((await F('GET', `/orders/${o._id}`)).body.data.order.cancellationCharges.fee, 30);
            // after the cancel the quote says it is over
            const after = (await F('GET', `/orders/${o._id}/cancel-quote`)).body.data.quote;
            assert.equal(after.allowed, false);
            // someone else's order, and a junk id
            const other = signAccessToken({ userId: String((await Customer.create({ phone: '9400000002', name: 'B' }))._id), role: 'USER' });
            assert.equal((await F('GET', `/orders/${o._id}/cancel-quote`, { auth: other })).status, 404);
            assert.equal((await F('GET', '/orders/not-an-id/cancel-quote')).status, 404);
            assert.equal((await F('GET', `/orders/${o._id}/cancel-quote`, { auth: null })).status, 401);
        });

        test('a refused cancel says why, in the quote and in the 409', async () => {
            await setPolicy({ stopWhenPreparing: true });
            const o = await walletOrder('preparing');
            const q = (await F('GET', `/orders/${o._id}/cancel-quote`)).body.data.quote;
            assert.equal(q.allowed, false);
            assert.match(q.message, /preparing/);
            assert.equal(q.refundAmount, 0);
            const c = await cancel(o._id);
            assert.equal(c.status, 409);
            assert.match(c.body.message, /preparing/);
            assert.equal((await orderDoc(o._id)).orderStatus, 'preparing', 'nothing moved');
            assert.equal(await wallet(), 2000 - o.pricing.total);
        });
    });

    // =================================================================================================================
    describe('what a cancellation costs and where the money goes (wallet, online, cash)', () => {
        test('fee on an accepted order: refund minus fee, fee to the platform once, ledger balanced in paise, escrow back to zero', async () => {
            await setPolicy({ feeFlat: 10, feePercent: 5 });
            const o = await walletOrder('confirmed');
            const c = await cancel(o._id);
            assert.equal(c.status, 200, c.text);
            const fee = 1000 + Math.round(o.pricing.total * 5);
            const total = paise(o.pricing.total);
            assert.equal(c.body.data.refund.amount, (total - fee) / 100);
            assert.equal(await wallet(), 2000 - o.pricing.total + (total - fee) / 100);
            const doc = await orderDoc(o._id);
            assert.equal(doc.cancellationResult.feePaise, fee);
            assert.equal(doc.cancellationResult.refundPaise, total - fee);
            assert.ok(doc.cancellationResult.settledAt);
            assert.equal(await net('platform', o._id), fee);
            assert.equal(await net('escrow', o._id), 0, 'every paisa of the order is accounted for');
            await everyPostingBalances(o._id);
            // a second tap and three at once change nothing
            await Promise.all([cancel(o._id), cancel(o._id), cancel(o._id)]);
            assert.equal(await LedgerEntry.countDocuments({ postingKey: `cancel:${o._id}` }), 2, 'fee posted once (escrow debit + platform credit)');
            assert.equal(await net('platform', o._id), fee);
            assert.equal(await wallet(), 2000 - o.pricing.total + (total - fee) / 100);
            const again = await cancel(o._id);
            assert.equal(again.status, 200);
            assert.match(again.body.message, /already/);
        });

        test('food kept while cooking: the restaurant is compensated once (ledger and wallet), by percent of the food, customer-borne', async () => {
            await setPolicy({ restaurantCompensationPercent: 60 });
            const o = await walletOrder('preparing');
            const d = await orderDoc(o._id);
            const comp = Math.round(food(d) * 0.6);
            const c = await cancel(o._id);
            assert.equal(c.status, 200);
            assert.equal(c.body.data.refund.amount, (paise(o.pricing.total) - comp) / 100);
            assert.equal(await getBalancePaise('RESTAURANT', restaurant._id), comp);
            assert.equal(await net('restaurant', o._id), comp);
            assert.equal(await net('escrow', o._id), 0);
            await cancel(o._id);
            await createOrderLifecycle({ gateway: gw }).finishCancellations({ olderThanMs: 0 });
            await createOrderLifecycle({ gateway: gw }).settleCancellation(o._id);
            assert.equal(await getBalancePaise('RESTAURANT', restaurant._id), comp, 'paid once however often it is settled');
            await everyPostingBalances(o._id);
        });

        test('platform-borne compensation: the customer keeps the money, the platform pays the restaurant', async () => {
            await setPolicy({ restaurantCompensationPercent: 50, compensationBornBy: 'platform' });
            const o = await walletOrder('preparing');
            const comp = Math.round(food(await orderDoc(o._id)) * 0.5);
            const c = await cancel(o._id);
            assert.equal(c.body.data.refund.amount, o.pricing.total, 'full refund');
            assert.equal(await getBalancePaise('RESTAURANT', restaurant._id), comp);
            assert.equal(await net('platform', o._id), -comp, 'the platform is out of pocket');
            assert.equal(await net('escrow', o._id), 0);
            await everyPostingBalances(o._id);
        });

        test('delivery fee once a rider is assigned: refunded by default, kept when the policy says so', async () => {
            const assign = async (o) => FoodOrder.updateOne({ _id: o._id }, { $set: { 'dispatch.deliveryPartnerId': rider._id, 'dispatch.status': 'accepted' } });
            const o1 = await walletOrder('confirmed'); await assign(o1);
            assert.equal((await cancel(o1._id)).body.data.refund.amount, o1.pricing.total, 'default: refunded');
            await setPolicy({ riderAssignedDeliveryFee: 'retain' });
            const o2 = await walletOrder('confirmed');
            const q0 = (await F('GET', `/orders/${o2._id}/cancel-quote`)).body.data.quote;
            assert.equal(q0.deliveryFeeKept, 0, 'no rider yet');
            await assign(o2);
            const q = (await F('GET', `/orders/${o2._id}/cancel-quote`)).body.data.quote;
            assert.equal(q.deliveryFeeKept, o2.pricing.deliveryFee);
            const c = await cancel(o2._id);
            assert.equal(c.body.data.refund.amount, Math.round((paise(o2.pricing.total) - paise(o2.pricing.deliveryFee))) / 100);
            assert.equal(await net('platform', o2._id), paise(o2.pricing.deliveryFee));
            assert.equal(await net('escrow', o2._id), 0);
        });

        test('online order, refund destination wallet: the customer wallet is credited and the gateway is not called', async () => {
            await setPolicy({ refundDestination: 'wallet', feeFlat: 5 });
            const r = (await place('razorpay')).body.data;
            gw.capture(r.razorpay.orderId, 'pay_w', r.order.pricing.total);
            const v = await F('POST', '/orders/verify-payment', { body: { orderId: r.order._id, razorpayOrderId: r.razorpay.orderId, razorpayPaymentId: 'pay_w', razorpaySignature: `sig:${r.razorpay.orderId}:pay_w` } });
            assert.equal(v.status, 200, v.text);
            await setStatus(r.order._id, 'confirmed');
            const q = (await F('GET', `/orders/${r.order._id}/cancel-quote`)).body.data.quote;
            assert.equal(q.refundDestination, 'wallet');
            const c = await cancel(r.order._id);
            assert.equal(c.status, 200, c.text);
            assert.equal(gw.refunds.length, 0, 'nothing went back to the card');
            assert.equal(await wallet(), r.order.pricing.total - 5);
            const credit = (await LedgerEntry.find({ orderId: r.order._id, kind: 'order.refund' }).lean());
            assert.deepEqual(credit.map((e) => e.account).sort(), ['customer', 'escrow']);
            assert.equal(await net('escrow', r.order._id), 0);
        });

        test('online order, original method: the gateway gets exactly the refund, and the fee stays', async () => {
            await setPolicy({ feePercent: 10 });
            const r = (await place('razorpay')).body.data;
            gw.capture(r.razorpay.orderId, 'pay_o', r.order.pricing.total);
            await F('POST', '/orders/verify-payment', { body: { orderId: r.order._id, razorpayOrderId: r.razorpay.orderId, razorpayPaymentId: 'pay_o', razorpaySignature: `sig:${r.razorpay.orderId}:pay_o` } });
            await setStatus(r.order._id, 'confirmed');
            await cancel(r.order._id);
            const fee = Math.round(r.order.pricing.total * 10);
            assert.deepEqual(gw.refunds, [{ paymentId: 'pay_o', rupees: (paise(r.order.pricing.total) - fee) / 100 }]);
            const d = await orderDoc(r.order._id);
            assert.equal(d.payment.refund.amount, (paise(r.order.pricing.total) - fee) / 100);
            assert.equal(await net('platform', r.order._id), fee);
            assert.equal(await net('escrow', r.order._id), 0);
        });

        test('cash on delivery: nothing was paid, so nothing is refunded and no fee is invented; the shortfall is recorded', async () => {
            await setPolicy({ feeFlat: 10, restaurantCompensationPercent: 100 });
            const o = (await place('cash')).body.data.order;
            await setStatus(o._id, 'preparing');
            const q = (await F('GET', `/orders/${o._id}/cancel-quote`)).body.data.quote;
            assert.equal(q.allowed, true);
            assert.equal(q.refundAmount, 0);
            assert.equal(q.paid, 0);
            const c = await cancel(o._id);
            assert.equal(c.status, 200);
            assert.equal(c.body.data.refund, null);
            const d = await orderDoc(o._id);
            assert.ok(d.cancellationResult.uncollectedPaise > 0);
            assert.equal(d.cancellationResult.feePaise, 0);
            assert.equal(await LedgerEntry.countDocuments({ orderId: o._id }), 0, 'no money moved, no ledger rows');
            assert.equal(await getBalancePaise('RESTAURANT', restaurant._id), 0);
        });

        test('a platform-borne compensation on a cash order is still paid to the restaurant by the platform', async () => {
            await setPolicy({ compensationBornBy: 'platform', restaurantCompensationPercent: 100 });
            const o = (await place('cash')).body.data.order;
            await setStatus(o._id, 'preparing');
            const comp = food(await orderDoc(o._id));
            await cancel(o._id);
            assert.equal(await getBalancePaise('RESTAURANT', restaurant._id), comp);
            assert.equal(await net('platform', o._id), -comp);
            await everyPostingBalances(o._id);
        });

        test('restaurant reject, admin cancel and the stale-order sweep always refund in full whatever the policy charges', async () => {
            await setPolicy({ feeFlat: 50, feePercent: 50, restaurantCompensationPercent: 100, riderAssignedDeliveryFee: 'retain', refundDestination: 'wallet' });
            const a = await walletOrder('preparing');
            const rej = await setStatus(a._id, 'cancelled_by_restaurant');
            assert.equal(rej.status, 200);
            const b = (await place('wallet')).body.data.order;
            const adm = await ADM('POST', `/orders/${b._id}/cancel`, { reason: 'customer called support' });
            assert.equal(adm.status, 200, adm.text);
            const c = (await place('wallet')).body.data.order;
            await FoodOrder.collection.updateOne({ _id: (await orderDoc(c._id))._id }, { $set: { createdAt: new Date(Date.now() - 3 * 3600_000) } });
            const swept = await createOrderLifecycle({ gateway: gw }).expireStale();
            assert.equal(swept, 1);
            assert.equal(await wallet(), 2000, 'every rupee is back');
            for (const o of [a, b, c]) {
                const d = await orderDoc(o._id);
                assert.equal(d.cancellationResult.refundPaise, paise(o.pricing.total));
                assert.equal(d.cancellationResult.feePaise + d.cancellationResult.restaurantCompensationPaise, 0);
            }
            assert.equal(await getBalancePaise('RESTAURANT', restaurant._id), 0);
        });
    });

    // =================================================================================================================
    describe('windows and allowed states', () => {
        test('free window after placing: inside it nothing is kept even while cooking; outside it the policy applies', async () => {
            await setPolicy({ freeWindowMinutes: 10, feeFlat: 20 });
            const a = await walletOrder('preparing');
            await ago(a._id, { placedMin: 9.5 });
            const qa = (await F('GET', `/orders/${a._id}/cancel-quote`)).body.data.quote;
            assert.equal(qa.free, true);
            assert.equal(qa.refundAmount, a.pricing.total);
            assert.ok(qa.freeUntil);
            assert.equal((await cancel(a._id)).body.data.refund.amount, a.pricing.total);

            const b = await walletOrder('preparing');
            await ago(b._id, { placedMin: 10.5 });
            const qb = (await F('GET', `/orders/${b._id}/cancel-quote`)).body.data.quote;
            assert.equal(qb.free, false);
            assert.equal(qb.fee, 20);
            assert.ok(qb.restaurantCompensation > 0);
            const cb = await cancel(b._id);
            assert.equal(cb.body.data.charges.fee, 20);
        });

        test('the window after the restaurant accepts: open, then closed with a reason; before acceptance it never applies', async () => {
            await setPolicy({ windowMinutes: 5 });
            const open = await walletOrder('confirmed');
            await ago(open._id, { acceptedMin: 4 });
            const q = (await F('GET', `/orders/${open._id}/cancel-quote`)).body.data.quote;
            assert.equal(q.allowed, true);
            assert.ok(new Date(q.until).getTime() > Date.now(), 'the app gets the deadline for its countdown');
            assert.equal((await cancel(open._id)).status, 200);

            const late = await walletOrder('confirmed');
            await ago(late._id, { acceptedMin: 6 });
            const c = await cancel(late._id);
            assert.equal(c.status, 409);
            assert.equal(c.body.code ?? c.body.error?.code, 'CANCEL_WINDOW_CLOSED');
            assert.equal((await orderDoc(late._id)).orderStatus, 'confirmed');

            const fresh = await walletOrder();
            await ago(fresh._id, { placedMin: 600 });
            assert.equal((await cancel(fresh._id)).status, 200, 'not accepted yet: always cancellable');
        });

        test('allowAfterAccept off, a narrower state list, and an admin who allows a packed order', async () => {
            await setPolicy({ allowAfterAccept: false });
            const a = await walletOrder('confirmed');
            assert.equal((await cancel(a._id)).status, 409);
            const fresh = await walletOrder();
            assert.equal((await cancel(fresh._id)).status, 200, 'before acceptance still fine');
            await setPolicy({ allowAfterAccept: true, customerCancelStates: ['pending_payment', 'created', 'confirmed'] });
            const p = await walletOrder('preparing');
            assert.equal((await cancel(p._id)).status, 409, 'preparing left out');
            assert.equal((await ADM('PUT', '/order-cancellation', { customerCancelStates: ['created', 'ready_for_pickup'] })).status, 400, 'a packed order cannot be made cancellable');
            await setPolicy({ customerCancelStates: ['pending_payment', 'created', 'confirmed', 'preparing'] });
            const packed = await walletOrder('preparing');
            await setStatus(packed._id, 'ready_for_pickup');
            const c = await cancel(packed._id);
            assert.equal(c.status, 409, c.text);
            assert.match(c.body.message, /packed/);
            // the rider has the food: never, whatever the list says
            const out = await walletOrder('preparing');
            await FoodOrder.updateOne({ _id: out._id }, { $set: { orderStatus: 'picked_up' } });
            assert.equal((await cancel(out._id)).status, 409);
        });
    });

    // =================================================================================================================
    describe('policy edited mid-order, and races', () => {
        test('an order keeps the policy it was placed under; later orders get the new one; the old one is never re-read', async () => {
            await setPolicy({ feeFlat: 25 });
            const a = await walletOrder('confirmed');
            await setPolicy({ feeFlat: 0, restaurantCompensationPercent: 0 }); // version 2: no fee
            const b = await walletOrder('confirmed');
            await setPolicy({ feeFlat: 99 }); // version 3
            const da = await orderDoc(a._id); const db = await orderDoc(b._id);
            assert.equal(da.cancellationPolicy.version, 1);
            assert.equal(db.cancellationPolicy.version, 2);
            assert.notEqual(da.cancellationPolicy.hash, db.cancellationPolicy.hash);
            const ca = await cancel(a._id);
            assert.equal(ca.body.data.charges.fee, 25, 'placed under v1: fee 25, not 0 and not 99');
            assert.equal(ca.body.data.charges.policyVersion, 1);
            const cb = await cancel(b._id);
            assert.equal(cb.body.data.charges.fee, 0, 'placed under v2: no fee');
            assert.equal(cb.body.data.refund.amount, b.pricing.total);
            const c = await walletOrder('confirmed');
            assert.equal((await orderDoc(c._id)).cancellationPolicy.version, 3);
            assert.equal((await cancel(c._id)).body.data.charges.fee, 99);
        });

        test('an order from before the policy existed (no snapshot) is judged by the shipped default', async () => {
            await setPolicy({ feeFlat: 77, allowAfterAccept: false });
            const o = await walletOrder('preparing');
            await FoodOrder.collection.updateOne({ _id: (await orderDoc(o._id))._id }, { $unset: { cancellationPolicy: '' } });
            const c = await cancel(o._id);
            assert.equal(c.status, 200, 'default allows cancelling while preparing');
            assert.equal(c.body.data.charges.fee, 0);
            assert.equal(c.body.data.charges.restaurantCompensation, food(await orderDoc(o._id)) / 100);
        });

        test('the customer cancelling as the restaurant accepts: one winner, and the money always matches the status it was decided on', async () => {
            await setPolicy({ restaurantCompensationPercent: 100, feeFlat: 10 });
            const results = [];
            for (let i = 0; i < 6; i += 1) {
                await fund(5000);
                const o = (await place('wallet', { note: `race ${i}` })).body.data.order;
                const [a, b] = await Promise.all([cancel(o._id), setStatus(o._id, 'preparing')]);
                const d = await orderDoc(o._id);
                results.push(d.orderStatus);
                if (d.orderStatus === 'cancelled_by_user') {
                    const r = d.cancellationResult;
                    assert.equal(a.status, 200);
                    assert.ok(['created', 'confirmed', 'preparing'].includes(r.fromStatus), r.fromStatus);
                    // the breakdown is exactly what the policy says for THAT status
                    const comp = r.fromStatus === 'preparing' ? food(d) : 0;
                    const fee = r.fromStatus === 'created' ? 0 : 1000;
                    assert.equal(r.restaurantCompensationPaise, comp, `from ${r.fromStatus}`);
                    assert.equal(r.feePaise, fee, `from ${r.fromStatus}`);
                    assert.equal(r.refundPaise + r.restaurantCompensationPaise + r.feePaise, paise(o.pricing.total));
                    assert.equal(await net('escrow', o._id), 0);
                } else {
                    assert.equal(d.orderStatus, 'preparing');
                    assert.equal(a.status, 409);
                    assert.equal(d.cancellationResult ?? null, null);
                    assert.equal(await LedgerEntry.countDocuments({ orderId: d._id, kind: 'order.refund' }), 0);
                }
                await everyPostingBalances(o._id);
            }
            assert.ok(results.length === 6);
        });

        test('a cancel decided on a stale status is decided again (onlyFrom): fee and food follow the status the order really had', async () => {
            await setPolicy({ restaurantCompensationPercent: 100 });
            const o = await walletOrder('confirmed');
            // The lifecycle reads the order as 'confirmed' (stale), but by the time it writes the kitchen has started cooking.
            const stale = await orderDoc(o._id);
            await setStatus(o._id, 'preparing');
            let served = false;
            const racy = new Proxy(FoodOrder, {
                get(t, prop) {
                    if (prop === 'findOne') return (...args) => (served ? t.findOne(...args) : (served = true, { lean: async () => stale }));
                    const v = t[prop];
                    return typeof v === 'function' ? v.bind(t) : v;
                },
            });
            const r = await createOrderLifecycle({ Order: racy, gateway: gw }).cancelOrder(o._id, { role: 'USER', id: uid, reason: 'x', scope: { userId: stale.userId } });
            assert.equal(r.changed, true);
            assert.equal(r.cancellation.fromStatus, 'preparing', 'decided again on the real status');
            assert.equal(r.cancellation.restaurantCompensationPaise, food(stale));
            assert.equal(await net('escrow', o._id), 0);
        });
    });
});
