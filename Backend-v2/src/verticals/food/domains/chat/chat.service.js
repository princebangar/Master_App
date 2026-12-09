import mongoose from 'mongoose';
import { z } from 'zod';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { events as defaultEvents, EVENTS } from '../../../../core/realtime/events.js';
import { FoodOrder } from '../../../../engines/commerce/orders/order.model.js';
import { isTerminal } from '../../../../engines/commerce/orders/orderStatus.js';
import { Customer } from '../../../../core/customers/customer.model.js';
import { FoodRestaurant } from '../restaurants/restaurant.model.js';
import { FoodDeliveryPartner } from '../delivery/deliveryPartner.model.js';
import { FoodChatMessage, FoodChatConversation } from './chat.models.js';

/**
 * Chat between the people of an order (customer, restaurant, assigned rider) and with support (the shared ADMIN inbox).
 * Ported from the old chat.service.js with the same ids, collections and response shapes, plus:
 *   - an order chat closes ORDER_CHAT_GRACE_MS after the order ends (no messaging a rider weeks later);
 *   - a closed support thread refuses new messages from the customer side (support can still write, which reopens nothing);
 *   - a non-admin thread always needs a shared order, also when opened through POST /conversations;
 *   - someone who is not on an order or a thread gets 404, not a hint that it exists.
 */
export const ROLES = ['USER', 'RESTAURANT', 'DELIVERY_PARTNER', 'ADMIN'];
export const ORDER_CHAT_GRACE_MS = 2 * 60 * 60 * 1000;
const STATUSES = ['open', 'in_progress', 'closed'];
const isId = (v) => typeof v === 'string' && /^[a-f\d]{24}$/i.test(v);
const oid = (v) => new mongoose.Types.ObjectId(String(v));

export const normRole = (role) => (String(role).toUpperCase() === 'SUPER_ADMIN' ? 'ADMIN' : String(role).toUpperCase());
export const partyToken = (role, id) => (normRole(role) === 'ADMIN' ? 'ADMIN' : `${normRole(role)}:${String(id)}`);
const parseToken = (t) => (t === 'ADMIN' ? { role: 'ADMIN', id: null } : { role: t.split(':')[0], id: t.split(':')[1] || null });
const conversationKey = (a, b, orderId) => `${orderId ? String(orderId) : 'direct'}::${[a, b].sort().join('|')}`;
const isUserRiderPair = (a, b) => [a, b].sort().join('|') === 'DELIVERY_PARTNER|USER';

const sendBody = z.object({
    text: z.string().trim().min(1, 'Message text is required').max(2000, 'Message is too long (max 2000 chars)'),
    peerRole: z.string().trim().toUpperCase().refine((r) => ROLES.includes(r), 'Invalid peerRole').optional().or(z.literal('')),
    peerId: z.string().optional(),
    orderId: z.string().optional(),
    clientId: z.string().trim().min(1).max(64).optional(),
}).passthrough();
const openBody = z.object({
    peerToken: z.string().trim().max(80).optional(),
    title: z.string().trim().max(200).optional(),
    orderId: z.string().optional(),
}).passthrough();
const parse = (schema, input) => {
    const r = schema.safeParse(input || {});
    if (!r.success) throw ApiError.badRequest(r.error.issues[0]?.message || 'Invalid input');
    return r.data;
};

export const serializeMessage = (doc) => {
    const m = doc?.toObject ? doc.toObject() : doc;
    return {
        id: String(m._id), conversationId: m.conversationId, orderId: m.orderId ? String(m.orderId) : null,
        senderRole: m.senderRole, senderId: String(m.senderId), recipientRole: m.recipientRole, recipientId: m.recipientId ? String(m.recipientId) : null,
        text: m.text, readAt: m.readAt || null, createdAt: m.createdAt, clientId: m.clientId || null,
    };
};
const serializeConversation = (doc, extra = {}) => ({
    conversationId: doc.conversationId, orderId: doc.orderId ? String(doc.orderId) : null, title: doc.title || '', peerToken: doc.peerToken,
    status: doc.status, createdAt: doc.createdAt, closedAt: doc.closedAt || null, lastMessage: '', lastAt: null, unread: 0, ...extra,
});

