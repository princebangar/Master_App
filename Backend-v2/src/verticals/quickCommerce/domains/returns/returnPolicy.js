import { round2 } from '../../../../core/pricing/money.js';

/**
 * What of a delivered order can be returned, and what it is worth. Pure (no database, no clock of its own).
 *
 * A line is returnable only if the PRODUCT said so when the order was placed (`isReturnable` + `returnDays`, copied onto the order
 * line), so a seller switching returns off later never takes the right away from an order already bought. The window counts from
 * delivery. Free units (BOGO, freebie) and a paid line that earned a free unit cannot be returned.
 *
 * Refund = what the customer paid for those units: price + add-ons, less their share of the discount, plus their share of GST when
 * the prices excluded it. Delivery fee, platform fee, packaging and tip are not refunded.
 */
export const MAX_RETURN_DAYS = 30;
const DAY = 86_400_000;
/** Returns that no longer hold their units: the customer may ask again for these. */
export const RELEASED_STATUSES = Object.freeze(['cancelled']);

export const lineValue = (it) => ((Number(it?.price) || 0) + (Number(it?.addonsTotal) || 0)) * (Number(it?.quantity) || 0);

/** Units already inside a return, by order line index. */
export const unitsHeld = (returns = []) => {
    const held = new Map();
    for (const r of returns) {
        if (RELEASED_STATUSES.includes(r.status)) continue;
        for (const l of r.items || []) held.set(l.lineIndex, (held.get(l.lineIndex) || 0) + (Number(l.quantity) || 0));
    }
    return held;
};

/** Every order line with whether it can be returned now, how many units, until when, and why not. */
export const returnableLines = (order, returns = [], now = new Date()) => {
    const delivered = order?.deliveryState?.deliveredAt ? new Date(order.deliveryState.deliveredAt) : null;
    const items = order?.items || [];
    const held = unitsHeld(returns);
    const gaveFree = new Set(items.filter((i) => i.isBogoFree).map((i) => String(i.bogo?.sourceItemId || i.itemId)));
    return items.map((it, lineIndex) => {
        const days = Number(it.returnDays) || 0;
        const until = delivered && it.isReturnable === true && days > 0 ? new Date(delivered.getTime() + days * DAY) : null;
        const left = Math.max(0, (Number(it.quantity) || 0) - (held.get(lineIndex) || 0));
        let reason = '';
        if (order?.orderStatus !== 'delivered' || !delivered) reason = 'Returns open after delivery';
        else if (it.isReturnable !== true || days <= 0) reason = 'This item is not returnable';
        else if (it.isFreebie || it.isBogoFree || gaveFree.has(String(it.itemId))) reason = 'Items from a free offer cannot be returned';
        else if (now.getTime() > until.getTime()) reason = 'The return window has ended';
        else if (left <= 0) reason = 'Return already requested';
        return {
            lineIndex, itemId: String(it.itemId), variantId: it.variantId || '', name: it.name, variantName: it.variantName || '', image: it.image || '',
            unitPrice: round2((Number(it.price) || 0) + (Number(it.addonsTotal) || 0)), orderedQuantity: Number(it.quantity) || 0,
            returnableQuantity: reason ? 0 : left, returnDays: days, returnUntil: until, eligible: !reason, reason,
        };
    });
};

/**
 * The money of returning `picked` ([{ lineIndex, quantity }]): `refund` to the customer, and `storeShare`, the part the seller gives
 * back (what settlement credited them for those units: goods + GST, less their own discount and the commission). Never negative, and
 * the store never gives back more than the customer receives.
 */
export const returnMoney = (order, picked = []) => {
    const p = order?.pricing || {};
    const subtotal = Number(p.subtotal) || 0;
    const value = picked.reduce((sum, x) => {
        const it = order.items?.[x.lineIndex];
        return it ? sum + lineValue({ ...it, quantity: x.quantity }) : sum;
    }, 0);
    const ratio = subtotal > 0 ? Math.min(1, value / subtotal) : 0;
    const discount = round2((Number(p.discount) || 0) * ratio);
    const tax = p.pricesIncludeGst ? 0 : round2((Number(p.tax) || 0) * ratio);
    const left = Math.max(0, round2((Number(p.total) || 0) - (Number(order?.payment?.refund?.amount) || 0)));
    const refund = Math.min(left, Math.max(0, round2(value - discount + tax)));
    const ownDiscount = p.discountFundedByPlatform ? 0 : discount;
    const commission = round2((Number(p.restaurantCommission) || 0) * ratio);
    const storeShare = Math.min(refund, Math.max(0, round2(value + tax - ownDiscount - commission)));
    return { itemsValue: round2(value), discount, tax, refund, storeShare };
};
