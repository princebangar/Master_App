import express from 'express';
import mongoose from 'mongoose';
import { asyncHandler } from '../../platform/http/asyncHandler.js';
import { sendResponse } from '../../platform/http/response.js';
import { ApiError } from '../../platform/errors/ApiError.js';

/**
 * The in-app notification inbox: a list per person that the apps poll. Push, SMS and WhatsApp are separate senders; this
 * is the record the app shows, written by `notify()`.
 *
 * A row belongs to ONE recipient (type + id) and every read, mark-read and dismiss is scoped to the caller's own
 * (role, id) taken from the token, so a guessed notification id from someone else changes nothing. A broadcast to a whole
 * audience is many rows (one per recipient), which keeps read/dismiss per person.
 * `recipientType` uses the auth roles: USER, RESTAURANT, DELIVERY_PARTNER.
 */
const schema = new mongoose.Schema(
    {
        recipientType: { type: String, required: true },
        recipientId: { type: mongoose.Schema.Types.ObjectId, required: true },
        title: { type: String, required: true, trim: true, maxlength: 200 },
        message: { type: String, default: '', trim: true, maxlength: 2000 },
        link: { type: String, default: '', trim: true, maxlength: 500 },
        category: { type: String, default: 'general', trim: true, maxlength: 60 },
        isRead: { type: Boolean, default: false },
        readAt: { type: Date, default: null },
        dismissedAt: { type: Date, default: null },
        // A repeat of the same event (a retried job) creates one row.
        dedupeKey: { type: String, default: undefined },
    },
    { collection: 'notifications', timestamps: true },
);
schema.index({ recipientType: 1, recipientId: 1, dismissedAt: 1, createdAt: -1 });
schema.index({ recipientType: 1, recipientId: 1, dedupeKey: 1 }, { unique: true, partialFilterExpression: { dedupeKey: { $type: 'string' } } });

export const Notification = mongoose.models.Notification || mongoose.model('Notification', schema);

const oid = (v) => new mongoose.Types.ObjectId(String(v));

export const notify = async (recipientType, recipientId, { title, message = '', link = '', category = 'general', dedupeKey } = {}) => {
    if (!title) throw new Error('notification needs a title');
    try {
        const row = await Notification.create({ recipientType, recipientId: oid(recipientId), title, message, link, category, ...(dedupeKey ? { dedupeKey: String(dedupeKey) } : {}) });
        return { created: true, id: row._id };
    } catch (err) {
        if (err?.code === 11000) return { created: false };
        throw err;
    }
};

const clampInt = (v, d, lo, hi) => Math.min(hi, Math.max(lo, Math.floor(Number(v)) || d));

export const createInboxService = () => ({
    list: async (who, query = {}) => {
        const page = clampInt(query.page, 1, 1, 10_000);
        const limit = clampInt(query.limit, 50, 1, 100);
        const filter = { recipientType: who.role, recipientId: oid(who.userId), dismissedAt: null };
        const [items, total, unreadCount] = await Promise.all([
            Notification.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
            Notification.countDocuments(filter),
            Notification.countDocuments({ ...filter, isRead: false }),
        ]);
        return { items, unreadCount, meta: { total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) } };
    },
    markRead: async (who, id) => {
        const r = await Notification.updateOne({ _id: id, recipientType: who.role, recipientId: oid(who.userId), dismissedAt: null }, { $set: { isRead: true, readAt: new Date() } });
        if (!r.matchedCount) throw ApiError.notFound('Notification not found');
    },
    dismiss: async (who, id) => {
        const r = await Notification.updateOne({ _id: id, recipientType: who.role, recipientId: oid(who.userId), dismissedAt: null }, { $set: { dismissedAt: new Date(), isRead: true } });
        if (!r.matchedCount) throw ApiError.notFound('Notification not found');
    },
    markAllRead: async (who) => (await Notification.updateMany({ recipientType: who.role, recipientId: oid(who.userId), dismissedAt: null, isRead: false }, { $set: { isRead: true, readAt: new Date() } })).modifiedCount,
    dismissAll: async (who) => (await Notification.updateMany({ recipientType: who.role, recipientId: oid(who.userId), dismissedAt: null }, { $set: { dismissedAt: new Date(), isRead: true } })).modifiedCount,
});

/** GET /inbox, PATCH /inbox/read-all, PATCH /:id/read, DELETE /:id, DELETE /inbox/all. Mount behind sign-in. */
export const createInboxRouter = ({ service = createInboxService() } = {}) => {
    const router = express.Router();
    const who = (req) => ({ role: req.user.role, userId: req.user.userId });
    const checkId = (id) => { if (!mongoose.Types.ObjectId.isValid(id) || String(id).length !== 24) throw ApiError.notFound('Notification not found'); return id; };
    router.get('/inbox', asyncHandler(async (req, res) => sendResponse(res, 200, 'Notifications fetched', await service.list(who(req), req.query))));
    router.patch('/inbox/read-all', asyncHandler(async (req, res) => sendResponse(res, 200, 'All notifications marked as read', { updated: await service.markAllRead(who(req)) })));
    router.delete('/inbox/all', asyncHandler(async (req, res) => sendResponse(res, 200, 'Notifications cleared', { cleared: await service.dismissAll(who(req)) })));
    router.patch('/:id/read', asyncHandler(async (req, res) => { await service.markRead(who(req), checkId(req.params.id)); return sendResponse(res, 200, 'Marked as read', null); }));
    router.delete('/:id', asyncHandler(async (req, res) => { await service.dismiss(who(req), checkId(req.params.id)); return sendResponse(res, 200, 'Notification removed', null); }));
    return router;
};
