import crypto from 'node:crypto';
import { config } from '../../../../platform/config/env.js';

/**
 * A signed, short-lived pass for ONE offer to ONE driver, put in the offer push. The driver app's native request card uses it to refuse the
 * offer when the app is closed (there is no sign-in token in native code, and a token must never sit in a push). It can do one thing:
 * refuse that offer for that driver, until the offer's own expiry. It cannot accept, and it is useless for any other ride or driver.
 */
const secret = () => `${config.jwt?.accessSecret || 'dev'}:taxi-offer-pass`;
const b64 = (s) => Buffer.from(s).toString('base64url');
const sign = (body) => crypto.createHmac('sha256', secret()).update(body).digest('base64url');

export const signOfferPass = ({ rideId, driverId, expiresAt }) => {
    const body = b64(JSON.stringify({ r: String(rideId), d: String(driverId), e: new Date(expiresAt).getTime() }));
    return `${body}.${sign(body)}`;
};

/** { rideId, driverId } when the pass is genuine and not past its expiry, else null. */
export const readOfferPass = (pass, now = Date.now()) => {
    const [body, sig] = String(pass || '').split('.');
    if (!body || !sig) return null;
    const want = Buffer.from(sign(body)); const got = Buffer.from(sig);
    if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return null;
    try {
        const v = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
        if (!(v.e > now - 30_000)) return null; // a few seconds of grace for a slow phone
        return { rideId: String(v.r), driverId: String(v.d) };
    } catch { return null; }
};
