import express from 'express';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { need } from '../../../../core/identity/adminGuard.js';
import { recordAudit } from '../../../../core/audit/audit.js';
import { ok, qs, pageOf, metaOf, searchRe } from './lib/kit.js';

/**
 * Support tickets (admin). Under /v1/services/admin, permission `sv_support`.
 *
 *   GET   /support/tickets       ?status=open|in_progress|closed &category= &from=customer|worker &waiting=1 &search= &page= &limit=
 *                                counts: per status + refundOpen (refund requests not closed)
 *   GET   /support/tickets/:id   the ticket with the whole conversation
 *   POST  /support/tickets/:id/reply   { text }   (an open ticket becomes in_progress; a closed one must be reopened first)
 *   PATCH /support/tickets/:id         { status?, priority? }
 *   GET   /support/assignees           the admins a ticket can be handed to
 *   PUT   /support/tickets/:id/assign  { adminId | null }   hand the ticket to one admin, or take it back
 *   (list also takes ?assignee=me|unassigned|<adminId>; reply takes { text?, attachments?: [url] })
 */
export const createSupportAdminRouter = ({ support }) => {
    const r = express.Router();
    r.get('/support/tickets', need('sv_support'), asyncHandler(async (req, res) => {
        const { page, limit, skip } = pageOf(req.query, { def: 30, max: 100 });
        const out = await support.adminList({
            status: qs(req.query, 'status', 20), category: qs(req.query, 'category', 20), from: qs(req.query, 'from', 10),
            waiting: qs(req.query, 'waiting', 5) === '1', assignee: qs(req.query, 'assignee', 30), adminId: req.admin?.id, search: searchRe(qs(req.query, 'search')), page, limit, skip,
        });
        ok(res, { ...out, meta: metaOf(out.total, page, limit) });
    }));
    r.get('/support/tickets/:id', need('sv_support'), asyncHandler(async (req, res) => ok(res, await support.adminOne(req.params.id))));
    r.post('/support/tickets/:id/reply', need('sv_support', 'write'), asyncHandler(async (req, res) => {
        const out = await support.adminReply(req.params.id, req.body, req.admin);
        await recordAudit(req, 'svTicket.reply', { entity: 'svTicket', entityId: req.params.id, after: { status: out.ticket.status } });
        ok(res, out, 'Reply sent');
    }));
    r.patch('/support/tickets/:id', need('sv_support', 'write'), asyncHandler(async (req, res) => {
        const out = await support.adminUpdate(req.params.id, req.body);
        await recordAudit(req, 'svTicket.update', { entity: 'svTicket', entityId: req.params.id, after: { status: out.ticket.status, priority: out.ticket.priority } });
        ok(res, out, 'Ticket updated');
    }));
    r.get('/support/assignees', need('sv_support'), asyncHandler(async (_req, res) => ok(res, await support.adminAssignees())));
    r.put('/support/tickets/:id/assign', need('sv_support', 'write'), asyncHandler(async (req, res) => {
        const out = await support.adminAssign(req.params.id, req.body);
        await recordAudit(req, 'svTicket.assign', { entity: 'svTicket', entityId: req.params.id, after: { assignedTo: out.ticket.assignedTo?.id || null } });
        ok(res, out, out.ticket.assignedTo ? 'Ticket assigned' : 'Ticket unassigned');
    }));
    return r;
};
