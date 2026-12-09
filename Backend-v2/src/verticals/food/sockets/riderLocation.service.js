import mongoose from 'mongoose';
import { FoodOrder } from '../../../engines/commerce/orders/order.model.js';
import { ORDER_STATUS } from '../../../engines/commerce/orders/orderStatus.js';
import { FoodDeliveryPartner } from '../domains/delivery/deliveryPartner.model.js';
import { events as defaultEvents, EVENTS } from '../../../core/realtime/events.js';
import { parseLocation, createLocationThrottle } from '../../../core/tracking/riderLocation.js';

/**
 * A rider's live position, received over the socket (`update-location`).
 *
 * Only the rider ASSIGNED to an order that is still being carried out may move it: the order must be accepted by this rider
 * and not yet delivered or cancelled. Anyone else, or a finished order, is refused and nothing is stored or announced.
 * An accepted position is stored (the rider's own record and the order's `lastRiderLocation`, which the customer's
 * REST tracking reads) and then announced on the event bus, which fans it out to the customer's tracking room and the admin monitor.
 *
 * The throttle is per rider and in-process: a rider keeps one socket, so one API instance sees their pings.
 */
const ACTIVE = [ORDER_STATUS.CONFIRMED, ORDER_STATUS.PREPARING, ORDER_STATUS.READY_FOR_PICKUP, ORDER_STATUS.REACHED_PICKUP, ORDER_STATUS.PICKED_UP, ORDER_STATUS.REACHED_DROP];
const oid = (v) => new mongoose.Types.ObjectId(String(v));

export const createRiderLocation = ({
    Order = FoodOrder, Partner = FoodDeliveryPartner, bus = defaultEvents, throttle = createLocationThrottle(), now = Date.now,
} = {}) => {
    /** The order this ping is about: the one named (by _id or display id), else the rider's only active one. */
    const activeOrderOf = async (riderId, ref) => {
        const base = { 'dispatch.deliveryPartnerId': oid(riderId), 'dispatch.status': 'accepted', orderStatus: { $in: ACTIVE } };
        const text = typeof ref === 'string' || typeof ref === 'number' ? String(ref).trim() : '';
        if (text.length > 64) return null;
        const filter = !text ? base : mongoose.Types.ObjectId.isValid(text) && text.length === 24 ? { ...base, _id: oid(text) } : { ...base, order_id: text };
        return Order.findOne(filter).select('order_id userId restaurantId zoneId').lean();
    };

    /** -> { accepted: true } | { accepted: false, reason } where reason is invalid_* | throttled | unchanged | not_assigned */
    const update = async (riderId, input) => {
        const loc = parseLocation(input, { now });
        if (loc.error) return { accepted: false, reason: loc.error };
        const order = await activeOrderOf(riderId, input?.orderId ?? input?.orderMongoId);
        if (!order) return { accepted: false, reason: 'not_assigned' };

        const verdict = throttle.check(String(riderId), loc);
        if (!verdict.ok) return { accepted: false, reason: verdict.reason };

        const point = { type: 'Point', coordinates: [loc.lng, loc.lat] };
        const at = new Date(now());
        // The status condition is repeated in the write, so a delivery finishing between the read and now stores nothing.
        const wrote = await Order.updateOne({ _id: order._id, 'dispatch.deliveryPartnerId': oid(riderId), 'dispatch.status': 'accepted', orderStatus: { $in: ACTIVE } }, { $set: { lastRiderLocation: point } });
        if (!wrote.matchedCount) return { accepted: false, reason: 'not_assigned' };
        await Partner.updateOne({ _id: oid(riderId) }, { $set: { location: point, lastLocationAt: at } });

        bus.publish(EVENTS.RIDER_LOCATION, {
            orderMongoId: String(order._id), orderId: order.order_id, riderId: String(riderId),
            userId: String(order.userId), restaurantId: String(order.restaurantId), zoneId: order.zoneId ? String(order.zoneId) : undefined,
            lat: loc.lat, lng: loc.lng, heading: loc.heading, speed: loc.speed, accuracy: loc.accuracy, timestamp: loc.timestamp,
        });
        return { accepted: true };
    };

    return { update };
};
