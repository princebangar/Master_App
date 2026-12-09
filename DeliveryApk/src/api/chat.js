import { api } from './client';

/**
 * Chat with the customer of a food / grocery order (/food/chat, /qc/chat: the customer-rider thread is keyed by the order id) or with
 * the passenger of a ride (/taxi/ride-chat). Both give the Chat screen the same rows: { id, clientId, fromMe, text, at, readAt }.
 * Every send carries the id the phone gave that tap (`clientId`), so a retry never makes a second message.
 */

export const ORDER_QUICK = ['I have reached', 'I am on the way', 'Please come to the gate', 'Please call me'];

export const newClientId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

export const mapOrderMessage = m => ({
  id: String(m.id),
  clientId: m.clientId || '',
  fromMe: m.senderRole === 'DELIVERY_PARTNER',
  text: m.text,
  at: m.createdAt ? new Date(m.createdAt).getTime() : Date.now(),
  readAt: m.readAt ? new Date(m.readAt).getTime() : 0,
});

export const mapRideMessage = m => ({
  id: String(m.id),
  clientId: m.clientId || '',
  fromMe: m.senderRole === 'driver',
  text: m.message,
  at: m.sentAt ? new Date(m.sentAt).getTime() : Date.now(),
  readAt: m.readAt ? new Date(m.readAt).getTime() : 0,
});

function orderSource({ orderId, vertical }) {
  const v = vertical === 'qc' ? 'qc' : 'food';
  const id = String(orderId);
  return {
    id,
    async list() {
      const d = await api(v, `/chat/messages?conversationId=${encodeURIComponent(id)}&limit=100`);
      return { messages: (d?.messages || []).map(mapOrderMessage), open: true, quick: ORDER_QUICK };
    },
    async send(text, clientId) {
      const d = await api(v, '/chat/messages', { method: 'POST', body: { orderId: id, text, clientId } });
      return mapOrderMessage(d.message);
    },
    read: () => api(v, `/chat/conversations/${encodeURIComponent(id)}/read`, { method: 'PATCH' }),
    peerLabel: 'Customer',
    aboutLabel: 'Chat about this order',
    closedText: 'This chat has closed with the order.',
    endedError: 'The chat for this order has closed.',
  };
}

function rideSource({ rideId }) {
  const id = String(rideId);
  return {
    id,
    async list() {
      const d = await api('taxi', `/ride-chat/${id}/messages?limit=100`);
      return { messages: (d?.messages || []).map(mapRideMessage), open: !!d?.open, quick: Array.isArray(d?.quickReplies) ? d.quickReplies : [] };
    },
    async send(text, clientId) {
      const d = await api('taxi', `/ride-chat/${id}/messages`, { method: 'POST', body: { message: text, clientId } });
      return mapRideMessage(d.message);
    },
    read: () => api('taxi', `/ride-chat/${id}/messages/read`, { method: 'PATCH' }),
    peerLabel: 'Passenger',
    aboutLabel: 'Chat about this trip',
    closedText: 'This chat has ended with the trip.',
    endedError: 'The trip has ended.',
  };
}

/** Params of the Chat screen: { kind: 'order', orderId, vertical } or { kind: 'ride', rideId }. */
export const chatSource = params => (params?.kind === 'ride' ? rideSource(params) : orderSource(params || {}));
