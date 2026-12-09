import express from 'express';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { sendResponse } from '../../../../platform/http/response.js';
import { loadAdmin, need } from '../../../../core/identity/adminGuard.js';

/**
 * /v1/food/chat, behind auth.authenticate + requireRoles(USER, RESTAURANT, DELIVERY_PARTNER, ADMIN) (same paths as the old backend).
 *
 *   POST  /messages                                   { text, orderId?, peerRole?, peerId? }   -> 201 { message }
 *   GET   /messages?conversationId&page&limit         oldest -> newest, marks mine read
 *   GET   /conversations?orderId                      { conversations: [...] }
 *   POST  /conversations                              { peerToken?='ADMIN', title?, orderId? } -> 201 { conversation } (same thread on a double tap)
 *   PATCH /conversations/:conversationId/status       { status: open | in_progress | closed }
 *   PATCH /conversations/:conversationId/read
 *
 * An admin is re-read from the database (loadAdmin) and needs the support permission: read to look, write to reply or change status.
 */
export const createChatRouter = ({ chat, limiters = {} }) => {
    const router = express.Router();
    const pass = (_q, _r, n) => n();
    const writeLimit = limiters.sensitiveActionRateLimiter || pass;
    const isAdmin = (req) => ['ADMIN', 'SUPER_ADMIN'].includes(String(req.user?.role).toUpperCase());
    const adminGate = (action) => [
        (req, res, next) => (isAdmin(req) ? loadAdmin(req, res, next) : next()),
        (req, res, next) => (isAdmin(req) ? need('support', action)(req, res, next) : next()),
    ];
    const me = (req) => ({ role: req.user.role, id: isAdmin(req) ? req.admin.id : req.user.userId });

    router.post('/messages', writeLimit, ...adminGate('write'), asyncHandler(async (req, res) =>
        sendResponse(res, 201, 'Message sent', { message: await chat.sendMessage(me(req), req.body) })));
    router.get('/messages', ...adminGate('read'), asyncHandler(async (req, res) =>
        sendResponse(res, 200, 'Messages fetched', await chat.getHistory(me(req), { conversationId: req.query.conversationId, page: req.query.page, limit: req.query.limit }))));
    router.get('/conversations', ...adminGate('read'), asyncHandler(async (req, res) =>
        sendResponse(res, 200, 'Conversations fetched', await chat.listConversations(me(req), { orderId: req.query.orderId }))));
    router.post('/conversations', writeLimit, ...adminGate('write'), asyncHandler(async (req, res) =>
        sendResponse(res, 201, 'Conversation created', await chat.createConversation(me(req), req.body))));
    router.patch('/conversations/:conversationId/status', ...adminGate('write'), asyncHandler(async (req, res) =>
        sendResponse(res, 200, 'Conversation updated', await chat.updateConversationStatus(me(req), req.params.conversationId, req.body?.status))));
    router.patch('/conversations/:conversationId/read', ...adminGate('read'), asyncHandler(async (req, res) =>
        sendResponse(res, 200, 'Marked as read', await chat.markRead(me(req), req.params.conversationId))));
    return router;
};
