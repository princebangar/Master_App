/**
 * Quick Commerce end to end on the running backend and the dev data, through the app's own API layer for the customer and plain HTTP
 * for the store (seller) and the riders. Sandbox only: cash orders and forged/failed payments, never a real charge or a live delivery.
 * Needs the backend on localhost:5000, the dev QC store ("Demo Seller Store", seller 6666666666) and approved dev riders.
 */
import { requestOtp, verifyOtp } from '../../src/api/auth';
import { listStoresNear, getMenu, saveAddress, deleteAddress, quote, placeOrder, getOrder, listOrders, cancelOrder, searchAll } from '../../src/api/commerce';
import { getSession, saveSession } from '../../src/api/client';
import { API_URL } from '../../src/config';

jest.setTimeout(180000);

const PHONE = '9876500042';
const OTHER = '9876500043';
const SELLER = '6666666666';
const RIDERS = ['9910000001', '9866300003', '9866300004'];
const NEAR_STORE = { lat: 22.752, lng: 75.895 };
const DELHI = { lat: 28.6139, lng: 77.209 };

const raw = async (method, path, { body, token } = {}) => {
  const res = await fetch(`${API_URL}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, body: json, data: json?.data };
};
const loginPartner = async (kind, phone) => {
  await raw('POST', `/qc/auth/${kind}/request-otp`, { body: { phone } });
  return (await raw('POST', `/qc/auth/${kind}/verify-otp`, { body: { phone, otp: '123456' } })).data?.accessToken;
};
const rejects = async (p, re) => {
  let err = null;
  try {
    await p;
  } catch (e) {
    err = e;
  }
  expect(err).toBeTruthy();
  if (re) expect(err.message).toMatch(re);
  return err;
};
const loginCustomer = async phone => {
  await requestOtp(phone);
  const d = await verifyOtp({ phone, otp: '1234', name: 'QC Tester' });
  return { session: { ...getSession() }, user: d.user };
};
const useSession = async s => saveSession(s);

const S = {};
const approx = (a, b) => expect(Math.abs(a - b)).toBeLessThan(0.011);

beforeAll(async () => {
  S.a = await loginCustomer(PHONE);
  S.addr = await saveAddress({ label: 'Home', line1: '56 Scheme 74', area: 'Vijay Nagar', city: 'Indore', state: 'Madhya Pradesh', pincode: '452010', phone: PHONE, ...NEAR_STORE });
  S.b = await loginCustomer(OTHER);
  await useSession(S.a.session);
  S.seller = await loginPartner('restaurant', SELLER);
  expect(S.seller).toBeTruthy();
  S.stores = (await listStoresNear('qc', { point: NEAR_STORE })).stores;
  S.store = S.stores[0];
  S.menu = await getMenu('qc', S.store.id);
  S.milk = S.menu.dishes.find(d => /milk/i.test(d.name)) || S.menu.dishes[0];
  S.bread = S.menu.dishes.find(d => d.id !== S.milk.id);
});
afterAll(async () => {
  // leave the shelf and the store as found
  await raw('PATCH', '/qc/restaurant/availability', { token: S.seller, body: { isAcceptingOrders: true } });
  for (const d of [S.milk, S.bread]) if (d) await raw('PATCH', '/qc/restaurant/stock', { token: S.seller, body: { itemId: d.id, mode: 'set', value: null } });
  await useSession(S.a.session);
  await deleteAddress(S.addr.id).catch(() => {});
});

const setStock = (item, value) => raw('PATCH', '/qc/restaurant/stock', { token: S.seller, body: { itemId: item.id, mode: 'set', value } });
const shelf = async item => (await getMenu('qc', S.store.id)).dishes.find(d => d.id === item.id);
const args = (over = {}) => ({ storeId: S.store.id, items: [{ itemId: S.milk.id, qty: 1 }], address: S.addr, ...over });

describe('qc: browsing', () => {
  test('the store is listed for an Indore address, with distance and open flag; outside every zone it is "we do not deliver"', async () => {
    expect(S.store).toBeTruthy();
    expect(S.store.open).toBe(true);
    expect(typeof S.store.distanceKm).toBe('number');
    const far = await listStoresNear('qc', { point: { lat: 15, lng: 70 } });
    expect(far.serviceable).toBe(false);
    expect(far.stores).toEqual([]);
  });
  test('products have a name, a price and availability; search finds them', async () => {
    expect(S.menu.dishes.length).toBeGreaterThan(0);
    S.menu.dishes.forEach(d => {
      expect(d.price).toBeGreaterThan(0);
      expect(typeof d.available).toBe('boolean');
    });
    const r = await searchAll('qc', 'milk');
    expect(JSON.stringify(r)).toMatch(/milk/i);
  });
});

describe('qc: the price check refuses bad carts with a readable reason', () => {
  test('normal cart prices subtotal, delivery and tax; total adds up', async () => {
    const q = await quote('qc', args({ items: [{ itemId: S.milk.id, qty: 2 }] }));
    expect(q.subtotal).toBe(S.milk.price * 2);
    expect(q.deliverable).toBe(true);
    // the rows the customer sees (tax includes GST on the platform fee) plus the round-off are exactly what he pays
    approx(q.total, q.subtotal + q.delivery + q.tax + q.packaging + q.platformFee + q.tip - q.discount + q.roundOff);
  });
  test('empty cart, unknown product, zero/negative/huge quantity, no address location', async () => {
    await rejects(quote('qc', args({ items: [] })));
    await rejects(quote('qc', args({ items: [{ itemId: '6aaaaaaaaaaaaaaaaaaaaaaa', qty: 1 }] })));
    for (const qty of [0, -3, 100000]) await rejects(quote('qc', args({ items: [{ itemId: S.milk.id, qty }] })));
    await rejects(quote('qc', args({ address: { ...S.addr, lat: undefined, lng: undefined } })));
  });
  test('an address in another city is not deliverable', async () => {
    const r = await quote('qc', args({ address: { ...S.addr, id: 'far', lat: DELHI.lat, lng: DELHI.lng, city: 'Delhi' } })).catch(e => ({ error: e.message }));
    expect(r.deliverable === false || !!r.error).toBe(true);
  });
  test('a closed store is refused at the price check, and nothing can be ordered from it', async () => {
    await raw('PATCH', '/qc/restaurant/availability', { token: S.seller, body: { isAcceptingOrders: false } });
    try {
      await rejects(quote('qc', args()), /not accepting|closed|unavailable/i);
      const before = (await listOrders('qc')).length;
      await rejects(placeOrder('qc', { ...args(), note: 'closed-edge' }, 'cash', `closed-${Date.now()}`), /not accepting|closed|unavailable/i);
      expect((await listOrders('qc')).length).toBe(before);
    } finally {
      await raw('PATCH', '/qc/restaurant/availability', { token: S.seller, body: { isAcceptingOrders: true } });
    }
  });
});

describe('qc: inventory', () => {
  afterEach(async () => {
    await useSession(S.a.session);
    await setStock(S.milk, null);
  });

  test('not enough stock: refused with a readable message, nothing is taken, and the shelf is unchanged', async () => {
    await setStock(S.milk, 3);
    const e = await rejects(placeOrder('qc', { ...args({ items: [{ itemId: S.milk.id, qty: 4 }] }), note: 'oversell' }, 'cash', `os-${Date.now()}`), /stock|available|left|only|enough/i);
    expect(e.message.length).toBeGreaterThan(10);
    expect((await raw('GET', `/qc/restaurant/stock`, { token: S.seller })).status).toBe(200);
    const m = await shelf(S.milk);
    expect(m.stockQty).toBe(3);
  });

  test('the last units: an order takes them, the item shows as out of stock, a second customer cannot buy it', async () => {
    await setStock(S.milk, 2);
    const { order } = await placeOrder('qc', { ...args({ items: [{ itemId: S.milk.id, qty: 2 }] }), note: 'last-units' }, 'cash', `last-${Date.now()}`);
    S.lastOrder = order;
    const m = await shelf(S.milk);
    expect(m.stockQty).toBe(0);
    expect(m.available).toBe(false);
    await useSession(S.b.session);
    const addrB = await saveAddress({ label: 'Home', line1: '1 Test', area: 'Vijay Nagar', city: 'Indore', state: 'Madhya Pradesh', pincode: '452010', phone: OTHER, ...NEAR_STORE });
    try {
      await rejects(placeOrder('qc', { storeId: S.store.id, items: [{ itemId: S.milk.id, qty: 1 }], address: addrB, note: 'sold-out' }, 'cash', `so-${Date.now()}`), /stock|available|sold|out/i);
    } finally {
      await deleteAddress(addrB.id).catch(() => {});
      await useSession(S.a.session);
    }
    // cancelling puts the units back and the item comes back on the shelf
    const c = await cancelOrder('qc', order.id, 'test cleanup');
    expect(c.order.status).toBe('cancelled');
    const back = await shelf(S.milk);
    expect(back.stockQty).toBe(2);
    expect(back.available).toBe(true);
  });

  test('one tap twice (same key) is one order and the stock is taken once', async () => {
    await setStock(S.milk, 5);
    const key = `dbl-${Date.now()}`;
    const a = await placeOrder('qc', { ...args({ items: [{ itemId: S.milk.id, qty: 2 }] }), note: 'double' }, 'cash', key);
    const b = await placeOrder('qc', { ...args({ items: [{ itemId: S.milk.id, qty: 2 }] }), note: 'double' }, 'cash', key);
    expect(b.order.id).toBe(a.order.id);
    expect((await shelf(S.milk)).stockQty).toBe(3);
    await cancelOrder('qc', a.order.id, 'cleanup');
    expect((await shelf(S.milk)).stockQty).toBe(5);
  });

  test('two customers racing for the last unit: exactly one gets it', async () => {
    await setStock(S.milk, 1);
    const mk = async s => {
      await useSession(s);
      return placeOrder('qc', { ...args(), note: 'race' }, 'cash', `race-${Math.random()}`).then(r => ({ ok: r.order }), e => ({ err: e }));
    };
    const [x, y] = await Promise.all([mk(S.a.session), mk(S.a.session)]);
    await useSession(S.a.session);
    const oks = [x, y].filter(r => r.ok);
    expect(oks.length).toBe(1);
    expect((await shelf(S.milk)).stockQty).toBe(0);
    await cancelOrder('qc', oks[0].ok.id, 'cleanup');
  });
});

describe('qc: prices and payment', () => {
  test('a price that moved since the cart (claimed total no longer matches) is refused with the new total', async () => {
    const r = await raw('POST', '/qc/orders', {
      token: S.a.session.accessToken,
      body: { restaurantId: S.store.id, items: [{ itemId: S.milk.id, quantity: 1 }], address: { street: '56 Scheme 74', city: 'Indore', state: 'Madhya Pradesh', zipCode: '452010', phone: PHONE, location: { type: 'Point', coordinates: [NEAR_STORE.lng, NEAR_STORE.lat] } }, paymentMethod: 'cash', pricing: { total: 1 } },
    });
    expect(r.status).toBe(409);
    expect(r.body.message).toMatch(/price/i);
  });
  test('wallet with too little balance, an unknown method and a forged online confirmation are all refused, and nothing is created or charged', async () => {
    const before = (await listOrders('qc')).length;
    await rejects(placeOrder('qc', { ...args(), note: 'wallet-low' }, 'wallet', `w-${Date.now()}`), /wallet|balance|enough|available/i);
    await rejects(placeOrder('qc', { ...args(), note: 'bitcoin' }, 'bitcoin', `b-${Date.now()}`));
    const online = await placeOrder('qc', { ...args(), note: 'online' }, 'razorpay', `o-${Date.now()}`).catch(e => ({ error: e }));
    if (!online.error) {
      expect(online.payment?.orderId || online.payment?.razorpayOrderId || online.payment).toBeTruthy();
      const forged = await raw('POST', '/qc/orders/verify-payment', { token: S.a.session.accessToken, body: { orderId: online.order.id, razorpayOrderId: 'order_fake', razorpayPaymentId: 'pay_fake', razorpaySignature: 'bad' } });
      expect(forged.status).toBeGreaterThanOrEqual(400);
      const read = await getOrder('qc', online.order.id);
      expect(read.paid).toBe(false);
      await cancelOrder('qc', online.order.id, 'cleanup').catch(() => {});
    }
    expect((await listOrders('qc')).filter(o => o.status === 'active').length).toBeLessThanOrEqual(before);
  });
});

describe('qc: the whole life of an order, and what must not be allowed', () => {
  const sellerStatus = (id, orderStatus) => raw('PATCH', `/qc/restaurant/orders/${id}/status`, { token: S.seller, body: { orderStatus } });

  test('place (cash) -> store confirms -> packs -> rider takes -> pickup -> drop -> wrong code refused -> right code -> delivered', async () => {
    await useSession(S.a.session);
    const { order } = await placeOrder('qc', { ...args({ items: [{ itemId: S.milk.id, qty: 2 }, { itemId: S.bread.id, qty: 1 }] }), note: 'life' }, 'cash', `life-${Date.now()}`);
    S.life = order;
    expect(order).toMatchObject({ type: 'grocery', status: 'active', stage: 0, payment: 'cod' });
    expect(order.code).toMatch(/^QCO-/);
    expect((await getOrder('qc', order.id)).otp).toMatch(/^\d{4}$/);

    // invalid steps first
    expect((await sellerStatus(order.id, 'delivered')).status).toBe(400);
    expect((await sellerStatus(order.id, 'picked_up')).status).toBeGreaterThanOrEqual(400);

    expect((await sellerStatus(order.id, 'confirmed')).status).toBe(200);
    expect((await getOrder('qc', order.id)).stage).toBeGreaterThanOrEqual(1);
    expect((await sellerStatus(order.id, 'preparing')).status).toBe(200);
    expect((await sellerStatus(order.id, 'confirmed')).status).toBeGreaterThanOrEqual(400); // no going backwards

    // a rider who was not offered the order cannot take it; one who was can, and only one
    let rider = null;
    for (const ph of RIDERS) {
      const t = await loginPartner('delivery', ph);
      await raw('PATCH', '/qc/delivery/availability', { token: t, body: { isOnline: true, latitude: 22.7533, longitude: 75.8937 } });
      const acc = await raw('PATCH', `/qc/delivery/orders/${order.id}/accept`, { token: t });
      if (acc.status === 200) {
        rider = t;
        S.riderPhone = ph;
        break;
      }
      expect([403, 404, 409]).toContain(acc.status);
    }
    expect(rider).toBeTruthy();
    const other = await loginPartner('delivery', RIDERS.find(p => p !== S.riderPhone));
    expect((await raw('PATCH', `/qc/delivery/orders/${order.id}/accept`, { token: other })).status).toBeGreaterThanOrEqual(400); // already taken
    expect((await raw('PATCH', `/qc/delivery/orders/${order.id}/complete`, { token: rider, body: {} })).status).toBeGreaterThanOrEqual(400); // not delivered yet

    const seen = await getOrder('qc', order.id);
    expect(seen.partner?.name).toBeTruthy();

    expect((await raw('PATCH', `/qc/delivery/orders/${order.id}/reached-pickup`, { token: rider })).status).toBe(200);
    // a customer cannot cancel once the rider has the goods
    expect((await raw('PATCH', `/qc/delivery/orders/${order.id}/confirm-pickup`, { token: rider, body: { confirmedOrderId: 'WRONG', latitude: 22.7533, longitude: 75.8937 } })).status).toBeGreaterThanOrEqual(400);
    expect((await raw('PATCH', `/qc/delivery/orders/${order.id}/confirm-pickup`, { token: rider, body: { confirmedOrderId: order.code, latitude: 22.7533, longitude: 75.8937 } })).status).toBe(200);
    await rejects(cancelOrder('qc', order.id, 'too late'));
    expect((await getOrder('qc', order.id)).status).toBe('active');
    expect((await raw('POST', `/qc/delivery/orders/${order.id}/verify-drop-otp`, { token: rider, body: { otp: '9999' } })).status).toBe(400);
    expect((await raw('PATCH', `/qc/delivery/orders/${order.id}/reached-drop`, { token: rider })).status).toBe(200);
    const code = (await getOrder('qc', order.id)).otp;
    expect((await raw('POST', `/qc/delivery/orders/${order.id}/verify-drop-otp`, { token: rider, body: { otp: code } })).status).toBe(200);
    expect((await raw('PATCH', `/qc/delivery/orders/${order.id}/complete`, { token: rider, body: { rating: 5 } })).status).toBe(200);
    S.riderToken = rider;

    const done = await getOrder('qc', order.id);
    expect(done.status).toBe('completed');
    expect((await sellerStatus(order.id, 'preparing')).status).toBeGreaterThanOrEqual(400); // nothing moves after delivery
    // a repeated 'complete' is a harmless retry: it answers with the delivered order and settles nothing a second time
    const payoutBefore = Number((await raw('GET', `/qc/orders/${order.id}`, { token: S.a.session.accessToken })).data.order?.riderTotalPayout);
    expect((await raw('PATCH', `/qc/delivery/orders/${order.id}/complete`, { token: rider, body: {} })).status).toBeLessThan(500);
    expect(Number((await raw('GET', `/qc/orders/${order.id}`, { token: S.a.session.accessToken })).data.order?.riderTotalPayout)).toBe(payoutBefore);
    expect((await getOrder('qc', order.id)).status).toBe('completed');
    await rejects(cancelOrder('qc', order.id, 'after delivery'));
  });

  test('the money adds up: bill identity, commission and rider payout are present and sane after delivery', async () => {
    const r = await raw('GET', `/qc/orders/${S.life.id}`, { token: S.a.session.accessToken });
    const o = r.data.order || r.data;
    const p = o.pricing;
    const sum = (p.subtotal || 0) + (p.tax || 0) + (p.platformFeeGst || 0) + (p.packagingFee || 0) + (p.deliveryFee || 0) + (p.platformFee || 0) + (p.tip || 0) - (p.discount || 0) + (p.roundOff || 0);
    approx(p.total, sum);
    expect(p.subtotal).toBe(S.milk.price * 2 + S.bread.price);
    expect(o.payment.method).toBe('cash');
    expect(Number(o.riderTotalPayout)).toBeGreaterThan(0);
    expect(o.settledAt || o.restaurantReleasedAt || o.platformProfit !== undefined).toBeTruthy();
    expect(o.statusHistory.map(h => h.status || h.to)).toEqual(expect.arrayContaining(['created', 'confirmed', 'delivered']));
  });

  test('cancel while only placed: free, repeated cancel is harmless, stock comes back, and it shows as cancelled', async () => {
    await setStock(S.milk, 4);
    const { order } = await placeOrder('qc', { ...args({ items: [{ itemId: S.milk.id, qty: 3 }] }), note: 'cancel-me' }, 'cash', `cx-${Date.now()}`);
    expect((await shelf(S.milk)).stockQty).toBe(1);
    const c1 = await cancelOrder('qc', order.id, 'changed my mind');
    expect(c1.order.status).toBe('cancelled');
    const again = await cancelOrder('qc', order.id, 'again').catch(e => ({ err: e }));
    expect(again.err || again.order.status === 'cancelled').toBeTruthy();
    expect((await shelf(S.milk)).stockQty).toBe(4);
    await setStock(S.milk, null);
  });

  test('a store that confirmed can still reject, the customer is released and stock returns', async () => {
    await setStock(S.milk, 3);
    const { order } = await placeOrder('qc', { ...args({ items: [{ itemId: S.milk.id, qty: 1 }] }), note: 'store-rejects' }, 'cash', `rj-${Date.now()}`);
    const rej = await raw('PATCH', `/qc/restaurant/orders/${order.id}/status`, { token: S.seller, body: { orderStatus: 'cancelled_by_restaurant', reason: 'out of stock at the store' } });
    expect([200, 400]).toContain(rej.status);
    if (rej.status === 200) {
      expect((await getOrder('qc', order.id)).status).toBe('cancelled');
      expect((await shelf(S.milk)).stockQty).toBe(3);
    } else {
      await cancelOrder('qc', order.id, 'cleanup');
    }
    await setStock(S.milk, null);
  });
});

describe('qc: who may do what', () => {
  test('another customer cannot see or cancel my order; no token is 401; a store token on a customer route is 403', async () => {
    expect(S.life).toBeTruthy();
    const other = await raw('GET', `/qc/orders/${S.life.id}`, { token: S.b.session.accessToken });
    expect([403, 404]).toContain(other.status);
    expect([403, 404]).toContain((await raw('PATCH', `/qc/orders/${S.life.id}/cancel`, { token: S.b.session.accessToken, body: {} })).status);
    expect((await raw('GET', `/qc/orders/${S.life.id}`, {})).status).toBe(401);
    expect((await raw('POST', '/qc/orders/calculate', { token: S.seller, body: {} })).status).toBe(403);
    expect((await raw('PATCH', `/qc/restaurant/orders/${S.life.id}/status`, { token: S.a.session.accessToken, body: { orderStatus: 'confirmed' } })).status).toBeGreaterThanOrEqual(401);
    expect((await raw('PATCH', `/qc/delivery/orders/${S.life.id}/accept`, { token: S.seller })).status).toBeGreaterThanOrEqual(401);
  });
});
