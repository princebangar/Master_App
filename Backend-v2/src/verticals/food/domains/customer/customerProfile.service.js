import { z } from 'zod';
import mongoose from 'mongoose';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { otp as defaultOtp, normalizePhone } from '../../../../core/otp/otp.js';
import { sessions as defaultSessions } from '../../../../core/auth/sessions.js';
import { fileStorage } from '../../../../core/files/storage.js';
import { Customer } from '../../../../core/customers/customer.model.js';
import { getBalance } from '../../../../core/wallet/customerWallet.js';
import { FoodOrder } from '../../../../engines/commerce/orders/order.model.js';
import { TERMINAL_STATUSES } from '../../../../engines/commerce/orders/orderStatus.js';
import { createImageResolver } from '../partner/images.js';
import { toCustomerProfile } from './customer.serializers.js';
import { cleanName } from './customerAuth.service.js';

/**
 * The customer's own profile: read, edit (name, email, phone, birthday, gender, avatar), change phone (needs a code to the
 * NEW number), delete the account.
 *
 * Only the fields below can be edited; `role`, `isActive`, `isVerified`, wallet and push tokens are not reachable from a request
 * body whatever it contains. The phone can only change through the code flow, never by a plain PATCH.
 *
 * Deleting: refused while an order is still in progress or money is left in the wallet (it would be stranded on a closed
 * account); otherwise the account is anonymised, its sessions end, and the phone number is released so the person can come
 * back later as a new customer.
 */
const EMAIL = z.string().trim().toLowerCase().max(254).email();
const day = z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use the format YYYY-MM-DD').refine((s) => !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s), 'Not a real date');

const patchBody = z.object({
    name: z.string().max(200).optional(),
    email: z.union([EMAIL, z.literal('')]).optional(),
    phone: z.union([z.string().max(40), z.number()]).optional(),
    dateOfBirth: z.union([day, z.literal(''), z.null()]).optional(),
    anniversary: z.union([day, z.literal(''), z.null()]).optional(),
    gender: z.enum(['male', 'female', 'other', 'prefer-not-to-say', '']).optional(),
    profileImage: z.union([z.string().max(2000), z.null()]).optional(),
});

const firstIssue = (r) => {
    const i = r.error.issues[0];
    return ApiError.badRequest(`${i.path.length ? `${i.path.join('.')}: ` : ''}${i.message}`);
};

