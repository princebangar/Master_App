import { logger } from '../../platform/logger/logger.js';
import { EVENTS } from '../realtime/events.js';
import { customerCopy, restaurantCancelCopy, riderCancelCopy, isCancelledStatus } from '../realtime/orderCopy.js';
import { getPushService } from './push.js';
import { pushAllowed, pushTemplate, fillTemplate } from './preferences.js';
import { signPass } from './offerPass.js';
import { closeRequest } from './requestClosed.js';

/**
 * Which domain events become a push (and an inbox row), and what each audience reads.
 * One subscriber on the event bus; `push` is the service from push.js (a fake in tests).
 *
 *   new order            -> the restaurant
 *   order status         -> the customer (and the restaurant / assigned rider when the order is cancelled under them)
 *   rider order offer    -> each offered rider (short lived: an offer lasts about a minute)
 *   payment, refund      -> the customer
 *   support reply        -> whoever raised the ticket
 * (An admin broadcast is pushed by the broadcast endpoint itself, which knows the audience.)
 *
 * Each notification has a channel key (`<audience>.<event>`, see CHANNEL_KEYS); one the admin switched off is not sent
 * (no push, no inbox row). The customer's order-status words can be replaced per status by the admin (preferences.js).
 */
export const CHANNEL_KEYS = Object.freeze({
    RESTAURANT_NEW_ORDER: 'restaurant.new_order', RESTAURANT_ORDER_CANCELLED: 'restaurant.order_cancelled', RESTAURANT_SUPPORT: 'restaurant.support_reply', RESTAURANT_CHAT: 'restaurant.chat',
    CUSTOMER_ORDER_STATUS: 'customer.order_status', CUSTOMER_RIDER_ASSIGNED: 'customer.rider_assigned', CUSTOMER_PAYMENT: 'customer.payment', CUSTOMER_REFUND: 'customer.refund', CUSTOMER_SUPPORT: 'customer.support_reply', CUSTOMER_CHAT: 'customer.chat',
    RIDER_NEW_OFFER: 'rider.new_offer', RIDER_ORDER_CANCELLED: 'rider.order_cancelled', RIDER_SUPPORT: 'rider.support_reply', RIDER_CHAT: 'rider.chat',
});
const AUDIENCE = { USER: 'customer', RESTAURANT: 'restaurant', DELIVERY_PARTNER: 'rider' };
const rupees = (n) => `Rs ${Math.round(Number(n) || 0)}`;
/** "2 x Paneer, 1 x Naan +3 more" for the restaurant's request card. */
const itemsLine = (items) => {
    const list = (items || []).filter((i) => i?.name);
    if (!list.length) return undefined;
    return `${list.slice(0, 3).map((i) => `${i.quantity || 1} x ${i.name}`).join(', ')}${list.length > 3 ? ` +${list.length - 3} more` : ''}`.slice(0, 160);
};

