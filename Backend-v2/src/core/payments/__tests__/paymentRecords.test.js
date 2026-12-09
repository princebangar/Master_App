import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { startTestDb } from '../../../../tests/helpers/testDb.js';
import { WebhookEvent, processWebhookOnce, webhookEventId, claimWebhookEvent } from '../webhookEvent.js';
import {
    OrderPayment, recordPaymentCreated, recordGatewayOrder, recordPaymentPaid, recordPaymentFailed, recordRefund, markRefundProcessedByGateway,
} from '../orderPayment.js';
import { createReconciliation, ReconciliationReport } from '../reconciliation.js';

let db;
const id = () => new mongoose.Types.ObjectId();
before(async () => {
    db = await startTestDb();
    await Promise.all([WebhookEvent.syncIndexes(), OrderPayment.syncIndexes(), ReconciliationReport.syncIndexes()]);
});
after(() => db.stop());
beforeEach(() => db.clear());

const captured = (orderId, paymentId, amount) => ({ event: 'payment.captured', payload: { payment: { entity: { id: paymentId, order_id: orderId, amount } } } });
const order = (over = {}) => ({ _id: id(), userId: id(), pricing: { total: 250 }, payment: { method: 'razorpay' }, ...over });

describe('webhook events: once per delivery', () => {
    test('the event id is the gateway header, or a hash of the body when there is none', () => {
        assert.equal(webhookEventId('evt_1', Buffer.from('x')), 'evt_1');
        assert.equal(webhookEventId(['evt_2'], Buffer.from('x')), 'evt_2');
        const a = webhookEventId(undefined, Buffer.from('same'));
        assert.match(a, /^body:[a-f0-9]{64}$/);
        assert.equal(a, webhookEventId('', Buffer.from('same')));
        assert.notEqual(a, webhookEventId(undefined, Buffer.from('other')));
    });

    test('a repeat delivery is acknowledged and does nothing', async () => {
        let runs = 0;
        const handle = async () => { runs += 1; return { handled: true }; };
        const ev = captured('order_1', 'pay_1', 25000);
        assert.deepEqual(await processWebhookOnce('evt_a', ev, handle), { handled: true });
        assert.deepEqual(await processWebhookOnce('evt_a', ev, handle), { handled: false, reason: 'duplicate' });
        assert.equal(runs, 1);
        const row = await WebhookEvent.findOne({ eventId: 'evt_a' }).lean();
        assert.deepEqual([row.status, row.event, row.gatewayOrderId, row.gatewayPaymentId, row.amountPaise], ['processed', 'payment.captured', 'order_1', 'pay_1', 25000]);
    });

    test('twelve copies arriving together run the work once', async () => {
        let runs = 0;
        const handle = async () => { runs += 1; await new Promise((r) => setTimeout(r, 30)); return { handled: true }; };
        const rs = await Promise.all(Array.from({ length: 12 }, () => processWebhookOnce('evt_b', captured('o', 'p', 100), handle)));
        assert.equal(runs, 1);
        assert.equal(rs.filter((r) => r.handled).length, 1);
        assert.equal(await WebhookEvent.countDocuments({}), 1);
    });

    test('an event that failed can be run again by the gateway retry; the error is kept', async () => {
        let attempt = 0;
        const handle = async () => { attempt += 1; if (attempt === 1) throw new Error('db down'); return { handled: true, changed: true }; };
        await assert.rejects(() => processWebhookOnce('evt_c', captured('o', 'p', 100), handle), /db down/);
        const failed = await WebhookEvent.findOne({ eventId: 'evt_c' }).lean();
        assert.deepEqual([failed.status, failed.error], ['failed', 'db down']);
        assert.deepEqual(await processWebhookOnce('evt_c', captured('o', 'p', 100), handle), { handled: true, changed: true });
        const done = await WebhookEvent.findOne({ eventId: 'evt_c' }).lean();
        assert.deepEqual([done.status, done.attempts, done.error], ['processed', 2, '']);
    });

    test('an event nobody handled is recorded as ignored; one stuck as received is taken over only after it goes stale', async () => {
        await processWebhookOnce('evt_d', { event: 'something.else' }, async () => ({ handled: false, reason: 'ignored event' }));
        assert.equal((await WebhookEvent.findOne({ eventId: 'evt_d' }).lean()).status, 'ignored');

        await WebhookEvent.create({ eventId: 'evt_e', status: 'received' });
        assert.equal((await claimWebhookEvent('evt_e', {})).claimed, false, 'still being worked on');
        const later = () => new Date(Date.now() + 10 * 60_000);
        assert.equal((await claimWebhookEvent('evt_e', {}, later)).claimed, true, 'the worker that had it is presumed dead');
    });
});

