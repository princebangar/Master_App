import { round2, nonNegative, rate } from './money.js';

/**
 * The customer's bill, computed in one place.
 *
 * Every figure the customer is shown, and the order in which they add up. Pure (no
 * database, no request) so the whole bill can be proved in isolation: a change to any
 * line moves what people are charged.
 *
 *     Item amount                                200.00
 *     Packaging charges                           15.00   the restaurant's, or the platform's
 *     Add: GST @ 5%                               10.75   on the food and the packaging
 *     Delivery fee                                25.00   goes to the rider, untaxed
 *     Surge fee                                   10.00   goes to the rider, untaxed
 *     Platform fee                                10.00
 *       Govt. fee @ 18% on the platform fee        1.80
 *     Tip                                         10.00   goes to the rider, untaxed
 *     ------------------------------------------------
 *     Total before tip                           272.55
 *     Round off                                  + 0.45   (on total + tip)
 *     Grand total                                273.00   (with no tip)
 *
 * Rules that are easy to get wrong:
 *
 * PAISE, ROUNDED ONCE. Every line is computed to two decimals and only the grand total is
 * rounded to a whole rupee. Rounding each line as it is computed makes the printed lines
 * fail to add up to the printed total.
 *
 * WHAT IS TAXED. The food and the packaging are one supply and carry the food's GST rate.
 * The platform fee is a service charge with its own, higher rate. The delivery fee, the
 * surge and the tip are the rider's money: taxing them would charge the customer for
 * something the platform never receives.
 *
 * WHAT COMMISSION IS CHARGED ON. `commissionBase`: the listed food, before any coupon and
 * net of any GST inside it. Not the packaging (reimbursed, not earned), not the discount
 * (settled separately), never the tax (collected for the government).
 *
 * INCLUSIVE PRICES ARE A DIFFERENT SUM. 200 x 0.05 is 10, but 200 - 200/1.05 is 9.52.
 * Using the first for an inclusive price overstates the tax on every dish.
 *
 * GST BASE (business decisions, 2026-09-29). GST is worked out on the listed price BEFORE
 * any coupon, whoever funded it. The customer still pays the discounted price; only the
 * base the tax is computed on is the pre-coupon one.
 */

/** A tip is the customer's choice, but not an unbounded one. */
export const MAX_TIP = 5000;

/** GST on a platform/service fee in India. Overridable per deployment. */
export const DEFAULT_PLATFORM_FEE_GST_RATE = 18;

export function normalizeTip(raw) {
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return 0;
    return round2(Math.min(n, MAX_TIP));
}

/**
 * Build the bill.
 *
 * `discount` is applied to the food and the packaging before tax and cannot reach the
 * delivery fee, the surge or the tip, which are the rider's.
 *
 *   pricesIncludeGst             the menu prices already contain GST (restaurant default)
 *   gstInclusiveItemAmount       how much of itemAmount is inclusive; a cart can mix both.
 *                                undefined means "use pricesIncludeGst for all of it"
 *   packagingBelongsToRestaurant the packaging is the restaurant's own per-item charge,
 *                                so an inclusive restaurant's setting reaches it
 *   discountFundedByPlatform     accepted and echoed for settlement; it no longer changes
 *                                the tax base (see GST BASE above)
 */
