import express from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { asyncHandler } from '../../platform/http/asyncHandler.js';
import { ApiError } from '../../platform/errors/ApiError.js';
import { requireRoles, ROLES } from '../auth/guards.js';
import { loadAdmin, need } from '../identity/adminGuard.js';
import { recordAudit } from '../audit/audit.js';
import { OrderPayment, ORDER_PAYMENT_STATUS } from './orderPayment.js';
import { WebhookEvent, WEBHOOK_STATUS } from './webhookEvent.js';
import { ReconciliationReport } from './reconciliation.js';
import { PaymentAlert, ALERT_KINDS, resolveAlertById } from './alerts.js';
import { CustomerWallet } from '../wallet/wallet.model.js';
import { getSummary, listMoves } from '../wallet/customerWallet.js';
import { Wallet } from '../wallet/wallet.js';
import { PayoutRequest } from '../wallet/payout.js';

/**
 * The admin's payments screens (mounted at /v1/admin/payments). Read-mostly: support and finance look things up here instead of
 * querying the database. Needs the `payments` permission (`payments.read` to look, `payments.write` to resolve an alert).
 *
 *   GET  /overview             open alerts, payment counts by status, failed webhooks, wallet and payout totals, last sweep per vertical
 *   GET  /orders               payment records (?status ?vertical ?method ?search=<order id | gateway order id | gateway payment id>)
 *   GET  /orders/:orderId      one record with its refunds and history
 *   GET  /webhooks             gateway events (?status ?event ?search=<event id | payment id | gateway order id>)
 *   GET  /webhooks/:eventId    one event with the result or error
 *   GET  /reconciliation       sweep reports (?vertical)
 *   GET  /alerts               (?status=open|resolved ?severity ?kind)
 *   POST /alerts/:id/resolve   { note } close an alert by hand
 *   GET  /wallets/:userId      a customer's wallet: balances and recent moves
 *
 * Amounts are integer paise in the records; each list row also carries the rupee figure for display.
 */
const ok = (res, data = null, message = 'OK', extra = {}) => res.status(200).json({ success: true, message, data, ...extra });
const str = (q, k, max = 120) => (typeof q?.[k] === 'string' ? q[k].trim().slice(0, max) : '');
const isId = (v) => typeof v === 'string' && /^[a-f\d]{24}$/i.test(v);
const oid = (v, label = 'id') => { if (!isId(v)) throw ApiError.badRequest(`Invalid ${label}`); return new mongoose.Types.ObjectId(v); };
const pageOf = (q, def = 25, max = 100) => {
    const n = (k, fb) => { const v = Number.parseInt(str(q, k, 12), 10); return Number.isFinite(v) ? v : fb; };
    const page = Math.min(Math.max(n('page', 1), 1), 1_000_000);
    const limit = Math.min(Math.max(n('limit', def), 1), max);
    return { page, limit, skip: (page - 1) * limit };
};
const meta = (total, page, limit) => ({ total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) });
const rupees = (paise) => Math.round(Number(paise) || 0) / 100;
const oneOf = (v, allowed) => (allowed.includes(v) ? v : '');

const presentPayment = (p) => ({ ...p, id: String(p._id), amount: rupees(p.amountPaise), paid: rupees(p.paidPaise), refunded: rupees(p.refundedPaise) });
const resolveBody = z.object({ note: z.string().trim().max(300).optional() }).strict();

