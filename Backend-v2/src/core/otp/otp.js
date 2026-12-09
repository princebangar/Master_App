import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { ApiError } from '../../platform/errors/ApiError.js';
import { config as defaultConfig } from '../../platform/config/env.js';
import { logger } from '../../platform/logger/logger.js';
import { safeSignatureEqual } from '../../platform/util/safeCompare.js';
import { createSmsSender } from './smsSender.js';

/**
 * One-time codes for phone login and sensitive confirmations.
 *
 * What it guarantees:
 *   - the code is never stored, only an HMAC of (purpose, phone, code), so a database read does not give out live codes;
 *   - a code works once (consumed with a conditional update, so two simultaneous correct submissions cannot both win);
 *   - at most `maxAttempts` wrong guesses per code, then it is dead;
 *   - a new code cannot be requested more often than `cooldownMs`, and at most `maxPerHour` per phone and purpose, which
 *     also bounds how many 4-digit guesses an attacker gets per number per hour;
 *   - asking for a new code retires the old one.
 *
 * Sending is a plug: `sender.send({ phone, code, purpose })`. The platform's own sender (smsSender.js) sends through SMS India Hub when the admin has
 * switched SMS on (Master > Platform settings), and is the mock when it is off: it only logs (without the code) outside tests and refuses in production;
 * set OTP_FIXED_CODE for local work. A sender with `isLive()` true gets a real random code even when OTP_FIXED_CODE is set. A sender that throws makes the request fail (503) and leaves no usable code behind.
 */
const challengeSchema = new mongoose.Schema(
    {
        purpose: { type: String, required: true },
        phone: { type: String, required: true },
        codeHash: { type: String, required: true },
        attempts: { type: Number, default: 0 },
        consumedAt: { type: Date, default: null },
        expiresAt: { type: Date, required: true },
        createdAt: { type: Date, default: Date.now },
    },
    { collection: 'otp_challenges' },
);
challengeSchema.index({ purpose: 1, phone: 1, createdAt: -1 });
challengeSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 3600 });

export const OtpChallenge = mongoose.models.OtpChallenge || mongoose.model('OtpChallenge', challengeSchema);

/** Phone numbers are compared as their last 10 digits (a +91 or leading 0 must not make a second account). */
export const normalizePhone = (raw) => {
    if (typeof raw !== 'string' && typeof raw !== 'number') return null; // not an array or object that happens to print as digits
    const digits = String(raw ?? '').replace(/\D/g, '');
    if (digits.length < 10 || digits.length > 15) return null;
    return digits.slice(-10);
};

export const defaultSender = ({ log = logger, config = defaultConfig } = {}) => ({
    send: async ({ phone, purpose }) => {
        if (config.isProd) throw ApiError.unavailable('SMS delivery is not configured. Please try again later.');
        log.warn(`[otp] no SMS provider configured; a ${purpose} code was issued for ***${phone.slice(-4)}`);
    },
});

