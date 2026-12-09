import mongoose from 'mongoose';
import { logger } from '../../platform/logger/logger.js';
import { raiseAlert, resolveAlertByKey, SEVERITY } from './alerts.js';

/**
 * One payment record per order (collection `payment_order_payments`), for food and quick commerce alike.
 *
 * The order keeps its own small `payment` block, which drives the order flow. THIS record is what finance, support and reconciliation
 * read: the gateway ids, what was captured, every refund with its own key, and an append-only history of what happened and who did it.
 * Money amounts are INTEGER PAISE.
 *
 * It is written alongside the order's own updates and never blocks them: a failure here is logged, and the reconciliation sweep
 * (reconciliation.js) repairs a record that fell behind the order. Every history row carries a `ref`, so recording the same thing twice
 * (verify and webhook both reporting one capture) leaves one row.
 */
export const ORDER_PAYMENT_STATUS = Object.freeze({
    PENDING: 'pending', // online payment asked for, not yet captured
    COD: 'cod_pending', // cash on delivery, collected later
    PAID: 'paid',
    FAILED: 'failed',
    PARTIALLY_REFUNDED: 'partially_refunded',
    REFUNDED: 'refunded',
});

const refundSchema = new mongoose.Schema({
    key: { type: String, required: true },
    amountPaise: { type: Number, required: true, min: 1 },
    destination: { type: String, enum: ['source', 'wallet'], default: 'source' },
    status: { type: String, enum: ['pending', 'processed', 'failed'], default: 'pending' },
    gatewayRefundId: { type: String, default: '' },
    reason: { type: String, default: '' },
    at: { type: Date, default: Date.now },
}, { _id: false });

const historySchema = new mongoose.Schema({
    kind: { type: String, required: true }, // created | gateway_order | paid | failed | refund | late_payment
    amountPaise: { type: Number, default: 0 },
    at: { type: Date, default: Date.now },
    ref: { type: String, default: '' }, // dedupe key: gateway payment id, refund key, webhook event id
    source: { type: String, default: '' }, // verify | webhook | reconciliation | system | wallet
    note: { type: String, default: '' },
}, { _id: false });

const schema = new mongoose.Schema(
    {
        orderId: { type: mongoose.Schema.Types.ObjectId, required: true, unique: true },
        vertical: { type: String, enum: ['food', 'quickCommerce'], required: true, index: true },
        userId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
        method: { type: String, enum: ['cash', 'razorpay', 'razorpay_qr', 'wallet'], required: true },
        status: { type: String, enum: Object.values(ORDER_PAYMENT_STATUS), default: ORDER_PAYMENT_STATUS.PENDING, index: true },
        currency: { type: String, default: 'INR' },
        amountPaise: { type: Number, required: true, min: 0 }, // what the order total is
        paidPaise: { type: Number, default: 0, min: 0 }, // what was actually captured
        refundedPaise: { type: Number, default: 0, min: 0 },
        gateway: {
            provider: { type: String, default: '' },
            orderId: { type: String, default: '' },
            paymentId: { type: String, default: '' },
        },
        paidAt: { type: Date, default: null },
        refunds: { type: [refundSchema], default: [] },
        history: { type: [historySchema], default: [] },
    },
    { collection: 'payment_order_payments', timestamps: true },
);
schema.index({ 'gateway.orderId': 1 }, { unique: true, partialFilterExpression: { 'gateway.orderId': { $gt: '' } } });
// One gateway payment pays for ONE order, ever.
schema.index({ 'gateway.paymentId': 1 }, { unique: true, partialFilterExpression: { 'gateway.paymentId': { $gt: '' } } });
schema.index({ status: 1, createdAt: 1 });

export const OrderPayment = mongoose.models.OrderPayment || mongoose.model('OrderPayment', schema);

const oid = (v) => new mongoose.Types.ObjectId(String(v));
const toPaise = (rupees) => Math.round((Number(rupees) + Number.EPSILON) * 100) || 0;

/** Add a history row unless one with this ref and kind is already there. */
const pushHistory = (orderId, row) => OrderPayment.updateOne(
    { orderId: oid(orderId), history: { $not: { $elemMatch: { kind: row.kind, ref: row.ref || '__none__' } } } },
    { $push: { history: { at: new Date(), ...row } } },
);

/** Swallow and log: the order's own update is the one that matters. */
const safely = (what, fn) => fn().catch((err) => { logger.error(`payment record (${what}) failed: ${err.message}`); return null; });

/**
 * The payment of a newly placed order. `order` is the stored order (lean or document).
 * Wallet orders are already paid; cash waits; online waits for the gateway.
 */
export const recordPaymentCreated = (vertical, order) => safely('created', async () => {
    const method = order.payment?.method;
    const total = toPaise(order.pricing?.total);
    const status = method === 'wallet' ? ORDER_PAYMENT_STATUS.PAID : method === 'cash' ? ORDER_PAYMENT_STATUS.COD : ORDER_PAYMENT_STATUS.PENDING;
    const paid = method === 'wallet';
    await OrderPayment.updateOne(
        { orderId: oid(order._id) },
        {
            $setOnInsert: {
                orderId: oid(order._id), vertical, userId: oid(order.userId), method, status, amountPaise: total,
                paidPaise: paid ? total : 0, paidAt: paid ? new Date() : null,
                gateway: { provider: method === 'razorpay' || method === 'razorpay_qr' ? 'razorpay' : '' },
                history: [{ kind: 'created', amountPaise: total, ref: `created:${order._id}`, source: paid ? 'wallet' : 'system', note: method }],
            },
        },
        { upsert: true },
    );
});

