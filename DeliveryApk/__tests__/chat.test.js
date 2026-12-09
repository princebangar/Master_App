jest.mock('../src/api/client', () => ({ api: jest.fn() }));
import { api } from '../src/api/client';
import { chatSource, mapOrderMessage, mapRideMessage, newClientId } from '../src/api/chat';

test('a message is mine when the rider (order) or the driver (ride) sent it', () => {
  expect(mapOrderMessage({ id: '1', senderRole: 'DELIVERY_PARTNER', text: 'Here' }).fromMe).toBe(true);
  expect(mapOrderMessage({ id: '2', senderRole: 'USER', text: 'Gate 2', readAt: '2026-11-26T10:00:00Z' })).toMatchObject({ fromMe: false, readAt: Date.parse('2026-11-26T10:00:00Z') });
  expect(mapRideMessage({ id: '3', senderRole: 'driver', message: 'On my way' })).toMatchObject({ fromMe: true, text: 'On my way' });
});

test('an order chat talks to the business of the order, with the tap id', async () => {
  api.mockResolvedValue({ message: { id: 'm', senderRole: 'DELIVERY_PARTNER', text: 'Hi', clientId: 'k' } });
  await chatSource({ kind: 'order', orderId: 'o1', vertical: 'qc' }).send('Hi', 'k');
  expect(api).toHaveBeenLastCalledWith('qc', '/chat/messages', { method: 'POST', body: { orderId: 'o1', text: 'Hi', clientId: 'k' } });
  api.mockResolvedValue({ messages: [{ id: 'a', senderRole: 'USER', text: 'x' }] });
  const d = await chatSource({ kind: 'order', orderId: 'o1' }).list();
  expect(api).toHaveBeenLastCalledWith('food', '/chat/messages?conversationId=o1&limit=100');
  expect(d.open).toBe(true);
  expect(d.quick.length).toBeGreaterThan(0);
});

test('a ride chat uses the taxi session and says when the trip is over', async () => {
  api.mockResolvedValue({ messages: [], open: false, quickReplies: ['Reached'] });
  const d = await chatSource({ kind: 'ride', rideId: 'r1' }).list();
  expect(api).toHaveBeenLastCalledWith('taxi', '/ride-chat/r1/messages?limit=100');
  expect(d).toMatchObject({ open: false, quick: ['Reached'] });
});

test('every tap gets its own id', () => {
  expect(newClientId()).not.toBe(newClientId());
  expect(newClientId().length).toBeLessThanOrEqual(64);
});
