import express from 'express';
import { asyncHandler } from '../../../../../platform/http/asyncHandler.js';
import { sendResponse } from '../../../../../platform/http/response.js';
import { ApiError } from '../../../../../platform/errors/ApiError.js';
import { ROLES, requireRoles } from '../../../../../core/auth/guards.js';

const str = (v, max = 300) => (typeof v === 'string' ? v.slice(0, max) : '');
const platformOf = (v) => (['mobile', 'android', 'ios'].includes(String(v || '').toLowerCase()) ? 'mobile' : 'web');
const ua = (req) => str(req.headers['user-agent'], 300);

/**
 * The passenger app's own routes, mounted at /api/v1/taxi/users (the public catalog reads share that mount and come first).
 *
 *   POST /auth/send-otp  { phone }                                 -> 201 { message, session }
 *   POST /auth/verify-otp { phone, otp, token?, platform? }         -> { exists, token, accessToken, refreshToken, user } | { exists:false, phone }
 *   POST /otp-login      { phone, otp }                             same as verify-otp (the code is required)
 *   POST /signup         { name, phone, email?, gender?, profileImage?, referralCode? }   after verify-otp on the same device
 *   POST /profile-image  { dataUrl }                                -> 201 { secureUrl, publicId }
 *   GET|PATCH /me, POST /me/delete-request { reason }
 *   GET /notifications, DELETE /notifications/:id, DELETE /notifications
 *
 * Password sign-in (/login) and the open /register route of the old backend answer 410: no app uses them.
 */
export const createPassengerSelfRouter = ({ auth, limiters, passengerAuth, profile }) => {
    const r = express.Router();
    const guard = limiters.authRateLimiter;
    const sensitive = limiters.sensitiveActionRateLimiter;
    const mine = [auth.authenticate, requireRoles(ROLES.USER)];
    const run = (message, status, fn) => asyncHandler(async (req, res) => sendResponse(res, status, message, await fn(req)));

    r.post('/auth/send-otp', guard, run('OTP sent', 201, (req) => passengerAuth.sendOtp(req.body?.phone)));

    const verify = (req) => passengerAuth.verifyOtp(req.body?.phone, req.body?.otp, {
        userAgent: ua(req), fcmToken: str(req.body?.fcmToken || req.body?.token, 4096), platform: platformOf(req.body?.platform),
    });
    r.post('/auth/verify-otp', guard, run('OTP verified', 200, verify));
    r.post('/otp-login', guard, run('OTP verified', 200, (req) => {
        if (!str(String(req.body?.otp ?? ''), 10).trim()) throw ApiError.badRequest('Enter the OTP sent to your phone');
        return verify(req);
    }));

    r.post('/signup', guard, run('Signed up', 201, (req) => passengerAuth.signup(req.body, {
        userAgent: ua(req), fcmToken: str(req.body?.fcmToken || req.body?.token, 4096), platform: platformOf(req.body?.platform),
    })));

    const gone = asyncHandler(async () => { throw new ApiError(410, 'Password sign-in is no longer available. Sign in with the code sent to your phone.'); });
    r.post('/login', guard, gone);
    r.post('/register', guard, gone);

    // Before sign-up there is no token yet, so this one is open; the registration limit keeps it from being a free file host.
    r.post('/profile-image', limiters.registrationRateLimiter, run('Image uploaded', 201, (req) => profile.uploadPhoto(req.body?.dataUrl)));

    r.get('/me', ...mine, run('Profile fetched', 200, (req) => profile.me(req.user.userId)));
    r.patch('/me', ...mine, run('Profile updated', 200, (req) => profile.update(req.user.userId, req.body)));
    r.post('/me/delete-request', ...mine, sensitive, asyncHandler(async (req, res) => {
        const result = await profile.requestDeletion(req.user.userId, req.body?.reason);
        const { created, ...data } = result;
        return sendResponse(res, created ? 201 : 200, created ? 'Deletion request sent for admin review' : 'Deletion request is already pending admin review', data);
    }));

    r.get('/notifications', ...mine, run('Notifications fetched', 200, (req) => profile.notifications(req.user.userId)));
    r.delete('/notifications/:id', ...mine, run('Notification removed', 200, async (req) => { await profile.dismissNotification(req.user.userId, req.params.id); return null; }));
    r.delete('/notifications', ...mine, run('All notifications cleared', 200, async (req) => ({ cleared: await profile.clearNotifications(req.user.userId) })));

    return r;
};
