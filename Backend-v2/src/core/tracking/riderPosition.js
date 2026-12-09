import mongoose from 'mongoose';
import { ApiError } from '../../platform/errors/ApiError.js';
import { events as defaultEvents, EVENTS } from '../realtime/events.js';
import { fixTime, tooOld, accuracyOf, MAX_ACCURACY_M } from './locationRules.js';

/**
 * A food / grocery rider's position, however it arrived (the app's screen, or its background location service).
 *
 * It is stored on the rider with the time the fix was TAKEN, never older over newer. Orders the rider holds get it too, and their customers'
 * live maps are told at once (the same event a socket ping raises). A fix vaguer than MAX_ACCURACY_M is kept for the record of the rider
 * (dispatch ignores it) but never moves a customer's map.
 */
const oid = (v) => new mongoose.Types.ObjectId(String(v));

export const saveRiderPosition = async ({ Order, Partner, partnerId, statuses, latitude, longitude, accuracy, heading, speed, ageMs, now, bus = defaultEvents }) => {
    const lat = Number(latitude); const lng = Number(longitude);
    if (latitude == null || longitude == null || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) throw ApiError.badRequest('Invalid location');
    if (tooOld(ageMs)) return false;
    const at = fixTime(now(), ageMs);
    const acc = accuracyOf(accuracy);
    const point = { type: 'Point', coordinates: [lng, lat] };
    const saved = await Partner.updateOne(
        { _id: oid(partnerId), $or: [{ lastLocationAt: null }, { lastLocationAt: { $lte: at } }] },
        { $set: { location: point, lastLocationAt: at, locationAccuracy: acc } },
    );
    if (!saved.matchedCount || (acc !== null && acc > MAX_ACCURACY_M)) return false;
    const mine = { 'dispatch.deliveryPartnerId': oid(partnerId), 'dispatch.status': 'accepted', orderStatus: { $in: statuses } };
    const orders = await Order.find(mine).select('order_id userId restaurantId zoneId').lean();
    if (!orders.length) return true;
    await Order.updateMany(mine, { $set: { lastRiderLocation: point, lastRiderLocationAt: at } });
    for (const o of orders) {
        bus.publish(EVENTS.RIDER_LOCATION, {
            orderMongoId: String(o._id), orderId: o.order_id, riderId: String(partnerId), userId: String(o.userId), restaurantId: String(o.restaurantId),
            zoneId: o.zoneId ? String(o.zoneId) : undefined, lat, lng, heading: heading ?? undefined, speed: speed ?? undefined, accuracy: acc ?? undefined, timestamp: at.getTime(),
        });
    }
    return true;
};
