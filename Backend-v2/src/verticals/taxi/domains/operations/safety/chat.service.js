import mongoose from 'mongoose';
import { ApiError } from '../../../../../platform/errors/ApiError.js';
import { logger } from '../../../../../platform/logger/logger.js';
import { getPushService } from '../../../../../core/notifications/push.js';
import { Customer } from '../../../../../core/customers/customer.model.js';
import { can } from '../../../../../core/identity/permissions.js';
import { rooms } from '../../../../../core/realtime/rooms.js';
import { TaxiRide, ACTIVE_STATUSES } from '../../rides/ride.model.js';
import { TaxiDriver } from '../../people/drivers/driver.model.js';
import { taxiRooms } from '../../realtime/rideRooms.js';
import { TaxiSupportChatMessage, TaxiRideMessage } from './chat.models.js';

/**
 * Chat: support chat (a passenger or driver with the support team) and in-ride chat (the two people of a live ride).
 *
 * Who may be in which conversation (the rule every REST route and socket event goes through, `side()`):
 *   - a passenger / driver is only ever in THEIR OWN conversation. A key naming anyone else's, a malformed key and a key that
 *     does not exist all answer the same 404, so a key never confirms that someone else has a conversation;
 *   - an admin needs `taxi_support` (read to look, write to send / delete); the key must name a real passenger or driver.
 * Phone numbers and the trip PIN are never in a chat message or a socket frame; the admin inbox list shows the peer's phone
 * masked unless the admin may also read taxi users / drivers.
 *
 * In-ride chat: only the ride's own passenger and its assigned driver, only while the ride is live, only to each other's personal
 * rooms (not to the ride room: admins who watch a ride on the map do not read its private chat).
 */
const NOT_FOUND = 'Conversation not found';
const isHex24 = (v) => typeof v === 'string' && /^[a-f\d]{24}$/i.test(v);
const oid = (v) => new mongoose.Types.ObjectId(String(v));
const clean = (v, n) => (typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, n) : '');
const mask = (p) => { const d = String(p || ''); return d.length > 4 ? `${'*'.repeat(d.length - 4)}${d.slice(-4)}` : d ? '****' : ''; };

export const keyOf = (peerRole, peerId) => `${peerRole}:support:${peerId}`;
/** Canonical (`user:<x>:<id>`) and the old `admin:<x>|user:<id>` spelling both name a peer; the middle part is ignored (shared inbox). */
export const parseKey = (raw) => {
    const s = typeof raw === 'string' ? raw.trim() : '';
    let role = null; let id = null;
    const canonical = /^(user|driver):([^:|]{1,64}):([a-f\d]{24})$/i.exec(s);
    if (canonical) [, role, , id] = canonical;
    else { const legacy = /^admin:([^|]{1,64})\|(user|driver):([a-f\d]{24})$/i.exec(s); if (legacy) [, , role, id] = legacy; }
    return role ? { peerRole: role.toLowerCase(), peerId: id, canonical: keyOf(role.toLowerCase(), id) } : null;
};

