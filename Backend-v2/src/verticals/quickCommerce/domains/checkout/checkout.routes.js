import express from 'express';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { sendResponse } from '../../../../platform/http/response.js';
import { quoteService } from './quote.service.js';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { openingStatus, closedMessage, pauseStatus, pausedMessage } from '../../../../core/hours/openingHours.js';
import { QCSeller } from '../restaurants/restaurant.model.js';
import { validateCalculateOrderDto } from './checkout.validators.js';

/**
 * The customer's checkout: price the cart, place the order, pay. Mounted at /v1/qc/orders behind
 * authenticate + requireRoles('USER').
 *
 * /calculate is a READ, but it prices an arbitrary coupon code, which makes it a coupon-code oracle worth
 * brute-forcing. It is therefore rate limited (per user), though not made idempotent.
 */
const assertStoreOpen = async (restaurantId) => {
    if (!restaurantId) return;
    const r = await QCSeller.findById(restaurantId).select('isAcceptingOrders status openingTime closingTime openDays outletTimings pausedUntil timezone holidays').lean();
    if (!r) return; // the pricing below reports an unknown store in its own words
    if (r.isAcceptingOrders === false) throw ApiError.badRequest('This store is not accepting orders right now', { code: 'RESTAURANT_CLOSED' });
    const brk = pauseStatus(r);
    if (brk.paused) throw ApiError.badRequest(pausedMessage(brk, 'store'), { code: 'RESTAURANT_PAUSED' });
    const hours = openingStatus(r);
    if (!hours.open) throw ApiError.badRequest(closedMessage(hours, 'store'), { code: 'RESTAURANT_CLOSED' });
};

export const createCheckoutRouter = ({ limiters, service = quoteService, checkOpen = assertStoreOpen } = {}) => {
    const router = express.Router();

    router.post('/calculate', limiters.sensitiveActionRateLimiter, asyncHandler(async (req, res) => {
        const dto = validateCalculateOrderDto(req.body);
        // tell the customer at the cart, not only at Place order, that the store cannot take this order right now
        if (checkOpen) await checkOpen(dto.restaurantId);
        return sendResponse(res, 200, 'Pricing calculated', await service.calculateOrderPricing(req.user.userId, dto));
    }));

    return router;
};
