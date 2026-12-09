import express from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../../../../platform/http/asyncHandler.js';
import { ROLES, requireRoles } from '../../../../../core/auth/guards.js';
import { can } from '../../../../../core/identity/permissions.js';
import { recordAudit } from '../../../../../core/audit/audit.js';
import { ok, parse, oid, pageOf, paginatorOf, adminChain, needAny, qs, flag } from '../../catalog/lib.js';

/**
 * Support routes, old paths under /api/v1/taxi.
 *
 *   GET  /support/titles?userType=            public: the active topics
 *   POST /support/tickets { titleId?|title, description|message, rideId? }   GET /support/tickets/my   GET /support/tickets/:code
 *   POST /support/tickets/:code/reply { message }                              (a passenger or a driver, their own tickets only)
 *   admin (taxi_support): /admin/support/titles CRUD   GET /admin/support/tickets ?status=all|pending|assigned|closed &userType &search &page &limit
 *        GET /tickets/stats   GET /tickets/:code   PATCH /tickets/:code { assignToMe | status }   POST /tickets/:code/reply { message, internal? }
 */
const text = (max) => z.string().trim().max(max);
const createBody = z.object({ titleId: z.union([text(30), z.null(), z.literal('')]).optional(), title: z.union([text(160), z.null()]).optional(), description: text(2000).optional(), message: text(2000).optional(), rideId: z.union([text(60), z.null(), z.literal('')]).optional() }).strip();
const replyBody = z.object({ message: text(2000).min(1) }).strip();
const adminReplyBody = z.object({ message: text(2000).min(1), internal: flag.optional() }).strip();
const patchBody = z.object({ assignToMe: flag.optional(), status: z.enum(['pending', 'assigned', 'closed']).optional() }).strip();
const titleBody = z.object({ title: text(120).min(2), userType: z.enum(['user', 'driver', 'owner']).optional(), active: flag.optional(), order: z.coerce.number().int().min(0).max(10_000).optional() }).strip();
const titlePatch = titleBody.partial().strip();

const personOf = (req) => ({ role: req.user.role === ROLES.DRIVER ? 'DRIVER' : 'USER', personId: req.user.userId });

export const createSupportRouters = ({ auth, limiters = {}, support }) => {
    const people = [auth.authenticate, requireRoles(ROLES.USER, ROLES.DRIVER)];
    const sensitive = limiters.sensitiveActionRateLimiter ? [limiters.sensitiveActionRateLimiter] : [];

    const s = express.Router();
    s.get('/titles', asyncHandler(async (req, res) => ok(res, { results: await support.listTitles({ userType: qs(req.query, 'userType', 10), activeOnly: true }) })));
    s.post('/tickets', [...sensitive, ...people], asyncHandler(async (req, res) => { const r = await support.create({ ...personOf(req), body: parse(createBody, req.body) }); ok(res, r.ticket, r.duplicate ? 'Ticket already raised' : 'Ticket raised', r.duplicate ? 200 : 201, { duplicate: r.duplicate }); }));
    s.get('/tickets/my', people, asyncHandler(async (req, res) => { const { page, limit } = pageOf(req.query, { def: 20, max: 100 }); const r = await support.listMine({ ...personOf(req), page, limit, status: qs(req.query, 'status', 10) }); ok(res, { results: r.results, paginator: paginatorOf(r.total, page, limit) }); }));
    s.get('/tickets/:code', people, asyncHandler(async (req, res) => ok(res, await support.getMine({ ...personOf(req), code: req.params.code }))));
    s.post('/tickets/:code/reply', [...sensitive, ...people], asyncHandler(async (req, res) => ok(res, await support.replyMine({ ...personOf(req), code: req.params.code, message: parse(replyBody, req.body).message }), 'Reply sent', 201)));

    // ---------------------------------------------------------------------------------------------------- admin
    const guard = (action) => [...adminChain(auth), needAny('taxi_support', action)];
    const phoneOf = (req) => ({ phoneOk: can(req.admin, 'taxi_users', 'read') || can(req.admin, 'taxi_drivers', 'read') });
    const a = express.Router();
    a.get('/titles', guard('read'), asyncHandler(async (req, res) => ok(res, { results: await support.listTitles({ userType: qs(req.query, 'userType', 10) }) })));
    a.post('/titles', guard('write'), asyncHandler(async (req, res) => { const t = await support.createTitle(parse(titleBody, req.body)); await recordAudit(req, 'taxi.support.title_create', { entity: 'taxi_support_title', entityId: t.id, after: t }); ok(res, t, 'Topic created', 201); }));
    a.patch('/titles/:id', guard('write'), asyncHandler(async (req, res) => { const t = await support.updateTitle(oid(req.params.id, 'topic id'), parse(titlePatch, req.body)); await recordAudit(req, 'taxi.support.title_update', { entity: 'taxi_support_title', entityId: t.id, after: t }); ok(res, t, 'Topic updated'); }));
    a.delete('/titles/:id', guard('write'), asyncHandler(async (req, res) => { const id = oid(req.params.id, 'topic id'); const r = await support.deleteTitle(id); await recordAudit(req, 'taxi.support.title_delete', { entity: 'taxi_support_title', entityId: id }); ok(res, r, 'Topic deleted'); }));
    a.get('/tickets/stats', guard('read'), asyncHandler(async (_req, res) => ok(res, await support.stats())));
    a.get('/tickets', guard('read'), asyncHandler(async (req, res) => {
        const { page, limit } = pageOf(req.query, { def: 25, max: 100 });
        const r = await support.listAdmin({ status: qs(req.query, 'status', 12), userType: qs(req.query, 'userType', 10), search: qs(req.query, 'search', 80), page, limit }, phoneOf(req));
        ok(res, { results: r.results, paginator: paginatorOf(r.total, page, limit) });
    }));
    a.get('/tickets/:code', guard('read'), asyncHandler(async (req, res) => ok(res, await support.getAdmin(req.params.code, phoneOf(req)))));
    a.patch('/tickets/:code', guard('write'), asyncHandler(async (req, res) => {
        const r = await support.updateAdmin(req.params.code, parse(patchBody, req.body), req.admin, phoneOf(req));
        if (r.changed) await recordAudit(req, `taxi.support.ticket_${r.note}`, { entity: 'taxi_support_ticket', entityId: req.params.code });
        ok(res, r.ticket, r.changed ? 'Ticket updated' : 'No change', 200, { changed: r.changed });
    }));
    a.post('/tickets/:code/reply', [...sensitive, ...guard('write')], asyncHandler(async (req, res) => {
        const b = parse(adminReplyBody, req.body);
        const t = await support.replyAdmin(req.params.code, b, req.admin, phoneOf(req));
        await recordAudit(req, b.internal ? 'taxi.support.ticket_note' : 'taxi.support.ticket_reply', { entity: 'taxi_support_ticket', entityId: req.params.code });
        ok(res, t, 'Reply sent', 201);
    }));
    return { supportRouter: s, adminRouter: a };
};
