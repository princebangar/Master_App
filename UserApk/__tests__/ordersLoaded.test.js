import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import { AuthProvider } from '../src/navigation/AuthContext';
import { OrdersProvider, useOrders } from '../src/navigation/OrdersContext';

// no orders at all, and each fetch takes a moment: the situation where the pull spinner used to be followed by skeleton loaders
jest.mock('../src/api/commerce', () => ({
  ...jest.requireActual('../src/api/commerce'),
  listOrders: jest.fn(() => new Promise(r => setTimeout(() => r([]), 60))),
}));
jest.mock('../src/api/taxi', () => ({
  ...jest.requireActual('../src/api/taxi'),
  listRides: jest.fn(() => new Promise(r => setTimeout(() => r([]), 60))),
}));

let seen;
function Probe() {
  seen = useOrders();
  return null;
}
const wait = ms => ReactTestRenderer.act(async () => { await new Promise(r => setTimeout(r, ms)); });

describe('orders: the first load and a later reload', () => {
  test('`loaded` turns true after the first load and stays true while a pull reloads an empty list', async () => {
    await ReactTestRenderer.act(async () => {
      ReactTestRenderer.create(
        <AuthProvider initialUser={{ id: 'u1', name: 'T', phone: '9876500011' }}>
          <OrdersProvider>
            <Probe />
          </OrdersProvider>
        </AuthProvider>,
      );
    });
    expect(seen.loading).toBe(true); // first load running
    expect(seen.loaded).toBe(false); // so the skeleton may show now
    await wait(250);
    expect(seen.loading).toBe(false);
    expect(seen.loaded).toBe(true);
    expect(seen.orders).toHaveLength(0);

    // the customer pulls to refresh: it is loading again, but it is no longer the first load
    let done;
    await ReactTestRenderer.act(async () => { done = seen.refresh(); });
    expect(seen.loading).toBe(true);
    expect(seen.loaded).toBe(true); // the screen's condition is `loading && !loaded && empty`: false, so no skeleton second loader
    await ReactTestRenderer.act(async () => { await done; });
    expect(seen.loaded).toBe(true);
  });
});
