import crypto from 'node:crypto';

/** Every referral code (customer, partner, rider, driver) is at most this long, prefix included. */
export const REFERRAL_CODE_LENGTH = 8;
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0 / O / 1 / I: a code is read out loud and typed

export const makeReferralCode = (prefix = '') =>
    prefix + Array.from({ length: REFERRAL_CODE_LENGTH - prefix.length }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join('');
