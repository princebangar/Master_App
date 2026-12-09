import { round2 } from '../../../../core/pricing/money.js';
import { toPaise, fromPaise } from '../../../../core/ledger/ledger.js';
import { ORDER_STATUS } from '../../../../engines/commerce/orders/orderStatus.js';
import { AFTER_ACCEPT_STATES, COOKING_STATES, DEFAULT_POLICY, normalizeStored } from '../../../../core/settings/cancellationPolicy.js';

/**
 * Who may cancel an order, when, and what it costs: the ONE place that decides. Pure (no database, no clock of its own).
 * The lifecycle (customer cancel, restaurant reject, admin cancel, the stale-order sweep) and the customer's "what will it
 * cost me" quote all call `evaluateCancellation`, so they cannot disagree.
 *
 *   restaurant, admin, system   always allowed, always the whole amount paid comes back, to where it came from
 *   customer                    judged by the policy snapshotted on the order when it was placed (core/settings/
 *                               cancellationPolicy.js; orders from before the policy existed use the shipped default):
 *       allowed?                the status is one the policy lets customers cancel from; after the restaurant accepted,
 *                               also within the accept window and (optionally) not once preparing began
 *       free window             within N minutes of placing: nothing is kept
 *       otherwise, taken out of what the customer paid, in this order, never more than was paid:
 *           1. the restaurant's compensation (percent of the food, items + GST) once cooking began and the customer bears it
 *           2. the delivery fee when a rider is already assigned and the policy retains it
 *           3. the cancellation fee (flat + percent of the total, capped) in the statuses the policy charges it
 *       a platform-borne compensation is NOT taken from the customer: the platform pays the restaurant
 *
 * All money here is INTEGER PAISE. Percentages are applied to rupee amounts and rounded to the paisa (round2) first, so the
 * figure the customer sees is the figure that moves. Nothing paid yet (cash on delivery, or an online order whose payment
 * never arrived) has nothing to refund and nothing to take; what could not be collected is reported as `uncollectedPaise`.
 */

export const paidAmount = (order) => {
    const total = Number(order?.pricing?.total) || 0;
    return order?.payment?.status === 'paid' ? round2(total) : 0;
};

const BEFORE_RIDER_HAS_FOOD = [ORDER_STATUS.PENDING_PAYMENT, ORDER_STATUS.CREATED, ORDER_STATUS.CONFIRMED, ORDER_STATUS.PREPARING, ORDER_STATUS.READY_FOR_PICKUP, ORDER_STATUS.REACHED_PICKUP];
const pct = (rupees, percent) => round2((Number(rupees) || 0) * (Number(percent) || 0) / 100);
const ms = (min) => min * 60_000;

/** When the restaurant accepted (the last move to `confirmed`), or the placing time for an order that has no such record. */
export const acceptedAtOf = (order) => {
    const h = Array.isArray(order?.statusHistory) ? order.statusHistory : [];
    for (let i = h.length - 1; i >= 0; i -= 1) if (h[i]?.to === ORDER_STATUS.CONFIRMED && h[i].at) return new Date(h[i].at);
    return order?.createdAt ? new Date(order.createdAt) : null;
};

export const riderAssigned = (order) => Boolean(order?.dispatch?.deliveryPartnerId) && order?.dispatch?.status === 'accepted';

/** Food value in rupees: items + GST on them (when the prices exclude it). What the kitchen made and cannot resell. */
export const foodValue = (order) => {
    const p = order?.pricing || {};
    // A cart can mix GST-inclusive and exclusive dishes: only the tax charged ON TOP of a price is extra. Orders from before the
    // bill recorded that split fall back to "all of the tax, unless every price included it".
    const onTop = Number(p.bill?.gstOnTopOfItems);
    return round2((Number(p.subtotal) || 0) + (Number.isFinite(onTop) ? onTop : (p.pricesIncludeGst ? 0 : (Number(p.tax) || 0))));
};

const blank = (paidPaise) => ({
    paidPaise, refundPaise: paidPaise, feePaise: 0, restaurantCompensationPaise: 0, platformCompensationPaise: 0,
    deliveryRetainedPaise: 0, uncollectedPaise: 0, compensationPayer: null,
});

/**
 * @param {object} args
 * @param {object} args.order   the order as it stands NOW (orderStatus = the status the cancel comes from)
 * @param {string} args.role    USER | RESTAURANT | ADMIN | SYSTEM
 * @param {object} [args.policy] the policy to judge by (the order's snapshot); defaults to the shipped default
 * @param {Date}   [args.now]
 */