export function computeBill({
    itemAmount = 0,
    packagingFee = 0,
    deliveryFee = 0,
    platformFee = 0,
    surgeAmount = 0,
    discount = 0,
    tip = 0,
    gstRate = 0,
    platformFeeGstRate = DEFAULT_PLATFORM_FEE_GST_RATE,
    pricesIncludeGst = false,
    gstInclusiveItemAmount = undefined,
    packagingBelongsToRestaurant = false,
    discountFundedByPlatform = false,
} = {}) {
    const items = nonNegative(itemAmount);
    const packaging = nonNegative(packagingFee);
    const delivery = nonNegative(deliveryFee);
    const platform = nonNegative(platformFee);
    const surge = nonNegative(surgeAmount);
    const tipAmount = normalizeTip(tip);

    // A coupon cannot take more than the food and its packaging are worth.
    const appliedDiscount = round2(Math.min(nonNegative(discount), items + packaging));

    // The coupon comes off the food first; only an unusually large one reaches the
    // packaging, and it can never make either line negative.
    const itemsAfterDiscount = round2(Math.max(0, items - appliedDiscount));
    const packagingAfterDiscount = round2(
        Math.max(0, packaging - Math.max(0, appliedDiscount - items)),
    );

    const gstFraction = rate(gstRate) / 100;
    const deTax = (gross) => round2(gross / (1 + gstFraction));
    // A restaurant whose prices include GST has its packaging treated the same way: no
    // GST is added on top of either (business rule, 2026-09-29).
    const packagingIsInclusive = pricesIncludeGst === true;

    // The two halves of the food, and the coupon shared between them in proportion to
    // what each contributed: the order as a whole earned it, and landing it on one tax
    // treatment would change the tax the customer pays for an arbitrary reason.
    const inclusiveItems = gstInclusiveItemAmount === undefined
        ? (pricesIncludeGst ? items : 0)
        : Math.min(nonNegative(gstInclusiveItemAmount), items);
    const exclusiveItems = round2(Math.max(0, items - inclusiveItems));

    const inclusiveShare = items > 0 ? inclusiveItems / items : 0;
    const discountOnInclusive = round2(Math.min(inclusiveItems, appliedDiscount * inclusiveShare));
    const discountOnExclusive = round2(
        Math.min(exclusiveItems, Math.min(appliedDiscount, items) - discountOnInclusive),
    );

    const inclusiveAfterDiscount = round2(Math.max(0, inclusiveItems - discountOnInclusive));
    const exclusiveAfterDiscount = round2(Math.max(0, exclusiveItems - discountOnExclusive));

    // GST inside a GST-inclusive price, worked out on the price BEFORE the coupon (the
    // coupon comes off last, as on the exclusive side). Never more than what is left to
    // pay for that line, so a coupon covering the whole price cannot leave a negative
    // net line.
    const inclusiveItemsTax = round2(Math.min(inclusiveItems - deTax(inclusiveItems), inclusiveAfterDiscount));
    const inclusivePackagingTax = packagingIsInclusive
        ? round2(Math.min(packaging - deTax(packaging), packagingAfterDiscount))
        : 0;

    // The inclusive half has its tax taken out; the exclusive half keeps its price and
    // the tax is added below.
    const netItemAmount = round2(inclusiveAfterDiscount - inclusiveItemsTax + exclusiveAfterDiscount);
    const netPackagingFee = packagingIsInclusive
        ? round2(packagingAfterDiscount - inclusivePackagingTax)
        : packagingAfterDiscount;

    // The same two lines before the coupon, and what the coupon actually took off them,
    // so a summary can print `item - discount + tax` and land exactly on the total.
    const netItemAmountBeforeDiscount = round2(deTax(inclusiveItems) + exclusiveItems);
    const netPackagingFeeBeforeDiscount = packagingIsInclusive ? deTax(packaging) : round2(packaging);
    const discountOnNet = round2(
        (netItemAmountBeforeDiscount + netPackagingFeeBeforeDiscount)
        - (netItemAmount + netPackagingFee),
    );

    // Exclusive prices: GST is added on the full price, before the coupon. Inclusive
    // prices: nothing is added; the GST shown is the part inside the full listed price.
    const exclusiveTaxBase = exclusiveItems;
    const packagingTaxBase = round2(packaging);

    const taxOnItems = inclusiveItemsTax + (exclusiveTaxBase * gstFraction);
    const taxOnPackaging = packagingIsInclusive
        ? inclusivePackagingTax
        : packagingTaxBase * gstFraction;

    // `chargedFoodNet` is what the customer pays for the food; `taxableAmount` is what
    // the tax is calculated on. Kept separate so a coupon can reduce the bill without
    // reducing the tax due on the supply.
    const chargedFoodNet = round2(netItemAmount + netPackagingFee);
    const taxableAmount = round2(
        exclusiveTaxBase
        + deTax(inclusiveItems)
        + (packagingIsInclusive ? deTax(packagingTaxBase) : packagingTaxBase),
    );
    const gstOnItems = round2(taxOnItems + taxOnPackaging);

    const platformFeeGst = round2(platform * (rate(platformFeeGstRate) / 100));

    const totalBeforeTip = round2(
        chargedFoodNet + gstOnItems + delivery + surge + platform + platformFeeGst,
    );
    const payableBeforeRounding = round2(totalBeforeTip + tipAmount);

    // Only the final figure is rounded, so the printed lines add up to the printed total
    // once the round-off line is read.
    const grandTotal = Math.max(0, Math.round(payableBeforeRounding));
    const roundOff = round2(grandTotal - payableBeforeRounding);

    return {
        /** The food as listed, before any coupon. */
        itemAmount: round2(items),
        /** The packaging as listed, before any coupon. */
        packagingFee: round2(packaging),
        discount: appliedDiscount,
        /** True when the WHOLE food total was inclusive of GST; false for a mixed cart. */
        pricesIncludeGst: items > 0 ? inclusiveItems >= items - 0.005 : pricesIncludeGst === true,
        /** How much of `itemAmount` already contained its tax. */
        gstInclusiveItemAmount: round2(inclusiveItems),
        /** Food plus packaging after the coupon, before tax is separated out. */
        listedFoodAmount: round2(itemsAfterDiscount + packagingAfterDiscount),
        /** The "Item amount" line: food after any coupon, net of GST. */
        netItemAmount,
        /** The "Packaging charges" line, net of GST. */
        netPackagingFee,
        netItemAmountBeforeDiscount,
        netPackagingFeeBeforeDiscount,
        /** What the coupon took off those two. Never print `discount` beside them. */
        discountOnNet,
        /** The base the food GST is charged on: always the pre-coupon value. */
        taxableAmount,
        gstOnPreDiscountValue: appliedDiscount > 0 && (items > 0 || packaging > 0),
        gstRate: rate(gstRate),
        gstOnItems,
        /**
         * The part of `gstOnItems` charged ON TOP of a price (exclusive prices), as opposed to the part already inside an
         * inclusive price. Settlement pays the restaurant only the on-top part: the inside part is already in `itemAmount`.
         */
        gstOnTopOfItems: round2(exclusiveTaxBase * gstFraction),
        gstOnTopOfPackaging: packagingIsInclusive ? 0 : round2(packagingTaxBase * gstFraction),
        /** What restaurant commission is charged on. */
        commissionBase: netItemAmountBeforeDiscount,
        // The customer sees one "Delivery fee" line with the zone surge inside it, so
        // surgeAmount here is 0 and the split is kept in the two fields below. Except
        // when delivery itself is free: the apps print "FREE" whatever the amount, so a
        // surge folded in there would be charged but never shown.
        deliveryFee: delivery > 0 ? round2(delivery + surge) : round2(delivery),
        surgeAmount: delivery > 0 ? 0 : round2(surge),
        deliveryFeeBeforeSurge: round2(delivery),
        surgeIncludedInDeliveryFee: delivery > 0 ? round2(surge) : 0,
        platformFee: round2(platform),
        platformFeeGstRate: rate(platformFeeGstRate),
        platformFeeGst,
        tip: tipAmount,
        totalBeforeTip,
        payableBeforeRounding,
        roundOff,
        grandTotal,
        discountFundedByPlatform: discountFundedByPlatform === true,
        packagingBelongsToRestaurant: packagingBelongsToRestaurant === true,
    };
}

/**
 * Does the bill add up? Every line the customer is shown, summed. If this is false the
 * bill on screen contradicts the amount being charged, which is the one failure a
 * customer always notices.
 */
export function billAddsUp(bill = {}) {
    const sum = round2(
        Number(bill.netItemAmount ?? bill.taxableAmount ?? 0)
        + Number(bill.netPackagingFee || 0)
        + Number(bill.gstOnItems || 0)
        + Number(bill.deliveryFee || 0)
        + Number(bill.surgeAmount || 0)
        + Number(bill.platformFee || 0)
        + Number(bill.platformFeeGst || 0)
        + Number(bill.tip || 0)
        + Number(bill.roundOff || 0),
    );
    return Math.abs(sum - Number(bill.grandTotal || 0)) < 0.005;
}
