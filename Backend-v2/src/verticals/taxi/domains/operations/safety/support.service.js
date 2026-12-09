import mongoose from 'mongoose';
import { ApiError } from '../../../../../platform/errors/ApiError.js';
import { logger } from '../../../../../platform/logger/logger.js';
import { nextSequence } from '../../../../../core/counters/counter.js';
import { Customer } from '../../../../../core/customers/customer.model.js';
import { getPushService } from '../../../../../core/notifications/push.js';
import { TaxiRide } from '../../rides/ride.model.js';
import { TaxiDriver } from '../../people/drivers/driver.model.js';
import { TaxiSupportTitle, TaxiSupportTicket } from './support.models.js';

/**
 * Taxi support: topics (titles) and tickets, for passengers and drivers, answered by admins with `taxi_support`.
 *
 *   - a ticket belongs to ONE requester (role + id from the token); every read and write by a requester filters on it, so another
 *     person's ticket code answers 404;
 *   - a ride can be attached only by that ride's passenger or its driver (404 otherwise, saying nothing about the ride);
 *   - a double tap makes one ticket (fingerprint + 10-minute slot behind a unique index); at most MAX_OPEN open tickets each;
 *   - admin notes (`internal`) are never shown to the requester; replying to a closed ticket is refused (open a new one);
 *   - Food tickets live in another collection and another permission, so the two never mix.
 */
const MAX_OPEN = 20;
const MAX_MESSAGES = 200;
const isHex24 = (v) => typeof v === 'string' && /^[a-f\d]{24}$/i.test(v);
const oid = (v) => new mongoose.Types.ObjectId(String(v));
const str = (v, n) => (typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, n) : '');
const mask = (p) => { const d = String(p || ''); return d.length > 4 ? `${'*'.repeat(Math.max(0, d.length - 4))}${d.slice(-4)}` : d ? '****' : ''; };

