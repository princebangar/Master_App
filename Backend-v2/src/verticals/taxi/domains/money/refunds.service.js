import mongoose from 'mongoose';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { logger } from '../../../../platform/logger/logger.js';
import { razorpay as defaultGateway } from '../../../../core/payments/razorpay.js';
import { checkRefund } from '../../../../core/payments/paymentStatus.js';
import { credit as walletCredit } from '../../../../core/wallet/customerWallet.js';
import { TaxiRide } from '../rides/ride.model.js';
import { TaxiPayment } from './money.models.js';
import { ACCOUNT, KIND, key, fromPaise, toLegs } from './money.util.js';
import { postOnce } from './ledgerPost.js';

/**
 * Giving a payment back (a duplicate capture, a ride cancelled after money was taken, a support refund: Slice 4B puts a button on it).
 *
 *   - Cumulative and atomic: the refund entry is added to the payment with ONE conditional update that also checks the running total
 *     (pending + processed entries) stays within what was captured, so two refunds racing cannot together exceed the payment.
 *   - Idempotent per `requestKey`: asking again with the same key returns the first answer and moves nothing.
 *   - Razorpay payments are refunded through the gateway (which never throws: a failure marks the entry failed and frees the amount);
 *     passenger-wallet payments are credited back to the passenger's wallet with a keyed credit.
 *   - Ledger: the refund reverses what the payment put in. Where the money sits depends on how far the ride got: if it was
 *     settled, the PLATFORM funds the refund (the driver keeps what he earned); otherwise it comes out of `taxi_collected`; a tip comes
 *     back out of the driver's wallet; a top-up out of the driver's wallet.
 */
const liveSum = { $sum: { $map: { input: { $filter: { input: '$refunds', cond: { $ne: ['$$this.status', 'failed'] } } }, in: '$$this.amountPaise' } } };

export const createRefunds = ({ gateway = defaultGateway, wallet, now = Date.now, log = logger } = {}) => {
    const sourceAccount = async (payment) => {
        if (payment.purpose === 'tip' || payment.purpose === 'driver_topup') return { account: ACCOUNT.DRIVER, accountId: payment.driverId };
        const ride = await TaxiRide.findById(payment.rideId).select('settledAt payment').lean();
        const isTheRidesPayment = String(ride?.payment?.paymentId || '') === String(payment._id);
        return { account: ride?.settledAt && isTheRidesPayment ? ACCOUNT.PLATFORM : ACCOUNT.COLLECTED, accountId: null };
    };

    /** Returns { applied, refund: { key, amountPaise, status, refundId } }. Throws 4xx when it cannot be done. */
    const refundPayment = async ({ paymentId, amountPaise = null, reason = 'Refund', requestKey, actor = null }) => {
        if (!requestKey || typeof requestKey !== 'string') throw ApiError.badRequest('A requestKey is required so a retry cannot refund twice');
        if (!mongoose.Types.ObjectId.isValid(String(paymentId))) throw ApiError.notFound('Payment not found');
        const payment = await TaxiPayment.findById(paymentId).lean();
        if (!payment) throw ApiError.notFound('Payment not found');
        if (payment.status !== 'paid') throw ApiError.conflict('Only a paid payment can be refunded.');
        const rk = `refund:${requestKey}`;
        const existing = payment.refunds.find((r) => r.key === rk);
        if (existing && existing.status !== 'failed') return { applied: false, refund: existing };
        if (existing) await TaxiPayment.updateOne({ _id: payment._id }, { $pull: { refunds: { key: rk, status: 'failed' } } }); // a failed attempt is retried under the same key

        const done = payment.refunds.filter((r) => r.status !== 'failed').reduce((sum, r) => sum + r.amountPaise, 0);
        const ask = amountPaise ?? (payment.amountPaise - done);
        if (!Number.isSafeInteger(ask) || ask <= 0) throw ApiError.badRequest('The refund amount must be a positive whole number of paise');
        const check = checkRefund(fromPaise(payment.amountPaise), fromPaise(done), fromPaise(ask));
        if (!check.ok) throw ApiError.conflict(check.reason, { code: 'REFUND_TOO_LARGE' });

        // The atomic claim: this key is new AND the running total still fits.
        const claimed = await TaxiPayment.findOneAndUpdate(
            { _id: payment._id, 'refunds.key': { $ne: rk }, $expr: { $lte: [{ $add: [liveSum, ask] }, '$amountPaise'] } },
            { $push: { refunds: { key: rk, amountPaise: ask, status: 'pending', refundId: '', reason: String(reason).slice(0, 200), at: new Date(now()) } } },
            { new: true },
        ).lean();
        if (!claimed) {
            const cur = await TaxiPayment.findById(payment._id).lean();
            const again = cur?.refunds.find((r) => r.key === rk);
            if (again) return { applied: false, refund: again };
            throw ApiError.conflict('The refund no longer fits what was paid.', { code: 'REFUND_TOO_LARGE' });
        }

        let status = 'failed'; let refundId = '';
        if (payment.via === 'wallet') {
            await walletCredit(payment.userId, fromPaise(ask), { referenceKey: `taxi-refund:${payment._id}:${requestKey}`, type: 'refund', title: 'Ride refund', description: String(reason).slice(0, 200), metadata: { source: 'taxi_refund', rideId: String(payment.rideId || '') } });
            status = 'processed';
        } else {
            const r = await gateway.refund(payment.razorpayPaymentId, fromPaise(ask), { reason });
            if (r.success) { status = r.status === 'processed' ? 'processed' : 'pending'; refundId = String(r.refundId || ''); } else log.error(`taxi refund of ${payment._id} failed: ${r.error}`);
        }
        await TaxiPayment.updateOne({ _id: payment._id, 'refunds.key': rk }, { $set: { 'refunds.$.status': status, 'refunds.$.refundId': refundId } });
        if (status === 'failed') throw ApiError.unavailable('The refund could not be made right now. Nothing was refunded; please try again.');

        const src = await sourceAccount(payment);
        const back = payment.via === 'wallet' ? ACCOUNT.CUSTOMER_WALLET : ACCOUNT.GATEWAY;
        await postOnce(key.refund(payment.rideId || payment._id, `${payment._id}:${requestKey}`), KIND.REFUND, toLegs([{ account: src.account, accountId: src.accountId, amount: -ask }, { account: back, amount: ask }]), { meta: { paymentId: String(payment._id), rideId: payment.rideId ? String(payment.rideId) : null, reason, by: actor ? String(actor) : null } });
        if (payment.purpose === 'ride' && done + ask >= payment.farePaise + payment.tipPaise) await TaxiRide.updateOne({ _id: payment.rideId, 'payment.paymentId': String(payment._id) }, { $set: { paymentStatus: 'refunded' } });
        if (payment.driverId) await wallet.refreshCache(payment.driverId);
        return { applied: true, refund: { key: rk, amountPaise: ask, status, refundId } };
    };

    return { refundPayment };
};
