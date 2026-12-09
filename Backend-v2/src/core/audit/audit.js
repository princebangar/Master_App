import mongoose from 'mongoose';
import { logger } from '../../platform/logger/logger.js';

/**
 * The audit log: who did what to which record, and when. Written for every state-changing admin action.
 * Append-only by convention (nothing in the code updates or deletes a row). Secrets are redacted before they are
 * stored, and large values are cut, so the log itself can never become a place secrets leak from.
 */
const auditSchema = new mongoose.Schema(
    {
        actorType: { type: String, default: 'ADMIN', index: true },
        actorId: { type: mongoose.Schema.Types.ObjectId, default: null, index: true },
        actorName: { type: String, default: '' },
        action: { type: String, required: true, index: true }, // e.g. restaurant.approve
        entity: { type: String, default: '', index: true }, // e.g. restaurant
        entityId: { type: String, default: '', index: true },
        before: { type: mongoose.Schema.Types.Mixed, default: null },
        after: { type: mongoose.Schema.Types.Mixed, default: null },
        meta: { type: mongoose.Schema.Types.Mixed, default: null },
        ip: { type: String, default: '' },
        requestId: { type: String, default: '' },
    },
    { collection: 'audit_logs', timestamps: { createdAt: true, updatedAt: false } },
);
auditSchema.index({ createdAt: -1 });

export const AuditLog = mongoose.models.AuditLog || mongoose.model('AuditLog', auditSchema);

const SECRET_KEY = /pass(word)?|secret|token|api[-_]?key|signature|otp|authorization|credential|private|keyid|webhook/i;
const MAX_STRING = 500;
const MAX_DEPTH = 5;

/** A copy safe to store: secret-looking keys masked, long strings and deep trees cut. */
export const redact = (value, depth = 0) => {
    if (value === null || value === undefined) return value ?? null;
    if (depth > MAX_DEPTH) return '[deep]';
    if (value instanceof Date) return value;
    if (typeof value === 'string') return value.length > MAX_STRING ? `${value.slice(0, MAX_STRING)}...` : value;
    if (typeof value !== 'object') return value;
    if (typeof value.toHexString === 'function') return String(value);
    if (Array.isArray(value)) return value.slice(0, 50).map((v) => redact(v, depth + 1));
    const out = {};
    for (const [k, v] of Object.entries(value).slice(0, 80)) {
        if (k.startsWith('$') || k.includes('.')) continue;
        out[k] = SECRET_KEY.test(k) ? '[redacted]' : redact(v, depth + 1);
    }
    return out;
};

/**
 * Record one action. `req` supplies the actor, ip and request id. Never throws: the action already happened, and
 * losing a log line must not turn a successful refund into an error the admin retries.
 */
export const recordAudit = async (req, action, { entity = '', entityId = '', before = null, after = null, meta = null } = {}) => {
    try {
        const admin = req?.admin;
        await AuditLog.create({
            actorType: admin ? 'ADMIN' : 'SYSTEM',
            actorId: admin?.id ? new mongoose.Types.ObjectId(String(admin.id)) : null,
            actorName: admin?.name || '',
            action, entity, entityId: entityId ? String(entityId) : '',
            before: redact(before), after: redact(after), meta: redact(meta),
            ip: String(req?.ip || '').slice(0, 64),
            requestId: String(req?.id || req?.requestId || req?.headers?.['x-request-id'] || '').slice(0, 80),
        });
        return true;
    } catch (err) {
        logger.error(`audit write failed for ${action}: ${err.message}`);
        return false;
    }
};
