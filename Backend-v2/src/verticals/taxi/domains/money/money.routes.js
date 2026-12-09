import express from 'express';
import mongoose from 'mongoose';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { sendResponse } from '../../../../platform/http/response.js';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { requireRoles, ROLES } from '../../../../core/auth/guards.js';
import { getSummary } from '../../../../core/wallet/customerWallet.js';
import { LedgerEntry } from '../../../../core/ledger/ledger.js';
import { fromPaise } from './money.util.js';
import { transactionView } from './driverWallet.service.js';

const ok = (res, data, message = 'OK') => sendResponse(res, 200, message, data);
const uid = (req) => req.user.userId;

/**
 * Passenger payment of a finished ride: `/v1/taxi/rides/:id/complete-payment/{razorpay/order,razorpay/verify,wallet}` and
 * `/:id/tip/razorpay/{order,verify}`. Mounted INSIDE the rides mount, ahead of the ride routes; it handles only these paths, so every
 * other request falls through. Only a signed-in passenger (role USER) reaches it, and only for their own ride.
 */
export const createRidePaymentsRouter = ({ auth, limiters, payments }) => {
    const r = express.Router();
    const guard = [auth.authenticate, requireRoles(ROLES.USER), limiters.sensitiveActionRateLimiter];
    const paidBody = (out, rideId) => ({
        paid: true, duplicate: out.duplicate, rideId: String(rideId), paymentStatus: 'paid', fare: fromPaise(out.payment.farePaise), tip: fromPaise(out.payment.tipPaise), total: fromPaise(out.payment.amountPaise), driverPaymentCollection: null,
    });
    r.post('/:id/complete-payment/razorpay/order', ...guard, asyncHandler(async (req, res) => ok(res, await payments.createRideOrder({ rideId: req.params.id, userId: uid(req), tip: req.body?.tipAmount ?? req.body?.tip }), 'Order created')));
    r.post('/:id/complete-payment/razorpay/verify', ...guard, asyncHandler(async (req, res) => {
        const out = await payments.verify({ owner: { userId: uid(req) }, body: req.body });
        if (String(out.payment.rideId) !== String(req.params.id)) throw ApiError.badRequest('Payment does not belong to this ride');
        return ok(res, paidBody(out, req.params.id), out.duplicate ? 'Payment already verified' : 'Payment received');
    }));
    r.post('/:id/complete-payment/wallet', ...guard, asyncHandler(async (req, res) => {
        const out = await payments.payByWallet({ rideId: req.params.id, userId: uid(req), tip: req.body?.tipAmount ?? req.body?.tip });
        return ok(res, paidBody(out, req.params.id), out.duplicate ? 'Payment already received' : 'Payment received');
    }));
    r.post('/:id/tip/razorpay/order', ...guard, asyncHandler(async (req, res) => ok(res, await payments.createRideOrder({ rideId: req.params.id, userId: uid(req), tip: req.body?.amount ?? req.body?.tipAmount, purpose: 'tip' }), 'Order created')));
    r.post('/:id/tip/razorpay/verify', ...guard, asyncHandler(async (req, res) => {
        const out = await payments.verify({ owner: { userId: uid(req) }, body: req.body });
        if (String(out.payment.rideId) !== String(req.params.id) || out.payment.purpose !== 'tip') throw ApiError.badRequest('Payment does not belong to this ride');
        return ok(res, { paid: true, duplicate: out.duplicate, rideId: String(req.params.id), tip: fromPaise(out.payment.tipPaise) }, 'Tip received');
    }));
    return r;
};

