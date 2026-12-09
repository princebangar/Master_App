/**
 * Quantity slabs on one item size: "6+ units cost 240 each, 12+ cost 230 each".
 *
 * Pure: no database. The server calls priceForQuantity() at quote time from the stored slabs and the stored normal price, never
 * from anything the app sent, and a slab only ever lowers a price.
 */
const round2 = (n) => Math.round(n * 100) / 100;
const fail = (message) => { const err = new Error(message); err.statusCode = 400; throw err; };

/**
 * Validate and normalize the slabs a seller or admin typed.
 *   slabs               [{ minQty, unitPrice }] in any order
 *   basePrice           the size's normal price; every slab must be below it
 *   maxDiscountPercent  the deepest discount allowed (percent off basePrice); null = no ceiling
 * Returns the slabs sorted by minQty. Throws a 400 whose message names the row to fix.
 */
export const normalizeSlabs = (slabs, { basePrice, maxDiscountPercent = null } = {}) => {
    if (slabs === undefined || slabs === null) return [];
    if (!Array.isArray(slabs)) fail('Bulk pricing must be a list of slabs');
    if (slabs.length > 10) fail('A size can have at most 10 bulk slabs');
    const base = Number(basePrice);
    if (!Number.isFinite(base) || base < 0) fail('The normal price is needed to check the bulk slabs');
    const rows = slabs.map((s, i) => {
        const minQty = Number(s?.minQty);
        const unitPrice = Number(s?.unitPrice);
        if (!Number.isInteger(minQty) || minQty < 2) fail(`Slab ${i + 1}: the quantity must be a whole number of 2 or more`);
        if (!Number.isFinite(unitPrice) || unitPrice < 0) fail(`Slab ${i + 1}: the price must be a number of 0 or more`);
        return { minQty, unitPrice: round2(unitPrice) };
    }).sort((a, b) => a.minQty - b.minQty);
    const floor = maxDiscountPercent === null || maxDiscountPercent === undefined ? 0 : round2(base * (1 - Number(maxDiscountPercent) / 100));
    let previous = base;
    rows.forEach((row, i) => {
        if (i > 0 && row.minQty === rows[i - 1].minQty) fail(`Two slabs start at ${row.minQty} units`);
        if (row.unitPrice >= previous) fail(`Slab ${i + 1} (${row.minQty}+ units): the price must be lower than ${previous}`);
        if (row.unitPrice < floor) fail(`Slab ${i + 1} (${row.minQty}+ units): the discount is more than the allowed ${maxDiscountPercent}% (lowest price allowed is ${floor})`);
        previous = row.unitPrice;
    });
    return rows;
};

/**
 * The price of one unit when `quantity` units of this size are bought. The highest slab the quantity reaches, else the normal
 * price. Never returns more than basePrice, so a stray slab above the price cannot raise it.
 */
export const priceForQuantity = (slabs, basePrice, quantity) => {
    const base = Number(basePrice);
    const qty = Number(quantity);
    let price = base;
    if (Array.isArray(slabs) && Number.isFinite(qty)) {
        for (const s of slabs) {
            if (qty >= s.minQty && s.unitPrice < price) price = s.unitPrice;
        }
    }
    return Math.min(round2(price), base);
};

/** What one line costs and saves: { unitPrice, lineTotal, saving, slab } (slab = the minQty applied, or null). */
export const priceLine = (slabs, basePrice, quantity) => {
    const unitPrice = priceForQuantity(slabs, basePrice, quantity);
    const base = Number(basePrice);
    const slab = unitPrice < base ? (slabs || []).filter((s) => Number(quantity) >= s.minQty && s.unitPrice === unitPrice).map((s) => s.minQty).pop() ?? null : null;
    return { unitPrice, lineTotal: round2(unitPrice * quantity), saving: round2((base - unitPrice) * quantity), slab };
};

/**
 * The slabs to store for one size on a save.
 *   sent   what the form sent: undefined = "this form does not know about slabs", so the size keeps what it has
 *          (a form that predates bulk pricing must not wipe a seller's slabs); [] or null = clear them; a list = validate and replace
 *   prior  the slabs the size has now
 */
export const mergeSlabs = ({ sent, prior, price, maxDiscountPercent = null }) => {
    if (sent === undefined) return (prior || []).map((s) => ({ minQty: s.minQty, unitPrice: s.unitPrice }));
    return normalizeSlabs(sent, { basePrice: price, maxDiscountPercent });
};
