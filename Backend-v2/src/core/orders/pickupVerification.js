import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { ApiError } from '../../platform/errors/ApiError.js';
import { settings as defaultSettings } from '../settings/resolver.js';
import { PICKUP_KEY, PICKUP_METHODS, PICKUP_METHOD_LABELS, ORDER_TYPES, normalizePickupSetting } from './pickupSetting.js';
import { config } from '../../platform/config/env.js';

/**
 * How a delivery partner proves they collected the right order from the restaurant / store ("pickup verification").
 *
 * The admin picks ONE of four methods (never several at once):
 *   otp      the restaurant shows a 4-digit code, the rider types it
 *   qr       the restaurant shows an order-specific QR, the rider scans it
 *   image    the rider photographs the collected order
 *   direct   the rider just confirms (no code, no photo) - still recorded
 *
 * WHERE IT IS CONFIGURED (one registry key, the existing settings levels):
 *   restaurant override  >  module (food / qc)  >  global.        An order-type override (`bulkMethod`) sits inside each row
 *   and replaces that row's method for bulk orders (bulk orders do not exist yet, so only `normal` is used for now).
 * Nothing configured anywhere = the registered default, OTP. Orders placed before any method existed carry none: the rider only
 * confirms those (the apps never ask for the order number any more; the server still checks one if an old client sends it).
 *
 * WHEN IT IS DECIDED: at the moment the order is placed. The chosen method is copied onto the order, so changing the setting
 * later only affects NEW orders; an order already on its way keeps the method it was created with.
 *
 * CODES: a 4-digit OTP / a random QR token, order-specific, valid for CODE_TTL_MS, locked after MAX_ATTEMPTS wrong tries, and
 * gone for good once used. They live in `select:false` fields so a whole-document response can never hand them to the rider.
 * Every attempt (good or bad) is written to `pickup_verifications`.
 */
export { PICKUP_KEY, PICKUP_METHODS, PICKUP_METHOD_LABELS, ORDER_TYPES, normalizePickupSetting };
export const CODE_TTL_MS = 3 * 60 * 60 * 1000;
export const MAX_ATTEMPTS = 5;
export const QR_PREFIX = 'appzeto-pickup';

const SAFE_EQ = (a, b) => {
    const x = Buffer.from(String(a)); const y = Buffer.from(String(b));
    return x.length === y.length && crypto.timingSafeEqual(x, y);
};

/**
 * The method an order placed now would use (the registered default is OTP), or null if a stored row is unusable.
 * Switched off ("Enable pickup verification" = off) means no proof is asked for: the rider only confirms, and that is recorded.
 */
export const resolvePickup = async ({ settings = defaultSettings, vertical, restaurantId, orderType = 'normal' } = {}) => {
    const r = await settings.get(PICKUP_KEY, { vertical, partnerId: restaurantId ? String(restaurantId) : undefined });
    const row = r?.value;
    if (!row || typeof row !== 'object' || !PICKUP_METHODS.includes(row.method)) return null;
    if (row.enabled === false) return { method: 'direct', source: r.source || '', level: r.level || null, disabled: true };
    const method = orderType === 'bulk' && PICKUP_METHODS.includes(row.bulkMethod) ? row.bulkMethod : row.method;
    return { method, source: r.source || '', level: r.level || null, disabled: false };
};

const otp4 = () => String(crypto.randomInt(0, 10000)).padStart(4, '0');
const token = () => crypto.randomBytes(18).toString('base64url');

/** Fresh code material for a method. `fields` goes on the order document; the secrets are select:false there. */
export const issueCode = (method, now = new Date()) => {
    const expiresAt = new Date(now.getTime() + CODE_TTL_MS);
    const pickup = { method, status: 'pending', attempts: 0, issuedAt: now, expiresAt: method === 'otp' || method === 'qr' ? expiresAt : null };
    const secrets = {};
    if (method === 'otp') secrets.pickupOtp = otp4();
    if (method === 'qr') secrets.pickupToken = token();
    return { pickup, secrets };
};

/** What goes into the order on creation for a resolved policy: { 'deliveryVerification.pickup': {...}, pickupOtp?, pickupToken? } as plain fields. */
export const snapshotFor = (policy, now = new Date()) => {
    if (!policy) return {};
    const { pickup, secrets } = issueCode(policy.method, now);
    return { pickupVerification: { ...pickup, source: policy.source || '', disabled: Boolean(policy.disabled) }, ...secrets };
};

export const qrPayload = (orderId, tok) => `${QR_PREFIX}:${String(orderId)}:${tok}`;
const parseQr = (raw) => {
    const m = new RegExp(`^${QR_PREFIX}:([a-f0-9]{24}):([A-Za-z0-9_-]{16,})$`).exec(String(raw || '').trim());
    return m ? { orderId: m[1], token: m[2] } : null;
};

// ---------------------------------------------------------------------------------------------- audit log
const logSchema = new mongoose.Schema(
    {
        vertical: { type: String, default: '' },
        orderId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
        orderRef: { type: String, default: '' },
        partnerId: { type: mongoose.Schema.Types.ObjectId, default: null },
        method: { type: String, enum: PICKUP_METHODS, required: true },
        result: { type: String, enum: ['verified', 'wrong_code', 'expired', 'locked', 'missing_proof', 'wrong_order', 'not_ready'], required: true },
        proofUrl: { type: String, default: '' },
        at: { type: Date, default: Date.now },
    },
    { collection: 'pickup_verifications', timestamps: false },
);
logSchema.index({ vertical: 1, at: -1 });
export const PickupVerificationLog = mongoose.models.PickupVerificationLog || mongoose.model('PickupVerificationLog', logSchema);

