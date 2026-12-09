jest.mock('../src/api/client', () => ({ api: jest.fn() }));
jest.mock('../src/api/realtime', () => ({ on: jest.fn(() => () => {}) }));
import { api } from '../src/api/client';
import { on } from '../src/api/realtime';
import { chatSource, mapOrderMessage } from '../src/api/chatSource';

test('an order message is mine when the customer sent it', () => {
  const row = mapOrderMessage({ id: 'm1', senderRole: 'USER', text: 'Gate 2', createdAt: '2026-11-26T10:00:00Z', clientId: 'c1' });
  expect(row).toMatchObject({ id: 'm1', fromMe: true, text: 'Gate 2', clientId: 'c1', readAt: 0 });
  expect(mapOrderMessage({ id: 'm2', senderRole: 'DELIVERY_PARTNER', text: 'Coming', readAt: '2026-11-26T10:01:00Z' }).fromMe).toBe(false);
});

test('an order chat sends with the order id and the tap id, on the grocery path for qc', async () => {
  api.mockResolvedValue({ message: { id: 'm3', senderRole: 'USER', text: 'Hi', clientId: 'k' } });
  const src = chatSource({ kind: 'order', orderId: 'o1', vertical: 'qc' });
  await src.send('Hi', 'k');
  expect(api).toHaveBeenLastCalledWith('/qc/chat/messages', { method: 'POST', body: { orderId: 'o1', text: 'Hi', clientId: 'k' } });
});

test('only messages of this order reach the screen', () => {
  const src = chatSource({ kind: 'order', orderId: 'o1' });
  const got = [];
  src.onMessage((row, fromThem) => got.push([row.text, fromThem]));
  const handler = on.mock.calls.find(c => c[0] === 'chat:message')[1];
  handler({ id: 'a', conversationId: 'o2', senderRole: 'DELIVERY_PARTNER', text: 'other order' });
  handler({ id: 'b', conversationId: 'o1', senderRole: 'DELIVERY_PARTNER', text: 'Coming' });
  expect(got).toEqual([['Coming', true]]);
});

test('a ride still uses the ride chat', () => {
  expect(chatSource({ rideId: 'r1' }).id).toBe('r1');
  expect(chatSource({ rideId: 'r1' }).endedLabel).toBe('Trip ended');
});
