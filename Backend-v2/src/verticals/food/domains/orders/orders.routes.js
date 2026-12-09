import express from 'express';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { sendResponse } from '../../../../platform/http/response.js';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { fromPaise } from '../../../../core/ledger/ledger.js';
import { idempotency } from '../../../../core/idempotency/idempotency.js';
import { ACTORS } from '../../../../engines/commerce/orders/orderStatus.js';
import { validatePlaceOrderDto, validateVerifyPaymentDto, validateObjectId } from './orders.validators.js';
import { toCustomerOrder } from './customerOrders.service.js';

/** The customer's order endpoints, mounted at /v1/food/orders behind sign-in as a USER. */
export const createCustomerOrdersRouter = ({ limiters, lifecycle, customerOrders }) => {
    const router = express.Router();

    // Placing is idempotent: the same Idempotency-Key replays; with no key, the same body from the same customer within
    // 10 s is one request (the shipped app sends no key, and a double tap used to place two orders).
    router.post('/', limiters.sensitiveActionRateLimiter, idempotency({ implicitWindowMs: 10_000 }), asyncHandler(async (req, res) => {
        const dto = validatePlaceOrderDto(req.body);
        const { order, razorpay } = await lifecycle.createOrder(req.user.userId, dto);
        return sendResponse(res, 201, 'Order placed', { order: toCustomerOrder(order), razorpay });
    }));

    router.post('/verify-payment', limiters.sensitiveActionRateLimiter, asyncHandler(async (req, res) => {
        const r = await lifecycle.verifyPayment(req.user.userId, validateVerifyPaymentDto(req.body));
        return sendResponse(res, 200, 'Payment verified', { order: toCustomerOrder(r.order), payment: r.payment });
    }));

    router.get('/', asyncHandler(async (req, res) => sendResponse(res, 200, 'Orders fetched', await customerOrders.list(req.user.userId, req.query))));

    router.get('/:id', asyncHandler(async (req, res) => {
        validateObjectId(req.params.id);
        return sendResponse(res, 200, 'Order fetched', { order: await customerOrders.detail(req.user.userId, req.params.id) });
    }));

    // The tracking map's polyline and the rider's position (origin). ?target=restaurant|customer overrides the leg.
    router.get('/:id/route', asyncHandler(async (req, res) => {
        validateObjectId(req.params.id);
        const target = ['restaurant', 'customer'].includes(req.query.target) ? req.query.target : undefined;
        return sendResponse(res, 200, 'Route', await customerOrders.route(req.user.userId, req.params.id, { target }));
    }));

    // What was paid for this order and any refund.
    router.get('/:id/payments', asyncHandler(async (req, res) => {
        validateObjectId(req.params.id);
        return sendResponse(res, 200, 'Payment history', await customerOrders.payments(req.user.userId, req.params.id));
    }));

    // What cancelling would cost right now (fee, what the restaurant keeps, the refund and where it goes). Show it BEFORE the
    // customer confirms; the same figures come back in the order detail as `cancellation`.
    router.get('/:id/cancel-quote', asyncHandler(async (req, res) => {
        validateObjectId(req.params.id);
        return sendResponse(res, 200, 'Cancellation quote', { quote: await customerOrders.cancelQuote(req.user.userId, req.params.id) });
    }));

    router.patch('/:id/cancel', limiters.sensitiveActionRateLimiter, asyncHandler(async (req, res) => {
        validateObjectId(req.params.id);
        const reason = typeof req.body?.reason === 'string' ? req.body.reason.slice(0, 500) : '';
        const r = await lifecycle.cancelOrder(req.params.id, { role: ACTORS.USER, id: req.user.userId, reason: reason || 'Cancelled by customer', scope: { userId: req.user.userId } });
        return sendResponse(res, 200, r.changed ? 'Order cancelled' : 'Order already cancelled', {
            order: toCustomerOrder(r.order),
            refund: r.refund ? { amount: r.refund.refunded, status: r.refund.status } : null,
            charges: r.cancellation ? {
                fee: fromPaise(r.cancellation.feePaise), restaurantCompensation: fromPaise(r.cancellation.restaurantCompensationPaise),
                deliveryFeeKept: fromPaise(r.cancellation.deliveryRetainedPaise), refund: fromPaise(r.cancellation.refundPaise),
                refundDestination: r.cancellation.destination, policyVersion: r.cancellation.policyVersion ?? 0,
            } : null,
        });
    }));

    router.patch('/:id/instructions', asyncHandler(async (req, res) => {
        validateObjectId(req.params.id);
        if (req.body?.instructions === undefined) throw ApiError.badRequest('instructions required');
        return sendResponse(res, 200, 'Instructions updated', { order: await customerOrders.updateInstructions(req.user.userId, req.params.id, req.body.instructions) });
    }));

    router.patch('/:id/ratings', asyncHandler(async (req, res) => {
        validateObjectId(req.params.id);
        return sendResponse(res, 200, 'Ratings saved', { order: await customerOrders.submitRatings(req.user.userId, req.params.id, req.body) });
    }));

    return router;
};

/** Razorpay's webhook: no sign-in, authenticated by the signature over the raw bytes. */
export const createPaymentWebhookRouter = ({ lifecycle }) => {
    const router = express.Router();
    router.post('/', asyncHandler(async (req, res) => {
        const signature = req.headers['x-razorpay-signature'];
        if (!req.rawBody) throw ApiError.badRequest('Empty webhook');
        await lifecycle.handleWebhook(req.rawBody, Array.isArray(signature) ? signature[0] : signature, { eventId: req.headers['x-razorpay-event-id'] });
        return res.status(200).json({ success: true });
    }));
    return router;
};

/** The restaurant's order endpoints, mounted at /v1/food/restaurant/orders behind sign-in as a RESTAURANT. */
export const createRestaurantOrdersRouter = ({ limiters, restaurantOrders }) => {
    const router = express.Router();
    router.get('/', asyncHandler(async (req, res) => sendResponse(res, 200, 'Orders fetched', await restaurantOrders.list(req.user.userId, req.query))));
    router.get('/:id', asyncHandler(async (req, res) => {
        validateObjectId(req.params.id);
        return sendResponse(res, 200, 'Order fetched', { order: await restaurantOrders.get(req.user.userId, req.params.id) });
    }));
    router.patch('/:id/status', limiters.sensitiveActionRateLimiter, asyncHandler(async (req, res) => {
        validateObjectId(req.params.id);
        const orderStatus = typeof req.body?.orderStatus === 'string' ? req.body.orderStatus : '';
        const note = typeof req.body?.note === 'string' ? req.body.note : (typeof req.body?.reason === 'string' ? req.body.reason : '');
        const r = await restaurantOrders.setStatus(req.user.userId, req.params.id, { orderStatus, note });
        return sendResponse(res, 200, 'Order updated', { order: r.order });
    }));
    router.get('/:id/pickup-code', limiters.sensitiveActionRateLimiter, asyncHandler(async (req, res) => {
        validateObjectId(req.params.id);
        return sendResponse(res, 200, 'Pickup code', await restaurantOrders.pickupCode(req.user.userId, req.params.id));
    }));
    router.post('/:id/resend-notification', limiters.sensitiveActionRateLimiter, asyncHandler(async (req, res) => {
        validateObjectId(req.params.id);
        const r = await restaurantOrders.resendNotification(req.user.userId, req.params.id);
        return sendResponse(res, 200, r.notifiedCount ? `Notification sent to ${r.notifiedCount} delivery partners` : 'No delivery partner is free nearby right now; we will keep trying', r);
    }));
    return router;
};
