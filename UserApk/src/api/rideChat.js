import { api } from './client';

/**
 * Chat between the passenger and the driver of one ride (server: /taxi/ride-chat). Messages arrive live as `ride:message:new`
 * and the other person's reading as `ride:message:read` (see api/realtime.js); these calls load, send and mark them.
 */

export const mapMessage = m => ({
  id: String(m.id),
  clientId: m.clientId || '',
  fromMe: m.senderRole === 'user',
  text: m.message,
  at: m.sentAt ? new Date(m.sentAt).getTime() : Date.now(),
  readAt: m.readAt ? new Date(m.readAt).getTime() : 0,
});

/** { messages, unread, open, quick }: `open` is false once the trip is over (the chat stays readable, not writable). */
export async function listMessages(rideId, { limit = 100 } = {}) {
  const d = await api(`/taxi/ride-chat/${rideId}/messages?limit=${limit}`);
  return {
    messages: (d?.messages || []).map(mapMessage),
    unread: Number(d?.unread) || 0,
    open: !!d?.open,
    quick: Array.isArray(d?.quickReplies) ? d.quickReplies : [],
  };
}

/** One tap = one `clientId`: sending the same one again (a retry) never makes a second message. */
export async function sendMessage(rideId, text, clientId) {
  const d = await api(`/taxi/ride-chat/${rideId}/messages`, { method: 'POST', body: { message: text, clientId } });
  return mapMessage(d.message);
}

export const markRead = rideId => api(`/taxi/ride-chat/${rideId}/messages/read`, { method: 'PATCH' });
