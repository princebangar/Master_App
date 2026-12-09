import express from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { need, zoneScope } from '../../../../core/identity/adminGuard.js';
import { recordAudit } from '../../../../core/audit/audit.js';
import { SupportTicket } from '../../../../core/support/tickets.js';
import { announceTicketReply } from '../../../../core/support/supportEvents.js';
import { getPushService, USER_TOPIC } from '../../../../core/notifications/push.js';
import { events as eventBus, EVENTS } from '../../../../core/realtime/events.js';
import { Notification } from '../../../../core/notifications/inbox.js';
import { Customer } from '../../../../core/customers/customer.model.js';
import { FoodRestaurant } from '../restaurants/restaurant.model.js';
import { FoodDeliveryPartner } from '../delivery/deliveryPartner.model.js';
import { FoodOrder } from '../../../../engines/commerce/orders/order.model.js';
import { ContactMessage, SafetyReport, Broadcast, DiningCategory, FeedbackExperience } from './engage.models.js';
import { ok, parse, oid, isId, qs, pageOf, metaOf, searchRe, dateRange } from './lib/kit.js';

const text = (max = 200) => z.string().trim().max(max);
const TICKET_OUT = { 'in-progress': 'in_progress' };
const TICKET_IN = { in_progress: 'in-progress', 'in-progress': 'in-progress', open: 'open', resolved: 'resolved', closed: 'closed' };
const BROADCAST_CAP = 100_000; // one send never writes more rows than this

/**
 * Support, safety reports, contact messages, push/in-app broadcasts and dining. A ticket answer is saved with the time and
 * the status in one conditional update. A broadcast is written to each recipient's inbox in batches, once: the broadcast's
 * id is the dedupe key, so a retry after a crash adds only the rows that are missing.
 */
