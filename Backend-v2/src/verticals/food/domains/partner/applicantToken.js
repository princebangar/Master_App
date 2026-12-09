import jwt from 'jsonwebtoken';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { config as defaultConfig } from '../../../../platform/config/env.js';

/**
 * A restaurant whose application the admin turned down cannot sign in, so it needs another way to see why and send its documents again. After the
 * one-time code proves the phone, the sign-in answer carries this short-lived token. It is signed with a secret derived from, but different to, the
 * access-token secret, so it is NOT a restaurant session: it opens the two applicant-document endpoints and nothing else. The phone inside it is the
 * one the code proved, so the endpoints never trust a phone sent in a request.
 */
const TTL = '6h';
const secret = (config) => `${config.auth?.accessSecret || config.auth?.refreshSecret}:restaurant-applicant`;

export const signApplicantToken = (phone10, config = defaultConfig) => jwt.sign({ purpose: 'restaurant_applicant', phone: String(phone10) }, secret(config), { expiresIn: TTL });

export const readApplicantToken = (token, config = defaultConfig) => {
    try {
        const d = jwt.verify(String(token || ''), secret(config));
        if (d?.purpose !== 'restaurant_applicant' || !d.phone) throw new Error('wrong purpose');
        return String(d.phone);
    } catch {
        throw ApiError.unauthorized('Your session has expired. Verify your phone number again.');
    }
};
