import express from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../../../../platform/http/asyncHandler.js';
import { ApiError } from '../../../../../platform/errors/ApiError.js';
import { ROLES, requireRoles, requireApprovedDriver } from '../../../../../core/auth/guards.js';
import { createInboxService } from '../../../../../core/notifications/inbox.js';
import { createRiderLink } from '../../../../../core/riders/riderLink.js';
import { ok, parse, qs } from '../../catalog/lib.js';

/**
 * The driver app's routes, mounted at /api/v1/taxi/drivers (after the public catalog reads). Three kinds:
 *   public     sign-in, sign-up steps, the document / vehicle-field templates (rate limited)
 *   signed in  a DRIVER token; a driver still under review may use these (profile, documents, status)
 *   approved   going online and choosing a work mode need an approved driver
 */
const str = (max = 200) => z.union([z.string(), z.number()]).transform((v) => String(v)).pipe(z.string().max(max));
const phone = str(20);
const step = z.object({ registrationId: str(80), phone: phone.optional() }).passthrough();

const bodySchemas = {
    sendOtp: z.object({ phone, role: str(20).optional() }).passthrough(),
    verifyLogin: z.object({ phone, otp: str(8) }).passthrough(),
    verifyOnboarding: z.object({ registrationId: str(80), phone: phone.optional(), otp: str(8) }).passthrough(),
    refresh: z.object({ refreshToken: str(4000) }),
    documentsStep: step.extend({ documents: z.record(z.any()).optional() }),
};

export const createDriverAuthRouter = ({ auth, limiters, driverAuth, templates }) => {
    const r = express.Router();
    const signIn = [limiters.authRateLimiter];
    const signUp = [limiters.registrationRateLimiter];

    r.post('/auth/send-otp', ...signIn, asyncHandler(async (req, res) => { const b = parse(bodySchemas.sendOtp, req.body); const out = await driverAuth.sendLoginOtp(b); ok(res, out, out.message); }));
    r.post('/auth/verify-otp', ...signIn, asyncHandler(async (req, res) => { const b = parse(bodySchemas.verifyLogin, req.body); const out = await driverAuth.verifyLoginOtp(b); ok(res, out, out.message); }));
    r.post('/auth/refresh-token', ...signIn, asyncHandler(async (req, res) => {
        const { refreshToken } = parse(bodySchemas.refresh, req.body);
        ok(res, await driverAuth.refresh(refreshToken, { check: (who) => auth.checkAccount(who.role, who.userId) }), 'Token refreshed');
    }));
    r.post('/auth/logout', ...signIn, asyncHandler(async (req, res) => ok(res, await driverAuth.logout(typeof req.body?.refreshToken === 'string' ? req.body.refreshToken : ''), 'Logged out')));

    r.post('/onboarding/send-otp', ...signUp, asyncHandler(async (req, res) => { const out = await driverAuth.startOnboarding(parse(bodySchemas.sendOtp, req.body)); ok(res, out, out.message, 201); }));
    r.post('/onboarding/verify-otp', ...signUp, asyncHandler(async (req, res) => { const out = await driverAuth.verifyOnboardingOtp(parse(bodySchemas.verifyOnboarding, req.body)); ok(res, out, out.message); }));
    r.patch('/onboarding/personal', ...signUp, asyncHandler(async (req, res) => { const out = await driverAuth.savePersonal(parse(step.passthrough(), req.body)); ok(res, out, out.message); }));
    r.patch('/onboarding/referral', ...signUp, asyncHandler(async (req, res) => { const out = await driverAuth.saveReferral(parse(step.passthrough(), req.body)); ok(res, out, out.message); }));
    r.patch('/onboarding/vehicle', ...signUp, asyncHandler(async (req, res) => { const out = await driverAuth.saveVehicle(parse(step.passthrough(), req.body)); ok(res, out, out.message); }));
    r.patch('/onboarding/documents', ...signUp, asyncHandler(async (req, res) => { const out = await driverAuth.saveDocuments(parse(bodySchemas.documentsStep, req.body)); ok(res, out, out.message); }));
    r.post('/onboarding/complete', ...signUp, asyncHandler(async (req, res) => { const out = await driverAuth.complete(parse(bodySchemas.documentsStep, req.body)); ok(res, out, out.message, 201); }));
    r.get('/onboarding/session/:id', ...signUp, asyncHandler(async (req, res) => ok(res, await driverAuth.getSession({ registrationId: req.params.id, phone: qs(req.query, 'phone', 20) }))));

    const roleOf = (req) => (qs(req.query, 'role', 12).toLowerCase() === 'owner' ? 'owner' : 'driver');
    const classOf = (req) => qs(req.query, 'driverClass', 20);
    r.get('/document-templates', limiters.apiRateLimiter, asyncHandler(async (req, res) => {
        const results = await templates.list({ activeOnly: true, includeFields: true, role: roleOf(req), driverClass: classOf(req) });
        ok(res, { results, templates: results });
    }));
    r.get('/vehicle-field-templates', limiters.apiRateLimiter, asyncHandler(async (req, res) => {
        const results = await templates.list({ activeOnly: true, templateType: 'vehicle_field', role: roleOf(req) });
        ok(res, { results, fields: results });
    }));
    return r;
};

