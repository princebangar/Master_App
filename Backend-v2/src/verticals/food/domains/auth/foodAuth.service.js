import crypto from 'node:crypto';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { config as defaultConfig } from '../../../../platform/config/env.js';
import { otp as defaultOtp, phoneProofs as defaultProofs, normalizePhone } from '../../../../core/otp/otp.js';
import { sessions as defaultSessions } from '../../../../core/auth/sessions.js';
import { verifyRefreshToken } from '../../../../core/auth/token.js';
import { verifyPassword } from '../../../../core/identity/password.js';
import { safeSignatureEqual, hmacSha256Hex } from '../../../../platform/util/safeCompare.js';
import { FoodRestaurant } from '../restaurants/restaurant.model.js';
import { FoodDeliveryPartner } from '../delivery/deliveryPartner.model.js';
import { toOwnerRestaurant, toApplicantSummary } from '../partner/partner.serializers.js';
import { signApplicantToken } from '../partner/applicantToken.js';
import { toRiderProfile, toRejectedApplicant } from '../rider/rider.serializers.js';
import { signDraftToken } from '../../../../core/registrationDrafts/registrationDrafts.js';

/**
 * Sign-in for restaurant partners and riders: a code to the phone, then tokens.
 *
 *   request-otp   always answers the same way whether or not the number has an account (it does not reveal who is registered)
 *   verify-otp    proves the phone, and only THEN says what the number is:
 *                   unknown            -> { needsRegistration: true }       (a proof is granted so sign-up is allowed once)
 *                   waiting for review -> { pendingApproval: true }          (no tokens)
 *                   turned away        -> { pendingApproval: true, isRejected: true, rejectionReason } (and a proof, to apply again)
 *                   approved           -> { accessToken, refreshToken, user }
 *   web login     restaurant owners can also use email + password; a correct password sends a code to the phone on file and
 *                 returns a `ticket` (signed, 10 minutes, bound to that restaurant) which the code must be sent with.
 *                 Five wrong passwords lock the password step for 15 minutes.
 *
 * A phone can own several restaurants; sign-in picks the newest approved one, else the newest.
 * Rejected, closed (deleted) and not-yet-approved accounts get no tokens. Refresh re-checks the account, so a rejection
 * takes effect at the next refresh at the latest (the auth middleware also re-checks on every request).
 */
const PURPOSE = Object.freeze({
    restaurantLogin: 'restaurant-login',
    restaurantRegister: 'restaurant-register',
    restaurantWeb: 'restaurant-web',
    deliveryLogin: 'delivery-login',
    deliveryRegister: 'delivery-register',
});
export { PURPOSE as AUTH_PURPOSE };

const TICKET_TTL_MS = 10 * 60_000;
const MAX_TOKENS = 10;
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;

