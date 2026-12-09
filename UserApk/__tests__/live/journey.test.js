import { requestOtp, verifyOtp, fetchMe, logout } from '../../src/api/auth';
import {
  listStores,
  getMenu,
  getQcCatalog,
  paymentMethods,
  listOffers,
  saveAddress,
  listAddresses,
  deleteAddress,
  quote,
  placeOrder,
  listOrders,
  getOrder,
  cancelOrder,
  getWallet,
  listInbox,
} from '../../src/api/commerce';
import { listVehicleTypes, quoteRide, nearbyDrivers, bookRide, activeRide, getRide, cancelRide, listRides } from '../../src/api/taxi';
import { getSession, saveSession } from '../../src/api/client';

jest.setTimeout(60000);

const PHONE = '9876500012';
const HOME = { lat: 22.724, lng: 75.883 };
const DROP = { lat: 22.719, lng: 75.857 };
let addressId;
const state = {};

describe('customer journey through the app API layer (live backend)', () => {
  afterAll(async () => {
    try {
      if (addressId) await deleteAddress(addressId);
    } catch (_) {
      /* already gone */
    }
    await logout();
  });

  test('sign up with a phone number and a code', async () => {
    await requestOtp(PHONE);
    const d = await verifyOtp({ phone: PHONE, otp: '1234', name: 'Live Test' });
    expect(d.user.phone).toBe(PHONE);
    expect(getSession().accessToken).toBeTruthy();
    const me = await fetchMe();
    expect(me.user.phone).toBe(PHONE);
  });

  test('a wrong code is refused with a readable message', async () => {
    await requestOtp(PHONE);
    await expect(verifyOtp({ phone: PHONE, otp: '9999' })).rejects.toThrow(/code/i);
  });

  test('a signed-in call with a broken token refreshes the session and still works', async () => {
    const s = getSession();
    await saveSession({ accessToken: 'broken.token.value', refreshToken: s.refreshToken });
    const me = await fetchMe();
    expect(me.user.phone).toBe(PHONE);
    expect(getSession().accessToken).not.toBe('broken.token.value');
  });

  test('food: restaurants, a menu, an address, a price, an order, a cancel', async () => {
    const stores = await listStores('food');
    expect(stores.length).toBeGreaterThan(0);
    const open = [];
    for (const st of stores.filter(x => x.open)) {
      const menu = await getMenu('food', st.id);
      const dish = menu.dishes.find(d => d.available && d.variants.length === 0 && d.addonIds.length === 0);
      if (dish) open.push({ st, dish });
    }
    expect(open.length).toBeGreaterThan(0);
    const { st, dish } = open[0];

    const methods = await paymentMethods('food');
    expect(methods).toContain('cash');

    const addr = await saveAddress({ label: 'Home', line1: '12 Live Test Lane', city: 'Indore', state: 'Madhya Pradesh', pincode: '452001', phone: PHONE, ...HOME });
    addressId = addr.id;
    expect((await listAddresses()).some(a => a.id === addr.id)).toBe(true);

    const args = { storeId: st.id, items: [{ itemId: dish.id, qty: 2 }], address: addr };
    const q = await quote('food', args);
    expect(q.subtotal).toBe(dish.price * 2);
    expect(q.total).toBeGreaterThanOrEqual(q.subtotal);

    const key = `live-${Date.now()}`;
    const first = await placeOrder('food', { ...args, note: 'live test' }, 'cash', key);
    const again = await placeOrder('food', { ...args, note: 'live test' }, 'cash', key);
    expect(again.order.id).toBe(first.order.id); // a double tap is one order
    expect(first.order).toMatchObject({ type: 'food', status: 'active', stage: 0 });
    expect(first.order.bill.total).toBe(q.total);

    expect((await listOrders('food')).some(o => o.id === first.order.id)).toBe(true);
    const detail = await getOrder('food', first.order.id);
    expect(detail.code).toBe(first.order.code);
    expect(detail.title).toBe(st.name); // the order read back names the restaurant
    expect(detail.otp).toMatch(/^\d{4}$/);

    const c = await cancelOrder('food', first.order.id, 'live test');
    expect(c.order.status).toBe('cancelled');
    state.foodStore = st;
  });

  test('food: an order to an unreachable address is refused by the price check, not placed', async () => {
    const far = { id: 'x', label: 'Home', line1: 'Far away', city: 'Delhi', state: 'Delhi', pincode: '110001', phone: PHONE, lat: 28.6139, lng: 77.209 };
    const st = state.foodStore;
    const menu = await getMenu('food', st.id);
    const dish = menu.dishes.find(d => d.available);
    const r = await quote('food', { storeId: st.id, items: [{ itemId: dish.id, qty: 1 }], address: far }).catch(e => ({ error: e.message }));
    expect(r.deliverable === false || !!r.error).toBe(true);
  });

  test('quick commerce: the store, its products, a price and an order', async () => {
    const { store, products } = await getQcCatalog();
    if (!store) return; // no store set up in this database
    expect(products.length).toBeGreaterThan(0);
    const p = products.find(x => x.available && x.variants.length === 0);
    const addr = (await listAddresses())[0];
    const args = { storeId: store.id, items: [{ itemId: p.id, qty: 1 }], address: addr };
    expect(await paymentMethods('qc')).toContain('cash');
    let q;
    try {
      q = await quote('qc', args);
    } catch (e) {
      // the dev store may be outside this address's delivery area: that must come back as a readable message
      expect(e.message.length).toBeGreaterThan(5);
      return;
    }
    expect(q.total).toBeGreaterThan(0);
    const placed = await placeOrder('qc', args, 'cash');
    expect(placed.order.type).toBe('grocery');
    await cancelOrder('qc', placed.order.id, 'live test');
  });

  test('offers, wallet and inbox load', async () => {
    expect(Array.isArray(await listOffers('food'))).toBe(true);
    expect(typeof (await getWallet())).toBe('number');
    expect(Array.isArray(await listInbox())).toBe(true);
  });

  test('taxi: vehicles, fares, nearby cars, a booking and a cancel', async () => {
    const vehicles = await listVehicleTypes(HOME.lat, HOME.lng);
    if (vehicles.length === 0) return; // run scripts/seedTaxi.js to try this part
    const q = await quoteRide({ pickup: HOME, drop: DROP, vehicleTypeIds: vehicles.map(v => v.id) });
    const first = vehicles.find(v => q.byVehicle[v.id]?.available);
    expect(first).toBeTruthy();
    expect(q.byVehicle[first.id].total).toBeGreaterThan(0);
    expect((await nearbyDrivers(HOME, first.id)).count).toBeGreaterThan(0);

    const key = `live-ride-${Date.now()}`;
    const body = { pickup: HOME, drop: DROP, pickupAddress: 'Palasia', dropAddress: 'Rajwada', vehicleTypeId: first.id, paymentMethod: 'cash' };
    const ride = await bookRide(body, key);
    expect(ride).toMatchObject({ type: 'ride', status: 'active', stage: 0 });
    expect((await bookRide(body, key)).id).toBe(ride.id); // a double tap is one ride
    expect((await activeRide()).id).toBe(ride.id);
    expect((await getRide(ride.id)).bill.total).toBe(q.byVehicle[first.id].total);
    expect((await listRides()).some(r => r.id === ride.id)).toBe(true);

    const c = await cancelRide(ride.id, 'live test');
    expect(c.order.status).toBe('cancelled');
    expect(await activeRide()).toBeNull();
  });
});
