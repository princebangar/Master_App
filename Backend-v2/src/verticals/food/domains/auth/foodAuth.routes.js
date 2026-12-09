import express from 'express';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { sendResponse } from '../../../../platform/http/response.js';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { verifyRefreshToken } from '../../../../core/auth/token.js';
import { getPushService, pushTokens } from '../../../../core/notifications/push.js';
import { createRiderLink } from '../../../../core/riders/riderLink.js';

/**
 * Mounted at /v1/food/auth. Only the restaurant and rider sign-in lives here; the customer and admin sign-in are other
 * slices' routes on the same prefix, so anything not matched here falls through (next) instead of answering 404.
 *
 *   POST /restaurant/request-otp | verify-otp
 *   POST /restaurant/web-login/request-otp | resend-otp | verify-otp
 *   POST /delivery/request-otp | verify-otp
 *   POST /refresh-token    { refreshToken } -> { accessToken, refreshToken }
 *   POST /logout           { refreshToken, fcmToken? }
 *   GET  /me               (signed in as RESTAURANT or DELIVERY_PARTNER)
 */
const str = (v, max = 300) => (typeof v === 'string' ? v.slice(0, max) : '');

// Other roles (admin, customer) have their own refresh/logout/me on the same paths. A token that names one of THEIR roles
// is passed along (next('router')); an unreadable one is answered here with a 401.
const MINE = new Set(['RESTAURANT', 'DELIVERY_PARTNER']);
const roleOfRefresh = (token) => { try { return String(verifyRefreshToken(String(token || '')).role).toUpperCase(); } catch { return null; } };
const mineOrNext = (req, _res, next) => {
    const role = roleOfRefresh(req.body?.refreshToken);
    return role && !MINE.has(role) ? next('router') : next();
};

export const createFoodAuthRouter = ({ limiters, authenticate, foodAuth, riderLink = createRiderLink() }) => {
    const router = express.Router();
    const guard = limiters.authRateLimiter;
    const send = (message, fn) => [guard, asyncHandler(async (req, res) => sendResponse(res, 200, message, await fn(req.body || {}, req)))];

    router.post('/restaurant/request-otp', ...send('Code sent', (b) => foodAuth.restaurantRequestOtp(b.phone)));
    router.post('/restaurant/verify-otp', ...send('Verified', (b) => foodAuth.restaurantVerifyOtp(b.phone, b.otp, { fcmToken: str(b.fcmToken, 4096), platform: b.platform === 'mobile' ? 'mobile' : 'web' })));
    router.post('/restaurant/web-login/request-otp', ...send('Code sent', (b) => foodAuth.webLoginRequestOtp(b.email, b.password)));
    router.post('/restaurant/web-login/resend-otp', ...send('Code sent', (b) => foodAuth.webLoginResendOtp(b.ticket, b.email)));
    router.post('/restaurant/web-login/verify-otp', ...send('Verified', (b) => foodAuth.webLoginVerifyOtp(b.ticket, b.email, b.otp, { fcmToken: str(b.fcmToken, 4096), platform: 'web' })));

    router.post('/delivery/request-otp', ...send('Code sent', (b) => foodAuth.deliveryRequestOtp(b.phone)));
    router.post('/delivery/verify-otp', ...send('Verified', (b) => foodAuth.deliveryVerifyOtp(b.phone, b.otp, { fcmToken: str(b.fcmToken, 4096) })));

    // A rider already signed in on the other vertical gets this one's session without a second code (same phone, approved here).
    router.post('/delivery/link', authenticate, asyncHandler(async (req, res) => {
        if (req.user.role !== 'DELIVERY_PARTNER') throw ApiError.forbidden('Forbidden: insufficient permissions');
        return sendResponse(res, 200, 'Session linked', await riderLink.linkTo('food', req.user.userId));
    }));

    router.post('/refresh-token', guard, mineOrNext, asyncHandler(async (req, res) => {
        if (typeof req.body?.refreshToken !== 'string') throw ApiError.badRequest('refreshToken is required');
        return sendResponse(res, 200, 'Token refreshed', await foodAuth.refresh(req.body.refreshToken));
    }));

    router.post('/logout', guard, mineOrNext, asyncHandler(async (req, res) => {
        await foodAuth.logout(str(req.body?.refreshToken, 2000), { fcmToken: str(req.body?.fcmToken, 4096) });
        return sendResponse(res, 200, 'Logged out', null);
    }));

    router.get('/me', authenticate, asyncHandler(async (req, res, next) => {
        const data = MINE.has(req.user.role) ? await foodAuth.me(req.user) : null;
        if (!data) return next('router');
        return sendResponse(res, 200, 'Profile fetched', data);
    }));

    return router;
};

