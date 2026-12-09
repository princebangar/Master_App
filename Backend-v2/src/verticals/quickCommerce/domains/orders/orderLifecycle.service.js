import { openingStatus, closedMessage, pauseStatus, pausedMessage } from '../../../../core/hours/openingHours.js';
import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { logger } from '../../../../platform/logger/logger.js';
import { config as defaultConfig } from '../../../../platform/config/env.js';
import { round2 } from '../../../../core/pricing/money.js';
import { toPaise } from '../../../../core/ledger/ledger.js';
import { postEntries } from '../../../../core/ledger/ledger.js';
import { checkRefund, REFUND_STATUS } from '../../../../core/payments/paymentStatus.js';
import { capturedAmountMatches } from '../../../../core/payments/capturedAmount.js';
import { processWebhookOnce, webhookEventId } from '../../../../core/payments/webhookEvent.js';
import { recordPaymentCreated, recordGatewayOrder, recordPaymentPaid, recordPaymentFailed, recordRefund, markRefundProcessedByGateway } from '../../../../core/payments/orderPayment.js';
import { razorpay as defaultGateway } from '../../../../core/payments/razorpay.js';
import { Customer } from '../../../../core/customers/customer.model.js';
import { QCOrder } from './order.model.js';
import { ACTORS, ORDER_STATUS, isTerminal } from '../../../../engines/commerce/orders/orderStatus.js';
import { reserveStockForItems, releaseReservations, restoreOrderStock } from '../stock/inventory.service.js';
import { transitionOrder } from '../../../../engines/commerce/orders/transition.js';
import { announceOrderPlaced, announceRefund } from '../../../../engines/commerce/orders/orderEvents.js';
import { QCSeller } from '../restaurants/restaurant.model.js';
import { QCFeeSettings } from '../admin/feeSettings.model.js';
import { takeCouponUse, giveBackCouponUse, countCouponUseOnPayment, releaseCouponUse, COUPON_USAGE } from '../offers/couponUsage.service.js';
import { quoteService } from '../checkout/quote.service.js';
import { debitCustomerWallet, creditCustomerWallet } from './customerWallet.js';
import { fromPaise } from '../../../../core/ledger/ledger.js';
import { creditWallet } from '../../../../core/wallet/wallet.js';
import { get as getSetting } from '../../../../core/settings/resolver.js';
import { normalizeStored } from '../../../../core/settings/cancellationPolicy.js';
import { evaluateCancellation } from './refundPolicy.js';
import { assertPaymentMethodOn } from '../../../../core/orders/paymentMethods.js';
import { resolvePickup, snapshotFor } from '../../../../core/orders/pickupVerification.js';
import { cancellationPolicy as defaultCancellationPolicy } from './cancellationPolicy.service.js';

/**
 * The order's money lifecycle: place, pay, cancel, refund. One place so the payment path (app verify, gateway
 * webhook) and the cancel path (customer, restaurant, system) cannot disagree.
 *
 * Every step that changes state is a CONDITIONAL update, so the competing paths (verify vs webhook, cancel vs pay,
 * two refunds) have exactly one winner and the loser does nothing a second time.
 */

export const PAYMENT_METHODS = Object.freeze(['cash', 'razorpay', 'wallet']);
const VERTICAL = 'quickCommerce';
/** The cancellation reason the sweep uses for a bulk order the store never answered; cancelOrder reads it to record 'timeout' instead of 'cancelled'. */
export const BULK_TIMEOUT_REASON = 'The store did not approve the bulk order in time';
const OPEN_PAYMENT = ['created', 'authorized', 'failed']; // online attempts that may still become paid

const oid = (v) => new mongoose.Types.ObjectId(String(v));
const pick = (obj, keys) => Object.fromEntries(keys.filter((k) => obj?.[k] !== undefined).map((k) => [k, obj[k]]));

const ADDRESS_KEYS = ['label', 'name', 'fullName', 'street', 'additionalDetails', 'city', 'state', 'zipCode', 'phone'];

const toDeliveryAddress = (addr, fallbackName, fallbackPhone) => {
    const a = addr && typeof addr === 'object' ? addr : {};
    const out = pick(a, ADDRESS_KEYS);
    out.fullName ||= a.name || fallbackName || '';
    out.phone ||= fallbackPhone || '';
    const c = a.location?.coordinates;
    if (Array.isArray(c) && c.length === 2 && c.every((n) => typeof n === 'number' && Number.isFinite(n))) out.location = { type: 'Point', coordinates: c };
    return out;
};

const toOrderItem = (line) => ({
    ...pick(line, ['name', 'variantId', 'variantName', 'variantPrice', 'price', 'quantity', 'isVeg', 'image', 'notes', 'foodPackagingCharge',
        'addons', 'addonsTotal', 'isFreebie', 'freebie', 'isBogoFree', 'bogo', 'isCombo', 'comboComponents', 'isReturnable', 'returnDays']),
    itemId: String(line.itemId),
});

/** What of the quoted pricing is stored. The serviceability verdict and display-only blocks stay out. */
const toStoredPricing = (p) => {
    const { serviceability, distanceKm, bogo, freebie, couponRejectedReason, ...rest } = p;
    return rest;
};

