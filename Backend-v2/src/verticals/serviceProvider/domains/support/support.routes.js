import express from 'express';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { sendResponse } from '../../../../platform/http/response.js';
import { idempotency } from '../../../../core/idempotency/idempotency.js';

/**
 * Support tickets for the person who raised them. The same four endpoints for a customer (mounted at /v1/services/support,
 * customer token) and a worker (mounted at /v1/services/worker/support, worker token); the owner is always the token's id.
 *
 *   POST /tickets                 { category?, subject, message, bookingId?, attachments?: [url] }   raise a ticket (a double tap is one ticket)
 *   GET  /tickets                 ?status=open|in_progress|closed               own tickets, latest activity first
 *   GET  /tickets/:id             one ticket with the whole conversation
 *   POST /tickets/:id/reply       { text?, attachments?: [url] }                  write back (not on a closed ticket)
 */
const send = (res, message, data, status = 200) => sendResponse(res, status, message, data);

export const createPersonSupportRouter = ({ limiters, support, type }) => {
    const r = express.Router();
    const who = (req) => ({ type, id: req.user.userId });
    r.post('/tickets', limiters.sensitiveActionRateLimiter, idempotency({ implicitWindowMs: 10_000 }), asyncHandler(async (req, res) => {
        const out = await support.create(who(req), req.body);
        send(res, out.duplicate ? 'Ticket already raised' : 'Ticket raised', out, out.duplicate ? 200 : 201);
    }));
    r.get('/tickets', asyncHandler(async (req, res) => send(res, 'Tickets', await support.listMine(who(req), { status: req.query.status }))));
    r.get('/tickets/:id', asyncHandler(async (req, res) => send(res, 'Ticket', await support.oneMine(who(req), req.params.id))));
    r.post('/tickets/:id/reply', limiters.sensitiveActionRateLimiter, asyncHandler(async (req, res) => send(res, 'Message sent', await support.replyMine(who(req), req.params.id, req.body))));
    return r;
};
