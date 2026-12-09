import mongoose from 'mongoose';
import { ApiError } from '../../platform/errors/ApiError.js';
import { nextSequence } from '../counters/counter.js';
import { announceTicketCreated } from './supportEvents.js';

/**
 * Support tickets raised by a restaurant, rider or customer. A ticket belongs to ONE owner (type + id); every read is
 * filtered by the caller's own (role, id) from the token, so another person's ticket id answers 404, never its content.
 * Staff answer through `adminResponse` / `status` (the admin screens come with the admin slice).
 *
 * Free text is length-capped. A person can have at most MAX_OPEN open tickets and cannot file the same subject and
 * description twice in a row (a double tap or a retry makes one ticket).
 */
export const TICKET_STATUS = Object.freeze(['open', 'in-progress', 'resolved', 'closed']);
export const TICKET_PRIORITY = Object.freeze(['low', 'medium', 'high', 'urgent']);
const MAX_OPEN = 20;

const schema = new mongoose.Schema(
    {
        ticketId: { type: String, required: true, unique: true },
        ownerType: { type: String, required: true },
        ownerId: { type: mongoose.Schema.Types.ObjectId, required: true },
        category: { type: String, default: 'other', trim: true, maxlength: 40 },
        issueType: { type: String, default: '', trim: true, maxlength: 120 },
        subject: { type: String, required: true, trim: true, maxlength: 200 },
        description: { type: String, required: true, trim: true, maxlength: 4000 },
        orderRef: { type: String, default: '', trim: true, maxlength: 60 },
        priority: { type: String, enum: TICKET_PRIORITY, default: 'medium' },
        status: { type: String, enum: TICKET_STATUS, default: 'open', index: true },
        adminResponse: { type: String, default: '', maxlength: 4000 },
        respondedAt: { type: Date, default: null },
        fingerprint: { type: String, default: '' },
        // 10-minute slot of creation: with the fingerprint it makes a double tap (even a simultaneous one) a single ticket.
        slot: { type: Number, default: 0 },
    },
    { collection: 'support_tickets', timestamps: true },
);
schema.index({ ownerType: 1, ownerId: 1, createdAt: -1 });
schema.index({ ownerType: 1, ownerId: 1, fingerprint: 1, slot: 1 }, { unique: true });

export const SupportTicket = mongoose.models.SupportTicket || mongoose.model('SupportTicket', schema);

const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const oid = (v) => new mongoose.Types.ObjectId(String(v));

const serialize = (t) => ({
    _id: t._id, id: t._id, ticketId: t.ticketId, category: t.category, issueType: t.issueType, subject: t.subject,
    description: t.description, orderRef: t.orderRef, priority: t.priority, status: t.status,
    adminResponse: t.adminResponse || '', respondedAt: t.respondedAt, createdAt: t.createdAt, updatedAt: t.updatedAt,
});

export const createSupportService = ({ Model = SupportTicket, now = () => new Date() } = {}) => {
    const create = async (who, body = {}) => {
        const subject = str(body.subject, 200) || str(body.issueType, 120);
        const description = str(body.description, 4000);
        if (subject.length < 3) throw ApiError.badRequest('Subject is too short');
        if (description.length < 10) throw ApiError.badRequest('Please describe the problem in a few words');
        const priority = TICKET_PRIORITY.includes(body.priority) ? body.priority : 'medium';
        const owner = { ownerType: who.role, ownerId: oid(who.userId) };

        const fingerprint = `${subject}|${description}`.toLowerCase();
        const slot = Math.floor(now().getTime() / (10 * 60_000));
        const dup = await Model.findOne({ ...owner, fingerprint, slot }).lean();
        if (dup) return { ticket: serialize(dup), duplicate: true };
        if ((await Model.countDocuments({ ...owner, status: { $in: ['open', 'in-progress'] } })) >= MAX_OPEN) {
            throw ApiError.tooMany('You already have many open tickets. Wait for a reply before raising more.');
        }
        const seq = await nextSequence('support_ticket');
        let ticket;
        try {
            ticket = await Model.create({
            ...owner, slot, ticketId: `TKT-${String(seq).padStart(6, '0')}`, subject, description, priority, fingerprint,
            category: str(body.category, 40) || 'other', issueType: str(body.issueType, 120), orderRef: str(body.orderRef, 60),
            });
        } catch (err) {
            if (err?.code !== 11000) throw err;
            return { ticket: serialize(await Model.findOne({ ...owner, fingerprint, slot }).lean()), duplicate: true };
        }
        announceTicketCreated(ticket); // saved: tell the admin panel
        return { ticket: serialize(ticket.toObject()), duplicate: false };
    };

    const list = async (who, query = {}) => {
        const page = Math.max(1, Math.floor(Number(query.page)) || 1);
        const limit = Math.min(100, Math.max(1, Math.floor(Number(query.limit)) || 20));
        const filter = { ownerType: who.role, ownerId: oid(who.userId) };
        if (typeof query.status === 'string' && TICKET_STATUS.includes(query.status)) filter.status = query.status;
        const [rows, total] = await Promise.all([
            Model.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
            Model.countDocuments(filter),
        ]);
        return { tickets: rows.map(serialize), meta: { total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) } };
    };

    const get = async (who, id) => {
        if (!mongoose.Types.ObjectId.isValid(String(id)) || String(id).length !== 24) throw ApiError.notFound('Ticket not found');
        const t = await Model.findOne({ _id: id, ownerType: who.role, ownerId: oid(who.userId) }).lean();
        if (!t) throw ApiError.notFound('Ticket not found');
        return { ticket: serialize(t) };
    };

    return { create, list, get };
};
