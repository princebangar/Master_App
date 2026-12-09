import express from 'express';
import { asyncHandler } from '../../platform/http/asyncHandler.js';
import { sendResponse } from '../../platform/http/response.js';
import { ApiError } from '../../platform/errors/ApiError.js';
import { readPass } from '../notifications/offerPass.js';

/**
 * POST /offers/refuse { pass }: refuse a delivery offer from the rider app's floating request card while the app is closed. No sign-in: the signed
 * pass of the offer push is the proof. It only ever declines an offer; an order the rider already accepted is never handed back by this.
 */
export const createOrderRefuseRouter = ({ limiters, dispatch, scope }) => {
    const r = express.Router();
    r.post('/offers/refuse', limiters?.apiRateLimiter || ((_q, _s, n) => n()), asyncHandler(async (req, res) => {
        const pass = typeof req.body?.pass === 'string' && req.body.pass.length <= 600 ? readPass(scope, req.body.pass) : null;
        if (!pass) throw ApiError.badRequest('This request is no longer valid.');
        return sendResponse(res, 200, 'Order declined', await dispatch.declineOffer(pass.who, pass.id));
    }));
    return r;
};