describe('the payment record of an order', () => {
    test('online order: created pending, gateway order noted, captured once however many times it is reported', async () => {
        const o = order();
        await recordPaymentCreated('food', o);
        await recordGatewayOrder(o._id, 'order_X');
        await Promise.all(Array.from({ length: 6 }, (_, i) => recordPaymentPaid(o._id, { paymentId: 'pay_X', paidPaise: 25000, source: i % 2 ? 'verify' : 'webhook' })));
        const p = await OrderPayment.findOne({ orderId: o._id }).lean();
        assert.deepEqual([p.status, p.amountPaise, p.paidPaise, p.gateway.orderId, p.gateway.paymentId], ['paid', 25000, 25000, 'order_X', 'pay_X']);
        assert.deepEqual(p.history.map((h) => h.kind), ['created', 'gateway_order', 'paid']);
        assert.equal(p.vertical, 'food');
    });

    test('wallet orders are paid from the start; cash waits', async () => {
        const w = order({ payment: { method: 'wallet' } });
        const c = order({ payment: { method: 'cash' } });
        await recordPaymentCreated('quickCommerce', w); await recordPaymentCreated('quickCommerce', c);
        assert.deepEqual([(await OrderPayment.findOne({ orderId: w._id }).lean()).status, (await OrderPayment.findOne({ orderId: w._id }).lean()).paidPaise], ['paid', 25000]);
        assert.equal((await OrderPayment.findOne({ orderId: c._id }).lean()).status, 'cod_pending');
        // a cash order later paid by QR becomes a paid razorpay_qr payment
        await recordPaymentPaid(c._id, { paymentId: 'pay_qr', paidPaise: 25000, source: 'webhook', method: 'razorpay_qr' });
        const after = await OrderPayment.findOne({ orderId: c._id }).lean();
        assert.deepEqual([after.status, after.method], ['paid', 'razorpay_qr']);
    });

    test('one gateway payment can pay for only one order', async () => {
        const a = order(); const b = order();
        await recordPaymentCreated('food', a); await recordPaymentCreated('food', b);
        await recordPaymentPaid(a._id, { paymentId: 'pay_same', paidPaise: 25000, source: 'verify' });
        await recordPaymentPaid(b._id, { paymentId: 'pay_same', paidPaise: 25000, source: 'verify' }); // refused by the unique index, logged, not thrown
        assert.equal((await OrderPayment.findOne({ orderId: b._id }).lean()).status, 'pending');
    });

    test('an attempt that failed can still be paid by a later one (late payment); a paid order is never walked back', async () => {
        const o = order();
        await recordPaymentCreated('food', o);
        await recordPaymentFailed(o._id, { source: 'webhook' });
        assert.equal((await OrderPayment.findOne({ orderId: o._id }).lean()).status, 'failed');
        await recordPaymentPaid(o._id, { paymentId: 'pay_late', paidPaise: 25000, source: 'webhook', late: true });
        assert.equal((await OrderPayment.findOne({ orderId: o._id }).lean()).status, 'paid');
        await recordPaymentFailed(o._id, { source: 'webhook' });
        assert.equal((await OrderPayment.findOne({ orderId: o._id }).lean()).status, 'paid');
    });

    test('refunds: each has its own key, partial then full, a failed one does not count, a replay adds nothing', async () => {
        const o = order();
        await recordPaymentCreated('food', o);
        await recordPaymentPaid(o._id, { paymentId: 'pay_R', paidPaise: 25000, source: 'verify' });
        await recordRefund(o._id, { key: 'refund:1', amountPaise: 10000, status: 'processed', gatewayRefundId: 'rfnd_1' });
        await recordRefund(o._id, { key: 'refund:1', amountPaise: 10000, status: 'processed', gatewayRefundId: 'rfnd_1' });
        let p = await OrderPayment.findOne({ orderId: o._id }).lean();
        assert.deepEqual([p.status, p.refundedPaise, p.refunds.length], ['partially_refunded', 10000, 1]);

        await recordRefund(o._id, { key: 'refund:2', amountPaise: 15000, status: 'failed', reason: 'gateway error' });
        p = await OrderPayment.findOne({ orderId: o._id }).lean();
        assert.deepEqual([p.status, p.refundedPaise, p.refunds.length], ['partially_refunded', 10000, 2], 'a failed refund moves no money');

        await recordRefund(o._id, { key: 'refund:2', amountPaise: 15000, status: 'processed', gatewayRefundId: 'rfnd_2' }); // the retry succeeds
        p = await OrderPayment.findOne({ orderId: o._id }).lean();
        assert.deepEqual([p.status, p.refundedPaise, p.refunds.length], ['refunded', 25000, 2]);
    });

    test('the gateway confirming a refund later settles the one we had as pending', async () => {
        const o = order();
        await recordPaymentCreated('food', o);
        await recordPaymentPaid(o._id, { paymentId: 'pay_W', paidPaise: 25000, source: 'verify' });
        await recordRefund(o._id, { key: 'refund:1', amountPaise: 25000, status: 'pending' });
        assert.equal((await OrderPayment.findOne({ orderId: o._id }).lean()).status, 'paid');
        await markRefundProcessedByGateway('pay_W', 'rfnd_9');
        const p = await OrderPayment.findOne({ orderId: o._id }).lean();
        assert.deepEqual([p.status, p.refunds[0].status, p.refunds[0].gatewayRefundId], ['refunded', 'processed', 'rfnd_9']);
    });

    test('recording never throws into the order flow', async () => {
        await assert.doesNotReject(() => recordPaymentPaid('not-an-id', { paymentId: 'x', paidPaise: 1, source: 'verify' }));
        await assert.doesNotReject(() => recordRefund('not-an-id', { key: 'k', amountPaise: 1 }));
    });
});

