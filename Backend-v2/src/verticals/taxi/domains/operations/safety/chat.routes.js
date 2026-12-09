import express from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../../../../platform/http/asyncHandler.js';
import { ApiError } from '../../../../../platform/errors/ApiError.js';
import { ROLES, requireRoles } from '../../../../../core/auth/guards.js';
import { loadAdmin } from '../../../../../core/identity/adminGuard.js';
import { can } from '../../../../../core/identity/permissions.js';
import { recordAudit } from '../../../../../core/audit/audit.js';
import { ok, parse, pageOf, paginatorOf, qs } from '../../catalog/lib.js';
import { perPerson } from './safety.routes.js';

/**
 * Support chat over REST, old paths under /api/v1/taxi/chats (the sockets are in chat.sockets.js and use the same service).
 *
 *   GET    /chats/conversations            a person: their one conversation; an admin (taxi_support): the inbox with unread counts
 *   GET    /chats/messages/:key            ?limit&before        the messages of a conversation (own only for a person)
 *   POST   /chats/messages  { message, conversationKey? | receiverRole + receiverId (admin) }
 *   PATCH  /chats/messages/:key/read       mark the other side's messages read
 *   DELETE /chats/messages/:key            an admin with taxi_support write
 */
const sendBody = z.object({ message: z.string().trim().min(1).max(1000), conversationKey: z.union([z.string().max(200), z.null()]).optional(), receiverRole: z.string().max(10).optional(), receiverId: z.string().max(40).optional() }).strip();

export const createChatRouter = ({ auth, limiters = {}, chat, now = Date.now }) => {
    const r = express.Router();
    const sensitive = limiters.sensitiveActionRateLimiter ? [limiters.sensitiveActionRateLimiter] : [];
    // A passenger, a driver or an admin; an admin's account is re-read (deactivated or demoted loses access at once).
    const who = [auth.authenticate, requireRoles(ROLES.USER, ROLES.DRIVER, ROLES.ADMIN), (req, res, next) => (req.user.role === ROLES.USER || req.user.role === ROLES.DRIVER ? next() : loadAdmin(req, res, next))];
    const actorOf = (req) => (req.admin ? { kind: 'admin', admin: req.admin } : { kind: 'person', role: req.user.role === ROLES.DRIVER ? 'DRIVER' : 'USER', id: req.user.userId });
    const phoneOk = (req) => Boolean(req.admin && (can(req.admin, 'taxi_users', 'read') || can(req.admin, 'taxi_drivers', 'read')));
    const limitSend = perPerson(30, 60_000, now);

    r.get('/conversations', who, asyncHandler(async (req, res) => {
        const { page, limit } = pageOf(req.query, { def: 50, max: 100 });
        const out = await chat.conversations(actorOf(req), { page, limit, phoneOk: phoneOk(req) });
        ok(res, { conversations: out.conversations, paginator: paginatorOf(out.total, page, limit) });
    }));
    r.get('/messages/:key', who, asyncHandler(async (req, res) => {
        const { limit } = pageOf(req.query, { def: 100, max: 100 });
        ok(res, await chat.messages(actorOf(req), req.params.key, { limit, before: qs(req.query, 'before', 40) }));
    }));
    r.post('/messages', [...sensitive, ...who, limitSend], asyncHandler(async (req, res) => {
        const b = parse(sendBody, req.body);
        ok(res, { message: await chat.send(actorOf(req), b) }, 'Message sent', 201);
    }));
    r.patch('/messages/:key/read', who, asyncHandler(async (req, res) => ok(res, await chat.markRead(actorOf(req), req.params.key))));
    r.delete('/messages/:key', who, asyncHandler(async (req, res) => {
        const actor = actorOf(req);
        if (actor.kind !== 'admin') throw ApiError.forbidden('Only the support team can delete a conversation');
        const out = await chat.remove(actor, req.params.key);
        await recordAudit(req, 'taxi.chat.conversation_delete', { entity: 'taxi_chat', entityId: out.conversationKey, meta: { deleted: out.deleted } });
        ok(res, out, 'Conversation deleted');
    }));
    return r;
};
