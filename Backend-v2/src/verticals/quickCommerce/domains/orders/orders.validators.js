import mongoose from 'mongoose';
import { z } from 'zod';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { validateCalculateOrderDto } from '../checkout/checkout.validators.js';

/**
 * Input rules for placing and paying for an order. The cart part (items, address, coupon, tip) is the same shape as the
 * quote's and is validated by it; this adds what only placing needs. A `pricing` block from the app is accepted only
 * so the server can notice the customer is looking at a stale total; it is never used to price.
 */
const isObjectId = (v) => mongoose.Types.ObjectId.isValid(String(v)) && String(v).length === 24;
const MAX_SCHEDULE_AHEAD_MS = 7 * 24 * 3600 * 1000;

const placeExtras = z.object({
    paymentMethod: z.string({ required_error: 'Payment method required' }).trim().toLowerCase(),
    note: z.string().max(500).optional(),
    sendCutlery: z.boolean().optional(),
    customerName: z.string().max(120).optional(),
    customerPhone: z.string().max(20).optional(),
    deliveryInstructions: z.array(z.string().max(200)).max(10).optional(),
    scheduledAt: z.string().datetime({ offset: true }).optional(),
    pricing: z.object({ total: z.number().optional() }).passthrough().optional(),
}).passthrough();

const message = (error) => {
    const i = error?.issues?.[0];
    return i ? `${i.path.join('.') || 'request'}: ${i.message}` : 'Validation failed';
};

export const validatePlaceOrderDto = (body) => {
    const safe = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    const base = validateCalculateOrderDto(safe);
    if (!isObjectId(base.restaurantId)) throw ApiError.badRequest('Restaurant not found');
    const extras = placeExtras.safeParse(safe);
    if (!extras.success) throw ApiError.badRequest(message(extras.error));
    const e = extras.data;
    if (e.scheduledAt) {
        const t = Date.parse(e.scheduledAt);
        if (!(t > Date.now() + 10 * 60 * 1000)) throw ApiError.badRequest('Schedule the order at least 10 minutes ahead');
        if (t > Date.now() + MAX_SCHEDULE_AHEAD_MS) throw ApiError.badRequest('Orders can be scheduled up to 7 days ahead');
    }
    const couponCode = base.couponCode || (typeof safe.pricing?.couponCode === 'string' ? safe.pricing.couponCode.slice(0, 60) : undefined);
    return {
        ...base, couponCode,
        paymentMethod: e.paymentMethod, note: e.note, sendCutlery: e.sendCutlery,
        customerName: e.customerName, customerPhone: e.customerPhone,
        deliveryInstructions: e.deliveryInstructions, scheduledAt: e.scheduledAt,
        pricing: e.pricing ? { total: e.pricing.total } : undefined,
    };
};

const verifySchema = z.object({
    orderId: z.string().refine(isObjectId, 'Invalid order id'),
    razorpayOrderId: z.string().min(1).max(100),
    razorpayPaymentId: z.string().min(1).max(100),
    razorpaySignature: z.string().min(1).max(200),
});
export const validateVerifyPaymentDto = (body) => {
    const r = verifySchema.safeParse(body && typeof body === 'object' ? body : {});
    if (!r.success) throw ApiError.badRequest(message(r.error));
    return r.data;
};

export const validateObjectId = (value, what = 'order') => {
    if (!isObjectId(value)) throw ApiError.notFound(`${what[0].toUpperCase()}${what.slice(1)} not found`);
    return String(value);
};
