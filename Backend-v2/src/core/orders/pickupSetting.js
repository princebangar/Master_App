/**
 * The pickup-verification setting's vocabulary and its validator, kept apart from the rest (pickupVerification.js reads the
 * settings resolver, and the resolver's registry needs this validator: one file importing the other would be a cycle).
 */
export const PICKUP_KEY = 'orders.pickupVerification';
export const PICKUP_METHODS = Object.freeze(['otp', 'qr', 'image', 'direct']);
export const PICKUP_METHOD_LABELS = Object.freeze({ otp: 'OTP verification', qr: 'QR code verification', image: 'Image upload verification', direct: 'Direct confirmation' });
export const ORDER_TYPES = Object.freeze(['normal', 'bulk']);

/** The shape stored for the setting. Throws a message the admin can act on. */
export const normalizePickupSetting = (raw) => {
    const v = raw && typeof raw === 'object' ? raw : {};
    const method = String(v.method || '').trim().toLowerCase();
    if (!PICKUP_METHODS.includes(method)) throw new Error(`Choose a pickup verification method: ${PICKUP_METHODS.join(', ')}`);
    const bulkRaw = v.bulkMethod === undefined || v.bulkMethod === null || v.bulkMethod === '' ? null : String(v.bulkMethod).trim().toLowerCase();
    if (bulkRaw !== null && !PICKUP_METHODS.includes(bulkRaw)) throw new Error(`The bulk-order method must be one of: ${PICKUP_METHODS.join(', ')}`);
    return { enabled: v.enabled !== false, method, bulkMethod: bulkRaw };
};
