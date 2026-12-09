/**
 * Does the amount the gateway captured match the order it claims to pay?
 *
 * The HMAC signature on a webhook proves the event came from Razorpay. It proves nothing about the AMOUNT:
 * `payment.captured` carries whatever was captured, and a handler that marks an order paid without comparing
 * accepts underpayment (a Rs 1 capture cleared a Rs 900 order, and the restaurant was dispatched an order nobody
 * had paid for). The same hole existed in wallet top-up: a signature says nothing about the amount either.
 *
 * Money is compared in PAISE, as integers: comparing rupees as floats makes 899.99 + 0.01 !== 900 on some orders
 * and rejects a correct payment.
 */

/** An order total (rupees, possibly fractional) as whole paise. */
export const toPaise = (rupees) => Math.round((Number(rupees) || 0) * 100);

/** Paise back to rupees, exactly (no float drift: 1 paisa is 0.01). */
export const fromPaise = (paise) => Math.round(Number(paise) || 0) / 100;

/**
 * @param {number|string} capturedPaise  `payment.entity.amount` from the provider
 * @param {number} orderTotalRupees      the order's own `pricing.total`
 * @returns {{ matches: boolean, capturedPaise: number, expectedPaise: number, reason: string|null }}
 *
 * `matches: false` is never an error to return to the provider (a non-200 makes Razorpay retry an event that can
 * never succeed): acknowledge it and record the mismatch.
 */
export const capturedAmountMatches = (capturedPaise, orderTotalRupees) => {
    const expectedPaise = toPaise(orderTotalRupees);
    const paid = capturedPaise === null || capturedPaise === undefined || capturedPaise === '' || typeof capturedPaise === 'boolean' ? NaN : Number(capturedPaise);

    if (!Number.isFinite(paid)) return { matches: false, capturedPaise: paid, expectedPaise, reason: 'captured_amount_missing' };
    if (paid !== expectedPaise) {
        // Overpayment is as much a mismatch as underpayment: the payment belongs to another order, or the total
        // changed after checkout. Either way this event must not silently settle it.
        return { matches: false, capturedPaise: paid, expectedPaise, reason: paid < expectedPaise ? 'underpaid' : 'overpaid' };
    }
    return { matches: true, capturedPaise: paid, expectedPaise, reason: null };
};
