import { normalizeFormula } from '../pricing/delivery.js';
import { deepFreeze } from '../../platform/util/deepFreeze.js';
import { DEFAULT_POLICY, normalizePolicy } from './cancellationPolicy.js';
import { normalizePickupSetting } from '../orders/pickupSetting.js';
import { normalizePaymentMethods } from '../orders/paymentMethods.js';
import { normalizeBulkSetting } from '../orders/bulkSetting.js';

/**
 * Every setting the platform has, declared once.
 *
 * A key/value store without this is a free-for-all: nothing stops a typo creating `cash_limt`,
 * a cash limit being saved as the string "2000", or tells the panel what to render. Each entry:
 *   type     how to coerce and validate
 *   default  the value when no level has set one, so a missing row is never the same as zero
 *            (the bug in reading `Number(settings?.deliveryCashLimit) || 0` as "no limit")
 *   scopes   which levels may set it; not everything is overridable per partner
 *   label/help  what the panel shows
 * Keys are namespaced `area.name` so the panel can group them.
 */

const ALL_SCOPES = ['global', 'vertical', 'zone', 'partner'];
const GLOBAL_ONLY = ['global'];
const NOT_PER_PARTNER = ['global', 'vertical', 'zone'];
// A promo code already belongs to one city through its own service locations, so a zone-level
// ceiling would be a second, invisible way to scope the same thing.
const GLOBAL_AND_VERTICAL = ['global', 'vertical'];

const fail = (message) => { const err = new Error(message); err.statusCode = 400; throw err; };

const validateSlabs = (rows) => {
    if (!Array.isArray(rows)) throw new Error('The earning formula must be a list of distance bands');
    if (!rows.length) throw new Error('Add at least one distance band, or clear the setting to use the module\'s own table');
    return rows.map((r, i) => {
        const at = `Band ${i + 1}`;
        const min = Number(r?.minDistance);
        const max = r?.maxDistance === null || r?.maxDistance === undefined || r?.maxDistance === '' ? null : Number(r.maxDistance);
        const perKm = Number(r?.commissionPerKm);
        const base = Number(r?.basePayout);
        const userFee = Number(r?.userDeliveryFee ?? 0);
        const extraPerKm = Number(r?.extraPerKm ?? 0);
        if (!Number.isFinite(min) || min < 0) throw new Error(`${at}: "from" must be 0 or more`);
        if (max !== null && (!Number.isFinite(max) || max <= min)) throw new Error(`${at}: "to" must be greater than "from"`);
        if (!Number.isFinite(perKm) || perKm < 0) throw new Error(`${at}: per-km rate must be 0 or more`);
        if (!Number.isFinite(base) || base < 0) throw new Error(`${at}: base payout must be 0 or more`);
        if (!Number.isFinite(userFee) || userFee < 0) throw new Error(`${at}: customer delivery fee must be 0 or more`);
        if (!Number.isFinite(extraPerKm) || extraPerKm < 0) throw new Error(`${at}: extra per-km must be 0 or more`);
        return {
            // The id of the module band this row came from, so the per-band admin delivery
            // commission in fee settings (keyed by that id) still matches after the table moves here.
            distanceRuleId: r?.distanceRuleId ? String(r.distanceRuleId) : null,
            name: String(r?.name || '').trim(),
            minDistance: min,
            maxDistance: max,
            userDeliveryFee: userFee,
            commissionPerKm: perKm,
            basePayout: base,
            // Charged on the distance ABOVE this band's start, on top of the band's own fee:
            // what makes an open-ended last band chargeable. 0 leaves the band flat.
            extraPerKm,
        };
    }).sort((a, b) => a.minDistance - b.minDistance);
};

