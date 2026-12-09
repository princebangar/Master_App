import { z } from 'zod';
import { ApiError } from '../../../../../platform/errors/ApiError.js';

/**
 * Small helpers the taxi passenger code shares: names, genders, the photo link rule, and what "deactivated" means for an
 * account that was written by the old taxi backend as well as by this one.
 */

/** A display name from user input: plain text, 2 to 80 characters, no markup or control characters. */
export const cleanName = (v) => {
    if (typeof v !== 'string') return null;
    const s = v.replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim();
    return s.length >= 2 && s.length <= 80 ? s : null;
};

export const requireName = (v) => {
    const name = cleanName(v);
    if (!name) throw ApiError.badRequest('Enter a valid name (2 to 80 characters)');
    return name;
};

export const GENDERS = ['male', 'female', 'other', 'prefer-not-to-say', ''];

/** The panels and apps send "Male", "male", "MALE", or nothing. Anything else is refused, not guessed. */
export const normalizeGender = (v) => {
    const g = String(v ?? '').trim().toLowerCase();
    if (!GENDERS.includes(g)) throw ApiError.badRequest('Choose male, female, other or prefer not to say');
    return g;
};

export const emailField = z.union([z.string().trim().toLowerCase().max(254).email('Enter a valid email address'), z.literal('')]);

/**
 * An account the old taxi backend deactivated carries `active: false` (this backend uses `isActive`); deleted ones carry
 * `deletedAt`. Both mean "no sign-in".
 */
export const isInactive = (c) => Boolean(c?.deletedAt) || c?.isActive === false || c?.active === false;

/**
 * A profile photo may only be one this server stored (through the photo upload), so a request cannot point an account at
 * someone else's address. The value the account already has is always allowed to stay.
 */
const OWN_PHOTO = /^(?:https?:\/\/[^/\s]+)?\/api\/v1\/files\/public\/[a-z0-9_/-]+\/[a-f0-9]{32}\.(?:jpg|png|webp|gif)$/i;
export const ownPhoto = (value, current = '') => {
    const v = typeof value === 'string' ? value.trim() : '';
    if (!v) return '';
    if (v === current) return v;
    if (!OWN_PHOTO.test(v)) throw ApiError.badRequest('That photo was not uploaded through the app. Please upload it again.', { code: 'BAD_IMAGE' });
    return v;
};

/** The ten digits of a phone number, or null. */
export const digits10 = (raw) => {
    if (typeof raw !== 'string' && typeof raw !== 'number') return null;
    const d = String(raw).replace(/\D/g, '');
    if (d.length < 10 || d.length > 15) return null;
    return d.slice(-10);
};