/** The gateway order for an online payment exists now (its id is what the webhook will quote). */
export const recordGatewayOrder = (orderId, gatewayOrderId) => safely('gateway order', async () => {
    await OrderPayment.updateOne({ orderId: oid(orderId) }, { $set: { 'gateway.orderId': String(gatewayOrderId) } });
    await pushHistory(orderId, { kind: 'gateway_order', ref: String(gatewayOrderId), source: 'system' });
});

/** The gateway captured the money. Safe to call from verify, the webhook and the sweep: the first one writes, the rest add nothing. */
export const recordPaymentPaid = (orderId, { paymentId = '', paidPaise, source, late = false, method = null }) => safely('paid', async () => {
    const res = await OrderPayment.updateOne(
        { orderId: oid(orderId), status: { $in: [ORDER_PAYMENT_STATUS.PENDING, ORDER_PAYMENT_STATUS.FAILED, ORDER_PAYMENT_STATUS.COD] } },
        { $set: { status: ORDER_PAYMENT_STATUS.PAID, paidPaise: Math.max(0, Math.round(paidPaise) || 0), paidAt: new Date(), ...(paymentId ? { 'gateway.paymentId': String(paymentId) } : {}), ...(method ? { method } : {}) } },
    );
    if (res.modifiedCount) await pushHistory(orderId, { kind: late ? 'late_payment' : 'paid', amountPaise: paidPaise, ref: String(paymentId || `paid:${orderId}`), source });
});

export const recordPaymentFailed = (orderId, { source = 'webhook', note = '' } = {}) => safely('failed', async () => {
    const res = await OrderPayment.updateOne({ orderId: oid(orderId), status: ORDER_PAYMENT_STATUS.PENDING }, { $set: { status: ORDER_PAYMENT_STATUS.FAILED } });
    if (res.modifiedCount) await pushHistory(orderId, { kind: 'failed', ref: `failed:${Date.now()}`, source, note });
});

/**
 * A refund moved. `key` makes the same refund one row however often it is reported; the refunded total only counts PROCESSED rows,
 * so a failed attempt never reduces what the customer can still be given back.
 */
export const recordRefund = (orderId, { key, amountPaise, destination = 'source', status = 'processed', gatewayRefundId = '', reason = '', source = 'system' }) => safely('refund', async () => {
    const _id = oid(orderId);
    const existing = await OrderPayment.findOne({ orderId: _id, 'refunds.key': key }).select('refunds.$').lean();
    if (!existing) {
        await OrderPayment.updateOne({ orderId: _id, 'refunds.key': { $ne: key } }, { $push: { refunds: { key, amountPaise, destination, status, gatewayRefundId, reason, at: new Date() } } });
    } else if (existing.refunds?.[0]?.status !== status || (gatewayRefundId && existing.refunds?.[0]?.gatewayRefundId !== gatewayRefundId)) {
        await OrderPayment.updateOne({ orderId: _id, 'refunds.key': key }, { $set: { 'refunds.$.status': status, ...(gatewayRefundId ? { 'refunds.$.gatewayRefundId': gatewayRefundId } : {}) } });
    }
    const doc = await OrderPayment.findOne({ orderId: _id }).select('refunds paidPaise vertical').lean();
    if (!doc) return;
    // A refund the customer is still owed is something a person must see; one that later succeeds closes its own alert.
    if (status === 'failed') {
        await raiseAlert({
            kind: 'refund_failed', severity: SEVERITY.CRITICAL, vertical: doc.vertical, title: 'A refund failed and the customer is still owed money',
            detail: `${(amountPaise / 100).toFixed(2)} INR (${destination})${reason ? `: ${reason}` : ''}`, refs: { orderId: _id }, dedupeKey: `refund:${_id}:${key}`,
        });
    } else if (status === 'processed') {
        await resolveAlertByKey(`refund:${_id}:${key}`, { note: 'the refund went through' });
    }
    const refunded = doc.refunds.filter((r) => r.status === 'processed').reduce((a, r) => a + r.amountPaise, 0);
    const status2 = refunded <= 0 ? undefined : refunded >= doc.paidPaise ? ORDER_PAYMENT_STATUS.REFUNDED : ORDER_PAYMENT_STATUS.PARTIALLY_REFUNDED;
    await OrderPayment.updateOne({ orderId: _id }, { $set: { refundedPaise: refunded, ...(status2 ? { status: status2 } : {}) } });
    await pushHistory(orderId, { kind: 'refund', amountPaise, ref: `${key}:${status}`, source, note: reason });
});

/** The gateway says a refund went through (refund.processed webhook): settle the matching source-refund rows we had as pending or failed. */
export const markRefundProcessedByGateway = (gatewayPaymentId, gatewayRefundId) => safely('refund webhook', async () => {
    const rec = await OrderPayment.findOne({ 'gateway.paymentId': String(gatewayPaymentId) }).select('orderId refunds').lean();
    if (!rec) return;
    const open = rec.refunds.filter((r) => r.destination === 'source' && r.status !== 'processed');
    for (const r of open) await recordRefund(rec.orderId, { key: r.key, amountPaise: r.amountPaise, destination: 'source', status: 'processed', gatewayRefundId: gatewayRefundId || r.gatewayRefundId, reason: r.reason, source: 'webhook' });
});

export const getOrderPayment = (orderId) => OrderPayment.findOne({ orderId: oid(orderId) }).lean();
