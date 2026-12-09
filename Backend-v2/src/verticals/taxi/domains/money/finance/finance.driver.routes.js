import express from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../../../../platform/http/asyncHandler.js';
import { ApiError } from '../../../../../platform/errors/ApiError.js';
import { sendResponse } from '../../../../../platform/http/response.js';
import { requireRoles, requireApprovedDriver, ROLES } from '../../../../../core/auth/guards.js';
import { parse, isId } from '../../catalog/lib.js';
import { parseRupees } from './finance.util.js';

/**
 * The driver app's side of withdrawals (mounted at /v1/taxi/drivers/wallet/withdrawals and .../payment-methods):
 *
 *   POST   /          { amount, payment_method?, payment_details? }   ask for money out of the wallet. `Idempotency-Key` makes a retry the same request.
 *   GET    /          the driver's own requests (page, limit, status)
 *   PATCH  /:id/cancel   cancel a request that is still pending (the hold goes back)
 *   GET    /payment-methods   the payout methods the admin has switched on, with the details each one asks for
 *
 * An approved driver only, and only their own requests: the driver id always comes from the token, never from the body or the path.
 */
const amountField = z.union([z.number(), z.string()]).transform((v, ctx) => {
    const n = parseRupees(v);
    if (n === null) { ctx.addIssue({ code: 'custom', message: 'Enter a valid withdrawal amount (at most 2 decimals).' }); return z.NEVER; }
    return n;
});
const body = z.object({
    amount: amountField, payment_method: z.string().trim().max(60).optional(),
    payment_details: z.record(z.union([z.string().max(120), z.number()])).optional(),
});

export const createDriverFinanceRouters = ({ auth, limiters, withdrawals, admin }) => {
    const guard = [auth.authenticate, requireRoles(ROLES.DRIVER), requireApprovedDriver];
    const sensitive = limiters?.sensitiveActionRateLimiter ? [limiters.sensitiveActionRateLimiter] : [];
    const reads = limiters?.apiRateLimiter ? [limiters.apiRateLimiter] : [];
    const uid = (req) => req.user.userId;

    const idempotencyKey = (req) => {
        const h = req.headers['idempotency-key'];
        if (h === undefined) return null;
        const v = Array.isArray(h) ? h[0] : h;
        if (!/^[A-Za-z0-9_-]{8,80}$/.test(String(v))) throw ApiError.badRequest('Idempotency-Key must be 8 to 80 letters, digits, - or _');
        return String(v);
    };

    const r = express.Router();
    r.use(...guard);
    r.post('/', ...sensitive, asyncHandler(async (req, res) => {
        const b = parse(body, req.body);
        const method = await admin.resolveMethod(b.payment_method);
        admin.checkDetails(method, b.payment_details);
        const out = await withdrawals.request({ driverId: uid(req), amount: b.amount, paymentMethod: method?.name || b.payment_method || 'bank_transfer', paymentDetails: b.payment_details ?? null, idempotencyKey: idempotencyKey(req) });
        sendResponse(res, out.duplicate ? 200 : 201, out.duplicate ? 'Withdrawal request already received' : 'Withdrawal request sent', { request: out.request, duplicate: out.duplicate });
    }));
    r.get('/', ...reads, asyncHandler(async (req, res) => {
        const out = await withdrawals.listForDriver(uid(req), { page: req.query.page, limit: req.query.limit, status: typeof req.query.status === 'string' ? req.query.status : '' });
        sendResponse(res, 200, 'OK', { results: out.results, paginator: { total: out.total, current_page: out.page, per_page: out.limit, last_page: Math.max(1, Math.ceil(out.total / out.limit)) } });
    }));
    r.patch('/:id/cancel', ...sensitive, asyncHandler(async (req, res) => {
        if (!isId(req.params.id)) throw ApiError.notFound('Withdrawal request not found');
        const out = await withdrawals.cancelByDriver(uid(req), req.params.id);
        sendResponse(res, 200, out.duplicate ? 'Already cancelled' : 'Withdrawal request cancelled', { request: out.request, duplicate: out.duplicate });
    }));

    const methods = express.Router();
    methods.use(auth.authenticate, requireRoles(ROLES.DRIVER));
    methods.get('/', ...reads, asyncHandler(async (_req, res) => sendResponse(res, 200, 'OK', { results: await admin.listMethods({ activeOnly: true }) })));

    return { withdrawals: r, methods };
};
