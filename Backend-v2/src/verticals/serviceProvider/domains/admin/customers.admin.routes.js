import express from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { need } from '../../../../core/identity/adminGuard.js';
import { recordAudit } from '../../../../core/audit/audit.js';
import { Customer } from '../../../../core/customers/customer.model.js';
import { SVBooking } from '../booking/booking.model.js';
import { presentBooking } from '../booking/bookings.service.js';
import { SVCustomerBlock } from '../customers/customerBlock.model.js';
import { SVTicket } from '../support/ticket.model.js';
import { ok, parse, oid, qs, pageOf, metaOf, searchRe } from './lib/kit.js';

/**
 * Customers (admin). Under /v1/services/admin, permission `sv_customers`.
 * A home-services customer is anyone with at least one services booking (the customer account itself is shared by
 * every vertical, so "all app users" is not this list).
 *
 *   GET  /customers              ?search= (name or phone) &blocked=1 &page= &limit=
 *                                each: bookings, completed, cancelled, spent (paid jobs), last booking, blocked
 *   GET  /customers/:id          the customer, their numbers, the block (if any), latest 30 bookings, ticket count
 *   POST /customers/:id/block    { reason }   stops new home-services bookings only
 *   POST /customers/:id/unblock
 */
const reasonBody = z.object({ reason: z.string().trim().min(3, 'Write a reason (at least 3 characters)').max(300) }).strip();
const rupees = (p) => (p || 0) / 100;

/** Per-customer numbers from their bookings. `spent` = what was actually paid for completed jobs and late-cancel fees. */
const statsStages = [
    { $sort: { createdAt: -1 } },
    { $group: {
        _id: '$customerId',
        name: { $first: '$customer.name' }, phone: { $first: '$customer.phone' },
        bookings: { $sum: 1 },
        completed: { $sum: { $cond: [{ $eq: ['$status', 'completed'] }, 1, 0] } },
        cancelled: { $sum: { $cond: [{ $eq: ['$status', 'cancelled'] }, 1, 0] } },
        spentPaise: { $sum: { $cond: [{ $and: [{ $eq: ['$payment.status', 'paid'] }, { $in: ['$payment.method', ['online', 'cash']] }] }, { $ifNull: ['$finalPaise', 0] }, 0] } },
        firstAt: { $min: '$createdAt' }, lastAt: { $max: '$createdAt' },
    } },
];

export const createCustomersAdminRouter = () => {
    const r = express.Router();

    r.get('/customers', need('sv_customers'), asyncHandler(async (req, res) => {
        const { page, limit, skip } = pageOf(req.query, { def: 30, max: 100 });
        const s = searchRe(qs(req.query, 'search'));
        const blockedOnly = qs(req.query, 'blocked', 5) === '1';
        const blocks = await SVCustomerBlock.find({}).lean();
        const blockOf = new Map(blocks.map((b) => [String(b.customerId), b]));

        const match = {};
        if (blockedOnly) match.customerId = { $in: blocks.map((b) => b.customerId) };
        const pipeline = [{ $match: match }, ...statsStages];
        // search the name/phone the customer had on their latest booking (what the admin sees in the list)
        if (s) pipeline.push({ $match: { $or: [{ name: s }, { phone: s }] } });
        pipeline.push({ $sort: { lastAt: -1 } }, { $facet: { rows: [{ $skip: skip }, { $limit: limit }], total: [{ $count: 'n' }] } });
        const [out] = await SVBooking.aggregate(pipeline);
        const rows = out?.rows || [];
        const total = out?.total?.[0]?.n || 0;
        // today's name/phone from the account (it may have changed since the booking)
        const accounts = new Map((await Customer.find({ _id: { $in: rows.map((x) => x._id) } }).select('name phone').lean()).map((c) => [String(c._id), c]));
        const blockedCount = blocks.length;
        ok(res, {
            customers: rows.map((x) => {
                const acc = accounts.get(String(x._id));
                const b = blockOf.get(String(x._id));
                return {
                    id: String(x._id), name: acc?.name || x.name || '', phone: acc?.phone || x.phone || '',
                    bookings: x.bookings, completed: x.completed, cancelled: x.cancelled, spent: rupees(x.spentPaise),
                    firstBookingAt: x.firstAt, lastBookingAt: x.lastAt,
                    blocked: Boolean(b), blockReason: b?.reason || '',
                };
            }),
            total, page, limit, meta: metaOf(total, page, limit), counts: { blocked: blockedCount },
        });
    }));

    r.get('/customers/:id', need('sv_customers'), asyncHandler(async (req, res) => {
        const id = oid(req.params.id, 'customer id');
        const [acc, statsRow, bookings, block, tickets] = await Promise.all([
            Customer.findById(id).select('name phone email createdAt').lean(),
            SVBooking.aggregate([{ $match: { customerId: id } }, ...statsStages]),
            SVBooking.find({ customerId: id }).sort({ createdAt: -1 }).limit(30).lean(),
            SVCustomerBlock.findOne({ customerId: id }).lean(),
            SVTicket.countDocuments({ 'raisedBy.type': 'customer', 'raisedBy.id': id }),
        ]);
        if (!acc && !statsRow.length) throw ApiError.notFound('Customer not found');
        const st = statsRow[0] || { bookings: 0, completed: 0, cancelled: 0, spentPaise: 0 };
        ok(res, {
            customer: {
                id: String(id), name: acc?.name || st.name || '', phone: acc?.phone || st.phone || '', email: acc?.email || '', joinedAt: acc?.createdAt || null,
                bookings: st.bookings, completed: st.completed, cancelled: st.cancelled, spent: rupees(st.spentPaise),
                firstBookingAt: st.firstAt || null, lastBookingAt: st.lastAt || null, tickets,
                blocked: Boolean(block), block: block ? { reason: block.reason, at: block.at } : null,
            },
            bookings: bookings.map((b) => presentBooking(b)),
        });
    }));

    r.post('/customers/:id/block', need('sv_customers', 'write'), asyncHandler(async (req, res) => {
        const id = oid(req.params.id, 'customer id');
        const { reason } = parse(reasonBody, req.body);
        if (!(await Customer.exists({ _id: id }))) throw ApiError.notFound('Customer not found');
        // an upsert: blocking twice (double click) is one block, and the newer reason wins
        await SVCustomerBlock.updateOne({ customerId: id }, { $set: { reason, by: String(req.admin.id), at: new Date() } }, { upsert: true });
        await recordAudit(req, 'svCustomer.block', { entity: 'customer', entityId: String(id), after: { reason } });
        ok(res, { blocked: true }, 'Customer blocked from booking home services');
    }));

    r.post('/customers/:id/unblock', need('sv_customers', 'write'), asyncHandler(async (req, res) => {
        const id = oid(req.params.id, 'customer id');
        await SVCustomerBlock.deleteOne({ customerId: id });
        await recordAudit(req, 'svCustomer.unblock', { entity: 'customer', entityId: String(id) });
        ok(res, { blocked: false }, 'Customer can book again');
    }));

    return r;
};
