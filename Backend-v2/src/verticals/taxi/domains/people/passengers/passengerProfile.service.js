import mongoose from 'mongoose';
import crypto from 'node:crypto';
import { z } from 'zod';
import { ApiError } from '../../../../../platform/errors/ApiError.js';
import { fileStorage } from '../../../../../core/files/storage.js';
import { Customer } from '../../../../../core/customers/customer.model.js';
import { createInboxService } from '../../../../../core/notifications/inbox.js';
import { toPassenger } from './passenger.serializers.js';
import { requireName, normalizeGender, emailField, isInactive, ownPhoto } from './passenger.kit.js';

/**
 * The passenger's own account: read, edit, photo, ask for deletion, and the notification list.
 *
 * Only name, email, gender and photo can be edited from a request; the phone changes only through a code (not offered
 * here), and `role`, `isActive`, wallet and push tokens are not reachable from a body whatever it contains. Every read and
 * write is on the caller's own record, taken from the token.
 *
 * A deletion REQUEST is stored on the account (`deletionRequest`, the field the old taxi backend used, so requests
 * already waiting there still show) and an admin decides; the person is not removed by asking.
 */
const patchBody = z.object({
    name: z.string().max(200).optional(),
    email: emailField.optional(),
    gender: z.string().max(30).optional(),
    profileImage: z.union([z.string().max(2000), z.null()]).optional(),
}).strip();

const DATA_URL = /^data:image\/(?:jpeg|jpg|png|webp|gif);base64,([A-Za-z0-9+/=\s]+)$/i;
const MAX_PHOTO_BYTES = 5 * 1024 * 1024;

const oid = (id) => new mongoose.Types.ObjectId(String(id));

export const createPassengerProfile = ({ storage = fileStorage, inbox = createInboxService(), now = Date.now, Model = Customer } = {}) => {
    const load = async (userId) => {
        const c = await Model.findOne({ _id: userId, deletedAt: null }).lean();
        if (!c || isInactive(c)) throw ApiError.unauthorized('Account not found');
        return c;
    };

    const me = async (userId) => {
        let c = await load(userId);
        if (!c.referralCode) {
            const code = crypto.randomBytes(5).toString('hex').toUpperCase().slice(0, 8);
            await Model.updateOne({ _id: c._id, $or: [{ referralCode: { $exists: false } }, { referralCode: '' }, { referralCode: null }] }, { $set: { referralCode: code } });
            c = await load(userId);
        }
        return { user: toPassenger(c) };
    };

    const update = async (userId, body) => {
        if (!body || typeof body !== 'object' || Array.isArray(body)) throw ApiError.badRequest('Nothing to update');
        const parsed = patchBody.safeParse(body);
        if (!parsed.success) {
            const i = parsed.error.issues[0];
            throw ApiError.badRequest(`${i.path.length ? `${i.path.join('.')}: ` : ''}${i.message}`);
        }
        const b = parsed.data;
        const current = await load(userId);
        const set = {};
        if (b.name !== undefined) set.name = requireName(b.name);
        if (b.email !== undefined) set.email = b.email;
        if (b.gender !== undefined) set.gender = normalizeGender(b.gender);
        if (b.profileImage !== undefined) set.profileImage = ownPhoto(b.profileImage, current.profileImage || '');
        if (Object.keys(set).length) await Model.updateOne({ _id: oid(userId), deletedAt: null }, { $set: set });
        return me(userId);
    };

    /**
     * POST /users/profile-image { dataUrl }. The sign-up form sends the photo BEFORE the person has a token, so this is open
     * to a caller without one (the route puts the registration rate limit in front); the file is checked by its own bytes
     * (a real JPG, PNG, WebP or GIF), never by the name or type the client claimed.
     */
    const uploadPhoto = async (dataUrl) => {
        const m = DATA_URL.exec(typeof dataUrl === 'string' ? dataUrl.slice(0, MAX_PHOTO_BYTES * 2) : '');
        if (!m) throw ApiError.badRequest('dataUrl must be an image (data:image/...;base64,...)');
        const buffer = Buffer.from(m[1].replace(/\s+/g, ''), 'base64');
        if (!buffer.length) throw ApiError.badRequest('The image is empty');
        if (buffer.length > MAX_PHOTO_BYTES) throw new ApiError(413, 'Image is too large (5 MB at most)');
        const stored = await storage.put({ buffer, folder: 'taxi-passengers', visibility: 'public', allow: ['image/jpeg', 'image/png', 'image/webp', 'image/gif'] });
        return { secureUrl: stored.url, publicId: stored.key };
    };

    const requestDeletion = async (userId, rawReason) => {
        const reason = typeof rawReason === 'string' ? rawReason.replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300) : '';
        if (!reason) throw ApiError.badRequest('Deletion reason is required');
        const c = await load(userId);
        if (c.deletionRequest?.status === 'pending') {
            return { created: false, deletionRequestStatus: 'pending', requestedAt: c.deletionRequest.requestedAt || null };
        }
        const requestedAt = new Date(now());
        // Native write: `deletionRequest` is the old taxi field and is not part of the shared customer schema.
        const r = await Model.collection.updateOne(
            { _id: c._id, deletedAt: null, 'deletionRequest.status': { $ne: 'pending' } },
            { $set: { deletionRequest: { status: 'pending', reason, requestedAt, reviewedAt: null, reviewedBy: null, adminNote: '' } } },
        );
        if (!r.modifiedCount) return { created: false, deletionRequestStatus: 'pending', requestedAt };
        return { created: true, deletionRequestStatus: 'pending', requestedAt };
    };

    // ------------------------------------------------------------------------------------------ notifications
    const who = (userId) => ({ role: 'USER', userId });
    const notifications = async (userId) => {
        const { items } = await inbox.list(who(userId), { page: 1, limit: 100 });
        return { results: items.map((n) => ({ id: String(n._id), title: n.title || '', body: n.message || '', image: '', sentAt: n.createdAt || null, isRead: Boolean(n.isRead) })) };
    };
    const dismissNotification = async (userId, id) => {
        if (!mongoose.Types.ObjectId.isValid(id) || String(id).length !== 24) throw ApiError.notFound('Notification not found');
        await inbox.dismiss(who(userId), id);
    };
    const clearNotifications = (userId) => inbox.dismissAll(who(userId));

    return { me, update, uploadPhoto, requestDeletion, notifications, dismissNotification, clearNotifications };
};
