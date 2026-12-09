import crypto from 'node:crypto';
import { logger } from '../../platform/logger/logger.js';

/**
 * The small event publisher every part of the system announces state changes through.
 *
 * Services call `events.publish(type, payload)` AFTER the change is committed. Subscribers (the socket dispatcher, the
 * push rules) react; the publisher knows none of them, so core and engines stay free of vertical code.
 *
 * Guarantees:
 *   - publish() never throws and never waits: a broken subscriber cannot fail a request that already committed.
 *   - Each subscriber sees events in the order they were published, one at a time (a per-subscriber promise chain).
 *   - buffer() collects events while a transaction is open: flush() after the commit publishes them, discard() on a
 *     rollback drops them, so a rolled-back change is never announced. A buffer that is flushed or discarded is spent.
 */
export const EVENTS = Object.freeze({
    ORDER_PLACED: 'order.placed',
    ORDER_STATUS_CHANGED: 'order.status_changed',
    ORDER_RIDER_ASSIGNED: 'order.rider_assigned',
    ORDER_RIDER_RELEASED: 'order.rider_released',
    ORDER_DROP_OTP: 'order.drop_otp',
    RIDER_OFFER: 'rider.offer',
    RIDER_OFFER_TAKEN: 'rider.offer_taken',
    RIDER_OFFER_EXPIRED: 'rider.offer_expired',
    RIDER_LOCATION: 'rider.location',
    PAYMENT_CONFIRMED: 'payment.confirmed',
    REFUND_PROCESSED: 'refund.processed',
    SUPPORT_TICKET_CREATED: 'support.ticket_created',
    SUPPORT_REPLY: 'support.reply',
    SV_SUPPORT_TICKET: 'sv_support.ticket',
    BROADCAST_SENT: 'broadcast.sent',
    ADMIN_BADGES_CHANGED: 'admin.badges_changed',
    CHAT_MESSAGE: 'chat.message',
    CHAT_CONVERSATION_UPDATED: 'chat.conversation_updated',
});

export const createEventBus = ({ log = logger } = {}) => {
    const subscribers = new Set();
    let pending = 0;
    let idleWaiters = [];

    const settle = () => {
        pending -= 1;
        if (pending === 0) { const w = idleWaiters; idleWaiters = []; w.forEach((r) => r()); }
    };

    const publish = (type, payload = {}) => {
        const event = Object.freeze({ id: crypto.randomUUID(), type, payload, at: Date.now() });
        for (const sub of subscribers) {
            pending += 1;
            sub.tail = sub.tail
                .then(() => sub.handler(event))
                .catch((err) => log.error(`event subscriber failed on ${type}: ${err?.message ?? err}`))
                .finally(settle);
        }
        return event;
    };

    const subscribe = (handler) => {
        const sub = { handler, tail: Promise.resolve() };
        subscribers.add(sub);
        return () => { subscribers.delete(sub); };
    };

    const buffer = () => {
        let queue = [];
        let spent = false;
        return {
            publish(type, payload = {}) { if (!spent) queue.push([type, payload]); },
            flush() { if (spent) return; spent = true; const q = queue; queue = []; q.forEach(([t, p]) => publish(t, p)); },
            discard() { spent = true; queue = []; },
            get size() { return queue.length; },
        };
    };

    /** Resolves when every subscriber has finished the events published so far. For tests and graceful shutdown. */
    const idle = () => (pending === 0 ? Promise.resolve() : new Promise((r) => idleWaiters.push(r)));

    return { publish, subscribe, buffer, idle, get subscriberCount() { return subscribers.size; } };
};

/** The process-wide bus. Tests that need isolation build their own with createEventBus(). */
export const events = createEventBus();
