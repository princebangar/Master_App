import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { raiseAlert, resolveAlertByKey, SEVERITY } from './alerts.js';

/**
 * Every signed gateway webhook we accept, written down once (collection `payment_webhook_events`).
 *
 * Razorpay delivers at least once and retries on any non-2xx, so the same event can arrive twice, or two copies can be in flight at the
 * same moment. The `eventId` (Razorpay's `x-razorpay-event-id` header; a hash of the raw body when the header is missing) is unique, so
 * exactly one delivery wins the claim and does the work. A delivery that failed is claimable again (the gateway's retry, or the sweep);
 * one that is still `received` after STALE_MS is presumed to be a crashed worker and is claimable too.
 *
 * It is also the evidence trail for support: what the gateway told us, when, and what we did with it.
 */
export const WEBHOOK_STATUS = Object.freeze({ RECEIVED: 'received', PROCESSED: 'processed', IGNORED: 'ignored', FAILED: 'failed' });
const STALE_MS = 5 * 60_000;

/** Handled events (processed or ignored) are removed after this long. Failed ones are kept until someone looks: they are the evidence. */
export const WEBHOOK_RETENTION_DAYS = 90;

const schema = new mongoose.Schema(
    {
        eventId: { type: String, required: true, unique: true },
        provider: { type: String, default: 'razorpay' },
        event: { type: String, default: '', index: true }, // payment.captured, refund.processed, ...
        status: { type: String, enum: Object.values(WEBHOOK_STATUS), default: WEBHOOK_STATUS.RECEIVED, index: true },
        attempts: { type: Number, default: 1 },
        gatewayOrderId: { type: String, default: '', index: true },
        gatewayPaymentId: { type: String, default: '', index: true },
        amountPaise: { type: Number, default: null },
        result: { type: mongoose.Schema.Types.Mixed, default: null },
        error: { type: String, default: '' },
        receivedAt: { type: Date, default: Date.now },
        processedAt: { type: Date, default: null },
    },
    { collection: 'payment_webhook_events', timestamps: true },
);
schema.index({ status: 1, updatedAt: 1 });
schema.index(
    { receivedAt: 1 },
    { expireAfterSeconds: WEBHOOK_RETENTION_DAYS * 86_400, partialFilterExpression: { status: { $in: [WEBHOOK_STATUS.PROCESSED, WEBHOOK_STATUS.IGNORED] } } },
);

export const WebhookEvent = mongoose.models.WebhookEvent || mongoose.model('WebhookEvent', schema);

/** The id that identifies one delivery of one event, however many times it is sent. */
export const webhookEventId = (headerValue, rawBody) => {
    const h = Array.isArray(headerValue) ? headerValue[0] : headerValue;
    if (typeof h === 'string' && h.trim()) return h.trim().slice(0, 200);
    return `body:${crypto.createHash('sha256').update(rawBody).digest('hex')}`;
};

/** What the event is about, for the log (best effort; an unknown shape just leaves the fields empty). */
export const describeEvent = (event) => {
    const p = event?.payload?.payment?.entity;
    const r = event?.payload?.refund?.entity;
    return {
        event: String(event?.event || ''),
        gatewayOrderId: String(p?.order_id || event?.payload?.order?.entity?.id || ''),
        gatewayPaymentId: String(p?.id || r?.payment_id || ''),
        amountPaise: Number.isFinite(p?.amount) ? p.amount : Number.isFinite(r?.amount) ? r.amount : null,
    };
};

/**
 * Try to become the one delivery that processes this event.
 * @returns {Promise<{claimed:boolean, reason?:string}>}
 */
export const claimWebhookEvent = async (eventId, event, now = () => new Date()) => {
    const info = describeEvent(event);
    try {
        await WebhookEvent.create({ eventId, ...info, receivedAt: now() });
        return { claimed: true };
    } catch (err) {
        if (err?.code !== 11000) throw err;
    }
    // Seen before. Take it over only if the earlier try failed or died; a processed or in-flight one is a duplicate.
    const taken = await WebhookEvent.findOneAndUpdate(
        { eventId, $or: [{ status: WEBHOOK_STATUS.FAILED }, { status: WEBHOOK_STATUS.RECEIVED, updatedAt: { $lt: new Date(now().getTime() - STALE_MS) } }] },
        { $set: { status: WEBHOOK_STATUS.RECEIVED, error: '' }, $inc: { attempts: 1 } },
        { new: true },
    ).lean();
    return taken ? { claimed: true } : { claimed: false, reason: 'duplicate' };
};

export const finishWebhookEvent = (eventId, status, { result = null, error = '' } = {}, now = () => new Date()) =>
    WebhookEvent.updateOne({ eventId }, { $set: { status, result, error: String(error).slice(0, 500), processedAt: now() } });

/**
 * Run `handle()` once per distinct event. Returns what `handle` returns, or `{ handled:false, reason:'duplicate' }` for a repeat.
 * If `handle` throws, the event is marked failed (so the gateway's retry can run it again) and the error goes on up.
 */
export const processWebhookOnce = async (eventId, event, handle, now = () => new Date()) => {
    const { claimed, reason } = await claimWebhookEvent(eventId, event, now);
    if (!claimed) return { handled: false, reason };
    try {
        const result = await handle();
        await finishWebhookEvent(eventId, result?.handled === false ? WEBHOOK_STATUS.IGNORED : WEBHOOK_STATUS.PROCESSED, { result }, now)
            .catch(() => {}); // the work is done; failing to note it must not turn a success into a retry
        await resolveAlertByKey(`webhook:${eventId}`, { note: 'processed on a later delivery' });
        return result;
    } catch (err) {
        await finishWebhookEvent(eventId, WEBHOOK_STATUS.FAILED, { error: err?.message || String(err) }, now).catch(() => {});
        const info = describeEvent(event);
        await raiseAlert({
            kind: 'webhook_failed', severity: SEVERITY.CRITICAL, title: `Webhook ${info.event || 'event'} could not be processed`,
            detail: String(err?.message || err), refs: { eventId, paymentId: info.gatewayPaymentId, gatewayOrderId: info.gatewayOrderId }, dedupeKey: `webhook:${eventId}`,
        });
        throw err;
    }
};
