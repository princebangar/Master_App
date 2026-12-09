import mongoose from 'mongoose';
import { logger } from '../../../platform/logger/logger.js';
import { FoodOrder } from '../../../engines/commerce/orders/order.model.js';
import { ORDER_STATUS } from '../../../engines/commerce/orders/orderStatus.js';
import { can } from '../../../core/identity/permissions.js';
import { rooms } from '../../../core/realtime/rooms.js';
import { events as defaultEvents, EVENTS } from '../../../core/realtime/events.js';
import { createRiderLocation } from './riderLocation.service.js';
import { orderClaims } from '../../../core/realtime/orderClaims.js';

/**
 * Food's socket events, i.e. what the shipped apps emit once connected:
 *
 *   join-restaurant <restaurantId>     restaurant app    -> 'restaurant-room-joined'
 *   join-delivery <riderId>            rider app         -> 'delivery-room-joined'   (an order id is also accepted: that is what the old location-sharing hook sends)
 *   join-tracking <orderId>            customer app      -> 'tracking-joined'        (order _id or display id; also restaurant, assigned rider, admins)
 *   leave-tracking <orderId>
 *   join-admin-orders                  admin orders page -> 'admin-orders-joined'
 *   update-location {orderId,lat,lng,heading,timestamp}   rider app, ack callback optional
 *   resync                             rider app: re-sends the offers still open for this rider -> 'resync_complete'
 *
 * The rooms every account is put in are decided from the token when it connects (see core/realtime/socketAuth.js). The
 * join-* events here can only confirm a room the caller already owns, or add an ORDER room after proving the order is theirs.
 * A refusal looks the same whether the order does not exist or belongs to someone else.
 */
const oid = (v) => new mongoose.Types.ObjectId(String(v));
const ACTIVE_FOR_RIDER = [ORDER_STATUS.CONFIRMED, ORDER_STATUS.PREPARING, ORDER_STATUS.READY_FOR_PICKUP, ORDER_STATUS.REACHED_PICKUP, ORDER_STATUS.PICKED_UP, ORDER_STATUS.REACHED_DROP];
const DISPATCHABLE = [ORDER_STATUS.CONFIRMED, ORDER_STATUS.PREPARING, ORDER_STATUS.READY_FOR_PICKUP];

const refText = (v) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '');
const isObjectId = (s) => s.length === 24 && mongoose.Types.ObjectId.isValid(s);