export const createOtpService = ({
    sender = defaultSender(),
    config = defaultConfig,
    Model = OtpChallenge,
    now = Date.now,
    ttlMs = 5 * 60_000,
    cooldownMs = 30_000,
    maxPerHour = 5,
    maxAttempts = 5,
} = {}) => {
    const hash = (purpose, phone, code) =>
        crypto.createHmac('sha256', config.auth.refreshSecret).update(`${purpose}|${phone}|${code}`).digest('hex');

    /** `length` is 4 unless a flow asks for more (the restaurant app uses 6). */
    const request = async (purpose, rawPhone, { length = 4 } = {}) => {
        const phone = normalizePhone(rawPhone);
        if (!phone) throw ApiError.badRequest('Enter a valid 10-digit phone number');
        const at = new Date(now());

        // DISABLE_AUTH_LIMITS (development only, never production) lifts the cooldown, the hourly cap and the wrong-code cap.
        const relaxed = !!config.otp?.relaxedLimits;
        const cooldown = relaxed ? 0 : cooldownMs;
        const recent = await Model.find({ purpose, phone, createdAt: { $gt: new Date(at.getTime() - 3600_000) } }).sort({ createdAt: -1 }).lean();
        if (!relaxed && recent.length && at.getTime() - new Date(recent[0].createdAt).getTime() < cooldown) {
            throw ApiError.tooMany('Please wait a little before asking for another code.', { code: 'OTP_COOLDOWN' });
        }
        if (!relaxed && recent.length >= maxPerHour) throw ApiError.tooMany('Too many codes requested. Try again in an hour.', { code: 'OTP_LIMIT' });

        // Dev override: OTP_FIXED_CODE as set for 4-digit flows; a longer flow gets the same idea ('123456'.slice) so a dev can still type it.
        const live = typeof sender.isLive === 'function' ? await sender.isLive() : false;
        const devCode = !live && !config.isProd && config.otp?.fixedCode ? (length === 4 ? config.otp.fixedCode : '1234567890'.slice(0, length)) : '';
        const code = devCode || String(crypto.randomInt(0, 10 ** length)).padStart(length, '0');
        await Model.updateMany({ purpose, phone, consumedAt: null }, { $set: { consumedAt: at } });
        const row = await Model.create({ purpose, phone, codeHash: hash(purpose, phone, code), expiresAt: new Date(at.getTime() + ttlMs), createdAt: at });
        try {
            await sender.send({ phone, code, purpose });
        } catch (err) {
            await Model.deleteOne({ _id: row._id }).catch(() => {});
            if (err instanceof ApiError) throw err;
            logger.error(`otp send failed: ${err.message}`);
            throw ApiError.unavailable('Could not send the code right now. Please try again.');
        }
        return { phone, expiresInSeconds: Math.round(ttlMs / 1000), resendAfterSeconds: Math.round(cooldown / 1000) };
    };

    /** Throws unless `code` is the live code for (purpose, phone); on success the code is used up. */
    const verify = async (purpose, rawPhone, rawCode) => {
        const phone = normalizePhone(rawPhone);
        // Only a string or number is a code: an array like ["1","2","3","4"] would otherwise print as digits and pass.
        const asText = typeof rawCode === 'string' ? rawCode.trim() : typeof rawCode === 'number' ? String(rawCode) : '';
        const code = /^\d+$/.test(asText) ? asText : ''; // digits only: "1234; drop table" is not a code with the junk ignored
        if (!phone || code.length < 4 || code.length > 6) throw ApiError.badRequest('Enter the code we sent you');
        const at = new Date(now());

        // Count this attempt first, on the live challenge, in one step: concurrent guesses cannot all slip under the cap.
        const cap = config.otp?.relaxedLimits ? {} : { attempts: { $lt: maxAttempts } };
        const row = await Model.findOneAndUpdate(
            { purpose, phone, consumedAt: null, expiresAt: { $gt: at }, ...cap },
            { $inc: { attempts: 1 } },
            { new: true, sort: { createdAt: -1 } },
        ).lean();
        if (!row) {
            const dead = await Model.findOne({ purpose, phone, consumedAt: null, expiresAt: { $gt: at } }).lean();
            if (dead) throw ApiError.tooMany('Too many wrong codes. Ask for a new one.', { code: 'OTP_ATTEMPTS' });
            throw ApiError.badRequest('Invalid or expired code.', { code: 'OTP_EXPIRED' });
        }
        if (!safeSignatureEqual(row.codeHash, hash(purpose, phone, code))) {
            throw ApiError.badRequest('Invalid or expired code.', { code: 'OTP_WRONG' });
        }
        const used = await Model.updateOne({ _id: row._id, consumedAt: null }, { $set: { consumedAt: at } });
        if (!used.modifiedCount) throw ApiError.badRequest('This code was already used. Ask for a new one.', { code: 'OTP_USED' });
        return { phone };
    };

    return { request, verify };
};

export const otp = createOtpService({ sender: createSmsSender() });

/**
 * "This phone number was proven to be the caller's" for the few minutes a sign-up form takes. A brand-new partner has no
 * account and no token yet, and the sign-up request cannot carry the one-time code again, so the server remembers the
 * proof instead: granted when the code for an unknown number is verified, used up by the sign-up that follows.
 * Without it anyone could submit a sign-up for a phone number they do not own.
 */
const proofSchema = new mongoose.Schema(
    {
        purpose: { type: String, required: true },
        phone: { type: String, required: true },
        usedAt: { type: Date, default: null },
        expiresAt: { type: Date, required: true },
    },
    { collection: 'phone_proofs' },
);
proofSchema.index({ purpose: 1, phone: 1 }, { unique: true });
proofSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const PhoneProof = mongoose.models.PhoneProof || mongoose.model('PhoneProof', proofSchema);

export const createPhoneProofs = ({ Model = PhoneProof, now = Date.now, ttlMs = 30 * 60_000 } = {}) => ({
    grant: async (purpose, phone) => {
        await Model.updateOne({ purpose, phone }, { $set: { usedAt: null, expiresAt: new Date(now() + ttlMs) } }, { upsert: true });
    },
    /** True for exactly one caller per grant. */
    consume: async (purpose, phone) => {
        const r = await Model.updateOne({ purpose, phone, usedAt: null, expiresAt: { $gt: new Date(now()) } }, { $set: { usedAt: new Date(now()) } });
        return r.modifiedCount === 1;
    },
    /** Give the proof back when the sign-up that consumed it failed for a reason that is not the person's fault. */
    restore: async (purpose, phone) => {
        await Model.updateOne({ purpose, phone, usedAt: { $ne: null }, expiresAt: { $gt: new Date(now()) } }, { $set: { usedAt: null } });
    },
});

export const phoneProofs = createPhoneProofs();