export const SETTINGS = deepFreeze({
    // --- partner money -------------------------------------------------------
    'finance.cashLimit': {
        type: 'number', default: 0, min: 0, scopes: ALL_SCOPES,
        label: 'Cash collection limit',
        help: 'Most platform cash a partner may hold before new cash work is refused. 0 means no ceiling. Riders have ONE limit across taxi, food and quick commerce: set it globally or per rider (a vertical value does not apply to them). Service providers read the serviceProvider vertical value.',
    },
    'delivery.cancelCompensation': {
        type: 'number', default: 0, min: 0, max: 5000, scopes: NOT_PER_PARTNER,
        label: 'Rider pay when an assigned order is cancelled (₹)',
        help: 'Paid by the platform to a rider who had already been given the order when it was cancelled (he had started the trip). 0 means nothing is paid. Paid once per order.',
    },
    'finance.minimumWithdrawal': {
        type: 'number', default: 100, min: 1, max: 100000, scopes: NOT_PER_PARTNER,
        label: 'Smallest withdrawal (₹)',
        help: 'The least a restaurant or rider may withdraw in one request. Whole rupees.',
    },
    'support.emergencyNumbers': {
        type: 'object', scopes: GLOBAL_ONLY, label: 'Rider emergency numbers',
        help: 'Shown on the rider app\'s emergency screen: medicalEmergency, accidentHelpline, contactPolice, insurance. Blank means not shown.',
        default: { medicalEmergency: '', accidentHelpline: '', contactPolice: '', insurance: '' },
        validate: (value) => {
            if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Emergency numbers must be an object');
            const out = {};
            for (const k of ['medicalEmergency', 'accidentHelpline', 'contactPolice', 'insurance']) {
                const v = String(value[k] ?? '').trim();
                if (v && !/^[+\d][\d\s-]{2,18}$/.test(v)) throw new Error(`${k} must be a phone number`);
                out[k] = v;
            }
            return out;
        },
    },
    'finance.enforceCashLimit': {
        type: 'boolean', default: true, scopes: NOT_PER_PARTNER,
        label: 'Enforce the cash limit', help: 'Turn off to measure the limit without acting on it.',
    },
    'finance.minimumWalletBalance': {
        type: 'number', default: null, scopes: ALL_SCOPES,
        label: 'Minimum wallet balance',
        help: 'Below this SIGNED balance a partner gets no new work. Negative is normal: taxi records cash owed as a negative balance. Unset means no minimum.',
    },
    'finance.blockOnNonPositiveWallet': {
        type: 'boolean', default: false, scopes: NOT_PER_PARTNER,
        label: 'Block at zero or below',
        help: 'Off by default. Taxi encodes cash owed as a negative balance, so switching this on platform-wide stops most riders who have collected any cash.',
    },

    // --- rider earnings ------------------------------------------------------
    // The whole distance table rather than one number: a scalar "base payout" would flatten
    // every slab into one and quietly re-price every delivery. Unset means the module keeps
    // reading its own `food_delivery_commission_rules` rows exactly as before.
    'earnings.distanceSlabs': {
        type: 'object', default: null, scopes: NOT_PER_PARTNER,
        label: 'Rider earning formula',
        help: 'The distance table a rider is paid from: base payout plus a per-km rate for each distance band. Leave unset and each module keeps its existing table.',
        validate: validateSlabs,
    },
    // What the customer pays and the rider earns as two separate lines. Replaces the band table
    // for any module where it is set.
    'earnings.formula': {
        type: 'object', default: null, scopes: NOT_PER_PARTNER,
        label: 'Delivery formula',
        help: 'Customer pays a base fee for the first N km plus a per-km rate after that; the rider earns their own base plus per km. Optional distance bands, minimum and maximum fee.',
        validate: (v) => normalizeFormula(v),
    },
    // The top-up a rider earns on a large order.
    'earnings.incentive': {
        type: 'object', default: null, scopes: NOT_PER_PARTNER,
        label: 'Rider incentive',
        help: 'An extra percentage paid to the rider on orders at or above a given value. Leave unset and each module keeps its own rule.',
        validate: (v) => {
            if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Error('The incentive must be a single rule');
            const minOrderAmount = Number(v.minOrderAmount ?? 0);
            const incentivePercent = Number(v.incentivePercent ?? 0);
            if (!Number.isFinite(minOrderAmount) || minOrderAmount < 0) throw new Error('Minimum order value must be 0 or more');
            if (!Number.isFinite(incentivePercent) || incentivePercent < 0 || incentivePercent > 100) throw new Error('Incentive percent must be between 0 and 100');
            return { isEnabled: v.isEnabled === true, minOrderAmount, incentivePercent };
        },
    },

    // --- promotions ----------------------------------------------------------
    // A CEILING on what any promo code may give away, not a default: applied when the code is
    // redeemed, so it reaches existing promos too, and it only ever TIGHTENS.
    'promo.maxUsesPerUser': {
        type: 'number', default: null, min: 1, scopes: GLOBAL_AND_VERTICAL,
        label: 'Most uses of one code per customer',
        help: 'No promo code may be used by a single customer more times than this, whatever the code itself says. Unset means no ceiling. A code that allows fewer keeps its own limit.',
    },
    'promo.maxUsesTotal': {
        type: 'number', default: null, min: 1, scopes: GLOBAL_AND_VERTICAL,
        label: 'Most uses of one code in total',
        help: 'No promo code may be redeemed more times than this across all customers. Unset means no ceiling.',
    },

    // --- fees ----------------------------------------------------------------
    'fees.platformFee': {
        type: 'number', default: null, min: 0, max: 1000, scopes: NOT_PER_PARTNER,
        label: 'Platform fee per order',
        help: 'A flat amount added to every Food and Quick Commerce order. 0 charges none. Unset keeps each service’s own fee.',
    },
    'fees.platformFeeGstRate': {
        type: 'number', default: null, min: 0, max: 100, scopes: NOT_PER_PARTNER,
        label: 'GST on the platform fee (%)',
        help: 'Added on top of the platform fee. Food only. Unset keeps Food’s own rate (18% if it has none).',
    },

    // --- order cancellation --------------------------------------------------
    'orders.cancelAfterAccept': {
        type: 'boolean', default: null, scopes: NOT_PER_PARTNER,
        label: 'Customers may cancel after the order is accepted',
        help: 'Off: a customer can cancel only while the order waits to be accepted. Never once the rider has picked it up.',
    },
    'orders.cancelWindowMinutes': {
        type: 'number', default: null, min: 1, max: 120, scopes: NOT_PER_PARTNER,
        label: 'Minutes after acceptance to allow cancelling', help: 'Counted from when the restaurant or store accepted.',
    },
    'orders.cancelStopWhenPreparing': {
        type: 'boolean', default: null, scopes: NOT_PER_PARTNER,
        label: 'Stop as soon as preparing starts',
        help: 'On: cancelling closes when the kitchen or store marks it preparing, even inside the window.',
    },
    // A short hold before a new order reaches the restaurant, so a customer who changes their
    // mind can cancel before anyone starts on it. 0 sends it straight away.
    'orders.holdSeconds': {
        type: 'number', default: 0, min: 0, max: 600, scopes: NOT_PER_PARTNER,
        label: 'Seconds to hold a new order before the restaurant sees it',
        help: 'The customer can cancel free during the hold. 0 sends orders straight away.',
    },

    // How a delivery partner proves they collected the right order at the restaurant / store. One of otp | qr | image | direct.
    // Resolved when an order is PLACED and copied onto it, so a change only reaches new orders. Unset anywhere = the shipped behaviour.
    // Levels: global, vertical (food / quickCommerce) and partner (= one restaurant / store) overrides; `bulkMethod` is the order-type
    // override for bulk orders (applies once bulk orders exist).
    'orders.pickupVerification': {
        // Shipped default: OTP. A platform that never opens this setting still asks the rider for the restaurant's pickup code.
        type: 'object', default: { enabled: true, method: 'otp', bulkMethod: null }, scopes: ['global', 'vertical', 'partner'],
        label: 'Pickup verification',
        help: 'How the delivery partner confirms pickup at the restaurant: OTP (default), QR code, a photo, or a plain confirm. Applies to new orders only.',
        validate: (value) => normalizePickupSetting(value),
    },

    // Bulk orders: when an order counts as bulk (amount, or quantity of one item) and how it is handled (seller approval and its time
    // limit, the deepest slab discount a seller may set, which vehicle types are offered it, its delivery fee). Off unless an admin
    // turns it on. Overridable down to one store, and per zone so bulk can stay off where no big vehicle runs.
    'orders.bulk': {
        type: 'object', default: null, scopes: ALL_SCOPES,
        label: 'Bulk orders',
        help: 'When an order counts as bulk, whether the seller must approve it, how deep a seller’s bulk discount may go, and which vehicles get it. Off until switched on.',
        validate: (value) => normalizeBulkSetting(value),
    },

    // Which payment methods the customer app offers (cash on delivery, wallet, online). Unset = all on. The app shows only the enabled ones
    // and the order is refused if a method that is off is sent anyway.
    'orders.paymentMethods': {
        type: 'object', default: null, scopes: GLOBAL_AND_VERTICAL,
        label: 'Payment methods',
        help: 'Turn cash on delivery, wallet and online payment on or off for this service. Customers only see the methods that are on.',
        validate: (value) => normalizePaymentMethods(value),
    },

    // Whether the customer apps have a wallet at all. Off: no wallet screen, balance or top-up, no 'pay from wallet', and the
    // server refuses wallet payment and wallet top-ups. On by default (the shipped behaviour).
    'wallet.enabled': {
        type: 'boolean', default: true, scopes: GLOBAL_ONLY,
        label: 'Customer wallet',
        help: 'Turn on to give customers a wallet (balance, add money, pay from wallet). Turn off and the wallet disappears from the customer apps completely. If it is off, set the refund destination in the cancellation policy to the original payment method.',
    },

    // The whole cancellation / refund policy as ONE versioned object (fee, free window, who bears the restaurant's cost,
    // refund destination...). See cancellationPolicy.js. `versioned`: the store stamps version+1 on every change.
    'orders.cancellationPolicy': {
        type: 'object', default: DEFAULT_POLICY, scopes: NOT_PER_PARTNER, versioned: true,
        label: 'Order cancellation and refund policy',
        help: 'Fee, free-cancel window, which statuses a customer may cancel from, what the restaurant is paid for food already cooking, the delivery fee once a rider is assigned, and where refunds go. Restaurant, admin and system cancellations always refund in full. Orders keep the policy they were placed under.',
        validate: (value) => normalizePolicy(value),
    },

    // --- referral ------------------------------------------------------------
    'referral.customerReward': {
        type: 'number', default: null, min: 0, scopes: GLOBAL_AND_VERTICAL,
        label: 'Reward for referring a customer',
        help: 'Credited to the wallet of the customer who invited a new one. 0 switches customer referral rewards off. Unset keeps what each service pays today.',
    },
    'referral.friendReward': {
        type: 'number', default: null, min: 0, scopes: GLOBAL_AND_VERTICAL,
        label: 'Reward for the invited friend',
        help: 'Credited to the wallet of the NEW customer who signs up with an invite code (once per phone number). 0 or unset: the friend gets nothing.',
    },
    'referral.customerLimit': {
        type: 'number', default: null, min: 1, scopes: GLOBAL_AND_VERTICAL,
        label: 'Most rewarded customer referrals per person',
        help: 'After this many rewarded invites a customer earns nothing more. Unset keeps each service’s own limit.',
    },
    'referral.partnerReward': {
        type: 'number', default: null, min: 0, scopes: GLOBAL_AND_VERTICAL,
        label: 'Reward for referring a rider or driver',
        help: 'Credited to the rider or driver who brought in a new one. 0 switches these rewards off.',
    },
    'referral.partnerLimit': {
        type: 'number', default: null, min: 1, scopes: GLOBAL_AND_VERTICAL,
        label: 'Most rewarded rider or driver referrals per person', help: 'Unset keeps each service’s own limit.',
    },

    // --- assignment ----------------------------------------------------------
    'assignment.maxConcurrentJobs': {
        type: 'number', default: 1, min: 1, max: 5, scopes: ALL_SCOPES,
        label: 'Maximum concurrent jobs', help: 'How many jobs one partner may hold at once. 1 is no stacking.',
    },
    'assignment.maxDistanceKm': {
        type: 'number', default: null, min: 1, scopes: NOT_PER_PARTNER,
        label: 'Assignment radius (km)',
        help: 'Unset by default, deliberately: each vertical manages its own radius and they are not comparable (food 15 km from the restaurant; taxi widens 2.5 to 15 km and 50 km intercity).',
    },
    'assignment.refuseUnknownLocation': {
        type: 'boolean', default: false, scopes: NOT_PER_PARTNER,
        label: 'Refuse partners with a stale position',
        help: 'On, a partner whose last GPS fix is older than the staleness window is not offered work rather than being assumed nearby.',
    },
    'assignment.staleLocationMs': {
        type: 'number', default: 10 * 60 * 1000, min: 30_000, scopes: NOT_PER_PARTNER,
        label: 'Position staleness window (ms)',
    },

    // --- live location -------------------------------------------------------
    'tracking.riderMaxAgeSeconds': {
        type: 'number', default: 90, min: 0, max: 3600, scopes: GLOBAL_AND_VERTICAL,
        label: 'Rider position must be newer than (seconds)',
        help: 'A food or grocery rider whose last position is older is not offered orders. 0 switches the limit off (only for old app builds that do not report from the background).',
    },
    'tracking.workerMaxAgeSeconds': {
        type: 'number', default: 180, min: 0, max: 3600, scopes: GLOBAL_AND_VERTICAL,
        label: 'Worker position must be newer than (seconds)',
        help: 'A home-services worker whose last position is older is not offered jobs. 0 falls back to "heard from in the last 10 minutes".',
    },

    // --- order batching ------------------------------------------------------
    'batching.enabled': {
        type: 'boolean', default: false, scopes: NOT_PER_PARTNER,
        label: 'Give a rider a second order on the same trip',
        help: 'A rider on the way to a store can be offered another order from the same or a nearby store going the same way. Off: one order per rider.',
    },
    'batching.maxOrders': { type: 'number', default: 2, min: 2, max: 3, scopes: NOT_PER_PARTNER, label: 'Most orders on one trip' },
    'batching.pickupRadiusM': {
        type: 'number', default: 500, min: 0, max: 3000, scopes: NOT_PER_PARTNER,
        label: 'Stores at most this far apart (metres)', help: '0 means the same store only.',
    },
    'batching.dropRadiusKm': { type: 'number', default: 3, min: 0.2, max: 15, scopes: NOT_PER_PARTNER, label: 'Drops at most this far apart (km)' },
    'batching.maxWaitMinutes': {
        type: 'number', default: 10, min: 1, max: 60, scopes: NOT_PER_PARTNER,
        label: 'Only within this many minutes of the first order being accepted',
        help: 'Keeps the first customer from waiting on a long detour.',
    },

    // --- partner rules / platform -------------------------------------------
    'partner.requireKyc': { type: 'boolean', default: false, scopes: NOT_PER_PARTNER, label: 'Require completed KYC' },
    'platform.maintenanceMode': {
        type: 'boolean', default: false, scopes: GLOBAL_ONLY,
        label: 'Maintenance mode', help: 'Global by nature. A per-partner maintenance override would be an override that does nothing.',
    },
});

