import crypto from 'node:crypto';

/**
 * The order cancellation / refund policy: its shape, its validation and its defaults. Pure, no database.
 *
 * ONE object, stored as the registry setting `orders.cancellationPolicy` (see registry.js), edited in the admin panel and
 * snapshotted onto every order when it is placed, so a later edit never changes an order that already exists.
 *
 * MONEY. Stored in integer PAISE (`feeFlatPaise`, `feeCapPaise`); the panel talks rupees (`feeFlat`, `feeCap`) and
 * `fromEdge` / `toEdge` convert at the boundary. Percentages are plain numbers with at most 2 decimals.
 *
 * THE DEFAULT IS TODAY'S BEHAVIOUR (no fee; the food is kept once the kitchen is cooking; nothing once it is packed), so
 * shipping this changes nothing until an admin changes it.
 *
 * Fields
 *   customerCancelStates               order statuses a CUSTOMER may cancel from (pending_payment and created are always in)
 *   allowAfterAccept / afterAcceptWindowMinutes / stopWhenPreparing
 *                                      the three knobs the "Order cancellation" and Master pages edit. After the restaurant
 *                                      accepts, the customer may cancel only if allowAfterAccept, only within the window
 *                                      (null = no limit) counted from acceptance, and not once preparing if stopWhenPreparing
 *   freeWindowMinutes                  minutes after PLACING in which a customer cancel is free (no fee, no food kept);
 *                                      the status must still be one the customer may cancel from
 *   feePercent, feeFlatPaise, feeCapPaise   cancellation fee = flat + percent of the order total, capped (null = no cap)
 *   feeStates                          the statuses a fee is charged in (default: once the restaurant has accepted)
 *   restaurantCompensationPercent      % of the food value paid to the restaurant when the customer cancels once cooking began
 *   compensationBornBy                 'customer' (taken from the refund) or 'platform' (the customer gets it back)
 *   riderAssignedDeliveryFee           'refund' | 'retain': the delivery fee when a rider is already assigned
 *   refundDestination                  'original' (card/UPI/wallet it came from) | 'wallet' (the customer's wallet)
 *
 * Restaurant, admin and system cancellations ignore all of this and refund everything.
 */

// The statuses the order engine lets a CUSTOMER cancel from at all (engines/commerce/orders/orderStatus.js). A packed order or
// one the rider has can never be made cancellable by a setting: that is the engine's rule, not a policy.
export const CANCELLABLE_STATES = Object.freeze(['pending_payment', 'created', 'confirmed', 'preparing']);
export const ALWAYS_CANCELLABLE = Object.freeze(['pending_payment', 'created']);
/** Statuses after the restaurant has accepted. */
export const AFTER_ACCEPT_STATES = Object.freeze(['confirmed', 'preparing']);
/** Statuses in which the kitchen has started (food that cannot be resold). */
export const COOKING_STATES = Object.freeze(['preparing']);

export const DEFAULT_POLICY = Object.freeze({
    version: 0,
    customerCancelStates: Object.freeze(['pending_payment', 'created', 'confirmed', 'preparing']),
    allowAfterAccept: true,
    afterAcceptWindowMinutes: null,
    stopWhenPreparing: false,
    freeWindowMinutes: 0,
    feePercent: 0,
    feeFlatPaise: 0,
    feeCapPaise: null,
    feeStates: AFTER_ACCEPT_STATES,
    restaurantCompensationPercent: 100,
    compensationBornBy: 'customer',
    riderAssignedDeliveryFee: 'refund',
    refundDestination: 'original',
});

const EDGE_ONLY = ['feeFlat', 'feeCap'];
const KNOWN = new Set([...Object.keys(DEFAULT_POLICY), ...EDGE_ONLY]);
const bad = (m) => { throw new Error(m); };

