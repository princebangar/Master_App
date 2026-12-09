import mongoose from 'mongoose';
import { logger } from '../../../../platform/logger/logger.js';
import { TaxiRide } from '../rides/ride.model.js';
import { KIND, key, splitRide, settlementLegs, toPaise } from './money.util.js';
import { postOnce } from './ledgerPost.js';

/**
 * Settling a COMPLETED ride's money, once.
 *
 *   cash ride      the driver collected the fare, so his wallet is debited what he owes: commission + a recovered cancellation fee
 *                  + the insurance premium (= fare - earnings). The ride is marked paid (cash collected) here.
 *   online ride    (Razorpay or the passenger's wallet) nothing is credited until the passenger's payment has been VERIFIED
 *                  server-side (`paymentStatus: 'paid'`, set only by payments.service after the gateway / wallet confirmed it).
 *                  Then the platform pays the driver his earnings out of the `taxi_collected` account.
 *
 * The split (money.util.js `splitRide`) uses only what was frozen on the ride at booking and what completion computed, never the
 * live fare rule and never anything the apps sent. A promo is the platform's cost (`promoPaise`: the discount frozen on the ride at booking).
 *
 * ONCE: the ledger posting is keyed `ride:<id>:settle` (a replay writes nothing, and a half-written posting is completed), and the
 * ride's `settledAt` is claimed with a conditional update. The completion event, the payment confirmation and the sweep can all
 * call this, at the same moment, and the money moves once.
 */
// The promo (Slice 5C) is frozen on the ride at booking (`fareSnapshot.promo.discount`, rupees): that, and nothing live, is what the platform absorbs.
export const createSettlement = ({ wallet, events = null, now = Date.now, log = logger, promoPaise = async (ride) => toPaise(ride?.fareSnapshot?.promo?.discount || 0) } = {}) => {
    const settleRide = async (rideId) => {
        if (!mongoose.Types.ObjectId.isValid(String(rideId))) return { settled: false, reason: 'bad id' };
        const ride = await TaxiRide.findById(rideId).lean();
        if (!ride || ride.status !== 'completed') return { settled: false, reason: 'not completed' };
        if (!ride.driverId) return { settled: false, reason: 'no driver' };
        if (ride.settledAt) return { settled: false, reason: 'already settled' };
        const cash = ride.paymentMethod === 'cash';
        if (!cash && ride.paymentStatus !== 'paid') return { settled: false, reason: 'payment not collected' };

        const split = splitRide(ride, { promoPaise: await promoPaise(ride) });
        const legs = settlementLegs(split, { cash, driverId: ride.driverId });
        const method = cash ? 'cash' : 'online';
        await postOnce(key.settle(ride._id), KIND.SETTLEMENT, legs, { meta: { rideId: String(ride._id), driverId: String(ride.driverId), method, ...split } });

        const at = new Date(now());
        const claimed = await TaxiRide.findOneAndUpdate(
            { _id: ride._id, settledAt: null },
            { $set: { settledAt: at, settlement: { ...split, method, settledAt: at }, ...(cash ? { paymentStatus: 'paid', payment: { paidVia: 'cash', paidAt: at, amountPaise: split.fare } } : {}) } },
            { new: true },
        ).lean();
        await wallet.refreshCache(ride.driverId);
        if (claimed) events?.emit('money.settled', { rideId: String(ride._id), driverId: String(ride.driverId), userId: String(ride.userId), method, split });
        return { settled: Boolean(claimed), split, method };
    };

    /** Rides that completed but were never settled (a crash between completion and the event, a payment that confirmed late). */
    const settleBacklog = async ({ limit = 50 } = {}) => {
        const rows = await TaxiRide.find({
            status: 'completed', driverId: { $ne: null }, settledAt: null, $or: [{ paymentMethod: 'cash' }, { paymentStatus: 'paid' }],
        }).sort({ completedAt: 1 }).limit(limit).select('_id').lean();
        let settled = 0;
        for (const r of rows) {
            try { if ((await settleRide(r._id)).settled) settled += 1; } catch (err) { log.warn(`taxi settle-backlog ${r._id}: ${err?.message}`); }
        }
        return { checked: rows.length, settled };
    };

    return { settleRide, settleBacklog };
};