const record = (order, partnerId, vertical, method, result, extra = {}) =>
    PickupVerificationLog.create({ vertical, orderId: order._id, orderRef: order.order_id || '', partnerId: partnerId ? new mongoose.Types.ObjectId(String(partnerId)) : null, method, result, ...extra }).catch(() => {});

/** Did the restaurant mark the order Ready? It is Ready now, it was Ready before the rider arrived, or the kitchen tapped Ready after. */
export const markedReady = (order) => order.orderStatus === 'ready_for_pickup' || Boolean(order.deliveryState?.kitchenReadyAt)
    || (order.statusHistory || []).some((h) => h && h.to === 'ready_for_pickup');

/**
 * Check what the rider sent against the method this order was created with. Returns { method, proofKey? } when the pickup may go
 * ahead (the caller then moves the order in one conditional update); throws a coded ApiError otherwise. `order` must carry the
 * secrets (select '+pickupOtp +pickupToken'). Never changes the order status itself.
 */
export const verifyPickupInput = async ({ order, partnerId, vertical, input = {}, proofKey = '', Order, now = new Date() }) => {
    const pv = order.pickupVerification || {};
    const method = pv.method;
    const fail = async (result, make) => { await record(order, partnerId, vertical, method, result); throw make(); };

    // "direct" has no code the restaurant hands over, so the restaurant's own Ready is the only proof the food was handed over:
    // without it a rider could mark an order picked up while it is still being cooked (product decision 2026-11-26).
    if (method === 'direct' && !markedReady(order)) {
        await fail('not_ready', () => ApiError.conflict('The restaurant has not marked this order Ready yet. Ask them to tap Ready, then confirm pickup.', { code: 'ORDER_NOT_READY' }));
    }
    if (method === 'otp' || method === 'qr') {
        if (!config.otp?.relaxedLimits && (pv.attempts || 0) >= MAX_ATTEMPTS) await fail('locked', () => ApiError.tooMany('Too many wrong codes. Ask the restaurant for a new code or contact support.', { code: 'PICKUP_LOCKED' }));
        if (!pv.expiresAt || new Date(pv.expiresAt) <= now) await fail('expired', () => ApiError.conflict('This pickup code has expired. Ask the restaurant to show a new one.', { code: 'PICKUP_CODE_EXPIRED' }));
    }
    const wrong = async (result, code, message) => {
        await Order.updateOne({ _id: order._id }, { $inc: { 'pickupVerification.attempts': 1 } });
        await fail(result, () => ApiError.badRequest(message, { code }));
    };

    if (method === 'otp') {
        const given = String(input.pickupOtp ?? '').trim();
        if (!/^\d{4}$/.test(given) || !order.pickupOtp || !SAFE_EQ(given, order.pickupOtp)) await wrong('wrong_code', 'WRONG_PICKUP_OTP', 'Incorrect pickup code. Ask the restaurant to read it again.');
    } else if (method === 'qr') {
        const q = parseQr(input.pickupQr);
        if (!q || q.orderId !== String(order._id)) await wrong('wrong_order', 'WRONG_PICKUP_QR', 'That QR code is not for this order.');
        if (!order.pickupToken || !SAFE_EQ(q.token, order.pickupToken)) await wrong('wrong_code', 'WRONG_PICKUP_QR', 'That QR code is not valid. Ask the restaurant to show the order QR again.');
    } else if (method === 'image') {
        if (!proofKey) await fail('missing_proof', () => ApiError.badRequest('Take a photo of the order you collected to continue.', { code: 'PICKUP_PHOTO_REQUIRED' }));
    }
    return { method, proofKey: method === 'image' ? proofKey : '' };
};

/** After the order has moved to picked up: stamp the verification, burn the secrets, write the audit row. */
export const markVerified = async ({ Order, order, partnerId, vertical, method, proofKey = '', now = new Date() }) => {
    await Order.updateOne(
        { _id: order._id },
        { $set: { 'pickupVerification.status': 'verified', 'pickupVerification.verifiedAt': now, 'pickupVerification.verifiedBy': new mongoose.Types.ObjectId(String(partnerId)), ...(proofKey ? { 'pickupVerification.proofUrl': proofKey } : {}) }, $unset: { pickupOtp: '', pickupToken: '' } },
    );
    await record(order, partnerId, vertical, method, 'verified', { proofUrl: proofKey });
};

/**
 * For the restaurant: the code (or QR text) it has to show for this order. A code that has run out is replaced, so the rider
 * can be given a fresh one; the wrong-attempt counter starts again with it.
 */
export const currentCodeFor = async ({ Order, order, now = new Date() }) => {
    const pv = order.pickupVerification || {};
    if (!pv.method || pv.status === 'verified' || !['otp', 'qr'].includes(pv.method)) return null;
    let { pickupOtp, pickupToken } = order;
    let expiresAt = pv.expiresAt ? new Date(pv.expiresAt) : null;
    const missing = pv.method === 'otp' ? !pickupOtp : !pickupToken;
    if (missing || !expiresAt || expiresAt <= now || (!config.otp?.relaxedLimits && (pv.attempts || 0) >= MAX_ATTEMPTS)) {
        const fresh = issueCode(pv.method, now);
        await Order.updateOne({ _id: order._id }, { $set: { 'pickupVerification.attempts': 0, 'pickupVerification.issuedAt': now, 'pickupVerification.expiresAt': fresh.pickup.expiresAt, ...fresh.secrets } });
        pickupOtp = fresh.secrets.pickupOtp; pickupToken = fresh.secrets.pickupToken; expiresAt = fresh.pickup.expiresAt;
    }
    return pv.method === 'otp'
        ? { method: 'otp', code: pickupOtp, expiresAt }
        : { method: 'qr', qr: qrPayload(order._id, pickupToken), expiresAt };
};
