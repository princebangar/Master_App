import mongoose from 'mongoose';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { config as defaultConfig } from '../../../../platform/config/env.js';
import { logger } from '../../../../platform/logger/logger.js';
import { razorpay as defaultGateway, MIN_ONLINE_PAYMENT_PAISE } from '../../../../core/payments/razorpay.js';
import { debit as walletDebit } from '../../../../core/wallet/customerWallet.js';
import { TaxiRide } from '../rides/ride.model.js';
import { TaxiPayment } from './money.models.js';
import { ACCOUNT, KIND, key, toPaise, fromPaise, toLegs } from './money.util.js';
import { postOnce } from './ledgerPost.js';
import { settingsService } from '../settings/settings.service.js';

/**
 * Taking a payment: a ride's fare (plus an optional tip), a tip alone, or a driver's wallet top-up. One code path for all three.
 *
 * THE AMOUNT IS THE SERVER'S. An order is created for the ride's final fare as stored, never for a number the app sent (only
 * the tip is the passenger's choice, validated against the tip settings). The app's "I paid" (`verify`) is only a claim: money is
 * recorded when the GATEWAY says the payment is captured for exactly this order and amount (a signature proves the checkout
 * happened, it says nothing about the amount), or, for the wallet, when the keyed wallet debit applied.
 *
 * WHO CONFIRMS: `verify` (the app) and the webhook (Razorpay) can both confirm the same payment, in either order, any number of
 * times. `confirmPaid` claims `created -> paid` with one conditional update; everything after it (`finishPayment`) is idempotent
 * (keyed ledger postings, conditional ride update) and is repeated by `finishPending` if the process died half way.
 *
 * LEDGER: the money in is `taxi_gateway` (Razorpay) or `taxi_customer_wallet` (debit). A ride payment moves the fare into
 * `taxi_collected` (the platform holds it until settlement.service.js pays the driver) and a tip straight to the driver's wallet.
 */
const oid = (v) => new mongoose.Types.ObjectId(String(v));
const text = (v, max = 200) => (typeof v === 'string' && v.trim() && v.length <= max ? v.trim() : null);
export const MAX_TIP_PAISE = 10_000 * 100;

