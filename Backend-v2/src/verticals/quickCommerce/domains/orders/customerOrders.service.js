import mongoose from 'mongoose';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { QCOrder } from './order.model.js';
import { QCItem } from '../menu/food.model.js';
import { ORDER_STATUS, customerStage, isTerminal } from '../../../../engines/commerce/orders/orderStatus.js';
import { QCDeliveryPartner } from '../delivery/deliveryPartner.model.js';
import { normalizeStored } from '../../../../core/settings/cancellationPolicy.js';
import { fromPaise } from '../../../../core/ledger/ledger.js';
import { evaluateCancellation, toCancelQuote } from './refundPolicy.js';
import { createOrderRoute } from './orderRoute.js';
import { QCSeller } from '../restaurants/restaurant.model.js';
import { addRating } from '../../../../core/ratings/runningAverage.js';

/**
 * The customer's own orders: list, detail with live tracking, delivery instructions, ratings. Every query is scoped to
 * the signed-in customer; someone else's order is "not found", never "forbidden", so ids cannot be probed.
 */
const oid = (v) => new mongoose.Types.ObjectId(String(v));
const RESTAURANT_FIELDS = 'restaurantName profileImage coverImage location addressLine1 area city ownerPhone';
const NOT_PICKED_UP = [ORDER_STATUS.PENDING_PAYMENT, ORDER_STATUS.CREATED, ORDER_STATUS.CONFIRMED, ORDER_STATUS.PREPARING, ORDER_STATUS.READY_FOR_PICKUP, ORDER_STATUS.REACHED_PICKUP];

/** An order placed before lines kept their photo has none; fill those from the item's current menu photo so the order screens never show an empty tile. */
const fillItemImages = async (Item, orders) => {
    const ids = new Set();
    for (const o of orders) for (const i of o.items || []) if (!i.image && i.itemId) ids.add(String(i.itemId));
    if (!ids.size) return;
    const rows = await Item.find({ _id: { $in: [...ids].filter((x) => mongoose.Types.ObjectId.isValid(x)) } }).select('image images').lean();
    const byId = new Map(rows.map((r) => [String(r._id), r.image || r.images?.[0] || '']));
    for (const o of orders) for (const i of o.items || []) if (!i.image && i.itemId) i.image = byId.get(String(i.itemId)) || '';
};

/** What the customer's apps read. The handover code only goes out while the order is live. */
export const toCustomerOrder = (o, { rider = null } = {}) => {
    const { deliveryOtp, dispatch, cancellationPolicy, cancellationResult, ...rest } = o;
    const out = {
        ...rest,
        id: String(o._id),
        status: customerStage(o.orderStatus),
        customerStage: customerStage(o.orderStatus),
        address: o.deliveryAddress,
        dispatch: dispatch ? { status: dispatch.status, deliveryPartnerId: dispatch.deliveryPartnerId ?? null, acceptedAt: dispatch.acceptedAt ?? null } : undefined,
        deliveredAt: o.deliveryState?.deliveredAt ?? null,
        cancellationPolicyVersion: cancellationPolicy?.version ?? 0,
    };
    // What a finished cancellation cost, in rupees (the stored record is integer paise).
    if (cancellationResult) {
        out.cancellationCharges = {
            fee: fromPaise(cancellationResult.feePaise), restaurantCompensation: fromPaise(cancellationResult.restaurantCompensationPaise),
            deliveryFeeKept: fromPaise(cancellationResult.deliveryRetainedPaise), refund: fromPaise(cancellationResult.refundPaise),
            refundDestination: cancellationResult.destination, policyVersion: cancellationResult.policyVersion ?? 0,
        };
    }
    if (dispatch?.deliveryPartnerId && dispatch.status === 'accepted') {
        out.deliveryPartnerId = String(dispatch.deliveryPartnerId);
        out.deliveryPartnerName = rider?.name || '';
        out.deliveryPartnerPhone = rider?.phone || '';
    }
    if (deliveryOtp && !isTerminal(o.orderStatus)) out.deliveryOtp = deliveryOtp;
    return out;
};

