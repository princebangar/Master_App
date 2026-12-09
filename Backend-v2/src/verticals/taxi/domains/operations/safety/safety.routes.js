import express from 'express';
import { z } from 'zod';
import { ApiError } from '../../../../../platform/errors/ApiError.js';
import { asyncHandler } from '../../../../../platform/http/asyncHandler.js';
import { ROLES, requireRoles } from '../../../../../core/auth/guards.js';
import { recordAudit } from '../../../../../core/audit/audit.js';
import { ok, parse, oid, pageOf, paginatorOf, adminChain, needAny, qs } from '../../catalog/lib.js';
import { trackPageHtml, TRACK_PAGE_CSP } from './trackPage.js';

/**
 * Safety routes, old paths under /api/v1/taxi.
 *
 *   POST /users/sos   POST /drivers/sos   POST /safety/sos         raise an SOS (the role comes from the token, never the body)
 *   GET  /safety/sos            my alerts      PATCH /safety/sos/:id/cancel      cancel my own (false alarm)
 *   GET|POST /safety/trusted-contacts   PUT|DELETE /safety/trusted-contacts/:id    (mine only)
 *   POST /safety/trip/share  { rideId?, hours? }   DELETE /safety/trip/share { rideId? }   GET /safety/shared/:token  (public, nothing personal)
 *   GET /safety/track/:token   the page a shared link opens (public HTML; it reads the line above)
 *   POST /safety/driver/report   GET /safety/settings
 *   admin (taxi_safety): GET /admin/safety/alerts ?status=active|resolved|all &page&limit   GET /alerts/:id
 *        PATCH|PUT /alerts/:id/resolve { note }   PATCH /alerts/:id/acknowledge   GET|PUT /admin/safety/settings
 */
const text = (max) => z.string().trim().max(max);
const sosBody = z.object({
    rideId: z.union([text(60), z.null()]).optional(), deliveryId: z.any().optional(), serviceType: text(30).optional(), tripCode: text(60).optional(),
    pickupAddress: text(300).optional(), dropAddress: text(300).optional(), vehicleLabel: text(120).optional(), locationLabel: text(300).optional(),
    message: text(500).optional(), location: z.any().optional(),
}).strip();
const contactBody = z.object({ name: text(80).min(1), relation: text(40).optional(), phone: z.union([text(30), z.number()]), email: z.union([text(254), z.literal('')]).optional(), is_primary: z.boolean().optional() }).strip();
const contactPatch = contactBody.partial().strip();
const shareBody = z.object({ rideId: z.union([text(60), z.null()]).optional(), hours: z.coerce.number().min(1).max(24).optional() }).strip();
const reportBody = z.object({ rideId: z.union([text(60), z.null()]).optional(), category: text(40).optional(), description: text(2000).min(5) }).strip();
const resolveBody = z.object({ note: text(1000).min(1, 'A note is required to resolve an alert') }).strip();
const settingsBody = z.object({
    enable_sos: z.boolean(), enable_ride_check: z.boolean(), popup_interval_minutes: z.coerce.number().int().min(1).max(240), max_trusted_contacts: z.coerce.number().int().min(1).max(10),
    emergency_helpline: z.string().trim().regex(/^\+?[\d\s-]{2,20}$/, 'Enter a valid helpline number'), alert_timeout_minutes: z.coerce.number().int().min(1).max(120), notify_trusted_contacts: z.boolean(),
}).partial().strip();

/** At most `max` calls per person per window: the SOS and share buttons are cheap to hammer, and nothing here needs more. */
export const perPerson = (max, windowMs, now = Date.now) => {
    const hits = new Map();
    return (req, _res, next) => {
        const key = `${req.user.role}:${req.user.userId}`; const t = now();
        const fresh = (hits.get(key) || []).filter((x) => t - x < windowMs);
        if (fresh.length >= max) return next(ApiError.tooMany('Too many requests. Please wait a moment.'));
        fresh.push(t); hits.set(key, fresh);
        if (hits.size > 5000) for (const [k, v] of hits) if (!v.some((x) => t - x < windowMs)) hits.delete(k);
        return next();
    };
};

const personOf = (req) => ({ role: req.user.role === ROLES.DRIVER ? 'DRIVER' : 'USER', personId: req.user.userId });

