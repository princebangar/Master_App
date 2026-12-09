import express from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { need } from '../../../../core/identity/adminGuard.js';
import { recordAudit } from '../../../../core/audit/audit.js';
import { sessions as defaultSessions } from '../../../../core/auth/sessions.js';
import { privateLink } from '../../../../core/files/storage.js';
import { tellAccount } from '../../../../core/notifications/accountNotice.js';
import { SVWorker } from '../worker/worker.model.js';
import { ratingOf } from '../worker/worker.service.js';
import { SVService } from '../catalog/catalog.models.js';
import { ok, parse, oid, isId, qs, pageOf, metaOf, searchRe } from './lib/kit.js';

/**
 * Workers (admin). Under /v1/services/admin, permission `sv_workers`.
 *
 *   GET  /workers                                list      ?status= &search= (name or phone) &serviceId= &page= &limit=
 *   GET  /workers/:id                            one worker with document links (valid a few minutes) and the services they give
 *   POST /workers/:id/approve                    pending or turned-away -> approved; documents not yet turned away are accepted with it
 *   POST /workers/:id/reject          { reason } the whole application is turned away; the worker may send it again
 *   POST /workers/:id/documents/:key/approve
 *   POST /workers/:id/documents/:key/reject  { reason }   one document is turned away; only that one is sent again
 *   POST /workers/:id/suspend         { reason } signs the worker out at once; they get no new jobs
 *   POST /workers/:id/reactivate
 *   PUT  /workers/:id/services        { serviceIds }   replace the services this worker gives
 *
 * The worker is told about each decision on their own account (a push and an inbox row, best effort): approved, turned away, one document
 * turned away, suspended, active again.
 *
 * Every state change is one conditional update (it only applies from the states that allow it), so two admins pressing at once
 * cannot both win and a double click cannot change twice.
 */
const PARTNER = { partner: 'worker' }; // the partner sign-in a tap on these notifications opens
const STATUSES = ['pending', 'approved', 'rejected', 'suspended', 'deactivated'];
const reason = z.object({ reason: z.string().trim().min(3, 'Write a reason (at least 3 characters)').max(300) }).strip();
const idsBody = z.object({ serviceIds: z.array(z.string()).min(0).max(200) }).strip();