const num = (v, name) => {
    if (typeof v === 'boolean' || Array.isArray(v) || v === '' || v === null || v === undefined) bad(`${name} must be a number`);
    const n = Number(v);
    if (!Number.isFinite(n)) bad(`${name} must be a number`);
    return n;
};
const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
const toPaise = (rupees) => Math.round((rupees + Number.EPSILON) * 100);
const bool = (v, name) => {
    if (typeof v === 'boolean') return v;
    const s = String(v).toLowerCase();
    if (['true', '1', 'yes', 'on'].includes(s)) return true;
    if (['false', '0', 'no', 'off'].includes(s)) return false;
    return bad(`${name} must be true or false`);
};
const intIn = (v, name, min, max) => {
    const n = num(v, name);
    if (!Number.isInteger(n) || n < min || n > max) bad(`${name} must be a whole number from ${min} to ${max}`);
    return n;
};
const statesIn = (v, name, allowed) => {
    if (!Array.isArray(v)) bad(`${name} must be a list of order statuses`);
    const out = [];
    for (const s of v) {
        if (typeof s !== 'string' || !allowed.includes(s)) bad(`${name}: "${String(s).slice(0, 40)}" is not a status a customer can cancel from. Allowed: ${allowed.join(', ')}`);
        if (!out.includes(s)) out.push(s);
    }
    return out;
};

/**
 * Validate and normalise a policy. Accepts rupees (`feeFlat`, `feeCap`) or paise (`feeFlatPaise`, `feeCapPaise`), never
 * both for one field. `base` is what the keys you did not send keep (a partial update); `version` is never taken from the
 * caller, the store stamps it.
 */
export function normalizePolicy(input, base = DEFAULT_POLICY) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) bad('The cancellation policy must be an object');
    for (const k of Object.keys(input)) if (!KNOWN.has(k)) bad(`Unknown cancellation policy field "${String(k).slice(0, 40)}"`);
    const has = (k) => Object.hasOwn(input, k) && input[k] !== undefined;
    const out = { ...base, customerCancelStates: [...base.customerCancelStates], feeStates: [...base.feeStates] };

    if (has('customerCancelStates')) out.customerCancelStates = statesIn(input.customerCancelStates, 'customerCancelStates', CANCELLABLE_STATES);
    for (const s of ALWAYS_CANCELLABLE) if (!out.customerCancelStates.includes(s)) out.customerCancelStates.unshift(s);
    if (has('feeStates')) out.feeStates = statesIn(input.feeStates, 'feeStates', CANCELLABLE_STATES);

    if (has('allowAfterAccept')) out.allowAfterAccept = bool(input.allowAfterAccept, 'allowAfterAccept');
    if (has('stopWhenPreparing')) out.stopWhenPreparing = bool(input.stopWhenPreparing, 'stopWhenPreparing');
    if (has('afterAcceptWindowMinutes')) out.afterAcceptWindowMinutes = input.afterAcceptWindowMinutes === null ? null : intIn(input.afterAcceptWindowMinutes, 'afterAcceptWindowMinutes', 1, 120);
    if (has('freeWindowMinutes')) out.freeWindowMinutes = intIn(input.freeWindowMinutes, 'freeWindowMinutes', 0, 240);

    if (has('feePercent')) {
        const p = num(input.feePercent, 'feePercent');
        if (p < 0 || p > 100) bad('feePercent must be between 0 and 100');
        out.feePercent = round2(p);
    }
    if (has('restaurantCompensationPercent')) {
        const p = num(input.restaurantCompensationPercent, 'restaurantCompensationPercent');
        if (p < 0 || p > 100) bad('restaurantCompensationPercent must be between 0 and 100');
        out.restaurantCompensationPercent = round2(p);
    }

    const money = (rupeeKey, paiseKey, max, { nullable }) => {
        if (has(rupeeKey) && has(paiseKey)) bad(`Send ${rupeeKey} (rupees) or ${paiseKey} (paise), not both`);
        let v;
        if (has(rupeeKey)) v = input[rupeeKey] === null ? null : toPaise(num(input[rupeeKey], rupeeKey));
        else if (has(paiseKey)) {
            if (input[paiseKey] === null) v = null;
            else { v = num(input[paiseKey], paiseKey); if (!Number.isInteger(v)) bad(`${paiseKey} must be a whole number of paise`); }
        } else return;
        if (v === null) { if (!nullable) bad(`${rupeeKey} cannot be empty`); out[paiseKey] = null; return; }
        if (v < 0 || v > max) bad(`${rupeeKey} must be between 0 and ${max / 100} rupees`);
        out[paiseKey] = v;
    };
    money('feeFlat', 'feeFlatPaise', 1_000_000, { nullable: false });
    money('feeCap', 'feeCapPaise', 10_000_000, { nullable: true });
    if (out.feeCapPaise !== null && out.feeFlatPaise > out.feeCapPaise) bad('The flat fee is above the fee cap');

    if (has('compensationBornBy')) {
        if (!['customer', 'platform'].includes(input.compensationBornBy)) bad('compensationBornBy must be "customer" or "platform"');
        out.compensationBornBy = input.compensationBornBy;
    }
    if (has('riderAssignedDeliveryFee')) {
        if (!['refund', 'retain'].includes(input.riderAssignedDeliveryFee)) bad('riderAssignedDeliveryFee must be "refund" or "retain"');
        out.riderAssignedDeliveryFee = input.riderAssignedDeliveryFee;
    }
    if (has('refundDestination')) {
        if (!['original', 'wallet'].includes(input.refundDestination)) bad('refundDestination must be "original" or "wallet"');
        out.refundDestination = input.refundDestination;
    }
    out.version = Number.isInteger(base.version) ? base.version : 0; // never from the caller
    return out;
}

