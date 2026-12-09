import express from 'express';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { sendResponse } from '../../../../platform/http/response.js';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { validateObjectId } from '../orders/orders.validators.js';
import { issueLocationToken } from '../../../../core/tracking/locationSharing.js';
import { multipartBody } from '../../../../core/files/multipart.js';

/**
 * The rider's endpoints, mounted at /v1/food/delivery behind sign-in as an approved food DELIVERY_PARTNER.
 * The rider id is always the token's, never the request's.
 *
 * NOT SUPPORTED YET (answered 501, so the app can say so): collect/qr (a payment-link flow), wallet withdraw and
 * deposit, pocket details. See docs/food-slice1-notes.md.
 */
const paging = (q) => ({ page: Math.max(1, Math.floor(Number(q.page)) || 1), limit: Math.min(100, Math.max(1, Math.floor(Number(q.limit)) || 20)) });
const meta = (total, { page, limit }) => ({ total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) });

export const createDeliveryRouter = ({ limiters, dispatch, rider }) => {
    const router = express.Router();
    const me = (req) => req.user.userId;
    const oid = (req) => validateObjectId(req.params.id);
    const notSupported = (what) => asyncHandler(async () => { throw new ApiError(501, `${what} is not available yet.`, { expose: true }); });

    // the token the app's background location service sends positions with (see core/tracking/locationSharing.js)
    router.get('/location-token', asyncHandler(async (req, res) => sendResponse(res, 200, 'Location token', issueLocationToken('rider:food', me(req)))));
    router.patch('/availability', asyncHandler(async (req, res) => sendResponse(res, 200, 'Availability updated', await rider.setAvailability(me(req), req.body || {}))));

    router.get('/orders/available', asyncHandler(async (req, res) => {
        const p = paging(req.query);
        const { rows, total } = await dispatch.availableFor(me(req), p);
        return sendResponse(res, 200, 'Available orders', { data: rows, orders: rows, meta: meta(total, p) });
    }));
    router.get('/orders/current', asyncHandler(async (req, res) => sendResponse(res, 200, 'Current order', { order: await rider.current(me(req)) })));
    router.get('/orders/:id', asyncHandler(async (req, res) => sendResponse(res, 200, 'Order fetched', { order: await rider.detail(me(req), oid(req)) })));

    router.patch('/orders/:id/accept', limiters.sensitiveActionRateLimiter, asyncHandler(async (req, res) => {
        const r = await dispatch.accept(me(req), oid(req));
        return sendResponse(res, 200, 'Order accepted', { order: r.order });
    }));
    router.patch('/orders/:id/reject', limiters.sensitiveActionRateLimiter, asyncHandler(async (req, res) => {
        const reason = typeof req.body?.reason === 'string' ? req.body.reason.slice(0, 300) : '';
        await dispatch.reject(me(req), oid(req), { reason });
        return sendResponse(res, 200, 'Order declined', null);
    }));

    const step = (name, message, fn) => router.patch(`/orders/:id/${name}`, asyncHandler(async (req, res) => {
        const r = await fn(me(req), oid(req), req.body || {});
        return sendResponse(res, 200, message, { order: r.order });
    }));
    step('reached-pickup', 'Marked as reached pickup', (p, id) => rider.reachedPickup(p, id));
    step('confirm-pickup', 'Pickup confirmed', (p, id, b) => rider.confirmPickup(p, id, b));
    step('reached-drop', 'Marked as reached drop', (p, id) => rider.reachedDrop(p, id));
    step('complete', 'Order delivered', (p, id, b) => rider.complete(p, id, b));

    // The generic status call: only the steps a rider may take; delivering needs the code via /complete.
    router.patch('/orders/:id/status', asyncHandler(async (req, res) => {
        const to = String(req.body?.status || req.body?.orderStatus || '').toLowerCase();
        const map = { reached_pickup: rider.reachedPickup, picked_up: rider.confirmPickup, reached_drop: rider.reachedDrop };
        if (!map[to]) throw ApiError.badRequest(`A delivery partner cannot set an order to '${to || 'that status'}' this way.`);
        const r = await map[to](me(req), oid(req), req.body || {});
        return sendResponse(res, 200, 'Order updated', { order: r.order });
    }));

    router.post('/orders/:id/verify-drop-otp', limiters.sensitiveActionRateLimiter, asyncHandler(async (req, res) =>
        sendResponse(res, 200, 'Code verified', await rider.verifyDropOtp(me(req), oid(req), req.body?.otp))));

    // The bill photo at pickup (multipart file or JSON base64); returns { url } for confirm-pickup's billImageUrl.
    router.post('/orders/:id/bill-photo', limiters.sensitiveActionRateLimiter, multipartBody({ maxFiles: 1, maxFields: 5, maxBytes: 9 * 1024 * 1024, maxFileBytes: 8 * 1024 * 1024 }), asyncHandler(async (req, res) =>
        sendResponse(res, 200, 'Bill photo uploaded', await rider.billPhoto(me(req), oid(req), { files: req.files || [], body: req.body || {} }))));
    // The road line for the leg the rider is on (to the restaurant, then to the customer).
    router.get('/orders/:id/route', asyncHandler(async (req, res) => sendResponse(res, 200, 'Route', await rider.route(me(req), oid(req), {
        lat: req.query.lat, lng: req.query.lng, target: req.query.target,
    }))));
    // The rider rates the customer: once, after delivery.
    router.patch('/orders/:id/rate-customer', limiters.sensitiveActionRateLimiter, asyncHandler(async (req, res) =>
        sendResponse(res, 200, 'Customer rated successfully', await rider.rateCustomer(me(req), oid(req), req.body || {}))));

    router.post('/orders/:id/collect/cash', asyncHandler(async (req, res) => sendResponse(res, 200, 'Cash collected', await rider.collectCash(me(req), oid(req)))));
    router.post('/orders/:id/collect/qr', notSupported('QR payment collection'));
    router.get('/orders/:id/payment-status', asyncHandler(async (req, res) => {
        const o = await rider.detail(me(req), oid(req));
        return sendResponse(res, 200, 'Payment status', { status: o.payment?.status, method: o.payment?.method, amountDue: o.payment?.amountDue ?? o.pricing?.total, paid: o.payment?.status === 'paid' });
    }));

    router.get('/wallet', asyncHandler(async (req, res) => sendResponse(res, 200, 'Wallet fetched', await rider.wallet(me(req)))));
    router.get('/earnings', asyncHandler(async (req, res) => sendResponse(res, 200, 'Earnings fetched', await rider.earnings(me(req)))));
    router.get('/trip-history', asyncHandler(async (req, res) => {
        const p = paging(req.query);
        const { rows, total } = await rider.history(me(req), p);
        return sendResponse(res, 200, 'Trips fetched', { trips: rows, data: rows, meta: meta(total, p) });
    }));
    router.post('/wallet/withdraw', notSupported('Withdrawals'));
    router.post('/wallet/deposit/order', notSupported('Cash deposit'));
    router.post('/wallet/deposit/verify', notSupported('Cash deposit'));
    return router;
};
