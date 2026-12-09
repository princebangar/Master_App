import mongoose from 'mongoose';
import { logger } from '../../../../platform/logger/logger.js';
import { get as getSetting } from '../../../../core/settings/resolver.js';
import { Customer } from '../../../../core/customers/customer.model.js';
import { credit as creditWallet, addReferralEarnings } from '../../../../core/wallet/customerWallet.js';

/**
 * Referrals: what an invite pays, the decision log, and the reward a customer earns when someone signs up with their code.
 *
 * Collections are the old ones, unchanged, so live data keeps working:
 *   food_referral_settings  { referralRewardUser, referralRewardDelivery, referralLimitUser, referralLimitDelivery, isActive }
 *   food_referral_logs      one row per new account that came with a code: { referrerId, refereeId, role, rewardAmount, status, reason, refereePhone }
 *
 * HOW MUCH: the Master settings (referral.customerReward / customerLimit / partnerReward / partnerLimit) win when an admin
 * has set them; otherwise this service's own row. Unset keeps what Food pays today (same rule as the old resolver).
 */
const ObjectId = mongoose.Schema.Types.ObjectId;

const settingsSchema = new mongoose.Schema(
    {
        referralRewardUser: { type: Number, min: 0, default: 0 },
        referralRewardDelivery: { type: Number, min: 0, default: 0 },
        referralLimitUser: { type: Number, min: 0, default: 0 },
        referralLimitDelivery: { type: Number, min: 0, default: 0 },
        referralRewardRestaurant: { type: Number, min: 0, default: 0 },
        referralLimitRestaurant: { type: Number, min: 0, default: 0 },
        isActive: { type: Boolean, default: true, index: true },
    },
    { collection: 'qc_referral_settings', timestamps: true },
);
settingsSchema.index({ isActive: 1, createdAt: -1 });
export const QCReferralSettings = mongoose.models.QCReferralSettings || mongoose.model('QCReferralSettings', settingsSchema);

const logSchema = new mongoose.Schema(
    {
        referrerId: { type: ObjectId, required: true, index: true },
        refereeId: { type: ObjectId, required: true, index: true },
        role: { type: String, enum: ['USER', 'DELIVERY_PARTNER', 'RESTAURANT'], required: true, index: true },
        rewardAmount: { type: Number, required: true, min: 0, default: 0 },
        refereePhone: { type: String, default: '', index: true },
        status: { type: String, enum: ['pending', 'credited', 'rejected'], default: 'pending', index: true },
        reason: { type: String, default: '' },
    },
    { collection: 'qc_referral_logs', timestamps: true },
);
// One referral decision per created account per role: a retried sign-up cannot pay twice.
logSchema.index({ refereeId: 1, role: 1 }, { unique: true });
logSchema.index({ referrerId: 1, role: 1, createdAt: -1 });
export const QCReferralLog = mongoose.models.QCReferralLog || mongoose.model('QCReferralLog', logSchema);

export const SETTINGS_FIELDS = ['referralRewardUser', 'referralRewardDelivery', 'referralLimitUser', 'referralLimitDelivery', 'referralRewardRestaurant', 'referralLimitRestaurant'];
const num = (v) => { const n = Number(v); return Number.isFinite(n) && n >= 0 ? n : 0; };

/** This service's own row (what the Food admin panel edits), every field a number. */
export const readQCReferralSettings = async () => {
    const doc = await QCReferralSettings.findOne({ isActive: true }).sort({ createdAt: -1 }).lean();
    return Object.fromEntries(SETTINGS_FIELDS.map((k) => [k, num(doc?.[k])]));
};

/** Save the Food panel's values on the one active row (created on first save). */
export const writeQCReferralSettings = async (patch) => {
    const set = Object.fromEntries(SETTINGS_FIELDS.filter((k) => patch[k] !== undefined).map((k) => [k, num(patch[k])]));
    const cur = await QCReferralSettings.findOne({ isActive: true }).sort({ createdAt: -1 }).select('_id').lean();
    if (cur) await QCReferralSettings.updateOne({ _id: cur._id }, { $set: set });
    else await QCReferralSettings.create({ ...set, isActive: true });
    return readQCReferralSettings();
};