export const createEngageAdminRouter = () => {
    const r = express.Router();

    // ------------------------------------------------------------------------------------------------ support tickets
    const ownerNames = async (rows) => {
        const by = (t) => rows.filter((x) => x.ownerType === t).map((x) => x.ownerId);
        const [us, rs, ds] = await Promise.all([
            Customer.find({ _id: { $in: by('USER') } }).select('name phone').lean(), FoodRestaurant.find({ _id: { $in: by('RESTAURANT') } }).select('restaurantName ownerPhone').lean(),
            FoodDeliveryPartner.find({ _id: { $in: by('DELIVERY_PARTNER') } }).select('name phone').lean(),
        ]);
        const m = new Map();
        us.forEach((x) => m.set(String(x._id), { name: x.name, phone: x.phone })); rs.forEach((x) => m.set(String(x._id), { name: x.restaurantName, phone: x.ownerPhone })); ds.forEach((x) => m.set(String(x._id), { name: x.name, phone: x.phone }));
        return m;
    };
    const ticketView = (t, names) => {
        const who = names.get(String(t.ownerId)) || {};
        const base = { ...t, id: String(t._id), status: TICKET_OUT[t.status] || t.status, source: t.ownerType === 'RESTAURANT' ? 'restaurant' : (t.ownerType === 'DELIVERY_PARTNER' ? 'delivery' : 'user'), userName: who.name || '', userPhone: who.phone || '' };
        delete base.fingerprint; delete base.slot;
        if (t.ownerType === 'RESTAURANT') base.restaurantName = who.name || '';
        if (t.ownerType === 'DELIVERY_PARTNER') base.deliveryPartner = { _id: t.ownerId, name: who.name || '', phone: who.phone || '' };
        return base;
    };
    const listTickets = (ownerFilter) => asyncHandler(async (req, res) => {
        const { page, limit, skip } = pageOf(req.query, { def: 50, max: 200 });
        const f = { ...ownerFilter };
        // `source` narrows the shared customer/restaurant list; the rider list is already one owner type.
        const source = qs(req.query, 'source', 12);
        // Only where the owner type is not already fixed: the rider list must never be widened by a query value.
        if (typeof ownerFilter.ownerType !== 'string') {
            if (source === 'user') f.ownerType = 'USER'; else if (source === 'restaurant') f.ownerType = 'RESTAURANT';
        }
        const st = TICKET_IN[qs(req.query, 'status', 20)]; if (st) f.status = st;
        const pr = qs(req.query, 'priority', 10); if (['low', 'medium', 'high', 'urgent'].includes(pr)) f.priority = pr;
        const search = searchRe(qs(req.query, 'search')); if (search) f.$or = [{ ticketId: search }, { subject: search }, { description: search }];
        const [rows, total] = await Promise.all([SupportTicket.find(f).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(), SupportTicket.countDocuments(f)]);
        const names = await ownerNames(rows);
        ok(res, { tickets: rows.map((t) => ticketView(t, names)), total, page, limit, pagination: { ...metaOf(total, page, limit) }, meta: metaOf(total, page, limit) });
    });
    const ticketStats = (ownerFilter) => asyncHandler(async (_req, res) => {
        const rows = await SupportTicket.aggregate([{ $match: ownerFilter }, { $group: { _id: '$status', n: { $sum: 1 } } }]);
        const g = (s) => rows.find((x) => x._id === s)?.n || 0;
        const stats = { total: rows.reduce((a, x) => a + x.n, 0), open: g('open'), inProgress: g('in-progress'), resolved: g('resolved'), closed: g('closed') };
        ok(res, { stats, ...stats });
    });
    const updateTicket = (ownerFilter) => asyncHandler(async (req, res) => {
        const b = parse(z.object({ status: z.string().max(20).optional(), adminResponse: text(4000).optional(), priority: z.enum(['low', 'medium', 'high', 'urgent']).optional(), source: z.string().max(20).optional() }), req.body);
        const id = oid(req.params.id, 'ticket id');
        const cur = await SupportTicket.findOne({ _id: id, ...ownerFilter }).lean();
        if (!cur) throw ApiError.notFound('Ticket not found');
        const set = {};
        if (b.status !== undefined) { if (!TICKET_IN[b.status]) throw ApiError.badRequest('Unknown status'); set.status = TICKET_IN[b.status]; }
        if (b.priority) set.priority = b.priority;
        if (b.adminResponse !== undefined) { if (b.adminResponse.length < 2) throw ApiError.badRequest('Write a reply'); set.adminResponse = b.adminResponse; set.respondedAt = new Date(); if (!set.status && cur.status === 'open') set.status = 'in-progress'; }
        if (!Object.keys(set).length) throw ApiError.badRequest('Nothing to update');
        const t = await SupportTicket.findByIdAndUpdate(id, { $set: set }, { new: true }).lean();
        if (set.adminResponse) announceTicketReply(t); // the reply is saved: tell its owner (socket, push and inbox)
        await recordAudit(req, 'support.update_ticket', { entity: 'ticket', entityId: id, before: { status: cur.status, priority: cur.priority }, after: { ...set, adminResponse: set.adminResponse ? '[reply]' : undefined } });
        ok(res, { ticket: ticketView(t, await ownerNames([t])) }, 'Ticket updated');
    });
    const NOT_RIDER = { ownerType: { $ne: 'DELIVERY_PARTNER' } }; const RIDER = { ownerType: 'DELIVERY_PARTNER' };
    r.get('/support-tickets', need('support'), listTickets(NOT_RIDER));
    r.patch('/support-tickets/:id', need('support', 'write'), updateTicket(NOT_RIDER));
    r.get('/delivery/support-tickets/stats', need('support'), ticketStats(RIDER));
    r.get('/delivery/support-tickets', need('support'), listTickets(RIDER));
    r.patch('/delivery/support-tickets/:id', need('support', 'write'), updateTicket(RIDER));


    // ------------------------------------------------------------------------------------------------ reviews and complaints
    const reviewsOf = (who, populateField, nameField, subjectOf) => asyncHandler(async (req, res) => {
        const { page, limit, skip } = pageOf(req.query, { def: 100, max: 1000 });
        const f = { [`ratings.${who}.rating`]: { $gte: 1 } };
        const rating = Number.parseInt(qs(req.query, 'rating', 3), 10); if (rating >= 1 && rating <= 5) f[`ratings.${who}.rating`] = rating;
        const z = zoneScope(req); if (z) f.zoneId = { $in: z };
        const [rows, total] = await Promise.all([
            FoodOrder.find(f).select(`order_id customerName ratings.${who} ${populateField}`).populate(populateField, nameField).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
            FoodOrder.countDocuments(f),
        ]);
        ok(res, { reviews: rows.map((o) => ({ id: String(o._id), orderId: o.order_id, customerName: o.customerName || '', rating: o.ratings[who].rating, comment: o.ratings[who].comment || '', ratedAt: o.ratings[who].ratedAt, subject: subjectOf(o) || '', subjectId: String(o[populateField.split('.')[0]]?.[populateField.split('.')[1]]?._id ?? o[populateField]?._id ?? '') })), total, page, limit, meta: metaOf(total, page, limit) });
    });
    r.get('/restaurants/reviews', need('restaurants'), reviewsOf('restaurant', 'restaurantId', 'restaurantName', (o) => o.restaurantId?.restaurantName));
    r.get('/delivery/reviews', need('delivery'), reviewsOf('deliveryPartner', 'dispatch.deliveryPartnerId', 'name', (o) => o.dispatch?.deliveryPartnerId?.name));
    const COMPLAINTS = { ownerType: { $ne: 'DELIVERY_PARTNER' }, category: /restaurant|complaint/i };
    r.get('/restaurants/complaints', need('restaurants'), listTickets(COMPLAINTS));
    r.patch('/restaurants/complaints/:id', need('restaurants', 'write'), updateTicket(COMPLAINTS));

    // ------------------------------------------------------------------------------------------------ feedback experience
    // How people rated the app itself. The report page shows 1-10, the store keeps 1-5; "experience" is a named band of it.
    const EXPERIENCE_RATING = { very_bad: 1, bad: 1, below_average: 2, average: 3, above_average: 4, good: 4, very_good: 5 };
    r.get('/feedback-experiences', need('support'), asyncHandler(async (req, res) => {
        const { page, limit, skip } = pageOf(req.query, { def: 10, max: 1000 });
        const f = {};
        const module = qs(req.query, 'module', 12); if (['user', 'restaurant', 'delivery'].includes(module)) f.module = module;
        const range = dateRange(req.query); if (range) f.createdAt = range;
        const scale = Number.parseInt(qs(req.query, 'rating', 3), 10); // the page asks on 1-10
        if (scale >= 1 && scale <= 10) f.rating = Math.ceil(scale / 2);
        const band = EXPERIENCE_RATING[qs(req.query, 'experience', 20)]; if (band) f.rating = band;
        const [rows, total, agg] = await Promise.all([
            FeedbackExperience.find(f).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
            FeedbackExperience.countDocuments(f),
            FeedbackExperience.aggregate([{ $match: f }, { $group: { _id: null, n: { $sum: 1 }, avg: { $avg: '$rating' }, min: { $min: '$rating' }, max: { $max: '$rating' } } }]),
        ]);
        const ids = (m) => rows.filter((x) => x.module === m).map((x) => x.userId);
        const [users, owners, riders, shops] = await Promise.all([
            Customer.find({ _id: { $in: ids('user') } }).select('name phone email').lean(),
            FoodRestaurant.find({ _id: { $in: ids('restaurant') } }).select('restaurantName ownerName ownerPhone ownerEmail').lean(),
            FoodDeliveryPartner.find({ _id: { $in: ids('delivery') } }).select('name phone email').lean(),
            FoodRestaurant.find({ _id: { $in: rows.map((x) => x.restaurantId).filter(Boolean) } }).select('restaurantName').lean(),
        ]);
        const who = new Map([
            ...users.map((u) => [String(u._id), { name: u.name, phone: u.phone, email: u.email }]),
            ...owners.map((u) => [String(u._id), { name: u.restaurantName || u.ownerName, phone: u.ownerPhone, email: u.ownerEmail }]),
            ...riders.map((u) => [String(u._id), { name: u.name, phone: u.phone, email: u.email }]),
        ]);
        const shopName = new Map(shops.map((s) => [String(s._id), s.restaurantName]));
        const s = agg[0];
        ok(res, {
            feedbacks: rows.map((x) => {
                const u = who.get(String(x.userId)) || {};
                return {
                    _id: x._id, id: String(x._id), rating: x.rating, comment: x.comment || '', category: x.category || '', module: x.module, createdAt: x.createdAt,
                    userName: u.name || 'N/A', userPhone: u.phone || 'N/A', userEmail: u.email || 'N/A',
                    restaurantId: x.restaurantId ? { _id: x.restaurantId, restaurantName: shopName.get(String(x.restaurantId)) || '' } : null,
                };
            }),
            pagination: { total, page, limit, pages: metaOf(total, page, limit).totalPages },
            statistics: { totalFeedback: s?.n || 0, averageRating: s ? Math.round(s.avg * 2 * 100) / 100 : 0, minRating: s ? s.min * 2 : 0, maxRating: s ? s.max * 2 : 0 },
        });
    }));
    r.delete('/feedback-experiences/:id', need('support', 'write'), asyncHandler(async (req, res) => {
        const gone = await FeedbackExperience.findByIdAndDelete(oid(req.params.id, 'feedback id')).lean();
        if (!gone) throw ApiError.notFound('Feedback not found');
        await recordAudit(req, 'support.feedback_delete', { entity: 'feedback_experience', entityId: gone._id, before: { module: gone.module, rating: gone.rating } });
        ok(res, null, 'Feedback deleted');
    }));

    // ------------------------------------------------------------------------------------------------ contact messages
    r.get('/contact-messages', need('support'), asyncHandler(async (req, res) => {
        const { page, limit, skip } = pageOf(req.query, { def: 10, max: 100 });
        const f = {};
        const rating = Number.parseInt(qs(req.query, 'rating', 3), 10); if (rating >= 1 && rating <= 5) f.rating = rating;
        const status = qs(req.query, 'status', 10); if (['new', 'read', 'resolved'].includes(status)) f.status = status;
        const search = searchRe(qs(req.query, 'search')); if (search) f.$or = [{ name: search }, { message: search }, { email: search }];
        const [rows, total, byStatus] = await Promise.all([
            ContactMessage.find(f).select('-ip').sort({ createdAt: -1 }).skip(skip).limit(limit).lean(), ContactMessage.countDocuments(f),
            ContactMessage.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }]), // the whole inbox, not just this filter
        ]);
        const n = (s) => byStatus.find((x) => x._id === s)?.n || 0;
        ok(res, { reviews: rows.map((x) => ({ ...x, id: String(x._id) })), pagination: { ...metaOf(total, page, limit), totalPages: metaOf(total, page, limit).totalPages }, total, stats: { new: n('new'), read: n('read'), resolved: n('resolved') } });
    }));
    r.patch('/contact-messages/:id', need('support', 'write'), asyncHandler(async (req, res) => {
        const { status } = parse(z.object({ status: z.enum(['new', 'read', 'resolved']) }), req.body);
        const m = await ContactMessage.findByIdAndUpdate(oid(req.params.id), { $set: { status } }, { new: true }).lean();
        if (!m) throw ApiError.notFound('Message not found');
        await recordAudit(req, 'support.contact_status', { entity: 'contact_message', entityId: m._id, after: { status } });
        ok(res, { message: m }, 'Updated');
    }));

    // ------------------------------------------------------------------------------------------------ safety reports
    r.get('/safety-emergency-reports', need('support'), asyncHandler(async (req, res) => {
        const { page, limit, skip } = pageOf(req.query, { def: 50, max: 200 });
        const f = {};
        const st = qs(req.query, 'status', 12); if (['open', 'in_progress', 'resolved'].includes(st)) f.status = st;
        const pr = qs(req.query, 'priority', 10); if (['low', 'medium', 'high', 'critical'].includes(pr)) f.priority = pr;
        const search = searchRe(qs(req.query, 'search')); if (search) f.$or = [{ description: search }, { orderRef: search }, { category: search }];
        // Unresolved first, then most severe, then newest. (Sorting the priority string itself would put "low" before "medium".)
        const [rows, total, byStatus, criticalOpen] = await Promise.all([
            SafetyReport.aggregate([
                { $match: f },
                { $addFields: { _sev: { $indexOfArray: [['critical', 'high', 'medium', 'low'], '$priority'] }, _done: { $cond: [{ $eq: ['$status', 'resolved'] }, 1, 0] } } },
                { $sort: { _done: 1, _sev: 1, createdAt: -1 } }, { $skip: skip }, { $limit: limit }, { $project: { _sev: 0, _done: 0 } },
            ]),
            SafetyReport.countDocuments(f),
            SafetyReport.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }]),
            SafetyReport.countDocuments({ priority: 'critical', status: { $ne: 'resolved' } }),
        ]);
        const names = await ownerNames(rows.map((x) => ({ ownerType: x.reporterType, ownerId: x.reporterId })));
        const n = (s) => byStatus.find((x) => x._id === s)?.n || 0;
        ok(res, {
            reports: rows.map((x) => ({ ...x, id: String(x._id), reporterName: names.get(String(x.reporterId))?.name || '', reporterPhone: names.get(String(x.reporterId))?.phone || '' })),
            total, page, limit, meta: metaOf(total, page, limit), stats: { open: n('open'), inProgress: n('in_progress'), resolved: n('resolved'), criticalOpen },
        });
    }));
    const safetySet = (field, schema) => asyncHandler(async (req, res) => {
        const b = parse(z.object({ [field]: schema }), req.body);
        const id = oid(req.params.id);
        const cur = await SafetyReport.findById(id).lean();
        if (!cur) throw ApiError.notFound('Report not found');
        if (cur[field] === b[field]) return ok(res, { report: cur, changed: false }, 'No change');
        const x = await SafetyReport.findByIdAndUpdate(id, { $set: { [field]: b[field] } }, { new: true }).lean();
        await recordAudit(req, `safety.set_${field}`, { entity: 'safety_report', entityId: id, before: { [field]: cur[field] }, after: { [field]: b[field] } });
        ok(res, { report: x, changed: true }, 'Updated');
    });
    r.put('/safety-emergency-reports/:id/status', need('support', 'write'), safetySet('status', z.enum(['open', 'in_progress', 'resolved'])));
    r.put('/safety-emergency-reports/:id/priority', need('support', 'write'), safetySet('priority', z.enum(['low', 'medium', 'high', 'critical'])));
    r.delete('/safety-emergency-reports/:id', need('support', 'write'), asyncHandler(async (req, res) => {
        const x = await SafetyReport.findByIdAndDelete(oid(req.params.id)).lean();
        if (!x) throw ApiError.notFound('Report not found');
        await recordAudit(req, 'safety.delete', { entity: 'safety_report', entityId: x._id, before: { status: x.status, category: x.category } });
        ok(res, null, 'Report deleted');
    }));

    // ------------------------------------------------------------------------------------------------ broadcasts
    const broadcastBody = z.object({
        title: text(120).min(2), message: text(1000).min(2), targetType: z.enum(['ALL', 'CUSTOMERS', 'RESTAURANTS', 'DELIVERY', 'CUSTOM']),
        targets: z.array(z.object({ ownerType: z.enum(['USER', 'RESTAURANT', 'DELIVERY_PARTNER']), ownerId: z.string().refine(isId), label: text(120).optional(), subLabel: text(120).optional() })).max(1000).optional(),
        targetIds: z.array(z.string()).max(1000).optional(),
    });
    const audience = async (type, targets) => {
        const sources = [];
        if (type === 'CUSTOM') return targets.map((t) => ({ recipientType: t.ownerType, recipientId: new mongoose.Types.ObjectId(t.ownerId) }));
        if (['ALL', 'CUSTOMERS'].includes(type)) sources.push(['USER', Customer.find({ isActive: { $ne: false } }).select('_id').limit(BROADCAST_CAP).lean()]);
        if (['ALL', 'RESTAURANTS'].includes(type)) sources.push(['RESTAURANT', FoodRestaurant.find({ status: 'approved', deletedAt: null }).select('_id').limit(BROADCAST_CAP).lean()]);
        if (['ALL', 'DELIVERY'].includes(type)) sources.push(['DELIVERY_PARTNER', FoodDeliveryPartner.find({ status: 'approved', deletedAt: null }).select('_id').limit(BROADCAST_CAP).lean()]);
        const out = [];
        for (const [t, q] of sources) for (const d of await q) out.push({ recipientType: t, recipientId: d._id });
        return out.slice(0, BROADCAST_CAP);
    };
    r.post('/notifications/broadcast', need('cms', 'write'), asyncHandler(async (req, res) => {
        const b = parse(broadcastBody, req.body);
        if (b.targetType === 'CUSTOM' && !b.targets?.length) throw ApiError.badRequest('Pick at least one recipient');
        const recipients = await audience(b.targetType, b.targets || []);
        const bc = await Broadcast.create({ title: b.title, message: b.message, targetType: b.targetType, targets: b.targetType === 'CUSTOM' ? b.targets : [], recipientCount: recipients.length, createdBy: req.admin.id, createdByName: req.admin.name });
        let written = 0;
        for (let i = 0; i < recipients.length; i += 1000) {
            const chunk = recipients.slice(i, i + 1000).map((x) => ({ ...x, title: b.title, message: b.message, category: 'broadcast', dedupeKey: `broadcast:${bc._id}` }));
            try { await Notification.insertMany(chunk, { ordered: false }); written += chunk.length; } catch (err) { if (err?.code !== 11000 && !err?.writeErrors) throw err; written += chunk.length - (err.writeErrors?.length || 0); }
        }
        // The inbox rows are written. Now the same audience (the filter above already applied) gets a push and a live socket event.
        // Neither can fail the broadcast: the admin's request has succeeded once the rows exist.
        let push = { jobs: 0 };
        try {
            push = await getPushService().deliverMany(recipients.map((x) => ({ type: x.recipientType, id: x.recipientId })), {
                title: b.title, message: b.message, category: 'broadcast', data: { type: 'broadcast', broadcastId: String(bc._id) },
            }, { dedupeKey: `broadcast:${bc._id}` });
        } catch (err) { req.log?.error?.(`broadcast push failed: ${err.message}`); }
        // The user app subscribes every install to USER_TOPIC, so customers get it on the phone even before they sign in.
        let topic = { sent: false };
        if (['ALL', 'CUSTOMERS'].includes(b.targetType)) {
            topic = await getPushService().toTopic(USER_TOPIC, { title: b.title, message: b.message, category: 'broadcast', data: { type: 'broadcast', broadcastId: String(bc._id) } });
        }
        eventBus.publish(EVENTS.BROADCAST_SENT, { broadcastId: String(bc._id), title: b.title, message: b.message, targetType: b.targetType, recipients: b.targetType === 'CUSTOM' ? recipients.map((x) => ({ type: x.recipientType, id: String(x.recipientId) })) : undefined });
        await recordAudit(req, 'notification.broadcast', { entity: 'broadcast', entityId: bc._id, after: { targetType: b.targetType, recipients: recipients.length, title: b.title } });
        ok(res, { broadcast: { ...bc.toObject(), id: String(bc._id), delivered: written, pushJobs: push.jobs, topicPush: topic.sent } }, 'Broadcast sent', 201);
    }));
    r.get('/notifications/broadcast', need('cms'), asyncHandler(async (req, res) => {
        const { page, limit, skip } = pageOf(req.query, { def: 50, max: 200 });
        const f = { deletedAt: null };
        const [rows, total] = await Promise.all([Broadcast.find(f).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(), Broadcast.countDocuments(f)]);
        ok(res, { items: rows.map((x) => ({ ...x, id: String(x._id) })), total, page, limit, meta: metaOf(total, page, limit) });
    }));
    r.delete('/notifications/broadcast/:id', need('cms', 'write'), asyncHandler(async (req, res) => {
        const id = oid(req.params.id);
        const bc = await Broadcast.findOneAndUpdate({ _id: id, deletedAt: null }, { $set: { deletedAt: new Date() } }).lean();
        if (!bc) throw ApiError.notFound('Broadcast not found');
        // Take it out of people's inboxes too (unread rows only; one that was read stays in history).
        const removed = await Notification.updateMany({ dedupeKey: `broadcast:${id}`, dismissedAt: null }, { $set: { dismissedAt: new Date() } });
        await recordAudit(req, 'notification.broadcast_delete', { entity: 'broadcast', entityId: id, meta: { dismissed: removed.modifiedCount } });
        ok(res, null, 'Broadcast deleted');
    }));
    r.get('/notifications/fssai-expired', need('restaurants'), asyncHandler(async (req, res) => {
        const f = { status: 'approved', fssaiExpiry: { $lt: new Date() } };
        if (zoneScope(req)) f.zoneId = { $in: zoneScope(req) };
        const rows = await FoodRestaurant.find(f).select('restaurantName ownerPhone fssaiNumber fssaiExpiry').sort({ fssaiExpiry: 1 }).limit(200).lean();
        ok(res, { restaurants: rows.map((x) => ({ ...x, id: String(x._id) })), total: rows.length });
    }));

    // ------------------------------------------------------------------------------------------------ dining
    const catBody = z.object({ name: text(80).min(1), imageUrl: z.string().trim().max(500).optional(), isActive: z.boolean().optional(), sortOrder: z.number().int().min(-1000).max(100000).optional() });
    const keyOf = (n) => n.toLowerCase().replace(/\s+/g, ' ').trim();
    r.get('/dining/categories', need('dining'), asyncHandler(async (_req, res) => {
        const rows = await DiningCategory.find().sort({ sortOrder: 1, name: 1 }).limit(500).lean();
        ok(res, { categories: rows.map((x) => ({ ...x, id: String(x._id) })) });
    }));
    r.post('/dining/categories', need('dining', 'write'), asyncHandler(async (req, res) => {
        const b = parse(catBody, req.body);
        let c;
        try { c = await DiningCategory.create({ ...b, nameKey: keyOf(b.name) }); } catch (err) { if (err?.code === 11000) throw ApiError.conflict('A dining category with this name already exists'); throw err; }
        await recordAudit(req, 'dining.category_create', { entity: 'dining_category', entityId: c._id, after: { name: c.name } });
        ok(res, { category: { ...c.toObject(), id: String(c._id) } }, 'Category created', 201);
    }));
    r.patch('/dining/categories/:id', need('dining', 'write'), asyncHandler(async (req, res) => {
        const b = parse(catBody.partial(), req.body);
        const id = oid(req.params.id);
        const set = { ...b }; if (b.name) set.nameKey = keyOf(b.name);
        let c;
        try { c = await DiningCategory.findByIdAndUpdate(id, { $set: set }, { new: true }).lean(); } catch (err) { if (err?.code === 11000) throw ApiError.conflict('A dining category with this name already exists'); throw err; }
        if (!c) throw ApiError.notFound('Category not found');
        await recordAudit(req, 'dining.category_update', { entity: 'dining_category', entityId: id, after: b });
        ok(res, { category: { ...c, id: String(c._id) } }, 'Category updated');
    }));
    r.delete('/dining/categories/:id', need('dining', 'write'), asyncHandler(async (req, res) => {
        const id = oid(req.params.id);
        const c = await DiningCategory.findByIdAndDelete(id).lean();
        if (!c) throw ApiError.notFound('Category not found');
        await FoodRestaurant.updateMany({ 'diningSettings.categoryIds': id }, { $pull: { 'diningSettings.categoryIds': id } });
        await FoodRestaurant.updateMany({ 'diningSettings.primaryCategoryId': id }, { $set: { 'diningSettings.primaryCategoryId': null } });
        await recordAudit(req, 'dining.category_delete', { entity: 'dining_category', entityId: id, before: { name: c.name } });
        ok(res, null, 'Category deleted');
    }));

    r.get('/dining/restaurants', need('dining'), asyncHandler(async (req, res) => {
        const { page, limit, skip } = pageOf(req.query, { def: 200, max: 1000 });
        const f = { status: 'approved' };
        if (zoneScope(req)) f.zoneId = { $in: zoneScope(req) };
        const search = searchRe(qs(req.query, 'search')); if (search) f.restaurantName = search;
        const [rows, total, cats] = await Promise.all([FoodRestaurant.find(f).select('restaurantName ownerName ownerPhone profileImage rating zoneId diningSettings status city area').populate('zoneId', 'name').sort({ restaurantName: 1 }).skip(skip).limit(limit).lean(), FoodRestaurant.countDocuments(f), DiningCategory.find().lean()]);
        const nameOf = new Map(cats.map((c) => [String(c._id), c.name]));
        ok(res, { restaurants: rows.map((x) => ({ ...x, id: String(x._id), name: x.restaurantName, zone: x.zoneId?.name || '', categoryIds: (x.diningSettings?.categoryIds || []).map(String), primaryCategoryId: x.diningSettings?.primaryCategoryId ? String(x.diningSettings.primaryCategoryId) : null, categories: (x.diningSettings?.categoryIds || []).map((c) => ({ id: String(c), name: nameOf.get(String(c)) || '' })) })), total, page, limit, meta: metaOf(total, page, limit) });
    }));
    r.patch('/dining/restaurants/:id', need('dining', 'write'), asyncHandler(async (req, res) => {
        const b = parse(z.object({ isEnabled: z.boolean().optional(), maxGuests: z.number().int().min(1).max(100).optional(), diningType: text(40).optional(), categoryIds: z.array(z.string().refine(isId)).max(20).optional(), primaryCategoryId: z.string().refine(isId).nullable().optional() }), req.body);
        const id = oid(req.params.id, 'restaurant id');
        const f = { _id: id, ...(zoneScope(req) ? { zoneId: { $in: zoneScope(req) } } : {}) };
        const cur = await FoodRestaurant.findOne(f).select('diningSettings').lean();
        if (!cur) throw ApiError.notFound('Restaurant not found');
        const ids = (b.categoryIds || []).map((c) => new mongoose.Types.ObjectId(c));
        if (ids.length && (await DiningCategory.countDocuments({ _id: { $in: ids } })) !== new Set(b.categoryIds).size) throw ApiError.badRequest('Unknown dining category');
        const primary = b.primaryCategoryId ? new mongoose.Types.ObjectId(b.primaryCategoryId) : null;
        if (primary && b.categoryIds && !b.categoryIds.includes(b.primaryCategoryId)) throw ApiError.badRequest('The main category must be one of the chosen categories');
        const set = {};
        if (b.isEnabled !== undefined) set['diningSettings.isEnabled'] = b.isEnabled;
        if (b.maxGuests !== undefined) set['diningSettings.maxGuests'] = b.maxGuests;
        if (b.diningType !== undefined) set['diningSettings.diningType'] = b.diningType;
        if (b.categoryIds !== undefined) set['diningSettings.categoryIds'] = ids;
        if (b.primaryCategoryId !== undefined) set['diningSettings.primaryCategoryId'] = primary;
        if (!Object.keys(set).length) throw ApiError.badRequest('Nothing to update');
        const x = await FoodRestaurant.findByIdAndUpdate(id, { $set: set }, { new: true }).select('restaurantName diningSettings').lean();
        await recordAudit(req, 'dining.restaurant_update', { entity: 'restaurant', entityId: id, before: cur.diningSettings, after: b });
        ok(res, { restaurant: { ...x, id: String(x._id) } }, 'Dining settings saved');
    }));

    return r;
};