export const createChatService = ({ events = defaultEvents, now = () => new Date() } = {}) => {
    const loadOrder = async (orderId) => {
        if (!isId(orderId)) throw ApiError.badRequest('Invalid order id');
        const o = await FoodOrder.findById(orderId).select('userId restaurantId dispatch.deliveryPartnerId orderStatus deliveryState.deliveredAt cancelledAt updatedAt').lean();
        if (!o) throw ApiError.notFound('Order not found');
        return o;
    };
    const partiesOf = (o) => ({
        USER: o.userId ? String(o.userId) : '', RESTAURANT: o.restaurantId ? String(o.restaurantId) : '',
        DELIVERY_PARTNER: o.dispatch?.deliveryPartnerId ? String(o.dispatch.deliveryPartnerId) : '',
    });
    const assertOnOrder = (o, role, id) => {
        if (role === 'ADMIN') return;
        if (partiesOf(o)[role] !== String(id)) throw ApiError.notFound('Order not found');
    };
    const assertChatOpen = (o) => {
        if (!isTerminal(o.orderStatus)) return;
        const endedAt = o.deliveryState?.deliveredAt || o.cancelledAt || o.updatedAt;
        if (endedAt && now().getTime() - new Date(endedAt).getTime() > ORDER_CHAT_GRACE_MS) {
            throw ApiError.conflict('Chat for this order has closed. Please contact support instead.');
        }
    };
    const peerExists = async (role, id) => {
        const Model = { USER: Customer, RESTAURANT: FoodRestaurant, DELIVERY_PARTNER: FoodDeliveryPartner }[role];
        if (!Model || !isId(id)) return false;
        return Boolean(await Model.exists({ _id: oid(id), deletedAt: null }));
    };
    const audienceOf = (participants) => participants.map(parseToken);

    /** Who the message is for comes from the ORDER, never from a client-supplied id. */
    const recipientOnOrder = (me, o, peerRole) => {
        const parties = partiesOf(o);
        if (peerRole) {
            if (peerRole === me.role) throw ApiError.badRequest('Cannot message yourself');
            if (!parties[peerRole]) {
                throw ApiError.badRequest(peerRole === 'DELIVERY_PARTNER' ? 'No delivery partner is assigned to this order yet' : `This order has no ${peerRole.toLowerCase()} to message`);
            }
            return { role: peerRole, id: parties[peerRole] };
        }
        if (me.role === 'USER') {
            if (!parties.DELIVERY_PARTNER) throw ApiError.badRequest('No delivery partner is assigned to this order yet');
            return { role: 'DELIVERY_PARTNER', id: parties.DELIVERY_PARTNER };
        }
        if (me.role === 'DELIVERY_PARTNER') return { role: 'USER', id: parties.USER };
        throw ApiError.badRequest('peerRole is required for this sender');
    };

    const sendMessage = async (who, body) => {
        const me = { role: normRole(who.role), id: String(who.id) };
        const b = parse(sendBody, body);
        const peerRoleIn = b.peerRole || '';
        const orderIdRaw = b.orderId ? String(b.orderId) : '';
        const adminInvolved = me.role === 'ADMIN' || peerRoleIn === 'ADMIN';
        if (!adminInvolved && !orderIdRaw) throw ApiError.badRequest('orderId is required to chat outside of admin support');

        let orderId = null; let peer;
        if (!adminInvolved) {
            const o = await loadOrder(orderIdRaw);
            assertOnOrder(o, me.role, me.id);
            assertChatOpen(o);
            orderId = o._id;
            peer = recipientOnOrder(me, o, peerRoleIn);
        } else if (me.role === 'ADMIN') {
            if (!peerRoleIn || peerRoleIn === 'ADMIN') throw ApiError.badRequest('peerRole is required for support replies');
            if (!(await peerExists(peerRoleIn, b.peerId))) throw ApiError.badRequest('peerId does not name an existing account');
            peer = { role: peerRoleIn, id: String(b.peerId) };
            if (orderIdRaw) { if (!isId(orderIdRaw)) throw ApiError.badRequest('Invalid order id'); orderId = oid(orderIdRaw); }
        } else {
            peer = { role: 'ADMIN', id: null };
            if (orderIdRaw) { // a support message about one of MY orders
                const o = await loadOrder(orderIdRaw);
                assertOnOrder(o, me.role, me.id);
                orderId = o._id;
            }
        }

        const senderToken = partyToken(me.role, me.id);
        const recipientToken = partyToken(peer.role, peer.id);
        // a retry of the same tap (same clientId) gets the message already stored, and nobody is told twice
        const sent = (clientId) => (clientId ? FoodChatMessage.findOne({ senderToken, clientId }).lean() : null);
        const again = await sent(b.clientId);
        if (again) return serializeMessage(again);
        const conversationId = orderId && isUserRiderPair(me.role, peer.role) ? String(orderId) : conversationKey(senderToken, recipientToken, orderId);

        const thread = await FoodChatConversation.findOne({ conversationId }).select('status').lean();
        if (thread?.status === 'closed' && me.role !== 'ADMIN') throw ApiError.conflict('This conversation is closed. Start a new one if you still need help.');

        let doc;
        try {
            doc = await FoodChatMessage.create({
                conversationId, orderId, senderRole: me.role, senderId: oid(me.id), senderToken,
                recipientRole: peer.role, recipientId: peer.id ? oid(peer.id) : null, recipientToken,
                participants: [senderToken, recipientToken], text: b.text, clientId: b.clientId || null,
            });
        } catch (e) {
            // two copies of one tap raced: the first one is the message
            const first = e?.code === 11000 ? await sent(b.clientId) : null;
            if (first) return serializeMessage(first);
            throw e;
        }
        const message = serializeMessage(doc);
        events.publish(EVENTS.CHAT_MESSAGE, { vertical: 'food', message, audience: audienceOf([senderToken, recipientToken]), recipient: { role: peer.role, id: peer.id }, senderRole: me.role });
        return message;
    };

    // An order's customer-rider thread is keyed by the order, so it outlives a change of rider: a person sees only the messages they
    // are part of, never "the whole thread because one message in it is theirs". null = nobody has written here yet.
    const canSee = async (myToken, conversationId) => {
        const mine = { conversationId, participants: myToken };
        if (await FoodChatMessage.exists(mine) || await FoodChatConversation.exists(mine)) return true;
        return (await FoodChatMessage.exists({ conversationId }) || await FoodChatConversation.exists({ conversationId })) ? false : null;
    };

    const markRead = async (who, conversationId) => {
        const myToken = partyToken(who.role, who.id);
        const id = String(conversationId || '').slice(0, 200);
        if (await canSee(myToken, id) === false) throw ApiError.notFound('Conversation not found');
        const r = await FoodChatMessage.updateMany({ conversationId: id, recipientToken: myToken, readAt: null }, { $set: { readAt: now() } });
        return { updated: r.modifiedCount || 0 };
    };

    const getHistory = async (who, { conversationId, page = 1, limit = 30 } = {}) => {
        const id = String(conversationId || '').slice(0, 200);
        if (!id) throw ApiError.badRequest('conversationId is required');
        const myToken = partyToken(who.role, who.id);
        const p = Math.max(1, parseInt(page, 10) || 1);
        const l = Math.min(Math.max(parseInt(limit, 10) || 30, 1), 100);
        const visible = await canSee(myToken, id);
        if (visible === null) return { messages: [], pagination: { page: 1, limit: l, total: 0, totalPages: 1 } };
        if (!visible) throw ApiError.notFound('Conversation not found');
        const [docs, total] = await Promise.all([
            FoodChatMessage.find({ conversationId: id, participants: myToken }).sort({ createdAt: -1, _id: -1 }).skip((p - 1) * l).limit(l).lean(),
            FoodChatMessage.countDocuments({ conversationId: id, participants: myToken }),
        ]);
        await FoodChatMessage.updateMany({ conversationId: id, recipientToken: myToken, readAt: null }, { $set: { readAt: now() } });
        return { messages: docs.map(serializeMessage).reverse(), pagination: { page: p, limit: l, total, totalPages: Math.max(1, Math.ceil(total / l)) } };
    };

    const listConversations = async (who, query = {}) => {
        const myToken = partyToken(who.role, who.id);
        const orderId = String(query.orderId || '').trim();
        if (orderId && !isId(orderId)) throw ApiError.badRequest('Invalid order id');
        const byOrder = orderId ? { orderId: oid(orderId) } : {};
        const rows = await FoodChatMessage.aggregate([
            { $match: { participants: myToken, ...byOrder } },
            { $sort: { createdAt: -1 } },
            { $group: {
                _id: '$conversationId', orderId: { $first: '$orderId' }, lastText: { $first: '$text' }, lastAt: { $first: '$createdAt' },
                participants: { $first: '$participants' }, firstAt: { $last: '$createdAt' },
                unread: { $sum: { $cond: [{ $and: [{ $eq: ['$recipientToken', myToken] }, { $eq: ['$readAt', null] }] }, 1, 0] } },
            } },
            { $sort: { lastAt: -1 } },
            { $limit: 500 },
        ]);
        const docs = await FoodChatConversation.find({ participants: myToken, ...byOrder }).sort({ createdAt: -1 }).limit(500).lean();
        const byId = new Map(docs.map((d) => [d.conversationId, d]));
        const merged = rows.map((r) => {
            const d = byId.get(r._id); byId.delete(r._id);
            return {
                conversationId: r._id, orderId: r.orderId ? String(r.orderId) : d?.orderId ? String(d.orderId) : null, title: d?.title || '',
                peerToken: (r.participants || []).find((t) => t !== myToken) || d?.peerToken || null,
                lastMessage: r.lastText, lastAt: r.lastAt, unread: r.unread, status: d?.status || 'open', createdAt: d?.createdAt || r.firstAt, closedAt: d?.closedAt || null,
            };
        });
        for (const d of byId.values()) merged.push(serializeConversation(d));
        merged.sort((a, b) => new Date(b.lastAt || b.createdAt || 0) - new Date(a.lastAt || a.createdAt || 0));
        return { conversations: merged };
    };

    const announce = (doc) => events.publish(EVENTS.CHAT_CONVERSATION_UPDATED, { conversation: serializeConversation(doc), audience: audienceOf(doc.participants || []) });

    const createConversation = async (who, body) => {
        const me = { role: normRole(who.role), id: String(who.id) };
        const b = parse(openBody, body);
        const myToken = partyToken(me.role, me.id);
        const peerToken = b.peerToken || 'ADMIN';
        const orderId = String(b.orderId || '').trim();
        if (orderId && !isId(orderId)) throw ApiError.badRequest('Invalid order id');
        if (peerToken === myToken) throw ApiError.badRequest('Cannot open a conversation with yourself');
        if (peerToken !== 'ADMIN') {
            const peer = parseToken(peerToken);
            if (!ROLES.includes(peer.role) || peer.role === 'ADMIN' || !isId(peer.id)) throw ApiError.badRequest('Invalid peer');
            if (me.role === 'ADMIN') {
                if (!(await peerExists(peer.role, peer.id))) throw ApiError.badRequest('Invalid peer');
            } else {
                if (!orderId) throw ApiError.badRequest('orderId is required to chat outside of admin support');
                const o = await loadOrder(orderId);
                assertOnOrder(o, me.role, me.id);
                assertOnOrder(o, peer.role, peer.id);
                assertChatOpen(o);
            }
        } else if (me.role === 'ADMIN') {
            throw ApiError.badRequest('Invalid peer');
        } else if (orderId) {
            assertOnOrder(await loadOrder(orderId), me.role, me.id);
        }
        const conversationId = conversationKey(myToken, peerToken, orderId || null);
        const doc = await FoodChatConversation.findOneAndUpdate(
            { conversationId },
            { $setOnInsert: { conversationId, orderId: orderId ? oid(orderId) : null, title: b.title || '', peerToken, openedByToken: myToken, participants: [myToken, peerToken].sort(), status: 'open', closedAt: null } },
            { new: true, upsert: true, setDefaultsOnInsert: true },
        ).lean();
        announce(doc);
        return { conversation: serializeConversation(doc) };
    };

    const updateConversationStatus = async (who, conversationId, status) => {
        const myToken = partyToken(who.role, who.id);
        const next = String(status || '').trim().toLowerCase();
        if (!STATUSES.includes(next)) throw ApiError.badRequest('Status must be open, in_progress or closed');
        const id = String(conversationId || '').slice(0, 200);
        // Only support marks a thread "in progress"; either side may close or reopen it.
        if (next === 'in_progress' && normRole(who.role) !== 'ADMIN') throw ApiError.forbidden('Only support can mark a conversation in progress');
        const doc = await FoodChatConversation.findOneAndUpdate(
            { conversationId: id, participants: myToken },
            { $set: { status: next, closedAt: next === 'closed' ? now() : null } },
            { new: true },
        ).lean();
        if (!doc) throw ApiError.notFound('Conversation not found');
        announce(doc);
        return { conversation: serializeConversation(doc) };
    };

    return { sendMessage, getHistory, markRead, listConversations, createConversation, updateConversationStatus };
};
