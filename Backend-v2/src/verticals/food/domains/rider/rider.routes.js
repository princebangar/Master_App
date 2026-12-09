import express from 'express';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { sendResponse } from '../../../../platform/http/response.js';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { ROLES } from '../../../../core/auth/guards.js';
import { idempotency } from '../../../../core/idempotency/idempotency.js';
import { multipartBody } from '../../../../core/files/multipart.js';
import { uploadLimits } from '../../../../core/files/files.module.js';
import { validateObjectId } from '../orders/orders.validators.js';
import { createRiderOnboarding } from './riderOnboarding.service.js';
import { createRiderIncentives } from './riderIncentives.js';
import { createEmergencyRequests } from '../delivery/emergencyRequest.service.js';
import { createEarningAddons } from '../delivery/earningAddons.service.js';

/**
 * The rider's account and money endpoints under /v1/food/delivery.
 *
 * `createRiderPublicRouter` is the one route that needs no token (sign-up; a new rider has none yet).
 * `createRiderRouter` is mounted behind sign-in as an approved FOOD rider and BEFORE the order router from slice 1, so
 * the routes it names win, and the ones it deliberately passes on (`next()`) reach the order router:
 *   - collect/cash first takes any QR link back (so the customer cannot pay twice), then the order router collects the cash;
 *   - complete refuses to finish an order whose QR payment is still open.
 * The rider id is always the token's.
 */
const send = (res, message, data, status = 200) => sendResponse(res, status, message, data);

export const createRiderPublicRouter = ({ limiters, account, onboarding = createRiderOnboarding() }) => {
    const router = express.Router();
    // Read by the sign-up form before the applicant has an account.
    router.get('/onboarding/options', asyncHandler(async (_req, res) => send(res, 'Onboarding options', onboarding.options())));
    router.get('/onboarding/requirements', asyncHandler(async (req, res) => send(res, 'Onboarding requirements', await onboarding.requirements({ driverClass: req.query.driverClass, intents: req.query.intents }))));
    // Yes/no only (never who holds the number). Rate limited like sign-up so the list of numbers cannot be walked.
    router.get('/check-vehicle/:number', limiters.registrationRateLimiter, asyncHandler(async (req, res) => {
        const r = await onboarding.checkVehicle(req.params.number);
        // The old app reads `isAvailable` at the top level; `data` carries the same answer.
        res.status(200).json({ success: true, message: r.message, isAvailable: r.isAvailable, data: r });
    }));
    router.post('/register', limiters.registrationRateLimiter, multipartBody(uploadLimits()), asyncHandler(async (req, res) =>
        send(res, 'Application submitted for approval', await account.register(req.body || {}, req.files), 201)));
    // A rejected rider (no token: proven by the phone code, like sign-up) sends the application back for review.
    router.post('/reverify', limiters.registrationRateLimiter, multipartBody(uploadLimits()), asyncHandler(async (req, res) =>
        send(res, 'Application sent for review again', await account.reverify(req.body || {}, req.files || []))));
    return router;
};