export const isKnownKey = (key) => Object.hasOwn(SETTINGS, key);

export const definitionOf = (key) => (isKnownKey(key) ? SETTINGS[key] : null);

/**
 * Coerce and validate a value for a key. Returns the value to store, or null to CLEAR an
 * override (which is not the same as setting it to zero). Throws with a message an operator
 * can act on; these surface in the panel.
 */
export function coerce(key, raw) {
    const def = definitionOf(key);
    // An unknown key is refused rather than stored: a typo that silently persists is a setting
    // somebody will later swear they changed.
    if (!def) fail(`Unknown setting "${key}"`);

    if (raw === null || raw === undefined || raw === '') return null;

    if (def.type === 'boolean') {
        if (typeof raw === 'boolean') return raw;
        const s = String(raw).trim().toLowerCase();
        if (['1', 'true', 'yes', 'on'].includes(s)) return true;
        if (['0', 'false', 'no', 'off'].includes(s)) return false;
        fail(`"${key}" must be true or false`);
    }

    if (def.type === 'number') {
        // A boolean or an array is not a number even though Number(true) and Number([5]) say so.
        const n = typeof raw === 'boolean' || Array.isArray(raw) ? NaN : Number(raw);
        if (!Number.isFinite(n)) fail(`"${key}" must be a number`);
        if (def.min !== undefined && n < def.min) fail(`"${key}" must be at least ${def.min}`);
        if (def.max !== undefined && n > def.max) fail(`"${key}" must be at most ${def.max}`);
        return n;
    }

    // Structured values validate through the key's own `validate`, which also NORMALISES: it
    // returns the shape that gets stored, so a table saved from the panel and one saved by a
    // script are the same rows in the same order.
    if (def.type === 'object') {
        let value = raw;
        if (typeof value === 'string') {
            try { value = JSON.parse(value); } catch { fail(`"${key}" must be valid JSON`); }
        }
        if (typeof def.validate !== 'function') return value;
        try {
            return def.validate(value);
        } catch (e) {
            return fail(e.message);
        }
    }

    return raw;
}

/**
 * May this key be set at this level? Refusing is the point: a partner-level row for a
 * global-only key would sit in the database looking like an override and never win anything.
 */
export function assertScopeAllowed(key, level) {
    const def = definitionOf(key);
    if (!def) fail(`Unknown setting "${key}"`);
    if (!def.scopes.includes(level)) fail(`"${key}" cannot be set at the ${level} level. Allowed: ${def.scopes.join(', ')}`);
    return true;
}

export const defaultsFor = (keys) =>
    Object.fromEntries((keys || Object.keys(SETTINGS)).map((k) => [k, definitionOf(k)?.default]));
