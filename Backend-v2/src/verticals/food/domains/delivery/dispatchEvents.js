import { events as defaultEvents, EVENTS } from '../../../../core/realtime/events.js';
import { orderIdentity } from '../../../../engines/commerce/orders/orderEvents.js';
import { haversineKm } from '../../../../core/zones/geo.js';

/** What dispatch announces. Called after the conditional update that made it true has been applied. Never throws. */
const safe = (fn) => { try { fn(); } catch { /* an announcement must never fail the dispatch it describes */ } };
const ids = (list) => (list || []).map(String);
/** A short place line for the card: the street, area and city, from whichever address fields are filled. */
const placeOf = (a) => [...new Set([a?.addressLine1 || a?.street, a?.area || a?.additionalDetails, a?.city].map((x) => String(x || '').trim()).filter(Boolean))].join(', ').slice(0, 120) || undefined;
/** Straight-line distance shop -> customer, one decimal; undefined when either point is missing. */
const kmBetween = (a, b) => {
    const p = a?.coordinates; const q = b?.coordinates;
    if (p?.length !== 2 || q?.length !== 2) return undefined;
    return Math.round(haversineKm(p[1], p[0], q[1], q[0]) * 10) / 10;
};

export const announceOffer = (order, riderIds, { restaurant, offerTtlMs, now = Date.now, bus = defaultEvents } = {}) => safe(() => {
    bus.publish(EVENTS.RIDER_OFFER, {
        ...orderIdentity(order), riderIds: ids(riderIds), restaurantName: restaurant?.restaurantName, restaurantLocation: restaurant?.location,
        total: order.pricing?.total, paymentMethod: order.payment?.method, expiresAt: offerTtlMs ? new Date(now() + offerTtlMs).toISOString() : undefined,
        // what the rider's request card shows
        vertical: 'food', pickup: placeOf(restaurant?.location), drop: placeOf(order.deliveryAddress), km: kmBetween(restaurant?.location, order.deliveryAddress?.location),
        earning: Number(order.riderEarning ?? order.pricing?.riderEarning) || undefined,
    });
});

/** The winner is assigned (customer, restaurant and admins hear it); everyone else who was offered the order is told it is gone. */
export const announceAccepted = (order, winnerId, { bus = defaultEvents } = {}) => safe(() => {
    const others = ids((order.dispatch?.offeredTo || []).filter((o) => o.action === 'offered').map((o) => o.partnerId)).filter((id) => id !== String(winnerId));
    bus.publish(EVENTS.ORDER_RIDER_ASSIGNED, { ...orderIdentity(order), riderId: String(winnerId), orderStatus: order.orderStatus, deliveryState: { currentPhase: order.deliveryState?.currentPhase }, at: Date.now() });
    if (others.length) bus.publish(EVENTS.RIDER_OFFER_TAKEN, { ...orderIdentity(order), takenBy: String(winnerId), otherRiderIds: others });
});

export const announceExpired = (rows, { bus = defaultEvents } = {}) => safe(() => {
    for (const o of rows) {
        const riderIds = ids((o.dispatch?.offeredTo || []).map((x) => x.partnerId));
        if (riderIds.length) bus.publish(EVENTS.RIDER_OFFER_EXPIRED, { ...orderIdentity(o), riderIds });
    }
});

export const announceReleased = (order, riderId, { bus = defaultEvents } = {}) => safe(() => {
    bus.publish(EVENTS.ORDER_RIDER_RELEASED, { ...orderIdentity(order), riderId: String(riderId) });
});

/** The rider reached the door: the customer's own handover code goes to the customer's room only (never to the rider, restaurant or admin). */
export const announceDropOtp = async (Order, order, { bus = defaultEvents } = {}) => {
    try {
        const full = await Order.findById(order._id).select('+deliveryOtp').lean();
        if (!full?.deliveryOtp) return;
        bus.publish(EVENTS.ORDER_DROP_OTP, { ...orderIdentity(full), otp: String(full.deliveryOtp) });
    } catch { /* the customer can still read the code on the order screen */ }
};