export const createWorkersAdminRouter = ({ sessions = defaultSessions, invalidate = () => {}, now = () => new Date(), tell = tellAccount } = {}) => {
    const r = express.Router();

    const present = (w, names = new Map()) => ({
        id: String(w._id), name: w.name, phone: w.phone, email: w.email || '', city: w.city || '', address: w.address || '',
        profilePhoto: w.profilePhoto || '', status: w.status, rejectionReason: w.rejectionReason || '', suspendedReason: w.suspendedReason || '',
        isOnline: !!w.isOnline, cancelCount: w.cancelCount || 0, rating: ratingOf(w), ratingCount: w.ratingCount || 0,
        serviceIds: (w.serviceIds || []).map(String), serviceNames: (w.serviceIds || []).map((id) => names.get(String(id))).filter(Boolean),
        createdAt: w.createdAt, approvedAt: w.approvedAt || null,
        documents: (w.documents || []).map((d) => ({ key: d.key, label: d.label, status: d.status, rejectionReason: d.rejectionReason || '', uploadedAt: d.uploadedAt, url: privateLink(d.file) })),
        // where withdrawals go; the account number is shown by its last 4 digits only
        bank: w.bank?.accountNumber ? { holderName: w.bank.holderName || '', accountNumberLast4: String(w.bank.accountNumber).slice(-4), ifsc: w.bank.ifsc || '', upiId: w.bank.upiId || '' } : null,
    });
    const nameMap = async (workers) => {
        const ids = [...new Set(workers.flatMap((w) => (w.serviceIds || []).map(String)))];
        if (!ids.length) return new Map();
        const rows = await SVService.find({ _id: { $in: ids.map((i) => new mongoose.Types.ObjectId(i)) } }).select('name').lean();
        return new Map(rows.map((s) => [String(s._id), s.name]));
    };
    const load = async (id) => {
        const w = await SVWorker.findOne({ _id: oid(id, 'worker id'), deletedAt: null }).select('+bank').lean();
        if (!w) throw ApiError.notFound('Worker not found');
        return w;
    };
    const one = async (id) => { const w = await load(id); return present(w, await nameMap([w])); };
    const audit = (req, action, w, extra = {}) => recordAudit(req, `svWorker.${action}`, { entity: 'svWorker', entityId: w._id, after: { name: w.name, ...extra } });
    /** Applies `update` only when the worker is in one of `from`; otherwise says what state they are in. */
    const transition = async (id, from, update, what) => {
        const doc = await SVWorker.findOneAndUpdate({ _id: oid(id, 'worker id'), deletedAt: null, status: { $in: from } }, update, { new: true }).lean();
        if (doc) return doc;
        const w = await load(id);
        throw ApiError.conflict(`This worker is ${w.status}, so they cannot be ${what}.`, { code: 'BAD_STATE', details: { status: w.status } });
    };

    r.get('/workers', need('sv_workers'), asyncHandler(async (req, res) => {
        const { page, limit, skip } = pageOf(req.query, { def: 30, max: 200 });
        const filter = { deletedAt: null };
        const st = qs(req.query, 'status', 20);
        if (STATUSES.includes(st)) filter.status = st;
        const sid = qs(req.query, 'serviceId', 40);
        if (sid) filter.serviceIds = oid(sid, 'service id');
        const s = searchRe(qs(req.query, 'search'));
        if (s) filter.$or = [{ name: s }, { phone: s }];
        const [rows, total, counts] = await Promise.all([
            SVWorker.find(filter).select('+bank').sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
            SVWorker.countDocuments(filter),
            SVWorker.aggregate([{ $match: { deletedAt: null } }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
        ]);
        const names = await nameMap(rows);
        ok(res, { workers: rows.map((w) => present(w, names)), total, page, limit, meta: metaOf(total, page, limit), counts: Object.fromEntries(counts.map((c) => [c._id, c.n])) });
    }));

    r.get('/workers/:id', need('sv_workers'), asyncHandler(async (req, res) => ok(res, { worker: await one(req.params.id) })));

    r.post('/workers/:id/approve', need('sv_workers', 'write'), asyncHandler(async (req, res) => {
        const w0 = await load(req.params.id);
        const bad = (w0.documents || []).filter((d) => d.status === 'rejected');
        if (bad.length) throw ApiError.badRequest(`A document was turned away and not sent again: ${bad.map((d) => d.label || d.key).join(', ')}`, { code: 'DOCUMENT_REJECTED' });
        if (!(w0.serviceIds || []).length) throw ApiError.badRequest('This worker gives no services yet. Add at least one first.', { code: 'NO_SERVICES' });
        const w = await transition(req.params.id, ['pending', 'rejected'], {
            $set: { status: 'approved', rejectionReason: '', approvedAt: now(), reviewedBy: req.admin.id },
        }, 'approved');
        await SVWorker.updateOne({ _id: w._id }, { $set: { 'documents.$[].status': 'approved', 'documents.$[].rejectionReason': '' } }); // none was turned away (checked above)
        invalidate('WORKER', req.params.id);
        await audit(req, 'approve', w);
        await tell('WORKER', w._id, { title: 'Approved as a Service Partner', message: `Hi ${w.name}, your Service Partner account is approved. Tap to sign in and start getting jobs.`, kind: 'worker_approved', data: PARTNER });
        ok(res, { worker: await one(req.params.id) }, 'Worker approved');
    }));

    r.post('/workers/:id/reject', need('sv_workers', 'write'), asyncHandler(async (req, res) => {
        const { reason: why } = parse(reason, req.body);
        const w = await transition(req.params.id, ['pending'], { $set: { status: 'rejected', rejectionReason: why, reviewedBy: req.admin.id } }, 'turned away');
        await audit(req, 'reject', w, { reason: why });
        await tell('WORKER', w._id, { title: 'Service Partner application not approved', message: `Hi ${w.name}, your Service Partner application was not approved. Reason: ${why}. Tap to fix it and send it again.`, kind: 'worker_rejected', data: PARTNER });
        ok(res, { worker: await one(req.params.id) }, 'Application turned away');
    }));

    const docState = (to) => asyncHandler(async (req, res) => {
        const key = String(req.params.key || '').toLowerCase();
        const body = to === 'rejected' ? parse(reason, req.body) : { reason: '' };
        const w0 = await load(req.params.id);
        if (!['pending', 'rejected'].includes(w0.status)) throw ApiError.conflict(`This worker is ${w0.status}; documents can only be reviewed while the application is open.`, { code: 'BAD_STATE' });
        const upd = await SVWorker.findOneAndUpdate(
            { _id: w0._id, deletedAt: null, status: { $in: ['pending', 'rejected'] }, documents: { $elemMatch: { key } } },
            { $set: { 'documents.$.status': to, 'documents.$.rejectionReason': body.reason } }, { new: true },
        ).lean();
        if (!upd) throw ApiError.notFound('That document was not found');
        await audit(req, `document.${to}`, upd, { document: key, reason: body.reason });
        if (to === 'rejected') await tell('WORKER', upd._id, { title: 'Service Partner: a document needs to be sent again', message: `Hi ${upd.name}, ${(upd.documents || []).find((d) => d.key === key)?.label || key}: ${body.reason}. Tap to send it again.`, kind: 'worker_document_rejected', data: PARTNER });
        ok(res, { worker: await one(req.params.id) }, to === 'approved' ? 'Document accepted' : 'Document turned away');
    });
    r.post('/workers/:id/documents/:key/approve', need('sv_workers', 'write'), docState('approved'));
    r.post('/workers/:id/documents/:key/reject', need('sv_workers', 'write'), docState('rejected'));

    r.post('/workers/:id/suspend', need('sv_workers', 'write'), asyncHandler(async (req, res) => {
        const { reason: why } = parse(reason, req.body);
        const w = await transition(req.params.id, ['approved'], { $set: { status: 'suspended', suspendedReason: why, isOnline: false } }, 'suspended');
        await sessions.revokeAll(w._id, 'WORKER');
        invalidate('WORKER', req.params.id);
        await audit(req, 'suspend', w, { reason: why });
        await tell('WORKER', w._id, { title: 'Service Partner account suspended', message: `Hi ${w.name}, your Service Partner account is suspended. Reason: ${why}. Contact support if you think this is a mistake.`, kind: 'worker_suspended', data: PARTNER });
        ok(res, { worker: await one(req.params.id) }, 'Worker suspended');
    }));

    r.post('/workers/:id/reactivate', need('sv_workers', 'write'), asyncHandler(async (req, res) => {
        const w = await transition(req.params.id, ['suspended'], { $set: { status: 'approved', suspendedReason: '' } }, 'reactivated');
        invalidate('WORKER', req.params.id);
        await audit(req, 'reactivate', w);
        await tell('WORKER', w._id, { title: 'Service Partner account active again', message: `Hi ${w.name}, your Service Partner account is active again. Tap to sign in and get jobs.`, kind: 'worker_reactivated', data: PARTNER });
        ok(res, { worker: await one(req.params.id) }, 'Worker reactivated');
    }));

    r.put('/workers/:id/services', need('sv_workers', 'write'), asyncHandler(async (req, res) => {
        const { serviceIds } = parse(idsBody, req.body);
        const ids = [...new Set(serviceIds)];
        if (ids.some((i) => !isId(i))) throw ApiError.badRequest('One of the services is not valid');
        const w0 = await load(req.params.id);
        if (w0.status === 'approved' && ids.length === 0) throw ApiError.badRequest('An approved worker must give at least one service. Suspend the worker instead.', { code: 'NO_SERVICES' });
        if (ids.length && (await SVService.countDocuments({ _id: { $in: ids.map((i) => oid(i)) }, deletedAt: null })) !== ids.length) throw ApiError.badRequest('One of the services does not exist');
        await SVWorker.updateOne({ _id: w0._id }, { $set: { serviceIds: ids.map((i) => oid(i)) } });
        await audit(req, 'services', w0, { count: ids.length });
        ok(res, { worker: await one(req.params.id) }, 'Services updated');
    }));

    return r;
};