/** A stored policy (paise) as the panel reads it (rupees). */
export const toEdge = (p) => {
    const { feeFlatPaise, feeCapPaise, ...rest } = p;
    return { ...rest, feeFlat: feeFlatPaise / 100, feeCap: feeCapPaise === null ? null : feeCapPaise / 100 };
};

/** The three keys the Master > Cancellation Policy page sets; when set (non-null) they override the policy's own. */
export const LEGACY_KEYS = Object.freeze({
    'orders.cancelAfterAccept': 'allowAfterAccept',
    'orders.cancelWindowMinutes': 'afterAcceptWindowMinutes',
    'orders.cancelStopWhenPreparing': 'stopWhenPreparing',
});

export const mergeOverrides = (policy, legacy = {}) => {
    const out = { ...policy };
    for (const [key, field] of Object.entries(LEGACY_KEYS)) if (legacy[key] !== null && legacy[key] !== undefined) out[field] = legacy[key];
    return out;
};

const canonical = (v) => (Array.isArray(v) ? v.map(canonical) : v && typeof v === 'object'
    ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical(v[k])])) : v);

/** Short fingerprint of the EFFECTIVE policy, so a change made through the Master keys (which carry no version) still shows. */
export const policyHash = (policy) => crypto.createHash('sha256').update(JSON.stringify(canonical(policy))).digest('hex').slice(0, 12);

/** What is stored on an order when it is placed. */
export const snapshotOf = (policy) => ({ version: policy.version || 0, hash: policyHash(policy), policy: normalizeStored(policy) });

/** A stored/snapshotted policy read back: missing keys get the default (an order from before a field existed). */
export const normalizeStored = (p) => {
    const base = { ...DEFAULT_POLICY, customerCancelStates: [...DEFAULT_POLICY.customerCancelStates], feeStates: [...DEFAULT_POLICY.feeStates] };
    if (!p || typeof p !== 'object') return base;
    try { return { ...normalizePolicy(p, base), version: Number.isInteger(p.version) ? p.version : 0 }; } catch { return base; }
};
