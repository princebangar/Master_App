import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { logger } from '../../platform/logger/logger.js';

/**
 * Idempotency for state-changing requests: what stops a double tap, a flaky mobile connection or an
 * automatic client retry turning one order into two, or one refund into two payouts.
 *
 * A client sends an `Idempotency-Key` header. The first request executes and its response is stored by
 * (key, scope); a retry replays the stored response instead of executing again.
 *
 *  - No header            pass through unchanged (so mounting it on live endpoints breaks no shipped client),
 *                         unless `implicitWindowMs` is set (below).
 *  - First request        executes; a successful response is stored.
 *  - Retry, same key      replays the stored response (header `Idempotent-Replayed: true`).
 *  - Same key, other body 422: a client bug, not a retry. Replaying the first response would silently discard the second.
 *  - Retry while running  409, so the caller retries rather than running the mutation twice concurrently.
 *  - A failed response    releases the key (storing a 500 would pin a transient failure to the key forever).
 *
 * IMPLICIT KEYS. The shipped apps do not send the header, so a double tap placed two orders (and could debit
 * the wallet twice). For routes where that is expensive, `implicitWindowMs` makes the same OWNER sending the
 * same BODY within the window the same request. The old version bucketed time in fixed windows, so two taps
 * straddling a bucket boundary got different keys and were NOT protected; here the window slides from the
 * first request. Short on purpose: the same cart ordered a minute later is a real second order.
 *
 * Failures FAIL OPEN: a ledger outage must not take down order creation.
 */

const schema = new mongoose.Schema(
    {
        key: { type: String, required: true, trim: true },
        // "METHOD:path:ownerId": the owner is part of the scope so one account can never replay another's stored
        // response even with a guessed key.
        scope: { type: String, required: true },
        fingerprint: { type: String, default: '' }, // sha256 of the body: catches a key reused with DIFFERENT content
        implicit: { type: Boolean, default: false },
        status: { type: String, enum: ['in_progress', 'completed'], default: 'in_progress' },
        responseStatus: { type: Number, default: null },
        responseBody: { type: mongoose.Schema.Types.Mixed, default: null },
        createdAt: { type: Date, default: Date.now },
    },
    // minimize:false so an empty-object response body is stored as {} and a completed record never looks like it never ran.
    { minimize: false },
);
// One record per (key, scope): the unique index is what makes concurrent duplicates race to a single winner.
schema.index({ key: 1, scope: 1 }, { unique: true });
// Self-cleaning: retries arrive within seconds, so a day is generous.
schema.index({ createdAt: 1 }, { expireAfterSeconds: 24 * 60 * 60 });

export const IdempotencyKey = mongoose.models.IdempotencyKey || mongoose.model('IdempotencyKey', schema, 'idempotency_keys');

const HEADER_NAMES = ['idempotency-key', 'x-idempotency-key'];

const readKey = (req) => {
    for (const name of HEADER_NAMES) {
        const value = req.headers[name];
        if (value && String(value).trim()) return String(value).trim().slice(0, 200);
    }
    return null;
};

/** A stable hash of the body: key order does not matter, so the same request always hashes the same. */
const canonical = (value) => {
    if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
    if (value && typeof value === 'object') return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
    return JSON.stringify(value ?? null);
};
export const fingerprintOf = (body) => {
    try {
        return crypto.createHash('sha256').update(canonical(body ?? {})).digest('hex');
    } catch {
        return '';
    }
};

export function idempotency({ implicitWindowMs = 0, Model = IdempotencyKey, now = Date.now, log = logger } = {}) {
    return async function idempotencyMiddleware(req, res, next) {
        let key = readKey(req);
        let implicit = false;
        const fingerprint = fingerprintOf(req.body);
        if (!key && implicitWindowMs > 0 && req.user && req.body && typeof req.body === 'object' && fingerprint) {
            key = `implicit:${fingerprint}`;
            implicit = true;
        }
        if (!key) return next();

        const owner = req.user?.userId || req.user?.id || 'anon';
        const scope = `${req.method}:${req.baseUrl || ''}${req.path}:${owner}`;

        let record;
        const claim = () => Model.create({ key, scope, fingerprint, implicit, status: 'in_progress', createdAt: new Date(now()) });
        try {
            record = await claim();
        } catch (err) {
            if (err?.code !== 11000) {
                log.warn(`Idempotency middleware error (failing open): ${err?.message || err}`);
                return next();
            }
            // Someone got here first: a completed run to replay, or one still in flight.
            const existing = await Model.findOne({ key, scope }).lean().catch(() => null);
            if (!existing) return next(); // vanished (TTL): treat as fresh

            // An implicit key older than the window is a genuine second request (same cart, a minute later).
            if (implicit && now() - new Date(existing.createdAt).getTime() >= implicitWindowMs) {
                await Model.deleteOne({ _id: existing._id }).catch(() => {});
                try {
                    record = await claim();
                } catch (retryErr) {
                    if (retryErr?.code !== 11000) { log.warn(`Idempotency middleware error (failing open): ${retryErr?.message}`); return next(); }
                    return res.status(409).json({ success: false, message: 'A request with this Idempotency-Key is already being processed.' });
                }
            } else {
                if (existing.fingerprint && fingerprint && existing.fingerprint !== fingerprint) {
                    return res.status(422).json({ success: false, message: 'Idempotency-Key was reused with a different request body.' });
                }
                if (existing.status === 'completed') {
                    res.set('Idempotent-Replayed', 'true');
                    return res.status(existing.responseStatus || 200).json(existing.responseBody);
                }
                return res.status(409).json({ success: false, message: 'A request with this Idempotency-Key is already being processed.' });
            }
        }

        // Capture the response, record the outcome, THEN send it: a client that retries the moment the answer arrives must
        // find the record completed (replay) or released, never still in_progress (a false 409).
        const originalJson = res.json.bind(res);
        let answered = false;
        res.json = (body) => {
            answered = true;
            res.json = originalJson; // Express may call res.json again while sending: that one goes straight through
            const ok = res.statusCode >= 200 && res.statusCode < 300;
            const settle = ok
                ? Model.updateOne({ _id: record._id }, { $set: { status: 'completed', responseStatus: res.statusCode, responseBody: body } })
                : Model.deleteOne({ _id: record._id });
            Promise.resolve(settle)
                .catch((err) => log.warn(`Idempotency: could not ${ok ? 'store response' : 'release key'}: ${err.message}`))
                .then(() => { if (!res.headersSent) originalJson(body); })
                .catch((err) => { log.error(`Idempotency: could not send response: ${err.message}`); res.destroy(); });
            return res;
        };

        // A handler that throws never reaches res.json, which would strand the record at in_progress and 409 every
        // retry until the TTL expires. Release it.
        res.on('close', () => {
            if (res.writableEnded || answered) return; // once answered, a hang-up must not release a key whose work is done
            Model.deleteOne({ _id: record._id }).catch(() => {});
        });

        return next();
    };
}
