import mongoose from 'mongoose';
import { logger } from '../../platform/logger/logger.js';
import { Customer } from '../customers/customer.model.js';
import { notify as defaultNotify } from './inbox.js';
import { classifyError, createStoredAwareTransport } from './fcm.js';
import { credentials } from '../settings/credentials.js';

/**
 * Push notifications on top of the in-app inbox.
 *
 *   deliver({type,id}, spec)         writes the inbox row (always) and queues a push to that account's devices
 *   deliverMany(recipients, spec)    queues one push job per 200 recipients (the inbox rows are the caller's, e.g. a broadcast)
 *   toTopic(topic, spec)             one push to every device subscribed to a topic (no inbox row, no retry)
 *   drain()                          the scheduled retry sweep (job `push-outbox`)
 *
 * spec: { title, message, link?, linkByRole?, category?, dedupeKey?, data?: {orderId, orderMongoId, type...}, imageUrl?, ttlSeconds? }
 *
 * HOW IT STAYS SAFE
 *  - A push job is a row in `push_outbox`. It is sent once right away (in the background) and, if any device failed for a
 *    reason worth retrying, again by the sweep with exponential backoff (30 s, 1 m, 2 m ... capped at 1 h, 6 attempts),
 *    only to the devices that have not got it yet.
 *  - A dead device token (unregistered / invalid) is pruned from the account that owned it as soon as FCM says so.
 *  - Tokens are looked up through a registry of per-role sources, so core never imports a vertical's models.
 *  - A repeated event (same dedupeKey) is one inbox row and one push.
 *  - No push credentials -> nothing is queued; the inbox still gets the row.
 */
const schema = new mongoose.Schema(
    {
        targets: { type: [{ _id: false, type: { type: String }, id: { type: mongoose.Schema.Types.ObjectId } }], default: [] },
        spec: { type: mongoose.Schema.Types.Mixed, default: {} },
        // Resolved on the first attempt, then shrunk to the devices still owed a retry.
        resolved: { type: Boolean, default: false },
        tokens: { type: [{ _id: false, token: String, type: { type: String }, id: mongoose.Schema.Types.ObjectId }], default: [] },
        status: { type: String, enum: ['pending', 'sending', 'sent', 'dead'], default: 'pending', index: true },
        attempts: { type: Number, default: 0 },
        nextAttemptAt: { type: Date, default: () => new Date() },
        leaseUntil: { type: Date, default: null },
        lastError: { type: String, default: '' },
        sentCount: { type: Number, default: 0 },
        prunedCount: { type: Number, default: 0 },
        dedupeKey: { type: String, default: undefined },
        finishedAt: { type: Date, default: null },
    },
    { collection: 'push_outbox', timestamps: true },
);
schema.index({ status: 1, nextAttemptAt: 1 });
schema.index({ dedupeKey: 1 }, { unique: true, partialFilterExpression: { dedupeKey: { $type: 'string' } } });
schema.index({ finishedAt: 1 }, { expireAfterSeconds: 7 * 24 * 3600 });

export const PushOutbox = mongoose.models.PushOutbox || mongoose.model('PushOutbox', schema);

// -------------------------------------------------------------------------------------------------- tokens
/**
 * source: { get(ids) -> Promise<Map<idString, string[]>>, prune(id, tokens) -> Promise<void> }
 * One per account role. Food registers RESTAURANT and DELIVERY_PARTNER; USER lives in core and is registered here.
 */
export const createTokenRegistry = () => {
    // A role can have several sources: food and quick commerce both have RESTAURANT (store) and DELIVERY_PARTNER accounts, each in its own
    // collection. An id belongs to exactly one of them, so asking all and merging finds the right device tokens.
    const sources = new Map();
    const forRole = (role) => [...(sources.get(String(role).toUpperCase())?.values() || [])];
    return {
        /** `owner` names who registered it (a vertical): registering again under the same owner replaces that owner's source, never another's. */
        register(role, source, owner = 'default') {
            const key = String(role).toUpperCase();
            sources.set(key, (sources.get(key) || new Map()).set(owner, source));
        },
        has: (role) => forRole(role).length > 0,
        async tokensFor(role, ids) {
            const maps = await Promise.all(forRole(role).map((s) => s.get(ids)));
            const merged = new Map();
            for (const m of maps) for (const [id, tokens] of m) merged.set(id, [...new Set([...(merged.get(id) || []), ...tokens])]);
            return merged;
        },
        async prune(role, id, tokens) {
            await Promise.all(forRole(role).map((s) => s.prune(id, tokens)));
        },
    };
};