export const startPushRules = ({ bus, push = getPushService(), log = logger } = {}) => {
    const send = async (type, id, spec, channel) => {
        if (!id) return null;
        if (channel && !(await pushAllowed(channel))) return null;
        return push.deliver({ type, id }, spec);
    };

    const rules = {
        [EVENTS.ORDER_PLACED]: (p) => send('RESTAURANT', p.restaurantId, {
            title: 'New order received',
            message: `Order #${p.orderId}${p.itemCount ? ` - ${p.itemCount} item${p.itemCount > 1 ? 's' : ''}` : ''} - ${rupees(p.total)}`,
            link: `/restaurant/orders/${p.orderMongoId}`, category: 'order', dedupeKey: `order-placed:${p.orderMongoId}`,
            // Data-only so the restaurant app's own service handles it even when the app is closed: it rings and opens full screen.
            dataOnly: true,
            data: { type: 'new_order', orderId: p.orderId, orderMongoId: p.orderMongoId, itemCount: p.itemCount, total: p.total, customerName: p.customerName, restaurantName: p.restaurantName, itemsSummary: itemsLine(p.items) }, ttlSeconds: 15 * 60,
        }, CHANNEL_KEYS.RESTAURANT_NEW_ORDER),

        [EVENTS.ORDER_STATUS_CHANGED]: async (p) => {
            if (p.from === 'pending_payment' && p.to === 'created') return;
            // no longer waiting for the restaurant / no longer open to the riders asked: take the request cards down
            if (p.from === 'created' && p.to !== 'created') await closeRequest(push, 'RESTAURANT', [p.restaurantId], { kind: 'order', key: p.orderMongoId });
            if (p.offeredRiderIds?.length) await closeRequest(push, 'DELIVERY_PARTNER', p.offeredRiderIds, { kind: 'order', key: p.orderMongoId });
            const data = { type: 'order_status', orderId: p.orderId, orderMongoId: p.orderMongoId, orderStatus: p.to };
            let copy = customerCopy(p.to, { orderId: p.orderId, reason: p.cancellationReason });
            const custom = copy ? await pushTemplate(p.to) : null;
            if (custom?.enabled === false) copy = null;
            else if (copy && custom) {
                const values = { orderId: p.orderId || '', reason: p.cancellationReason || '' };
                copy = { title: fillTemplate(custom.title, values) || copy.title, message: fillTemplate(custom.message, values) || copy.message };
            }
            if (copy) {
                await send('USER', p.userId, { ...copy, link: `/orders/${p.orderMongoId}`, category: 'order', dedupeKey: `order-status:${p.orderMongoId}:${p.to}`, data }, CHANNEL_KEYS.CUSTOMER_ORDER_STATUS);
            }
            if (isCancelledStatus(p.to) && p.from !== 'pending_payment') {
                if (p.to !== 'cancelled_by_restaurant') {
                    const c = restaurantCancelCopy(p.orderId, p.to === 'cancelled_by_user');
                    await send('RESTAURANT', p.restaurantId, { ...c, link: `/restaurant/orders/${p.orderMongoId}`, category: 'order', dedupeKey: `order-cancel-r:${p.orderMongoId}`, data }, CHANNEL_KEYS.RESTAURANT_ORDER_CANCELLED);
                }
                if (p.riderId) await send('DELIVERY_PARTNER', p.riderId, { ...riderCancelCopy(p.orderId), link: '/delivery', category: 'order', dedupeKey: `order-cancel-d:${p.orderMongoId}`, data }, CHANNEL_KEYS.RIDER_ORDER_CANCELLED);
            }
        },

        // someone else took it: the other riders' cards come down (an expired offer needs nothing, the card counts down itself)
        [EVENTS.RIDER_OFFER_TAKEN]: (p) => closeRequest(push, 'DELIVERY_PARTNER', p.otherRiderIds, { kind: 'order', key: p.orderMongoId }),

        [EVENTS.RIDER_OFFER]: async (p) => {
            const expiresAt = p.expiresAt || new Date(Date.now() + 60_000).toISOString();
            const left = Math.max(5, Math.min(120, Math.ceil((new Date(expiresAt).getTime() - Date.now()) / 1000) || 60));
            for (const riderId of p.riderIds || []) {
                await send('DELIVERY_PARTNER', riderId, {
                    title: 'New delivery request', message: `${p.restaurantName || 'A restaurant'} - order #${p.orderId}${p.total ? ` - ${rupees(p.total)}` : ''}`,
                    link: '/delivery', category: 'order', dedupeKey: `offer:${p.orderMongoId}:${riderId}:${p.offerRound ?? 0}`,
                    // Data-only, like a restaurant's new order: the rider app's own service rings and opens the request full screen even when the
                    // app is closed (DeliveryApk android/.../DeliveryMessagingService.kt). The offer lasts 60 seconds, so does the push.
                    dataOnly: true,
                    data: {
                        type: 'new_order_available', orderId: p.orderId, orderMongoId: p.orderMongoId, restaurantName: p.restaurantName, total: p.total,
                        vertical: p.vertical, pickup: p.pickup, drop: p.drop, km: p.km, earning: p.earning, pay: p.paymentMethod === 'cash' ? 'cash' : 'online', expiresInSeconds: left,
                        ...(p.vertical ? { pass: signPass({ scope: `order:${p.vertical}`, id: p.orderMongoId, who: riderId, expiresAt }) } : {}),
                    }, ttlSeconds: 60,
                }, CHANNEL_KEYS.RIDER_NEW_OFFER);
            }
        },

        // A rider took the order: the customer hears it (the status pushes only start at "reached the restaurant").
        [EVENTS.ORDER_RIDER_ASSIGNED]: (p) => send('USER', p.userId, {
            title: `Rider assigned${p.orderId ? ` (#${p.orderId})` : ''}`, message: 'A delivery partner has accepted your order and is heading to the restaurant.',
            link: `/orders/${p.orderMongoId}`, category: 'order', dedupeKey: `rider-assigned:${p.orderMongoId}:${p.riderId}`,
            data: { type: 'order_status', orderId: p.orderId, orderMongoId: p.orderMongoId, orderStatus: 'rider_assigned' },
        }, CHANNEL_KEYS.CUSTOMER_RIDER_ASSIGNED),

        [EVENTS.PAYMENT_CONFIRMED]: (p) => send('USER', p.userId, {
            title: 'Payment received', message: `We received ${rupees(p.amount)} for order #${p.orderId}.`, link: `/orders/${p.orderMongoId}`, category: 'payment',
            dedupeKey: `payment:${p.orderMongoId}`, data: { type: 'payment_confirmed', orderId: p.orderId, orderMongoId: p.orderMongoId },
        }, CHANNEL_KEYS.CUSTOMER_PAYMENT),

        [EVENTS.REFUND_PROCESSED]: (p) => send('USER', p.userId, {
            title: 'Refund processed', message: `Your refund of ${rupees(p.amount)} for order #${p.orderId} has been processed.`, link: `/orders/${p.orderMongoId}`, category: 'payment',
            dedupeKey: `refund:${p.orderMongoId}:${p.amount}`, data: { type: 'refund_processed', orderId: p.orderId, orderMongoId: p.orderMongoId },
        }, CHANNEL_KEYS.CUSTOMER_REFUND),

        // A chat message: push only (no inbox row per message); support (ADMIN) sees it on the socket.
        [EVENTS.CHAT_MESSAGE]: async (p) => {
            const r = p.recipient;
            if (!r?.id || r.role === 'ADMIN') return null;
            if (AUDIENCE[r.role] && !(await pushAllowed(`${AUDIENCE[r.role]}.chat`))) return null;
            const title = { USER: 'New message from customer', RESTAURANT: 'New message from restaurant', DELIVERY_PARTNER: 'New message from delivery partner', ADMIN: 'New message from support' }[p.senderRole] || 'New message';
            return push.deliverMany([{ type: r.role, id: r.id }], {
                title, message: String(p.message?.text || '').slice(0, 120), category: 'chat', ttlSeconds: 60 * 60,
                data: { type: 'chat_message', conversationId: p.message?.conversationId, orderId: p.message?.orderId || '', vertical: p.vertical || '' },
            }, { dedupeKey: `chat:${p.message?.id}` });
        },

        [EVENTS.SV_SUPPORT_TICKET]: (p) => {
            if (p.kind !== 'message' || p.message?.by !== 'admin') return null;
            return send(p.ownerType, p.ownerId, {
                title: 'Support replied', message: String(p.message.text || (p.message.attachments?.length ? 'Sent you a photo' : p.ticket?.subject || '')).slice(0, 140), category: 'support',
                dedupeKey: `sv-support:${p.ticket?.id}:${p.message.id}`, data: { type: 'sv_support_reply', ticketId: p.ticket?.id, ticketNumber: p.ticket?.number },
            }, null);
        },

        [EVENTS.SUPPORT_REPLY]: (p) => send(p.ownerType, p.ownerId, {
            title: 'Support replied', message: String(p.message || p.subject || '').slice(0, 140), category: 'support',
            dedupeKey: `support-reply:${p.ticketMongoId}:${p.at}`, data: { type: 'support_reply', ticketId: p.ticketId },
        }, AUDIENCE[p.ownerType] ? `${AUDIENCE[p.ownerType]}.support_reply` : null),
    };

    return bus.subscribe(async (event) => {
        try { await rules[event.type]?.(event.payload); } catch (err) { log.error(`push rule ${event.type} failed: ${err.message}`); }
    });
};