describe('reconciliation', () => {
    // A stand-in for the order model: the sweep only reads, through find().select().sort().limit().lean().
    const fakeOrders = (rows) => ({ find: (q) => { const chain = { select: () => chain, sort: () => chain, limit: () => chain, lean: async () => rows.filter((r) => (q['payment.method'] ? true : true) && matches(r, q)) }; return chain; } });
    const matches = (r, q) => {
        if (q['payment.status']?.$in) return q['payment.status'].$in.includes(r.payment.status);
        return true;
    };
    const gatewayWith = (byOrder) => ({ isConfigured: async () => true, fetchOrderPayments: async (oid) => { if (byOrder[oid] instanceof Error) throw byOrder[oid]; return byOrder[oid] || []; } });

    test('an unpaid order the gateway actually captured is marked paid, once; an uncaptured one is left alone; a wrong amount is reported, not guessed', async () => {
        const paid = order({ payment: { method: 'razorpay', status: 'created', razorpay: { orderId: 'order_P' } } });
        const open = order({ payment: { method: 'razorpay', status: 'created', razorpay: { orderId: 'order_O' } } });
        const odd = order({ payment: { method: 'razorpay', status: 'created', razorpay: { orderId: 'order_M' } } });
        const calls = [];
        const lifecycle = { markPaid: async (orderId, args) => { calls.push([String(orderId), args.paymentId, args.source]); return String(orderId) === String(odd._id) ? { changed: false, mismatch: 'amount_differs' } : { changed: true }; } };
        const gateway = gatewayWith({
            order_P: [{ id: 'pay_P', status: 'captured', amount: 25000 }],
            order_O: [{ id: 'pay_O', status: 'failed', amount: 25000 }],
            order_M: [{ id: 'pay_M', status: 'captured', amount: 99 }],
        });
        const rec = createReconciliation({ vertical: 'food', Order: fakeOrders([paid, open, odd]), lifecycle, gateway });
        const report = await rec.sweep();
        assert.deepEqual(calls.map((c) => c[2]), ['reconciliation', 'reconciliation']);
        assert.deepEqual([report.checked, report.recovered, report.mismatches.length], [3, 1, 1]);
        assert.equal(report.mismatches[0].paymentId, 'pay_M');
        assert.equal(await ReconciliationReport.countDocuments({ vertical: 'food' }), 1, 'the pass is written down');
    });

    test('a gateway error on one order does not stop the rest, and is reported', async () => {
        const a = order({ payment: { method: 'razorpay', status: 'created', razorpay: { orderId: 'order_A' } } });
        const b = order({ payment: { method: 'razorpay', status: 'created', razorpay: { orderId: 'order_B' } } });
        const lifecycle = { markPaid: async () => ({ changed: true }) };
        const rec = createReconciliation({ vertical: 'food', Order: fakeOrders([a, b]), lifecycle, gateway: gatewayWith({ order_A: new Error('timeout'), order_B: [{ id: 'pay_B', status: 'captured', amount: 25000 }] }) });
        const report = await rec.sweep();
        assert.deepEqual([report.recovered, report.problems.length], [1, 1]);
        assert.match(report.problems[0], /timeout/);
    });

    test('a paid order with no payment record gets one written from the order', async () => {
        const o = order({ payment: { method: 'razorpay', status: 'paid', razorpay: { orderId: 'order_Z', paymentId: 'pay_Z' } } });
        const rec = createReconciliation({ vertical: 'quickCommerce', Order: fakeOrders([o]), lifecycle: { markPaid: async () => ({ changed: false }) }, gateway: { isConfigured: async () => false } });
        const report = await rec.sweep();
        assert.equal(report.repaired, 1);
        const p = await OrderPayment.findOne({ orderId: o._id }).lean();
        assert.deepEqual([p.status, p.vertical, p.gateway.paymentId, p.paidPaise], ['paid', 'quickCommerce', 'pay_Z', 25000]);
        // a second pass has nothing left to repair
        assert.equal((await rec.sweep()).repaired, 0);
    });
});
