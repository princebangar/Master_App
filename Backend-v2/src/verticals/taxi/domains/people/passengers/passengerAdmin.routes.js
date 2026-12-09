import express from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../../../../platform/http/asyncHandler.js';
import { recordAudit } from '../../../../../core/audit/audit.js';
import { ok, parse, qs, pageOf, paginatorOf, adminChain, needAny } from '../../catalog/lib.js';

/**
 * Admin routes for Taxi passengers, under /api/v1/taxi/admin. Sign-in as an admin, then `taxi_users` (read to look, write to
 * change); money moves need `taxi_finance` write. A food admin, a customer or a driver is refused before any route runs.
 *
 *   GET    /admin/users                 ?page&limit&search&status=active|inactive     -> { results, paginator }
 *   POST   /admin/users                 create (no password: the person signs in with a code)
 *   POST   /admin/users/bulk-import     { users: [ { name, email, phone|mobile, gender, country|countryCode } ] } up to 500
 *   GET    /admin/users/delete-requests          PATCH .../:id/approve   PATCH .../:id/reject { adminNote }
 *   GET    /admin/users/:id             PATCH /:id (name, email, phone, gender, profileImage, active)   PATCH /:id/status { active, reason }
 *   DELETE /admin/users/:id             anonymise (never a hard delete)
 *   GET    /admin/users/:id/requests | /wallet-history | /subscriptions
 *   GET    /admin/wallet/users/:id/history        POST /admin/wallet/users/:id/adjust { amount, payment_type: credit|debit, remarks, requestId }
 */
const READ = 'taxi_users';
const WRITE = 'taxi_users';

const flag = z.union([z.boolean(), z.number(), z.string()]).transform((v) => v === true || v === 1 || v === '1' || v === 'true');
const text = (max) => z.string().max(max);

const createBody = z.object({
    name: text(200), phone: z.union([text(40), z.number()]).optional(), mobile: z.union([text(40), z.number()]).optional(),
    email: text(254).optional(), gender: text(30).optional(), profileImage: z.union([text(2000), z.null()]).optional(), active: flag.optional(),
}).strip(); // `password`, `password_confirmation` and anything else the old form sent are dropped on purpose
const patchBody = z.object({
    name: text(200).optional(), phone: z.union([text(40), z.number()]).optional(), mobile: z.union([text(40), z.number()]).optional(),
    email: text(254).optional(), gender: text(30).optional(), profileImage: z.union([text(2000), z.null()]).optional(), active: flag.optional(),
    reason: text(300).optional(),
}).strip();
const statusBody = z.object({ active: flag, reason: text(300).optional() }).strip();
const rejectBody = z.object({ adminNote: text(500).optional(), note: text(500).optional() }).strip();
const bulkBody = z.object({ users: z.array(z.unknown()).min(1) }).strip();
const adjustBody = z.object({
    amount: z.coerce.number().finite(), payment_type: z.enum(['credit', 'debit']),
    remarks: text(300).optional(), requestId: z.string().trim().regex(/^[A-Za-z0-9-]{8,64}$/, 'requestId is not valid').optional(),
}).strip();

const clean = (s) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 300);

