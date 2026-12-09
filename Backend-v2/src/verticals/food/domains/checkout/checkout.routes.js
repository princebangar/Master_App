import express from 'express';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { sendResponse } from '../../../../platform/http/response.js';
import { quoteService } from './quote.service.js';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { openingStatus, closedMessage, pauseStatus, pausedMessage } from '../../../../core/hours/openingHours.js';
import { FoodRestaurant } from '../restaurants/restaurant.model.js';
import { validateCalculateOrderDto } from './checkout.validators.js';

/**
 * The customer's checkout: price the cart, place the order, pay. Mounted at /v1/food/orders behind
 * authenticate + requireRoles('USER').
 *
 * /calculate is a READ, but it prices an arbitrary coupon code, which makes it a coupon-code oracle worth
 * brute-forcing. It is therefore rate limited (per user), though not made idempotent.
 */
const assertRestaurantOpen = async restaurantId => {
    if (!restaurantId) return;
    const r = await FoodRestaurant.findById(restaurantId).select('isAcceptingOrders status openingTime closingTime openDays outletTimings pausedUntil timezone holidays').lean();
    if (!r) return; // the pricing below reports an unknown restaurant in its own words
    if (r.isAcceptingOrders === false) throw ApiError.badRequest('This restaurant is not accepting orders right now', { code: 'RESTAURANT_CLOSED' });
    const brk = pauseStatus(r);
    if (brk.paused) throw ApiError.badRequest(pausedMessage(brk), { code: 'RESTAURANT_PAUSED', backAt: brk.backAt });
    const hours = openingStatus(r);
    if (!hours.open) throw ApiError.badRequest(closedMessage(hours), { code: 'RESTAURANT_CLOSED', opensAt: hours.opensAt });
};

export const createCheckoutRouter = ({ limiters, service = quoteService, checkOpen = assertRestaurantOpen } = {}) => {
    const router = express.Router();

    router.post('/calculate', limiters.sensitiveActionRateLimiter, asyncHandler(async (req, res) => {
        const dto = validateCalculateOrderDto(req.body);
        // Tell the customer at the cart, not only at "Place order", that the restaurant cannot take this order right now.
        if (checkOpen) await checkOpen(dto.restaurantId);
        return sendResponse(res, 200, 'Pricing calculated', await service.calculateOrderPricing(req.user.userId, dto));
    }));

    return router;
};
