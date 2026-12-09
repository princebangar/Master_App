import { events as defaultEvents, EVENTS } from '../../../core/realtime/events.js';

/**
 * What the commerce engine announces about an order, built from the order document as it stands AFTER the write.
 * Called only once the conditional update has been applied (never inside a transaction), so an announcement always
 * describes a change that is really in the database. Nothing here throws.
 */
const s = (v) => (v === undefined || v === null || v === '' ? undefined : String(v));

/** The ids and names every order event carries, so subscribers never need to read the database to route it. */
export const orderIdentity = (o) => ({
    orderMongoId: s(o._id), orderId: o.order_id, userId: s(o.userId?._id ?? o.userId), restaurantId: s(o.restaurantId?._id ?? o.restaurantId),
    // still set when the order is cancelled under its rider (dispatch.status becomes 'cancelled'), so that rider is told
    riderId: ['accepted', 'cancelled'].includes(o.dispatch?.status) ? s(o.dispatch?.deliveryPartnerId) : undefined, zoneId: s(o.zoneId),
});

export const announceTransition = (order, { from, to, actor, bus = defaultEvents } = {}) => {
    try {
        bus.publish(EVENTS.ORDER_STATUS_CHANGED, {
            ...orderIdentity(order), from, to, byRole: actor?.role, orderStatus: to,
            // cancelled while riders were still being asked: their request cards must come down
            ...(String(to).startsWith('cancelled') && order.dispatch?.status !== 'accepted'
                ? { offeredRiderIds: (order.dispatch?.offeredTo || []).filter((o) => o.action === 'offered').map((o) => String(o.partnerId)) } : {}),
            note: order.statusHistory?.at(-1)?.note || '', cancellationReason: order.cancellationReason || undefined,
            deliveryState: order.deliveryState ? { currentPhase: order.deliveryState.currentPhase } : undefined, at: Date.now(),
        });
    } catch { /* an announcement must never fail the change it describes */ }
};

/** An order became visible to its restaurant (paid, or cash/wallet placed). */
export const announceOrderPlaced = (order, { restaurantName, bus = defaultEvents } = {}) => {
    try {
        const items = Array.isArray(order.items) ? order.items : [];
        bus.publish(EVENTS.ORDER_PLACED, {
            ...orderIdentity(order), restaurantName: restaurantName || order.restaurantName || undefined, customerName: order.customerName || undefined,
            items: items.slice(0, 20).map((i) => ({ name: i.name, quantity: i.quantity, price: i.price })), itemCount: items.reduce((n, i) => n + (Number(i.quantity) || 1), 0),
            total: order.pricing?.total, pricing: order.pricing ? { total: order.pricing.total, subtotal: order.pricing.subtotal } : undefined,
            paymentMethod: order.payment?.method, paymentStatus: order.payment?.status, orderStatus: order.orderStatus, createdAt: order.createdAt,
        });
        if (order.payment?.status === 'paid') {
            bus.publish(EVENTS.PAYMENT_CONFIRMED, { ...orderIdentity(order), amount: order.pricing?.total, method: order.payment.method });
        }
    } catch { /* see above */ }
};

export const announceRefund = (order, { amount, status = 'processed', bus = defaultEvents } = {}) => {
    try { bus.publish(EVENTS.REFUND_PROCESSED, { ...orderIdentity(order), amount, status }); } catch { /* see above */ }
};