// The customer's handover code. While OTP_FIXED_CODE is set (development only, never in production) it is that code, so a test delivery can be finished by hand.
const fourDigitOtp = () => (!defaultConfig.isProd && defaultConfig.otp?.fixedCode ? String(defaultConfig.otp.fixedCode) : String(crypto.randomInt(0, 10000)).padStart(4, '0'));

export const createOrderLifecycle = ({
    Order = QCOrder,
    quote = quoteService,
    gateway = defaultGateway,
    config = defaultConfig,
    afterConfirmedPayment = async (order) => announceOrderPlaced(order), // hook: the order just became visible to the restaurant (tells its restaurant, the admin and, for a paid order, the customer)
    policyService = defaultCancellationPolicy, // the cancellation policy snapshotted onto each new order
    onPaymentLinkPaid = null, // hook: a cash-on-delivery order was paid by QR / payment link (see delivery/riderQr.service.js)
    onWalletPayment = null, // hook: a captured payment that is not an order's may be a wallet top-up whose app never called verify (see core/wallet/walletTopup.js settleCaptured)
    now = () => new Date(),
} = {}) => {
    const mockGateway = config.payments?.mockGateway === true;

    // ---------------------------------------------------------------- cancel + refund

    /**
     * Refund `rupees` of what the customer paid on this order, to where it came from. Safe to call twice: the
     * refunded total is reserved with a conditional update before any money moves, so it can never exceed what
     * was captured.
     */
    const refundPayment = async (order, rupees, { reason = 'Order cancelled', destination = 'original' } = {}) => {
        // 'wallet': the money goes to the customer's wallet instead of the card/UPI it came from (policy refundDestination).
        const toWallet = order?.payment?.method === 'wallet' || destination === 'wallet';
        const amount = round2(rupees);
        if (!(amount > 0) || order?.payment?.status !== 'paid') return { refunded: 0, status: 'none' };
        const captured = round2(order.pricing.total);
        const already = round2(order.payment.refund?.amount || 0);
        const verdict = checkRefund(captured, already, amount);
        if (!verdict.ok) return { refunded: 0, status: 'none', reason: verdict.reason };

        // Reserve the amount first. Matches only while the stored refunded total is still what we read.
        const reserve = await Order.updateOne(
            { _id: order._id, 'payment.status': 'paid', 'payment.refund.amount': already },
            { $set: { 'payment.refund.amount': round2(already + amount), 'payment.refund.status': REFUND_STATUS.PENDING } },
        );
        if (!reserve.modifiedCount) return { refunded: 0, status: 'none', reason: 'A refund is already being processed' };

        const refundKey = `refund:${order._id}:${toPaise(already)}`;
        const rollback = async (status) => {
            const r = await Order.updateOne(
                { _id: order._id },
                { $set: { 'payment.refund.amount': already, 'payment.refund.status': status } },
            );
            if (status === REFUND_STATUS.FAILED) await recordRefund(order._id, { key: refundKey, amountPaise: toPaise(amount), destination: toWallet ? 'wallet' : 'source', status: 'failed', reason, source: 'system' });
            return r;
        };
        const finish = async (refundId) => {
            const full = round2(already + amount) >= captured;
            await Order.updateOne({ _id: order._id }, {
                $set: {
                    'payment.refund.status': REFUND_STATUS.PROCESSED,
                    'payment.refund.refundId': refundId || '',
                    'payment.refund.processedAt': now(),
                    ...(full ? { 'payment.status': 'refunded' } : {}),
                },
            });
            await postEntries(`refund:${order._id}:${toPaise(already)}`, 'order.refund', [
                { account: 'escrow', direction: 'debit', amountPaise: toPaise(amount) },
                { account: toWallet ? 'customer' : 'gateway', accountId: toWallet ? order.userId : null, direction: 'credit', amountPaise: toPaise(amount) },
            ], { orderId: order._id, meta: { reason } });
            await recordRefund(order._id, { key: refundKey, amountPaise: toPaise(amount), destination: toWallet ? 'wallet' : 'source', status: 'processed', gatewayRefundId: toWallet ? '' : String(refundId || ''), reason, source: 'system' });
            announceRefund(order, { amount, status: 'processed' }); // after the refund is recorded, never before
        };

        try {
            if (toWallet) {
                await creditCustomerWallet(order.userId, amount, { key: `refund:${order._id}:${toPaise(already)}`, description: reason, orderId: order._id });
                await finish(order.payment.method === 'wallet' ? 'wallet' : 'wallet-credit');
                return { refunded: amount, status: 'processed' };
            }
            const paymentId = order.payment.razorpay?.paymentId;
            const r = await gateway.refund(paymentId, amount, { reason });
            if (!r?.success) {
                await rollback(REFUND_STATUS.FAILED);
                logger.error(`Refund of ${amount} failed for order ${order._id}: ${r?.error || 'unknown'}`);
                return { refunded: 0, status: 'failed' };
            }
            await finish(r.refundId);
            return { refunded: amount, status: 'processed' };
        } catch (err) {
            await rollback(REFUND_STATUS.FAILED).catch(() => {});
            logger.error(`Refund of ${amount} errored for order ${order._id}: ${err.message}`);
            return { refunded: 0, status: 'failed' };
        }
    };

    /**
     * Cancel an order for `actor`. Exactly one caller wins the status change; only the winner refunds, gives the
     * coupon back, frees the rider and settles the cancellation money. A repeat is success with `changed: false`.
     *
     * THE POLICY IS APPLIED HERE AND ONLY HERE (refundPolicy.evaluateCancellation), whoever cancels: customer, restaurant
     * reject, admin, the stale-order sweep. The order is judged by the policy snapshotted on it when it was placed, never by
     * today's setting. What the cancellation costs is decided from the order as it stands in a specific status and written in
     * the SAME update that cancels it (`cancellationResult`, integer paise), with `onlyFrom` so that if the order moved on
     * meanwhile (the restaurant accepted as the customer cancelled) the decision is made again on the new status instead of
     * applying a stale one.
     */
    const cancelOrder = async (orderId, { role, id, reason = '', scope = {} }) => {
        const to = { USER: ORDER_STATUS.CANCELLED_BY_USER, RESTAURANT: ORDER_STATUS.CANCELLED_BY_RESTAURANT }[role] || ORDER_STATUS.CANCELLED_BY_ADMIN;
        const cancelledBy = { USER: 'user', RESTAURANT: 'restaurant', ADMIN: 'admin' }[role] || 'system';
        for (let attempt = 0; ; attempt += 1) {
            const before = await Order.findOne({ _id: oid(orderId), ...scope }).lean();
            if (!before) throw ApiError.notFound('Order not found');
            if (isTerminal(before.orderStatus)) {
                // Delivered, or already cancelled: a repeat is success with nothing done, anything else is refused by the engine.
                const same = await transitionOrder(Order, { orderId, to, actor: { role, id }, scope, note: reason });
                return { ...same, refund: null, cancellation: same.order?.cancellationResult ?? null };
            }
            const policy = normalizeStored(before.cancellationPolicy?.policy);
            const ev = evaluateCancellation({ order: before, role, policy, now: now() });
            if (!ev.allowed) throw ApiError.conflict(ev.message, { code: ev.code });

            const breakdown = {
                paidPaise: ev.paidPaise, refundPaise: ev.refundPaise, feePaise: ev.feePaise,
                restaurantCompensationPaise: ev.restaurantCompensationPaise, platformCompensationPaise: ev.platformCompensationPaise,
                deliveryRetainedPaise: ev.deliveryRetainedPaise, uncollectedPaise: ev.uncollectedPaise,
                destination: ev.destination, fromStatus: before.orderStatus, byRole: role,
                policyVersion: before.cancellationPolicy?.version ?? 0, policyHash: before.cancellationPolicy?.hash ?? null,
                decidedAt: now(), settledAt: null,
            };
            let result;
            try {
                result = await transitionOrder(Order, {
                    orderId, to, actor: { role, id }, scope, note: reason, onlyFrom: before.orderStatus,
                    set: { cancellationReason: String(reason || '').slice(0, 500), cancelledBy, cancelledAt: now(), 'dispatch.status': 'cancelled', cancellationResult: breakdown },
                });
            } catch (err) {
                const moved = err?.code === 'ILLEGAL_TRANSITION' && err.details?.current && err.details.current !== before.orderStatus && !isTerminal(err.details.current);
                if (moved && attempt < 4) continue; // it changed status under us: decide again
                throw err;
            }
            if (!result.changed) return { ...result, refund: null, cancellation: result.order?.cancellationResult ?? null };

            // A bulk order still waiting for the store's answer records how it ended. `reason` marks the sweep's timeout (its role is SYSTEM,
            // same as any automatic cancel, so the sweep says so in the reason text it passes).
            await Order.updateOne(
                { _id: result.order._id, orderType: 'bulk', 'bulk.approvalStatus': 'pending' },
                { $set: { 'bulk.approvalStatus': role === ACTORS.RESTAURANT ? 'rejected' : role === ACTORS.SYSTEM && reason === BULK_TIMEOUT_REASON ? 'timeout' : 'cancelled', 'bulk.decidedAt': now() } },
            ).catch((e) => logger.error(`recording the bulk decision of ${result.order._id} failed: ${e.message}`));

            await releaseCouponUse(Order, result.order);
            if (result.order.payment?.status !== 'paid') await recordPaymentFailed(result.order._id, { source: 'system', note: 'order cancelled before payment' });
            await restoreOrderStock(result.order).catch((e) => logger.error(`restocking cancelled order ${result.order._id} failed: ${e.message}`));
            const refund = breakdown.refundPaise > 0
                ? await refundPayment(result.order, fromPaise(breakdown.refundPaise), { reason: reason || `Order ${cancelledBy} cancelled`, destination: breakdown.destination })
                : null;
            await settleCancellation(result.order._id).catch((e) => logger.error(`cancellation settlement of ${result.order._id} failed (the sweep retries): ${e.message}`));
            return { ...result, refund, cancellation: breakdown };
        }
    };

    /**
     * Settle what a cancellation kept, ONCE: the cancellation fee and the delivery fee to the platform, the restaurant's
     * compensation to the restaurant (ledger and wallet). Integer paise, balanced, keyed by the order, so a retry, the
     * sweep and a double tap all post it a single time. A compensation the platform bears is a platform -> restaurant
     * posting of its own (the customer's money is not touched).
     */
    const settleCancellation = async (orderId) => {
        const o = await Order.findById(orderId).lean();
        const r = o?.cancellationResult;
        if (!r || r.settledAt) return { settled: false };
        const keptByPlatform = (r.feePaise || 0) + (r.deliveryRetainedPaise || 0);
        const compFromCustomer = r.restaurantCompensationPaise || 0;
        const legs = [
            { account: 'escrow', direction: 'debit', amountPaise: keptByPlatform + compFromCustomer },
            { account: 'platform', direction: 'credit', amountPaise: keptByPlatform },
            { account: 'restaurant', accountId: o.restaurantId, direction: 'credit', amountPaise: compFromCustomer },
        ];
        await postEntries(`cancel:${o._id}`, 'order.cancellation', legs, { orderId: o._id, meta: { fee: r.feePaise, deliveryRetained: r.deliveryRetainedPaise, compensation: compFromCustomer } });
        const platformComp = r.platformCompensationPaise || 0;
        if (platformComp > 0) {
            await postEntries(`cancel-comp:${o._id}`, 'order.cancellation.compensation', [
                { account: 'platform', direction: 'debit', amountPaise: platformComp },
                { account: 'restaurant', accountId: o.restaurantId, direction: 'credit', amountPaise: platformComp },
            ], { orderId: o._id, meta: { bornBy: 'platform' } });
        }
        const compTotal = compFromCustomer + platformComp;
        if (compTotal > 0) await creditWallet('RESTAURANT', o.restaurantId, compTotal, { key: `cancel:${o._id}:restaurant`, reason: `Cancelled order ${o.order_id}`, orderId: o._id });
        // A rider who had already been given the order and then lost the trip is paid a flat amount by the platform (setting delivery.cancelCompensation; 0 = off).
        const riderId = o.dispatch?.deliveryPartnerId;
        if (riderId) {
            const riderComp = toPaise(Number((await getSetting('delivery.cancelCompensation', { vertical: 'quickCommerce' }).catch(() => ({ value: 0 }))).value) || 0);
            if (riderComp > 0) {
                await postEntries(`cancel-rider:${o._id}`, 'order.cancellation.rider', [
                    { account: 'platform', direction: 'debit', amountPaise: riderComp },
                    { account: 'rider', accountId: riderId, direction: 'credit', amountPaise: riderComp },
                ], { orderId: o._id, meta: { bornBy: 'platform' } });
                await creditWallet('DELIVERY_PARTNER', riderId, riderComp, { key: `cancel:${o._id}:rider`, reason: `Cancelled order ${o.order_id}`, orderId: o._id });
            }
        }
        const done = await Order.updateOne({ _id: o._id, 'cancellationResult.settledAt': null }, { $set: { 'cancellationResult.settledAt': now() } });
        return { settled: Boolean(done.modifiedCount) };
    };

    /** Sweep: cancellations whose money step never finished (a crash after the status change): finish the refund and the settlement. */
    const finishCancellations = async ({ olderThanMs = 60_000, limit = 100 } = {}) => {
        // `settledAt: null` also matches orders whose cancellationResult is itself null (cancelled without a breakdown): nothing to finish there.
        const rows = await Order.find({ cancellationResult: { $ne: null }, 'cancellationResult.settledAt': null, cancelledAt: { $lt: new Date(now().getTime() - olderThanMs) } }).limit(limit).lean();
        let n = 0;
        for (const o of rows) {
            try {
                const r = o.cancellationResult;
                if (!r) continue;
                const already = toPaise(o.payment?.refund?.amount || 0);
                // Refund only if none was ever started; a started one (pending/failed) is an operator's to retry.
                if (r.refundPaise > 0 && o.payment?.status === 'paid' && already === 0 && !o.payment?.refund?.status) {
                    await refundPayment(o, fromPaise(r.refundPaise), { reason: o.cancellationReason || 'Order cancelled', destination: r.destination });
                }
                if ((await settleCancellation(o._id)).settled) n += 1;
            } catch (err) { logger.error(`finishing cancellation of ${o._id} failed: ${err.message}`); }
        }
        return n;
    };

    // ---------------------------------------------------------------- payment

    /**
     * An online payment has been captured for `order`. From the app's verify call AND the webhook, whichever
     * comes first; the second is a no-op. If the order was cancelled meanwhile the money is refunded in full.
     */
    const markPaid = async (orderId, { paymentId, capturedPaise = null, source }) => {
        const _id = oid(orderId);
        const current = await Order.findById(_id).lean();
        if (!current) throw ApiError.notFound('Order not found');
        if (current.payment?.method !== 'razorpay') throw ApiError.badRequest('This order is not an online payment order');

        if (capturedPaise !== null) {
            const match = capturedAmountMatches(capturedPaise, current.pricing.total);
            if (!match.matches) {
                logger.error(`Payment ${paymentId} for order ${_id} does not match the total (${match.reason}: captured ${match.capturedPaise}, expected ${match.expectedPaise}); not marking paid.`);
                return { changed: false, order: current, mismatch: match.reason };
            }
        }
        if (current.payment.status === 'paid' || current.payment.status === 'refunded') return { changed: false, order: current };

        const paidSet = { 'payment.status': 'paid', 'payment.razorpay.paymentId': String(paymentId), 'payment.amountDue': 0 };
        // A bulk order that needs the store's approval: the clock starts now, when the store first sees it, not when it was placed.
        if (current.orderType === 'bulk' && current.bulk?.approvalRequired && current.bulk.approvalTimeoutMin) {
            paidSet['bulk.approvalDeadline'] = new Date(now().getTime() + current.bulk.approvalTimeoutMin * 60_000);
        }

        if (current.orderStatus === ORDER_STATUS.PENDING_PAYMENT) {
            try {
                const moved = await transitionOrder(Order, {
                    orderId: _id, to: ORDER_STATUS.CREATED, actor: { role: ACTORS.SYSTEM },
                    scope: { 'payment.status': { $in: OPEN_PAYMENT } }, set: paidSet, note: `payment verified (${source})`,
                });
                if (!moved.changed) return { changed: false, order: moved.order };
                await postEntries(`pay:${_id}`, 'order.payment', [
                    { account: 'gateway', direction: 'debit', amountPaise: toPaise(current.pricing.total) },
                    { account: 'escrow', direction: 'credit', amountPaise: toPaise(current.pricing.total) },
                ], { orderId: _id, meta: { source, paymentId } });
                await recordPaymentPaid(_id, { paymentId, paidPaise: toPaise(current.pricing.total), source });
                await countCouponUseOnPayment(Order, moved.order);
                await afterConfirmedPayment(moved.order).catch((e) => logger.error(`post-payment hook failed for ${_id}: ${e.message}`));
                return { changed: true, order: moved.order };
            } catch (err) {
                // 404: the scope no longer matched because the other path (verify vs webhook) already marked it paid.
                if (err?.statusCode === 404) return { changed: false, order: await Order.findById(_id).lean() };
                if (err?.code !== 'ILLEGAL_TRANSITION') throw err;
                // Cancelled between our read and the move: fall through to the late-payment path.
            }
        }

        // PAYMENT AFTER CANCEL: the customer paid an order that no longer exists. Record the capture, then give it back.
        const claimed = await Order.findOneAndUpdate(
            { _id, 'payment.status': { $in: OPEN_PAYMENT }, orderStatus: { $ne: ORDER_STATUS.PENDING_PAYMENT } },
            { $set: paidSet }, { new: true },
        ).lean();
        if (!claimed) return { changed: false, order: await Order.findById(_id).lean() };
        if (!isTerminal(claimed.orderStatus)) return { changed: false, order: claimed };
        await postEntries(`pay:${_id}`, 'order.payment', [
            { account: 'gateway', direction: 'debit', amountPaise: toPaise(claimed.pricing.total) },
            { account: 'escrow', direction: 'credit', amountPaise: toPaise(claimed.pricing.total) },
        ], { orderId: _id, meta: { source, paymentId, late: true } });
        await recordPaymentPaid(_id, { paymentId, paidPaise: toPaise(claimed.pricing.total), source, late: true });
        const refund = await refundPayment(claimed, claimed.pricing.total, { reason: 'Payment received after the order was cancelled' });
        return { changed: true, order: await Order.findById(_id).lean(), lateRefund: refund };
    };

    /** The app's "I paid" call. The signature proves the checkout; the gateway's own record proves the amount. */
    const verifyPayment = async (userId, body) => {
        const order = await Order.findOne({ _id: oid(body.orderId), userId: oid(userId) }).lean();
        if (!order) throw ApiError.notFound('Order not found');
        if (order.payment?.method !== 'razorpay') throw ApiError.badRequest('This order is not an online payment order');
        if (!order.payment.razorpay?.orderId || order.payment.razorpay.orderId !== body.razorpayOrderId) {
            throw ApiError.badRequest('Payment does not belong to this order');
        }
        if (!(await gateway.verifySignature(body.razorpayOrderId, body.razorpayPaymentId, body.razorpaySignature))) {
            throw ApiError.badRequest('Payment verification failed');
        }
        let capturedPaise = null;
        if (!(mockGateway && String(body.razorpayPaymentId).startsWith('mock_'))) {
            let remote;
            try { remote = await gateway.fetchPayment(body.razorpayPaymentId); } catch { throw ApiError.unavailable('Could not confirm the payment with the gateway. If money was deducted it will be reconciled automatically.'); }
            if (remote?.order_id && remote.order_id !== body.razorpayOrderId) throw ApiError.badRequest('Payment does not belong to this order');
            if (!['captured', 'authorized'].includes(remote?.status)) throw ApiError.badRequest('Payment has not been completed');
            capturedPaise = remote.amount;
        }
        const r = await markPaid(order._id, { paymentId: body.razorpayPaymentId, capturedPaise, source: 'verify' });
        if (r.mismatch) throw ApiError.badRequest('Paid amount does not match the order total. Please contact support.');
        if (r.order.payment.status === 'refunded') throw ApiError.conflict('This order was cancelled; your payment is being refunded.', { code: 'ORDER_CANCELLED' });
        if (isTerminal(r.order.orderStatus)) throw ApiError.conflict('This order was cancelled; your payment is being refunded.', { code: 'ORDER_CANCELLED' });
        return { order: r.order, payment: { paymentId: String(body.razorpayPaymentId), status: 'paid' }, changed: r.changed };
    };

    /**
     * A signed Razorpay webhook. Always acknowledged once the signature checks out, because an error response
     * makes the gateway retry an event that can never succeed. Duplicate and out-of-order events do nothing.
     */
    const handleWebhook = async (rawBody, signature, { eventId } = {}) => {
        if (!(await gateway.verifyWebhook(rawBody, signature))) throw ApiError.unauthorized('Invalid webhook signature');
        let event;
        try { event = JSON.parse(rawBody.toString('utf8')); } catch { throw ApiError.badRequest('Malformed webhook'); }
        // One delivery does the work; a repeat (the gateway retries, or two copies arrive together) is acknowledged and ignored.
        return processWebhookOnce(webhookEventId(eventId, rawBody), event, () => applyWebhookEvent(event), now);
    };

    const applyWebhookEvent = async (event) => {
        const payment = event?.payload?.payment?.entity;
        const refundEntity = event?.payload?.refund?.entity;
        const name = String(event?.event || '');

        if (name === 'payment.captured' || name === 'payment.authorized' || name === 'order.paid') {
            if (!payment?.order_id || !payment?.id) return { handled: false };
            const order = await Order.findOne({ 'payment.razorpay.orderId': payment.order_id }).select('_id').lean();
            if (!order) return name !== 'payment.authorized' && onWalletPayment ? onWalletPayment(payment) : { handled: false, reason: 'unknown order' };
            if (name === 'payment.authorized') return { handled: false, reason: 'not captured yet' };
            const r = await markPaid(order._id, { paymentId: payment.id, capturedPaise: payment.amount, source: 'webhook' });
            return { handled: true, changed: r.changed };
        }
        if (name === 'payment_link.paid') return onPaymentLinkPaid ? onPaymentLinkPaid(event) : { handled: false, reason: 'ignored event' };
        if (name === 'payment.failed') {
            if (!payment?.order_id) return { handled: false };
            // Only an open attempt can fail; a paid order is never walked backwards by a late failure.
            const hit = await Order.findOneAndUpdate({ 'payment.razorpay.orderId': payment.order_id, 'payment.status': { $in: ['created', 'authorized'] } }, { $set: { 'payment.status': 'failed' } }).select('_id').lean();
            if (hit) await recordPaymentFailed(hit._id, { source: 'webhook', note: String(payment.error_description || '').slice(0, 200) });
            return { handled: true, changed: Boolean(hit) };
        }
        if (name === 'refund.processed' && refundEntity?.payment_id) {
            await Order.updateOne({ 'payment.razorpay.paymentId': refundEntity.payment_id, 'payment.refund.status': { $in: ['pending', 'failed'] } },
                { $set: { 'payment.refund.status': REFUND_STATUS.PROCESSED, 'payment.refund.refundId': refundEntity.id || '' } });
            await markRefundProcessedByGateway(refundEntity.payment_id, refundEntity.id);
            return { handled: true };
        }
        return { handled: false, reason: 'ignored event' };
    };

    // ---------------------------------------------------------------- place an order

    const createOrder = async (userId, dto) => {
        const method = dto.paymentMethod;
        if (!PAYMENT_METHODS.includes(method)) throw ApiError.badRequest('Choose cash, wallet or online payment');
        await assertPaymentMethodOn('quickCommerce', method, ApiError);

        const customer = await Customer.findById(userId).select('name phone isBlockedFromCOD isActive').lean();
        if (!customer || customer.isActive === false) throw ApiError.unauthorized('User account not found');
        if (method === 'cash' && customer.isBlockedFromCOD) throw ApiError.badRequest('Cash on delivery is not available on your account. Please pay online.', { code: 'COD_BLOCKED' });

        const restaurant = await QCSeller.findById(dto.restaurantId).select('isAcceptingOrders status openingTime closingTime openDays outletTimings pausedUntil').lean();
        if (!restaurant || restaurant.status !== 'approved') throw ApiError.badRequest('Restaurant not available');
        if (restaurant.isAcceptingOrders === false) throw ApiError.badRequest('This restaurant is not accepting orders right now', { code: 'RESTAURANT_CLOSED' });
        const brk = pauseStatus(restaurant);
        if (brk.paused) throw ApiError.badRequest(pausedMessage(brk, 'store'), { code: 'RESTAURANT_PAUSED', backAt: brk.backAt });
        // Outside the opening hours the owner set, nobody can order, even if the owner never switched the store off.
        const hours = openingStatus(restaurant);
        if (!hours.open) throw ApiError.badRequest(closedMessage(hours, 'store'), { code: 'RESTAURANT_CLOSED', opensAt: hours.opensAt });

        // Price from the live menu NOW. Anything that moved since the cart screen (stock, price, coupon) shows here.
        const quoted = await quote.calculateOrderPricing(userId, dto);
        const { items, pricing } = quoted;
        if (pricing.serviceability?.deliverable === false) {
            throw ApiError.badRequest(pricing.serviceability.reason || 'We do not deliver to this address', { code: pricing.serviceability.code || 'NOT_DELIVERABLE' });
        }
        const claimed = dto.pricing?.total;
        if (typeof claimed === 'number' && Math.abs(claimed - pricing.total) > 0.5) {
            throw ApiError.conflict('Prices changed since your cart was priced. Please review the new total.', { code: 'PRICE_CHANGED', details: { total: pricing.total } });
        }
        if (method === 'cash') {
            const fees = await QCFeeSettings.findOne({ isActive: true }).sort({ createdAt: -1 }).select('codOrderLimit').lean();
            if (fees?.codOrderLimit > 0 && pricing.total > fees.codOrderLimit) {
                throw ApiError.badRequest(`Cash on delivery is available up to ₹${fees.codOrderLimit}. Please pay online.`, { code: 'COD_LIMIT' });
            }
        }
        if (method === 'razorpay' && !(mockGateway || (await gateway.isConfigured()))) {
            throw ApiError.unavailable('Online payments are not available right now. Please choose another payment method.');
        }

        const address = await quote.resolveDeliveryAddress(userId, dto);
        const deliveryAddress = toDeliveryAddress(address, customer.name, customer.phone);
        if (!deliveryAddress.street || !deliveryAddress.city || !deliveryAddress.state) throw ApiError.badRequest('A complete delivery address is required');

        const _id = new mongoose.Types.ObjectId();
        const couponCode = pricing.appliedCoupon?.code || null;
        const total = pricing.total;
        const online = method === 'razorpay';

        // Take the coupon (atomic against its limits) before the order exists; undone if anything below fails.
        let couponTaken = false;
        if (couponCode && !online) {
            const use = await takeCouponUse(couponCode, userId, { enforceLimit: true });
            if (use.exhausted) throw ApiError.badRequest('This coupon has reached its usage limit', { code: 'COUPON_EXHAUSTED' });
            couponTaken = use.taken;
        }
        const undoCoupon = async () => { if (couponTaken) await giveBackCouponUse(couponCode, userId).catch(() => {}); };

        let walletDebited = false;
        let reserved = [];
        try {
            // Claim the stock first: the check and the claim are one atomic update per line, so two customers cannot both buy the last unit.
            // A refusal here leaves nothing to undo except the coupon taken above (handled by the catch below).
            reserved = await reserveStockForItems(items, { orderId: _id });
            if (method === 'wallet') {
                await debitCustomerWallet(userId, total, { key: `order-pay:${_id}`, description: 'Order payment', orderId: _id });
                walletDebited = true;
            }

            const riderBase = round2(pricing.riderDeliveryEarningAfterAdminCommission || 0);
            const riderSurge = round2(pricing.surgeAmount || 0);
            const riderIncentive = round2(pricing.deliveryPartnerIncentiveAmount || 0);
            const riderTotal = round2(riderBase + riderSurge + riderIncentive + (pricing.tip || 0));
            const status = online ? ORDER_STATUS.PENDING_PAYMENT : ORDER_STATUS.CREATED;

            const orderZoneId = (await QCSeller.findById(dto.restaurantId).select('zoneId').lean())?.zoneId;
            // The cancellation policy in force right now, copied onto the order: a later edit never changes this order.
            const policySnapshot = await policyService.snapshot({ vertical: 'quickCommerce', zoneId: orderZoneId ? String(orderZoneId) : undefined })
                .catch((e) => { logger.error(`cancellation policy snapshot failed, order keeps the shipped default: ${e.message}`); return null; });
            // How the rider will prove the pickup, decided now and copied onto the order (a later setting change never touches it).
            // null (nothing configured) keeps the shipped behaviour; a failed read must never stop an order being placed.
            // Bulk or normal comes ONLY from the server's own quote (never the request), and is copied onto the order now.
            const isBulk = pricing.bulk?.orderType === 'bulk';
            const bulkSnapshot = isBulk ? {
                approvalRequired: pricing.bulk.requiresApproval === true,
                approvalStatus: pricing.bulk.requiresApproval === true ? 'pending' : 'none',
                approvalTimeoutMin: pricing.bulk.approvalTimeoutMin,
                // The clock starts when the store can see the order: now for cash and wallet, at payment for an online order (see markPaid).
                approvalDeadline: pricing.bulk.requiresApproval === true && !online ? new Date(now().getTime() + pricing.bulk.approvalTimeoutMin * 60_000) : null,
                reason: pricing.bulk.reason || '', savings: pricing.bulk.savings || 0,
                // Which vehicles may carry it, copied now like everything else about the order (empty = any rider).
                allowedVehicleTypes: pricing.bulk.allowedVehicleTypes || [],
            } : undefined;
            const pickupPolicy = await resolvePickup({ vertical: 'quickCommerce', restaurantId: dto.restaurantId, orderType: isBulk ? 'bulk' : 'normal' }).catch((e) => { logger.error(`pickup verification setting unreadable, order uses the shipped behaviour: ${e.message}`); return null; });
            const doc = await Order.create({
                _id,
                userId: oid(userId),
                restaurantId: oid(dto.restaurantId),
                zoneId: orderZoneId,
                cancellationPolicy: policySnapshot,
                items: items.map(toOrderItem),
                deliveryAddress,
                customerName: String(dto.customerName || customer.name || '').slice(0, 120),
                customerPhone: String(dto.customerPhone || customer.phone || '').slice(0, 20),
                pricing: toStoredPricing(pricing),
                payment: {
                    method,
                    status: method === 'cash' ? 'cod_pending' : method === 'wallet' ? 'paid' : 'created',
                    amountDue: method === 'wallet' ? 0 : total,
                },
                orderStatus: status,
                stockReservedAt: reserved.length ? now() : null,
                note: String(dto.note || '').slice(0, 500),
                sendCutlery: dto.sendCutlery !== false,
                deliveryInstructions: Array.isArray(dto.deliveryInstructions) ? dto.deliveryInstructions.map(String).slice(0, 10) : [],
                deliveryFleet: dto.deliveryFleet || 'standard',
                scheduledAt: dto.scheduledAt ? new Date(dto.scheduledAt) : null,
                orderType: isBulk ? 'bulk' : 'normal',
                ...(bulkSnapshot ? { bulk: bulkSnapshot } : {}),
                riderBasePay: riderBase, riderSurgePay: riderSurge, riderIncentivePay: riderIncentive,
                riderTotalPayout: riderTotal, riderEarning: riderTotal,
                deliveryOtp: fourDigitOtp(),
                deliveryVerification: { dropOtp: { required: true, verified: false } },
                ...snapshotFor(pickupPolicy, now()),
                couponUsage: couponCode ? (online ? COUPON_USAGE.PENDING : COUPON_USAGE.COUNTED) : undefined,
                statusHistory: [{ at: now(), byRole: 'USER', byId: oid(userId), from: '', to: status, note: 'order placed' }],
            });

            await recordPaymentCreated(VERTICAL, doc.toObject());
            if (method === 'wallet') {
                await postEntries(`pay:${_id}`, 'order.payment', [
                    { account: 'customer', accountId: oid(userId), direction: 'debit', amountPaise: toPaise(total) },
                    { account: 'escrow', direction: 'credit', amountPaise: toPaise(total) },
                ], { orderId: _id, meta: { source: 'wallet' } });
            }

            let razorpayInfo = null;
            if (online) {
                try {
                    const g = await gateway.createCheckoutOrder({ amountPaise: toPaise(total), receipt: doc.order_id });
                    await Order.updateOne({ _id }, { $set: { 'payment.razorpay.orderId': g.orderId } });
                    await recordGatewayOrder(_id, g.orderId);
                    razorpayInfo = { key: g.key, orderId: g.orderId, amount: g.amount, currency: g.currency || 'INR' };
                } catch (err) {
                    await cancelOrder(_id, { role: ACTORS.SYSTEM, reason: 'Could not start the online payment' }).catch(() => {});
                    if (/too low/i.test(err.message)) throw ApiError.badRequest('This amount is too small for online payment. Please choose another method.');
                    throw err instanceof ApiError ? err : ApiError.unavailable('Could not start the online payment. Please try again.');
                }
            } else {
                await afterConfirmedPayment(doc.toObject()).catch((e) => logger.error(`new-order hook failed for ${_id}: ${e.message}`));
            }

            const fresh = await Order.findById(_id).lean();
            return { order: fresh, razorpay: razorpayInfo };
        } catch (err) {
            // Nothing was committed that the customer could be left paying for.
            if (reserved.length && !(await Order.exists({ _id }))) await releaseReservations(reserved, { orderId: _id });
            if (walletDebited && !(await Order.exists({ _id }))) {
                await creditCustomerWallet(userId, total, { key: `order-pay-undo:${_id}`, description: 'Order could not be placed', orderId: _id }).catch((e) => logger.error(`wallet undo failed for ${_id}: ${e.message}`));
            }
            if (!(await Order.exists({ _id }))) await undoCoupon();
            throw err;
        }
    };

    /**
     * Sweep: cancel online orders never paid (default 30 min) and orders the restaurant never answered (default 15 min).
     * Each goes through cancelOrder, so a paid-but-unanswered order is refunded and its coupon released.
     */
    const expireStale = async ({ unpaidMs = 30 * 60_000, unansweredMs = 15 * 60_000 } = {}) => {
        const t = now().getTime();
        const rows = await Order.find({ $or: [
            { orderStatus: ORDER_STATUS.PENDING_PAYMENT, createdAt: { $lt: new Date(t - unpaidMs) } },
            // An ordinary order, or a bulk one with no approval clock: the usual wait. (A missing deadline matches null.)
            { orderStatus: ORDER_STATUS.CREATED, scheduledAt: null, 'bulk.approvalDeadline': null, createdAt: { $lt: new Date(t - unansweredMs) } },
            // A bulk order the store has until its own deadline to answer.
            { orderStatus: ORDER_STATUS.CREATED, 'bulk.approvalDeadline': { $lt: new Date(t) } },
        ] }).select('_id orderStatus orderType').limit(100).lean();
        let n = 0;
        for (const r of rows) {
            try {
                const reason = r.orderStatus === ORDER_STATUS.PENDING_PAYMENT ? 'Payment was not completed in time'
                    : r.orderType === 'bulk' ? BULK_TIMEOUT_REASON : 'The store did not respond in time';
                if ((await cancelOrder(r._id, { role: ACTORS.SYSTEM, reason })).changed) n += 1;
            } catch (err) { logger.error(`expiring order ${r._id} failed: ${err.message}`); }
        }
        // Cancellations whose refund / fee settlement was cut short get finished here too.
        await finishCancellations().catch((e) => logger.error(`finishing cancellations failed: ${e.message}`));
        return n;
    };

    return { createOrder, markPaid, verifyPayment, handleWebhook, cancelOrder, refundPayment, settleCancellation, finishCancellations, expireStale };
};
