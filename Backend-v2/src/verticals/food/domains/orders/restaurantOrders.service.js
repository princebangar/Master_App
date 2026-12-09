import { markedReady } from '../../../../core/orders/pickupVerification.js';
import mongoose from 'mongoose';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { logger } from '../../../../platform/logger/logger.js';
import { FoodOrder } from '../../../../engines/commerce/orders/order.model.js';
import { ACTORS, ORDER_STATUS } from '../../../../engines/commerce/orders/orderStatus.js';
import { transitionOrder } from '../../../../engines/commerce/orders/transition.js';
import { currentCodeFor } from '../../../../core/orders/pickupVerification.js';
import { FoodRestaurant } from '../restaurants/restaurant.model.js';
import { FoodDeliveryPartner } from '../delivery/deliveryPartner.model.js';
import { computeSplit } from './settlement.service.js';
import { round2 } from '../../../../core/pricing/money.js';

/**
 * What a restaurant does with its orders: see the ones to cook, accept, start, mark ready, or reject.
 * Everything is scoped to the signed-in restaurant (someone else's order is "not found") and every status
 * change is `transitionOrder`, so double taps and two staff members on two tablets are safe.
 *
 * The restaurant app sends "preparing" to ACCEPT a new order, so a new (`created`) order asked to become
 * `preparing` is confirmed first and then started, as two recorded steps. A rejection is a cancellation that
 * refunds the customer in full and frees the coupon.
 */
const oid = (v) => new mongoose.Types.ObjectId(String(v));
const KITCHEN = [ORDER_STATUS.CONFIRMED, ORDER_STATUS.PREPARING, ORDER_STATUS.READY_FOR_PICKUP];

/** The restaurant never needs the customer's phone number; the rider has it. */
const toRestaurantOrder = (o) => {
    const { customerPhone, deliveryOtp, ...rest } = o;
    const addr = rest.deliveryAddress ? { ...rest.deliveryAddress } : rest.deliveryAddress;
    if (addr) delete addr.phone;
    // kitchenReady: false while the rider waits at the counter and the kitchen has not tapped Ready yet, so the app keeps the
    // Ready button on (with the "direct" pickup method the rider cannot collect until it is tapped).
    const kitchenReady = o.orderStatus === 'reached_pickup' ? markedReady(o) : undefined;
    // What the restaurant is paid for this order, by the same split the settlement credits (food + GST + own packaging - own
    // discount - commission): the app used to show subtotal - commission only, so "Your earning" was short by the GST.
    const restaurantEarning = Math.max(0, round2(computeSplit(o, 0).restaurant - (Number(o.pricing?.restaurantCommission) || 0)));
    return { ...rest, id: String(o._id), deliveryAddress: addr, address: addr, restaurantEarning, ...(kitchenReady === undefined ? {} : { kitchenReady }) };
};

/** The rider who will collect an order: just what the kitchen needs to hand the food to the right person. Never the rider's documents or earnings. */
const attachRiders = async (rows) => {
    const ids = [...new Set(rows.map((o) => o.dispatch?.deliveryPartnerId).filter(Boolean).map(String))];
    if (!ids.length) return rows;
    const riders = await FoodDeliveryPartner.find({ _id: { $in: ids.map((i) => new mongoose.Types.ObjectId(i)) } }).select('name phone vehicleType vehicleBrand vehicleNumber').lean();
    const byId = new Map(riders.map((r) => [String(r._id), r]));
    return rows.map((o) => {
        const r = byId.get(String(o.dispatch?.deliveryPartnerId || ''));
        return r ? { ...o, rider: { name: r.name || '', phone: r.phone || '', vehicle: [r.vehicleBrand, r.vehicleNumber].filter(Boolean).join(' ') || r.vehicleType || '' } } : o;
    });
};

