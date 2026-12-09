/**
 * Food packaging charge: how the fee is configured, stored on menu items, and turned into
 * money at checkout. Pure.
 *
 * Admin picks who owns the charge (food fee settings -> packagingCharge):
 *   ADMIN      a flat charge set by admin, kept by the platform: once per order, or once
 *              per `adminItemsPerCharge` items when that is set.
 *   RESTAURANT each restaurant sets a charge on its own menu items (with a per-item
 *              toggle) covering `unitsPerCharge` units of that item; the money goes to
 *              the restaurant.
 *
 * "Per N" means blocks: with N = 3, 1-3 units pay one charge, 4-6 two, 7-9 three, i.e.
 * ceil(quantity / N) charges. N = 1 is a charge per unit.
 *
 * Nothing here reads client input: order lines are stamped from the DB menu item before
 * pricing runs.
 */

export const PACKAGING_MODES = Object.freeze({
    ADMIN: 'ADMIN',
    RESTAURANT: 'RESTAURANT',
});

const roundCurrency = (value) => {
    const num = Number(value);
    if (!Number.isFinite(num)) return 0;
    return Number(num.toFixed(2));
};

/** Admin config, with safe defaults when fee settings have never been saved. */
export function normalizePackagingConfig(feeSettingsDoc = null) {
    const raw = feeSettingsDoc?.packagingCharge || {};
    const mode = String(raw.mode || '').trim().toUpperCase() === PACKAGING_MODES.RESTAURANT
        ? PACKAGING_MODES.RESTAURANT
        : PACKAGING_MODES.ADMIN;

    return {
        isEnabled: raw.isEnabled === true,
        mode,
        adminChargePerOrder: Math.max(0, Number(raw.adminChargePerOrder) || 0),
        adminItemsPerCharge: Math.max(0, Math.floor(Number(raw.adminItemsPerCharge) || 0)),
    };
}

/** How many units of this item one packaging charge covers (1 = per unit). */
export function resolveItemPackagingUnits(foodDoc = null) {
    const n = Math.floor(Number(foodDoc?.packagingCharge?.unitsPerCharge) || 1);
    return n >= 1 ? n : 1;
}

/** Per-unit charge a stored menu item contributes; 0 when the item opted out. */
export function resolveItemPackagingAmount(foodDoc = null) {
    const charge = foodDoc?.packagingCharge;
    if (!charge || charge.isEnabled !== true) return 0;
    return Math.max(0, Number(charge.amount) || 0);
}

/** ceil(quantity / perCharge) charges; quantity 0 pays nothing. */
const chargesFor = (quantity, perCharge) =>
    quantity > 0 ? Math.ceil(quantity / Math.max(1, perCharge)) : 0;

/**
 * Order-level packaging fee. `items` are checkout lines already stamped with
 * `foodPackagingCharge` (per unit) and `foodPackagingUnits`.
 */
export function computeFoodPackagingFee({ items = [], config = null } = {}) {
    const packagingConfig = config || normalizePackagingConfig(null);
    const lines = Array.isArray(items) ? items : [];

    if (!packagingConfig.isEnabled || lines.length === 0) {
        return { packagingFee: 0, packagingMode: '' };
    }

    if (packagingConfig.mode === PACKAGING_MODES.ADMIN) {
        const perOrder = packagingConfig.adminChargePerOrder;
        const every = packagingConfig.adminItemsPerCharge;
        const totalQty = lines.reduce((s, it) => s + Math.max(0, Number(it?.quantity) || 0), 0);
        return {
            packagingFee: roundCurrency(every > 0 ? perOrder * chargesFor(totalQty, every) : perOrder),
            packagingMode: PACKAGING_MODES.ADMIN,
        };
    }

    // One item ordered in two sizes is still one item: its quantities are pooled before
    // the blocks are counted, so 2 small + 1 large at "one charge per 3" pays one charge.
    const pooled = new Map();
    for (const item of lines) {
        const perCharge = Math.max(0, Number(item?.foodPackagingCharge) || 0);
        if (!perCharge) continue;
        const units = Math.max(1, Math.floor(Number(item?.foodPackagingUnits) || 1));
        const key = `${String(item?.itemId || item?.foodId || item?.name || '')}|${perCharge}|${units}`;
        const entry = pooled.get(key) || { perCharge, units, quantity: 0 };
        entry.quantity += Math.max(0, Number(item?.quantity) || 0);
        pooled.set(key, entry);
    }
    let total = 0;
    for (const { perCharge, units, quantity } of pooled.values()) total += perCharge * chargesFor(quantity, units);

    return { packagingFee: roundCurrency(total), packagingMode: PACKAGING_MODES.RESTAURANT };
}
