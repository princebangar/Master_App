import express from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { need } from '../../../../core/identity/adminGuard.js';
import { recordAudit, AuditLog } from '../../../../core/audit/audit.js';
import { toEdge } from '../../../../core/settings/cancellationPolicy.js';
import { cancellationPolicy as defaultService } from '../orders/cancellationPolicy.service.js';
import { ok, parse, pageOf, metaOf } from './lib/kit.js';

/**
 * Admin > Order cancellation (`/food/admin/order-cancellation`), the page the panel already has, now also the home of the
 * rest of the policy (fee, free window, restaurant compensation, rider fee, refund destination).
 *
 *   GET  /order-cancellation          what the page reads: { allowAfterAccept, windowMinutes, stopWhenPreparing,
 *                                     overriddenByMaster, inForce, policy (everything, rupees), version }
 *   PUT  /order-cancellation          the page's three fields and/or any policy field; unsent fields keep their value.
 *                                     Money is in RUPEES here (feeFlat, feeCap) and stored as integer paise.
 *   GET  /order-cancellation/history  who changed what, newest first (from the audit log)
 *
 * Reading needs `settings.read`; changing it needs `settings.write` AND an all-zones admin (a zone-limited sub-admin cannot
 * change a platform-wide money rule). Every change is audited with before and after. A save is refused if the policy
 * changed since the version the caller sent (`version`), so two admins cannot silently overwrite each other.
 */
const putBody = z.object({
    windowMinutes: z.union([z.number(), z.string(), z.null()]).optional(),
    version: z.number().int().min(0).optional(),
    reason: z.string().trim().max(300).optional(),
}).catchall(z.unknown());

/** A zone-limited sub-admin edits their zones' orders, never the platform-wide cancellation money rule. */
export const needAllZones = (req, _res, next) => (req.admin?.isSuper || !req.admin?.zoneIds?.length
    ? next() : next(ApiError.forbidden('Only an admin with access to all zones can change the cancellation policy')));

export const createCancellationAdminRouter = ({ service = defaultService } = {}) => {
    const r = express.Router();

    const view = async () => {
        const [{ policy: effective, version, hash, overriddenByMaster }, base] = await Promise.all([service.resolve(), service.readStored()]);
        const own = base.policy;
        return {
            allowAfterAccept: own.allowAfterAccept,
            stopWhenPreparing: own.stopWhenPreparing,
            windowMinutes: own.afterAcceptWindowMinutes ?? 5,
            windowUnlimited: own.afterAcceptWindowMinutes === null,
            overriddenByMaster,
            inForce: { allowAfterAccept: effective.allowAfterAccept, windowMinutes: effective.afterAcceptWindowMinutes, stopWhenPreparing: effective.stopWhenPreparing },
            policy: toEdge(own),
            effectivePolicy: toEdge(effective),
            version: base.policy.version, effectiveHash: hash, effectiveVersion: version,
            updatedAt: base.updatedAt, updatedBy: base.updatedBy,
        };
    };

    r.get('/order-cancellation', need('settings'), asyncHandler(async (_req, res) => ok(res, await view())));

    r.put('/order-cancellation', need('settings', 'write'), needAllZones, asyncHandler(async (req, res) => {
        const body = parse(putBody, req.body);
        const { windowMinutes, version, reason, ...rest } = body;
        const patch = { ...rest };
        if (windowMinutes !== undefined) patch.afterAcceptWindowMinutes = windowMinutes === '' ? null : windowMinutes;
        if (!Object.keys(patch).length) throw ApiError.badRequest('Nothing to update');
        let out;
        try {
            out = await service.update(patch, { updatedBy: String(req.admin.id), reason: reason || 'Order cancellation page', ifVersion: version });
        } catch (err) {
            if (err.statusCode === 409) throw ApiError.conflict(err.message, { code: 'POLICY_CHANGED' });
            if (err.statusCode) throw ApiError.badRequest(err.message);
            throw err;
        }
        await recordAudit(req, 'cancellation_policy.update', {
            entity: 'setting', entityId: 'orders.cancellationPolicy',
            before: toEdge(out.before), after: toEdge(out.after), meta: { fromVersion: out.before.version, toVersion: out.after.version, reason: reason || '', fields: Object.keys(patch) },
        });
        ok(res, await view(), 'Saved. It applies to orders placed from now on; orders already placed keep the policy they were placed under.');
    }));

    r.get('/order-cancellation/history', need('settings'), asyncHandler(async (req, res) => {
        const { page, limit, skip } = pageOf(req.query, { def: 20, max: 100 });
        const filter = { action: { $in: ['cancellation_policy.update', 'settings.set'] }, entityId: /^orders\.(cancellationPolicy|cancel)/ };
        const [rows, total] = await Promise.all([AuditLog.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(), AuditLog.countDocuments(filter)]);
        ok(res, { history: rows.map((a) => ({ id: String(a._id), at: a.createdAt, action: a.action, by: a.actorName, key: a.entityId, before: a.before, after: a.after, meta: a.meta })), meta: metaOf(total, page, limit) });
    }));

    return r;
};