export const createRestaurantOrders = ({ Order = FoodOrder, Restaurant = FoodRestaurant, lifecycle, dispatch = null, now = () => new Date() } = {}) => {
    const scopeOf = (restaurantId) => ({ restaurantId: oid(restaurantId) });
    const actor = (restaurantId) => ({ role: ACTORS.RESTAURANT, id: String(restaurantId) });

    /**
     * The outlets a LISTING covers. By default just the signed-in one. `outlet=all` is every outlet on the owner's phone and `outlet=<id>` one of
     * them, so an owner can watch all their kitchens in one list. This is for LOOKING: accepting, preparing and the rest are only ever done on
     * the signed-in outlet's own orders (see the `canAct` flag on each row), because every action is scoped to the token.
     */
    const outletsFor = async (restaurantId, outlet) => {
        if (!outlet) return { ids: [oid(restaurantId)], names: null };
        const me = await Restaurant.findOne({ _id: oid(restaurantId), deletedAt: null }).select('ownerPhoneLast10 restaurantName').lean();
        if (!me) throw ApiError.notFound('Restaurant not found');
        const peers = me.ownerPhoneLast10 ? await Restaurant.find({ ownerPhoneLast10: me.ownerPhoneLast10, deletedAt: null }).select('restaurantName').lean() : [me];
        const picked = outlet === 'all' ? peers : peers.filter((x) => String(x._id) === String(outlet));
        if (!picked.length) throw ApiError.forbidden('That outlet is not on your account');
        return { ids: picked.map((x) => x._id), names: new Map(picked.map((x) => [String(x._id), x.restaurantName])) };
    };

    const list = async (restaurantId, { status, page = 1, limit = 50, outlet } = {}) => {
        const p = Math.max(1, Math.floor(Number(page)) || 1);
        const l = Math.min(200, Math.max(1, Math.floor(Number(limit)) || 50));
        const { ids, names } = await outletsFor(restaurantId, typeof outlet === 'string' && outlet ? outlet : null);
        // An online order still waiting for payment is not the restaurant's yet.
        const filter = { restaurantId: ids.length === 1 ? ids[0] : { $in: ids }, orderStatus: { $ne: ORDER_STATUS.PENDING_PAYMENT } };
        if (status && typeof status === 'string') {
            const wanted = status.split(',').map((s) => s.trim()).filter((s) => Object.values(ORDER_STATUS).includes(s) && s !== ORDER_STATUS.PENDING_PAYMENT);
            if (wanted.length) filter.orderStatus = { $in: wanted };
        }
        const [rows, total] = await Promise.all([
            Order.find(filter).sort({ createdAt: -1 }).skip((p - 1) * l).limit(l).lean(),
            Order.countDocuments(filter),
        ]);
        const list = (await attachRiders(rows)).map((o) => ({ ...toRestaurantOrder(o), ...(names ? { outletId: String(o.restaurantId), outletName: names.get(String(o.restaurantId)) || '', canAct: String(o.restaurantId) === String(restaurantId) } : {}) }));
        const meta = { total, page: p, limit: l, totalPages: Math.max(1, Math.ceil(total / l)) };
        // `orders` + `pagination` is what the restaurant panel's pages read (Orders, Analytics, Feedback); `data` + `meta` stay.
        return { data: list, meta, orders: list, pagination: meta };
    };

    const get = async (restaurantId, orderId) => {
        if (!mongoose.Types.ObjectId.isValid(String(orderId ?? ''))) throw ApiError.notFound('Order not found');
        const o = await Order.findOne({ _id: oid(orderId), ...scopeOf(restaurantId), orderStatus: { $ne: ORDER_STATUS.PENDING_PAYMENT } }).lean();
        if (!o) throw ApiError.notFound('Order not found');
        return toRestaurantOrder((await attachRiders([o]))[0]);
    };

    const offerToRiders = async (orderId) => {
        try { await dispatch?.dispatchOrder(orderId); } catch (err) { logger.error(`dispatch of ${orderId} failed: ${err.message}`); }
    };

    const setStatus = async (restaurantId, orderId, { orderStatus, note = '' } = {}) => {
        const to = String(orderStatus || '').toLowerCase();
        const scope = scopeOf(restaurantId);
        let result;

        if (to === ORDER_STATUS.CANCELLED_BY_RESTAURANT) {
            // Rejection: refund, release the coupon, free the rider.
            const cancelled = await lifecycle.cancelOrder(orderId, { role: ACTORS.RESTAURANT, id: restaurantId, reason: note || 'Rejected by restaurant', scope });
            return { order: toRestaurantOrder(cancelled.order), changed: cancelled.changed };
        }
        if (![ORDER_STATUS.CONFIRMED, ORDER_STATUS.PREPARING, ORDER_STATUS.READY_FOR_PICKUP].includes(to)) {
            throw ApiError.badRequest(`A restaurant cannot set an order to '${to || 'that status'}'.`);
        }

        // "preparing" on a brand-new order is accept-and-start.
        if (to === ORDER_STATUS.PREPARING) {
            const cur = await Order.findOne({ _id: oid(orderId), ...scope }).select('orderStatus').lean();
            if (!cur) throw ApiError.notFound('Order not found');
            if (cur.orderStatus === ORDER_STATUS.CREATED) {
                await transitionOrder(Order, { orderId, to: ORDER_STATUS.CONFIRMED, actor: actor(restaurantId), scope, note: note || 'accepted' });
            }
        }
        if (to === ORDER_STATUS.READY_FOR_PICKUP) {
            // A rider can reach the restaurant before the food is packed. The order is then already past "ready for pickup", so the
            // kitchen's "ready" tap is not an error: it changes nothing and succeeds (the rider is waiting and can collect it).
            // The tap is still recorded: with the "direct" pickup method it is what lets the rider confirm the pickup.
            const early = await Order.findOneAndUpdate(
                { _id: oid(orderId), ...scope, orderStatus: ORDER_STATUS.REACHED_PICKUP },
                [{ $set: { 'deliveryState.kitchenReadyAt': { $ifNull: ['$deliveryState.kitchenReadyAt', '$$NOW'] } } }],
                { new: true },
            ).lean();
            if (early) return { order: toRestaurantOrder(early), changed: false };
        }
        result = await transitionOrder(Order, { orderId, to, actor: actor(restaurantId), scope, note });
        if (KITCHEN.includes(to)) await offerToRiders(result.order._id);
        return { order: toRestaurantOrder(result.order), changed: result.changed };
    };

    /**
     * POST /orders/:id/resend-notification: "no rider yet, ask again". Own order only (else 404), kitchen states only, and
     * never once a rider holds it or while an admin's manual pick is still inside its answer window (409). Riders whose
     * offer timed out or is still pending are asked again; riders who explicitly said no are not. A 30 s cooldown per order
     * (on the existing dispatch.dispatchingAt stamp) stops a tablet hammering riders; the claim is one conditional update,
     * so two taps cannot both reset the round. Answers with how many riders were notified.
     */
    const RESEND_COOLDOWN_MS = 30_000;
    const resendNotification = async (restaurantId, orderId) => {
        if (!mongoose.Types.ObjectId.isValid(String(orderId ?? ''))) throw ApiError.notFound('Order not found');
        const o = await Order.findOne({ _id: oid(orderId), ...scopeOf(restaurantId), orderStatus: { $ne: ORDER_STATUS.PENDING_PAYMENT } }).select('orderStatus dispatch').lean();
        if (!o) throw ApiError.notFound('Order not found');
        if (!KITCHEN.includes(o.orderStatus)) throw ApiError.conflict(`Cannot resend the rider notification for an order that is ${o.orderStatus}.`, { code: 'BAD_STATE' });
        const d = o.dispatch || {};
        if (d.status === 'accepted' && d.deliveryPartnerId) throw ApiError.conflict('A delivery partner has already accepted this order.', { code: 'RIDER_ASSIGNED' });
        if (d.assignMode === 'manual' && d.status === 'assigned' && d.manualDeadlineAt && new Date(d.manualDeadlineAt) > now()) {
            throw ApiError.conflict('Our team has assigned a rider to this order and is waiting for them to accept.', { code: 'MANUAL_ASSIGN_PENDING' });
        }
        const at = now();
        const since = new Date(at.getTime() - RESEND_COOLDOWN_MS);
        const kept = (d.offeredTo || []).filter((x) => x.action === 'rejected');
        const claimed = await Order.updateOne(
            {
                _id: o._id, ...scopeOf(restaurantId), orderStatus: { $in: KITCHEN }, 'dispatch.status': { $ne: 'accepted' },
                $or: [{ 'dispatch.dispatchingAt': null }, { 'dispatch.dispatchingAt': { $exists: false } }, { 'dispatch.dispatchingAt': { $lt: since } }],
            },
            { $set: { 'dispatch.status': 'unassigned', 'dispatch.deliveryPartnerId': null, 'dispatch.assignMode': 'auto', 'dispatch.offeredTo': kept, 'dispatch.dispatchingAt': at } },
        );
        if (!claimed.modifiedCount) {
            const again = await Order.findById(o._id).select('orderStatus dispatch').lean();
            if (again?.dispatch?.status === 'accepted') throw ApiError.conflict('A delivery partner has already accepted this order.', { code: 'RIDER_ASSIGNED' });
            if (!KITCHEN.includes(again?.orderStatus)) throw ApiError.conflict(`Cannot resend the rider notification for an order that is ${again?.orderStatus}.`, { code: 'BAD_STATE' });
            throw new ApiError(429, 'Riders were just notified. Please wait a few seconds before trying again.', { expose: true, code: 'RESEND_TOO_SOON' });
        }
        let offered = [];
        try { offered = (await dispatch?.dispatchOrder(o._id))?.offered || []; } catch (err) { logger.error(`resend dispatch of ${o._id} failed: ${err.message}`); }
        return { notifiedCount: offered.length, noRidersNearby: offered.length === 0 };
    };

    /**
     * GET /orders/:id/pickup-code: what the kitchen shows the rider so the pickup can be verified (the 4-digit OTP, or the text of the
     * order's QR). Own order only; nothing for the other methods or once the order has been picked up. A code that ran out is replaced.
     */
    const pickupCode = async (restaurantId, orderId) => {
        if (!mongoose.Types.ObjectId.isValid(String(orderId ?? ''))) throw ApiError.notFound('Order not found');
        const o = await Order.findOne({ _id: oid(orderId), ...scopeOf(restaurantId), orderStatus: { $in: [...KITCHEN, ORDER_STATUS.REACHED_PICKUP] } }).select('+pickupOtp +pickupToken').lean();
        if (!o) throw ApiError.notFound('Order not found');
        const c = await currentCodeFor({ Order, order: o, now: now() });
        return { pickup: c || { method: o.pickupVerification?.method || null } };
    };

    return { list, get, setStatus, resendNotification, pickupCode };
};
