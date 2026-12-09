/**
 * The order lifecycle: every status, and exactly who may move an order from which status to
 * which. Pure; nothing here touches a database.
 *
 * The status VALUES are the ones already stored in the live `orderStatus` field, so existing
 * orders and the shipped apps keep working. Payment is a separate field with its own
 * lifecycle (core/payments/paymentStatus.js); an order is never "paid" or "refunded" by its
 * orderStatus.
 *
 *   pending_payment  online order created, payment not yet verified (restaurant cannot see it)
 *   created          paid / COD; waiting for the restaurant to respond
 *   confirmed        restaurant accepted
 *   preparing        kitchen started
 *   ready_for_pickup packed and waiting for the rider
 *   reached_pickup   rider is at the restaurant
 *   picked_up        rider has the food and is on the way
 *   reached_drop     rider is at the customer's door
 *   delivered        handed over (terminal)
 *   cancelled_by_*   terminal
 *
 * WHY A TABLE AND NOT A "HIGHER NUMBER IS FURTHER ALONG" RULE. The old code compared status
 * priorities, which let a restaurant jump `created` -> `ready_for_pickup`, or a rider jump
 * `confirmed` -> `picked_up`, and let any role set any later status it knew the name of. Here
 * each (actor, from, to) is listed. What is deliberately still allowed, because it happens in
 * real kitchens and on real roads:
 *   - the kitchen skipping `preparing` (confirmed -> ready_for_pickup) for food that is
 *     ready at once;
 *   - the rider reaching the restaurant before the kitchen has tapped Ready;
 *   - the rider skipping the "reached" taps (ready_for_pickup -> picked_up,
 *     picked_up -> delivered after the handover code).
 *
 * Nobody cancels once the rider has the food: the rider would go unpaid for a trip already
 * made. That is handled by completing the delivery, or by a refund through support.
 */

import { deepFreeze } from '../../../platform/util/deepFreeze.js';

export const ORDER_STATUS = Object.freeze({
    PENDING_PAYMENT: 'pending_payment',
    CREATED: 'created',
    CONFIRMED: 'confirmed',
    PREPARING: 'preparing',
    READY_FOR_PICKUP: 'ready_for_pickup',
    REACHED_PICKUP: 'reached_pickup',
    PICKED_UP: 'picked_up',
    REACHED_DROP: 'reached_drop',
    DELIVERED: 'delivered',
    CANCELLED_BY_USER: 'cancelled_by_user',
    CANCELLED_BY_RESTAURANT: 'cancelled_by_restaurant',
    CANCELLED_BY_ADMIN: 'cancelled_by_admin',
});

const S = ORDER_STATUS;

export const ALL_STATUSES = Object.freeze(Object.values(S));
export const CANCELLED_STATUSES = Object.freeze([S.CANCELLED_BY_USER, S.CANCELLED_BY_RESTAURANT, S.CANCELLED_BY_ADMIN]);
export const TERMINAL_STATUSES = Object.freeze([S.DELIVERED, ...CANCELLED_STATUSES]);

/** The rider has the food (or has been to the door): the order can no longer be cancelled. */
export const RIDER_HAS_FOOD = Object.freeze([S.PICKED_UP, S.REACHED_DROP]);

export const ACTORS = Object.freeze({
    USER: 'USER',
    RESTAURANT: 'RESTAURANT',
    DELIVERY_PARTNER: 'DELIVERY_PARTNER',
    ADMIN: 'ADMIN',
    SYSTEM: 'SYSTEM',
});

const BEFORE_PICKUP = [S.PENDING_PAYMENT, S.CREATED, S.CONFIRMED, S.PREPARING, S.READY_FOR_PICKUP, S.REACHED_PICKUP];

/**
 * TRANSITIONS[actor][to] = the statuses the order may be in for that actor to move it to `to`.
 *
 * USER   cancels (whether a given moment is allowed is the cancellation policy's call, see
 *        cancellationPolicy.js; this table only says the status is one they could ever cancel from).
 * ADMIN  and SYSTEM may do what the restaurant can, and cancel anything before pickup. An admin
 *        cannot mark pickup or delivery: those need the rider and the handover code.
 */
