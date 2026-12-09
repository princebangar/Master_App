import mongoose from 'mongoose';
import { logger } from '../../../../platform/logger/logger.js';
import { creditWallet } from '../../../../core/wallet/wallet.js';
import { postEntries, toPaise, fromPaise } from '../../../../core/ledger/ledger.js';
import { FoodDeliveryPartner } from '../delivery/deliveryPartner.model.js';
import { FoodReferralLog, referralSettings } from '../customer/referral.js';

/**
 * The rider referral reward: rider A's code was used by rider B at sign-up (stored as B.referredBy); A is paid when an
 * admin APPROVES B (as the old backend did: an application that is never approved, or a fake one, pays nothing).
 *
 * Same rules as the customer referral (customer/referral.js, whose settings and log this shares):
 *   - amount and cap: referralSettings().referralRewardDelivery / referralLimitDelivery (Master wins when set);
 *   - one decision per referred account (log unique on refereeId + role) and one reward per phone number ever;
 *   - the referrer's cap is claimed with one conditional update, so parallel approvals cannot run past it;
 *   - the referrer must still be an approved, open account;
 *   - every decision is logged (credited or rejected with a reason); never throws (approval must not fail).
 * Paid into the referrer's earnings wallet with a keyed credit and a balanced ledger posting (platform pays rider).
 */
const last10 = (phone) => String(phone || '').replace(/\D/g, '').slice(-10);
const num = (v) => { const n = Number(v); return Number.isFinite(n) && n >= 0 ? n : 0; };
const oid = (v) => new mongoose.Types.ObjectId(String(v));

export const rewardRiderReferral = async (refereeId, { Partner = FoodDeliveryPartner, Log = FoodReferralLog, settings = referralSettings, log = logger } = {}) => {
    try {
        const referee = await Partner.findById(oid(refereeId)).select('referredBy phone status').lean();
        if (!referee?.referredBy || referee.status !== 'approved' || String(referee.referredBy) === String(refereeId)) return { status: 'skipped' };
        const referrerId = referee.referredBy;
        if (await Log.exists({ refereeId: referee._id, role: 'DELIVERY_PARTNER' })) return { status: 'duplicate' };

        const s = await settings();
        const reward = num(s.referralRewardDelivery);
        const limit = num(s.referralLimitDelivery);
        const phone = last10(referee.phone);
        let reason = '';
        if (phone && await Log.exists({ refereePhone: phone, role: 'DELIVERY_PARTNER', status: 'credited' })) reason = 'phone_already_rewarded';
        else if (reward <= 0) reason = 'reward_disabled';
        else if (limit <= 0) reason = 'limit_disabled';

        let claimed = false;
        if (!reason) {
            const r = await Partner.updateOne(
                { _id: referrerId, status: 'approved', deletedAt: null, $or: [{ referralCount: { $lt: limit } }, { referralCount: { $exists: false } }] },
                { $inc: { referralCount: 1 } },
            );
            claimed = r.modifiedCount === 1;
            if (!claimed) reason = (await Partner.exists({ _id: referrerId, status: 'approved', deletedAt: null })) ? 'limit_reached' : 'referrer_not_active';
        }

        let row;
        try {
            row = await Log.create({ referrerId, refereeId: referee._id, role: 'DELIVERY_PARTNER', rewardAmount: reward, status: claimed ? 'credited' : 'rejected', refereePhone: phone, reason });
        } catch (err) {
            if (err?.code !== 11000) throw err;
            if (claimed) await Partner.updateOne({ _id: referrerId, referralCount: { $gt: 0 } }, { $inc: { referralCount: -1 } }); // decided by a parallel approval
            return { status: 'duplicate' };
        }
        if (!claimed) return { status: 'rejected', reason };

        const paise = toPaise(reward);
        const key = `referral:DELIVERY_PARTNER:${referee._id}`;
        await creditWallet('DELIVERY_PARTNER', referrerId, paise, { key, reason: 'Referral bonus' });
        await postEntries(key, 'rider.referral', [
            { account: 'platform', accountId: null, direction: 'debit', amountPaise: paise },
            { account: 'rider', accountId: referrerId, direction: 'credit', amountPaise: paise },
        ], { meta: { refereeId: String(referee._id), referralLogId: String(row._id) } });
        return { status: 'credited', amount: fromPaise(paise) };
    } catch (err) {
        log.warn(`rider referral reward failed for ${refereeId}: ${err?.message || err}`);
        return { status: 'error' };
    }
};

/** For the rider's referral screen: how many they referred were rewarded and what it paid. */
export const riderReferralTotals = async (partnerId, { Log = FoodReferralLog } = {}) => {
    const [agg] = await Log.aggregate([
        { $match: { referrerId: oid(partnerId), role: 'DELIVERY_PARTNER', status: 'credited' } },
        { $group: { _id: null, count: { $sum: 1 }, total: { $sum: '$rewardAmount' } } },
    ]);
    return { rewardedReferrals: agg?.count || 0, totalReferralEarnings: Math.round((agg?.total || 0) * 100) / 100 };
};