export const createFoodSockets = ({ Order = FoodOrder, bus = defaultEvents, locationService = createRiderLocation({ Order, bus }), log = logger } = {}) => {
    /** The order if `identity` may be in its room, else null. */
    const authorizeOrder = async (identity, rawRef) => {
        const ref = refText(rawRef);
        if (!ref || ref.length > 64) return null;
        const byId = isObjectId(ref);
        const o = await Order.findOne(byId ? { _id: oid(ref) } : { order_id: ref }).select('order_id userId restaurantId dispatch.deliveryPartnerId dispatch.status orderStatus zoneId').lean();
        if (!o) return null;
        const me = identity.userId;
        let ok = false;
        if (identity.role === 'USER') ok = String(o.userId) === me;
        else if (identity.role === 'RESTAURANT') ok = String(o.restaurantId) === me;
        else if (identity.role === 'DELIVERY_PARTNER') ok = o.dispatch?.status === 'accepted' && String(o.dispatch.deliveryPartnerId) === me;
        else if (identity.admin) ok = can(identity.admin, 'orders', 'read') && (identity.admin.isSuper || !identity.admin.zoneIds.length || (o.zoneId && identity.admin.zoneIds.includes(String(o.zoneId))));
        return ok ? { mongoId: String(o._id), displayId: o.order_id, joinedBy: byId ? 'id' : 'display' } : null;
    };

    const sendOpenOffers = async (socket, riderId) => {
        const rows = await Order.find({
            'dispatch.status': 'unassigned', orderStatus: { $in: DISPATCHABLE },
            'dispatch.offeredTo': { $elemMatch: { partnerId: oid(riderId), action: 'offered' } },
        }).sort({ createdAt: -1 }).limit(5).populate('restaurantId', 'restaurantName location').lean();
        for (const o of rows) {
            socket.emit('new_order_available', {
                orderId: o.order_id, orderMongoId: String(o._id), _id: String(o._id), restaurantName: o.restaurantId?.restaurantName,
                restaurantLocation: o.restaurantId?.location, total: o.pricing?.total, paymentMethod: o.payment?.method, phase: 'resync', dispatch: { status: 'unassigned' },
            });
        }
        return rows.length;
    };

    orderClaims.register('food', async (ref) => Boolean(await Order.exists(isObjectId(refText(ref)) ? { _id: oid(refText(ref)) } : { order_id: refText(ref) })));

    const onConnection = (socket, identity) => {
        // A quick-commerce store or rider is served by that vertical's own handlers (the apps emit the same event names for both).
        if (['RESTAURANT', 'DELIVERY_PARTNER'].includes(identity.role) && identity.vertical && identity.vertical !== 'food') return;
        const deny = (event) => { socket.emit('join_denied', { event }); return { ok: false }; };
        // A handler's own failure must never become an unhandled rejection or take the process down.
        const safe = (name, fn) => socket.on(name, async (...args) => {
            const ack = typeof args.at(-1) === 'function' ? args.pop() : null;
            try { const r = await fn(...args); ack?.(r ?? { ok: true }); } catch (err) { log.error(`socket ${name} failed: ${err.message}`); ack?.({ ok: false, reason: 'server_error' }); }
        });

        safe('join-restaurant', async (id) => {
            if (identity.role !== 'RESTAURANT' || refText(id) !== identity.userId) return deny('join-restaurant');
            socket.emit('restaurant-room-joined', { room: rooms.restaurant(identity.userId), restaurantId: identity.userId });
            return { ok: true };
        });

        safe('join-delivery', async (id) => {
            if (identity.role !== 'DELIVERY_PARTNER') return deny('join-delivery');
            if (refText(id) === identity.userId) {
                socket.emit('delivery-room-joined', { room: rooms.rider(identity.userId), deliveryPartnerId: identity.userId });
                return { ok: true };
            }
            const order = await authorizeOrder(identity, id); // the location-sharing screen passes the order it is carrying
            if (!order) return deny('join-delivery');
            socket.join(rooms.order(order.mongoId));
            socket.emit('delivery-room-joined', { room: rooms.order(order.mongoId), orderId: order.displayId });
            return { ok: true };
        });

        safe('join-tracking', async (id) => {
            const order = await authorizeOrder(identity, id);
            if (!order) {
                if (await orderClaims.claimedByAnother('food', id)) return { ok: false, reason: 'other_vertical' }; // the other vertical answers it
                return deny('join-tracking');
            }
            // One room only, so the location update carries the id spelling this client asked with (and arrives once).
            socket.join(order.joinedBy === 'display' ? rooms.orderAlias(order.displayId) : rooms.order(order.mongoId));
            socket.emit('tracking-joined', { orderId: refText(id), orderMongoId: order.mongoId });
            return { ok: true };
        });

        safe('leave-tracking', async (id) => {
            const order = await authorizeOrder(identity, id);
            if (order) { socket.leave(rooms.order(order.mongoId)); socket.leave(rooms.orderAlias(order.displayId)); }
            return { ok: true };
        });

        safe('join-admin-orders', async () => {
            if (!identity.admin || !can(identity.admin, 'orders', 'read')) return deny('join-admin-orders');
            socket.emit('admin-orders-joined', { ok: true });
            return { ok: true };
        });

        safe('update-location', async (data) => {
            if (identity.role !== 'DELIVERY_PARTNER') return deny('update-location');
            const r = await locationService.update(identity.userId, data);
            if (!r.accepted && !['throttled', 'unchanged'].includes(r.reason)) socket.emit('location_rejected', { reason: r.reason });
            return { ok: r.accepted, reason: r.reason };
        });

        safe('resync', async () => {
            if (identity.role !== 'DELIVERY_PARTNER') return { ok: true };
            const count = await sendOpenOffers(socket, identity.userId);
            socket.emit('resync_complete', { offers: count });
            return { ok: true, offers: count };
        });
    };

    /** The socket server removes a rider from an order's room once they let the order go. */
    const onRiderReleased = (io) => bus.subscribe((e) => {
        if (e.type !== EVENTS.ORDER_RIDER_RELEASED) return;
        io.in(rooms.rider(e.payload.riderId)).socketsLeave([rooms.order(e.payload.orderMongoId), ...(e.payload.orderId ? [rooms.orderAlias(e.payload.orderId)] : [])]);
    });

    return { onConnection, authorizeOrder, onRiderReleased, locationService };
};
