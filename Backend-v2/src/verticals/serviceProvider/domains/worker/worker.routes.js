import express from 'express';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { sendResponse } from '../../../../platform/http/response.js';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { multipartBody } from '../../../../core/files/multipart.js';
import { uploadLimits } from '../../../../core/files/files.module.js';
import { addWorkerJobRoutes } from '../booking/bookings.routes.js';
import { readPass } from '../../../../core/notifications/offerPass.js';
import { issueLocationToken } from '../../../../core/tracking/locationSharing.js';

/**
 * The worker's endpoints under /v1/services/worker.
 *
 * `createWorkerPublicRouter` needs no token (a new worker has none): the sign-up form's options, phone code sign-in, sign-up and
 * "send again". `createWorkerRouter` is mounted behind sign-in as an approved worker; the id always comes from the token.
 *
 *   GET   /onboarding/config          documents to upload + services to choose from
 *   POST  /auth/request-otp           { phone }
 *   POST  /auth/verify-otp            { phone, otp, fcmToken? }
 *   POST  /auth/refresh-token         { refreshToken }
 *   POST  /auth/logout                { refreshToken, fcmToken? }
 *   POST  /register  (multipart)      name, phone, address, city, email?, serviceIds, acceptTerms, profilePhoto, doc_<key>...
 *   POST  /reverify  (multipart)      same fields; only what changed (a rejected document must be sent again)
 *   GET   /me         PATCH /me (multipart)    PUT /me/services { serviceIds }     DELETE /me
 */
const send = (res, message, data, status = 200) => sendResponse(res, status, message, data);
const str = (v, max = 4096) => (typeof v === 'string' ? v.slice(0, max) : '');

export const createWorkerPublicRouter = ({ limiters, account, dispatch = null }) => {
    const router = express.Router();
    const auth = limiters.authRateLimiter;
    // The floating request card's "Pass" while the app is closed: no sign-in, the signed pass of the job push is the proof (it can only pass on that job).
    if (dispatch) router.post('/offers/refuse', limiters.apiRateLimiter, asyncHandler(async (req, res) => {
        const pass = readPass('sv', str(req.body?.pass, 600));
        if (!pass) throw ApiError.badRequest('This request is no longer valid.');
        await dispatch.decline(pass.who, pass.id);
        return send(res, 'Job passed', null);
    }));
    router.get('/onboarding/config', asyncHandler(async (_req, res) => send(res, 'Onboarding options', await account.onboardingConfig())));
    router.post('/auth/request-otp', auth, asyncHandler(async (req, res) => send(res, 'Code sent', await account.requestOtp(req.body?.phone))));
    router.post('/auth/verify-otp', auth, asyncHandler(async (req, res) => send(res, 'Verified', await account.verifyOtp(req.body?.phone, req.body?.otp, { fcmToken: str(req.body?.fcmToken) }))));
    router.post('/auth/refresh-token', auth, asyncHandler(async (req, res) => {
        if (typeof req.body?.refreshToken !== 'string') throw ApiError.badRequest('refreshToken is required');
        return send(res, 'Token refreshed', await account.refresh(req.body.refreshToken));
    }));
    router.post('/auth/logout', auth, asyncHandler(async (req, res) => {
        await account.logout(str(req.body?.refreshToken, 2000), { fcmToken: str(req.body?.fcmToken) });
        return send(res, 'Logged out', null);
    }));
    router.post('/register', limiters.registrationRateLimiter, multipartBody(uploadLimits()), asyncHandler(async (req, res) =>
        send(res, 'Application submitted for approval', await account.register(req.body || {}, req.files || []), 201)));
    router.post('/reverify', limiters.registrationRateLimiter, multipartBody(uploadLimits()), asyncHandler(async (req, res) =>
        send(res, 'Application sent for review again', await account.reverify(req.body || {}, req.files || []))));
    return router;
};

export const createWorkerRouter = ({ limiters, account, invalidate = () => {}, bookings = null, jobs = null, payments = null, money = null }) => {
    const router = express.Router();
    const mp = multipartBody(uploadLimits());
    const me = (req) => req.user.userId;
    router.get('/me', asyncHandler(async (req, res) => send(res, 'Profile fetched', await account.profile(me(req)))));
    router.patch('/me', limiters.sensitiveActionRateLimiter, mp, asyncHandler(async (req, res) => send(res, 'Profile updated', await account.update(me(req), req.body || {}, req.files || []))));
    router.put('/me/services', limiters.sensitiveActionRateLimiter, asyncHandler(async (req, res) => send(res, 'Services updated', await account.setServices(me(req), req.body?.serviceIds))));
    router.delete('/me', limiters.sensitiveActionRateLimiter, asyncHandler(async (req, res) => {
        const out = await account.deleteAccount(me(req));
        invalidate('WORKER', me(req)); // the auth check caches an account for a few seconds: forget it so the token stops working now
        return send(res, 'Account closed', out);
    }));
    router.get('/location-token', asyncHandler(async (req, res) => send(res, 'Location token', issueLocationToken('worker', me(req)))));
    // this phone's push token: kept fresh while the worker is signed in (Firebase changes it now and then)
    router.post('/fcm-token', limiters.sensitiveActionRateLimiter, asyncHandler(async (req, res) => {
        const token = str(req.body?.token).trim();
        if (!token) throw ApiError.badRequest('token is required');
        await account.saveToken(me(req), token);
        return send(res, 'Device saved', null);
    }));
    router.delete('/fcm-token', limiters.sensitiveActionRateLimiter, asyncHandler(async (req, res) => {
        await account.removeToken(me(req), str(req.body?.token).trim());
        return send(res, 'Device removed', null);
    }));
    if (bookings) addWorkerJobRoutes(router, { limiters, bookings, jobs, payments, money }); // online switch, job requests, accept / decline, my jobs
    return router;
};
