import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startAdminApp } from '../helpers/qcAdminHarness.js';
import { makeRestaurant } from '../helpers/qcFactories.js';
import { AuditLog } from '../../src/core/audit/audit.js';
import { LedgerEntry } from '../../src/core/ledger/ledger.js';
import { QCOrder } from '../../src/verticals/quickCommerce/domains/orders/order.model.js';
import { Customer } from '../../src/core/customers/customer.model.js';
import { CustomerWallet } from '../../src/core/wallet/wallet.model.js';
import { walletBalance, setWalletBalance } from '../helpers/wallet.js';
import { IdempotencyKey } from '../../src/core/idempotency/idempotency.js';
import { QCDeliveryPartner } from '../../src/verticals/quickCommerce/domains/delivery/deliveryPartner.model.js';
import { QCZone } from '../../src/verticals/quickCommerce/domains/admin/pricingConfig.models.js';

const sq = (a, b, c, d) => [{ latitude: a, longitude: c }, { latitude: a, longitude: d }, { latitude: b, longitude: d }, { latitude: b, longitude: c }];

const makeGateway = () => {
    const g = {
        refunds: [], failRefund: false,
        isConfigured: async () => true,
        refund: async (paymentId, rupees) => {
            if (g.failRefund) return { success: false, error: 'declined', status: 'failed' };
            g.refunds.push({ paymentId, rupees });
            return { success: true, refundId: `rfnd_${g.refunds.length}`, status: 'processed' };
        },
    };
    return g;
};