/** A model with fcmTokens / fcmTokenMobile arrays (customers, restaurants) or fcmTokens only (riders). */
export const modelTokenSource = (Model, fields = ['fcmTokens', 'fcmTokenMobile']) => ({
    async get(ids) {
        const rows = await Model.find({ _id: { $in: ids } }).select(fields.join(' ')).lean();
        return new Map(rows.map((r) => [String(r._id), [...new Set(fields.flatMap((f) => r[f] || []).filter((t) => typeof t === 'string' && t))]]));
    },
    async prune(id, tokens) {
        await Model.updateOne({ _id: id }, { $pull: Object.fromEntries(fields.map((f) => [f, { $in: tokens }])) });
    },
});

export const pushTokens = createTokenRegistry();
pushTokens.register('USER', modelTokenSource(Customer));

/** The topic every install of the user app subscribes to, signed in or not: how a broadcast reaches customers' phones. */
export const USER_TOPIC = 'all-users';

// -------------------------------------------------------------------------------------------------- message shape
const DEFAULT_LINK = { USER: '/', RESTAURANT: '/restaurant', DELIVERY_PARTNER: '/delivery' };
const asString = (v) => (v === undefined || v === null ? '' : String(v));

/**
 * One FCM message for one device of an account with role `role`. This is the shape the apps read
 * (utils/firebaseMessaging.js and public/firebase-messaging-sw.js): `notification.title/body` for the system tray, and a
 * flat string `data` carrying title, body, notificationId, orderId, orderMongoId and targetUrl/link for the click.
 * FCM requires every data value to be a string.
 *
 * `spec.dataOnly` sends NO `notification` block. A message with one is shown by Android itself when the app is closed: no app code runs, so
 * it can neither ring nor open full screen. A data-only message always reaches the app's own service, even when the app is completely
 * closed, and that service rings and opens the full-screen alert (RestuarntApk android/.../OrderMessagingService.kt). Only for a
 * restaurant's new order; `ring` tells the app to ring.
 */
export const buildMessage = (role, token, spec) => {
    const r = String(role).toUpperCase();
    const targetUrl = spec.linkByRole?.[r] || spec.link || DEFAULT_LINK[r] || '/';
    const ttl = Math.max(30, Math.min(Number(spec.ttlSeconds) || 24 * 3600, 28 * 24 * 3600));
    const data = Object.fromEntries(Object.entries({
        ...(spec.data || {}), title: spec.title, body: spec.message || '', notificationId: spec.notificationId, category: spec.category || 'general',
        targetUrl, link: targetUrl, click_action: targetUrl, image: spec.imageUrl, imageUrl: spec.imageUrl, role: r,
    }).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => [k, asString(v)]));
    const dataOnly = spec.dataOnly === true;
    return {
        token,
        ...(dataOnly ? {} : { notification: { title: asString(spec.title).slice(0, 200), body: asString(spec.message).slice(0, 1000), ...(spec.imageUrl ? { imageUrl: spec.imageUrl } : {}) } }),
        data: dataOnly ? { ...data, ring: '1' } : data,
        android: { priority: 'high', ttl: ttl * 1000, ...(dataOnly ? {} : { notification: { sound: 'default' } }) },
        apns: { headers: { 'apns-priority': '10' }, payload: { aps: { sound: 'default' } } },
        webpush: { headers: { Urgency: 'high', TTL: String(ttl) } },
    };
};

// -------------------------------------------------------------------------------------------------- service
const oid = (v) => new mongoose.Types.ObjectId(String(v));
const CHUNK = 200;

