import express from 'express';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { sendResponse } from '../../../../platform/http/response.js';
import { multipartBody } from '../../../../core/files/multipart.js';

/** Returns: the customer's (under /v1/qc/orders), the store's (/v1/qc/restaurant/returns) and the rider's (/v1/qc/delivery/returns). */
const send = (message, fn) => asyncHandler(async (req, res) => sendResponse(res, 200, message, await fn(req)));
const me = (req) => req.user.userId;

export const createCustomerReturnsRouter = ({ limiters, returns }) => {
    const router = express.Router();
    router.get('/:id/return-options', send('Return options', (req) => returns.options(me(req), req.params.id)));
    router.post('/:id/return-photos', limiters.sensitiveActionRateLimiter, multipartBody({ maxFiles: 1, maxFields: 3, maxBytes: 9 * 1024 * 1024, maxFileBytes: 8 * 1024 * 1024 }),
        send('Photo uploaded', (req) => returns.uploadPhoto(me(req), req.params.id, { files: req.files || [], body: req.body || {} })));
    router.post('/:id/returns', limiters.sensitiveActionRateLimiter, send('Return requested', (req) => returns.create(me(req), req.params.id, req.body || {})));
    router.patch('/returns/:returnId/cancel', limiters.sensitiveActionRateLimiter, send('Return cancelled', (req) => returns.cancel(me(req), req.params.returnId)));
    return router;
};

export const createStoreReturnsRouter = ({ limiters, returns }) => {
    const router = express.Router();
    router.get('/', send('Returns fetched', (req) => returns.storeList(me(req), req.query)));
    router.get('/:id', send('Return fetched', (req) => returns.storeGet(me(req), req.params.id)));
    router.patch('/:id/approve', limiters.sensitiveActionRateLimiter, send('Return approved', (req) => returns.approve(me(req), req.params.id)));
    router.patch('/:id/reject', limiters.sensitiveActionRateLimiter, send('Return rejected', (req) => returns.reject(me(req), req.params.id, req.body || {})));
    router.patch('/:id/received', limiters.sensitiveActionRateLimiter, send('Return received', (req) => returns.received(me(req), req.params.id, req.body || {})));
    return router;
};

export const createRiderReturnsRouter = ({ limiters, returns }) => {
    const router = express.Router();
    router.get('/returns/available', send('Return pickups', (req) => returns.riderAvailable(me(req))));
    router.get('/returns/current', send('Current return', (req) => returns.riderCurrent(me(req))));
    router.get('/returns/:id', send('Return fetched', (req) => returns.riderGet(me(req), req.params.id)));
    router.patch('/returns/:id/accept', limiters.sensitiveActionRateLimiter, send('Pickup accepted', (req) => returns.accept(me(req), req.params.id)));
    router.patch('/returns/:id/reject', limiters.sensitiveActionRateLimiter, send('Pickup declined', (req) => returns.decline(me(req), req.params.id)));
    router.patch('/returns/:id/pickup', limiters.sensitiveActionRateLimiter, send('Return collected', (req) => returns.pickup(me(req), req.params.id, req.body || {})));
    router.patch('/returns/:id/drop', limiters.sensitiveActionRateLimiter, send('Return dropped at the store', (req) => returns.drop(me(req), req.params.id)));
    return router;
};