export const createCustomerOrders = ({ Order = QCOrder, Item = QCItem, Partner = QCDeliveryPartner, Store = QCSeller, now = () => new Date(), routes = createOrderRoute() } = {}) => {
    const ownerFilter = (userId, orderId) => {
        if (!mongoose.Types.ObjectId.isValid(String(orderId ?? ''))) throw ApiError.notFound('Order not found');
        return { _id: oid(orderId), userId: oid(userId) };
    };

    const list = async (userId, { page = 1, limit = 20 } = {}) => {
        const p = Math.max(1, Math.floor(Number(page)) || 1);
        const l = Math.min(100, Math.max(1, Math.floor(Number(limit)) || 20));
        // An online checkout the customer never paid is not an order they placed.
        const filter = { userId: oid(userId), orderStatus: { $ne: ORDER_STATUS.PENDING_PAYMENT } };
        // ...and neither is a checkout the system gave up on before any money moved.
        filter.$nor = [{ cancelledBy: 'system', 'payment.status': { $in: ['created', 'failed'] } }];
        const [rows, total] = await Promise.all([
            Order.find(filter).sort({ createdAt: -1 }).skip((p - 1) * l).limit(l).populate('restaurantId', RESTAURANT_FIELDS).lean(),
            Order.countDocuments(filter),
        ]);
        await fillItemImages(Item, rows);
        return { data: rows.map((o) => toCustomerOrder(o)), meta: { total, page: p, limit: l, totalPages: Math.max(1, Math.ceil(total / l)) } };
    };

    const detail = async (userId, orderId) => {
        const o = await Order.findOne(ownerFilter(userId, orderId)).select('+deliveryOtp').populate('restaurantId', RESTAURANT_FIELDS).lean();
        if (!o) throw ApiError.notFound('Order not found');
        await fillItemImages(Item, [o]);
        const riderId = o.dispatch?.status === 'accepted' ? o.dispatch.deliveryPartnerId : null;
        const rider = riderId ? await Partner.findById(riderId).select('name phone').lean() : null;
        const order = toCustomerOrder(o, { rider });
        order.cancellation = quoteFor(o);
        return order;
    };

    /** What cancelling would cost RIGHT NOW, judged by the policy the order was placed under. Terminal orders cannot be cancelled. */
    const quoteFor = (o) => {
        const version = o.cancellationPolicy?.version ?? 0;
        if (isTerminal(o.orderStatus)) {
            return { ...toCancelQuote(evaluateCancellation({ order: { ...o, orderStatus: ORDER_STATUS.DELIVERED }, role: 'USER', now: now() }), { policyVersion: version }), allowed: false, code: 'NOT_CANCELLABLE', message: 'This order can no longer be cancelled.' };
        }
        const ev = evaluateCancellation({ order: o, role: 'USER', policy: normalizeStored(o.cancellationPolicy?.policy), now: now() });
        return toCancelQuote(ev, { policyVersion: version });
    };

    const cancelQuote = async (userId, orderId) => {
        const o = await Order.findOne(ownerFilter(userId, orderId)).lean();
        if (!o) throw ApiError.notFound('Order not found');
        return quoteFor(o);
    };

    const updateInstructions = async (userId, orderId, instructions) => {
        const list_ = (Array.isArray(instructions) ? instructions : [instructions]).map((s) => String(s ?? '').trim()).filter(Boolean).map((s) => s.slice(0, 200)).slice(0, 10);
        const r = await Order.findOneAndUpdate(
            { ...ownerFilter(userId, orderId), orderStatus: { $in: NOT_PICKED_UP } },
            { $set: { deliveryInstructions: list_ } },
            { new: true },
        ).lean();
        if (!r) {
            if (!(await Order.exists(ownerFilter(userId, orderId)))) throw ApiError.notFound('Order not found');
            throw ApiError.conflict('Instructions can no longer be changed for this order.', { code: 'ORDER_NOT_EDITABLE' });
        }
        return toCustomerOrder(r);
    };

    /** One rating per party per order, after delivery. A second attempt is refused, not overwritten. */
    const submitRatings = async (userId, orderId, body = {}) => {
        const num = (v) => (Number.isInteger(Number(v)) && Number(v) >= 1 && Number(v) <= 5 ? Number(v) : null);
        const rr = num(body.restaurantRating);
        const dr = body.deliveryPartnerRating == null ? null : num(body.deliveryPartnerRating);
        if (rr === null) throw ApiError.badRequest('A restaurant rating from 1 to 5 is required');
        if (body.deliveryPartnerRating != null && dr === null) throw ApiError.badRequest('Delivery rating must be from 1 to 5');
        const base = { ...ownerFilter(userId, orderId), orderStatus: ORDER_STATUS.DELIVERED, 'ratings.restaurant': { $exists: false } };
        const set = { 'ratings.restaurant': { rating: rr, comment: String(body.restaurantComment || '').slice(0, 500), ratedAt: new Date() } };
        if (dr !== null) set['ratings.deliveryPartner'] = { rating: dr, comment: String(body.deliveryPartnerComment || '').slice(0, 500), ratedAt: new Date() };
        const r = await Order.findOneAndUpdate(base, { $set: set }, { new: true }).lean();
        if (!r) {
            const o = await Order.findOne(ownerFilter(userId, orderId)).select('orderStatus').lean();
            if (!o) throw ApiError.notFound('Order not found');
            if (o.orderStatus !== ORDER_STATUS.DELIVERED) throw ApiError.conflict('You can rate an order once it is delivered.', { code: 'NOT_DELIVERED' });
            throw ApiError.conflict('You have already rated this order.', { code: 'ALREADY_RATED' });
        }
        await addRating(Store, r.restaurantId, rr);
        if (dr !== null) await addRating(Partner, r.dispatch?.deliveryPartnerId, dr);
        return toCustomerOrder(r);
    };

    /**
     * The tracking map's route: from the rider's last ping to where the rider is heading. Only while a rider has accepted
     * and the order is live; afterwards (or before) there is no rider position to share, so origin is null.
     */
    const route = async (userId, orderId, { target } = {}) => {
        const o = await Order.findOne(ownerFilter(userId, orderId)).select('orderStatus deliveryState deliveryAddress dispatch lastRiderLocation lastRiderLocationAt restaurantId').populate('restaurantId', 'restaurantName location').lean();
        if (!o) throw ApiError.notFound('Order not found');
        const riderId = o.dispatch?.status === 'accepted' && !isTerminal(o.orderStatus) ? o.dispatch.deliveryPartnerId : null;
        let origin = null;
        if (riderId) {
            origin = routes.pointOf(o.lastRiderLocation);
            if (!origin) origin = routes.pointOf((await Partner.findById(riderId).select('location').lean())?.location);
        }
        // No rider yet: still draw the road from the restaurant to the customer so the map shows the trip. `preview` tells the app this is
        // the planned road, not a rider's position or an arrival time (origin stays null).
        if (!origin && !isTerminal(o.orderStatus)) {
            const store = routes.pointOf(o.restaurantId?.location);
            if (store) {
                const planned = await routes.routeFor({ order: o, origin: store, target: 'customer' });
                return { ...planned, origin: null, durationMins: null, preview: true };
            }
        }
        const planned = await routes.routeFor({ order: o, origin, target });
        // how old the rider's position is, so the map can say so instead of showing an old place as live
        const at = origin && o.lastRiderLocationAt ? new Date(o.lastRiderLocationAt) : null;
        return { ...planned, riderUpdatedAt: at, riderAgeSeconds: at ? Math.max(0, Math.round((Date.now() - at.getTime()) / 1000)) : null };
    };

    /**
     * What was paid for the order and what came back: the order's own payment record (the ledger keeps the money
     * movements; this is the customer's view). Newest first.
     */
    const payments = async (userId, orderId) => {
        const o = await Order.findOne(ownerFilter(userId, orderId)).select('order_id payment pricing createdAt updatedAt statusHistory').lean();
        if (!o) throw ApiError.notFound('Order not found');
        const p = o.payment || {};
        const rows = [];
        if (p.method) {
            rows.push({
                kind: 'payment', method: p.method, status: p.status, amount: Number(p.amountDue ?? o.pricing?.total) || 0, currency: 'INR',
                razorpayOrderId: p.razorpay?.orderId || '', razorpayPaymentId: p.razorpay?.paymentId || '', at: o.createdAt,
            });
        }
        if (p.refund && p.refund.status && p.refund.status !== 'none') {
            rows.unshift({ kind: 'refund', method: p.method, status: p.refund.status, amount: Number(p.refund.amount) || 0, currency: 'INR', refundId: p.refund.refundId || '', at: p.refund.processedAt || o.updatedAt });
        }
        return { orderId: o.order_id, orderMongoId: String(o._id), payments: rows };
    };

    return { list, detail, cancelQuote, updateInstructions, submitRatings, route, payments };
};
