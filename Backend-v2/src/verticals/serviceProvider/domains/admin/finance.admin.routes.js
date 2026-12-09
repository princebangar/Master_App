import express from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { need } from '../../../../core/identity/adminGuard.js';
import { recordAudit } from '../../../../core/audit/audit.js';
import { ok, parse, qs, pageOf } from './lib/kit.js';

/**
 * Money (admin). Under /v1/services/admin, permission `sv_finance`.
 *
 *   GET  /finance/summary                   what was earned (online / cash), commission, what workers are owed and owe, who is over the cash limit
 *   GET  /payouts                           ?status=pending|approved|processed|rejected   workers' withdrawal requests
 *   POST /payouts/:id/approve
 *   POST /payouts/:id/process   { reference }   the money was sent; the bank / UPI reference is kept
 *   POST /payouts/:id/reject    { reason }      the amount goes back to the worker's wallet
 *   POST /workers/:id/cash-deposit { amount, method?, note?, requestId? }   cash received from a worker who owed commission
 */
const PAYOUT_STATUS = ['pending', 'approved', 'processed', 'rejected'];
const reasonBody = z.object({ reason: z.string().trim().min(3, 'Write a reason (at least 3 characters)').max(300) }).strip();
const refBody = z.object({ reference: z.string().trim().min(3, 'Enter the bank or UPI reference').max(120) }).strip();

export const createFinanceAdminRouter = ({ money }) => {
    const r = express.Router();
    r.get('/finance/summary', need('sv_finance'), asyncHandler(async (_req, res) => ok(res, { summary: await money.summary() })));

    r.get('/payouts', need('sv_finance'), asyncHandler(async (req, res) => {
        const { page, limit } = pageOf(req.query, { def: 30, max: 100 });
        const st = qs(req.query, 'status', 20);
        ok(res, { ...(await money.payoutRows({ status: PAYOUT_STATUS.includes(st) ? st : undefined, page, limit })), page, limit });
    }));
    const act = (action, schema) => asyncHandler(async (req, res) => {
        const body = schema ? parse(schema, req.body) : {};
        const p = await money.resolve(req.params.id, action, { by: String(req.admin.id), reason: body.reason, reference: body.reference });
        await recordAudit(req, `svPayout.${action}`, { entity: 'svPayout', entityId: req.params.id, after: { amount: p.amount, status: p.status } });
        ok(res, { payout: p }, action === 'process' ? 'Marked as paid' : action === 'reject' ? 'Withdrawal turned down' : 'Withdrawal approved');
    });
    r.post('/payouts/:id/approve', need('sv_finance', 'write'), act('approve'));
    r.post('/payouts/:id/process', need('sv_finance', 'write'), act('process', refBody));
    r.post('/payouts/:id/reject', need('sv_finance', 'write'), act('reject', reasonBody));

    r.post('/workers/:id/cash-deposit', need('sv_finance', 'write'), asyncHandler(async (req, res) => {
        if (!req.body || typeof req.body !== 'object') throw ApiError.badRequest('Send the amount');
        const out = await money.cashDeposit(req.params.id, req.body, String(req.admin.id));
        await recordAudit(req, 'svWorker.cashDeposit', { entity: 'svWorker', entityId: req.params.id, after: { amount: req.body.amount, due: out.due } });
        ok(res, out, 'Cash deposit recorded');
    }));
    return r;
};