export const createFoodAuth = ({
    otp = defaultOtp, proofs = defaultProofs, sessions = defaultSessions, config = defaultConfig, now = Date.now,
    Restaurant = FoodRestaurant, Partner = FoodDeliveryPartner,
} = {}) => {
    // ---------------------------------------------------------------- finding the account
    const restaurantsOf = (phone10) => Restaurant.find({ ownerPhoneLast10: phone10, deletedAt: null }).sort({ createdAt: -1 });
    const pickRestaurant = async (phone10) => {
        const rows = await restaurantsOf(phone10).lean();
        return rows.find((r) => r.status === 'approved') || rows[0] || null;
    };
    const partnerOf = (phone10) => Partner.findOne({ phone: phone10, deletedAt: null }).lean(); // phones are stored as the 10 digits

    const saveToken = async (Model, id, field, token) => {
        if (typeof token !== 'string' || !token.trim() || token.length > 4096) return;
        await Model.updateOne({ _id: id }, { $pull: { [field]: token } });
        await Model.updateOne({ _id: id }, { $push: { [field]: { $each: [token], $slice: -MAX_TOKENS } } });
    };

    const restaurantSession = async (r, { fcmToken, platform } = {}) => {
        const tokens = await sessions.issue({ userId: r._id, role: 'RESTAURANT' });
        if (fcmToken) await saveToken(Restaurant, r._id, platform === 'mobile' ? 'fcmTokenMobile' : 'fcmTokens', fcmToken);
        const user = toOwnerRestaurant(r);
        return { ...tokens, user, restaurant: user };
    };

    // ---------------------------------------------------------------- restaurant, phone code
    // The restaurant app signs in with a 6-digit code.
    const restaurantRequestOtp = async (phone) => otp.request(PURPOSE.restaurantLogin, phone, { length: 6 });

    const restaurantVerifyOtp = async (rawPhone, code, extras = {}) => {
        const { phone } = await otp.verify(PURPOSE.restaurantLogin, rawPhone, code);
        const r = await pickRestaurant(phone);
        if (!r) {
            await proofs.grant(PURPOSE.restaurantRegister, phone);
            return { needsRegistration: true, phone, draftToken: signDraftToken('restaurant', phone, config) }; // opens the saved half-filled sign-up (core/registrationDrafts)
        }
        // An applicant has no session, but their phone is kept so the admin's decision (approved / not approved, with the reason) can reach them.
        if ((r.status === 'pending' || r.status === 'rejected') && extras.fcmToken) {
            try { await saveToken(Restaurant, r._id, extras.platform === 'mobile' ? 'fcmTokenMobile' : 'fcmTokens', extras.fcmToken); } catch { /* a push problem never blocks the applicant */ }
        }
        if (r.status === 'pending') {
            return { pendingApproval: true, isRejected: false, phone, message: 'Your registration is under review. We will let you know once it is approved.', restaurant: toApplicantSummary(r) };
        }
        if (r.status === 'rejected') {
            await proofs.grant(PURPOSE.restaurantRegister, phone);
            return { pendingApproval: true, isRejected: true, phone, rejectionReason: r.rejectionReason || '', message: 'Your registration was not approved.', restaurant: toApplicantSummary(r), onboardingToken: signApplicantToken(phone, config) };
        }
        return restaurantSession(r, extras);
    };

    // ---------------------------------------------------------------- restaurant, web login (email + password, then code)
    const signTicket = (restaurantId) => {
        const body = Buffer.from(JSON.stringify({ r: String(restaurantId), exp: now() + TICKET_TTL_MS, n: crypto.randomBytes(8).toString('hex') })).toString('base64url');
        return `${body}.${hmacSha256Hex(config.auth.refreshSecret, `web-ticket|${body}`)}`;
    };
    const readTicket = (ticket) => {
        const [body, sig] = String(ticket || '').split('.');
        if (!body || !sig || !safeSignatureEqual(hmacSha256Hex(config.auth.refreshSecret, `web-ticket|${body}`), sig)) throw ApiError.unauthorized('Your sign-in session is invalid. Start again.');
        let data;
        try { data = JSON.parse(Buffer.from(body, 'base64url').toString()); } catch { throw ApiError.unauthorized('Your sign-in session is invalid. Start again.'); }
        if (!(data.exp > now())) throw ApiError.unauthorized('Your sign-in session has expired. Start again.');
        return data.r;
    };

    const BAD_LOGIN = () => ApiError.unauthorized('Invalid email or password');

    const webLoginRequestOtp = async (email, password) => {
        const mail = typeof email === 'string' ? email.trim().toLowerCase() : '';
        if (!EMAIL.test(mail) || typeof password !== 'string' || !password || password.length > 200) throw BAD_LOGIN();
        const r = await Restaurant.findOne({ ownerEmail: new RegExp(`^${mail.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'), deletedAt: null, status: 'approved' }).select('+portalPassword').lean();
        if (!r?.portalPassword) { await verifyPassword(password, null); throw BAD_LOGIN(); } // same time as a real check
        if (!config.otp?.relaxedLimits && r.portalLockedUntil && new Date(r.portalLockedUntil).getTime() > now()) {
            throw ApiError.tooMany('Too many wrong passwords. Try again in a few minutes, or sign in with your phone.', { code: 'PASSWORD_LOCKED' });
        }
        if (!(await verifyPassword(password, r.portalPassword))) {
            if (config.otp?.relaxedLimits) throw BAD_LOGIN();
            const upd = await Restaurant.findOneAndUpdate({ _id: r._id }, { $inc: { portalFailedAttempts: 1 } }, { new: true }).select('portalFailedAttempts').lean();
            if (upd.portalFailedAttempts >= 5) await Restaurant.updateOne({ _id: r._id }, { $set: { portalFailedAttempts: 0, portalLockedUntil: new Date(now() + 15 * 60_000) } });
            throw BAD_LOGIN();
        }
        await Restaurant.updateOne({ _id: r._id }, { $set: { portalFailedAttempts: 0, portalLockedUntil: null } });
        const sent = await otp.request(PURPOSE.restaurantWeb, r.ownerPhone);
        return { ticket: signTicket(r._id), phoneHint: `******${sent.phone.slice(-4)}`, ...sent };
    };

    const ticketRestaurant = async (ticket, email) => {
        const id = readTicket(ticket);
        const r = await Restaurant.findOne({ _id: id, deletedAt: null, status: 'approved' }).lean();
        const mail = typeof email === 'string' ? email.trim().toLowerCase() : '';
        if (!r || (mail && String(r.ownerEmail || '').toLowerCase() !== mail)) throw ApiError.unauthorized('Your sign-in session is invalid. Start again.');
        return r;
    };

    const webLoginResendOtp = async (ticket, email) => {
        const r = await ticketRestaurant(ticket, email);
        const sent = await otp.request(PURPOSE.restaurantWeb, r.ownerPhone);
        return { phoneHint: `******${sent.phone.slice(-4)}`, ...sent };
    };

    const webLoginVerifyOtp = async (ticket, email, code, extras = {}) => {
        const r = await ticketRestaurant(ticket, email);
        await otp.verify(PURPOSE.restaurantWeb, r.ownerPhone, code);
        return restaurantSession(r, extras);
    };

    // ---------------------------------------------------------------- rider
    // 6 digits, like the restaurant app: the rider app's sign-in code field takes exactly 6 (DeliveryApk utils/fieldRules.js).
    const deliveryRequestOtp = async (phone) => otp.request(PURPOSE.deliveryLogin, phone, { length: 6 });

    const deliveryVerifyOtp = async (rawPhone, code, { fcmToken } = {}) => {
        const { phone } = await otp.verify(PURPOSE.deliveryLogin, rawPhone, code);
        const p = await partnerOf(phone);
        if (!p) {
            await proofs.grant(PURPOSE.deliveryRegister, phone);
            // draftToken: opens this number's half-filled sign-up form (see core/registrationDrafts), so the form can carry on after the app was closed or reinstalled
            return { needsRegistration: true, phone, draftToken: signDraftToken('rider', phone, config) };
        }
        if (p.status === 'pending') {
            return { pendingApproval: true, isRejected: false, phone, message: 'Your application is under review. We will let you know once it is approved.' };
        }
        if (p.status === 'rejected') {
            await proofs.grant(PURPOSE.deliveryRegister, phone);
            return { pendingApproval: true, isRejected: true, phone, rejectionReason: p.rejectionReason || '', message: 'Your application was not approved.', deliveryPartner: toRejectedApplicant(p) };
        }
        if (p.status === 'deactivated') throw ApiError.forbidden('Your delivery account has been deactivated. Please contact support.');
        const tokens = await sessions.issue({ userId: p._id, role: 'DELIVERY_PARTNER' });
        if (fcmToken) await saveToken(Partner, p._id, 'fcmTokens', fcmToken);
        return { ...tokens, user: toRiderProfile(p) };
    };

    // ---------------------------------------------------------------- shared
    const accountCheck = async ({ userId, role }) => {
        if (role === 'RESTAURANT') {
            const r = await Restaurant.findById(userId).select('status deletedAt').lean();
            if (!r || r.deletedAt || r.status !== 'approved') throw ApiError.unauthorized('This account is no longer active');
        } else if (role === 'DELIVERY_PARTNER') {
            const p = await Partner.findById(userId).select('status deletedAt').lean();
            if (!p || p.deletedAt || p.status !== 'approved') throw ApiError.unauthorized('This account is no longer active');
        } else {
            throw ApiError.unauthorized('Invalid or expired refresh token');
        }
    };

    const refresh = (refreshToken) => sessions.refresh(refreshToken, { check: accountCheck }).then(({ accessToken, refreshToken: rt }) => ({ accessToken, refreshToken: rt }));

    /** A phone that signs out stops getting pushes for ALL of its owner's outlets (they share the phone), not only the one that was open. */
    const ownerScope = async (role, userId) => {
        if (role !== 'RESTAURANT') return { _id: userId };
        const me = await Restaurant.findById(userId).select('ownerPhoneLast10').lean();
        return me?.ownerPhoneLast10 ? { ownerPhoneLast10: me.ownerPhoneLast10 } : { _id: userId };
    };

    const logout = async (refreshToken, { fcmToken } = {}) => {
        const revoked = await sessions.revoke(refreshToken);
        let who = null;
        try { who = verifyRefreshToken(refreshToken, config); } catch { /* an expired token still logs out; it just cannot name a device */ }
        const role = String(who?.role || '').toUpperCase();
        const userId = who?.userId;
        // A device token is removed only for someone who held a live refresh token for that account.
        if (revoked && fcmToken && typeof fcmToken === 'string' && userId) {
            const m = role === 'RESTAURANT' ? Restaurant : role === 'DELIVERY_PARTNER' ? Partner : null;
            if (m) await m.updateMany(await ownerScope(role, userId), { $pull: { fcmTokens: fcmToken, ...(role === 'RESTAURANT' ? { fcmTokenMobile: fcmToken } : {}) } });
        }
    };

    const me = async ({ role, userId }) => {
        if (role === 'RESTAURANT') {
            const r = await Restaurant.findById(userId).lean();
            if (!r || r.deletedAt) throw ApiError.unauthorized('Account not found');
            const user = toOwnerRestaurant(r);
            return { user, restaurant: user };
        }
        if (role === 'DELIVERY_PARTNER') {
            const p = await Partner.findById(userId).lean();
            if (!p || p.deletedAt) throw ApiError.unauthorized('Account not found');
            return { user: toRiderProfile(p) };
        }
        return null;
    };

    /** Add or remove a push token for the signed-in account (POST /fcm-tokens/save, /mobile/save; DELETE /remove/:token). */
    const pushToken = async ({ role, userId }, token, platform, remove = false) => {
        const [Model, web, mobile] = role === 'RESTAURANT' ? [Restaurant, 'fcmTokens', 'fcmTokenMobile'] : role === 'DELIVERY_PARTNER' ? [Partner, 'fcmTokens', 'fcmTokens'] : [null];
        if (!Model) throw ApiError.forbidden('Push tokens are not supported for this account');
        if (typeof token !== 'string' || !token.trim() || token.length > 4096) throw ApiError.badRequest('A valid token is required');
        const field = platform === 'mobile' ? mobile : web;
        if (remove) await Model.updateMany(await ownerScope(role, userId), { $pull: { [field]: token } });
        else await saveToken(Model, userId, field, token);
    };

    return {
        restaurantRequestOtp, restaurantVerifyOtp, webLoginRequestOtp, webLoginResendOtp, webLoginVerifyOtp,
        deliveryRequestOtp, deliveryVerifyOtp, refresh, logout, me, pushToken, normalizePhone,
    };
};
