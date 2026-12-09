import crypto from 'node:crypto';

/**
 * Constant-time comparison for HMAC signatures and other secrets.
 *
 * `===` returns as soon as two bytes differ, so response time leaks how many leading characters were
 * correct and the value can be recovered byte by byte. Lengths are compared first because timingSafeEqual
 * throws when the buffers differ in length (the length of a hex HMAC is public, so that is fine).
 * Non-string or empty input is a mismatch, never a pass.
 */
export const safeSignatureEqual = (expected, actual) => {
    if (typeof expected !== 'string' || !expected) return false;
    if (typeof actual !== 'string' || !actual) return false;
    const a = Buffer.from(expected);
    const b = Buffer.from(actual);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
};

/** HMAC-SHA256 as hex. */
export const hmacSha256Hex = (secret, data) => crypto.createHmac('sha256', secret).update(data).digest('hex');
