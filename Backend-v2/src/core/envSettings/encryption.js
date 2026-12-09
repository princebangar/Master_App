import crypto from 'node:crypto';
import { ApiError } from '../../platform/errors/ApiError.js';

/**
 * Encryption of the keys saved from the developer panel (AES-256-GCM, so a changed or foreign value is detected).
 * ENCRYPTION_KEY comes from the server's .env. There is no fallback: a key written in the code would let anyone with the
 * repository read every secret in the database.
 */
export const hasEncryptionKey = (env = process.env) => Boolean(String(env.ENCRYPTION_KEY || '').trim());

const key = (env) => {
    if (!hasEncryptionKey(env)) throw ApiError.unavailable('ENCRYPTION_KEY is not set in the server .env. Add it and restart the server, then save again.');
    return crypto.createHash('sha256').update(String(env.ENCRYPTION_KEY).trim()).digest();
};

/** Throws rather than ever returning the plain text. */
export const encrypt = (text, env = process.env) => {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key(env), iv);
    const data = Buffer.concat([cipher.update(String(text), 'utf8'), cipher.final()]);
    return [iv, cipher.getAuthTag(), data].map((b) => b.toString('hex')).join(':');
};

/** null when the value cannot be read (no key, another key, damaged), so it is never used as if it were the secret. */
export const decrypt = (stored, env = process.env) => {
    try {
        const [iv, tag, data] = String(stored).split(':').map((h) => Buffer.from(h, 'hex'));
        const decipher = crypto.createDecipheriv('aes-256-gcm', key(env), iv);
        decipher.setAuthTag(tag);
        return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
    } catch {
        return null;
    }
};