/** POST /fcm-tokens/save | /mobile/save and DELETE /fcm-tokens/remove/:token, for the signed-in restaurant or rider. */
/**
 * /v1/fcm-tokens: a device's push token for the signed-in customer, restaurant or rider.
 *   GET    /check                      public health check (old behaviour)
 *   POST   /save | /mobile/save        { token }
 *   DELETE /remove/:token | /remove    token in the path or in the body { token, platform? }; no platform = both lists
 *   POST   /test                       { platform? } one test push to the caller's own devices (rate limited)
 * `authenticate` + `guard` are applied here (after /check) when given; a mount that already signs in passes neither.
 */
export const createPushTokenRouter = ({ foodAuth, customerAuth, authenticate = null, guard = null, limiters = {}, push = getPushService, tokens = pushTokens }) => {
    const router = express.Router();
    router.get('/check', (_req, res) => sendResponse(res, 200, 'FCM tokens service is operational', {
        timestamp: new Date().toISOString(), endpoints: ['/save', '/mobile/save', '/remove', '/test'],
    }));
    if (authenticate) router.use(authenticate);
    if (guard) router.use(guard);
    const who = (req) => ({ role: req.user.role, userId: req.user.userId });
    // A customer's token goes to the customer record; restaurants and riders to theirs.
    const save = (req, token, platform, remove = false) => (req.user.role === 'USER' ? customerAuth.pushToken(req.user.userId, token, platform, remove) : foodAuth.pushToken(who(req), token, platform, remove));
    const platformOf = (v) => (v === 'mobile' ? 'mobile' : v === 'web' ? 'web' : null);
    const remove = async (req, token) => {
        const p = platformOf(req.body?.platform);
        for (const platform of p ? [p] : ['web', 'mobile']) await save(req, token, platform, true);
    };
    router.post('/save', asyncHandler(async (req, res) => { await save(req, req.body?.token, 'web'); return sendResponse(res, 200, 'Token saved', null); }));
    router.post('/mobile/save', asyncHandler(async (req, res) => { await save(req, req.body?.token, 'mobile'); return sendResponse(res, 200, 'Token saved', null); }));
    router.delete('/remove/:token', asyncHandler(async (req, res) => { await remove(req, req.params.token); return sendResponse(res, 200, 'Token removed', null); }));
    router.delete('/remove', asyncHandler(async (req, res) => { await remove(req, req.body?.token); return sendResponse(res, 200, 'Token removed', null); }));
    const sensitive = limiters.sensitiveActionRateLimiter || ((_q, _r, n) => n());
    router.post('/test', sensitive, asyncHandler(async (req, res) => {
        const { role, userId } = who(req);
        const found = (await tokens.tokensFor(role, [userId])).get(String(userId)) || [];
        if (!found.length) throw ApiError.badRequest('No device is registered for push on this account. Open the app and allow notifications first.', { code: 'NO_DEVICE' });
        // A test is not an inbox event: it is queued straight to the devices.
        const r = await push().enqueue([{ type: role, id: userId }], { title: 'Test notification', message: 'Push notifications are working on this device.', category: 'test' });
        return sendResponse(res, 200, r.queued ? 'Test notification sent' : 'Push is not configured on the server', { devices: found.length, queued: Boolean(r.queued), ...(r.reason ? { reason: r.reason } : {}) });
    }));
    return router;
};