export const createPassengerAdminRouter = ({ admin }) => {
    const r = express.Router();
    const audit = (req, action, entityId, extra = {}) => recordAudit(req, action, { entity: 'taxi_passenger', entityId, ...extra });
    const page = (req, def = 20) => pageOf(req.query, { def, max: 100 });

    r.get('/', needAny(READ), asyncHandler(async (req, res) => {
        const p = page(req);
        const status = qs(req.query, 'status', 12).toLowerCase();
        const { results, total } = await admin.list({ ...p, search: qs(req.query, 'search', 80), status: ['active', 'inactive'].includes(status) ? status : '' });
        ok(res, { results, paginator: paginatorOf(total, p.page, p.limit) });
    }));

    r.post('/bulk-import', needAny(WRITE, 'write'), asyncHandler(async (req, res) => {
        const body = parse(bulkBody, req.body);
        const out = await admin.bulkImport(body.users);
        await audit(req, 'taxi.passenger.bulk_import', '', { meta: { rows: body.users.length, created: out.created_count, skipped: out.skipped_count, errors: out.error_count } });
        ok(res, out, `Imported ${out.created_count}, skipped ${out.skipped_count}, errors ${out.error_count}`, out.created_count ? 201 : 200);
    }));

    r.get('/delete-requests', needAny(READ), asyncHandler(async (req, res) => {
        const p = page(req, 50);
        const { results, total } = await admin.deletionRequests(p);
        ok(res, { results, paginator: paginatorOf(total, p.page, p.limit) });
    }));
    r.patch('/delete-requests/:id/approve', needAny(WRITE, 'write'), asyncHandler(async (req, res) => {
        const out = await admin.approveDeletion(req.params.id, req.admin.id);
        await audit(req, 'taxi.passenger.deletion_approve', out.id, { before: out.before });
        ok(res, { id: out.id }, 'Delete request approved');
    }));
    r.patch('/delete-requests/:id/reject', needAny(WRITE, 'write'), asyncHandler(async (req, res) => {
        const b = parse(rejectBody, req.body);
        const out = await admin.rejectDeletion(req.params.id, req.admin.id, b.adminNote ?? b.note ?? '');
        await audit(req, 'taxi.passenger.deletion_reject', out.id, { meta: { adminNote: out.adminNote } });
        ok(res, { id: out.id }, 'Delete request rejected');
    }));

    r.post('/', needAny(WRITE, 'write'), asyncHandler(async (req, res) => {
        const user = await admin.create(parse(createBody, req.body));
        await audit(req, 'taxi.passenger.create', user._id, { after: { name: user.name, phone: user.phone, active: user.active } });
        ok(res, user, 'Passenger created', 201);
    }));

    r.get('/:id', needAny(READ), asyncHandler(async (req, res) => ok(res, await admin.get(req.params.id))));

    r.patch('/:id', needAny(WRITE, 'write'), asyncHandler(async (req, res) => {
        const b = parse(patchBody, req.body);
        const { reason, active, ...fields } = b;
        let result = null;
        if (Object.keys(fields).length) result = await admin.update(req.params.id, fields);
        let state = null;
        if (active !== undefined) state = await admin.setActive(req.params.id, active, { reason: clean(reason) });
        if (!result && !state) return ok(res, await admin.get(req.params.id));
        if (result) await audit(req, 'taxi.passenger.update', req.params.id, { before: { name: result.before.name, phone: result.before.phone, email: result.before.email }, after: { name: result.after.name, phone: result.after.phone, email: result.after.email } });
        if (state?.changed) await audit(req, active ? 'taxi.passenger.activate' : 'taxi.passenger.deactivate', req.params.id, { meta: { reason: clean(reason) } });
        ok(res, state?.after ?? result.after, 'Passenger updated');
    }));

    r.patch('/:id/status', needAny(WRITE, 'write'), asyncHandler(async (req, res) => {
        const b = parse(statusBody, req.body);
        const state = await admin.setActive(req.params.id, b.active, { reason: clean(b.reason) });
        if (state.changed) await audit(req, b.active ? 'taxi.passenger.activate' : 'taxi.passenger.deactivate', req.params.id, { meta: { reason: clean(b.reason) } });
        ok(res, state.after, b.active ? 'Passenger activated' : 'Passenger deactivated');
    }));

    r.delete('/:id', needAny(WRITE, 'write'), asyncHandler(async (req, res) => {
        const out = await admin.remove(req.params.id);
        await audit(req, 'taxi.passenger.delete', out.id, { before: out.before });
        ok(res, { id: out.id, deleted: true }, 'Passenger deleted');
    }));

    r.get('/:id/requests', needAny(READ), asyncHandler(async (req, res) => {
        const p = page(req);
        const { results, total } = await admin.rides(req.params.id, p);
        ok(res, { results, paginator: paginatorOf(total, p.page, p.limit) });
    }));
    r.get('/:id/subscriptions', needAny(READ), asyncHandler(async (req, res) => ok(res, await admin.subscriptions(req.params.id))));
    r.get('/:id/wallet-history', needAny(READ), asyncHandler(async (req, res) => {
        const p = page(req, 50);
        const { total, ...rest } = await admin.walletHistory(req.params.id, p);
        ok(res, { ...rest, paginator: paginatorOf(total, p.page, p.limit) });
    }));
    return r;
};

/** /admin/wallet/users/:id/... (the path the Taxi panel's wallet screens and the passenger page already call). */
export const createPassengerWalletRouter = ({ admin }) => {
    const r = express.Router();
    r.get('/:id/history', needAny(['taxi_users', 'taxi_finance']), asyncHandler(async (req, res) => {
        const p = pageOf(req.query, { def: 50, max: 100 });
        const { total, ...rest } = await admin.walletHistory(req.params.id, p);
        ok(res, { ...rest, paginator: paginatorOf(total, p.page, p.limit) });
    }));
    r.post('/:id/adjust', needAny('taxi_finance', 'write'), asyncHandler(async (req, res) => {
        const b = parse(adjustBody, req.body);
        const out = await admin.adjustWallet(req.params.id, { amount: b.amount, type: b.payment_type, remarks: b.remarks, requestId: b.requestId }, req.admin.id);
        if (out.applied) await recordAudit(req, `taxi.passenger.wallet_${out.type}`, { entity: 'taxi_passenger', entityId: req.params.id, meta: { amount: out.amount, key: out.key, remarks: clean(b.remarks) } });
        ok(res, { balance: out.balance, amount: out.amount, type: out.type, alreadyApplied: out.alreadyApplied }, out.alreadyApplied ? 'This adjustment was already applied' : 'Wallet updated', out.alreadyApplied ? 200 : 201);
    }));
    return r;
};

export const passengerAdminChain = adminChain;
