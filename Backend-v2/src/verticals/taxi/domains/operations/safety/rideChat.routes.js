import express from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../../../../platform/http/asyncHandler.js';
import { ROLES, requireRoles } from '../../../../../core/auth/guards.js';
import { ok, parse, pageOf, qs } from '../../catalog/lib.js';
import { perPerson } from './safety.routes.js';

/**
 * In-ride chat over REST (the sockets in chat.sockets.js use the same service), under /api/v1/taxi/ride-chat. For the ride's
 * own passenger and its assigned driver only; anyone else gets the same 404 as for a ride that is not there.
 *
 *   GET    /:rideId/messages         ?limit&before   messages (oldest first), unread count, whether the chat is still open, quick replies
 *   POST   /:rideId/messages  { message, clientId? } send (a repeat of the same clientId is stored once); only while the trip is on
 *   PATCH  /:rideId/messages/read                    mark the other person's messages read
 *   GET    /quick-replies                            the ready-made lines for the caller's side
 */
const sendBody = z.object({ message: z.string().trim().min(1).max(500), clientId: z.string().max(64).optional() });

export const createRideChatRouter = ({ auth, limiters = {}, chat, now = Date.now }) => {
    const r = express.Router();
    const sensitive = limiters.sensitiveActionRateLimiter ? [limiters.sensitiveActionRateLimiter] : [];
    const who = [auth.authenticate, requireRoles(ROLES.USER, ROLES.DRIVER)];
    const me = (req) => ({ role: req.user.role === ROLES.DRIVER ? 'DRIVER' : 'USER', userId: String(req.user.userId) });
    const limitSend = perPerson(30, 60_000, now);

    r.get('/quick-replies', who, asyncHandler(async (req, res) => ok(res, { results: chat.quickReplies(me(req).role) })));
    r.get('/:rideId/messages', who, asyncHandler(async (req, res) => {
        const { limit } = pageOf(req.query, { def: 100, max: 100 });
        ok(res, await chat.rideMessages({ ...me(req), rideId: req.params.rideId, limit, before: qs(req.query, 'before', 40) }));
    }));
    r.post('/:rideId/messages', [...sensitive, ...who, limitSend], asyncHandler(async (req, res) => {
        const b = parse(sendBody, req.body);
        ok(res, { message: await chat.rideSend({ ...me(req), rideId: req.params.rideId, message: b.message, clientId: b.clientId }) }, 'Message sent', 201);
    }));
    r.patch('/:rideId/messages/read', who, asyncHandler(async (req, res) => ok(res, await chat.rideMarkRead({ ...me(req), rideId: req.params.rideId }))));
    return r;
};
