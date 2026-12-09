import { round2 } from '../pricing/money.js';

/**
 * The payment's own lifecycle, kept apart from the order's. Pure.
 *
 * The values are the ones already stored in `payment.status`:
 *   cod_pending  cash on delivery, nothing collected yet
 *   created      an online payment was started
 *   pending_qr   a QR payment is waiting to be scanned
 *   authorized   the bank reserved the amount; not yet captured
 *   paid         captured
 *   failed       the attempt failed
 *   refunded     fully refunded
 * and `payment.refund.status`: none | pending | processed | failed.
 *
 * GATEWAY EVENTS ARRIVE LATE, TWICE AND OUT OF ORDER. A "failed" event that was delayed must not
 * overwrite a "paid" the app already verified, and the same event delivered twice must do
 * nothing the second time. So every status has a rank and an event only moves a payment
 * FORWARD:
 *
 *      created / pending_qr  <  authorized  <  failed*  <  paid  <  refunded
 *
 *   * `failed` ranks below `paid` because a customer can retry on the same gateway order: a
 *     payment.failed followed by a payment.captured is a normal, successful ending, while a
 *     "failed" arriving AFTER "paid" is a stale event. `failed` does rank above `authorized`:
 *     an authorisation that fails to capture has failed.
 */

export const PAYMENT_STATUS = Object.freeze({
    COD_PENDING: 'cod_pending',
    CREATED: 'created',
    PENDING_QR: 'pending_qr',
    AUTHORIZED: 'authorized',
    PAID: 'paid',
    FAILED: 'failed',
    REFUNDED: 'refunded',
});

const P = PAYMENT_STATUS;

const RANK = Object.freeze({
    [P.COD_PENDING]: 0,
    [P.CREATED]: 0,
    [P.PENDING_QR]: 0,
    [P.AUTHORIZED]: 1,
    [P.FAILED]: 2,
    [P.PAID]: 3,
    [P.REFUNDED]: 4,
});

export const isKnownPaymentStatus = (s) => Object.hasOwn(RANK, s);

/**
 * What a gateway event does to a payment already in `current`.
 * @returns {{ status: string, changed: boolean, reason: string }} `status` is what to store.
 *   changed:false means "ignore this event": it was a duplicate or stale.
 */
export const applyPaymentEvent = (current, incoming) => {
    if (!isKnownPaymentStatus(incoming)) return { status: current, changed: false, reason: 'unknown status' };
    if (current == null || current === '') return { status: incoming, changed: true, reason: 'first status' };
    if (!isKnownPaymentStatus(current)) return { status: incoming, changed: true, reason: 'replaces an unrecognised status' };
    if (current === incoming) return { status: current, changed: false, reason: 'duplicate' };
    // COD only ever becomes paid (collected) or refunded; it is not an online attempt.
    if (current === P.COD_PENDING && ![P.PAID, P.REFUNDED].includes(incoming)) {
        return { status: current, changed: false, reason: 'a cash order has no online attempt' };
    }
    if (RANK[incoming] > RANK[current]) return { status: incoming, changed: true, reason: 'moved forward' };
    return { status: current, changed: false, reason: 'stale: already further along' };
};

/** A payment a restaurant may be paid for / a delivery may complete against. */
export const isSettled = (status) => status === P.PAID;

export const REFUND_STATUS = Object.freeze({ NONE: 'none', PENDING: 'pending', PROCESSED: 'processed', FAILED: 'failed' });

/**
 * How much more of a captured payment may still be refunded, and whether a request fits.
 * Cumulative: two partial refunds plus a full one must never add up to more than was captured,
 * and a refund that is still pending counts as already spoken for.
 *
 * @param {number} captured   what the gateway captured
 * @param {number} alreadyRefunded  processed + still-pending refunds
 * @param {number} requested  the new refund
 */
export const checkRefund = (captured, alreadyRefunded, requested) => {
    const cap = round2(captured);
    // A negative "already refunded" would widen the limit past what was captured.
    const done = Math.max(0, round2(alreadyRefunded));
    const ask = round2(requested);
    if (!(cap > 0)) return { ok: false, reason: 'Nothing was captured, so there is nothing to refund', remaining: 0 };
    if (!(ask > 0)) return { ok: false, reason: 'The refund amount must be more than zero', remaining: round2(Math.max(0, cap - done)) };
    const remaining = round2(Math.max(0, cap - done));
    if (ask > remaining) {
        return {
            ok: false,
            reason: remaining > 0
                ? `Only ₹${remaining} can still be refunded on this payment`
                : 'This payment has already been fully refunded',
            remaining,
        };
    }
    return { ok: true, reason: '', remaining: round2(remaining - ask), isFull: round2(done + ask) >= cap };
};

/** FULL, PARTIAL or NONE, from the amounts. The live data stores the amount, not a flag. */
export const refundKind = (captured, refunded) => {
    const cap = round2(captured);
    const done = round2(refunded);
    if (!(done > 0)) return 'NONE';
    return done >= cap ? 'FULL' : 'PARTIAL';
};