const idParam = (v) => { if (!/^[a-f\d]{24}$/i.test(String(v))) throw ApiError.notFound('Not found'); return v; };

export const createDriverSelfRouter = ({ auth, limiters, self }) => {
    const r = express.Router();
    const inbox = createInboxService();
    const signedIn = [auth.authenticate, requireRoles(ROLES.DRIVER)];
    const approved = [...signedIn, requireApprovedDriver];
    const riderLink = createRiderLink();
    // The delivery app (one app for food, quick commerce, rides and parcels) asks for the driver session of the same phone.
    r.post('/auth/link-delivery', auth.authenticate, requireRoles(ROLES.DELIVERY_PARTNER), limiters.authRateLimiter, asyncHandler(async (req, res) => ok(res, await riderLink.linkToTaxi(req.user.userId))));
    const who = (req) => ({ role: 'DRIVER', userId: req.user.userId });
    const uid = (req) => req.user.userId;

    r.get('/me', ...signedIn, asyncHandler(async (req, res) => ok(res, await self.me(uid(req)))));
    r.patch('/me', ...signedIn, asyncHandler(async (req, res) => ok(res, await self.updateMe(uid(req), req.body || {}), 'Profile updated')));
    r.delete('/me', ...signedIn, limiters.sensitiveActionRateLimiter, asyncHandler(async (req, res) => ok(res, await self.deleteAccount(uid(req)), 'Account deleted')));
    r.post('/me/delete-request', ...signedIn, limiters.sensitiveActionRateLimiter, asyncHandler(async (req, res) => ok(res, await self.requestDeletion(uid(req), req.body?.reason), 'Deletion request sent', 201)));
    r.get('/approval-status', ...signedIn, asyncHandler(async (req, res) => ok(res, await self.me(uid(req)))));

    r.patch('/documents/:documentKey', ...signedIn, asyncHandler(async (req, res) => ok(res, await self.updateDocument(uid(req), req.params.documentKey, req.body?.document ?? req.body), 'Document saved')));
    r.patch('/vehicle', ...signedIn, asyncHandler(async (req, res) => ok(res, await self.updateVehicle(uid(req), req.body || {}), 'Vehicle updated')));
    r.delete('/vehicle/:id', ...signedIn, asyncHandler(async (req, res) => ok(res, await self.removeVehicle(uid(req), idParam(req.params.id)), 'Vehicle removed')));

    r.get('/emergency-contacts', ...signedIn, asyncHandler(async (req, res) => ok(res, { results: await self.contacts(uid(req)) })));
    r.post('/emergency-contacts', ...signedIn, asyncHandler(async (req, res) => ok(res, { results: await self.addContact(uid(req), req.body || {}) }, 'Contact added', 201)));
    r.delete('/emergency-contacts/:contactId', ...signedIn, asyncHandler(async (req, res) => ok(res, { results: await self.removeContact(uid(req), req.params.contactId) }, 'Contact removed')));

    r.patch('/online', ...approved, asyncHandler(async (req, res) => ok(res, await self.goOnline(uid(req), req.body || {}), 'You are online')));
    r.patch('/offline', ...signedIn, asyncHandler(async (req, res) => ok(res, await self.goOffline(uid(req)), 'You are offline')));
    r.patch('/work-mode', ...approved, asyncHandler(async (req, res) => ok(res, await self.setWorkMode(uid(req), req.body?.workMode ?? req.body?.work_mode), 'Work mode updated')));

    r.post('/fcm-token', ...signedIn, asyncHandler(async (req, res) => ok(res, await self.saveFcmToken(uid(req), req.body || {}), 'Token saved')));
    r.delete('/fcm-token', ...signedIn, asyncHandler(async (req, res) => ok(res, await self.removeFcmToken(uid(req), req.body || {}), 'Token removed')));

    r.get('/notifications', ...signedIn, asyncHandler(async (req, res) => { const out = await inbox.list(who(req), req.query); ok(res, { ...out, results: out.items }); }));
    r.delete('/notifications/:id', ...signedIn, asyncHandler(async (req, res) => { await inbox.dismiss(who(req), idParam(req.params.id)); ok(res, null, 'Notification removed'); }));
    r.delete('/notifications', ...signedIn, asyncHandler(async (req, res) => ok(res, { cleared: await inbox.dismissAll(who(req)) }, 'Notifications cleared')));
    return r;
};