export const createRiderRouter = ({ limiters, account, money, qr, support, emergency = createEmergencyRequests(), incentives = createRiderIncentives(), earningAddons = createEarningAddons() }) => {
    const router = express.Router();
    const mp = multipartBody(uploadLimits());
    const me = (req) => req.user.userId;
    const who = (req) => ({ role: ROLES.DELIVERY_PARTNER, userId: req.user.userId });
    const sensitive = limiters.sensitiveActionRateLimiter;
    const moneyLimit = limiters.moneyRateLimiter || sensitive;
    const orderId = (req) => validateObjectId(req.params.id);

    // profile
    router.get('/profile', asyncHandler(async (req, res) => send(res, 'Profile fetched', await account.profile(me(req)))));
    router.patch('/profile', sensitive, mp, asyncHandler(async (req, res) => send(res, 'Profile updated', await account.update(me(req), req.body, req.files))));
    router.patch('/profile/details', sensitive, mp, asyncHandler(async (req, res) => send(res, 'Profile updated', await account.update(me(req), req.body, req.files))));
    router.patch('/profile/bank-details', sensitive, mp, asyncHandler(async (req, res) => send(res, 'Bank details updated', await account.update(me(req), req.body, req.files))));
    router.post('/profile/photo-base64', sensitive, asyncHandler(async (req, res) => send(res, 'Photo updated', await account.photoFromBase64(me(req), req.body))));
    router.delete('/profile/account', sensitive, asyncHandler(async (req, res) => send(res, 'Account closed', await account.deleteAccount(me(req)))));
    router.get('/referrals/stats', asyncHandler(async (req, res) => send(res, 'Referral stats fetched', await account.referralStats(me(req)))));

    // help
    router.get('/support-tickets', asyncHandler(async (req, res) => send(res, 'Tickets fetched', await support.list(who(req), req.query))));
    router.post('/support-tickets', sensitive, asyncHandler(async (req, res) => {
        const r = await support.create(who(req), req.body);
        return send(res, r.duplicate ? 'Ticket already raised' : 'Ticket raised', { ticket: r.ticket }, r.duplicate ? 200 : 201);
    }));
    router.get('/support-tickets/:id', asyncHandler(async (req, res) => send(res, 'Ticket fetched', await support.get(who(req), req.params.id))));
    router.get('/emergency-help', asyncHandler(async (req, res) => send(res, 'Emergency numbers fetched', await money.emergencyHelp())));

    // money
    router.get('/wallet', asyncHandler(async (req, res) => send(res, 'Wallet fetched', await money.wallet(me(req), req.query))));
    router.post('/wallet/withdraw', moneyLimit, idempotency({ implicitWindowMs: 10_000 }), asyncHandler(async (req, res) => send(res, 'Withdrawal requested', await money.withdraw(me(req), req.body), 201)));
    router.post('/wallet/deposit/order', moneyLimit, asyncHandler(async (req, res) => send(res, 'Payment started', await money.depositOrder(me(req), req.body), 201)));
    router.post('/wallet/deposit/verify', moneyLimit, asyncHandler(async (req, res) => send(res, 'Deposit recorded', await money.depositVerify(me(req), req.body))));
    router.get('/earnings', asyncHandler(async (req, res) => send(res, 'Earnings fetched', await money.earnings(me(req), req.query))));
    router.get('/trip-history', asyncHandler(async (req, res) => send(res, 'Trips fetched', await money.tripHistory(me(req), req.query))));
    router.get('/pocket-details', asyncHandler(async (req, res) => send(res, 'Pocket details fetched', await money.pocketDetails(me(req), req.query))));
    router.get('/cash-limit', asyncHandler(async (req, res) => send(res, 'Cash limit fetched', await money.cashLimitView(me(req)))));
    // Running earning add-ons with this rider's progress; the old path (the shipped app calls it) answers the same.
    for (const path of ['/earning-extras/active', '/earning-addons/active']) {
        router.get(path, asyncHandler(async (req, res) => send(res, 'Offers fetched', await earningAddons.activeFor(me(req)))));
    }
    // Order-count incentive ladder card (null when no ladder applies).
    router.get('/incentives/current', asyncHandler(async (req, res) => send(res, 'Incentive progress fetched', await incentives.current(me(req)))));

    // emergency reassignment of an accepted order, before pickup (an admin acts on it)
    const paging = (q) => ({ page: Math.max(1, Math.floor(Number(q.page)) || 1), limit: Math.min(100, Math.max(1, Math.floor(Number(q.limit)) || 20)) });
    router.get('/order-emergency-requests', asyncHandler(async (req, res) => {
        const p = paging(req.query);
        const { requests, total } = await emergency.listMine(me(req), p);
        return send(res, 'Requests fetched', { requests, data: requests, meta: { total, page: p.page, limit: p.limit, totalPages: Math.max(1, Math.ceil(total / p.limit)) } });
    }));
    router.post('/order-emergency-requests', sensitive, asyncHandler(async (req, res) => send(res, 'Reassignment requested', { request: await emergency.create(me(req), req.body || {}) }, 201)));
    router.get('/order-emergency-requests/:id', asyncHandler(async (req, res) => send(res, 'Request fetched', { request: await emergency.getMine(me(req), req.params.id) })));

    // collecting payment at the door
    router.post('/orders/:id/collect/qr', sensitive, asyncHandler(async (req, res) => send(res, 'Payment link created', await qr.collectQr(me(req), orderId(req), req.body || {}))));
    router.get('/orders/:id/payment-status', asyncHandler(async (req, res) => send(res, 'Payment status', await qr.paymentStatus(me(req), orderId(req)))));
    router.post('/orders/:id/collect/cash', asyncHandler(async (req, res, next) => { await qr.switchToCash(me(req), orderId(req)); next(); }));
    router.patch('/orders/:id/complete', asyncHandler(async (req, res, next) => {
        const s = await qr.paymentStatus(me(req), orderId(req));
        if (s.status === 'pending_qr') throw ApiError.conflict('The QR payment is still open. Wait for it to complete, or switch to cash.', { code: 'PAYMENT_PENDING' });
        next();
    }));

    return router;
};
