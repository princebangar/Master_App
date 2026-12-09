import mongoose from 'mongoose';
import { logger } from '../../../../platform/logger/logger.js';
import { credit as creditCustomerWallet } from '../../../../core/wallet/customerWallet.js';
import { TaxiPayment, TaxiMoneyTask } from './money.models.js';
import { ACCOUNT, KIND, key, feePaise, fromPaise, toLegs } from './money.util.js';
import { postOnce } from './ledgerPost.js';

/**
 * Money that follows a ride event: cancellation fees and refunds. Each piece is written as a TASK first (keyed, so once), then run,
 * then marked done; the sweep runs whatever is still pending, so a crash right after the event loses nothing. Every task body is
 * itself idempotent (keyed ledger postings and wallet credits), so running one twice is harmless.
 *
 *   cancel_fee_to_driver   a passenger cancelled after the free window and the fare rule sends the fee to the DRIVER: the platform pays
 *                          him now (ledger: platform -> driver). The passenger's debt is the cancellation due 3A recorded; it is added
 *                          to his NEXT ride's fare and, when settled there, reaches the platform (so the platform is made whole).
 *                          A fee that goes to the admin needs no payment now: the platform receives it when the due is recovered.
 *   driver_cancel_fee      the driver cancelled an accepted ride: debit him the rule's driver fee and credit the passenger's wallet balance.
 *   refund_ride_payment    a captured payment that must go back (a duplicate checkout, a ride cancelled after payment).
 * An admin cancel never charges anyone.
 */
const oid = (v) => new mongoose.Types.ObjectId(String(v));
const MAX_ATTEMPTS = 10;

/**
 * Compensation for a driver cancel goes into the passenger's MAIN wallet balance (the one wallet payment can spend), once per
 * `referenceKey`. It used to go to the separate `refundWallet`, which nothing could spend.
 */
export const creditRefundWallet = async (userId, rupees, { referenceKey, title = '', description = '' }) => {
    const a = Math.round((Number(rupees) + Number.EPSILON) * 100) / 100;
    if (!(a > 0)) return { applied: false, duplicate: false };
    const r = await creditCustomerWallet(String(userId), a, { referenceKey, type: 'refund', title, description, metadata: { source: 'taxi_driver_cancel' } });
    return { applied: r.applied, duplicate: r.duplicate };
};