export const TRANSITIONS = deepFreeze({
    [ACTORS.USER]: {
        [S.CANCELLED_BY_USER]: [S.PENDING_PAYMENT, S.CREATED, S.CONFIRMED, S.PREPARING],
    },
    [ACTORS.RESTAURANT]: {
        [S.CONFIRMED]: [S.CREATED],
        [S.PREPARING]: [S.CONFIRMED],
        [S.READY_FOR_PICKUP]: [S.CONFIRMED, S.PREPARING],
        [S.CANCELLED_BY_RESTAURANT]: [S.CREATED, S.CONFIRMED, S.PREPARING, S.READY_FOR_PICKUP, S.REACHED_PICKUP],
    },
    [ACTORS.DELIVERY_PARTNER]: {
        [S.REACHED_PICKUP]: [S.CONFIRMED, S.PREPARING, S.READY_FOR_PICKUP],
        [S.PICKED_UP]: [S.PREPARING, S.READY_FOR_PICKUP, S.REACHED_PICKUP],
        [S.REACHED_DROP]: [S.PICKED_UP],
        [S.DELIVERED]: [S.PICKED_UP, S.REACHED_DROP],
    },
    [ACTORS.ADMIN]: {
        [S.CONFIRMED]: [S.CREATED],
        [S.PREPARING]: [S.CONFIRMED],
        [S.READY_FOR_PICKUP]: [S.CONFIRMED, S.PREPARING],
        [S.CANCELLED_BY_ADMIN]: BEFORE_PICKUP,
        [S.CANCELLED_BY_RESTAURANT]: BEFORE_PICKUP.filter((s) => s !== S.PENDING_PAYMENT),
    },
    // The system confirms an order once its payment is verified, and cancels orders nobody
    // answered or paid for. Recorded as cancelled_by_admin with byRole SYSTEM, which is how the
    // live data already represents an automatic cancel.
    [ACTORS.SYSTEM]: {
        [S.CREATED]: [S.PENDING_PAYMENT],
        [S.CANCELLED_BY_ADMIN]: BEFORE_PICKUP,
    },
});

export const isKnownStatus = (s) => ALL_STATUSES.includes(s);
export const isTerminal = (s) => TERMINAL_STATUSES.includes(s);
export const isCancelled = (s) => CANCELLED_STATUSES.includes(s);

/** The statuses `actor` may move an order to `to` from. Empty when they may never. */
export const allowedFrom = (actor, to) => [...(TRANSITIONS[String(actor)]?.[to] ?? [])];

/** May `actor` move an order from `from` to `to`? Moving to the status it is already in is not a move. */
export const canTransition = (actor, from, to) => allowedFrom(actor, to).includes(from);

/** Every status `actor` could move an order to from `from`. For showing the right buttons. */
export const nextStatuses = (actor, from) =>
    Object.entries(TRANSITIONS[String(actor)] ?? {})
        .filter(([, froms]) => froms.includes(from))
        .map(([to]) => to);

/**
 * The stage a customer sees, using the customer-facing names. The live data has no separate
 * "out for delivery" status: from the moment the rider has the food the customer sees it as on
 * the way, and "arrived" is part of that stage.
 */
export const customerStage = (status) => ({
    [S.PENDING_PAYMENT]: 'PAYMENT_PENDING',
    [S.CREATED]: 'PENDING',
    [S.CONFIRMED]: 'CONFIRMED',
    [S.PREPARING]: 'PREPARING',
    [S.READY_FOR_PICKUP]: 'READY_FOR_PICKUP',
    [S.REACHED_PICKUP]: 'READY_FOR_PICKUP',
    [S.PICKED_UP]: 'OUT_FOR_DELIVERY',
    [S.REACHED_DROP]: 'OUT_FOR_DELIVERY',
    [S.DELIVERED]: 'DELIVERED',
    [S.CANCELLED_BY_USER]: 'CANCELLED',
    [S.CANCELLED_BY_RESTAURANT]: 'REJECTED',
    [S.CANCELLED_BY_ADMIN]: 'CANCELLED',
}[status] ?? 'UNKNOWN');

/** The order of the customer's tracking steps, for a progress bar. */
export const CUSTOMER_TRACKING_STEPS = Object.freeze(['PENDING', 'CONFIRMED', 'PREPARING', 'READY_FOR_PICKUP', 'OUT_FOR_DELIVERY', 'DELIVERED']);
