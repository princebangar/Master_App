import mongoose from 'mongoose';
import { z } from 'zod';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { nextSequence } from '../../../../core/counters/counter.js';
import { Customer } from '../../../../core/customers/customer.model.js';
import { SVWorker } from '../worker/worker.model.js';
import { SVBooking } from '../booking/booking.model.js';
import { AdminAccount } from '../../../../core/identity/admin.model.js';
import { can } from '../../../../core/identity/permissions.js';
import { events as defaultEvents, EVENTS } from '../../../../core/realtime/events.js';
import { SVTicket, TICKET_CATEGORY, TICKET_PRIORITY, TICKET_STATUS, MAX_ATTACHMENTS } from './ticket.model.js';

/**
 * Home-services support: a customer or a worker raises a ticket (optionally about one of their own bookings), both sides
 * write back and forth, the admin sets the status and priority and closes it.
 *
 *   person   create / list / one / reply           always filtered by the token's own id (someone else's ticket = 404)
 *   admin    list (with counts) / one / reply / update { status?, priority? }
 *
 * Every message may carry up to MAX_ATTACHMENTS photos (urls from POST /uploads/image). Every change is announced on the event bus
 * (SV_SUPPORT_TICKET) so the owner and the support admins see it live; an admin can assign a ticket to one support admin.
 * A person can have at most MAX_OPEN tickets that are not closed. A reply to a closed ticket is refused (raise a new one).
 * When the person writes on a ticket the admin had answered, it goes back to the admin's queue (lastBy).
 */
const MAX_OPEN = 10;
const SLOT_MS = 10 * 60_000;

const parse = (schema, input) => {
    const r = schema.safeParse(input ?? {});
    if (!r.success) throw ApiError.badRequest(`${r.error.issues[0].path.length ? `${r.error.issues[0].path.join('.')}: ` : ''}${r.error.issues[0].message}`);
    return r.data;
};
const OWNER_TYPE = { customer: 'USER', worker: 'WORKER' };
const isId = (v) => typeof v === 'string' && /^[a-f\d]{24}$/i.test(v);
const oid = (v) => new mongoose.Types.ObjectId(String(v));

const attachmentsSchema = z.array(z.string().trim().max(500).regex(/^(https?:\/\/|\/api\/v1\/files\/public\/)/i, 'Attachment must be an uploaded image link')).max(MAX_ATTACHMENTS, `At most ${MAX_ATTACHMENTS} photos per message`).optional().default([]);
const createSchema = z.object({
    category: z.enum(TICKET_CATEGORY).optional().default('other'),
    subject: z.string().trim().min(3, 'Write a short subject (at least 3 characters)').max(150),
    message: z.string().trim().min(10, 'Describe the problem in a few words (at least 10 characters)').max(2000),
    bookingId: z.string().trim().regex(/^[a-f\d]{24}$/i, 'Invalid booking id').optional(),
    attachments: attachmentsSchema,
}).strip();
const replySchema = z.object({ text: z.string().trim().max(2000).optional().default(''), attachments: attachmentsSchema }).strip()
    .refine((b) => b.text || b.attachments.length, 'Write a message or add a photo');
const assignSchema = z.object({ adminId: z.union([z.string().trim().regex(/^[a-f\d]{24}$/i, 'Invalid admin id'), z.null()]) }).strip();
const updateSchema = z.object({ status: z.enum(TICKET_STATUS).optional(), priority: z.enum(TICKET_PRIORITY).optional() }).strip()
    .refine((b) => b.status || b.priority, 'Send a status or a priority');

const presentMessage = (m) => ({ id: String(m._id), by: m.by, name: m.name || '', text: m.text || '', attachments: m.attachments || [], at: m.at });
const previewOf = (m) => (m?.text || (m?.attachments?.length ? 'Photo' : '')).slice(0, 140);

export const presentTicket = (t, { full = false } = {}) => ({
    id: String(t._id), number: t.number, category: t.category, subject: t.subject, priority: t.priority, status: t.status,
    bookingId: t.bookingId ? String(t.bookingId) : null, bookingNumber: t.bookingNumber || '',
    raisedBy: { type: t.raisedBy.type, id: String(t.raisedBy.id), name: t.raisedBy.name || '', phone: t.raisedBy.phone || '' },
    lastBy: t.lastBy, lastAt: t.lastAt, waitingForAdmin: t.status !== 'closed' && t.lastBy !== 'admin',
    createdAt: t.createdAt, closedAt: t.closedAt || null,
    assignedTo: t.assignedTo?.id ? { id: String(t.assignedTo.id), name: t.assignedTo.name || '', at: t.assignedTo.at } : null,
    ...(full ? { messages: (t.messages || []).map(presentMessage) }
        : { preview: previewOf(t.messages?.[t.messages.length - 1]), messageCount: (t.messages || []).length }),
});