export const createPushService = ({
    transport = createStoredAwareTransport({ credentials }), registry = pushTokens, Outbox = PushOutbox, notify = defaultNotify,
    now = () => new Date(), maxAttempts = 6, backoffBaseMs = 30_000, backoffCapMs = 3_600_000, leaseMs = 60_000, log = logger,
} = {}) => {
    const inflight = new Set();
    const track = (p) => { inflight.add(p); p.finally(() => inflight.delete(p)); return p; };

    /** Is there a working transport right now? A transport whose answer can change (saved account) says so with `isConfigured()`. */
    const isConfigured = async () => (transport.isConfigured ? transport.isConfigured() : transport.configured);

    const backoff = (attempts) => Math.min(backoffCapMs, backoffBaseMs * 2 ** Math.max(0, attempts - 1));

    /** Send one claimed job and record what happened. */
    const run = async (row) => {
        let tokens = row.tokens;
        if (!row.resolved) {
            const byRole = new Map();
            for (const t of row.targets) byRole.set(t.type, [...(byRole.get(t.type) || []), String(t.id)]);
            const found = [];
            for (const [role, ids] of byRole) {
                const map = await registry.tokensFor(role, ids.map(oid));
                for (const id of ids) for (const token of map.get(id) || []) found.push({ token, type: role, id: oid(id) });
            }
            const seen = new Set();
            tokens = found.filter((t) => (seen.has(t.token) ? false : seen.add(t.token)));
        }
        if (!tokens.length) {
            await Outbox.updateOne({ _id: row._id }, { $set: { status: 'sent', resolved: true, tokens: [], finishedAt: now(), lastError: 'no devices registered', leaseUntil: null } });
            return { sent: 0, retry: 0, pruned: 0 };
        }

        let results;
        try { results = await transport.sendEach(tokens.map((t) => buildMessage(t.type, t.token, row.spec))); } catch (err) {
            results = tokens.map(() => ({ ok: false, error: { code: 'app/network-error', message: err.message } }));
        }

        const keep = []; let sent = 0; let pruned = 0; let lastError = '';
        const dead = new Map();
        results.forEach((res, i) => {
            const t = tokens[i];
            if (res?.ok) { sent += 1; return; }
            if (res?.skipped) return;
            const kind = classifyError(res?.error);
            if (kind === 'invalid_token') { pruned += 1; dead.set(`${t.type}:${t.id}`, { t, list: [...(dead.get(`${t.type}:${t.id}`)?.list || []), t.token] }); } else if (kind === 'transient') { keep.push(t); lastError = `${res.error?.code || 'error'}`; } else lastError = `${res?.error?.code || 'error'} (not retried)`;
        });
        for (const { t, list } of dead.values()) {
            try { await registry.prune(t.type, t.id, list); } catch (err) { log.error(`push token prune failed: ${err.message}`); }
        }

        const attempts = row.attempts; // already incremented by the claim
        const done = keep.length === 0;
        const exhausted = !done && attempts >= maxAttempts;
        await Outbox.updateOne({ _id: row._id }, {
            $set: {
                resolved: true, tokens: done || exhausted ? [] : keep, lastError, leaseUntil: null,
                status: done ? 'sent' : exhausted ? 'dead' : 'pending',
                ...(done || exhausted ? { finishedAt: now() } : { nextAttemptAt: new Date(now().getTime() + backoff(attempts)) }),
            },
            $inc: { sentCount: sent, prunedCount: pruned },
        });
        return { sent, retry: exhausted ? 0 : keep.length, pruned };
    };

    /** Claim a job that is due (or whose last worker died) and run it. null when someone else has it. */
    const attempt = async (id) => {
        const t = now();
        const row = await Outbox.findOneAndUpdate(
            { _id: id, $or: [{ status: 'pending', nextAttemptAt: { $lte: t } }, { status: 'sending', leaseUntil: { $lt: t } }] },
            { $set: { status: 'sending', leaseUntil: new Date(t.getTime() + leaseMs) }, $inc: { attempts: 1 } },
            { new: true },
        ).lean();
        if (!row) return null;
        try { return await run(row); } catch (err) {
            log.error(`push job ${row._id} failed: ${err.message}`);
            await Outbox.updateOne({ _id: row._id }, { $set: { status: row.attempts >= maxAttempts ? 'dead' : 'pending', lastError: String(err.message).slice(0, 200), leaseUntil: null, nextAttemptAt: new Date(now().getTime() + backoff(row.attempts)), ...(row.attempts >= maxAttempts ? { finishedAt: now() } : {}) } }).catch(() => {});
            return null;
        }
    };

    /** Queue a push job for these accounts and send it in the background. */
    const enqueue = async (targets, spec, { dedupeKey } = {}) => {
        if (!(await isConfigured())) return { queued: false, reason: 'push_disabled' };
        if (!targets.length) return { queued: false, reason: 'no_targets' };
        let row;
        try {
            row = await Outbox.create({ targets: targets.map((t) => ({ type: t.type, id: oid(t.id) })), spec, ...(dedupeKey ? { dedupeKey: String(dedupeKey) } : {}), nextAttemptAt: now() });
        } catch (err) {
            if (err?.code === 11000) return { queued: false, reason: 'duplicate' };
            throw err;
        }
        track(attempt(row._id));
        return { queued: true, id: row._id };
    };

    const deliver = async (recipient, spec) => {
        const { type, id } = recipient;
        let notificationId;
        try {
            const r = await notify(type, id, { title: spec.title, message: spec.message || '', link: spec.link || '', category: spec.category || 'general', dedupeKey: spec.dedupeKey });
            if (r.created === false) return { inbox: false, push: { queued: false, reason: 'duplicate' } }; // this event was already handled
            notificationId = r.id;
        } catch (err) {
            log.error(`inbox write failed for ${type}:${id}: ${err.message}`);
        }
        const push = await enqueue([{ type, id }], { ...spec, notificationId: notificationId ? String(notificationId) : undefined }, { dedupeKey: spec.dedupeKey ? `${spec.dedupeKey}|${type}:${id}` : undefined });
        return { inbox: Boolean(notificationId), push };
    };

    /** Push to many accounts (inbox rows are written by the caller). 200 accounts per job. */
    const deliverMany = async (recipients, spec, { dedupeKey } = {}) => {
        let queued = 0;
        for (let i = 0; i < recipients.length; i += CHUNK) {
            const r = await enqueue(recipients.slice(i, i + CHUNK), spec, { dedupeKey: dedupeKey ? `${dedupeKey}|chunk:${i / CHUNK}` : undefined });
            if (r.queued) queued += 1;
        }
        return { jobs: queued };
    };

    /** Push to every device on a topic. A failure is logged, never thrown: the caller's work has already succeeded. */
    const toTopic = async (topic, spec, role = 'USER') => {
        if (!transport.sendTopic || !(await isConfigured())) return { sent: false, reason: 'push_disabled' };
        const { token: _token, ...message } = buildMessage(role, '', spec);
        let r;
        try { r = await transport.sendTopic({ ...message, topic }); } catch (err) { r = { ok: false, error: { code: 'app/network-error', message: err.message } }; }
        if (!r?.ok) log.error(`push to topic ${topic} failed: ${r?.error?.code || 'error'}`);
        return r?.ok ? { sent: true, messageId: r.messageId } : { sent: false, reason: r?.error?.code || 'error' };
    };

    /** The scheduled sweep: jobs whose retry time has come, and jobs whose worker died mid-send. */
    const drain = async ({ limit = 50 } = {}) => {
        const t = now();
        const due = await Outbox.find({ $or: [{ status: 'pending', nextAttemptAt: { $lte: t } }, { status: 'sending', leaseUntil: { $lt: t } }] }).sort({ nextAttemptAt: 1 }).limit(limit).select('_id').lean();
        let processed = 0;
        for (const d of due) if (await attempt(d._id)) processed += 1;
        return processed;
    };

    return { deliver, deliverMany, enqueue, toTopic, attempt, drain, flush: () => Promise.allSettled([...inflight]), transport, registry };
};

let shared = null;
/** The process-wide sender, built from the environment on first use. */
export const getPushService = () => (shared ??= createPushService());
export const setPushService = (service) => { shared = service; };
