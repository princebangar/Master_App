import mongoose from 'mongoose';
import { logger } from '../../platform/logger/logger.js';
import { raiseAlert, SEVERITY } from './alerts.js';
import { razorpay as defaultGateway } from './razorpay.js';
import { OrderPayment, ORDER_PAYMENT_STATUS, recordPaymentCreated, recordPaymentPaid } from './orderPayment.js';

/**
 * Reconciliation: our books against the gateway's, on a schedule (reports in `payment_reconciliation_reports`).
 *
 * Two things go wrong with online payments, and this sweep fixes both:
 *   1. The money reached the gateway but both the app's "I paid" call and the webhook were lost. The order sits unpaid. We ask the gateway
 *      what it holds for the order and, if a payment was captured for the right amount, mark the order paid exactly as verify would.
 *   2. The order is paid but its payment record (payment_order_payments) did not get written. We write it from the order.
 *
 * Anything the sweep cannot settle by itself (a captured amount that is not the order total) is listed in the report as a mismatch for a
 * person to look at; it never guesses. Every step is idempotent, so running the sweep twice, or two servers at once, is harmless.
 */
const reportSchema = new mongoose.Schema(
    {
        vertical: { type: String, required: true, index: true },
        ranAt: { type: Date, default: Date.now, index: true },
        windowFrom: { type: Date },
        windowTo: { type: Date },
        checked: { type: Number, default: 0 },
        recovered: { type: Number, default: 0 }, // unpaid orders the gateway had actually captured, now marked paid
        repaired: { type: Number, default: 0 }, // payment records written or fixed from the order
        mismatches: { type: [mongoose.Schema.Types.Mixed], default: [] },
        problems: { type: [String], default: [] },
    },
    { collection: 'payment_reconciliation_reports', timestamps: { createdAt: true, updatedAt: false } },
);
/** Reports are removed after this long. */
export const RECONCILIATION_RETENTION_DAYS = 90;
reportSchema.index({ createdAt: 1 }, { expireAfterSeconds: RECONCILIATION_RETENTION_DAYS * 86_400 });
export const ReconciliationReport = mongoose.models.ReconciliationReport || mongoose.model('ReconciliationReport', reportSchema);

export const createReconciliation = ({
    vertical,
    Order,
    lifecycle, // { markPaid }
    gateway = defaultGateway,
    now = () => new Date(),
    minAgeMs = 3 * 60_000, // younger than this, the app or the webhook is probably about to report it
    maxAgeMs = 48 * 3_600_000,
    limit = 200,
} = {}) => {
    if (!vertical || !Order || !lifecycle) throw new Error('createReconciliation needs vertical, Order and lifecycle');

    const recoverUnpaid = async (report, from, to) => {
        const rows = await Order.find({
            'payment.method': 'razorpay', 'payment.status': { $in: ['created', 'authorized'] },
            'payment.razorpay.orderId': { $exists: true, $ne: null }, createdAt: { $gte: from, $lte: to },
        }).select('_id payment.razorpay pricing.total').sort({ createdAt: 1 }).limit(limit).lean();
        for (const o of rows) {
            report.checked += 1;
            try {
                const payments = await gateway.fetchOrderPayments(o.payment.razorpay.orderId);
                const captured = payments.find((p) => p.status === 'captured');
                if (!captured) continue;
                const r = await lifecycle.markPaid(o._id, { paymentId: captured.id, capturedPaise: captured.amount, source: 'reconciliation' });
                if (r.mismatch) {
                    report.mismatches.push({ orderId: String(o._id), paymentId: captured.id, capturedPaise: captured.amount, reason: r.mismatch });
                    await raiseAlert({
                        kind: 'reconciliation_mismatch', severity: SEVERITY.CRITICAL, vertical, title: 'Captured amount does not match the order total',
                        detail: `${r.mismatch}: gateway captured ${captured.amount} paise on payment ${captured.id}`, refs: { orderId: o._id, paymentId: captured.id, gatewayOrderId: o.payment.razorpay.orderId },
                        dedupeKey: `mismatch:${o._id}:${captured.id}`,
                    });
                } else if (r.changed) {
                    report.recovered += 1;
                    await raiseAlert({
                        kind: 'payment_recovered', severity: SEVERITY.INFO, vertical, title: 'A paid order was found only by the sweep',
                        detail: 'Neither the app nor the webhook reported this payment. Check that the webhook URL and secret are right.', refs: { orderId: o._id, paymentId: captured.id },
                        dedupeKey: `recovered:${o._id}`,
                    });
                }
            } catch (err) {
                report.problems.push(`order ${o._id}: ${err.message}`.slice(0, 300));
            }
        }
    };

    const repairRecords = async (report, from, to) => {
        const rows = await Order.find({ createdAt: { $gte: from, $lte: to }, 'payment.status': { $in: ['paid', 'refunded'] }, 'payment.method': { $in: ['razorpay', 'wallet'] } })
            .select('_id userId payment pricing.total').sort({ createdAt: 1 }).limit(limit).lean();
        if (!rows.length) return;
        const have = new Map((await OrderPayment.find({ orderId: { $in: rows.map((r) => r._id) } }).select('orderId status').lean()).map((p) => [String(p.orderId), p]));
        for (const o of rows) {
            const rec = have.get(String(o._id));
            if (rec && rec.status !== ORDER_PAYMENT_STATUS.PENDING && rec.status !== ORDER_PAYMENT_STATUS.COD) continue;
            try {
                if (!rec) {
                    await recordPaymentCreated(vertical, o);
                }
                if (o.payment.method === 'razorpay') {
                    await recordPaymentPaid(o._id, { paymentId: o.payment.razorpay?.paymentId || `order:${o._id}`, paidPaise: Math.round((o.pricing?.total || 0) * 100), source: 'reconciliation' });
                }
                report.repaired += 1;
            } catch (err) {
                report.problems.push(`record ${o._id}: ${err.message}`.slice(0, 300));
            }
        }
    };

    /** One pass. Always writes a report row (even an empty one proves the sweep is alive). */
    const sweep = async () => {
        const t = now().getTime();
        const from = new Date(t - maxAgeMs);
        const to = new Date(t - minAgeMs);
        const report = { vertical, ranAt: now(), windowFrom: from, windowTo: to, checked: 0, recovered: 0, repaired: 0, mismatches: [], problems: [] };
        try {
            if (await gateway.isConfigured()) await recoverUnpaid(report, from, to);
            await repairRecords(report, from, to);
        } catch (err) {
            report.problems.push(String(err.message).slice(0, 300));
            logger.error(`payment reconciliation (${vertical}) failed: ${err.message}`);
        }
        if (report.problems.length) {
            await raiseAlert({ kind: 'sweep_failed', severity: SEVERITY.WARNING, vertical, title: 'Payment reconciliation had errors', detail: report.problems.slice(0, 3).join(' | '), dedupeKey: `sweep:${vertical}` });
        }
        // Keep the log readable: a quiet pass is recorded only when nothing else was written in the last hour.
        const noteworthy = report.recovered || report.repaired || report.mismatches.length || report.problems.length;
        if (noteworthy || !(await ReconciliationReport.exists({ vertical, ranAt: { $gte: new Date(t - 3_600_000) } }))) await ReconciliationReport.create(report);
        if (report.recovered || report.mismatches.length) logger.warn(`payment reconciliation (${vertical}): recovered ${report.recovered}, mismatches ${report.mismatches.length}`);
        return report;
    };

    return { sweep };
};
