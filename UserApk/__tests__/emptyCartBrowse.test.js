import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import { CartProvider, useCart } from '../src/navigation/CartContext';
import { requestService, useActiveService } from '../src/navigation/activeService';

// each test starts with no saved cart
jest.mock('../src/utils/storage', () => ({ loadPref: jest.fn(() => Promise.resolve(null)), savePref: jest.fn() }));

let cart;
let svc;
function Probe() {
  cart = useCart();
  svc = useActiveService();
  return null;
}
const act = fn => ReactTestRenderer.act(async () => { await fn(); });
const mount = () => act(() => { ReactTestRenderer.create(<CartProvider><Probe /></CartProvider>); });
const line = (vertical, id, storeId) => ({ id, itemId: id, storeId, shop: 'Shop ' + storeId, name: id, price: 30, qty: 1, vertical, source: vertical === 'qc' ? 'grocery' : 'food' });

describe('one cart per service', () => {
  test('Food and Dailyneeds carts live side by side; each shows only in its own service, Rides shows none', async () => {
    await mount();
    await act(() => requestService('food'));
    await act(() => cart.add(line('food', 'pizza', 'r1')));
    await act(() => requestService('grocery'));
    expect(cart.items).toHaveLength(0); // the Food cart is not shown in Dailyneeds
    await act(() => cart.add(line('qc', 'milk', 'g1')));
    expect(cart.items.map(i => i.itemId)).toEqual(['milk']);
    expect(cart.vertical).toBe('qc');

    await act(() => requestService('food'));
    expect(cart.items.map(i => i.itemId)).toEqual(['pizza']); // still there, untouched by the grocery add
    expect(cart.vertical).toBe('food');

    await act(() => requestService('taxi'));
    expect(cart.items).toHaveLength(0); // Rides has no cart
    expect(cart.count).toBe(0);
  });

  test('another store of the SAME service replaces that cart, the other service keeps its own', async () => {
    await mount();
    await act(() => requestService('food'));
    await act(() => cart.add(line('food', 'a', 'r1')));
    await act(() => requestService('grocery'));
    await act(() => cart.add(line('qc', 'x', 'g1')));
    await act(() => requestService('food'));
    await act(() => cart.add(line('food', 'b', 'r2'))); // another restaurant
    expect(cart.items.map(i => i.itemId)).toEqual(['b']);
    await act(() => requestService('grocery'));
    expect(cart.items.map(i => i.itemId)).toEqual(['x']); // the grocery cart was not touched
  });

  test('emptying one cart leaves the other; the empty screen knows which service it was', async () => {
    await mount();
    await act(() => requestService('food'));
    await act(() => cart.add(line('food', 'a', 'r1')));
    await act(() => requestService('grocery'));
    await act(() => cart.add(line('qc', 'x', 'g1')));
    await act(() => cart.remove(cart.items[0].id));
    expect(cart.items).toHaveLength(0);
    expect(cart.lastVertical).toBe('qc'); // Browse goes to Dailyneeds
    await act(() => requestService('food'));
    expect(cart.items.map(i => i.itemId)).toEqual(['a']);
    await act(() => cart.clear()); // after the order is placed: clears only this service's cart
    expect(cart.items).toHaveLength(0);
  });

  test('coupons are per service', async () => {
    await mount();
    await act(() => requestService('food'));
    await act(() => cart.add(line('food', 'a', 'r1')));
    await act(() => cart.setCoupon({ code: 'FOOD10' }));
    await act(() => requestService('grocery'));
    await act(() => cart.add(line('qc', 'x', 'g1')));
    expect(cart.coupon).toBeNull();
    await act(() => requestService('food'));
    expect(cart.coupon).toEqual({ code: 'FOOD10' });
  });
});