export const evaluateCancellation = ({ order, role, policy = DEFAULT_POLICY, now = new Date() }) => {
    const status = order?.orderStatus;
    const paidPaise = toPaise(paidAmount(order));
    const base = { ...blank(paidPaise), allowed: true, code: null, message: '', until: null, freeUntil: null, free: true, destination: 'original', byRole: role };

    if (role !== 'USER') return { ...base, free: true, destination: normalizeStored(policy).refundDestination };

    const p = normalizeStored(policy);
    const t = now.getTime();
    base.destination = p.refundDestination;
    const deny = (code, message) => ({ ...base, ...blank(paidPaise), allowed: false, code, message, free: false });

    if (!BEFORE_RIDER_HAS_FOOD.includes(status)) return deny('CANNOT_CANCEL', 'The rider already has your order, so it can no longer be cancelled.');
    if (!p.customerCancelStates.includes(status)) {
        return deny('CANNOT_CANCEL', status === ORDER_STATUS.READY_FOR_PICKUP || status === ORDER_STATUS.REACHED_PICKUP
            ? 'Your order is packed and ready, so it can no longer be cancelled.' : 'This order can no longer be cancelled.');
    }
    const afterAccept = AFTER_ACCEPT_STATES.includes(status);
    if (afterAccept) {
        if (!p.allowAfterAccept) return deny('CANNOT_CANCEL', 'The restaurant has accepted your order, so it can no longer be cancelled.');
        if (p.stopWhenPreparing && COOKING_STATES.includes(status)) return deny('CANNOT_CANCEL', 'The kitchen has started preparing your order, so it can no longer be cancelled.');
        if (p.afterAcceptWindowMinutes) {
            const accepted = acceptedAtOf(order);
            if (accepted) {
                base.until = new Date(accepted.getTime() + ms(p.afterAcceptWindowMinutes));
                if (t > base.until.getTime()) return deny('CANCEL_WINDOW_CLOSED', `The ${p.afterAcceptWindowMinutes}-minute window to cancel after the restaurant accepted has ended.`);
            }
        }
    }

    // Free window: counted from placing; the last instant (== the window) is still free.
    const placed = order?.createdAt ? new Date(order.createdAt) : null;
    if (p.freeWindowMinutes > 0 && placed) {
        base.freeUntil = new Date(placed.getTime() + ms(p.freeWindowMinutes));
        if (t <= base.freeUntil.getTime()) return { ...base, free: true };
    }

    // What it costs. Money in paise; each part is rounded to the paisa from rupees first.
    const food = foodValue(order);
    const compWantedPaise = COOKING_STATES.includes(status) ? toPaise(pct(food, p.restaurantCompensationPercent)) : 0;
    const retainWantedPaise = p.riderAssignedDeliveryFee === 'retain' && riderAssigned(order) ? toPaise(order?.pricing?.deliveryFee) : 0;
    let feeWantedPaise = 0;
    if (p.feeStates.includes(status) && (p.feeFlatPaise > 0 || p.feePercent > 0)) {
        feeWantedPaise = p.feeFlatPaise + toPaise(pct(order?.pricing?.total, p.feePercent));
        if (p.feeCapPaise !== null) feeWantedPaise = Math.min(feeWantedPaise, p.feeCapPaise);
    }

    let left = paidPaise;
    const take = (wanted) => { const v = Math.min(wanted, left); left -= v; return v; };
    const out = { ...base };
    if (p.compensationBornBy === 'platform') {
        out.platformCompensationPaise = compWantedPaise; // the platform pays the restaurant; the customer keeps the money
    } else {
        out.restaurantCompensationPaise = take(compWantedPaise);
        out.uncollectedPaise += compWantedPaise - out.restaurantCompensationPaise;
    }
    out.deliveryRetainedPaise = take(retainWantedPaise);
    out.uncollectedPaise += retainWantedPaise - out.deliveryRetainedPaise;
    out.feePaise = take(feeWantedPaise);
    out.uncollectedPaise += feeWantedPaise - out.feePaise;
    out.refundPaise = left;
    out.compensationPayer = compWantedPaise > 0 ? p.compensationBornBy : null;
    out.free = out.feePaise + out.restaurantCompensationPaise + out.platformCompensationPaise + out.deliveryRetainedPaise === 0 && out.uncollectedPaise === 0;
    return out;
};

/** The customer-facing view of an evaluation: rupees at the edge, the reason a cancel is refused, the deadlines. */
export const toCancelQuote = (ev, { policyVersion = 0 } = {}) => {
    const r = (paise) => fromPaise(paise);
    return {
        allowed: ev.allowed,
        code: ev.code,
        message: ev.message,
        until: ev.until,
        freeUntil: ev.freeUntil,
        free: ev.allowed ? ev.free : false,
        paid: r(ev.paidPaise),
        fee: r(ev.feePaise),
        restaurantCompensation: r(ev.restaurantCompensationPaise),
        deliveryFeeKept: r(ev.deliveryRetainedPaise),
        totalDeduction: r(ev.feePaise + ev.restaurantCompensationPaise + ev.deliveryRetainedPaise),
        refundAmount: ev.allowed ? r(ev.refundPaise) : 0,
        refundDestination: ev.destination,
        policyVersion,
    };
};

/** Kept for callers that only want the refund in rupees: the customer's refund under the shipped default policy. */
export const cancellationRefund = (order, byRole, policy = DEFAULT_POLICY) => {
    const ev = evaluateCancellation({ order, role: byRole, policy, now: new Date(0) });
    return ev.allowed ? fromPaise(ev.refundPaise) : 0;
};
