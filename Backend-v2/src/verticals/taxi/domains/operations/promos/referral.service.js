import mongoose from 'mongoose';
import { logger } from '../../../../../platform/logger/logger.js';
import { Customer } from '../../../../../core/customers/customer.model.js';
import { credit, hasMove } from '../../../../../core/wallet/customerWallet.js';
import { postEntries, toPaise } from '../../../../../core/ledger/ledger.js';
import { TaxiDriver } from '../../people/drivers/driver.model.js';
import { TaxiRide } from '../../rides/ride.model.js';
import { ReferralSetting, ReferralReward, ReferrerCount } from './promo.models.js';

/**
 * Referral rewards, paid ONCE per referee, after the referee's settled ride.
 *
 *   who         `user` programme: a passenger who signed up with another passenger's code (`Customer.referredBy`, set at sign-up by the
 *               passengers domain). `driver` programme: a driver who signed up with another driver's code (`TaxiDriver.referredBy`).
 *   when        instant_*      after the referee's first SETTLED ride (money.settled); conditional_* after `ride_count` settled rides.
 *   how much    `amount` rupees to the referrer; the `*_new` types pay the same to the new person too.
 *   once        the unique (audience, referee) reward row is the claim; each payment has its own key (`referral:<referee>:<audience>:<who>`),
 *               so a replay, two events at the same moment, or the catch-up job can never pay a person twice.
 *   how paid    passengers: the core customer wallet (keyed credit) + a balanced ledger posting; drivers: the driver wallet adjustment
 *               (keyed, ledger). The platform funds it.
 *   anti-abuse  no self-referral, the referrer must be live, the same phone number on both sides is refused, and a referrer is capped by
 *               `max_rewards_per_referrer` (0 = no cap) through an atomic counter.
 *   milestone_programs and reward_features (the driver incentive screens) are stored as the panel sends them; they are NOT paid out here.
 */
export const REFERRAL_DEFAULTS = Object.freeze({ enabled: false, type: 'instant_referrer', amount: 0, ride_count: 0, max_rewards_per_referrer: 0, milestone_programs: [], reward_features: [] });
const oid = (v) => new mongoose.Types.ObjectId(String(v));
const rupees = (p) => p / 100;

