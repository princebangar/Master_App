/**
 * Money helpers shared by every price calculation.
 *
 * Amounts are rupees with two decimals, rounded once per line with round2. This is the
 * representation the live order documents already use (pricing.total, pricing.deliveryFee,
 * ...), so the bill computed here is byte-for-byte what the old backend charged. Converting
 * the bill to integer paise would change the rounding on some orders, so it is deliberately
 * not done here; new ledger entries are written in integer paise (core/ledger).
 */

export const round2 = (value) => {
    const n = Number(value);
    if (!Number.isFinite(n)) return 0;
    return Math.round((n + Number.EPSILON) * 100) / 100;
};

/** A finite number above zero, else 0. NaN, Infinity, null and negatives all become 0. */
export const nonNegative = (value) => {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? n : 0;
};

/** A percentage clamped to 0..100; anything unusable is 0. */
export const rate = (value) => {
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0) return 0;
    return Math.min(n, 100);
};