export const createChatService = ({ now = () => new Date(), emit = () => {}, push = () => getPushService(), log = logger, Ride = TaxiRide, Driver = TaxiDriver, Person = Customer } = {}) => {
    // --------------------------------------------------------------------------------------------------- access
    /** actor: { kind:'person', role:'USER'|'DRIVER', id } | { kind:'admin', admin }. Returns the conversation's peer, or throws 404 (or 403 for an admin without the permission). */
    const side = (actor, rawKey, { receiver, action = 'read' } = {}) => {
        if (actor.kind === 'person') {
            const own = { peerRole: actor.role === 'DRIVER' ? 'driver' : 'user', peerId: String(actor.id) };
            if (rawKey) { const k = parseKey(rawKey); if (!k || k.peerRole !== own.peerRole || k.peerId !== own.peerId) throw ApiError.notFound(NOT_FOUND); }
            return { ...own, canonical: keyOf(own.peerRole, own.peerId) };
        }
        if (!actor.admin || !can(actor.admin, 'taxi_support', action)) throw ApiError.forbidden('You do not have access to support chat');
        const k = rawKey ? parseKey(rawKey) : (receiver && ['user', 'driver'].includes(String(receiver.role)) && isHex24(String(receiver.id)) ? { peerRole: String(receiver.role), peerId: String(receiver.id), canonical: keyOf(String(receiver.role), String(receiver.id)) } : null);
        if (!k) throw ApiError.notFound(NOT_FOUND);
        return k;
    };
    const peerDoc = (peerRole, peerId) => (peerRole === 'driver' ? Driver : Person).findById(peerId).select('name phone').lean();

    // ------------------------------------------------------------------------------------------------------ views
    const msgView = (m, peer) => ({
        id: String(m._id), conversationKey: m.conversationKey, message: m.message, createdAt: m.createdAt, readAt: m.readAt || null,
        sender: { role: m.senderRole, id: String(m.senderId), name: m.senderName || '', phone: '' },
        receiver: m.senderRole === 'admin' ? { role: m.peerRole, id: String(m.peerId), name: peer?.name || '', phone: '' } : { role: 'admin', id: 'support', name: 'Support Team', phone: '' },
    });

    // ------------------------------------------------------------------------------------------------------ read
    const unreadFor = (actor, k) => TaxiSupportChatMessage.countDocuments({ conversationKey: k.canonical, senderRole: actor.kind === 'admin' ? { $ne: 'admin' } : 'admin', readAt: null });

    const conversations = async (actor, { page = 1, limit = 50, phoneOk = false } = {}) => {
        if (actor.kind === 'person') {
            const k = side(actor);
            const [latest, unread] = await Promise.all([TaxiSupportChatMessage.findOne({ conversationKey: k.canonical }).sort({ createdAt: -1 }).lean(), unreadFor(actor, k)]);
            return { conversations: [{ conversationKey: k.canonical, peer: { role: 'admin', id: 'support', name: 'Support Team', phone: '' }, latestMessage: latest ? msgView(latest, null) : null, unreadCount: unread, updatedAt: latest?.createdAt || null }], total: 1 };
        }
        side(actor, keyOf('user', '000000000000000000000000')); // the permission check (read); the key itself is not used
        const groups = await TaxiSupportChatMessage.aggregate([
            { $sort: { createdAt: -1 } },
            { $group: { _id: '$conversationKey', peerRole: { $first: '$peerRole' }, peerId: { $first: '$peerId' }, latest: { $first: '$$ROOT' }, unread: { $sum: { $cond: [{ $and: [{ $ne: ['$senderRole', 'admin'] }, { $eq: ['$readAt', null] }] }, 1, 0] } } } },
            { $sort: { 'latest.createdAt': -1 } }, { $skip: (page - 1) * limit }, { $limit: limit },
        ]);
        const names = new Map();
        for (const role of ['user', 'driver']) {
            const ids = groups.filter((g) => g.peerRole === role).map((g) => g.peerId);
            if (ids.length) for (const d of await (role === 'driver' ? Driver : Person).find({ _id: { $in: ids } }).select('name phone').lean()) names.set(`${role}:${d._id}`, d);
        }
        return {
            conversations: groups.map((g) => { const p = names.get(`${g.peerRole}:${g.peerId}`); return { conversationKey: g._id, peer: { role: g.peerRole, id: String(g.peerId), name: p?.name || '', phone: phoneOk ? p?.phone || '' : mask(p?.phone) }, latestMessage: msgView(g.latest, p), unreadCount: g.unread, updatedAt: g.latest.createdAt }; }),
            total: (await TaxiSupportChatMessage.distinct('conversationKey')).length,
        };
    };

    const messages = async (actor, rawKey, { limit = 100, before } = {}) => {
        const k = side(actor, rawKey);
        const filter = { conversationKey: k.canonical, ...(before && !Number.isNaN(Date.parse(before)) ? { createdAt: { $lt: new Date(before) } } : {}) };
        const rows = (await TaxiSupportChatMessage.find(filter).sort({ createdAt: -1 }).limit(Math.min(Math.max(limit, 1), 100)).lean()).reverse();
        const peer = actor.kind === 'admin' ? await peerDoc(k.peerRole, k.peerId) : null;
        return { conversationKey: k.canonical, messages: rows.map((m) => msgView(m, peer)) };
    };

    // ----------------------------------------------------------------------------------------------------- write
    const send = async (actor, { conversationKey, receiverRole, receiverId, message }) => {
        const text = clean(message, 1000); if (!text) throw ApiError.badRequest('Write a message');
        const k = side(actor, conversationKey, { receiver: { role: receiverRole, id: receiverId }, action: 'write' });
        const peer = await peerDoc(k.peerRole, k.peerId);
        if (!peer) throw ApiError.notFound(NOT_FOUND);
        const isAdmin = actor.kind === 'admin';
        const doc = await TaxiSupportChatMessage.create({ conversationKey: k.canonical, peerRole: k.peerRole, peerId: oid(k.peerId), senderRole: isAdmin ? 'admin' : k.peerRole, senderId: oid(isAdmin ? actor.admin.id : actor.id), senderName: isAdmin ? actor.admin.name || 'Support' : peer.name || '', message: text });
        const view = msgView(doc.toObject(), peer);
        // The person gets it on their personal room; admins who opened the conversation get it on its room; every admin inbox updates.
        emit([k.peerRole === 'driver' ? rooms.driver(k.peerId) : rooms.user(k.peerId)], 'chat:message', view);
        emit([taxiRooms.chat(k.canonical)], 'chat:message', view);
        emit([taxiRooms.adminSupport], 'chat:conversation-updated', { message: view, conversationKey: k.canonical });
        return view;
    };

    const markRead = async (actor, rawKey) => {
        const k = side(actor, rawKey);
        const r = await TaxiSupportChatMessage.updateMany({ conversationKey: k.canonical, senderRole: actor.kind === 'admin' ? { $ne: 'admin' } : 'admin', readAt: null }, { $set: { readAt: now() } });
        return { conversationKey: k.canonical, updated: r.modifiedCount };
    };

    const remove = async (actor, rawKey) => {
        const k = side(actor, rawKey, { action: 'write' });
        if (actor.kind !== 'admin') throw ApiError.forbidden('Only the support team can delete a conversation');
        const r = await TaxiSupportChatMessage.deleteMany({ conversationKey: k.canonical });
        emit([taxiRooms.adminSupport, taxiRooms.chat(k.canonical)], 'chat:conversation-deleted', { conversationKey: k.canonical, keys: [k.canonical] });
        return { conversationKey: k.canonical, deleted: r.deletedCount };
    };

    /** The admin may join a conversation's room (socket) only with the permission; a person never needs to (their personal room gets it). */
    const mayJoin = (actor, rawKey) => { try { return side(actor, rawKey); } catch { return null; } };

    // -------------------------------------------------------------------------------------------------- in-ride
    const RIDE_LIMIT = 500;
    // Ready-made lines for each side (the apps show them as tap-to-send chips). Plain wording, no phone numbers or PIN.
    const QUICK = Object.freeze({
        USER: ['I am at the pickup point', 'Please wait 2 minutes', 'Where are you?', 'Please call me', 'I am wearing a blue shirt', 'Thank you'],
        DRIVER: ['I have reached the pickup point', 'I am on my way', 'Please come to the main road', 'Please share your exact location', 'I am waiting for you', 'Traffic is heavy, I will be a little late'],
    });
    const quickReplies = (role) => QUICK[role === 'DRIVER' ? 'DRIVER' : 'USER'];
    const rideView = (m) => ({ id: String(m._id), rideId: String(m.rideId), senderRole: m.senderRole, message: m.message, sentAt: m.createdAt, readAt: m.readAt || null, clientId: m.clientId || '' });
    // A driver reads only what passed between them and the passenger; a ride that changed hands keeps its earlier chat from the new driver.
    // Rows written before `driverId` was stored show to the driver who sent them, and to no other driver.
    const forDriver = (driverId) => ({ $or: [{ driverId: oid(driverId) }, { driverId: null, senderId: oid(driverId) }] });
    const rideHistory = async (rideId, limit = 50, driverId = null) => (await TaxiRideMessage.find({ rideId: oid(rideId), ...(driverId ? forDriver(driverId) : {}) }).sort({ createdAt: -1 }).limit(limit).lean()).reverse().map(rideView);

    /** The ride, if this person is its passenger or its assigned driver; otherwise the same 404 as a ride that is not there. */
    const ownRide = async ({ role, userId, rideId }) => {
        const ride = isHex24(String(rideId || '')) ? await Ride.findById(rideId).select('userId driverId status request_id').lean() : null;
        const mine = ride && (role === 'USER' ? String(ride.userId) === userId : role === 'DRIVER' ? ride.driverId && String(ride.driverId) === userId : false);
        if (!mine) throw ApiError.notFound('Ride not found');
        return ride;
    };

    /** Only the ride's passenger and assigned driver, only while it is live. Anyone else gets the same refusal as a ride that is not there. */
    const rideSend = async ({ role, userId, rideId, message, clientId }) => {
        const text = clean(message, RIDE_LIMIT); if (!text) throw ApiError.badRequest('Write a message');
        const ride = await ownRide({ role, userId, rideId });
        if (!ACTIVE_STATUSES.includes(ride.status) || !ride.driverId) throw ApiError.conflict('Chat is available only while the trip is on');
        const cid = clean(clientId, 64);
        const senderRole = role === 'DRIVER' ? 'driver' : 'user';
        const find = () => TaxiRideMessage.findOne({ rideId: ride._id, senderId: oid(userId), clientId: cid }).lean();
        if (cid) { // the same tap sent twice (a retry after a dropped reply) is one message
            const again = await find();
            if (again) return rideView(again);
        }
        let doc;
        try { doc = await TaxiRideMessage.create({ rideId: ride._id, senderRole, senderId: oid(userId), driverId: ride.driverId, message: text, clientId: cid }); }
        catch (err) { if (err?.code === 11000 && cid) return rideView(await find()); throw err; }
        const view = rideView(doc.toObject());
        emit([rooms.user(ride.userId), rooms.driver(ride.driverId)], 'ride:message:new', view);
        // The other person may have the app closed: a push (best effort, never in the way of the send).
        try {
            const toRole = role === 'DRIVER' ? 'USER' : 'DRIVER';
            const toId = role === 'DRIVER' ? ride.userId : ride.driverId;
            const who = role === 'DRIVER' ? ((await Driver.findById(ride.driverId).select('name').lean())?.name || 'Your driver') : 'Your passenger';
            await push().deliver({ type: toRole, id: String(toId) }, { title: who, message: text.slice(0, 140), category: 'ride', dedupeKey: `taxi:chat:${doc._id}`, link: role === 'DRIVER' ? `/taxi/user/ride/detail/${ride._id}` : '/taxi/driver', data: { type: 'taxi_chat', rideId: String(ride._id), messageId: String(doc._id) } });
        } catch (err) { log.warn(`taxi chat push failed: ${err?.message}`); }
        return view;
    };

    /** The messages of one ride, oldest first, plus how many from the other person are unread. A finished ride keeps its chat readable (not writable). */
    const rideMessages = async ({ role, userId, rideId, limit = 100, before }) => {
        const ride = await ownRide({ role, userId, rideId });
        const other = role === 'DRIVER' ? 'user' : 'driver';
        const mine = role === 'DRIVER' ? forDriver(userId) : {};
        const filter = { rideId: ride._id, ...mine, ...(before && !Number.isNaN(Date.parse(before)) ? { createdAt: { $lt: new Date(before) } } : {}) };
        const rows = (await TaxiRideMessage.find(filter).sort({ createdAt: -1 }).limit(Math.min(Math.max(limit, 1), 100)).lean()).reverse();
        const unread = await TaxiRideMessage.countDocuments({ rideId: ride._id, ...mine, senderRole: other, readAt: null });
        return { rideId: String(ride._id), open: ACTIVE_STATUSES.includes(ride.status) && Boolean(ride.driverId), messages: rows.map(rideView), unread, quickReplies: quickReplies(role) };
    };

    /** Mark what the other person sent as read; they hear about it (`ride:message:read`) so their "seen" ticks update. */
    const rideMarkRead = async ({ role, userId, rideId }) => {
        const ride = await ownRide({ role, userId, rideId });
        const other = role === 'DRIVER' ? 'user' : 'driver';
        const r = await TaxiRideMessage.updateMany({ rideId: ride._id, ...(role === 'DRIVER' ? forDriver(userId) : {}), senderRole: other, readAt: null }, { $set: { readAt: now() } });
        if (r.modifiedCount && ride.driverId) emit([rooms.user(ride.userId), rooms.driver(ride.driverId)], 'ride:message:read', { rideId: String(ride._id), by: role === 'DRIVER' ? 'driver' : 'user', readAt: now() });
        return { rideId: String(ride._id), updated: r.modifiedCount };
    };

    return { side, conversations, messages, send, markRead, remove, mayJoin, rideSend, rideHistory, rideMessages, rideMarkRead, quickReplies, keyOf, parseKey };
};