export const createTasks = ({ wallet, refunds, now = Date.now, log = logger } = {}) => {
    const run = async (task) => {
        const p = task.payload || {};
        if (task.kind === 'cancel_fee_to_driver') {
            await postOnce(key.cancelFee(task.rideId), KIND.CANCEL_FEE, toLegs([{ account: ACCOUNT.PLATFORM, amount: -p.feePaise }, { account: ACCOUNT.DRIVER, accountId: oid(p.driverId), amount: p.feePaise }]), { meta: { rideId: String(task.rideId), driverId: p.driverId } });
            await wallet.refreshCache(p.driverId);
        } else if (task.kind === 'driver_cancel_fee') {
            await postOnce(key.driverCancel(task.rideId, p.driverId), KIND.DRIVER_CANCEL, toLegs([{ account: ACCOUNT.DRIVER, accountId: oid(p.driverId), amount: -p.feePaise }, { account: ACCOUNT.CUSTOMER_REFUND, amount: p.feePaise }]), { meta: { rideId: String(task.rideId), driverId: p.driverId, userId: p.userId } });
            await creditRefundWallet(p.userId, fromPaise(p.feePaise), { referenceKey: `taxi-driver-cancel:${task.rideId}:${p.driverId}`, title: 'Ride cancelled by the driver', description: 'Compensation for a ride the driver cancelled' });
            await wallet.refreshCache(p.driverId);
        } else if (task.kind === 'refund_ride_payment') {
            await refunds.refundPayment({ paymentId: p.paymentId, amountPaise: p.amountPaise || null, reason: p.reason || 'Refund', requestKey: p.requestKey || `task:${task._id}` });
        } else throw new Error(`unknown money task ${task.kind}`);
    };

    const attempt = async (task) => {
        try {
            await run(task);
            await TaxiMoneyTask.updateOne({ _id: task._id }, { $set: { status: 'done', doneAt: new Date(now()), lastError: '' }, $inc: { attempts: 1 } });
            return true;
        } catch (err) {
            const failed = (task.attempts || 0) + 1 >= MAX_ATTEMPTS;
            await TaxiMoneyTask.updateOne({ _id: task._id }, { $set: { status: failed ? 'failed' : 'pending', lastError: String(err?.message || err).slice(0, 300) }, $inc: { attempts: 1 } });
            log.warn(`taxi money task ${task.key} (${task.kind}) failed: ${err?.message}`);
            return false;
        }
    };

    /** Write the task (once per key) and try it now. A repeat of the same key does nothing. */
    const enqueue = async (taskKey, kind, rideId, payload) => {
        let task;
        try {
            task = await TaxiMoneyTask.findOneAndUpdate({ key: taskKey }, { $setOnInsert: { key: taskKey, kind, rideId: rideId || null, payload } }, { upsert: true, new: true }).lean();
        } catch (err) { if (err?.code !== 11000) throw err; task = await TaxiMoneyTask.findOne({ key: taskKey }).lean(); }
        if (task.status === 'pending') await attempt(task);
        return task;
    };
    const enqueueRefund = ({ paymentId, amountPaise, reason, requestKey }) => enqueue(`refund:${paymentId}:${requestKey}`, 'refund_ride_payment', null, { paymentId: String(paymentId), amountPaise, reason, requestKey });

    /** Re-run whatever is still pending (older than a few seconds, so the immediate attempt is not raced). */
    const sweep = async ({ limit = 50, minAgeMs = 5000 } = {}) => {
        const rows = await TaxiMoneyTask.find({ status: 'pending', updatedAt: { $lte: new Date(now() - minAgeMs) } }).sort({ createdAt: 1 }).limit(limit).lean();
        let done = 0;
        for (const t of rows) if (await attempt(t)) done += 1;
        return { checked: rows.length, done };
    };

    /** What the ride events mean for money. Returns an unsubscribe function. */
    const subscribe = (events) => {
        const guard = (name, fn) => events.on(name, async (e) => { try { await fn(e); } catch (err) { log.warn(`taxi money: ${name} handler failed: ${err?.message}`); } });
        const offs = [];
        offs.push(guard('ride.cancelled', async ({ rideId, by, fee, ride }) => {
            const rule = ride?.fareSnapshot?.rule || {};
            if (by === 'user' && fee > 0 && ride.driverId && rule.cancellation_fee_goes_to === 'driver') {
                await enqueue(key.cancelFee(rideId), 'cancel_fee_to_driver', rideId, { driverId: String(ride.driverId), feePaise: Math.round(fee * 100) });
            }
            for (const p of await TaxiPayment.find({ rideId: oid(rideId), status: 'paid', via: { $in: ['razorpay', 'wallet'] }, purpose: 'ride' }).lean()) {
                await enqueueRefund({ paymentId: p._id, amountPaise: null, reason: 'Ride cancelled after payment', requestKey: 'ride-cancelled' });
            }
        }));
        offs.push(guard('ride.reopened', async ({ rideId, driverId, ride, countAgainstDriver }) => {
            if (countAgainstDriver === false) return; // an admin's reassignment is not the driver's cancellation
            const rule = ride?.fareSnapshot?.rule || {};
            const fee = feePaise({ type: rule.driver_cancellation_fee_type, value: rule.driver_cancellation_fee, base: ride?.fare });
            if (fee > 0 && driverId) await enqueue(key.driverCancel(rideId, driverId), 'driver_cancel_fee', rideId, { driverId: String(driverId), userId: String(ride.userId), feePaise: fee });
        }));
        return () => offs.forEach((off) => off?.());
    };

    return { enqueue, enqueueRefund, sweep, subscribe };
};
