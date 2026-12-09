import express from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../platform/http/asyncHandler.js';
import { sendResponse } from '../../platform/http/response.js';
import { ApiError } from '../../platform/errors/ApiError.js';
import { defineModule } from '../../platform/modules/defineModule.js';
import { logger } from '../../platform/logger/logger.js';
import { signPass, readPass } from '../notifications/offerPass.js';

/**
 * Positions sent by the apps' own background location service (native code, no JavaScript running).
 *
 * Native code has no sign-in token, and one must not be copied there. Instead the signed-in app asks for a LOCATION TOKEN: it names one
 * account of one kind, lasts a few days, and can do exactly one thing, report that account's position. The phone sends one fix with every
 * token it holds (a rider may be a food, a grocery and a taxi account at once):
 *
 *   POST /v1/location { tokens: [..], latitude, longitude, accuracy?, heading?, speed?, ageMs? }  ->  { active: n }
 *
 * Each kind decides whether it still wants positions: an account that is offline with no work in hand, closed or suspended answers no, and
 * when none wants them the phone stops sharing. `ageMs` is how long ago the fix was taken, so an old fix is never passed off as new.
 */
const TOKEN_DAYS = 3;
const targets = new Map(); // kind -> async (accountId, fix) => boolean (still wants positions)

/** A vertical says how a position of its accounts is stored. The last registration of a kind wins (tests build modules more than once). */
export const registerLocationTarget = (kind, report) => targets.set(kind, report);

export const issueLocationToken = (kind, accountId, now = Date.now()) => ({
    token: `${kind}~${signPass({ scope: `loc:${kind}`, id: kind, who: accountId, expiresAt: new Date(now + TOKEN_DAYS * 86_400_000) })}`,
    expiresInSeconds: TOKEN_DAYS * 86_400,
});

const schema = z.object({
    tokens: z.array(z.string().max(700)).min(1).max(4),
    latitude: z.coerce.number().min(-90).max(90),
    longitude: z.coerce.number().min(-180).max(180),
    accuracy: z.coerce.number().min(0).max(100000).optional(),
    heading: z.coerce.number().min(0).max(360).optional(),
    speed: z.coerce.number().min(0).max(200).optional(),
    ageMs: z.coerce.number().min(0).max(86_400_000).optional(),
});

export const createLocationRouter = ({ limiters }) => {
    const r = express.Router();
    r.post('/', limiters?.realtimeRateLimiter || ((_q, _s, n) => n()), asyncHandler(async (req, res) => {
        const parsed = schema.safeParse(req.body ?? {});
        if (!parsed.success || (parsed.data.latitude === 0 && parsed.data.longitude === 0)) throw ApiError.badRequest('A valid location is required');
        const { tokens, ...fix } = parsed.data;
        let valid = 0; let active = 0;
        for (const raw of tokens) {
            const [kind, pass] = [raw.slice(0, raw.indexOf('~')), raw.slice(raw.indexOf('~') + 1)];
            const report = targets.get(kind);
            const who = report ? readPass(`loc:${kind}`, pass) : null;
            if (!who) continue;
            valid += 1;
            try { if (await report(who.who, fix)) active += 1; } catch (err) {
                logger.warn(`location from ${kind}:${who.who} failed: ${err.message}`);
                active += 1; // our fault, not a reason to stop sharing
            }
        }
        if (!valid) throw ApiError.unauthorized('This location token is no longer valid.');
        return sendResponse(res, 200, 'Location received', { active });
    }));
    return r;
};

export const locationModule = defineModule({
    name: 'location',
    mounts: ({ limiters }) => [{ path: '/v1/location', handlers: [createLocationRouter({ limiters })] }],
});