export const createSupportService = ({ now = () => new Date(), emitAdmin = () => {}, push = () => getPushService(), log = logger, Ride = TaxiRide, Driver = TaxiDriver } = {}) => {
    const titleView = (t) => ({ id: String(t._id), _id: String(t._id), title: t.title, userType: t.userType, active: t.active !== false, order: t.order || 0, createdAt: t.createdAt });

    // ------------------------------------------------------------------------------------------------- titles
    const listTitles = async ({ userType, activeOnly = false } = {}) => {
        const filter = { ...(['user', 'driver', 'owner'].includes(userType) ? { userType } : {}), ...(activeOnly ? { active: true } : {}) };
        return (await TaxiSupportTitle.find(filter).sort({ order: 1, title: 1 }).limit(200).lean()).map(titleView);
    };
    const dupMessage = 'That topic already exists';
    const createTitle = async (b) => { try { return titleView((await TaxiSupportTitle.create({ title: b.title, userType: b.userType || 'user', active: b.active !== false, order: b.order || 0 })).toObject()); } catch (e) { if (e?.code === 11000) throw ApiError.conflict(dupMessage); throw e; } };
    const updateTitle = async (id, b) => {
        const set = {}; if (b.title !== undefined) set.title = b.title; if (b.userType !== undefined) set.userType = b.userType; if (b.active !== undefined) set.active = b.active; if (b.order !== undefined) set.order = b.order;
        try { const t = await TaxiSupportTitle.findByIdAndUpdate(id, { $set: set }, { new: true, runValidators: true }).lean(); if (!t) throw ApiError.notFound('Topic not found'); return titleView(t); } catch (e) { if (e?.code === 11000) throw ApiError.conflict(dupMessage); throw e; }
    };
    const deleteTitle = async (id) => { const r = await TaxiSupportTitle.deleteOne({ _id: id }); if (!r.deletedCount) throw ApiError.notFound('Topic not found'); return { deleted: true }; }; // tickets keep their own copy of the title text

    // ----------------------------------------------------------------------------------------------- views
    const msgView = (m, { forAdmin }) => ({ id: String(m._id), senderRole: m.senderRole, senderName: m.senderName || '', message: m.message, createdAt: m.createdAt, ...(forAdmin ? { internal: Boolean(m.internal) } : {}) });
    const ownView = (t) => ({
        id: String(t._id), _id: String(t._id), ticketCode: t.ticketCode, title: t.title, userType: t.userType, status: t.status, rideId: t.rideId ? String(t.rideId) : '',
        messages: (t.messages || []).filter((m) => !m.internal).map((m) => msgView(m, { forAdmin: false })), createdAt: t.createdAt, updatedAt: t.updatedAt, lastMessageAt: t.lastMessageAt,
    });
    /** Admin view. The requester's phone is masked unless the admin may also read taxi users / drivers (`phoneOk`). */
    const adminView = (t, { phoneOk = false, full = true } = {}) => ({
        id: String(t._id), _id: String(t._id), ticketCode: t.ticketCode, title: t.title, userType: t.userType, status: t.status, rideId: t.rideId ? String(t.rideId) : '',
        requesterName: t.requesterName || '', requesterPhone: phoneOk ? t.requesterPhone || '' : mask(t.requesterPhone), requesterId: String(t.requesterId),
        assignedTo: t.assignedTo ? String(t.assignedTo) : '', assignedName: t.assignedName || '', createdAt: t.createdAt, updatedAt: t.updatedAt, lastMessageAt: t.lastMessageAt, closedAt: t.closedAt,
        ...(full ? { messages: (t.messages || []).map((m) => msgView(m, { forAdmin: true })) } : { messageCount: (t.messages || []).length }),
    });
    const tell = async (t, text) => {
        try { await push().deliver({ type: t.requesterRole, id: String(t.requesterId) }, { title: `Support: ${t.title}`.slice(0, 80), message: text.slice(0, 140), category: 'support', dedupeKey: `taxi:ticket:${t._id}:${t.messages.length}`, data: { type: 'taxi_support', ticketCode: t.ticketCode } }); } catch (err) { log.warn(`taxi ticket notify failed: ${err?.message}`); }
    };

    // ------------------------------------------------------------------------------------------- requester side
    const create = async ({ role, personId, body }) => {
        const description = str(body.description || body.message, 2000);
        let title = str(body.title, 160); let titleId = null;
        if (body.titleId) {
            if (!isHex24(String(body.titleId))) throw ApiError.badRequest('Invalid topic');
            const t = await TaxiSupportTitle.findOne({ _id: body.titleId, active: true }).lean();
            if (!t) throw ApiError.badRequest('That topic is not available');
            titleId = t._id; title = t.title;
        }
        if (title.length < 3) throw ApiError.badRequest('Select a topic or write a title');
        if (description.length < 5) throw ApiError.badRequest('Please describe the problem in a few words');
        const owner = { requesterRole: role, requesterId: oid(personId) };
        let rideId = null;
        if (body.rideId) {
            const w = String(body.rideId);
            const r = await Ride.findOne({ ...(isHex24(w) ? { _id: w } : { request_id: w.slice(0, 60) }), ...(role === 'DRIVER' ? { driverId: oid(personId) } : { userId: oid(personId) }) }).select('_id').lean();
            if (!r) throw ApiError.notFound('Ride not found');
            rideId = r._id;
        }
        const fingerprint = `${title}|${description}`.toLowerCase();
        const slot = Math.floor(now().getTime() / 600_000);
        const dup = await TaxiSupportTicket.findOne({ ...owner, fingerprint, slot }).lean();
        if (dup) return { ticket: ownView(dup), duplicate: true };
        if ((await TaxiSupportTicket.countDocuments({ ...owner, status: { $ne: 'closed' } })) >= MAX_OPEN) throw ApiError.tooMany('You already have many open tickets. Wait for a reply before raising more.');
        const who = role === 'DRIVER' ? await Driver.findById(personId).select('name phone').lean() : await Customer.findById(personId).select('name phone').lean();
        const seq = await nextSequence('taxi_support_ticket');
        let ticket;
        try {
            ticket = (await TaxiSupportTicket.create({
                ticketCode: `TXT-${String(seq).padStart(6, '0')}`, ...owner, userType: role === 'DRIVER' ? 'driver' : 'user', requesterName: who?.name || '', requesterPhone: who?.phone || '',
                titleId, title, rideId, fingerprint, slot, lastMessageAt: now(), messages: [{ senderRole: role === 'DRIVER' ? 'driver' : 'user', senderId: owner.requesterId, senderName: who?.name || '', message: description, createdAt: now() }],
            })).toObject();
        } catch (err) {
            if (err?.code !== 11000) throw err;
            return { ticket: ownView(await TaxiSupportTicket.findOne({ ...owner, fingerprint, slot }).lean()), duplicate: true };
        }
        emitAdmin('support:ticket:new', adminView(ticket, { full: false }));
        return { ticket: ownView(ticket), duplicate: false };
    };
    const listMine = async ({ role, personId, page = 1, limit = 20, status }) => {
        const filter = { requesterRole: role, requesterId: oid(personId), ...(['pending', 'assigned', 'closed'].includes(status) ? { status } : {}) };
        const [rows, total] = await Promise.all([TaxiSupportTicket.find(filter).sort({ lastMessageAt: -1 }).skip((page - 1) * limit).limit(limit).lean(), TaxiSupportTicket.countDocuments(filter)]);
        return { results: rows.map(ownView), total };
    };
    const mine = async ({ role, personId, code }) => { const t = await TaxiSupportTicket.findOne({ ticketCode: String(code).slice(0, 30), requesterRole: role, requesterId: oid(personId) }).lean(); if (!t) throw ApiError.notFound('Ticket not found'); return t; };
    const getMine = async (a) => ownView(await mine(a));
    const replyMine = async ({ role, personId, code, message }) => {
        const text = str(message, 2000); if (!text) throw ApiError.badRequest('Write a message');
        const who = role === 'DRIVER' ? 'driver' : 'user';
        const t = await TaxiSupportTicket.findOneAndUpdate(
            { ticketCode: String(code).slice(0, 30), requesterRole: role, requesterId: oid(personId), status: { $ne: 'closed' }, [`messages.${MAX_MESSAGES - 1}`]: { $exists: false } },
            { $push: { messages: { senderRole: who, senderId: oid(personId), senderName: '', message: text, createdAt: now() } }, $set: { lastMessageAt: now() } }, { new: true },
        ).lean();
        if (!t) { await mine({ role, personId, code }); throw ApiError.conflict('This ticket is closed or full. Please open a new one.'); }
        emitAdmin('support:ticket:updated', adminView(t, { full: false }));
        return ownView(t);
    };

    // ------------------------------------------------------------------------------------------------ admin side
    const listAdmin = async ({ status, userType, search, page = 1, limit = 25 }, opts) => {
        const filter = {};
        if (['pending', 'assigned', 'closed'].includes(status)) filter.status = status;
        if (['user', 'driver'].includes(userType)) filter.userType = userType;
        if (search) { const rx = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'); filter.$or = [{ ticketCode: rx }, { title: rx }, { requesterName: rx }]; }
        const [rows, total] = await Promise.all([TaxiSupportTicket.find(filter).select('-messages').sort({ lastMessageAt: -1 }).skip((page - 1) * limit).limit(limit).lean(), TaxiSupportTicket.countDocuments(filter)]);
        return { results: rows.map((t) => adminView(t, { ...opts, full: false })), total };
    };
    const stats = async () => {
        const rows = await TaxiSupportTicket.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }]);
        const by = Object.fromEntries(rows.map((r) => [r._id, r.n]));
        return { totalTickets: rows.reduce((a, r) => a + r.n, 0), pendingTickets: by.pending || 0, assignedTickets: by.assigned || 0, closedTickets: by.closed || 0 };
    };
    const getAdmin = async (code, opts) => { const t = await TaxiSupportTicket.findOne({ ticketCode: String(code).slice(0, 30) }).lean(); if (!t) throw ApiError.notFound('Ticket not found'); return adminView(t, opts); };
    /** `assignToMe` takes it; `status` moves it pending/assigned/closed. Each is one conditional update, so a repeat changes nothing twice. */
    const updateAdmin = async (code, body, admin, opts) => {
        const filter = { ticketCode: String(code).slice(0, 30) };
        let set; let note;
        if (body.status === 'closed') { set = { status: 'closed', closedAt: now() }; filter.status = { $ne: 'closed' }; note = 'closed'; } else if (body.assignToMe || body.status === 'assigned') { set = { status: 'assigned', assignedTo: oid(admin.id), assignedName: admin.name || '' }; filter.status = { $ne: 'closed' }; note = 'assigned'; } else if (body.status === 'pending') { set = { status: 'pending', assignedTo: null, assignedName: '', closedAt: null }; note = 'reopened'; } else throw ApiError.badRequest('Nothing to change');
        const t = await TaxiSupportTicket.findOneAndUpdate(filter, { $set: set }, { new: true }).lean();
        if (!t) { const cur = await TaxiSupportTicket.findOne({ ticketCode: String(code).slice(0, 30) }).lean(); if (!cur) throw ApiError.notFound('Ticket not found'); return { ticket: adminView(cur, opts), changed: false }; }
        emitAdmin('support:ticket:updated', adminView(t, { full: false }));
        if (note === 'closed') await tell(t, 'Your support ticket has been closed.');
        return { ticket: adminView(t, opts), changed: true, note };
    };
    const replyAdmin = async (code, { message, internal = false }, admin, opts) => {
        const text = str(message, 2000); if (!text) throw ApiError.badRequest('Write a message');
        const t = await TaxiSupportTicket.findOneAndUpdate(
            { ticketCode: String(code).slice(0, 30), ...(internal ? {} : { status: { $ne: 'closed' } }), [`messages.${MAX_MESSAGES - 1}`]: { $exists: false } },
            { $push: { messages: { senderRole: 'admin', senderId: oid(admin.id), senderName: admin.name || 'Support', message: text, internal: Boolean(internal), createdAt: now() } }, ...(internal ? {} : { $set: { lastMessageAt: now() } }) }, { new: true },
        ).lean();
        if (!t) { const cur = await TaxiSupportTicket.findOne({ ticketCode: String(code).slice(0, 30) }).select('status').lean(); if (!cur) throw ApiError.notFound('Ticket not found'); throw ApiError.conflict(cur.status === 'closed' ? 'This ticket is closed' : 'This ticket has too many messages'); }
        let out = t;
        if (!internal && t.status === 'pending') out = (await TaxiSupportTicket.findOneAndUpdate({ _id: t._id, status: 'pending' }, { $set: { status: 'assigned', assignedTo: oid(admin.id), assignedName: admin.name || '' } }, { new: true }).lean()) || t;
        if (!internal) { emitAdmin('support:ticket:updated', adminView(out, { full: false })); await tell(out, text); }
        return adminView(out, opts);
    };

    return { listTitles, createTitle, updateTitle, deleteTitle, create, listMine, getMine, replyMine, listAdmin, stats, getAdmin, updateAdmin, replyAdmin };
};
