import { EVENTS } from './events.js';
import { rooms, accountRoom } from './rooms.js';
import { customerCopy, isCancelledStatus } from './orderCopy.js';

/**
 * Turns domain events into socket events, using the event names the shipped apps listen for (see docs/realtime-push-notes.md).
 *
 *   emit(roomList, eventName, payload)   supplied by the socket server; a socket in several of the rooms gets it once.
 *
 * Nothing here knows about Socket.IO, models or a vertical: only the payload of the event.
 */
const orderRef = (p) => ({ orderId: p.orderId, orderMongoId: p.orderMongoId, _id: p.orderMongoId });

const adminOrderRooms = (p) => [rooms.adminSection('orders'), ...(p.zoneId ? [rooms.adminSectionZone('orders', p.zoneId)] : [])];
const orderPeople = (p) => [
    p.userId && rooms.user(p.userId), p.restaurantId && rooms.restaurant(p.restaurantId), p.riderId && rooms.rider(p.riderId),
    p.orderMongoId && rooms.order(p.orderMongoId), p.orderId && rooms.orderAlias(p.orderId),
].filter(Boolean);

const chatRooms = (audience = []) => [...new Set(audience.map((a) => (a.role === 'ADMIN' ? rooms.adminSection('support') : accountRoom(a.role, a.id))).filter(Boolean))];