describe('admin orders: list, status, cancel, refund (integer paise), riders, export (real app, fake gateway)', () => {
    let app; let sa; let gw; let user; let restaurant; let zone; let seq = 0;
    before(async () => {
        gw = makeGateway();
        app = await startAdminApp({ gateway: gw });
        await QCOrder.init(); await LedgerEntry.init(); await CustomerWallet.init(); await IdempotencyKey.init();
    }, { timeout: 180000 });
    after(async () => { await app?.stop(); });
    beforeEach(async () => {
        await app.db.clear(); gw.refunds.length = 0; gw.failRefund = false;
        sa = await app.superAdmin();
        zone = await QCZone.create({ name: 'Z', coordinates: sq(22.6, 22.8, 75.7, 75.9) });
        user = await Customer.create({ phone: '9400000201', name: 'Asha' });
        restaurant = await makeRestaurant({ zoneId: zone._id });
    });
    const call = (method, path, body, over = {}) => app.call(method, `/qc/admin${path}`, { token: (over.as || sa).token, body, headers: over.headers });

    const makeOrder = async ({ total = 500, method = 'razorpay', status = 'created', pay = 'paid', zoneId = zone._id, restaurantId = restaurant._id, extra = {} } = {}) => {
        seq += 1;
        return QCOrder.create({
            userId: user._id, restaurantId, zoneId, customerName: 'Asha', customerPhone: '9400000201',
            items: [{ itemId: 'i1', name: 'Biryani', price: total, quantity: 1 }],
            deliveryAddress: { street: '12 MG Road', city: 'Indore', state: 'MP' },
            pricing: { subtotal: total, total },
            payment: { method, status: pay, razorpay: method === 'razorpay' ? { orderId: `o${seq}`, paymentId: `pay_${seq}`, signature: 'SECRET-SIG' } : undefined },
            orderStatus: status, deliveryOtp: '4821', ...extra,
        });
    };
    const refunded = async (id) => (await QCOrder.findById(id).lean()).payment.refund?.amount || 0;
    const refundLegs = (id) => LedgerEntry.find({ orderId: id, kind: 'order.refund' }).lean();

    describe('list and detail', () => {
        test('tabs, search, pagination bounds, hidden unpaid orders, and no handover code or signature', async () => {
            const a = await makeOrder({ status: 'created' });
            await makeOrder({ status: 'preparing' }); await makeOrder({ status: 'delivered' }); await makeOrder({ status: 'cancelled_by_user' });
            await makeOrder({ status: 'pending_payment', pay: 'created' });
            const all = await call('GET', '/orders');
            assert.equal(all.status, 200);
            assert.equal(all.body.data.orders.length, 4); // the unpaid online order is not live
            assert.ok(!/4821|SECRET-SIG|deliveryOtp/.test(all.text));
            assert.equal((await call('GET', '/orders?status=pending')).body.data.orders.length, 1);
            assert.equal((await call('GET', '/orders?status=processing')).body.data.orders.length, 1);
            assert.equal((await call('GET', '/orders?status=canceled')).body.data.orders.length, 1);
            assert.equal((await call('GET', '/orders?status=payment-failed')).status, 200);
            // the Scheduled tab lists only live orders booked for later, not every order
            assert.equal((await call('GET', '/orders?status=scheduled')).body.data.orders.length, 0);
            const later = await makeOrder({ status: 'created', extra: { scheduledAt: new Date(Date.now() + 3600_000) } });
            const past = await makeOrder({ status: 'delivered', extra: { scheduledAt: new Date(Date.now() - 3600_000) } });
            assert.deepEqual((await call('GET', '/orders?status=scheduled')).body.data.orders.map((o) => o.id), [String(later._id)]);
            await QCOrder.deleteMany({ _id: { $in: [later._id, past._id] } });
            assert.equal((await call('GET', `/orders?search=${a.order_id}`)).body.data.orders.length, 1);
            assert.equal((await call('GET', '/orders?search=.*')).body.data.orders.length, 0);
            assert.equal((await call('GET', '/orders?status[$ne]=delivered')).body.data.orders.length, 4);
            const big = await call('GET', '/orders?limit=100000&page=0');
            assert.equal(big.body.data.limit, 100); assert.equal(big.body.data.page, 1);
            assert.equal((await call('GET', '/orders?limit=2&page=2')).body.data.orders.length, 2);
            const d = await call('GET', `/orders/${a._id}`);
            assert.equal(d.body.data.order.userId.name, 'Asha');
            assert.ok(!/4821|SECRET-SIG/.test(d.text));
            assert.equal((await call('GET', '/orders/not-an-id')).status, 400);
            assert.equal((await call('GET', '/orders/665f1f77bcf86cd799439011')).status, 404);
        });

        test('a zone-limited admin cannot see or act on another zone\'s orders', async () => {
            const other = await QCZone.create({ name: 'Other', coordinates: sq(30, 31, 70, 71) });
            const mine = await makeOrder(); const theirs = await makeOrder({ zoneId: other._id });
            const sub = await app.makeAdmin({ permissions: ['orders.write'], foodZoneIds: [zone._id] });
            const list = await call('GET', '/orders', undefined, { as: sub });
            assert.deepEqual(list.body.data.orders.map((o) => o.id), [String(mine._id)]);
            assert.equal((await call('GET', `/orders/${theirs._id}`, undefined, { as: sub })).status, 404);
            assert.equal((await call('POST', `/orders/${theirs._id}/cancel`, { reason: 'test cancel' }, { as: sub })).status, 404);
            assert.equal((await call('PATCH', `/orders/${theirs._id}/status`, { orderStatus: 'confirmed' }, { as: sub })).status, 404);
        });

        test('orders cannot be deleted', async () => {
            const o = await makeOrder();
            assert.equal((await call('DELETE', `/orders/${o._id}`)).status, 409);
            assert.equal(await QCOrder.countDocuments({ _id: o._id }), 1);
        });
    });

    describe('status and cancel', () => {
        test('only table-allowed moves: accept works twice as one move; delivered/picked_up are refused; unknown status is 400', async () => {
            const o = await makeOrder({ status: 'created' });
            assert.equal((await call('PATCH', `/orders/${o._id}/status`, { orderStatus: 'delivered' })).status, 403);
            assert.equal((await call('PATCH', `/orders/${o._id}/status`, { orderStatus: 'picked_up' })).status, 403);
            assert.equal((await call('PATCH', `/orders/${o._id}/status`, { orderStatus: 'banana' })).status, 400);
            assert.equal((await call('PATCH', `/orders/${o._id}/status`, { orderStatus: { $gt: '' } })).status, 400);
            const [a, b] = await Promise.all([call('PATCH', `/orders/${o._id}/status`, { orderStatus: 'confirmed' }), call('PATCH', `/orders/${o._id}/status`, { orderStatus: 'confirmed' })]);
            assert.equal(a.status, 200); assert.equal(b.status, 200);
            assert.equal([a, b].filter((x) => x.body.data.changed).length, 1);
            assert.equal(await AuditLog.countDocuments({ action: 'order.set_status' }), 1);
        });

        test('cancelling a wallet-paid order refunds it in full exactly once, however many clicks', async () => {
            await setWalletBalance(user._id, 0);
            const o = await makeOrder({ method: 'wallet', total: 300, status: 'confirmed' });
            assert.equal((await call('POST', `/orders/${o._id}/cancel`, {})).status, 400); // a reason is required
            const rs = await Promise.all([1, 2, 3].map(() => call('POST', `/orders/${o._id}/cancel`, { reason: 'Restaurant closed' })));
            assert.ok(rs.every((r) => r.status === 200), JSON.stringify(rs.map((r) => r.status)));
            assert.equal(rs.filter((r) => r.body.data.changed).length, 1);
            assert.equal((await walletBalance(user._id)), 300);
            const legs = await refundLegs(o._id);
            assert.equal(legs.length, 2);
            assert.equal(legs.reduce((a, l) => a + (l.direction === 'debit' ? l.amountPaise : -l.amountPaise), 0), 0);
            assert.equal((await QCOrder.findById(o._id)).orderStatus, 'cancelled_by_admin');
            assert.equal(await AuditLog.countDocuments({ action: 'order.cancel' }), 1);
            // later requests are still answered, without a second refund
            assert.equal((await call('POST', `/orders/${o._id}/cancel`, { reason: 'again please' })).body.data.changed, false);
            assert.equal((await walletBalance(user._id)), 300);
        });

        test('rejecting an order from the status endpoint cancels and refunds the same way', async () => {
            const o = await makeOrder({ total: 250, status: 'created' });
            const r = await call('PATCH', `/orders/${o._id}/status`, { orderStatus: 'cancelled_by_restaurant', note: 'Out of stock' });
            assert.equal(r.status, 200, r.text);
            assert.deepEqual(gw.refunds, [{ paymentId: `pay_${seq}`, rupees: 250 }]);
        });

        test('delivered or already-collected orders cannot be cancelled', async () => {
            const d = await makeOrder({ status: 'delivered' }); const p = await makeOrder({ status: 'picked_up' });
            assert.equal((await call('POST', `/orders/${d._id}/cancel`, { reason: 'too late' })).status, 409);
            assert.equal((await call('POST', `/orders/${p._id}/cancel`, { reason: 'too late' })).status, 409);
            assert.equal(gw.refunds.length, 0);
        });
    });

    describe('refunds (rupees in, whole paise inside)', () => {
        const refund = (id, body, headers) => call('POST', `/orders/${id}/refund`, body, { headers });

        test('partial then final refund: exact paise, balanced ledger, gateway called with the amount, then nothing left', async () => {
            const o = await makeOrder({ total: 899.99, status: 'delivered' });
            const r1 = await refund(o._id, { amount: 100.5, reason: 'Cold food' });
            assert.equal(r1.status, 200, r1.text);
            assert.equal(r1.body.data.refund.amountPaise, 10050);
            assert.equal(await refunded(o._id), 100.5);
            const r2 = await refund(o._id, { amount: 799.49, reason: 'Rest of it' });
            assert.equal(r2.status, 200, r2.text);
            const stored = await QCOrder.findById(o._id).lean();
            assert.equal(stored.payment.status, 'refunded');
            assert.equal(stored.payment.refund.amount, 899.99);
            assert.deepEqual(gw.refunds.map((x) => x.rupees), [100.5, 799.49]);
            const legs = await refundLegs(o._id);
            assert.equal(legs.reduce((a, l) => a + (l.direction === 'debit' ? l.amountPaise : 0), 0), 89999);
            assert.equal(legs.reduce((a, l) => a + (l.direction === 'credit' ? l.amountPaise : 0), 0), 89999);
            assert.ok(legs.every((l) => Number.isSafeInteger(l.amountPaise)));
            const again = await refund(o._id, { amount: 0.01, reason: 'One more' });
            assert.equal(again.status, 409);
            assert.equal(again.body.code ?? again.body.error?.code ?? 'ALREADY_REFUNDED', 'ALREADY_REFUNDED');
            assert.equal(await AuditLog.countDocuments({ action: 'order.refund' }), 2);
        });

        test('no amount means everything still left to refund (the panel Refund button sends none)', async () => {
            const o = await makeOrder({ total: 640, status: 'delivered' });
            const part = await refund(o._id, { amount: 140, reason: 'Late' });
            assert.equal(part.status, 200, part.text);
            const rest = await refund(o._id, { reason: 'Refunded by admin' });
            assert.equal(rest.status, 200, rest.text);
            assert.equal(rest.body.data.refund.amountPaise, 50000);
            assert.equal(await refunded(o._id), 640);
            assert.equal((await refund(o._id, { reason: 'Again please' })).status, 409);
        });

        test('over-refund, nonsense amounts and missing reasons are refused and move no money', async () => {
            const o = await makeOrder({ total: 500, status: 'delivered' });
            for (const amount of [501, 0, -5, 'abc', null, 1e12, 0.001, NaN, Infinity, '1e3', [100], { $gt: 1 }]) {
                const r = await refund(o._id, { amount, reason: 'Because of the issue' });
                assert.equal(r.status, 400, `amount ${JSON.stringify(amount)} gave ${r.status}`);
            }
            assert.equal((await refund(o._id, { amount: 10 })).status, 400);
            assert.equal(gw.refunds.length, 0);
            assert.equal(await refunded(o._id), 0);
            assert.equal(await LedgerEntry.countDocuments({ kind: 'order.refund' }), 0);
        });

        test('two refunds at once cannot exceed what was paid', async () => {
            const o = await makeOrder({ total: 500, status: 'delivered' });
            const rs = await Promise.all([refund(o._id, { amount: 300, reason: 'Race one' }), refund(o._id, { amount: 300, reason: 'Race two' })]);
            assert.equal(rs.filter((r) => r.status === 200).length, 1, JSON.stringify(rs.map((r) => r.status)));
            assert.equal(await refunded(o._id), 300);
            assert.equal(gw.refunds.length, 1);
        });

        test('a retried request with the same Idempotency-Key replays instead of refunding again', async () => {
            const o = await makeOrder({ total: 500, status: 'delivered' });
            const h = { 'idempotency-key': 'refund-abc-1' };
            const a = await refund(o._id, { amount: 100, reason: 'Missing item' }, h);
            const b = await refund(o._id, { amount: 100, reason: 'Missing item' }, h);
            assert.equal(a.status, 200); assert.equal(b.status, 200);
            assert.equal(gw.refunds.length, 1);
            assert.equal(await refunded(o._id), 100);
            const c = await refund(o._id, { amount: 200, reason: 'Missing item' }, h);
            assert.equal(c.status, 422); // same key, different body: a client bug, not a retry
        });

        test('unpaid and cash-on-delivery-pending orders have nothing to refund; a declined refund changes nothing', async () => {
            const cod = await makeOrder({ method: 'cash', pay: 'cod_pending', status: 'confirmed' });
            assert.equal((await refund(cod._id, { amount: 50, reason: 'Nothing paid' })).status, 409);
            const o = await makeOrder({ total: 400, status: 'delivered' });
            gw.failRefund = true;
            const r = await refund(o._id, { amount: 100, reason: 'Gateway will refuse' });
            assert.equal(r.status, 409);
            assert.equal(await refunded(o._id), 0);
            gw.failRefund = false;
            assert.equal((await refund(o._id, { amount: 100, reason: 'Try again later' })).status, 200);
            assert.equal(await refunded(o._id), 100);
        });

        test('a wallet-paid order is refunded to the wallet, not the gateway', async () => {
            await setWalletBalance(user._id, 0);
            const o = await makeOrder({ method: 'wallet', total: 120, status: 'delivered' });
            assert.equal((await refund(o._id, { amount: 45.5, reason: 'Late delivery' })).status, 200);
            assert.equal((await walletBalance(user._id)), 45.5);
            assert.equal(gw.refunds.length, 0);
        });
    });

    describe('riders and export', () => {
        const rider = (over = {}) => QCDeliveryPartner.create({ phone: `95${Math.floor(Math.random() * 1e8)}`.slice(0, 10), name: 'Raj', status: 'approved', ...over });

        test('assign, reassign, busy rider needs force, only approved riders, and nothing after pickup', async () => {
            const o = await makeOrder({ status: 'confirmed', method: 'cash', pay: 'cod_pending' });
            const r1 = await rider(); const r2 = await rider({ name: 'Sam' }); const pending = await rider({ status: 'pending' });
            assert.equal((await call('PATCH', `/orders/${o._id}/assign-rider`, { deliveryPartnerId: String(pending._id) })).status, 400);
            assert.equal((await call('PATCH', `/orders/${o._id}/assign-rider`, { deliveryPartnerId: 'nope' })).status, 400);
            const a = await call('PATCH', `/orders/${o._id}/assign-rider`, { deliveryPartnerId: String(r1._id) });
            assert.equal(a.status, 200, a.text);
            assert.equal(a.body.data.order.dispatch.status, 'accepted');
            assert.equal((await call('PATCH', `/orders/${o._id}/assign-rider`, { deliveryPartnerId: String(r1._id) })).body.data.changed, false);
            // r1 is now busy with o; a second order cannot take them without force
            const o2 = await makeOrder({ status: 'confirmed', method: 'cash', pay: 'cod_pending' });
            assert.equal((await call('PATCH', `/orders/${o2._id}/assign-rider`, { deliveryPartnerId: String(r1._id) })).status, 409);
            assert.equal((await call('PATCH', `/orders/${o2._id}/assign-rider`, { deliveryPartnerId: String(r1._id), force: true })).status, 200);
            const cand = await call('GET', `/orders/${o._id}/rider-candidates`);
            assert.ok(cand.body.data.candidates.find((c) => c.id === String(r1._id)).isBusy);
            // the Assign-rider dialog reads `riders` (not `candidates`): online / on-trip flags, distance from the store, and a total
            const row = cand.body.data.riders.find((c) => c.id === String(r1._id));
            assert.ok(row && row.onTrip === true && typeof row.online === 'boolean' && 'distanceKm' in row && 'rating' in row, JSON.stringify(row));
            assert.equal(cand.body.data.total, cand.body.data.riders.length);
            assert.ok(cand.body.data.riders.every((c, i, all) => i === 0 || (all[i - 1].online >= c.online)), 'online riders come first');
            assert.equal(a.body.data.assignedRider.id, String(r1._id), 'the response names the rider just assigned');
            const full = (await call('GET', `/orders/${o._id}`)).body.data;
            const shown = (full.order || full).dispatch.deliveryPartnerId;
            assert.ok(shown && (shown.name || shown._id || shown.id), `the rider shows on the order view (a wrong model ref left it null): ${JSON.stringify(shown)}`);
            // reassign o to r2
            assert.equal((await call('PATCH', `/orders/${o._id}/assign-rider`, { deliveryPartnerId: String(r2._id) })).status, 200);
            assert.equal((await call('PATCH', `/orders/${o._id}/unassign-rider`, {})).body.data.changed, true);
            assert.equal((await call('PATCH', `/orders/${o._id}/unassign-rider`, {})).body.data.changed, false);
            assert.equal((await QCOrder.findById(o._id)).dispatch.status, 'unassigned');
            const picked = await makeOrder({ status: 'picked_up', method: 'cash', pay: 'cod_pending' });
            assert.equal((await call('PATCH', `/orders/${picked._id}/assign-rider`, { deliveryPartnerId: String(r2._id) })).status, 409);
            assert.equal(await AuditLog.countDocuments({ action: 'order.assign_rider' }), 3);
        });

        test('CSV export: formulas are defused, quotes escaped, the audit trail records it', async () => {
            await makeOrder({ extra: { customerName: '=HYPERLINK("http://evil","x")' } });
            await makeOrder({ extra: { customerName: 'Doe, "John"' } });
            const res = await fetch(`${app.origin}/api/v1/qc/admin/orders/export`, { headers: { authorization: `Bearer ${sa.token}` } });
            const text = await res.text();
            assert.equal(res.status, 200);
            assert.match(res.headers.get('content-type'), /text\/csv/);
            assert.ok(text.split('\n')[0].startsWith('Order ID,'));
            assert.ok(text.includes('\'=HYPERLINK'), 'formula cell must be prefixed');
            assert.ok(text.includes('"Doe, ""John"""'));
            assert.ok(!/(^|,)=HYPERLINK/.test(text));
            assert.equal(await AuditLog.countDocuments({ action: 'order.export' }), 1);
        });
    });
});
