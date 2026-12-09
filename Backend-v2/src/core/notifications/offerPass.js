import crypto from 'node:crypto';
import { config } from '../../platform/config/env.js';

/**
 * A signed, short-lived pass for ONE request offered to ONE account, put in the offer push. The partner and rider apps' floating request card uses
 * it to refuse that offer while the app is closed (native code has no sign-in token, and a token must never sit in a push). It can only refuse,
 * only that offer, only until it expires. `scope` keeps a pass for one kind of offer from working on another ('order:food', 'order:qc', 'sv').
 * (Taxi rides have their own: verticals/taxi/domains/rides/offerToken.js.)
 */
const secret = () => `${config.jwt?.accessSecret || 'dev'}:offer-pass`;
const sign = (body) => crypto.createHmac('sha256', secret()).update(body).digest('base64url');

export const signPass = ({ scope, id, who, expiresAt }) => {
    const body = Buffer.from(JSON.stringify({ s: scope, i: String(id), w: String(who), e: new Date(expiresAt).getTime() })).toString('base64url');
    return `${body}.${sign(body)}`;
};

/** { id, who } when the pass is genuine, for this scope and not past its expiry (with a few seconds of grace), else null. */
export const readPass = (scope, pass, now = Date.now()) => {
    const [body, sig] = String(pass || '').split('.');
    if (!body || !sig) return null;
    const want = Buffer.from(sign(body)); const got = Buffer.from(sig);
    if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return null;
    try {
        const v = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
        if (v.s !== scope || !(v.e > now - 30_000)) return null;
        return { id: String(v.i), who: String(v.w) };
    } catch { return null; }
};
