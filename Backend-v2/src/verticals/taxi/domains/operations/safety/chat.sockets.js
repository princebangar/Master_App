import { can } from '../../../../../core/identity/permissions.js';
import { AdminAccount } from '../../../../../core/identity/admin.model.js';
import { ApiError } from '../../../../../platform/errors/ApiError.js';
import { taxiRooms } from '../../realtime/rideRooms.js';

/**
 * Socket side of chat and safety, plugged into the taxi realtime layer (`realtime.extend`), so nothing in taxi.sockets.js knows
 * about it. For every connection:
 *
 *   admin with taxi_safety read  -> joins `taxi-admin:safety`   (SOS: new_sos, safety:alert:new / updated / escalated)
 *   admin with taxi_support read -> joins `taxi-admin:support`  (chat:conversation-updated, support:ticket:new / updated)
 *
 *   chat:join {conversationKey}     a person: ack only (their personal room already gets their messages); an admin: joins the
 *                                   conversation room. Someone else's key, a bad key and a missing one are the same `join_denied`.
 *   chat:read {conversationKey}     mark the other side's messages read
 *   chat:send {message, conversationKey?, receiverRole?, receiverId?}   same service as POST /chats/messages
 *   ride:message:send {rideId, message}   in-ride chat (passenger and assigned driver of a live ride only) -> ride:message:new
 *
 * `ride:state` for the two people of a ride also carries `messages` (the last 50 in-ride messages), so a reconnect catches up.
 */
const RIDE_CHAT_PER_MIN = 30;

export const attachChatSockets = ({ realtime, chat, now = Date.now }) => {
    const hits = new Map();
    const throttled = (id) => {
        const t = now(); const fresh = (hits.get(id) || []).filter((x) => t - x < 60_000);
        if (fresh.length >= RIDE_CHAT_PER_MIN) return true;
        fresh.push(t); hits.set(id, fresh);
        if (hits.size > 5000) for (const [k, v] of hits) if (!v.some((x) => t - x < 60_000)) hits.delete(k);
        return false;
    };

    realtime.extendState(async ({ as, ride }) => (as === 'admin' ? {} : { messages: await chat.rideHistory(ride._id, 50, as === 'driver' ? ride.driverId : null) }));

    realtime.extend((socket, identity, { safe, deny }) => {
        const person = identity.role === 'USER' || identity.role === 'DRIVER';
        if (identity.admin) {
            if (can(identity.admin, 'taxi_safety', 'read')) socket.join(taxiRooms.adminSafety);
            if (can(identity.admin, 'taxi_support', 'read')) socket.join(taxiRooms.adminSupport);
        }
        if (!person && !identity.admin) return;
        let adminName = null;
        const actor = async () => {
            if (person) return { kind: 'person', role: identity.role, id: identity.userId };
            adminName ??= (await AdminAccount.findById(identity.userId).select('name').lean())?.name || 'Support';
            return { kind: 'admin', admin: { ...identity.admin, id: identity.userId, name: adminName } };
        };
        const keyOf = (data) => (typeof data === 'string' ? data : data?.conversationKey);

        safe('chat:join', async (data) => {
            const a = await actor();
            const k = chat.mayJoin(a, keyOf(data));
            if (!k) return deny('chat:join');
            if (a.kind === 'admin') socket.join(taxiRooms.chat(k.canonical));
            socket.emit('chat:joined', { conversationKey: k.canonical });
            return { ok: true };
        });
        safe('chat:read', async (data) => ({ ok: true, ...(await chat.markRead(await actor(), keyOf(data))) }));
        safe('chat:send', async (data) => ({ ok: true, message: await chat.send(await actor(), { message: data?.message, conversationKey: data?.conversationKey, receiverRole: data?.receiverRole, receiverId: data?.receiverId }) }));
        if (person) {
            safe('ride:message:send', async (data) => {
                if (throttled(`${identity.role}:${identity.userId}`)) throw ApiError.tooMany('Too many messages. Please slow down.');
                return { ok: true, message: await chat.rideSend({ role: identity.role, userId: identity.userId, rideId: data?.rideId, message: data?.message, clientId: data?.clientId }) };
            });
            safe('ride:message:read', async (data) => ({ ok: true, ...(await chat.rideMarkRead({ role: identity.role, userId: identity.userId, rideId: data?.rideId })) }));
        }
    });
};
