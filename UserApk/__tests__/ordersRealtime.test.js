import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import { AuthProvider } from '../src/navigation/AuthContext';
import { OrdersProvider, useOrders } from '../src/navigation/OrdersContext';
import { listOrders, getOrder } from '../src/api/commerce';
import * as realtime from '../src/api/realtime';

jest.mock('../src/api/commerce', () => ({
  ...jest.requireActual('../src/api/commerce'),
  listOrders: jest.fn(),
  getOrder: jest.fn(),
}));
jest.mock('../src/api/taxi', () => ({
  ...jest.requireActual('../src/api/taxi'),
  listRides: jest.fn(async () => []),
}));
jest.mock('../src/api/realtime', () => {
  const handlers = new Map();
  return {
    start: jest.fn(),
    stop: jest.fn(),
    isConnected: jest.fn(() => false),
    onStatus: jest.fn(() => () => {}),
    on: jest.fn((e, fn) => {
      handlers.set(e, fn);
      return () => handlers.delete(e);
    }),
    join: jest.fn(() => () => {}),
    __emit: (e, p) => handlers.get(e)?.(p),
  };
});

let seen;
function Probe() {
  seen = useOrders();
  return null;
}
const wait = ms => ReactTestRenderer.act(async () => { await new Promise(r => setTimeout(r, ms)); });
const order = status => ({ id: 'o1', type: 'food', status: 'active', stage: status, createdAt: 1, items: [], vertical: 'food' });

test('the server saying an order changed reloads that order, and the connection opens at sign-in', async () => {
  listOrders.mockImplementation(async v => (v === 'food' ? [order(1)] : []));
  getOrder.mockResolvedValue(order(3));
  await ReactTestRenderer.act(async () => {
    ReactTestRenderer.create(
      <AuthProvider initialUser={{ id: 'u1', name: 'T', phone: '9876500011' }}>
        <OrdersProvider>
          <Probe />
        </OrdersProvider>
      </AuthProvider>,
    );
  });
  await wait(50);
  expect(realtime.start).toHaveBeenCalled();
  expect(seen.orders[0].stage).toBe(1);
  await ReactTestRenderer.act(async () => { realtime.__emit('order_status_update', { orderMongoId: 'o1', orderStatus: 'out_for_delivery' }); });
  await wait(400);
  expect(getOrder).toHaveBeenCalledWith('food', 'o1');
  expect(seen.orders[0].stage).toBe(3);
});

test('an order the app does not know reloads the whole list; signing out closes the connection', async () => {
  listOrders.mockClear();
  let tree;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(
      <AuthProvider initialUser={{ id: 'u2', name: 'T', phone: '9876500012' }}>
        <OrdersProvider>
          <Probe />
        </OrdersProvider>
      </AuthProvider>,
    );
  });
  await wait(50);
  const before = listOrders.mock.calls.length;
  await ReactTestRenderer.act(async () => { realtime.__emit('order_status_update', { orderMongoId: 'zzz' }); });
  await wait(400);
  expect(listOrders.mock.calls.length).toBeGreaterThan(before);
  await ReactTestRenderer.act(async () => { tree.unmount(); });
  expect(realtime.stop).toHaveBeenCalled();
});