export const createSupport = ({ now = () => new Date(), bus = defaultEvents } = {}) => {
    /** After the change is saved: the owner and the support admins see it at once. Never throws. */
    const announce = (kind, ticket, message = null) => {
        try {
            bus.publish(EVENTS.SV_SUPPORT_TICKET, {
                kind, ownerType: OWNER_TYPE[ticket.raisedBy.type], ownerId: String(ticket.raisedBy.id),
                ticket: presentTicket(ticket), message: message ? presentMessage(message) : null,
            });
        } catch { /* see above */ }
    };
    const lastMessage = (t) => t.messages?.[t.messages.length - 1];

    const whoFilter = (who) => ({ 'raisedBy.type': who.type, 'raisedBy.id': oid(who.id) });
    const profile = async (who) => {
        const p = who.type === 'customer'
            ? await Customer.findById(who.id).select('name phone').lean()
            : await SVWorker.findOne({ _id: who.id, deletedAt: null }).select('name phone').lean();
        if (!p) throw ApiError.notFound('Account not found');
        return { name: p.name || '', phone: p.phone || '' };
    };
    const own = async (who, id) => {
        if (!isId(String(id))) throw ApiError.notFound('Ticket not found');
        const t = await SVTicket.findOne({ _id: oid(id), ...whoFilter(who) }).lean();
        if (!t) throw ApiError.notFound('Ticket not found');
        return t;
    };

    // ------------------------------------------------------------------ the person (customer or worker)
    const create = async (who, body) => {
        const f = parse(createSchema, body);
        const t = now();
        let booking = null;
        if (f.bookingId) {
            // only one of their own bookings: a customer's, or a job this worker held
            const mine = who.type === 'customer' ? { customerId: oid(who.id) } : { workerId: oid(who.id) };
            booking = await SVBooking.findOne({ _id: oid(f.bookingId), ...mine }).select('number').lean();
            if (!booking) throw ApiError.notFound('Booking not found');
        }
        const fingerprint = `${f.subject}|${f.message}`.toLowerCase().slice(0, 600);
        const slot = Math.floor(t.getTime() / SLOT_MS);
        const dup = await SVTicket.findOne({ ...whoFilter(who), fingerprint, slot }).lean();
        if (dup) return { ticket: presentTicket(dup, { full: true }), duplicate: true };
        if ((await SVTicket.countDocuments({ ...whoFilter(who), status: { $ne: 'closed' } })) >= MAX_OPEN) {
            throw ApiError.tooMany('You already have many open tickets. Wait for a reply before raising more.', { code: 'TOO_MANY_TICKETS' });
        }
        const me = await profile(who);
        const seq = await nextSequence('sv_ticket');
        try {
            const doc = await SVTicket.create({
                number: `SVT-${String(seq).padStart(6, '0')}`,
                raisedBy: { type: who.type, id: oid(who.id), ...me },
                category: f.category, subject: f.subject, bookingId: booking?._id || null, bookingNumber: booking?.number || '',
                priority: f.category === 'refund' ? 'high' : 'medium',
                messages: [{ by: who.type, name: me.name, text: f.message, attachments: f.attachments, at: t }],
                lastBy: who.type, lastAt: t, fingerprint, slot,
            });
            announce('created', doc.toObject(), lastMessage(doc.toObject()));
            return { ticket: presentTicket(doc.toObject(), { full: true }), duplicate: false };
        } catch (err) {
            if (err?.code !== 11000) throw err;
            return { ticket: presentTicket(await SVTicket.findOne({ ...whoFilter(who), fingerprint, slot }).lean(), { full: true }), duplicate: true };
        }
    };

    const listMine = async (who, query = {}) => {
        const filter = whoFilter(who);
        if (typeof query.status === 'string' && TICKET_STATUS.includes(query.status)) filter.status = query.status;
        const rows = await SVTicket.find(filter).sort({ lastAt: -1 }).limit(100).lean();
        return { tickets: rows.map((r) => presentTicket(r)) };
    };

    const oneMine = async (who, id) => ({ ticket: presentTicket(await own(who, id), { full: true }) });

    const replyMine = async (who, id, body) => {
        const { text, attachments } = parse(replySchema, body);
        const t0 = await own(who, id);
        if (t0.status === 'closed') throw ApiError.conflict('This ticket is closed. Raise a new one if you still need help.', { code: 'TICKET_CLOSED' });
        const t = now();
        const out = await SVTicket.findOneAndUpdate(
            { _id: t0._id, ...whoFilter(who), status: { $ne: 'closed' } },
            { $push: { messages: { by: who.type, name: t0.raisedBy.name, text, attachments, at: t } }, $set: { lastBy: who.type, lastAt: t } },
            { new: true },
        ).lean();
        if (!out) throw ApiError.conflict('This ticket is closed. Raise a new one if you still need help.', { code: 'TICKET_CLOSED' });
        announce('message', out, lastMessage(out));
        return { ticket: presentTicket(out, { full: true }) };
    };

    // ------------------------------------------------------------------ admin
    const adminList = async ({ status, category, from, search, waiting, assignee, adminId, page, limit, skip }) => {
        const filter = {};
        if (TICKET_STATUS.includes(status)) filter.status = status;
        if (TICKET_CATEGORY.includes(category)) filter.category = category;
        if (from === 'customer' || from === 'worker') filter['raisedBy.type'] = from;
        if (assignee === 'unassigned') filter.assignedTo = null;
        else if (assignee === 'me' && isId(String(adminId))) filter['assignedTo.id'] = oid(adminId);
        else if (isId(String(assignee))) filter['assignedTo.id'] = oid(assignee);
        if (waiting) { filter.lastBy = { $ne: 'admin' }; filter.status = filter.status || { $ne: 'closed' }; }
        if (search) filter.$or = [{ number: search }, { subject: search }, { bookingNumber: search }, { 'raisedBy.name': search }, { 'raisedBy.phone': search }];
        const [rows, total, byStatus, refunds] = await Promise.all([
            SVTicket.find(filter).sort({ lastAt: -1 }).skip(skip).limit(limit).lean(),
            SVTicket.countDocuments(filter),
            SVTicket.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }]),
            SVTicket.countDocuments({ category: 'refund', status: { $ne: 'closed' } }),
        ]);
        return {
            tickets: rows.map((r) => presentTicket(r)), total, page, limit,
            counts: { ...Object.fromEntries(byStatus.map((c) => [c._id, c.n])), refundOpen: refunds },
        };
    };

    const adminOne = async (id) => {
        if (!isId(String(id))) throw ApiError.badRequest('Invalid ticket id');
        const t = await SVTicket.findById(id).lean();
        if (!t) throw ApiError.notFound('Ticket not found');
        return { ticket: presentTicket(t, { full: true }) };
    };

    const adminReply = async (id, body, admin) => {
        const { text, attachments } = parse(replySchema, body);
        if (!isId(String(id))) throw ApiError.badRequest('Invalid ticket id');
        const t = now();
        const me = isId(String(admin?.id)) ? { id: oid(admin.id), name: admin.name || 'Support', at: t } : null;
        // answering an open ticket also marks it as being worked on; a closed one cannot be answered (reopen it first)
        const out = await SVTicket.findOneAndUpdate(
            { _id: oid(id), status: { $ne: 'closed' } },
            [{ $set: {
                messages: { $concatArrays: ['$messages', [{ _id: new mongoose.Types.ObjectId(), by: 'admin', name: admin?.name || 'Support', text, attachments, at: t }]] },
                lastBy: 'admin', lastAt: t, status: { $cond: [{ $eq: ['$status', 'open'] }, 'in_progress', '$status'] },
                // the first admin to answer a ticket nobody looks after takes it
                ...(me ? { assignedTo: { $ifNull: ['$assignedTo', me] } } : {}),
            } }],
            { new: true },
        ).lean();
        if (!out) {
            if (!(await SVTicket.exists({ _id: oid(id) }))) throw ApiError.notFound('Ticket not found');
            throw ApiError.conflict('This ticket is closed. Reopen it before answering.', { code: 'TICKET_CLOSED' });
        }
        announce('message', out, lastMessage(out));
        return { ticket: presentTicket(out, { full: true }) };
    };

    const adminUpdate = async (id, body) => {
        const f = parse(updateSchema, body);
        if (!isId(String(id))) throw ApiError.badRequest('Invalid ticket id');
        const set = { ...(f.priority ? { priority: f.priority } : {}) };
        if (f.status) { set.status = f.status; set.closedAt = f.status === 'closed' ? now() : null; }
        const out = await SVTicket.findByIdAndUpdate(id, { $set: set }, { new: true }).lean();
        if (!out) throw ApiError.notFound('Ticket not found');
        announce('updated', out);
        return { ticket: presentTicket(out, { full: true }) };
    };

    /** The admins a ticket can be handed to: active, and allowed to write support. */
    const adminAssignees = async () => {
        const rows = await AdminAccount.find({ isActive: { $ne: false } }).select('name email role adminLevel permissions').sort({ name: 1 }).limit(200).lean();
        return { admins: rows.filter((a) => can(a, 'sv_support', 'write')).map((a) => ({ id: String(a._id), name: a.name, email: a.email, role: a.role || '' })) };
    };

    /** Hand a ticket to one support admin, or take it back (adminId null). */
    const adminAssign = async (id, body) => {
        const { adminId } = parse(assignSchema, body);
        if (!isId(String(id))) throw ApiError.badRequest('Invalid ticket id');
        let assignedTo = null;
        if (adminId) {
            const a = await AdminAccount.findOne({ _id: oid(adminId), isActive: { $ne: false } }).select('name adminLevel permissions').lean();
            if (!a || !can(a, 'sv_support', 'write')) throw ApiError.badRequest('This admin cannot handle support tickets');
            assignedTo = { id: a._id, name: a.name || '', at: now() };
        }
        const out = await SVTicket.findByIdAndUpdate(id, { $set: { assignedTo } }, { new: true }).lean();
        if (!out) throw ApiError.notFound('Ticket not found');
        announce('updated', out);
        return { ticket: presentTicket(out, { full: true }) };
    };

    return { create, listMine, oneMine, replyMine, adminList, adminOne, adminReply, adminUpdate, adminAssignees, adminAssign };
};
