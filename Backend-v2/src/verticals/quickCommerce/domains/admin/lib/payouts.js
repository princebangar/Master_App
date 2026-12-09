import { z } from 'zod';
import { asyncHandler } from '../../../../../platform/http/asyncHandler.js';
import { ApiError } from '../../../../../platform/errors/ApiError.js';
import { recordAudit } from '../../../../../core/audit/audit.js';
import { fromPaise } from '../../../../../core/ledger/ledger.js';
import { PayoutRequest, resolvePayout } from '../../../../../core/wallet/payout.js';
import { tellAccount, payoutWords } from '../../../../../core/notifications/accountNotice.js';
import { ok, parse, oid, qs, pageOf, metaOf, searchRe } from './kit.js';

const mask = (v) => (v ? `${'�'.repeat(Math.max(0, String(v).length - 4))}${String(v).slice(-4)}` : v);

/**
 * Withdrawal (payout) requests as the admin screens list and decide them, for riders and for restaurants. Every decision
 * goes through core/wallet/payout.resolvePayout: one conditional update per step, so approving twice pays once.
 */
export const payoutStatus = { pending: 'Pending', approved: 'Approved', processed: 'Processed', rejected: 'Rejected', cancelled: 'Cancelled' };
export const listPayouts = (ownerType, Owner, nameOf) => asyncHandler(async (req, res) => {
    const { page, limit, skip } = pageOf(req.query, { def: 100, max: 500 });
    const filter = { ownerType };
    const st = qs(req.query, 'status', 12).toLowerCase();
    if (payoutStatus[st]) filter.status = st;
    const search = qs(req.query, 'search');
    // Food and QC keep their payout requests in one collection: list only this business's owners (a request whose owner is in the
    // other business has no row in `Owner` and used to show up here with the name "N/A").
    const ownerFilter = search ? { $or: [{ [nameOf]: searchRe(search) }, { [ownerType === 'RESTAURANT' ? 'ownerPhone' : 'phone']: searchRe(search) }] } : {};
    filter.ownerId = { $in: await Owner.distinct('_id', ownerFilter) };
    const [rows, total] = await Promise.all([PayoutRequest.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(), PayoutRequest.countDocuments(filter)]);
    const owners = await Owner.find({ _id: { $in: rows.map((x) => x.ownerId) } }).select(`${nameOf} phone ownerPhone`).lean();
    const by = new Map(owners.map((o) => [String(o._id), o]));
    const requests = rows.map((x) => {
        const o = by.get(String(x.ownerId));
        return { _id: x._id, id: String(x._id), ownerId: x.ownerId, deliveryName: o?.[nameOf], restaurantName: o?.[nameOf], name: o?.[nameOf], phone: o?.phone || o?.ownerPhone || '',
            deliveryIdString: String(x.ownerId).slice(-8).toUpperCase(), amount: fromPaise(x.amountPaise), amountPaise: x.amountPaise, status: payoutStatus[x.status], rawStatus: x.status, bank: x.bank ? { ...x.bank, accountNumber: mask(x.bank.accountNumber) } : null,
            reference: x.reference, rejectionReason: x.rejectionReason, createdAt: x.createdAt, requestedAt: x.createdAt, processedAt: x.processedAt };
    });
    ok(res, { requests, total, page, limit, meta: metaOf(total, page, limit) });
});
export const decidePayout = (resource, ownerType) => asyncHandler(async (req, res) => {
    const b = parse(z.object({ status: z.string().max(20), rejectionReason: z.string().trim().max(500).optional(), reason: z.string().trim().max(500).optional(), reference: z.string().trim().max(120).optional() }), req.body);
    const action = { approved: 'approve', approve: 'approve', processed: 'process', process: 'process', rejected: 'reject', reject: 'reject' }[b.status.toLowerCase()];
    if (!action) throw ApiError.badRequest('Status must be approved, processed or rejected');
    const id = oid(req.params.id, 'request id');
    const row = await PayoutRequest.findOne({ _id: id, ownerType }).lean();
    if (!row) throw ApiError.notFound('Withdrawal request not found');
    const out = await resolvePayout(id, action, { by: req.admin.id, reason: b.rejectionReason || b.reason, reference: b.reference });
    if (out.changed) await recordAudit(req, `withdrawal.${action}`, { entity: 'payout', entityId: id, before: { status: row.status }, after: { status: out.request.status }, meta: { ownerType, amountPaise: row.amountPaise, resource } });
    if (out.changed) {
        const w = payoutWords(action, { amountPaise: row.amountPaise, reason: b.rejectionReason || b.reason, reference: b.reference });
        if (w) await tellAccount(ownerType, row.ownerId, { title: w[0], message: w[1], link: ownerType === 'RESTAURANT' ? '/wallet' : '/delivery', kind: 'withdrawal', key: `${id}:${action}` });
    }
    ok(res, { request: { ...out.request, id: String(out.request._id), amount: fromPaise(out.request.amountPaise), status: payoutStatus[out.request.status] }, changed: out.changed }, out.changed ? 'Updated' : 'Already done');
});