export const createPaymentsAdminRouter = () => {
    const r = express.Router();

    r.get('/overview', need('payments'), asyncHandler(async (_req, res) => {
        const since = new Date(Date.now() - 30 * 86_400_000);
        const [byStatus, alerts, failedWebhooks, lastSweeps, customerWallets, earnerWallets, payouts] = await Promise.all([
            OrderPayment.aggregate([{ $match: { createdAt: { $gte: since } } }, { $group: { _id: '$status', count: { $sum: 1 }, paidPaise: { $sum: '$paidPaise' }, refundedPaise: { $sum: '$refundedPaise' } } }]),
            PaymentAlert.aggregate([{ $match: { status: 'open' } }, { $group: { _id: '$severity', count: { $sum: 1 } } }]),
            WebhookEvent.countDocuments({ status: WEBHOOK_STATUS.FAILED }),
            ReconciliationReport.aggregate([{ $sort: { ranAt: -1 } }, { $group: { _id: '$vertical', ranAt: { $first: '$ranAt' }, checked: { $first: '$checked' }, recovered: { $first: '$recovered' }, mismatches: { $first: { $size: '$mismatches' } }, problems: { $first: { $size: '$problems' } } } }]),
            CustomerWallet.aggregate([{ $group: { _id: null, holders: { $sum: 1 }, balancePaise: { $sum: '$balancePaise' } } }]),
            Wallet.aggregate([{ $group: { _id: '$ownerType', holders: { $sum: 1 }, balancePaise: { $sum: '$balancePaise' } } }]),
            PayoutRequest.aggregate([{ $match: { status: { $in: ['pending', 'approved'] } } }, { $group: { _id: '$status', count: { $sum: 1 }, amountPaise: { $sum: '$amountPaise' } } }]),
        ]);
        return ok(res, {
            windowDays: 30,
            payments: byStatus.map((s) => ({ status: s._id, count: s.count, paid: rupees(s.paidPaise), refunded: rupees(s.refundedPaise) })),
            openAlerts: Object.fromEntries(alerts.map((a) => [a._id, a.count])),
            failedWebhooks,
            lastReconciliation: lastSweeps.map((s) => ({ vertical: s._id, ranAt: s.ranAt, checked: s.checked, recovered: s.recovered, mismatches: s.mismatches, problems: s.problems })),
            customerWallets: { holders: customerWallets[0]?.holders ?? 0, balance: rupees(customerWallets[0]?.balancePaise) },
            earningsWallets: earnerWallets.map((w) => ({ ownerType: w._id, holders: w.holders, balance: rupees(w.balancePaise) })),
            payoutsWaiting: payouts.map((p) => ({ status: p._id, count: p.count, amount: rupees(p.amountPaise) })),
        });
    }));

    r.get('/orders', need('payments'), asyncHandler(async (req, res) => {
        const { page, limit, skip } = pageOf(req.query);
        const f = {};
        const status = oneOf(str(req.query, 'status', 30), Object.values(ORDER_PAYMENT_STATUS));
        if (status) f.status = status;
        const vertical = oneOf(str(req.query, 'vertical', 30), ['food', 'quickCommerce']);
        if (vertical) f.vertical = vertical;
        const method = oneOf(str(req.query, 'method', 20), ['cash', 'razorpay', 'razorpay_qr', 'wallet']);
        if (method) f.method = method;
        const search = str(req.query, 'search');
        if (search) f.$or = [...(isId(search) ? [{ orderId: oid(search) }, { userId: oid(search) }] : []), { 'gateway.orderId': search }, { 'gateway.paymentId': search }];
        const [rows, total] = await Promise.all([
            OrderPayment.find(f).select('-history').sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
            OrderPayment.countDocuments(f),
        ]);
        return ok(res, { payments: rows.map(presentPayment) }, 'Payments fetched', { meta: meta(total, page, limit) });
    }));

    r.get('/orders/:orderId', need('payments'), asyncHandler(async (req, res) => {
        const p = await OrderPayment.findOne({ orderId: oid(req.params.orderId, 'order id') }).lean();
        if (!p) throw ApiError.notFound('No payment record for this order');
        return ok(res, { payment: { ...presentPayment(p), refunds: p.refunds.map((x) => ({ ...x, amount: rupees(x.amountPaise) })), history: p.history.map((h) => ({ ...h, amount: rupees(h.amountPaise) })) } });
    }));

    r.get('/webhooks', need('payments'), asyncHandler(async (req, res) => {
        const { page, limit, skip } = pageOf(req.query);
        const f = {};
        const status = oneOf(str(req.query, 'status', 20), Object.values(WEBHOOK_STATUS));
        if (status) f.status = status;
        const event = str(req.query, 'event', 60);
        if (event) f.event = event;
        const search = str(req.query, 'search');
        if (search) f.$or = [{ eventId: search }, { gatewayPaymentId: search }, { gatewayOrderId: search }];
        const [rows, total] = await Promise.all([
            WebhookEvent.find(f).select('-result').sort({ receivedAt: -1 }).skip(skip).limit(limit).lean(),
            WebhookEvent.countDocuments(f),
        ]);
        return ok(res, { events: rows.map((e) => ({ ...e, id: String(e._id), amount: e.amountPaise == null ? null : rupees(e.amountPaise) })) }, 'Webhook events fetched', { meta: meta(total, page, limit) });
    }));

    r.get('/webhooks/:eventId', need('payments'), asyncHandler(async (req, res) => {
        const e = await WebhookEvent.findOne({ eventId: str({ v: req.params.eventId }, 'v', 200) }).lean();
        if (!e) throw ApiError.notFound('Event not found');
        return ok(res, { event: { ...e, id: String(e._id) } });
    }));

    r.get('/reconciliation', need('payments'), asyncHandler(async (req, res) => {
        const { page, limit, skip } = pageOf(req.query, 20, 100);
        const f = {};
        const vertical = oneOf(str(req.query, 'vertical', 30), ['food', 'quickCommerce']);
        if (vertical) f.vertical = vertical;
        const [rows, total] = await Promise.all([
            ReconciliationReport.find(f).sort({ ranAt: -1 }).skip(skip).limit(limit).lean(),
            ReconciliationReport.countDocuments(f),
        ]);
        return ok(res, { reports: rows.map((x) => ({ ...x, id: String(x._id) })) }, 'Reports fetched', { meta: meta(total, page, limit) });
    }));

    r.get('/alerts', need('payments'), asyncHandler(async (req, res) => {
        const { page, limit, skip } = pageOf(req.query);
        const f = { status: oneOf(str(req.query, 'status', 10), ['open', 'resolved']) || 'open' };
        const severity = oneOf(str(req.query, 'severity', 12), ['critical', 'warning', 'info']);
        if (severity) f.severity = severity;
        const kind = oneOf(str(req.query, 'kind', 40), ALERT_KINDS);
        if (kind) f.kind = kind;
        const [rows, total] = await Promise.all([
            PaymentAlert.find(f).sort({ lastAt: -1 }).skip(skip).limit(limit).lean(),
            PaymentAlert.countDocuments(f),
        ]);
        return ok(res, { alerts: rows.map((a) => ({ ...a, id: String(a._id) })) }, 'Alerts fetched', { meta: meta(total, page, limit) });
    }));

    r.post('/alerts/:id/resolve', need('payments', 'write'), asyncHandler(async (req, res) => {
        const id = oid(req.params.id, 'alert id');
        const parsed = resolveBody.safeParse(req.body ?? {});
        if (!parsed.success) throw ApiError.badRequest(parsed.error.issues[0].message);
        const a = await resolveAlertById(id, { by: req.admin.name || req.admin.id, note: parsed.data.note || '' });
        if (!a) throw ApiError.notFound('Alert not found or already resolved');
        await recordAudit(req, 'payments.alert.resolve', { entity: 'payment_alert', entityId: id });
        return ok(res, { alert: { ...a, id: String(a._id) } }, 'Alert resolved');
    }));

    r.get('/wallets/:userId', need('payments'), asyncHandler(async (req, res) => {
        const userId = oid(req.params.userId, 'user id');
        const { page, limit, skip } = pageOf(req.query, 20, 100);
        const [summary, { rows, total }] = await Promise.all([getSummary(userId), listMoves(userId, { skip, limit })]);
        return ok(res, { wallet: summary, transactions: rows }, 'Wallet fetched', { meta: meta(total, page, limit) });
    }));

    return r;
};

export const createPaymentsAdminMounts = ({ auth }) => [
    { path: '/v1/admin/payments', handlers: [auth.authenticate, requireRoles(ROLES.ADMIN), loadAdmin, createPaymentsAdminRouter()] },
];