/** The driver's own wallet: `GET /`, and the Razorpay top-up `POST /top-up/razorpay/{order,verify}` (mounted at /v1/taxi/drivers/wallet). */
export const createDriverWalletRouter = ({ auth, limiters, wallet, payments }) => {
    const r = express.Router();
    const signedIn = [auth.authenticate, requireRoles(ROLES.DRIVER)];
    r.get('/', ...signedIn, limiters.apiRateLimiter, asyncHandler(async (req, res) => ok(res, await wallet.view(uid(req), { page: req.query.page, limit: req.query.limit }), 'Wallet fetched')));
    const moneyLimit = limiters.moneyRateLimiter || limiters.sensitiveActionRateLimiter;
    r.post('/top-up/razorpay/order', ...signedIn, moneyLimit, asyncHandler(async (req, res) => ok(res, await payments.createTopupOrder({ driverId: uid(req), amount: req.body?.amount }), 'Order created')));
    r.post('/top-up/razorpay/verify', ...signedIn, moneyLimit, asyncHandler(async (req, res) => {
        const out = await payments.verify({ owner: { driverId: uid(req) }, body: req.body });
        const row = await LedgerEntry.findOne({ account: 'taxi_driver', accountId: new mongoose.Types.ObjectId(uid(req)), kind: 'taxi.driver.topup', 'meta.paymentId': String(out.payment._id) }).lean();
        return ok(res, { duplicate: out.duplicate, wallet: (await wallet.view(uid(req), { limit: 1 })).wallet, transaction: row ? transactionView(row) : null }, out.duplicate ? 'Payment already verified' : 'Money added to wallet');
    }));
    return r;
};

/**
 * The passenger's wallet (mounted at /v1/taxi/users/wallet, ahead of the passenger routes): balance and recent movements, and the Razorpay
 * top-up through core's keyed, amount-checked top-up. The old `POST /topup` that credited without any payment is deliberately not served.
 */
export const createPassengerWalletRouter = ({ auth, limiters, topup }) => {
    const r = express.Router();
    const signedIn = [auth.authenticate, requireRoles(ROLES.USER)];
    const snapshot = async (userId) => {
        const [w, summary] = await Promise.all([topup.wallet(userId, { limit: 20 }), getSummary(userId)]);
        return { balance: w.balance, currency: 'INR', refundWallet: summary.refundBalance, recentTransactions: w.transactions };
    };
    r.get('/', ...signedIn, limiters.apiRateLimiter, asyncHandler(async (req, res) => ok(res, await snapshot(uid(req)), 'Wallet fetched')));
    r.post('/razorpay/order', ...signedIn, limiters.sensitiveActionRateLimiter, asyncHandler(async (req, res) => {
        const o = await topup.createOrder(uid(req), req.body?.amount);
        return ok(res, { keyId: o.razorpay.key, orderId: o.razorpay.orderId, amount: o.razorpay.amount, currency: o.razorpay.currency, total: o.amount }, 'Order created');
    }));
    r.post('/razorpay/verify', ...signedIn, limiters.sensitiveActionRateLimiter, asyncHandler(async (req, res) => {
        const b = req.body || {};
        const out = await topup.verify(uid(req), { razorpayOrderId: b.razorpay_order_id ?? b.razorpayOrderId, razorpayPaymentId: b.razorpay_payment_id ?? b.razorpayPaymentId, razorpaySignature: b.razorpay_signature ?? b.razorpaySignature });
        return ok(res, { ...(await snapshot(uid(req))), duplicate: out.duplicate, added: out.amount }, out.duplicate ? 'Payment already verified' : 'Money added to wallet');
    }));
    return r;
};

/** Razorpay's webhook for Taxi payments (`/v1/taxi/payments/webhook`). The signature is over the raw bytes. */
export const createTaxiWebhookRouter = ({ limiters, payments }) => {
    const r = express.Router();
    r.post('/', limiters.webhookRateLimiter, asyncHandler(async (req, res) => {
        const signature = req.headers['x-razorpay-signature'];
        if (!req.rawBody) throw ApiError.badRequest('Empty webhook');
        const out = await payments.handleWebhook(req.rawBody, Array.isArray(signature) ? signature[0] : signature);
        return res.status(200).json({ success: true, ...out });
    }));
    return r;
};
