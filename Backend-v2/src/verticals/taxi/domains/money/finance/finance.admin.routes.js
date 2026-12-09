import express from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../../../../platform/http/asyncHandler.js';
import { ApiError } from '../../../../../platform/errors/ApiError.js';
import { recordAudit } from '../../../../../core/audit/audit.js';
import { can } from '../../../../../core/identity/permissions.js';
import { ok, parse, isId, qs, paginatorOf, adminChain, needAny } from '../../catalog/lib.js';
import { toPaise, parseRupees } from './finance.util.js';

/**
 * The admin finance routes (all `taxi_finance`: read to look, write to change anything; every change is audited):
 *
 *   /admin/wallet/drivers/withdrawals                 GET   one row per driver (status pending | completed | cancelled | all, search, page)
 *   /admin/wallet/drivers/withdrawals/request/:id     GET   the driver of that request, with all their requests
 *   /admin/wallet/drivers/withdrawals/:id/approve     PATCH|POST   pending -> approved
 *   /admin/wallet/drivers/withdrawals/:id/pay         PATCH|POST   approved -> paid, { reference }   (a MANUAL payout: nothing is sent to a bank)
 *   /admin/wallet/drivers/withdrawals/:id/reject      PATCH|POST   pending | approved -> rejected, { reason }; the hold goes back
 *   /admin/wallet/drivers/negative-balance            GET   drivers who owe the platform (search, page, summary.total_outstanding)
 *   /admin/wallet/drivers/:id/withdrawals | /history  GET   one driver's requests | ledger rows and balance
 *   /admin/wallet/drivers/:id/adjust                  POST  { amount, operation: credit|debit, description, requestId, allowNegative? }
 *   /admin/wallet/withdrawals                         GET   every request, flat (filters, totals)
 *   /admin/wallet/payments                            GET   passengers' payments (read only)
 *   /admin/dashboard/admin-earnings                   GET   summary, breakdowns and the settled rides, from the settlement records
 *   /admin/finance/overview                           GET   the Finance page: summary + ledger totals + daily series + withdrawals waiting
 *   /admin/payment-methods                            GET POST PATCH/:id DELETE/:id   payout methods drivers choose from
 *   /admin/rides/:id/refund (POST) and /refunds (GET)
 */
const F = 'taxi_finance';
const READ = needAny(F, 'read');
const WRITE = needAny(F, 'write');

const rupeeField = (label) => z.union([z.number(), z.string()]).transform((v, ctx) => {
    const n = parseRupees(v);
    if (n === null) { ctx.addIssue({ code: 'custom', message: `${label} must be a positive amount with at most 2 decimals` }); return z.NEVER; }
    return n;
});
const reasonField = z.string().trim().min(3, 'A reason is required').max(300);
const keyField = z.string().trim().regex(/^[A-Za-z0-9_-]{8,64}$/, 'requestId must be 8 to 64 letters, digits, - or _');

const payBody = z.object({ reference: z.string().trim().min(3, 'The payment reference is required').max(80), note: z.string().trim().max(200).optional() });
const rejectBody = z.object({ reason: reasonField });
const adjustBody = z.object({
    amount: rupeeField('Amount'), operation: z.string().optional(), payment_type: z.string().optional(),
    description: z.string().trim().min(3, 'A reason is required').max(200).optional(), remarks: z.string().trim().min(3).max(200).optional(),
    requestId: keyField, allowNegative: z.union([z.boolean(), z.literal('true')]).optional(),
}).superRefine((b, ctx) => {
    const op = String(b.operation || b.payment_type || '').toLowerCase();
    if (!['credit', 'add', 'debit', 'deduct', 'subtract'].includes(op)) ctx.addIssue({ code: 'custom', path: ['operation'], message: 'operation must be credit or debit' });
    if (!(b.description || b.remarks)) ctx.addIssue({ code: 'custom', path: ['description'], message: 'A reason is required' });
});
const refundBody = z.object({ amount: rupeeField('Amount').optional(), reason: z.string().trim().min(3, 'A reason is required').max(200), requestKey: keyField, confirm: z.union([z.literal(true), z.literal('true')], { errorMap: () => ({ message: 'Confirm the refund with confirm: true' }) }) });
const methodField = z.object({ type: z.string().trim().max(20).default('text'), name: z.string().trim().min(1).max(60), placeholder: z.string().trim().max(100).default(''), is_required: z.union([z.boolean(), z.number(), z.string()]).transform((v) => v === true || v === 1 || v === '1' || v === 'true').default(false) });
/** The panel's payout-method form posts the name as `method_name` (the old API's spelling). */
const withName = (b) => (b && typeof b === 'object' && b.name === undefined && b.method_name !== undefined ? { ...b, name: b.method_name } : b);
const methodBody = z.object({ name: z.string().trim().min(2, 'Name is too short').max(60), fields: z.array(methodField).max(12).default([]), active: z.boolean().optional() });