export const createCustomerProfile = ({ otp = defaultOtp, sessions = defaultSessions, storage = fileStorage, now = Date.now, invalidate = () => {} } = {}) => {
    const images = createImageResolver({ storage });
    const oid = (id) => new mongoose.Types.ObjectId(String(id));
    const phoneChangePurpose = (id) => `customer-phone-change:${id}`;

    const load = async (userId) => {
        const c = await Customer.findOne({ _id: userId, deletedAt: null }).lean();
        if (!c) throw ApiError.unauthorized('Account not found');
        return c;
    };

    const get = async (userId) => ({ user: toCustomerProfile(await load(userId)) });

    const update = async (userId, body) => {
        if (!body || typeof body !== 'object' || Array.isArray(body)) throw ApiError.badRequest('Nothing to update');
        const parsed = patchBody.safeParse(body);
        if (!parsed.success) throw firstIssue(parsed);
        const b = parsed.data;
        const current = await load(userId);
        const set = {};

        if (b.name !== undefined) {
            const name = cleanName(b.name);
            if (!name) throw ApiError.badRequest('Enter a valid name (2 to 80 characters)');
            set.name = name;
        }
        if (b.email !== undefined) set.email = b.email;
        if (b.phone !== undefined && b.phone !== '') {
            const p = normalizePhone(b.phone);
            if (!p) throw ApiError.badRequest('Enter a valid 10-digit phone number');
            if (p !== current.phone) throw ApiError.badRequest('To change your phone number, verify it with a code first.', { code: 'PHONE_CHANGE_NEEDS_OTP' });
        }
        for (const key of ['dateOfBirth', 'anniversary']) {
            if (b[key] === undefined) continue;
            if (!b[key]) { set[key] = null; continue; }
            const d = new Date(`${b[key]}T00:00:00Z`);
            if (d.getTime() > now()) throw ApiError.badRequest(`${key === 'dateOfBirth' ? 'Date of birth' : 'Anniversary'} cannot be in the future`);
            set[key] = d;
        }
        if (b.gender !== undefined) set.gender = b.gender;
        if (b.profileImage !== undefined) {
            set.profileImage = b.profileImage ? await images.fromReference(b.profileImage, { visibility: 'public', current: [current.profileImage].filter(Boolean) }) : '';
        }

        if (Object.keys(set).length) await Customer.updateOne({ _id: oid(userId), deletedAt: null }, { $set: set });
        return get(userId);
    };

    /** POST /profile/profile-image: the file is checked by content (a real JPG, PNG, WebP or GIF), never by its name. */
    const setImage = async (userId, file) => {
        if (!file?.buffer) throw ApiError.badRequest('Choose an image to upload');
        await load(userId);
        const stored = await storage.put({ buffer: file.buffer, folder: 'customers', visibility: 'public', allow: ['image/jpeg', 'image/png', 'image/webp', 'image/gif'] });
        await Customer.updateOne({ _id: oid(userId), deletedAt: null }, { $set: { profileImage: stored.url } });
        return { profileImage: stored.url, ...(await get(userId)) };
    };

    const requestPhoneChange = async (userId, rawPhone) => {
        const phone = normalizePhone(rawPhone);
        if (!phone) throw ApiError.badRequest('Enter a valid 10-digit phone number');
        const current = await load(userId);
        if (phone === current.phone) throw ApiError.badRequest('This is already your number');
        if (await Customer.exists({ phone, deletedAt: null })) throw ApiError.conflict('This number is already registered with another account');
        return otp.request(phoneChangePurpose(userId), phone);
    };

    const confirmPhoneChange = async (userId, rawPhone, code) => {
        const { phone } = await otp.verify(phoneChangePurpose(userId), rawPhone, code);
        try {
            const r = await Customer.updateOne({ _id: oid(userId), deletedAt: null }, { $set: { phone, isVerified: true } });
            if (!r.matchedCount) throw ApiError.unauthorized('Account not found');
        } catch (err) {
            if (err?.code === 11000) throw ApiError.conflict('This number is already registered with another account');
            throw err;
        }
        return get(userId);
    };

    const remove = async (userId) => {
        const c = await load(userId);
        if (await FoodOrder.exists({ userId: oid(userId), orderStatus: { $nin: TERMINAL_STATUSES } })) {
            throw ApiError.conflict('You have an order in progress. You can delete your account once it is complete.', { code: 'ORDER_IN_PROGRESS' });
        }
        if ((await getBalance(userId)) > 0) {
            throw ApiError.conflict('Your wallet still has money in it. Use it or contact support before deleting your account.', { code: 'WALLET_BALANCE' });
        }
        // Released phone: the unique index on `phone` must not block the same number signing up again.
        const done = await Customer.updateOne(
            { _id: oid(userId), deletedAt: null },
            {
                $set: {
                    deletedAt: new Date(now()), isActive: false, phone: `deleted:${userId}`, name: '', email: '', profileImage: '', referralCode: '',
                    fcmTokens: [], fcmTokenMobile: [], addresses: [], dateOfBirth: null, anniversary: null, gender: '', isVerified: false,
                },
            },
        );
        if (!done.modifiedCount) throw ApiError.unauthorized('Account not found');
        await sessions.revokeAll(oid(userId), 'USER');
        invalidate('USER', String(userId));
        return { deleted: true, phoneLast4: String(c.phone).slice(-4) };
    };

    return { get, update, setImage, requestPhoneChange, confirmPhoneChange, remove };
};
