/**
 * The bulk-order setting's vocabulary, its validator and the pure "is this order bulk?" rule.
 *
 * Kept apart from the settings resolver for the same reason as pickupSetting.js: the registry imports the validator, so this file
 * must not import the resolver back.
 *
 * What "bulk" means here: the ORDER (not a product) crosses a size line. Slab pricing is a separate, per-variant thing
 * (core/pricing/bulkSlabs.js) and does NOT make an order bulk by itself; a bulk order is the one that needs different handling
 * (seller approval, a bigger vehicle, the bulk pickup-proof method).
 */
import { VEHICLE_TYPE_KEYS } from '../riders/riderDocs.js';

export const BULK_KEY = 'orders.bulk';

export const BULK_DEFAULTS = Object.freeze({
    enabled: false,
    minAmount: null, // order subtotal at or above this makes the order bulk; null = amount is not a trigger
    minQuantity: null, // ONE line (same item and size) at or above this makes it bulk; null = quantity is not a trigger
    requiresApproval: true, // the seller must accept before the order goes on
    approvalTimeoutMin: 10, // minutes the seller has; after that the order is cancelled and refunded
    maxDiscountPercent: 15, // the deepest slab discount a seller may set, as a percent off the normal price
    allowedVehicleTypes: Object.freeze([]), // empty = any rider; otherwise only these vehicle types are offered a bulk order
    bulkDeliveryFee: null, // null = the normal delivery fee applies
});

const fail = (message) => { const err = new Error(message); err.statusCode = 400; throw err; };

const optionalNumber = (raw, label, { min = 0, max = Infinity, integer = false } = {}) => {
    if (raw === undefined || raw === null || raw === '') return null;
    const n = Number(raw);
    if (!Number.isFinite(n) || n < min || n > max || (integer && !Number.isInteger(n))) {
        fail(`${label} must be ${integer ? 'a whole number' : 'a number'} between ${min} and ${max === Infinity ? 'no limit' : max}`);
    }
    return n;
};

/** The shape stored for the setting. Throws a 400 whose message the admin can act on. */
export const normalizeBulkSetting = (raw) => {
    const v = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const enabled = v.enabled === true;
    const minAmount = optionalNumber(v.minAmount, 'Minimum order amount', { min: 1, max: 10_000_000 });
    const minQuantity = optionalNumber(v.minQuantity, 'Minimum quantity of one item', { min: 2, max: 100_000, integer: true });
    const approvalTimeoutMin = optionalNumber(v.approvalTimeoutMin, 'Approval time limit (minutes)', { min: 1, max: 1440, integer: true }) ?? BULK_DEFAULTS.approvalTimeoutMin;
    const maxDiscountPercent = optionalNumber(v.maxDiscountPercent, 'Maximum slab discount (%)', { min: 0, max: 90 }) ?? BULK_DEFAULTS.maxDiscountPercent;
    const bulkDeliveryFee = optionalNumber(v.bulkDeliveryFee, 'Bulk delivery fee', { min: 0, max: 100_000 });
    if (v.allowedVehicleTypes !== undefined && v.allowedVehicleTypes !== null && !Array.isArray(v.allowedVehicleTypes)) fail('Allowed vehicle types must be a list');
    const allowedVehicleTypes = [...new Set((v.allowedVehicleTypes || []).map((t) => String(t).trim().toLowerCase()).filter(Boolean))];
    // A name no rider has would make every bulk order undeliverable, so an unknown type is refused rather than saved.
    const unknown = allowedVehicleTypes.filter((t) => !VEHICLE_TYPE_KEYS.includes(t));
    if (unknown.length) fail(`Unknown vehicle type: ${unknown.join(', ')}. Choose from: ${VEHICLE_TYPE_KEYS.join(', ')}`);
    if (enabled && minAmount === null && minQuantity === null) fail('Set a minimum order amount or a minimum quantity, or no order will ever count as bulk');
    return {
        enabled,
        minAmount,
        minQuantity,
        requiresApproval: v.requiresApproval !== false,
        approvalTimeoutMin,
        maxDiscountPercent,
        allowedVehicleTypes,
        bulkDeliveryFee,
    };
};

/**
 * Is this order a bulk order? Pure: no database, no clock.
 *   setting  a normalized bulk setting (or anything normalizeBulkSetting accepts)
 *   order    { subtotal, lines: [{ quantity }] }; each line is ONE item+size, so 20 different items of 1 each is NOT bulk
 * Returns { bulk, reason } where reason is 'amount' | 'quantity' | null.
 */
export const classifyOrder = (setting, { subtotal = 0, lines = [] } = {}) => {
    const s = setting && setting.minAmount !== undefined ? setting : normalizeBulkSetting(setting);
    if (!s.enabled) return { bulk: false, reason: null };
    if (s.minAmount !== null && Number(subtotal) >= s.minAmount) return { bulk: true, reason: 'amount' };
    if (s.minQuantity !== null && lines.some((l) => Number(l?.quantity) >= s.minQuantity)) return { bulk: true, reason: 'quantity' };
    return { bulk: false, reason: null };
};
