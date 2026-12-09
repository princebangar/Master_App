import express from 'express';
import { createPartnerDocumentsPublicRouter } from '../../../../core/partners/partnerDocuments.routes.js';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { sendResponse } from '../../../../platform/http/response.js';
import { multipartBody } from '../../../../core/files/multipart.js';
import { uploadLimits, requireFile } from '../../../../core/files/files.module.js';
import { fileStorage } from '../../../../core/files/storage.js';

/**
 * Partner sign-up for Quick Commerce stores, mounted at /v1/qc/partner (what the partner website and app call).
 *
 *   POST /request-otp               { phone, type, purpose? }        send the code
 *   POST /verify-otp                { phone, otp, type, purpose? }   where this partner stands (+ an onboarding token, or a session once approved)
 *                                   purpose: 'login' (registered numbers only) or 'register' (new numbers only); omitted, either
 *   POST /web-login/request-otp     { email, password, type }        owner email + password, the code goes to the phone on file
 *   POST /web-login/resend-otp      { ticket, email }
 *   POST /web-login/verify-otp      { ticket, email, otp, type }
 *   GET  /application               (onboarding token)  the saved application + checklist
 *   POST /application               (onboarding token)  submit, update or resubmit
 *   POST /upload                    (onboarding token)  one document or photo -> { url }
 *
 * The onboarding token is not a store session (see onboarding.service.js).
 */
const PRIVATE_KINDS = new Set(['pan', 'gst', 'fssai', 'documents', 'kyc', 'bank', 'registration']);
const word = (raw) => String(raw || '').toLowerCase().split(/[\\/]+/).pop().replace(/[^a-z0-9_-]/g, '');

export const createPartnerOnboardingRouter = ({ onboarding, limiters, storage = fileStorage }) => {
    const router = express.Router();
    const mp = multipartBody(uploadLimits());
    const send = (res, message, data, status = 200) => sendResponse(res, status, message, data);

    // The dedicated header first: the partner app's HTTP client stamps Authorization with any stored store session, which would hide this token.
    const tokenOf = (req) => {
        const dedicated = String(req.headers['x-onboarding-token'] || '').trim();
        if (dedicated) return dedicated;
        const h = String(req.headers.authorization || '');
        return h.startsWith('Bearer ') ? h.slice(7) : '';
    };

    router.post('/request-otp', limiters.authRateLimiter, asyncHandler(async (req, res) => send(res, 'OTP sent', await onboarding.requestOtp(req.body || {}))));
    router.post('/verify-otp', limiters.authRateLimiter, asyncHandler(async (req, res) => send(res, 'Verified', await onboarding.verifyOtp(req.body || {}))));
    router.post('/web-login/request-otp', limiters.authRateLimiter, asyncHandler(async (req, res) => send(res, 'OTP sent to your registered mobile number', await onboarding.webLoginRequestOtp(req.body || {}))));
    router.post('/web-login/resend-otp', limiters.authRateLimiter, asyncHandler(async (req, res) => send(res, 'OTP sent to your registered mobile number', await onboarding.webLoginResendOtp(req.body || {}))));
    router.post('/web-login/verify-otp', limiters.authRateLimiter, asyncHandler(async (req, res) => send(res, 'Signed in', await onboarding.webLoginVerifyOtp(req.body || {}))));

    router.use(createPartnerDocumentsPublicRouter('qc')); // GET /documents-config: what the sign-up form asks for
    router.get('/application', asyncHandler(async (req, res) => send(res, 'Application', await onboarding.getApplication(tokenOf(req)))));
    router.post('/application', limiters.registrationRateLimiter, asyncHandler(async (req, res) => send(res, 'Application submitted', await onboarding.submitApplication(tokenOf(req), req.body || {}))));

    router.post('/upload', limiters.registrationRateLimiter, mp, asyncHandler(async (req, res) => {
        onboarding.readToken(tokenOf(req)); // only a partner who proved a phone may upload
        const file = requireFile(req);
        const kind = word(req.body?.folder || req.body?.kind) || 'misc';
        const visibility = PRIVATE_KINDS.has(kind) ? 'private' : 'public';
        const stored = await storage.put({ buffer: file.buffer, folder: `qc/partners/${kind}`, visibility, allow: visibility === 'private' ? undefined : ['image/jpeg', 'image/png', 'image/webp', 'image/gif'] });
        return send(res, 'Uploaded', { url: stored.url || storage.signedUrl(stored.key), publicId: stored.key, mime: stored.mime }, 201);
    }));

    return router;
};
