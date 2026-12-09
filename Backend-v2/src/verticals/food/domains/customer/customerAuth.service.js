import crypto from 'node:crypto';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { otp as defaultOtp, normalizePhone } from '../../../../core/otp/otp.js';
import { sessions as defaultSessions } from '../../../../core/auth/sessions.js';
import { verifyRefreshToken } from '../../../../core/auth/token.js';
import { Customer } from '../../../../core/customers/customer.model.js';
import { toCustomerProfile } from './customer.serializers.js';
import { rewardCustomerReferral } from './referral.js';

/**
 * Customer sign-in: a code to the phone, then tokens. There is no separate sign-up: the first correct code for a number
 * creates the account (the apps show a "what should we call you" step when the answer says `needsNamePrompt`).
 *
 *   request-otp   answers the same whether or not the number has an account
 *   verify-otp    -> { accessToken, refreshToken, user, isNewUser, needsNamePrompt }
 *
 * A blocked (deactivated) or deleted account gets no tokens. Refresh re-checks the account, and an admin blocking someone
 * also revokes their sessions, so a block takes effect at the next request.
 */
export const CUSTOMER_PURPOSE = 'customer-login';
const MAX_TOKENS = 10;

/** A display name from user input: plain text, 2 to 80 characters, no markup or control characters. */
export const cleanName = (v) => {
    if (typeof v !== 'string') return null;
    const s = v.replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim();
    return s.length >= 2 && s.length <= 80 ? s : null;
};

const newReferralCode = () => crypto.randomBytes(5).toString('hex').toUpperCase().slice(0, 8);

export const createCustomerAuth = ({ otp = defaultOtp, sessions = defaultSessions, Model = Customer, rewardReferral = rewardCustomerReferral } = {}) => {
    const saveToken = async (id, field, token) => {
        if (typeof token !== 'string' || !token.trim() || token.length > 4096) return;
        await Model.updateOne({ _id: id }, { $pull: { [field]: token } });
        await Model.updateOne({ _id: id }, { $push: { [field]: { $each: [token], $slice: -MAX_TOKENS } } });
    };

    const requestOtp = (phone) => otp.request(CUSTOMER_PURPOSE, phone);

    const findByPhone = (phone) => Model.findOne({ phone, deletedAt: null });

    const create = async (phone, name, ref) => {
        let referredBy = null;
        if (typeof ref === 'string' && /^[A-Za-z0-9]{4,20}$/.test(ref.trim())) {
            const inviter = await Model.findOne({ referralCode: ref.trim().toUpperCase(), isActive: { $ne: false }, deletedAt: null }).select('_id').lean();
            referredBy = inviter?._id ?? null;
        }
        try {
            const created = await Model.create({ phone, countryCode: '+91', ...(name ? { name } : {}), isVerified: true, referralCode: newReferralCode(), referredBy });
            // Pays the inviter when the referral rules allow it; never fails the sign-in.
            if (referredBy) await rewardReferral({ referrerId: referredBy, refereeId: created._id, refereePhone: phone });
            return created;
        } catch (err) {
            if (err?.code !== 11000) throw err;
            return findByPhone(phone); // two first logins for one number at once: both end up on the same account
        }
    };

    const verifyOtp = async (rawPhone, code, { name, ref, fcmToken, platform } = {}) => {
        const { phone } = await otp.verify(CUSTOMER_PURPOSE, rawPhone, code);
        let customer = await findByPhone(phone);
        let isNewUser = false;
        if (customer && customer.isActive === false) throw ApiError.unauthorized('Your account is deactivated. Please contact support.');
        if (!customer) {
            customer = await create(phone, cleanName(name), ref);
            isNewUser = true;
            if (!customer || customer.isActive === false) throw ApiError.unauthorized('Your account is deactivated. Please contact support.');
        } else {
            const patch = {};
            if (!customer.isVerified) patch.isVerified = true;
            if (!customer.referralCode) patch.referralCode = newReferralCode();
            const given = cleanName(name);
            if (given && !String(customer.name || '').trim()) patch.name = given;
            if (Object.keys(patch).length) {
                await Model.updateOne({ _id: customer._id }, { $set: patch });
                Object.assign(customer, patch);
            }
        }
        if (fcmToken) await saveToken(customer._id, platform === 'mobile' ? 'fcmTokenMobile' : 'fcmTokens', fcmToken);
        const tokens = await sessions.issue({ userId: customer._id, role: 'USER' });
        const user = toCustomerProfile(customer.toObject ? customer.toObject() : customer);
        const hasName = Boolean(String(user.name || '').trim());
        return { ...tokens, user, isNewUser, needsNamePrompt: !hasName };
    };

    const accountCheck = async ({ userId, role }) => {
        if (role !== 'USER') throw ApiError.unauthorized('Invalid or expired refresh token');
        const c = await Model.findById(userId).select('isActive deletedAt').lean();
        if (!c || c.deletedAt || c.isActive === false) throw ApiError.unauthorized('This account is no longer active');
    };

    const refresh = (refreshToken) => sessions.refresh(refreshToken, { check: accountCheck }).then(({ accessToken, refreshToken: rt }) => ({ accessToken, refreshToken: rt }));

    const logout = async (refreshToken, { fcmToken } = {}) => {
        const revoked = await sessions.revoke(refreshToken);
        let who = null;
        try { who = verifyRefreshToken(refreshToken); } catch { /* an expired token still logs out; it just cannot name a device */ }
        if (revoked && fcmToken && typeof fcmToken === 'string' && who?.userId && String(who.role).toUpperCase() === 'USER') {
            await Model.updateOne({ _id: who.userId }, { $pull: { fcmTokens: fcmToken, fcmTokenMobile: fcmToken } });
        }
    };

    const me = async (userId) => {
        const c = await Model.findOne({ _id: userId, deletedAt: null }).lean();
        if (!c) throw ApiError.unauthorized('Account not found');
        return { user: toCustomerProfile(c) };
    };

    const pushToken = async (userId, token, platform, remove = false) => {
        if (typeof token !== 'string' || !token.trim() || token.length > 4096) throw ApiError.badRequest('A valid token is required');
        const field = platform === 'mobile' ? 'fcmTokenMobile' : 'fcmTokens';
        if (remove) await Model.updateOne({ _id: userId }, { $pull: { [field]: token } });
        else await saveToken(userId, field, token);
    };

    return { requestOtp, verifyOtp, refresh, logout, me, pushToken, normalizePhone };
};
