/** Wishlist saved on the account and the live connection, against the running backend (same API layer the screens use). */
import { requestOtp, verifyOtp, logout } from '../../src/api/auth';
import { listStores, getMenu, getQcCatalog, listFavorites, setFavorite } from '../../src/api/commerce';
import * as realtime from '../../src/api/realtime';

jest.mock('../../src/config', () => ({ API_URL: 'http://localhost:5000/api/v1' }));
jest.setTimeout(60000);

const PHONE = '9876500012';
const until = async (fn, ms = 8000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return true;
    await new Promise(r => setTimeout(r, 100));
  }
  return false;
};

describe('wishlist and live connection (live backend)', () => {
  let dish; let product; let store;
  afterAll(async () => {
    try {
      if (dish) await setFavorite('food', dish.id, false);
      if (product) await setFavorite('grocery', product.id, false);
      if (store) await setFavorite('restaurant', store.id, false);
    } catch (_) { /* gone */ }
    realtime.stop();
    await logout();
  });

  test('sign in', async () => {
    await requestOtp(PHONE);
    const d = await verifyOtp({ phone: PHONE, otp: process.env.LIVE_OTP || '1234', name: 'Live Test' });
    expect(d.user.phone).toBe(PHONE);
  });

  test('a saved restaurant, dish and grocery product come back from the server, and removing works (twice is fine)', async () => {
    const stores = await listStores('food', { limit: 10 });
    store = stores.find(s => s.open) || stores[0];
    dish = (await getMenu('food', store.id)).dishes.find(d => d.available) || (await getMenu('food', store.id)).dishes[0];
    const qc = await getQcCatalog();
    product = qc.products[0];
    expect(store && dish).toBeTruthy();

    await setFavorite('restaurant', store.id, true);
    await setFavorite('food', dish.id, true);
    await setFavorite('food', dish.id, true); // a double tap
    if (product) await setFavorite('grocery', product.id, true);

    const { items, ids } = await listFavorites();
    expect(ids.has(store.id)).toBe(true);
    expect(items.some(i => i.type === 'restaurant' && i.id === store.id)).toBe(true);
    const d = items.find(i => i.type === 'food' && i.id === dish.id);
    expect(d).toBeTruthy();
    expect(d.name).toBe(dish.name);
    expect(d.storeId).toBe(store.id);
    if (product) expect(items.some(i => i.type === 'grocery' && i.id === product.id)).toBe(true);

    await setFavorite('food', dish.id, false);
    await setFavorite('food', dish.id, false);
    expect((await listFavorites()).ids.has(dish.id)).toBe(false);
    dish = null;
  });

  test('a made-up id is refused with a readable message', async () => {
    await expect(setFavorite('food', '64b000000000000000000000', true)).rejects.toThrow(/not found/i);
  });

  test('the live connection opens with the customer token and reports itself ready', async () => {
    const states = [];
    const off = realtime.onStatus(v => states.push(v));
    realtime.start();
    expect(await until(() => realtime.isConnected())).toBe(true);
    expect(states).toContain(true);
    // an order that is not ours cannot be joined (the server answers without leaking whether it exists)
    const leave = realtime.join('order', '64b000000000000000000000');
    leave();
    off();
    realtime.stop();
    expect(realtime.isConnected()).toBe(false);
  });
});