export const createReferrals = ({ money = null, now = Date.now, log = logger, Pay = {} } = {}) => {
    const settingsFor = async (audience) => {
        const doc = await ReferralSetting.findOne({ audience }).lean();
        return { ...REFERRAL_DEFAULTS, ...(doc || {}), audience };
    };

    const saveSettings = (audience, patch) => ReferralSetting.findOneAndUpdate({ audience }, { $set: patch, $setOnInsert: { audience } }, { upsert: true, new: true, setDefaultsOnInsert: true }).lean();

    // ---------------------------------------------------------------------------------------------- paying
    const payPassenger = async (customerId, paise, key, note) => {
        // core `credit` answers "duplicate" when its upsert hits a duplicate-key error. For a brand-new wallet that also happens when ANOTHER credit
        // (a different key) created the wallet a moment earlier, and then this credit was not applied at all. So "duplicate" is only believed
        // when this key is really on the wallet; otherwise the credit is tried again.
        let moved;
        for (let attempt = 0; attempt < 4; attempt += 1) {
            moved = await credit(customerId, rupees(paise), { referenceKey: key, type: 'addition', title: 'Referral reward', description: note, metadata: { source: 'referral' } });
            if (!moved.duplicate || (await hasMove(customerId, key))) break;
            if (attempt === 3) throw new Error('the wallet credit was not applied');
        }
        await postEntries(key, 'customer.referral', [
            { account: 'platform', accountId: null, direction: 'debit', amountPaise: paise },
            { account: 'customer', accountId: oid(customerId), direction: 'credit', amountPaise: paise },
        ], { meta: { source: 'referral' } });
        return moved;
    };
    const payDriver = async (driverId, paise, key, note) => {
        if (!money?.wallet) throw new Error('the driver wallet is not available');
        return money.wallet.adjust({ driverId, amountPaise: paise, requestId: key, reason: note, actor: null });
    };
    const payTo = (audience, id, paise, key, note) => (Pay[audience] || (audience === 'user' ? payPassenger : payDriver))(id, paise, key, note);

    /** Pay the unpaid halves of a claimed reward. Safe to repeat. */
    const finish = async (reward) => {
        const key = (who) => `referral:${reward.referee_id}:${reward.audience}:${who}`;
        const note = reward.audience === 'user' ? 'Referral reward: a friend you invited took their first ride' : 'Referral reward: a driver you referred completed their first trip';
        if (!reward.referrer_paid_at) {
            await payTo(reward.audience, reward.referrer_id, reward.amount_paise, key('referrer'), note);
            await ReferralReward.updateOne({ _id: reward._id, referrer_paid_at: null }, { $set: { referrer_paid_at: new Date(now()) } });
        }
        if (reward.pay_new && !reward.referee_paid_at) {
            await payTo(reward.audience, reward.referee_id, reward.amount_paise, key('referee'), 'Welcome reward for joining with a referral code');
            await ReferralReward.updateOne({ _id: reward._id, referee_paid_at: null }, { $set: { referee_paid_at: new Date(now()) } });
        }
        await ReferralReward.updateOne({ _id: reward._id, status: 'pending', referrer_paid_at: { $ne: null }, ...(reward.pay_new ? { referee_paid_at: { $ne: null } } : {}) }, { $set: { status: 'paid' } });
    };

    // ---------------------------------------------------------------------------------------------- deciding
    const isLive = (p) => p && !p.deletedAt && p.isActive !== false && p.active !== false && !['suspended', 'deactivated', 'rejected'].includes(String(p.status || ''));
    const profileOf = (audience, id) => (audience === 'user' ? Customer : TaxiDriver).findById(id).select('referredBy phone isActive active deletedAt status').lean();

    const consider = async (audience, ride) => {
        const setting = await settingsFor(audience);
        const amountPaise = toPaise(setting.amount);
        if (!setting.enabled || !(amountPaise > 0)) return { skipped: 'disabled' };
        const refereeId = audience === 'user' ? ride.userId : ride.driverId;
        if (!refereeId) return { skipped: 'no referee' };
        const referee = await profileOf(audience, refereeId);
        if (!referee?.referredBy) return { skipped: 'not referred' };
        if (String(referee.referredBy) === String(refereeId)) return { skipped: 'self referral' };

        const existing = await ReferralReward.findOne({ audience, referee_id: refereeId }).lean();
        if (existing) { if (existing.status === 'pending') { await finish(existing); return { finished: true }; } return { skipped: 'already rewarded' }; }

        const need = String(setting.type).startsWith('conditional') ? Math.max(1, Number(setting.ride_count) || 1) : 1;
        const settled = await TaxiRide.countDocuments(audience === 'user' ? { userId: refereeId, settledAt: { $ne: null } } : { driverId: refereeId, settledAt: { $ne: null } });
        if (settled < need) return { skipped: 'not enough rides yet' };

        const referrer = await profileOf(audience, referee.referredBy);
        if (!isLive(referrer)) return { skipped: 'referrer not live' };
        const tail = (p) => String(p || '').replace(/\D/g, '').slice(-10); // +91 98765 43210 and 9876543210 are one number
        if (tail(referee.phone) && tail(referee.phone) === tail(referrer.phone)) return { skipped: 'same phone' };

        // The per-referrer cap, atomically: the counter moves only while it is under the cap.
        const cap = Number(setting.max_rewards_per_referrer) || 0;
        try {
            await ReferrerCount.updateOne({ audience, referrer_id: referrer._id ?? referee.referredBy, ...(cap > 0 ? { count: { $lt: cap } } : {}) }, { $inc: { count: 1 } }, { upsert: true });
        } catch (err) { if (err?.code === 11000) return { skipped: 'referrer cap reached' }; throw err; }

        let reward;
        try {
            reward = (await ReferralReward.create({ audience, referee_id: refereeId, referrer_id: referee.referredBy, amount_paise: amountPaise, pay_new: String(setting.type).endsWith('_new'), ride_id: ride._id })).toObject();
        } catch (err) {
            await ReferrerCount.updateOne({ audience, referrer_id: referee.referredBy, count: { $gt: 0 } }, { $inc: { count: -1 } }); // somebody else claimed it: our count goes back
            if (err?.code === 11000) return { skipped: 'already rewarded' };
            throw err;
        }
        await finish(reward);
        return { rewarded: true, amountPaise };
    };

    /** A settled ride may complete a passenger's programme and a driver's. Never throws. */
    const process = async ({ rideId }) => {
        if (!mongoose.Types.ObjectId.isValid(String(rideId))) return [];
        const ride = await TaxiRide.findById(rideId).select('userId driverId settledAt').lean();
        if (!ride?.settledAt) return [];
        const out = [];
        for (const audience of ['user', 'driver']) {
            try { out.push({ audience, ...(await consider(audience, ride)) }); } catch (err) { log.warn(`taxi referral ${audience} for ride ${rideId}: ${err?.message}`); out.push({ audience, error: true }); }
        }
        return out;
    };

    /** Catch-up: finish rewards whose payment was cut short, and look at rides settled recently whose event may have been missed. */
    const catchUp = async ({ lookbackMs = 2 * 3600_000, limit = 200 } = {}) => {
        let finished = 0; let looked = 0;
        for (const r of await ReferralReward.find({ status: 'pending' }).sort({ createdAt: 1 }).limit(100).lean()) {
            try { await finish(r); finished += 1; } catch (err) { log.warn(`taxi referral finish ${r._id}: ${err?.message}`); }
        }
        const rides = await TaxiRide.find({ settledAt: { $gte: new Date(now() - lookbackMs) } }).sort({ settledAt: 1 }).limit(limit).select('_id').lean();
        for (const r of rides) { looked += 1; await process({ rideId: r._id }); }
        return { finished, looked };
    };

    return { settingsFor, saveSettings, process, catchUp, finish };
};