export const createPayments = ({ gateway = defaultGateway, config = defaultConfig, settings = settingsService, settlement, wallet, tasks = null, now = Date.now, log = logger } = {}) => {
    const orderHandlers = []; // other parts of Taxi that own gateway orders (the rental advance): asked when an event is not a ride payment
    const registerOrderHandler = (fn) => { orderHandlers.push(fn); };
    const mockAllowed = config.payments?.mockGateway === true; // refused in production at boot (core/config)
    const at = () => new Date(now());

    // ------------------------------------------------------------------------------------------------- what is payable
    const loadPayableRide = async (rideId, userId) => {
        if (!mongoose.Types.ObjectId.isValid(String(rideId))) throw ApiError.notFound('Ride not found');
        const ride = await TaxiRide.findById(rideId).lean();
        if (!ride || String(ride.userId) !== String(userId)) throw ApiError.notFound('Ride not found'); // never says whether it exists
        if (ride.status !== 'completed') throw ApiError.conflict('The ride is not finished yet.');
        if (!ride.driverId) throw ApiError.conflict('This ride has no driver to pay.');
        return ride;
    };
    const parseTip = async (raw) => {
        if (raw === undefined || raw === null || raw === '' || Number(raw) === 0) return 0;
        const n = Number(raw);
        if (!Number.isFinite(n) || n < 0) throw ApiError.badRequest('Enter a valid tip');
        const paise = toPaise(n);
        if (Math.abs(paise / 100 - n) > 1e-9) throw ApiError.badRequest('A tip can have at most two decimal places');
        const cfg = await settings.tip();
        if (!cfg.enabled) throw ApiError.badRequest('Tips are not available right now.');
        if (paise < toPaise(cfg.minAmount)) throw ApiError.badRequest(`The minimum tip is Rs ${cfg.minAmount}`);
        if (paise > MAX_TIP_PAISE) throw ApiError.badRequest('That tip is too large');
        return paise;
    };
    const farePaiseOf = (ride) => toPaise(ride.fare || 0);
    const assertRideUnpaid = (ride) => {
        if (ride.paymentStatus === 'paid') throw ApiError.conflict('This ride has already been paid.', { code: 'ALREADY_PAID' });
        if (ride.paymentMethod === 'cash') throw ApiError.conflict('This ride is paid in cash to the driver.');
    };

    // ------------------------------------------------------------------------------------------------- creating orders
    const gatewayOrder = async (amountPaise, receipt) => {
        if (!(mockAllowed || (await gateway.isConfigured()))) throw ApiError.unavailable('Online payments are not available right now. Please try again later.');
        if (amountPaise < MIN_ONLINE_PAYMENT_PAISE) throw ApiError.badRequest('That amount is too small for an online payment.');
        let order;
        try { order = await gateway.createCheckoutOrder({ amountPaise, receipt }); } catch (err) {
            log.error(`taxi payment: could not create gateway order: ${err.message}`);
            throw ApiError.unavailable('Could not start the payment. Please try again.');
        }
        if (!order?.orderId || Number(order.amount) !== amountPaise) throw ApiError.unavailable('Could not start the payment. Please try again.');
        return order;
    };
    const orderBody = (order, p) => ({ keyId: order.key, orderId: String(order.orderId), amount: p.amountPaise, currency: order.currency || 'INR', fare: fromPaise(p.farePaise), tip: fromPaise(p.tipPaise), total: fromPaise(p.amountPaise) });

    /** `purpose` 'ride': fare + optional tip. 'tip': a tip alone on a finished (paid or cash) ride. */
    const createRideOrder = async ({ rideId, userId, tip, purpose = 'ride' }) => {
        const ride = await loadPayableRide(rideId, userId);
        const tipPaise = await parseTip(tip);
        let farePaise = 0;
        if (purpose === 'ride') { assertRideUnpaid(ride); farePaise = farePaiseOf(ride); if (!(farePaise > 0)) throw ApiError.conflict('There is nothing to pay on this ride.'); }
        else if (!(tipPaise > 0)) throw ApiError.badRequest('Enter a tip amount');
        const amountPaise = farePaise + tipPaise;
        // A retry of the same order (same ride, same total) gets the same gateway order, not a second one.
        const open = await TaxiPayment.findOne({ rideId: ride._id, userId: oid(userId), purpose, via: 'razorpay', status: 'created', amountPaise }).sort({ createdAt: -1 }).lean();
        if (open) return orderBody({ key: await gateway.keyId?.(), orderId: open.razorpayOrderId, currency: 'INR' }, open);
        const order = await gatewayOrder(amountPaise, `taxi_${String(ride._id).slice(-12)}`);
        const row = await TaxiPayment.create({
            key: `${purpose}:${ride._id}:razorpay:${order.orderId}`, purpose, via: 'razorpay', rideId: ride._id, userId: oid(userId), driverId: ride.driverId,
            amountPaise, farePaise, tipPaise, razorpayOrderId: String(order.orderId),
        });
        return orderBody(order, row);
    };

    const createTopupOrder = async ({ driverId, amount }) => {
        const ok = (typeof amount === 'number' && Number.isFinite(amount)) || (typeof amount === 'string' && /^\d{1,7}(\.\d{1,2})?$/.test(amount.trim()));
        if (!ok) throw ApiError.badRequest('Enter a valid amount');
        const rupees = Number(amount);
        const amountPaise = toPaise(rupees);
        if (Math.abs(amountPaise / 100 - rupees) > 1e-9) throw ApiError.badRequest('Amount can have at most two decimal places');
        const cfg = await settings.wallet();
        const min = Math.max(MIN_ONLINE_PAYMENT_PAISE, toPaise(cfg.minTopup));
        if (amountPaise < min) throw ApiError.badRequest(`The minimum top-up is Rs ${fromPaise(min)}`);
        if (amountPaise > 50_000 * 100) throw ApiError.badRequest('The maximum top-up is Rs 50,000');
        const order = await gatewayOrder(amountPaise, `drvtop_${String(driverId).slice(-10)}`);
        const row = await TaxiPayment.create({ key: `topup:${driverId}:razorpay:${order.orderId}`, purpose: 'driver_topup', via: 'razorpay', driverId: oid(driverId), amountPaise, farePaise: 0, tipPaise: 0, razorpayOrderId: String(order.orderId) });
        return orderBody(order, row);
    };

    // ------------------------------------------------------------------------------------------------- finishing a payment
    /** Everything that follows "paid", idempotent and safe to run again. */
    const finishPayment = async (payment) => {
        const from = payment.via === 'wallet' ? ACCOUNT.CUSTOMER_WALLET : ACCOUNT.GATEWAY;
        const meta = { paymentId: String(payment._id), rideId: payment.rideId ? String(payment.rideId) : null, driverId: payment.driverId ? String(payment.driverId) : null, via: payment.via, gatewayPaymentId: payment.razorpayPaymentId || null };
        let settleRideId = null; let driverId = payment.driverId;

        if (payment.purpose === 'driver_topup') {
            await postOnce(key.topup(payment.razorpayPaymentId || payment._id), KIND.TOPUP, toLegs([{ account: from, amount: -payment.amountPaise }, { account: ACCOUNT.DRIVER, accountId: payment.driverId, amount: payment.amountPaise }]), { meta });
        } else {
            const ride = await TaxiRide.findById(payment.rideId).lean();
            if (!ride) throw new Error(`payment ${payment._id}: ride is gone`);
            driverId = ride.driverId;
            if (payment.farePaise > 0) {
                await postOnce(`payment:${payment._id}:collect`, KIND.COLLECT, toLegs([{ account: from, amount: -payment.farePaise }, { account: ACCOUNT.COLLECTED, amount: payment.farePaise }]), { meta });
            }
            if (payment.tipPaise > 0 && ride.driverId) {
                await postOnce(key.tip(ride._id, payment._id), KIND.TIP, toLegs([{ account: from, amount: -payment.tipPaise }, { account: ACCOUNT.DRIVER, accountId: ride.driverId, amount: payment.tipPaise }]), { meta });
            }
            if (payment.purpose === 'ride') {
                const paidAt = payment.paidAt || at();
                const r = await TaxiRide.updateOne(
                    { _id: ride._id, paymentStatus: { $ne: 'paid' } },
                    { $set: { paymentStatus: 'paid', payment: { paidVia: payment.via, paidAt, amountPaise: payment.farePaise, paymentId: String(payment._id), razorpayOrderId: payment.razorpayOrderId || null, razorpayPaymentId: payment.razorpayPaymentId || null } } },
                );
                if (!r.matchedCount && String((await TaxiRide.findById(ride._id).select('payment').lean())?.payment?.paymentId || '') !== String(payment._id)) {
                    // The ride was already paid by ANOTHER payment (a second checkout was captured): give this fare back.
                    if (tasks && payment.via === 'razorpay' && payment.farePaise > 0) await tasks.enqueueRefund({ paymentId: payment._id, amountPaise: payment.farePaise, reason: 'Duplicate payment for the same ride', requestKey: 'duplicate-capture' });
                } else settleRideId = ride._id;
            }
        }
        await TaxiPayment.updateOne({ _id: payment._id, finishedAt: null }, { $set: { finishedAt: at() } });
        if (settleRideId) await settlement.settleRide(settleRideId);
        if (driverId) await wallet.refreshCache(driverId);
    };

    /** `created -> paid`, once. `paymentId` is the gateway's; a wallet payment has none. */
    const confirmPaid = async (payment, paymentId, by) => {
        const claimed = await TaxiPayment.findOneAndUpdate(
            { _id: payment._id, status: { $in: ['created', 'failed'] } },
            { $set: { status: 'paid', paidAt: at(), verifiedBy: by, ...(paymentId ? { razorpayPaymentId: paymentId } : {}) } },
            { new: true },
        ).lean();
        if (!claimed) {
            const cur = await TaxiPayment.findById(payment._id).lean();
            if (cur?.status === 'paid' && (!paymentId || cur.razorpayPaymentId === paymentId)) { await finishPayment(cur); return { duplicate: true, payment: cur }; }
            throw ApiError.conflict('This order was already paid with another payment', { code: 'ORDER_ALREADY_PAID' });
        }
        await finishPayment(claimed);
        return { duplicate: false, payment: claimed };
    };

    // ------------------------------------------------------------------------------------------------- verifying with the gateway
    const checkWithGateway = async (payment, orderId, paymentId, signature) => {
        if (!(await gateway.verifySignature(orderId, paymentId, signature))) throw ApiError.badRequest('Payment verification failed');
        if (mockAllowed && paymentId.startsWith('mock_')) return; // only when the mock gateway is on (never in production)
        let remote;
        try { remote = await gateway.fetchPayment(paymentId); } catch { throw ApiError.unavailable('Could not confirm the payment with the gateway. If money was deducted it will be reconciled automatically.'); }
        if (remote?.order_id !== orderId) throw ApiError.badRequest('Payment does not belong to this order');
        if (remote?.status !== 'captured') throw ApiError.badRequest('Payment has not been completed');
        if (!Number.isSafeInteger(Number(remote.amount)) || Number(remote.amount) !== payment.amountPaise) {
            log.error(`taxi payment ${orderId}: gateway amount ${remote?.amount} != expected ${payment.amountPaise}`);
            throw ApiError.badRequest('The paid amount does not match. Please contact support.');
        }
    };

    /** The app's "I paid". `owner` is `{ userId }` or `{ driverId }`: only the order's own account can verify it. */
    const verify = async ({ owner, body = {} }) => {
        const orderId = text(body.razorpay_order_id || body.razorpayOrderId || body.orderId);
        const paymentId = text(body.razorpay_payment_id || body.razorpayPaymentId || body.paymentId);
        const signature = text(body.razorpay_signature || body.razorpaySignature || body.signature, 500);
        if (!orderId || !paymentId || !signature) throw ApiError.badRequest('Payment details are missing');
        const payment = await TaxiPayment.findOne({ razorpayOrderId: orderId, via: 'razorpay', ...(owner.userId ? { userId: oid(owner.userId) } : { driverId: oid(owner.driverId), purpose: 'driver_topup' }) }).lean();
        if (!payment) throw ApiError.badRequest('Payment does not belong to this account');
        if (payment.status === 'paid') {
            if (payment.razorpayPaymentId !== paymentId) throw ApiError.conflict('This order was already paid with another payment', { code: 'ORDER_ALREADY_PAID' });
            await finishPayment(payment);
            return { duplicate: true, payment };
        }
        await checkWithGateway(payment, orderId, paymentId, signature);
        return confirmPaid(payment, paymentId, 'verify');
    };

    // ------------------------------------------------------------------------------------------------- passenger wallet
    const payByWallet = async ({ rideId, userId, tip }) => {
        const ride = await loadPayableRide(rideId, userId);
        assertRideUnpaid(ride);
        const tipPaise = await parseTip(tip);
        const farePaise = farePaiseOf(ride);
        if (!(farePaise > 0)) throw ApiError.conflict('There is nothing to pay on this ride.');
        const amountPaise = farePaise + tipPaise;
        const k = `ride:${ride._id}:wallet`;
        let row;
        try {
            row = await TaxiPayment.findOneAndUpdate({ key: k }, { $setOnInsert: { key: k, purpose: 'ride', via: 'wallet', rideId: ride._id, userId: oid(userId), driverId: ride.driverId, amountPaise, farePaise, tipPaise, status: 'created' } }, { upsert: true, new: true }).lean();
        } catch (err) { if (err?.code !== 11000) throw err; row = await TaxiPayment.findOne({ key: k }).lean(); }
        if (row.status === 'paid') { await finishPayment(row); return { duplicate: true, payment: row }; }
        if (row.amountPaise !== amountPaise) { // nothing was taken yet: the retry may have chosen a different tip
            row = await TaxiPayment.findOneAndUpdate({ _id: row._id, status: 'created' }, { $set: { amountPaise, farePaise, tipPaise } }, { new: true }).lean() || row;
        }
        try {
            await walletDebit(userId, fromPaise(row.amountPaise), { referenceKey: `taxi-ride:${ride._id}`, title: 'Ride payment', description: `Payment for ride ${ride.request_id}`, metadata: { source: 'taxi_ride', rideId: String(ride._id) } });
        } catch (err) {
            if (err?.code === 'INSUFFICIENT_FUNDS') throw new ApiError(402, 'Your wallet balance is not enough for this ride.', { code: 'INSUFFICIENT_FUNDS' });
            throw err;
        }
        return confirmPaid(row, null, 'wallet');
    };

    // ------------------------------------------------------------------------------------------------- the webhook
    /** Razorpay's event. The signature is over the RAW bytes; an unsigned or tampered event is a 400 and changes nothing. */
    const handleWebhook = async (rawBody, signature) => {
        if (!(await gateway.verifyWebhook(rawBody, signature))) throw ApiError.badRequest('Invalid webhook signature');
        let event;
        try { event = JSON.parse(Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody)); } catch { throw ApiError.badRequest('Malformed webhook'); }
        const type = String(event?.event || '');
        const entity = event?.payload?.payment?.entity || event?.payload?.order?.entity || null;
        if (type.startsWith('refund.')) return handleRefundEvent(event);
        if (!entity) return { ignored: 'no payment entity' };
        const orderId = String(entity.order_id || entity.id || '');
        const payment = await TaxiPayment.findOne({ razorpayOrderId: orderId, via: 'razorpay' }).lean();
        if (!payment) {
            // an order of another part of Taxi (the rental advance) is handled there
            for (const h of orderHandlers) { const out = await h({ orderId, type, paymentEntity: event?.payload?.payment?.entity || entity }); if (out) return out; }
            return { ignored: 'not a taxi order' };
        }
        if (type === 'payment.failed') { await TaxiPayment.updateOne({ _id: payment._id, status: 'created' }, { $set: { status: 'failed' } }); return { status: 'failed' }; }
        if (type !== 'payment.captured' && type !== 'order.paid') return { ignored: type };
        const paymentEntity = event?.payload?.payment?.entity || entity;
        const paymentId = String(paymentEntity.id || '');
        if (!paymentId || (paymentEntity.status && paymentEntity.status !== 'captured')) return { ignored: 'not captured' };
        if (Number(paymentEntity.amount) !== payment.amountPaise) { log.error(`taxi webhook ${orderId}: amount ${paymentEntity.amount} != ${payment.amountPaise}`); return { ignored: 'amount mismatch' }; }
        if (payment.status === 'paid' && payment.razorpayPaymentId !== paymentId) return { ignored: 'order already paid by another payment' };
        const out = await confirmPaid(payment, paymentId, 'webhook');
        return { status: 'paid', duplicate: out.duplicate };
    };
    // A refund Razorpay reports as processed settles an entry we left pending (the synchronous answer can be lost).
    const handleRefundEvent = async (event) => {
        const e = event?.payload?.refund?.entity;
        if (!e?.payment_id || !e?.id) return { ignored: 'no refund entity' };
        await TaxiPayment.updateOne({ razorpayPaymentId: String(e.payment_id), 'refunds.refundId': String(e.id) }, { $set: { 'refunds.$.status': event.event === 'refund.failed' ? 'failed' : 'processed' } });
        return { status: event.event };
    };

    /** Payments that were confirmed but not finished (a crash in between): finish them. The sweep runs this. */
    const finishPending = async ({ limit = 50 } = {}) => {
        const rows = await TaxiPayment.find({ status: 'paid', finishedAt: null }).sort({ paidAt: 1 }).limit(limit).lean();
        let n = 0;
        for (const p of rows) { try { await finishPayment(p); n += 1; } catch (err) { log.warn(`taxi payment finish ${p._id}: ${err?.message}`); } }
        return { finished: n };
    };

    /**
     * A passenger who chose "wallet" when booking pays by it the moment the ride completes (no second step to forget). Safe to repeat: the wallet
     * debit and the payment row are keyed by the ride. A passenger whose balance fell short in the meantime keeps an unpaid ride they can still
     * pay by Razorpay; the sweep tries again, so a top-up is picked up too.
     */
    const autoPayWalletRide = async (rideId) => {
        const ride = await TaxiRide.findById(rideId).select('userId driverId status paymentMethod paymentVia paymentStatus').lean();
        if (!ride || ride.status !== 'completed' || ride.paymentVia !== 'wallet' || ride.paymentMethod !== 'online' || ride.paymentStatus === 'paid' || !ride.driverId) return { skipped: true };
        try { await payByWallet({ rideId, userId: ride.userId }); return { paid: true }; } catch (err) {
            if (err?.code === 'INSUFFICIENT_FUNDS' || err?.code === 'ALREADY_PAID') return { paid: false, reason: err.code };
            throw err;
        }
    };
    const autoPayBacklog = async ({ limit = 50, sinceDays = 7 } = {}) => {
        const rows = await TaxiRide.find({ status: 'completed', paymentVia: 'wallet', paymentMethod: 'online', paymentStatus: { $ne: 'paid' }, completedAt: { $gte: new Date(now() - sinceDays * 86_400_000) } }).select('_id').limit(limit).lean();
        let n = 0;
        for (const r of rows) { try { if ((await autoPayWalletRide(r._id)).paid) n += 1; } catch (err) { log.warn(`taxi wallet auto-pay ${r._id}: ${err?.message}`); } }
        return { paid: n };
    };

    return { createRideOrder, createTopupOrder, verify, payByWallet, confirmPaid, finishPayment, finishPending, autoPayWalletRide, autoPayBacklog, handleWebhook, parseTip, registerOrderHandler };
};