export const createFinanceAdminRouters = ({ auth, limiters, wallet, withdrawals, earnings, refunds, admin }) => {
    const chain = adminChain(auth);
    const sensitive = limiters?.sensitiveActionRateLimiter ? [limiters.sensitiveActionRateLimiter] : [];
    const phoneMasked = (req) => !can(req.admin, 'taxi_drivers', 'read');
    const idOf = (req) => { if (!isId(req.params.id)) throw ApiError.notFound('Not found'); return req.params.id; };
    const query = (req) => ({ page: qs(req.query, 'page', 8), limit: qs(req.query, 'limit', 4), search: qs(req.query, 'search', 60), status: qs(req.query, 'status', 20), from: qs(req.query, 'from', 40), to: qs(req.query, 'to', 40) });
    const audit = (req, action, id, after, meta) => recordAudit(req, `taxi.${action}`, { entity: action.split('.')[0], entityId: id, after, meta });

    // -------------------------------------------------------------------------------------------- /admin/wallet/drivers
    const drivers = express.Router();
    drivers.use(chain);

    drivers.get('/withdrawals', READ, asyncHandler(async (req, res) => {
        const q = query(req);
        const out = await withdrawals.listGrouped({ page: q.page, limit: q.limit, status: q.status || 'pending', search: q.search, phoneMasked: phoneMasked(req) });
        ok(res, { results: out.results, paginator: paginatorOf(out.total, out.page, out.limit) });
    }));
    drivers.get('/withdrawals/request/:id', READ, asyncHandler(async (req, res) => {
        const q = query(req);
        const driverId = await withdrawals.driverIdOfRequest(idOf(req));
        const out = await withdrawals.forDriver(driverId, { page: q.page, limit: q.limit, phoneMasked: phoneMasked(req) });
        ok(res, { driver: out.driver, results: out.results, paginator: paginatorOf(out.total, out.page, out.limit) });
    }));

    const act = (name, schema, run) => [WRITE, ...sensitive, asyncHandler(async (req, res) => {
        const id = idOf(req);
        const body = schema ? parse(schema, req.body) : {};
        const out = await run({ id, body, actor: { id: req.admin.id } });
        if (!out.duplicate) await audit(req, `withdrawal.${name}`, id, { status: out.request.status, amount: out.request.amount }, body.reference ? { reference: body.reference } : body.reason ? { reason: body.reason } : null);
        ok(res, { request: out.request, duplicate: out.duplicate }, out.duplicate ? `Already ${out.request.status}` : `Withdrawal ${name}`);
    })];
    const both = (path, handlers) => { drivers.patch(path, ...handlers); drivers.post(path, ...handlers); };
    both('/withdrawals/:id/approve', act('approved', null, ({ id, actor }) => withdrawals.approve(id, { actor })));
    both('/withdrawals/:id/pay', act('paid', payBody, ({ id, body, actor }) => withdrawals.pay(id, { actor, reference: body.reference, note: body.note })));
    both('/withdrawals/:id/reject', act('rejected', rejectBody, ({ id, body, actor }) => withdrawals.reject(id, { actor, reason: body.reason })));

    drivers.get('/negative-balance', READ, asyncHandler(async (req, res) => {
        const q = query(req);
        const out = await admin.negativeBalance({ page: q.page, limit: q.limit, search: q.search, phoneMasked: phoneMasked(req) });
        ok(res, { results: out.results, summary: out.summary, paginator: paginatorOf(out.total, out.page, out.limit) });
    }));
    drivers.get('/:id/withdrawals', READ, asyncHandler(async (req, res) => {
        const q = query(req);
        const out = await withdrawals.forDriver(idOf(req), { page: q.page, limit: q.limit, status: q.status, phoneMasked: phoneMasked(req) });
        ok(res, { driver: out.driver, results: out.results, paginator: paginatorOf(out.total, out.page, out.limit) });
    }));
    drivers.get('/:id/history', READ, asyncHandler(async (req, res) => {
        const q = query(req);
        const out = await admin.driverHistory(idOf(req), { page: q.page, limit: q.limit });
        ok(res, { results: out.results, balance: out.balance, paginator: paginatorOf(out.total, out.page, out.limit) });
    }));
    drivers.post('/:id/adjust', WRITE, ...sensitive, asyncHandler(async (req, res) => {
        const id = idOf(req);
        const b = parse(adjustBody, req.body);
        const credit = ['credit', 'add'].includes(String(b.operation || b.payment_type).toLowerCase());
        const paise = toPaise(b.amount) * (credit ? 1 : -1);
        const reason = b.description || b.remarks;
        const run = async () => {
            if (!credit && b.allowNegative !== true && b.allowNegative !== 'true') {
                const balance = await wallet.balancePaise(id);
                if (balance + paise < 0) throw ApiError.conflict('This would take the wallet below zero. Send allowNegative: true to do it anyway.', { code: 'WOULD_GO_NEGATIVE' });
            }
            return wallet.adjust({ driverId: id, amountPaise: paise, requestId: b.requestId, reason, actor: req.admin.id });
        };
        const out = await (credit ? run() : withdrawals.withLock(id, run)); // a debit and a withdrawal request must not read the same balance together
        if (out.applied) await audit(req, 'driverwallet.adjust', id, { amount: b.amount, operation: credit ? 'credit' : 'debit', balance: out.balance }, { reason, requestId: b.requestId });
        ok(res, { applied: out.applied, duplicate: !out.applied, balance: out.balance }, out.applied ? 'Wallet adjusted' : 'This adjustment was already applied');
    }));

    // -------------------------------------------------------------------------------------------- flat lists
    const flat = express.Router();
    flat.use(chain);
    flat.get('/', READ, asyncHandler(async (req, res) => {
        const q = query(req);
        const out = await withdrawals.listFlat({ ...q, driverId: qs(req.query, 'driver_id', 30), phoneMasked: phoneMasked(req) });
        ok(res, { results: out.results, totals: out.totals, paginator: paginatorOf(out.total, out.page, out.limit) });
    }));

    const payments = express.Router();
    payments.use(chain);
    payments.get('/', READ, asyncHandler(async (req, res) => {
        const q = query(req);
        const out = await admin.payments({ ...q, via: qs(req.query, 'via', 12) || qs(req.query, 'payment_method', 12), purpose: qs(req.query, 'purpose', 8), rideId: qs(req.query, 'ride_id', 30), userId: qs(req.query, 'user_id', 30), phoneMasked: !can(req.admin, 'taxi_users', 'read') });
        ok(res, { results: out.results, paginator: paginatorOf(out.total, out.page, out.limit) });
    }));

    // -------------------------------------------------------------------------------------------- earnings and the Finance page
    const filtersOf = (req) => ({ from: qs(req.query, 'from', 40), to: qs(req.query, 'to', 40), zone: qs(req.query, 'zone', 30), vehicle: qs(req.query, 'vehicle', 30), riderType: qs(req.query, 'riderType', 30), paymentMethod: qs(req.query, 'paymentMethod', 12), search: qs(req.query, 'search', 60) });
    const earn = express.Router();
    earn.use(chain);
    earn.get('/', READ, asyncHandler(async (req, res) => {
        const f = filtersOf(req); const q = query(req);
        const [summary, breakdowns, list] = await Promise.all([earnings.summary(f, { ledger: false }), earnings.breakdowns(f), earnings.list(f, { page: q.page, limit: q.limit, phoneMasked: { user: !can(req.admin, 'taxi_users', 'read'), driver: phoneMasked(req) } })]);
        ok(res, { summary, breakdowns, results: list.results, paginator: paginatorOf(list.total, list.page, list.limit) });
    }));

    const overview = express.Router();
    overview.use(chain);
    overview.get('/overview', READ, asyncHandler(async (req, res) => {
        const f = { from: qs(req.query, 'from', 40), to: qs(req.query, 'to', 40) };
        const [summary, daily, waiting, recent] = await Promise.all([
            earnings.summary(f), earnings.daily(f),
            withdrawals.listFlat({ status: 'pending', limit: 1 }), withdrawals.listFlat({ status: 'all', limit: 8, phoneMasked: phoneMasked(req) }),
        ]);
        ok(res, { summary, daily, withdrawalsWaiting: { count: waiting.total, amount: ((waiting.totals.pending?.amount || 0) + (waiting.totals.approved?.amount || 0)) }, recentWithdrawals: recent.results });
    }));

    // -------------------------------------------------------------------------------------------- payout methods
    const methods = express.Router();
    methods.use(chain);
    methods.get('/', READ, asyncHandler(async (req, res) => ok(res, { results: await admin.listMethods({ search: qs(req.query, 'search', 60) }) })));
    methods.post('/', WRITE, asyncHandler(async (req, res) => {
        const m = await admin.createMethod(parse(methodBody, withName(req.body)));
        await audit(req, 'paymentmethod.create', m.id, { name: m.name });
        ok(res, m, 'Payment method created', 201);
    }));
    methods.patch('/:id', WRITE, asyncHandler(async (req, res) => {
        const patch = parse(methodBody.partial(), withName(req.body));
        const m = await admin.updateMethod(idOf(req), patch);
        await audit(req, 'paymentmethod.update', m.id, { name: m.name, active: m.active });
        ok(res, m, 'Payment method updated');
    }));
    methods.delete('/:id', WRITE, asyncHandler(async (req, res) => {
        const id = idOf(req);
        await admin.deleteMethod(id);
        await audit(req, 'paymentmethod.delete', id, null);
        ok(res, { deleted: true }, 'Payment method deleted');
    }));

    // -------------------------------------------------------------------------------------------- refunds of a ride
    const rides = express.Router();
    rides.use(chain);
    rides.get('/:id/refunds', READ, asyncHandler(async (req, res) => ok(res, { payments: await admin.refundsOfRide(idOf(req)) })));
    rides.post('/:id/refund', WRITE, ...sensitive, asyncHandler(async (req, res) => {
        const id = idOf(req);
        const b = parse(refundBody, req.body);
        const { paymentId } = await admin.rideRefundTarget(id);
        const out = await refunds.refundPayment({ paymentId, amountPaise: b.amount === undefined ? null : toPaise(b.amount), reason: b.reason, requestKey: `admin:${b.requestKey}`, actor: req.admin.id });
        if (out.applied) await audit(req, 'ride.refund', id, { amount: out.refund.amountPaise / 100, status: out.refund.status }, { reason: b.reason, paymentId });
        ok(res, { applied: out.applied, duplicate: !out.applied, refund: { amount: out.refund.amountPaise / 100, status: out.refund.status }, payments: await admin.refundsOfRide(id) }, out.applied ? 'Refund made' : 'This refund was already made');
    }));

    return { drivers, flat, payments, earn, overview, methods, rides };
};
