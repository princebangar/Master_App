import crypto from 'node:crypto';
import { z } from 'zod';
import { ApiError } from '../../../../../platform/errors/ApiError.js';
import { otp as defaultOtp, normalizePhone } from '../../../../../core/otp/otp.js';
import { sessions as defaultSessions } from '../../../../../core/auth/sessions.js';
import { Customer } from '../../../../../core/customers/customer.model.js';
import { createSignupGrants, deviceHashOf } from './passenger.models.js';
import { toPassenger } from './passenger.serializers.js';
import { requireName, normalizeGender, emailField, isInactive, ownPhoto } from './passenger.kit.js';

/**
 * Taxi passenger sign-in. The passenger is the SAME person as a food customer (one `users` record, role USER), so one
 * account works in both products and a token from either opens both.
 *
 *   send-otp      a code to the phone; answers the same whether or not the number has an account
 *   verify-otp    a known number -> { exists: true, token, accessToken, refreshToken, user }
 *                 an unknown number -> { exists: false, phone }  (the app then asks for the profile and calls signup)
 *   signup        the profile of a number whose code was just verified on this device -> tokens
 *
 * The code is the platform's one-time code (hashed, single use, five tries, cooldown and hourly cap), under the SAME
 * purpose food uses, so a person asking for codes from both apps shares one budget. A deactivated or deleted account gets
 * no tokens. Password sign-in and the old open register route are not offered: no app calls them, and a password is one
 * more thing to guess.
 */
export const PASSENGER_PURPOSE = 'customer-login'; // must stay equal to food's CUSTOMER_PURPOSE (one budget per phone)
const MAX_TOKENS = 10;

const newReferralCode = () => crypto.randomBytes(5).toString('hex').toUpperCase().slice(0, 8);

const signupBody = z.object({
    name: z.string().max(200),
    phone: z.union([z.string().max(40), z.number()]),
    email: emailField.optional(),
    gender: z.string().max(30).optional(),
    countryCode: z.string().trim().max(6).optional(),
    profileImage: z.union([z.string().max(2000), z.null()]).optional(),
    referralCode: z.string().trim().max(40).optional(),
}).strip();

export const createPassengerAuth = ({
    otp = defaultOtp, sessions = defaultSessions, Model = Customer, grants = createSignupGrants(),
} = {}) => {
    // Plain object (lean): a hydrated document drops `active`, the flag the old taxi backend wrote, and a block must not be missed.
    const findByPhone = (phone) => Model.findOne({ phone, deletedAt: null }).lean();

    const saveToken = async (id, field, token) => {
        if (typeof token !== 'string' || !token.trim() || token.length > 4096) return;
        await Model.updateOne({ _id: id }, { $pull: { [field]: token } });
        await Model.updateOne({ _id: id }, { $push: { [field]: { $each: [token], $slice: -MAX_TOKENS } } });
    };

    const sendOtp = async (phone) => {
        const sent = await otp.request(PASSENGER_PURPOSE, phone);
        return {
            message: 'OTP sent successfully',
            session: { phone: sent.phone, status: 'otp_sent' },
            expiresInSeconds: sent.expiresInSeconds,
            resendAfterSeconds: sent.resendAfterSeconds,
        };
    };

    const sessionFor = async (customer, { fcmToken, platform } = {}) => {
        if (fcmToken) await saveToken(customer._id, platform === 'mobile' || platform === 'android' || platform === 'ios' ? 'fcmTokenMobile' : 'fcmTokens', fcmToken);
        const tokens = await sessions.issue({ userId: customer._id, role: 'USER' });
        return { ...tokens, token: tokens.accessToken, user: toPassenger(customer) };
    };

    const verifyOtp = async (rawPhone, code, { userAgent, fcmToken, platform } = {}) => {
        const { phone } = await otp.verify(PASSENGER_PURPOSE, rawPhone, code);
        const customer = await findByPhone(phone);
        if (customer) {
            if (isInactive(customer)) throw ApiError.unauthorized('Your account is deactivated. Please contact support.');
            const patch = {};
            if (!customer.isVerified) patch.isVerified = true;
            if (!customer.referralCode) patch.referralCode = newReferralCode();
            if (Object.keys(patch).length) {
                await Model.updateOne({ _id: customer._id }, { $set: patch });
                Object.assign(customer, patch);
            }
            return { exists: true, ...(await sessionFor(customer, { fcmToken, platform })) };
        }
        await grants.grant(phone, deviceHashOf(userAgent));
        return { exists: false, phone, session: { phone, status: 'otp_verified' } };
    };

    const signup = async (body, { userAgent, fcmToken, platform } = {}) => {
        const parsed = signupBody.safeParse(body ?? {});
        if (!parsed.success) {
            const i = parsed.error.issues[0];
            throw ApiError.badRequest(`${i.path.length ? `${i.path.join('.')}: ` : ''}${i.message}`);
        }
        const b = parsed.data;
        const phone = normalizePhone(b.phone);
        if (!phone) throw ApiError.badRequest('A valid 10-digit phone number is required');
        const name = requireName(b.name);
        const gender = b.gender ? normalizeGender(b.gender) : '';
        const profileImage = ownPhoto(b.profileImage);
        const device = deviceHashOf(userAgent);

        // The words below are the ones the app watches for to send the person back to the code step.
        if (!(await grants.consume(phone, device))) {
            throw ApiError.badRequest((await grants.exists(phone)) ? 'Verify OTP before signup' : 'OTP session not found');
        }

        try {
            let referredBy = null;
            const ref = (b.referralCode || '').toUpperCase();
            if (ref) {
                if (!/^[A-Z0-9]{4,20}$/.test(ref)) throw ApiError.badRequest('Invalid referral code');
                const inviter = await Model.findOne({ referralCode: ref, deletedAt: null }).select('_id isActive active').lean();
                if (!inviter || isInactive(inviter)) throw ApiError.badRequest('Invalid referral code');
                referredBy = inviter._id;
            }
            if (await Model.exists({ phone, deletedAt: null })) throw ApiError.conflict('Phone number is already registered');

            let customer;
            try {
                const doc = await Model.create({
                    phone, countryCode: '+91', name, ...(b.email ? { email: b.email } : {}), gender, profileImage,
                    isVerified: true, referralCode: newReferralCode(), referredBy,
                });
                customer = doc.toObject();
            } catch (err) {
                if (err?.code === 11000) throw ApiError.conflict('Phone number is already registered');
                throw err;
            }
            // The inviter's reward belongs to the taxi referral rules (Promotions); here only the count moves.
            if (referredBy) await Model.updateOne({ _id: referredBy }, { $inc: { referralCount: 1 } });
            return await sessionFor(customer, { fcmToken, platform });
        } catch (err) {
            await grants.restore(phone, device); // the person did nothing wrong: let them correct the form and send it again
            throw err;
        }
    };

    return { sendOtp, verifyOtp, signup };
};
