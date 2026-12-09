import mongoose from 'mongoose';
import { logger } from '../../platform/logger/logger.js';

/**
 * Payment alerts (collection `payment_alerts`): things about money that a person should look at.
 *
 *   webhook_failed        a gateway event could not be processed (the gateway will retry; if it keeps failing, someone must look)
 *   refund_failed         a refund the gateway or wallet refused; the customer is still owed the money
 *   reconciliation_mismatch  the gateway captured an amount that is not the order total; never settled automatically
 *   payment_recovered     an order was paid but neither the app nor the webhook told us; the sweep found it (a sign webhooks are not arriving)
 *   sweep_failed          the reconciliation sweep itself hit errors
 *
 * One open alert per `dedupeKey`: the same problem happening again raises its `count` instead of a new row. Fixing the cause resolves it
 * (a refund that later succeeds resolves its own alert); an admin can also resolve one by hand. Every raise is also an ERROR/WARN log line,
 * so a log-based monitor works too, and when PAYMENT_ALERT_WEBHOOK_URL is set (a Slack-style incoming webhook) it gets a short message.
 *
 * Raising an alert never throws: a broken alert must not break a payment.
 */
export const ALERT_KINDS = Object.freeze(['webhook_failed', 'refund_failed', 'reconciliation_mismatch', 'payment_recovered', 'sweep_failed']);
export const SEVERITY = Object.freeze({ CRITICAL: 'critical', WARNING: 'warning', INFO: 'info' });

/** Resolved alerts are removed after this long (they are history, not records of money; the order payment records are kept for ever). */
export const RESOLVED_ALERT_RETENTION_DAYS = 180;

const schema = new mongoose.Schema(
    {
        kind: { type: String, enum: ALERT_KINDS, required: true, index: true },
        severity: { type: String, enum: Object.values(SEVERITY), default: SEVERITY.WARNING },
        vertical: { type: String, default: '' },
        title: { type: String, required: true, maxlength: 200 },
        detail: { type: String, default: '', maxlength: 1000 },
        refs: {
            orderId: { type: mongoose.Schema.Types.ObjectId, default: null },
            paymentId: { type: String, default: '' },
            gatewayOrderId: { type: String, default: '' },
            eventId: { type: String, default: '' },
        },
        dedupeKey: { type: String, required: true },
        status: { type: String, enum: ['open', 'resolved'], default: 'open', index: true },
        count: { type: Number, default: 1 },
        firstAt: { type: Date, default: Date.now },
        lastAt: { type: Date, default: Date.now },
        resolvedAt: { type: Date, default: null },
        resolvedBy: { type: String, default: '' },
        resolvedNote: { type: String, default: '' },
    },
    { collection: 'payment_alerts', timestamps: true },
);
// One OPEN alert per problem; a resolved one does not block a new alert for the same key.
schema.index({ dedupeKey: 1 }, { unique: true, partialFilterExpression: { status: 'open' } });
schema.index({ status: 1, severity: 1, lastAt: -1 });
// Retention: only a resolved alert has a resolvedAt date, so only resolved alerts expire.
schema.index({ resolvedAt: 1 }, { expireAfterSeconds: RESOLVED_ALERT_RETENTION_DAYS * 86_400 });

export const PaymentAlert = mongoose.models.PaymentAlert || mongoose.model('PaymentAlert', schema);

const send = async (alert) => {
    const url = process.env.PAYMENT_ALERT_WEBHOOK_URL;
    if (!url || alert.severity === SEVERITY.INFO) return;
    try {
        await fetch(url, {
            method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(3000),
            body: JSON.stringify({ text: `[payments:${alert.severity}] ${alert.title}${alert.detail ? ` - ${alert.detail}` : ''}` }),
        });
    } catch (err) { logger.warn(`payment alert webhook failed: ${err.message}`); }
};

/** Raise (or bump) an alert. Returns { raised:boolean } and never throws. */
export const raiseAlert = async ({ kind, severity = SEVERITY.WARNING, vertical = '', title, detail = '', refs = {}, dedupeKey }) => {
    try {
        if (!dedupeKey) throw new Error('alert needs a dedupeKey');
        const now = new Date();
        const res = await PaymentAlert.updateOne(
            { dedupeKey, status: 'open' },
            { $inc: { count: 1 }, $set: { lastAt: now, detail: String(detail).slice(0, 1000) }, $setOnInsert: { kind, severity, vertical, title: String(title).slice(0, 200), refs, firstAt: now, status: 'open' } },
            { upsert: true },
        );
        const fresh = Boolean(res.upsertedCount);
        (severity === SEVERITY.INFO ? logger.info : severity === SEVERITY.CRITICAL ? logger.error : logger.warn)(`payment alert [${kind}] ${title}${detail ? ` - ${detail}` : ''}`);
        if (fresh) await send({ severity, title, detail });
        return { raised: true, fresh };
    } catch (err) {
        if (err?.code === 11000) return { raised: true, fresh: false }; // two raised at once: the other one made it
        logger.error(`could not record payment alert (${kind}): ${err.message}`);
        return { raised: false };
    }
};

/** Close the open alert for this key, if there is one (the cause went away on its own). Never throws. */
export const resolveAlertByKey = async (dedupeKey, { by = 'system', note = '' } = {}) => {
    try {
        const r = await PaymentAlert.updateOne({ dedupeKey, status: 'open' }, { $set: { status: 'resolved', resolvedAt: new Date(), resolvedBy: by, resolvedNote: String(note).slice(0, 300) } });
        return { resolved: Boolean(r.modifiedCount) };
    } catch (err) {
        logger.error(`could not resolve payment alert ${dedupeKey}: ${err.message}`);
        return { resolved: false };
    }
};

export const resolveAlertById = (id, { by, note = '' }) => PaymentAlert.findOneAndUpdate(
    { _id: id, status: 'open' },
    { $set: { status: 'resolved', resolvedAt: new Date(), resolvedBy: String(by || ''), resolvedNote: String(note).slice(0, 300) } },
    { new: true },
).lean();
