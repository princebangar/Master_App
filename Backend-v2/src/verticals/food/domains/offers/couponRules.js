/**
 * Does this coupon apply to this order, and how much does it take off? Pure: every fact it needs is
 * passed in, so every rule can be tested without a database.
 *
 * The reasons are written for the CUSTOMER, in the order they should be shown (the first failing rule
 * wins). The app used to say only "not applicable", so a first-order coupon tried on an account with
 * past orders looked like a broken coupon.
 *
 * What is counted as a "use" is decided by the caller (orders that actually happened: paid or cash,
 * and not cancelled), because an online checkout abandoned at the payment sheet leaves an order behind
 * for good and must not spend a first-order coupon.
 */

/** Statuses of orders that are not a use of a coupon and not a "first order": never paid for, or cancelled. */
export const ORDER_STATUSES_NOT_COUNTED_FOR_COUPONS = Object.freeze([
    'pending_payment',
    'cancelled_by_user',
    'cancelled_by_restaurant',
    'cancelled_by_admin',
]);

export const normalizeCouponCode = (raw) => (raw === null || raw === undefined || typeof raw === 'object' ? '' : String(raw).trim().toUpperCase());

const num = (v, fallback = 0) => {
    const n = Number(v);
    return v !== null && v !== undefined && v !== '' && typeof v !== 'boolean' && Number.isFinite(n) ? n : fallback;
};

/**
 * The discount an offer gives on a subtotal, in whole rupees, never more than the subtotal.
 * Percentage: the percentage, capped by maxDiscount when one is set (0 or null means no cap).
 */
export function computeCouponDiscount(offer, subtotal) {
    const base = Math.max(0, num(subtotal));
    if (offer?.discountType === 'percentage') {
        const percent = Math.min(100, Math.max(0, num(offer.discountValue)));
        const raw = base * (percent / 100);
        const cap = num(offer.maxDiscount);
        const capped = cap > 0 ? Math.min(raw, cap) : raw;
        return Math.max(0, Math.min(base, Math.floor(capped)));
    }
    return Math.max(0, Math.min(base, Math.floor(Math.max(0, num(offer?.discountValue)))));
}

/**
 * @param {object} args
 * @param {object|null} args.offer           the coupon document, or null when no such code exists
 * @param {string} args.restaurantId         the restaurant the order is with
 * @param {number} args.subtotal             the paid item subtotal
 * @param {Date}   [args.now]
 * @param {number|null} [args.usageLimit]    total-use limit, ALREADY tightened by the platform ceiling (null = unlimited)
 * @param {number|null} [args.perUserLimit]  per-customer limit, already tightened (null = unlimited)
 * @param {number} [args.perUserUsed]        this customer's counted orders that used this code
 * @param {number} [args.previousOrders]     this customer's counted orders of any kind (for first-order coupons)
 * @returns {{ allowed: boolean, discount: number, reason: string|null, fundedByPlatform: boolean }}
 */
export function evaluateCoupon({ offer, restaurantId, subtotal, itemLines = null, now = new Date(), usageLimit = null, perUserLimit = null, perUserUsed = 0, previousOrders = 0 } = {}) {
    const no = (reason) => ({ allowed: false, discount: 0, reason, fundedByPlatform: false });
    if (!offer) return no('This coupon code does not exist.');

    const at = now instanceof Date ? now : new Date(now);
    // A coupon for particular dishes counts (and discounts) only those lines of the cart.
    const dishIds = (offer.itemIds || []).map(String);
    const eligible = dishIds.length && Array.isArray(itemLines) ? itemLines.filter((l) => dishIds.includes(String(l.itemId))) : null;
    if (eligible && !eligible.length) return no('This coupon is for particular dishes, and none of them is in your cart.');
    const base = Math.max(0, eligible ? eligible.reduce((a, l) => a + num(l.amount), 0) : num(subtotal));
    const minOrder = Math.max(0, num(offer.minOrderValue));

    if (offer.endDate && !(at < new Date(offer.endDate))) return no('This coupon has expired.');
    if (offer.status !== 'active') return no('This coupon is not available right now.');
    if (offer.startDate && !(at >= new Date(offer.startDate))) return no('This coupon is not active yet.');

    const outlets = (offer.restaurantIds?.length ? offer.restaurantIds : [offer.restaurantId]).filter(Boolean).map(String);
    if (offer.restaurantScope === 'selected' && !outlets.includes(String(restaurantId || ''))) {
        return no('This coupon is not valid for this restaurant.');
    }
    if ((offer.customerScope === 'first-time' || offer.isFirstOrderOnly === true) && num(previousOrders) > 0) {
        return no('This coupon is only for your first order.');
    }
    if (!(base >= minOrder)) {
        return no(`Add items worth Rs ${Math.ceil(minOrder - base)} more to use this coupon (minimum order Rs ${minOrder}).`);
    }
    if (perUserLimit !== null && perUserLimit !== undefined && num(perUserUsed) >= num(perUserLimit)) {
        return no('You have already used this coupon the maximum number of times.');
    }
    if (usageLimit !== null && usageLimit !== undefined && num(offer.usedCount) >= num(usageLimit)) {
        return no('This coupon has reached its usage limit.');
    }

    const discount = computeCouponDiscount(offer, base);
    // A coupon that takes nothing off (a 0 value, or a tiny percentage of a small cart) is not "applied":
    // showing "coupon applied, you save ₹0" reads as a broken coupon.
    if (discount <= 0) return no('This coupon does not give a discount on this order.');

    // Who pays for it decides what the settlement does: an admin-created coupon is platform-funded.
    return { allowed: true, discount, reason: null, fundedByPlatform: offer.createdByRole !== 'RESTAURANT' };
}