export const createSocketDispatcher = ({ bus, emit }) => {
    const handlers = {
        [EVENTS.ORDER_PLACED]: (p) => {
            const payload = {
                ...orderRef(p), restaurantId: p.restaurantId, restaurantName: p.restaurantName, customerName: p.customerName, items: p.items, itemCount: p.itemCount,
                total: p.total, pricing: p.pricing, paymentMethod: p.paymentMethod, paymentStatus: p.paymentStatus, createdAt: p.createdAt, orderStatus: p.orderStatus,
            };
            if (p.restaurantId) {
                emit([rooms.restaurant(p.restaurantId)], 'new_order', payload);
                emit([rooms.restaurant(p.restaurantId)], 'play_notification_sound', payload);
            }
            emit(adminOrderRooms(p), 'admin_new_order', payload);
            emit(adminOrderRooms(p), 'play_notification_sound', payload);
            emit(adminOrderRooms(p), 'admin_badges_changed', { keys: ['orders', 'offlinePayments'] });
        },

        [EVENTS.ORDER_STATUS_CHANGED]: (p) => {
            const copy = customerCopy(p.to, { orderId: p.orderId, reason: p.cancellationReason });
            const payload = {
                ...orderRef(p), orderStatus: p.to, status: p.to, previousStatus: p.from, note: p.note || '',
                title: copy?.title, message: copy?.message, deliveryState: p.deliveryState, riderId: p.riderId, at: p.at,
            };
            // A payment that has just been verified is not yet shown as a restaurant order, so only the customer and admins hear of this step.
            const hidden = p.from === 'pending_payment' && p.to === 'created';
            const people = hidden ? [p.userId && rooms.user(p.userId), p.orderMongoId && rooms.order(p.orderMongoId)].filter(Boolean) : orderPeople(p);
            emit([...people, ...adminOrderRooms(p)], 'order_status_update', payload);
            if (p.riderId && isCancelledStatus(p.to)) emit([rooms.rider(p.riderId)], 'order_cancelled', payload);
            if (p.riderId && p.to === 'ready_for_pickup') emit([rooms.rider(p.riderId)], 'order_ready', payload);
            emit(adminOrderRooms(p), 'admin_badges_changed', { keys: ['orders', 'offlinePayments'] });
        },

        [EVENTS.ORDER_RIDER_ASSIGNED]: (p) => {
            emit([...orderPeople(p), ...adminOrderRooms(p)], 'order_status_update', {
                ...orderRef(p), orderStatus: p.orderStatus, status: p.orderStatus, note: 'rider assigned', riderId: p.riderId, riderName: p.riderName,
                title: 'Rider assigned', message: 'A delivery partner is on the way to the restaurant.', deliveryState: p.deliveryState, at: p.at,
            });
        },

        [EVENTS.ORDER_DROP_OTP]: (p) => {
            // Only ever to the customer's own room: this is the handover code.
            emit([rooms.user(p.userId)], 'delivery_drop_otp', { ...orderRef(p), otp: p.otp, message: 'Share this code with your delivery partner to receive your order.' });
        },

        [EVENTS.RIDER_OFFER]: (p) => {
            const payload = {
                ...orderRef(p), restaurantName: p.restaurantName, restaurantLocation: p.restaurantLocation, total: p.total, paymentMethod: p.paymentMethod,
                expiresAt: p.expiresAt, phase: 'offered', dispatch: { status: 'unassigned' },
            };
            for (const riderId of p.riderIds || []) {
                emit([rooms.rider(riderId)], 'new_order_available', payload);
                emit([rooms.rider(riderId)], 'play_notification_sound', payload);
            }
        },

        [EVENTS.RIDER_OFFER_TAKEN]: (p) => {
            for (const riderId of p.otherRiderIds || []) emit([rooms.rider(riderId)], 'order_claimed', { ...orderRef(p), reason: 'taken' });
        },

        [EVENTS.RIDER_OFFER_EXPIRED]: (p) => {
            for (const riderId of p.riderIds || []) {
                emit([rooms.rider(riderId)], 'order_offer_expired', orderRef(p));
                // The app only knows how to drop an alert on order_claimed, so an expiry clears it the same way.
                emit([rooms.rider(riderId)], 'order_claimed', { ...orderRef(p), reason: 'expired' });
            }
        },

        [EVENTS.RIDER_LOCATION]: (p) => {
            const base = { lat: p.lat, lng: p.lng, heading: p.heading ?? 0, bearing: p.heading ?? 0, speed: p.speed ?? 0, timestamp: p.timestamp, riderId: p.riderId };
            // The customer app matches `orderId` against the id it joined with, so answer under both spellings.
            emit([rooms.order(p.orderMongoId)], 'location-update', { ...base, orderId: p.orderMongoId, orderMongoId: p.orderMongoId, order_id: p.orderId });
            if (p.orderId) emit([rooms.orderAlias(p.orderId)], 'location-update', { ...base, orderId: p.orderId, orderMongoId: p.orderMongoId });
            emit(adminOrderRooms(p), 'rider_location_update', { ...base, orderId: p.orderId, orderMongoId: p.orderMongoId });
        },

        [EVENTS.PAYMENT_CONFIRMED]: (p) => {
            emit([rooms.user(p.userId), rooms.order(p.orderMongoId)], 'payment_confirmed', {
                ...orderRef(p), amount: p.amount, method: p.method, title: 'Payment received', message: `We received your payment for order #${p.orderId}.`,
            });
        },

        [EVENTS.REFUND_PROCESSED]: (p) => {
            emit([rooms.user(p.userId), rooms.order(p.orderMongoId)], 'refund_processed', {
                ...orderRef(p), amount: p.amount, status: p.status, title: 'Refund processed', message: `Your refund of Rs ${p.amount} for order #${p.orderId} has been processed.`,
            });
        },

        [EVENTS.SUPPORT_TICKET_CREATED]: (p) => {
            const section = [rooms.adminSection('support')];
            emit(section, 'support_ticket_created', { ticketId: p.ticketId, ticketMongoId: p.ticketMongoId, ownerType: p.ownerType, subject: p.subject, priority: p.priority });
            emit(section, 'admin_badges_changed', { keys: [p.ownerType === 'DELIVERY_PARTNER' ? 'deliverySupportTickets' : 'userSupportTickets'] });
        },

        [EVENTS.SUPPORT_REPLY]: (p) => {
            const room = accountRoom(p.ownerType, p.ownerId);
            if (room) emit([room], 'support_reply', { ticketId: p.ticketId, ticketMongoId: p.ticketMongoId, subject: p.subject, message: p.message, status: p.status, title: 'Support replied', at: p.at });
            emit([rooms.adminSection('support')], 'admin_badges_changed', { keys: [p.ownerType === 'DELIVERY_PARTNER' ? 'deliverySupportTickets' : 'userSupportTickets'] });
        },

        // Home-services tickets: the person who owns it (customer = USER, or WORKER) and the services support admins hear every change live.
        [EVENTS.SV_SUPPORT_TICKET]: (p) => {
            const owner = accountRoom(p.ownerType, p.ownerId);
            const payload = { kind: p.kind, ticket: p.ticket, message: p.message || null };
            emit([...(owner ? [owner] : []), rooms.adminSection('sv_support')], 'sv_support:ticket', payload);
            if (p.kind === 'created' || (p.kind === 'message' && p.message?.by !== 'admin')) emit([rooms.adminSection('sv_support')], 'admin_badges_changed', { keys: ['svSupportTickets'] });
        },

        [EVENTS.BROADCAST_SENT]: (p) => {
            const payload = { title: p.title, message: p.message, broadcastId: p.broadcastId };
            const byRole = { ALL: ['USER', 'RESTAURANT', 'DELIVERY_PARTNER'], CUSTOMERS: ['USER'], RESTAURANTS: ['RESTAURANT'], DELIVERY: ['DELIVERY_PARTNER'] }[p.targetType];
            if (byRole) emit(byRole.map(rooms.role), 'admin_notification', payload);
            else emit((p.recipients || []).map((r) => accountRoom(r.type, r.id)).filter(Boolean), 'admin_notification', payload);
        },

        [EVENTS.ADMIN_BADGES_CHANGED]: (p) => emit([rooms.admin], 'admin_badges_changed', { keys: p.keys || [] }),

        // Chat: everyone in the thread (the sender's other devices too); ADMIN is the support section.
        [EVENTS.CHAT_MESSAGE]: (p) => emit(chatRooms(p.audience), 'chat:message', p.message),
        [EVENTS.CHAT_CONVERSATION_UPDATED]: (p) => emit(chatRooms(p.audience), 'chat:conversation_update', p.conversation),
    };

    const unsubscribe = bus.subscribe((event) => handlers[event.type]?.(event.payload));
    return { stop: unsubscribe, handlers };
};