export const createSafetyRouters = ({ auth, limiters = {}, safety, now = Date.now }) => {
    const people = [auth.authenticate, requireRoles(ROLES.USER, ROLES.DRIVER)];
    const sensitive = [limiters.sensitiveActionRateLimiter, auth.authenticate].filter(Boolean);
    const sosLimit = perPerson(20, 60_000, now);
    const raise = (fixedRole) => asyncHandler(async (req, res) => {
        const body = parse(sosBody, req.body);
        const r = await safety.raiseSos({ role: fixedRole, personId: req.user.userId, body });
        ok(res, r.alert, r.duplicate ? 'SOS already raised' : 'SOS raised', r.duplicate ? 200 : 201, { duplicate: r.duplicate, helpline: r.helpline });
    });

    const userSos = express.Router(); userSos.post('/', [...sensitive, requireRoles(ROLES.USER), sosLimit], raise('USER'));
    const driverSos = express.Router(); driverSos.post('/', [...sensitive, requireRoles(ROLES.DRIVER), sosLimit], raise('DRIVER'));

    const s = express.Router();
    s.get('/shared/:token', limiters.apiRateLimiter || ((_q, _s, n) => n()), asyncHandler(async (req, res) => ok(res, await safety.sharedView(String(req.params.token || '')))));
    s.get('/track/:token', limiters.apiRateLimiter || ((_q, _s, n) => n()), (_req, res) => {
        res.set({ 'Content-Security-Policy': TRACK_PAGE_CSP, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex' });
        res.type('html').send(trackPageHtml());
    });
    s.post('/sos', [...sensitive, requireRoles(ROLES.USER, ROLES.DRIVER), sosLimit], asyncHandler(async (req, res) => {
        const { role, personId } = personOf(req);
        const r = await safety.raiseSos({ role, personId, body: parse(sosBody, req.body) });
        ok(res, r.alert, r.duplicate ? 'SOS already raised' : 'SOS raised', r.duplicate ? 200 : 201, { duplicate: r.duplicate, helpline: r.helpline });
    }));
    s.get('/sos', people, asyncHandler(async (req, res) => { const { page, limit } = pageOf(req.query, { def: 20, max: 50 }); const r = await safety.listOwn({ ...personOf(req), page, limit }); ok(res, { results: r.results, paginator: paginatorOf(r.total, page, limit) }); }));
    s.patch('/sos/:id/cancel', [...people, sosLimit], asyncHandler(async (req, res) => { const r = await safety.cancelOwn({ ...personOf(req), id: oid(req.params.id, 'alert id') }); ok(res, r.alert, r.duplicate ? 'Already closed' : 'SOS cancelled', 200, { duplicate: r.duplicate }); }));
    s.get('/settings', people, asyncHandler(async (_req, res) => { const c = await safety.settings(); ok(res, { enable_sos: c.enable_sos, enable_ride_check: c.enable_ride_check, popup_interval_minutes: c.popup_interval_minutes, max_trusted_contacts: c.max_trusted_contacts, emergency_helpline: c.emergency_helpline }); }));
    s.get('/trusted-contacts', people, asyncHandler(async (req, res) => { const { role, personId } = personOf(req); ok(res, { results: await safety.listContacts(role, personId) }); }));
    s.post('/trusted-contacts', [...people, sosLimit], asyncHandler(async (req, res) => { const { role, personId } = personOf(req); ok(res, await safety.addContact(role, personId, parse(contactBody, req.body)), 'Contact added', 201); }));
    s.put('/trusted-contacts/:id', people, asyncHandler(async (req, res) => { const { role, personId } = personOf(req); ok(res, await safety.updateContact(role, personId, oid(req.params.id, 'contact id'), parse(contactPatch, req.body)), 'Contact updated'); }));
    s.delete('/trusted-contacts/:id', people, asyncHandler(async (req, res) => { const { role, personId } = personOf(req); ok(res, await safety.deleteContact(role, personId, oid(req.params.id, 'contact id')), 'Contact removed'); }));
    s.post('/trip/share', [...sensitive, requireRoles(ROLES.USER, ROLES.DRIVER), perPerson(10, 60_000, now)], asyncHandler(async (req, res) => { const b = parse(shareBody, req.body); ok(res, await safety.shareTrip({ ...personOf(req), rideId: b.rideId, hours: b.hours }), 'Trip link created', 201); }));
    s.delete('/trip/share', people, asyncHandler(async (req, res) => { const b = parse(shareBody, req.body); ok(res, await safety.revokeShares({ ...personOf(req), rideId: b.rideId }), 'Trip links revoked'); }));
    s.post('/driver/report', [...people, perPerson(10, 60_000, now)], asyncHandler(async (req, res) => ok(res, await safety.reportOther({ ...personOf(req), body: parse(reportBody, req.body) }), 'Report received', 201)));

    // --------------------------------------------------------------------------------------------------- admin
    const guard = (action) => [...adminChain(auth), needAny('taxi_safety', action)];
    const a = express.Router();
    a.get('/alerts', guard('read'), asyncHandler(async (req, res) => {
        const { page, limit } = pageOf(req.query, { def: 25, max: 100 });
        const r = await safety.listAlerts({ status: qs(req.query, 'status') || 'active', page, limit });
        ok(res, { results: r.results, paginator: paginatorOf(r.total, page, limit) });
    }));
    a.get('/alerts/:id', guard('read'), asyncHandler(async (req, res) => ok(res, await safety.getAlert(oid(req.params.id, 'alert id')))));
    const resolve = asyncHandler(async (req, res) => {
        const id = oid(req.params.id, 'alert id'); const { note } = parse(resolveBody, req.body);
        const r = await safety.resolve(id, req.admin, note);
        if (!r.duplicate) await recordAudit(req, 'taxi.safety.resolve', { entity: 'taxi_sos', entityId: id, meta: { note } });
        ok(res, r.alert, r.duplicate ? 'Already resolved' : 'Alert resolved', 200, { duplicate: r.duplicate });
    });
    a.patch('/alerts/:id/resolve', guard('write'), resolve);
    a.put('/alerts/:id/resolve', guard('write'), resolve);
    a.patch('/alerts/:id/acknowledge', guard('write'), asyncHandler(async (req, res) => {
        const id = oid(req.params.id, 'alert id'); const r = await safety.acknowledge(id, req.admin);
        if (!r.duplicate) await recordAudit(req, 'taxi.safety.acknowledge', { entity: 'taxi_sos', entityId: id });
        ok(res, r.alert, r.duplicate ? 'Already acknowledged' : 'Alert acknowledged', 200, { duplicate: r.duplicate });
    }));
    a.get('/settings', guard('read'), asyncHandler(async (_req, res) => ok(res, await safety.settings())));
    a.put('/settings', guard('write'), asyncHandler(async (req, res) => {
        const before = await safety.settings(); const patch = parse(settingsBody, req.body);
        const after = await safety.updateSettings(patch);
        await recordAudit(req, 'taxi.safety.settings_update', { entity: 'taxi_safety_settings', before, after });
        ok(res, after, 'Settings saved');
    }));
    return { userSos, driverSos, safetyRouter: s, adminRouter: a };
};
