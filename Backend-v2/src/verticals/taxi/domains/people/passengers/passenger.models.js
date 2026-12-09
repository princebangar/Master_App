import mongoose from 'mongoose';
import crypto from 'node:crypto';

/**
 * "This phone number was proven to be the caller's" for the few minutes the taxi sign-up form takes (collection
 * `taxi_signup_grants`).
 *
 * The taxi passenger app verifies the code first and sends the profile afterwards, and that second request cannot carry
 * the code again, so the server remembers the proof: granted when the code for an unknown number is verified, used up by
 * the sign-up that follows. It is also tied to the device that verified (a hash of its User-Agent), so someone who only
 * knows the number cannot use the grant from elsewhere. Without a grant anyone could sign up for a number they do not own.
 */
const grantSchema = new mongoose.Schema(
    {
        phone: { type: String, required: true },
        deviceHash: { type: String, default: '' },
        usedAt: { type: Date, default: null },
        expiresAt: { type: Date, required: true },
    },
    { collection: 'taxi_signup_grants' },
);
grantSchema.index({ phone: 1 }, { unique: true });
grantSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const TaxiSignupGrant = mongoose.models.TaxiSignupGrant || mongoose.model('TaxiSignupGrant', grantSchema);

export const deviceHashOf = (userAgent) => crypto.createHash('sha256').update(String(userAgent || '').slice(0, 300)).digest('hex');

export const createSignupGrants = ({ Model = TaxiSignupGrant, now = Date.now, ttlMs = 10 * 60_000 } = {}) => ({
    grant: (phone, deviceHash) =>
        Model.updateOne({ phone }, { $set: { deviceHash, usedAt: null, expiresAt: new Date(now() + ttlMs) } }, { upsert: true }),
    /** True for exactly one caller per grant, and only from the device that verified. */
    consume: async (phone, deviceHash) => {
        const r = await Model.updateOne(
            { phone, deviceHash, usedAt: null, expiresAt: { $gt: new Date(now()) } },
            { $set: { usedAt: new Date(now()) } },
        );
        return r.modifiedCount === 1;
    },
    /** Give the proof back when the sign-up failed for a reason that is not the person's fault (a bad referral code). */
    restore: (phone, deviceHash) =>
        Model.updateOne({ phone, deviceHash, usedAt: { $ne: null }, expiresAt: { $gt: new Date(now()) } }, { $set: { usedAt: null } }),
    /** Is there an unused, unexpired grant for this phone (any device)? Used only to pick the right error message. */
    exists: (phone) => Model.exists({ phone, usedAt: null, expiresAt: { $gt: new Date(now()) } }),
});
