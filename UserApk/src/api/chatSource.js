import { api } from './client';
import { listMessages, sendMessage, markRead } from './rideChat';
import { on as onRealtime } from './realtime';

/**
 * Where one chat screen gets its messages: a ride (passenger <-> driver, /taxi/ride-chat) or a food / grocery order
 * (customer <-> delivery partner, /food/chat or /qc/chat). Both give the screen the same rows:
 * { id, clientId, fromMe, text, at, readAt }. Params of the Chat screen: { kind: 'ride', rideId } or { kind: 'order', orderId, vertical, open }.
 */

// what a customer most often needs to tell the delivery partner
export const ORDER_QUICK = ['I am at the gate', 'Please call me when you arrive', 'Leave it at the door', 'Coming down now'];

const orderBase = vertical => (vertical === 'qc' ? '/qc/chat' : '/food/chat');

export const mapOrderMessage = m => ({
  id: String(m.id),
  clientId: m.clientId || '',
  fromMe: m.senderRole === 'USER',
  text: m.text,
  at: m.createdAt ? new Date(m.createdAt).getTime() : Date.now(),
  readAt: m.readAt ? new Date(m.readAt).getTime() : 0,
});

function orderSource({ orderId, vertical, open }) {
  const base = orderBase(vertical);
  const id = String(orderId);
  return {
    id,
    // the customer-rider thread is keyed by the order id; reading it marks the rider's messages read
    async list() {
      const d = await api(`${base}/messages?conversationId=${encodeURIComponent(id)}&limit=100`);
      return { messages: (d?.messages || []).map(mapOrderMessage), unread: 0, open: open !== false, quick: ORDER_QUICK };
    },
    async send(text, clientId) {
      const d = await api(`${base}/messages`, { method: 'POST', body: { orderId: id, text, clientId } });
      return mapOrderMessage(d.message);
    },
    read: () => api(`${base}/conversations/${encodeURIComponent(id)}/read`, { method: 'PATCH' }),
    /** `fn(row, fromThem)` for each new message of this order. */
    onMessage: fn =>
      onRealtime('chat:message', m => {
        if (String(m?.conversationId || '') !== id) return;
        const row = mapOrderMessage(m);
        fn(row, !row.fromMe);
      }),
    onRead: () => () => {}, // the server tells "seen" on the next refresh
    peerLabel: 'Your delivery partner',
    aboutLabel: 'Chat about your order',
    endedLabel: 'Order finished',
    closedText: 'This chat has closed with the order.',
    emptyEnded: 'There were no messages on this order.',
    endedError: 'The chat for this order has closed.',
  };
}

function rideSource({ rideId }) {
  return {
    id: rideId,
    list: () => listMessages(rideId),
    send: (text, clientId) => sendMessage(rideId, text, clientId),
    read: () => markRead(rideId),
    onMessage: fn =>
      onRealtime('ride:message:new', m => {
        if (m?.rideId !== rideId) return;
        fn({ id: String(m.id), clientId: m.clientId || '', fromMe: m.senderRole === 'user', text: m.message, at: new Date(m.sentAt).getTime(), readAt: m.readAt ? new Date(m.readAt).getTime() : 0 }, m.senderRole === 'driver');
      }),
    onRead: fn =>
      onRealtime('ride:message:read', m => {
        if (m?.rideId === rideId && m.by === 'driver') fn();
      }),
    peerLabel: 'Your driver',
    aboutLabel: 'Chat about your trip',
    endedLabel: 'Trip ended',
    closedText: 'This chat has ended with the trip.',
    emptyEnded: 'There were no messages on this trip.',
    endedError: 'The trip has ended.',
  };
}

export const chatSource = params => (params?.kind === 'order' ? orderSource(params) : rideSource(params || {}));