/** What is actually paid: Master's amount when an admin set it there, else Food's. Fails open to Food's own values. */
export const referralSettings = async () => {
    const own = await readQCReferralSettings();
    const master = async (key) => {
        try {
            const r = await getSetting(key, { vertical: 'quickCommerce' });
            return r && !r.isDefault && r.value !== null && r.value !== undefined && Number.isFinite(Number(r.value)) ? Number(r.value) : null;
        } catch { return null; }
    };
    const [cr, cl, pr, pl] = await Promise.all(['referral.customerReward', 'referral.customerLimit', 'referral.partnerReward', 'referral.partnerLimit'].map(master));
    return {
        referralRewardUser: cr ?? own.referralRewardUser,
        referralLimitUser: cl ?? own.referralLimitUser,
        referralRewardDelivery: pr ?? own.referralRewardDelivery,
        referralLimitDelivery: pl ?? own.referralLimitDelivery,
        // store-to-store: only the admin panel sets these (there is no Master key for them)
        referralRewardRestaurant: own.referralRewardRestaurant,
        referralLimitRestaurant: own.referralLimitRestaurant,
    };
};

const last10 = (phone) => String(phone || '').replace(/\D/g, '').slice(-10);

/**
 * A new customer signed up with `referrerId`'s code: decide once and, when allowed, credit the referrer's wallet.
 * Rules (ported from the old sign-up): one reward per phone number ever (deleting and re-creating an account does not
 * pay again); the referrer's cap is claimed atomically (parallel sign-ups cannot run past it). Never throws: a reward
 * problem must not fail the sign-in. Returns the decision for tests and logs.
 */
export const rewardCustomerReferral = async ({ referrerId, refereeId, refereePhone }) => {
    try {
        if (!referrerId || !refereeId || String(referrerId) === String(refereeId)) return { status: 'skipped' };
        const s = await referralSettings();
        const reward = num(s.referralRewardUser);
        const limit = num(s.referralLimitUser);
        const phone = last10(refereePhone);
        const phoneAlreadyRewarded = phone ? await QCReferralLog.exists({ refereePhone: phone, role: 'USER', status: 'credited' }) : false;
        let reason = '';
        if (phoneAlreadyRewarded) reason = 'phone_already_rewarded';
        else if (reward <= 0) reason = 'reward_disabled';
        else if (limit <= 0) reason = 'limit_disabled';

        let claimed = false;
        if (!reason) {
            const r = await Customer.updateOne(
                { _id: referrerId, deletedAt: null, $or: [{ referralCount: { $lt: limit } }, { referralCount: { $exists: false } }] },
                { $inc: { referralCount: 1 } },
            );
            claimed = r.modifiedCount === 1;
            if (!claimed) reason = 'limit_reached';
        }

        let log;
        try {
            log = await QCReferralLog.create({ referrerId, refereeId, role: 'USER', rewardAmount: reward, status: claimed ? 'credited' : 'rejected', refereePhone: phone, reason });
        } catch (err) {
            if (err?.code !== 11000) throw err;
            // Already decided for this account (a retry): give the claimed slot back, pay nothing more.
            if (claimed) await Customer.updateOne({ _id: referrerId, referralCount: { $gt: 0 } }, { $inc: { referralCount: -1 } });
            return { status: 'duplicate' };
        }
        if (!claimed) return { status: 'rejected', reason };

        const moved = await creditWallet(referrerId, reward, {
            referenceKey: `referral:USER:${refereeId}`, description: 'Referral reward', title: 'Referral reward',
            metadata: { source: 'referral_reward', role: 'USER', refereeId: String(refereeId), referralLogId: String(log._id) },
        });
        // The wallet keeps a running total the referral screen shows (only when this call really paid).
        if (moved.applied) await addReferralEarnings(referrerId, reward);
        return { status: 'credited', amount: reward };
    } catch (err) {
        logger.warn(`referral reward failed for ${refereeId}: ${err?.message || err}`);
        return { status: 'error' };
    }
};
