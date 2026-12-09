import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import { io as ioc } from 'socket.io-client';
import { startTestDb } from './helpers/testDb.js';
import { makeGateway } from './helpers/partnerHarness.js';
import { makeRestaurant } from './helpers/foodFactories.js';
import { createApp } from '../apps/api/app.js';
import { startRealtime } from '../apps/api/realtime.js';
import { modules } from '../src/registry.js';
import { createFoodModule } from '../src/verticals/food/food.module.js';
import { config } from '../src/platform/config/env.js';
import { signAccessToken } from '../src/core/auth/token.js';
import { events, EVENTS } from '../src/core/realtime/events.js';
import { startPushRules } from '../src/core/notifications/pushRules.js';
import { createPushService, setPushService, PushOutbox, pushTokens } from '../src/core/notifications/push.js';
import { Notification } from '../src/core/notifications/inbox.js';
import { Customer } from '../src/core/customers/customer.model.js';
import { AdminAccount } from '../src/core/identity/admin.model.js';
import { SupportTicket, createSupportService } from '../src/core/support/tickets.js';
import { Counter } from '../src/core/counters/counter.js';
import { FoodOrder } from '../src/engines/commerce/orders/order.model.js';
import { transitionOrder } from '../src/engines/commerce/orders/transition.js';
import { FoodDeliveryPartner } from '../src/verticals/food/domains/delivery/deliveryPartner.model.js';
import { FoodRestaurant } from '../src/verticals/food/domains/restaurants/restaurant.model.js';
import { createOrderLifecycle } from '../src/verticals/food/domains/orders/orderLifecycle.service.js';

const quiet = { error() {}, warn() {}, info() {}, debug() {} };
const WAIT = 4000;

describe('realtime + push (real app, real sockets, real replica set, fake FCM)', () => {
    let db; let server; let url; let rt; let gw; let fcm; let push;
    let customer; let otherCustomer; let restaurant; let otherRestaurant; let rider; let otherRider; let admin; let orderAdmin;
    let tok; const open = [];
    const sockets = () => open;

    before(async () => {
        db = await startTestDb();
        await Promise.all([FoodOrder.init(), Customer.init(), AdminAccount.init(), SupportTicket.init(), Notification.init(), PushOutbox.init(), Counter.init(), FoodDeliveryPartner.init()]);
        gw = makeGateway();
        const mods = modules.map((m) => (m.name === 'food' ? createFoodModule({ gateway: gw }) : m));
        const app = createApp({ modules: mods, healthCheck: async () => ({ status: 'UP' }), rateLimit: false });
        server = http.createServer(app);
        rt = await startRealtime({ server, config, auth: app.locals.auth, modules: mods, log: quiet, env: { SOCKET_CONNECTS_PER_MINUTE_PER_IP: '100000' } });
        await new Promise((r) => server.listen(0, r));
        url = `http://127.0.0.1:${server.address().port}`;

        // The push side: the real rules + service, with a fake FCM that records what it is given.
        fcm = { configured: true, calls: [], messages: [], plan: () => ({ ok: true }) };
        fcm.sendEach = async (messages) => { fcm.messages.push(...messages); return messages.map((m) => fcm.plan(m.token)); };
        push = createPushService({ transport: fcm, registry: pushTokens, log: quiet });
        setPushService(push);
        startPushRules({ bus: events, push, log: quiet });
    }, { timeout: 180000 });

    after(async () => {
        open.forEach((s) => s.close());
        await rt?.close();
        await db?.stop();
    });

    beforeEach(async () => {
        open.splice(0).forEach((s) => s.close());
        await db.clear();
        await Customer.init();
        fcm.messages.length = 0; fcm.plan = () => ({ ok: true });
        customer = await Customer.create({ phone: '9400000601', name: 'Asha', fcmTokens: ['cust-web'] });
        otherCustomer = await Customer.create({ phone: '9400000602', name: 'Bina' });
        restaurant = await makeRestaurant({ fcmTokens: ['rest-web'] });
        otherRestaurant = await makeRestaurant();
        rider = await FoodDeliveryPartner.create({ phone: '9877000601', name: 'Imran', status: 'approved', isOnline: true, fcmTokens: ['rider-1'] });
        otherRider = await FoodDeliveryPartner.create({ phone: '9877000602', name: 'Other', status: 'approved', isOnline: true });
        admin = await AdminAccount.create({ name: 'Root', email: `root${Date.now()}@example.com`, adminLevel: 'platform_superadmin', passwordHash: 'x' });
        orderAdmin = await AdminAccount.create({ name: 'Ops', email: `ops${Date.now()}@example.com`, adminLevel: 'subadmin', permissions: ['orders.read'], passwordHash: 'x' });
        tok = {
            customer: signAccessToken({ userId: String(customer._id), role: 'USER' }),
            otherCustomer: signAccessToken({ userId: String(otherCustomer._id), role: 'USER' }),
            restaurant: signAccessToken({ userId: String(restaurant._id), role: 'RESTAURANT' }),
            otherRestaurant: signAccessToken({ userId: String(otherRestaurant._id), role: 'RESTAURANT' }),
            rider: signAccessToken({ userId: String(rider._id), role: 'DELIVERY_PARTNER' }),
            otherRider: signAccessToken({ userId: String(otherRider._id), role: 'DELIVERY_PARTNER' }),
            admin: signAccessToken({ userId: String(admin._id), role: 'SUPER_ADMIN' }),
            orderAdmin: signAccessToken({ userId: String(orderAdmin._id), role: 'ADMIN' }),
        };
    });

    // ------------------------------------------------------------------------------------------------ helpers
    const connect = (token, { expectFail = false, ...opts } = {}) => new Promise((resolve, reject) => {
        const s = ioc(url, { auth: token === undefined ? {} : { token }, transports: ['websocket'], reconnection: false, forceNew: true, ...opts });
        s.log = [];
        s.onAny((ev, payload) => s.log.push({ ev, payload }));
        open.push(s);
        s.once('realtime-ready', () => (expectFail ? reject(new Error('connected but should have been refused')) : resolve(s)));
        s.once('connect_error', (err) => (expectFail ? resolve(err) : reject(err)));
        setTimeout(() => reject(new Error('connect timeout')), WAIT);
    });
    const waitFor = (s, ev, pred = () => true, ms = WAIT) => new Promise((resolve, reject) => {
        const hit = () => s.log.find((x) => x.ev === ev && pred(x.payload));
        if (hit()) return resolve(hit().payload);
        const timer = setTimeout(() => reject(new Error(`timed out waiting for ${ev}; saw ${s.log.map((x) => x.ev).join(', ')}`)), ms);
        const check = () => { const h = hit(); if (h) { clearTimeout(timer); s.offAny(check); resolve(h.payload); } };
        s.onAny(check);
        return undefined;
    });
    const silence = async (s, ev, ms = 350) => { await new Promise((r) => setTimeout(r, ms)); assert.equal(s.log.filter((x) => x.ev === ev).length, 0, `${s.log.map((x) => x.ev)} should not include ${ev}`); };
    const count = (s, ev) => s.log.filter((x) => x.ev === ev).length;
    const ask = (s, ev, ...args) => new Promise((resolve) => s.emit(ev, ...args, resolve));
    const api = async (method, path, token, body) => {
        const res = await fetch(`${url}/api/v1${path}`, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) });
        const text = await res.text();
        let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
        return { status: res.status, body: json, text };
    };
    const mkOrder = (over = {}) => FoodOrder.create({
        order_id: `FOD-${Math.random().toString(16).slice(2, 8).toUpperCase()}`, userId: customer._id, restaurantId: restaurant._id,
        items: [{ itemId: new mongoose.Types.ObjectId(), name: 'Dish', quantity: 1, price: 250 }],
        deliveryAddress: { street: 'x', city: 'y', state: 'MP', location: { type: 'Point', coordinates: [75.9, 22.7] } }, customerName: 'Asha', customerPhone: '9400000601',
        pricing: { subtotal: 250, total: 299.5 }, payment: { method: 'cash', status: 'cod_pending', amountDue: 299.5 }, orderStatus: 'created', deliveryOtp: '4321', ...over,
    });
    const offered = (...riders) => ({ dispatch: { status: 'unassigned', offeredTo: riders.map((r) => ({ partnerId: r._id, at: new Date(), action: 'offered' })) } });
    const assigned = (r) => ({ dispatch: { status: 'accepted', deliveryPartnerId: r._id, acceptedAt: new Date() } });
    const capture = () => { const got = []; const off = events.subscribe((e) => { got.push(e); }); return { got, off }; };

    // ================================================================================================ connection security
    describe('connecting', () => {
        test('no token, a garbage token, a wrong-secret token and an expired token are all refused', async () => {
            assert.match((await connect(undefined, { expectFail: true })).message, /unauthorized/);
            assert.match((await connect('not-a-jwt', { expectFail: true })).message, /unauthorized/);
            const forged = jwt.sign({ userId: String(customer._id), role: 'USER' }, 'some-other-secret', { algorithm: 'HS256' });
            assert.match((await connect(forged, { expectFail: true })).message, /unauthorized/);
            const expired = jwt.sign({ userId: String(customer._id), role: 'USER' }, config.auth.accessSecret, { algorithm: 'HS256', expiresIn: -60 });
            assert.match((await connect(expired, { expectFail: true })).message, /unauthorized/);
            const none = jwt.sign({ userId: String(customer._id), role: 'USER' }, '', { algorithm: 'none' });
            assert.match((await connect(none, { expectFail: true })).message, /unauthorized/);
        });

        test('the token may come from auth.token (apps), ?token= (rider app), or an Authorization header', async () => {
            await connect(tok.customer);
            await connect(undefined, { query: { token: tok.rider }, auth: {} });
            await connect(undefined, { transports: ['polling'], extraHeaders: { authorization: `Bearer ${tok.restaurant}` } });
        });

        test('accounts the HTTP API refuses are refused here too (deactivated customer, unapproved rider, unknown account, unknown role)', async () => {
            await Customer.updateOne({ _id: otherCustomer._id }, { $set: { isActive: false } });
            assert.match((await connect(tok.otherCustomer, { expectFail: true })).message, /unauthorized/);
            const pending = await FoodDeliveryPartner.create({ phone: '9877000699', name: 'New', status: 'pending' });
            assert.match((await connect(signAccessToken({ userId: String(pending._id), role: 'DELIVERY_PARTNER' }), { expectFail: true })).message, /forbidden/);
            assert.match((await connect(signAccessToken({ userId: String(new mongoose.Types.ObjectId()), role: 'USER' }), { expectFail: true })).message, /unauthorized/);
            assert.match((await connect(signAccessToken({ userId: String(customer._id), role: 'PLATFORM_GOD' }), { expectFail: true })).message, /forbidden/);
            await AdminAccount.updateOne({ _id: admin._id }, { $set: { isActive: false } });
            assert.match((await connect(tok.admin, { expectFail: true })).message, /forbidden/);
        });

        test('an admin signed out everywhere after the token was made is refused', async () => {
            await AdminAccount.updateOne({ _id: admin._id }, { $set: { sessionsValidFrom: new Date(Date.now() + 60_000) } });
            assert.match((await connect(tok.admin, { expectFail: true })).message, /unauthorized/);
        });

        test('a browser Origin the HTTP API would refuse is refused for sockets, an allowed one connects', async () => {
            const bad = await new Promise((resolve) => {
                const s = ioc(url, { auth: { token: tok.customer }, transports: ['polling'], reconnection: false, forceNew: true, extraHeaders: { origin: 'https://evil.example' } });
                open.push(s);
                s.once('connect', () => resolve('connected'));
                s.once('connect_error', () => resolve('refused'));
            });
            assert.equal(bad, 'refused');
            const good = await connect(tok.customer, { transports: ['polling'], extraHeaders: { origin: 'http://localhost:5173' } });
            assert.ok(good.connected);
        });

        test('each account is put in its own rooms from the token', async () => {
            const c = await connect(tok.customer);
            assert.deepEqual((await waitFor(c, 'realtime-ready')).rooms.sort(), [`role:USER`, `user:${customer._id}`].sort());
            const a = await connect(tok.admin);
            const rooms = (await waitFor(a, 'realtime-ready')).rooms;
            for (const r of ['admin', 'admin:orders', 'admin:support']) assert.ok(rooms.includes(r), r);
        });
    });

    // ================================================================================================ rooms and who may join what
    describe('joining rooms', () => {
        test('join-restaurant / join-delivery confirm only your own room', async () => {
            const r = await connect(tok.restaurant);
            assert.equal((await ask(r, 'join-restaurant', String(restaurant._id))).ok, true);
            assert.equal((await waitFor(r, 'restaurant-room-joined')).restaurantId, String(restaurant._id));
            assert.equal((await ask(r, 'join-restaurant', String(otherRestaurant._id))).ok, false);
            await waitFor(r, 'join_denied');

            const d = await connect(tok.rider);
            assert.equal((await ask(d, 'join-delivery', String(rider._id))).ok, true);
            await waitFor(d, 'delivery-room-joined');
            assert.equal((await ask(d, 'join-delivery', String(otherRider._id))).ok, false);
        });

        test('wrong role: a customer cannot join restaurant, delivery or admin rooms, or send locations', async () => {
            const c = await connect(tok.customer);
            assert.equal((await ask(c, 'join-restaurant', String(restaurant._id))).ok, false);
            assert.equal((await ask(c, 'join-delivery', String(rider._id))).ok, false);
            assert.equal((await ask(c, 'join-admin-orders')).ok, false);
            assert.equal((await ask(c, 'update-location', { lat: 22.7, lng: 75.8 })).ok, false);
            const r = await connect(tok.restaurant);
            assert.equal((await ask(r, 'update-location', { lat: 22.7, lng: 75.8 })).ok, false);
            assert.equal((await ask(r, 'join-delivery', String(rider._id))).ok, false);
        });

        test("another account's order room is refused, and it hears nothing about that order", async () => {
            const o = await mkOrder({ orderStatus: 'confirmed' });
            const mine = await connect(tok.customer);
            const theirs = await connect(tok.otherCustomer);
            assert.equal((await ask(mine, 'join-tracking', String(o._id))).ok, true);
            await waitFor(mine, 'tracking-joined');
            assert.equal((await ask(theirs, 'join-tracking', String(o._id))).ok, false);
            assert.equal((await ask(theirs, 'join-tracking', o.order_id)).ok, false, 'by display id too');
            assert.equal((await ask(theirs, 'join-tracking', String(new mongoose.Types.ObjectId()))).ok, false, 'a missing order looks the same');
            assert.equal((await ask(theirs, 'join-tracking', { $ne: null })).ok, false, 'an object is not an id');
            const stranger = await connect(tok.otherRestaurant);
            assert.equal((await ask(stranger, 'join-tracking', String(o._id))).ok, false);
            const strangerRider = await connect(tok.otherRider);
            assert.equal((await ask(strangerRider, 'join-tracking', String(o._id))).ok, false);

            await api('PATCH', `/food/restaurant/orders/${o._id}/status`, tok.restaurant, { orderStatus: 'preparing' });
            await waitFor(mine, 'order_status_update', (p) => p.orderStatus === 'preparing');
            await silence(theirs, 'order_status_update');
            await silence(stranger, 'order_status_update');
        });

        test('the restaurant, the assigned rider and an admin may join the order room; an unassigned rider may not', async () => {
            const o = await mkOrder({ orderStatus: 'confirmed', ...assigned(rider) });
            assert.equal((await ask(await connect(tok.restaurant), 'join-tracking', String(o._id))).ok, true);
            assert.equal((await ask(await connect(tok.rider), 'join-tracking', String(o._id))).ok, true);
            assert.equal((await ask(await connect(tok.otherRider), 'join-tracking', String(o._id))).ok, false);
            assert.equal((await ask(await connect(tok.admin), 'join-tracking', String(o._id))).ok, true);
        });

        test('a zone-limited sub-admin cannot join an order outside their zones', async () => {
            const zoneA = new mongoose.Types.ObjectId(); const zoneB = new mongoose.Types.ObjectId();
            await AdminAccount.updateOne({ _id: orderAdmin._id }, { $set: { foodZoneIds: [zoneA] } });
            const inside = await mkOrder({ zoneId: zoneA }); const outside = await mkOrder({ zoneId: zoneB });
            const a = await connect(tok.orderAdmin);
            assert.equal((await ask(a, 'join-tracking', String(inside._id))).ok, true);
            assert.equal((await ask(a, 'join-tracking', String(outside._id))).ok, false);
        });
    });

    // ================================================================================================ the order journey
    describe('order events', () => {
        test('restaurant accepts: customer, restaurant and admins hear order_status_update; other restaurants and customers do not', async () => {
            const o = await mkOrder();
            const [c, r, a, oc, or] = await Promise.all([connect(tok.customer), connect(tok.restaurant), connect(tok.admin), connect(tok.otherCustomer), connect(tok.otherRestaurant)]);
            const res = await api('PATCH', `/food/restaurant/orders/${o._id}/status`, tok.restaurant, { orderStatus: 'confirmed' });
            assert.equal(res.status, 200, res.text);
            for (const s of [c, r, a]) {
                const p = await waitFor(s, 'order_status_update', (x) => x.orderStatus === 'confirmed');
                assert.equal(p.orderMongoId, String(o._id));
                assert.equal(p.orderId, o.order_id);
                assert.equal(p.previousStatus, 'created');
            }
            const title = (await waitFor(c, 'order_status_update')).title;
            assert.match(title, /Order confirmed/);
            await silence(oc, 'order_status_update');
            await silence(or, 'order_status_update');
        });

        test('a customer who is in both their user room and the order room still gets ONE copy', async () => {
            const o = await mkOrder({ orderStatus: 'confirmed' });
            const c = await connect(tok.customer);
            await ask(c, 'join-tracking', String(o._id));
            await api('PATCH', `/food/restaurant/orders/${o._id}/status`, tok.restaurant, { orderStatus: 'preparing' });
            await waitFor(c, 'order_status_update', (p) => p.orderStatus === 'preparing');
            await new Promise((r) => setTimeout(r, 300));
            assert.equal(count(c, 'order_status_update'), 1);
        });

        test('a customer cancel tells the restaurant and the assigned rider (order_cancelled) and sends no event for a no-op repeat', async () => {
            const o = await mkOrder({ orderStatus: 'confirmed', ...assigned(rider) });
            const [r, d] = await Promise.all([connect(tok.restaurant), connect(tok.rider)]);
            const res = await api('PATCH', `/food/orders/${o._id}/cancel`, tok.customer, { reason: 'changed my mind' });
            assert.equal(res.status, 200, res.text);
            await waitFor(r, 'order_status_update', (p) => p.orderStatus === 'cancelled_by_user');
            await waitFor(d, 'order_cancelled', (p) => p.orderMongoId === String(o._id));
            const before = count(r, 'order_status_update');
            await api('PATCH', `/food/orders/${o._id}/cancel`, tok.customer, { reason: 'again' });
            await new Promise((x) => setTimeout(x, 300));
            assert.equal(count(r, 'order_status_update'), before, 'an idempotent repeat announces nothing');
        });

        test('rider offer -> new_order_available to offered riders only; accept -> the other rider gets order_claimed, the customer hears the assignment', async () => {
            const o = await mkOrder({ orderStatus: 'confirmed', ...offered(rider, otherRider) });
            const [d1, d2, c, r] = await Promise.all([connect(tok.rider), connect(tok.otherRider), connect(tok.customer), connect(tok.restaurant)]);
            // the offers were written by dispatch; announce through the same helper dispatch uses
            const { announceOffer } = await import('../src/verticals/food/domains/delivery/dispatchEvents.js');
            announceOffer(await FoodOrder.findById(o._id).lean(), [String(rider._id), String(otherRider._id)], { restaurant: { restaurantName: 'Spice', location: { coordinates: [75.9, 22.7] } }, offerTtlMs: 60_000 });
            const offer = await waitFor(d1, 'new_order_available');
            assert.equal(offer.orderMongoId, String(o._id));
            assert.equal(offer.restaurantName, 'Spice');
            await waitFor(d1, 'play_notification_sound');
            await waitFor(d2, 'new_order_available');
            await silence(c, 'new_order_available');
            await silence(r, 'new_order_available');

            const acc = await api('PATCH', `/food/delivery/orders/${o._id}/accept`, tok.rider);
            assert.equal(acc.status, 200, acc.text);
            const claimed = await waitFor(d2, 'order_claimed', (p) => p.orderMongoId === String(o._id));
            assert.equal(claimed.reason, 'taken');
            await silence(d1, 'order_claimed');
            const upd = await waitFor(c, 'order_status_update', (p) => p.note === 'rider assigned');
            assert.equal(upd.riderId, String(rider._id));
        });

        test('offer expiry (the real sweep) clears the alert on the rider app', async () => {
            const { createDispatchService } = await import('../src/verticals/food/domains/delivery/dispatch.service.js');
            const o = await mkOrder({ orderStatus: 'confirmed', dispatch: { status: 'unassigned', offeredTo: [{ partnerId: rider._id, at: new Date(Date.now() - 120_000), action: 'offered' }] } });
            const d = await connect(tok.rider);
            await createDispatchService({ offerTtlMs: 60_000 }).sweep();
            await waitFor(d, 'order_offer_expired', (p) => p.orderMongoId === String(o._id));
            assert.equal((await waitFor(d, 'order_claimed', (p) => p.reason === 'expired')).orderMongoId, String(o._id));
        });

        test('resync re-sends the offers still open for that rider', async () => {
            const o = await mkOrder({ orderStatus: 'confirmed', ...offered(rider) });
            const d = await connect(tok.rider);
            const r = await ask(d, 'resync');
            assert.equal(r.offers, 1);
            assert.equal((await waitFor(d, 'new_order_available')).orderMongoId, String(o._id));
            assert.equal((await waitFor(d, 'resync_complete')).offers, 1);
        });

        test('reached-drop sends the handover code to the customer room ONLY', async () => {
            const o = await mkOrder({ orderStatus: 'picked_up', ...assigned(rider) });
            const [c, r, d, a] = await Promise.all([connect(tok.customer), connect(tok.restaurant), connect(tok.rider), connect(tok.admin)]);
            const res = await api('PATCH', `/food/delivery/orders/${o._id}/reached-drop`, tok.rider);
            assert.equal(res.status, 200, res.text);
            const p = await waitFor(c, 'delivery_drop_otp');
            assert.equal(p.otp, '4321');
            assert.equal(p.orderMongoId, String(o._id));
            for (const s of [r, d, a]) await silence(s, 'delivery_drop_otp', 100);
            assert.ok(![r, d, a].some((s) => JSON.stringify(s.log).includes('4321')), 'the code appears nowhere else');
        });
    });

    // ================================================================================================ rider location
    describe('rider live location', () => {
        const ping = (s, o, extra = {}) => ask(s, 'update-location', { orderId: String(o._id), lat: 22.7196, lng: 75.8577, heading: 90, timestamp: Date.now(), ...extra });

        test('the assigned rider on an active order reaches the customer tracking room (under either id) and the admin monitor, and is stored', async () => {
            const o = await mkOrder({ orderStatus: 'picked_up', ...assigned(rider) });
            const [d, c, cAlias, a, other, restaurantSock] = await Promise.all([connect(tok.rider), connect(tok.customer), connect(tok.customer), connect(tok.admin), connect(tok.otherCustomer), connect(tok.restaurant)]);
            assert.equal((await ask(c, 'join-tracking', String(o._id))).ok, true);
            assert.equal((await ask(cAlias, 'join-tracking', o.order_id)).ok, true);
            await ask(other, 'join-tracking', String(o._id));
            await ask(restaurantSock, 'join-tracking', String(o._id));

            const r = await ping(d, o);
            assert.equal(r.ok, true, JSON.stringify(r));
            const byId = await waitFor(c, 'location-update');
            assert.equal(byId.orderId, String(o._id), 'the id the customer joined with');
            assert.deepEqual([byId.lat, byId.lng, byId.heading], [22.7196, 75.8577, 90]);
            assert.equal(typeof byId.lat, 'number', 'DeliveryTrackingMap needs a number');
            assert.equal((await waitFor(cAlias, 'location-update')).orderId, o.order_id, 'the display id the other tab joined with');
            assert.equal((await waitFor(a, 'rider_location_update')).orderMongoId, String(o._id));
            await waitFor(restaurantSock, 'location-update');
            await silence(other, 'location-update');

            const stored = await FoodOrder.findById(o._id).lean();
            assert.deepEqual(stored.lastRiderLocation.coordinates, [75.8577, 22.7196]);
            assert.deepEqual((await FoodDeliveryPartner.findById(rider._id).lean()).location.coordinates, [75.8577, 22.7196]);
        });

        test('only the ASSIGNED rider, and only for an ACTIVE order', async () => {
            const mine = await mkOrder({ orderStatus: 'picked_up', ...assigned(rider) });
            const notMine = await mkOrder({ orderStatus: 'picked_up', ...assigned(otherRider) });
            const offeredOnly = await mkOrder({ orderStatus: 'confirmed', ...offered(rider) });
            const done = await mkOrder({ orderStatus: 'delivered', ...assigned(rider) });
            const cancelled = await mkOrder({ orderStatus: 'cancelled_by_user', ...assigned(rider) });
            const d = await connect(tok.rider);
            const c = await connect(tok.customer);
            for (const o of [mine, notMine, offeredOnly, done, cancelled]) await ask(c, 'join-tracking', String(o._id));

            for (const [o, label] of [[notMine, "another rider's order"], [offeredOnly, 'an order only offered'], [done, 'a delivered order'], [cancelled, 'a cancelled order']]) {
                const r = await ping(d, o);
                assert.deepEqual([r.ok, r.reason], [false, 'not_assigned'], label);
            }
            await d.emit('update-location', { orderId: 'FOD-NOPE', lat: 22.7, lng: 75.8 });
            await silence(c, 'location-update', 300);
            const stored = await FoodOrder.findById(notMine._id).lean();
            assert.equal(stored.lastRiderLocation?.coordinates?.length ?? 0, 0, 'nothing stored for an order that is not theirs');
            assert.equal((await ping(d, mine)).ok, true);
        });

        test('with no orderId the rider’s only active order is used', async () => {
            const o = await mkOrder({ orderStatus: 'picked_up', ...assigned(rider) });
            const [d, c] = await Promise.all([connect(tok.rider), connect(tok.customer)]);
            await ask(c, 'join-tracking', String(o._id));
            assert.equal((await ask(d, 'update-location', { lat: 22.71, lng: 75.85 })).ok, true);
            await waitFor(c, 'location-update');
        });

        test('invalid positions are rejected and never stored or broadcast', async () => {
            const o = await mkOrder({ orderStatus: 'picked_up', ...assigned(rider) });
            const [d, c] = await Promise.all([connect(tok.rider), connect(tok.customer)]);
            await ask(c, 'join-tracking', String(o._id));
            for (const bad of [{ lat: 'x', lng: 1 }, { lat: 95, lng: 10 }, { lat: 22, lng: 200 }, { lat: 0, lng: 0 }, null, 'text', {}]) {
                const r = await ask(d, 'update-location', bad === null || typeof bad !== 'object' ? bad : { orderId: String(o._id), ...bad });
                assert.equal(r.ok, false, JSON.stringify(bad));
            }
            await silence(c, 'location-update', 300);
            await waitFor(d, 'location_rejected');
        });

        test('throttled: a burst delivers the first fix, not the rest; a later one gets through', async () => {
            const o = await mkOrder({ orderStatus: 'picked_up', ...assigned(rider) });
            const [d, c] = await Promise.all([connect(tok.rider), connect(tok.customer)]);
            await ask(c, 'join-tracking', String(o._id));
            const results = [];
            for (let i = 0; i < 6; i += 1) results.push(await ping(d, o, { lat: 22.7196 + i * 0.001 }));
            assert.equal(results.filter((r) => r.ok).length, 1);
            assert.ok(results.slice(1).every((r) => r.reason === 'throttled'));
            await waitFor(c, 'location-update');
            await new Promise((r) => setTimeout(r, 2100));
            assert.equal((await ping(d, o, { lat: 22.73 })).ok, true);
            await new Promise((r) => setTimeout(r, 200));
            assert.equal(count(c, 'location-update'), 2);
        });

        test('after the delivery completes the rider can no longer move the order', async () => {
            const o = await mkOrder({ orderStatus: 'reached_drop', ...assigned(rider), deliveryVerification: { dropOtp: { required: true, verified: true } } });
            const d = await connect(tok.rider);
            assert.equal((await ping(d, o)).ok, true);
            const res = await api('PATCH', `/food/delivery/orders/${o._id}/complete`, tok.rider, {});
            assert.equal(res.status, 200, res.text);
            await new Promise((r) => setTimeout(r, 2100));
            assert.deepEqual((await ping(d, o, { lat: 22.8 })).reason, 'not_assigned');
        });

        test('a rider who lets the order go stops hearing about it', async () => {
            const o = await mkOrder({ orderStatus: 'confirmed', ...assigned(rider), dispatch: { status: 'accepted', deliveryPartnerId: rider._id, offeredTo: [{ partnerId: rider._id, at: new Date(), action: 'offered' }] } });
            const d = await connect(tok.rider);
            assert.equal((await ask(d, 'join-tracking', String(o._id))).ok, true);
            const res = await api('PATCH', `/food/delivery/orders/${o._id}/reject`, tok.rider, { reason: 'flat tyre' });
            assert.equal(res.status, 200, res.text);
            await new Promise((r) => setTimeout(r, 400));
            events.publish(EVENTS.ORDER_STATUS_CHANGED, { orderMongoId: String(o._id), orderId: o.order_id, userId: String(customer._id), restaurantId: String(restaurant._id), from: 'confirmed', to: 'preparing' });
            await new Promise((r) => setTimeout(r, 300));
            assert.equal(d.log.filter((x) => x.ev === 'order_status_update' && x.payload.orderStatus === 'preparing').length, 0);
        });
    });

    // ================================================================================================ new order, payment, refund, support, admin
    describe('new order, payment, refund', () => {
        const razorpayOrder = (over = {}) => mkOrder({
            orderStatus: 'pending_payment', payment: { method: 'razorpay', status: 'created', amountDue: 299.5, razorpay: { orderId: 'rzp_order_1' } }, ...over,
        });

        test('payment confirmed: the restaurant gets new_order, the customer gets payment_confirmed, ordering is preserved, and push goes to the restaurant', async () => {
            const o = await razorpayOrder();
            const [r, c, a] = await Promise.all([connect(tok.restaurant), connect(tok.customer), connect(tok.admin)]);
            const seen = capture();
            const lifecycle = createOrderLifecycle({ gateway: gw });
            const res = await lifecycle.markPaid(o._id, { paymentId: 'pay_1', capturedPaise: 29_950, source: 'verify' });
            assert.equal(res.changed, true);

            const np = await waitFor(r, 'new_order');
            assert.equal(np.orderMongoId, String(o._id));
            assert.equal(np.orderId, o.order_id);
            await waitFor(r, 'play_notification_sound');
            await waitFor(a, 'admin_new_order');
            assert.equal((await waitFor(c, 'payment_confirmed')).amount, 299.5);
            await silence(r, 'payment_confirmed', 50);

            // the restaurant never sees the pending_payment -> created step as a status update, but the customer does
            await waitFor(c, 'order_status_update', (p) => p.orderStatus === 'created');
            assert.ok(!r.log.some((x) => x.ev === 'order_status_update' && x.payload.orderStatus === 'created'));

            await new Promise((x) => setTimeout(x, 100)); await events.idle(); await push.flush();
            seen.off();
            const types = seen.got.map((e) => e.type);
            assert.ok(types.indexOf(EVENTS.ORDER_STATUS_CHANGED) < types.indexOf(EVENTS.ORDER_PLACED), 'the status change was announced before the new order');
            // data-only on purpose: with a notification block Android shows it itself and the restaurant app cannot ring
            const msg = fcm.messages.find((m) => m.data?.title === 'New order received');
            assert.deepEqual([msg.notification, msg.data.ring], [undefined, '1']);
            assert.equal(msg.token, 'rest-web');
            assert.equal(msg.data.targetUrl, `/restaurant/orders/${o._id}`);
            assert.equal(await Notification.countDocuments({ recipientType: 'RESTAURANT', recipientId: restaurant._id }), 1);

            // a second verify (webhook racing the app) announces nothing more
            const before = seen.got.length;
            await lifecycle.markPaid(o._id, { paymentId: 'pay_1', capturedPaise: 29_950, source: 'webhook' });
            await events.idle();
            assert.equal(seen.got.length, before);
        });

        test('a refund announces refund_processed after it is recorded, and pushes the customer', async () => {
            const o = await mkOrder({ orderStatus: 'confirmed', payment: { method: 'razorpay', status: 'paid', amountDue: 0, razorpay: { orderId: 'rzp_order_9', paymentId: 'pay_9' } } });
            const c = await connect(tok.customer);
            const lifecycle = createOrderLifecycle({ gateway: gw });
            const res = await api('PATCH', `/food/restaurant/orders/${o._id}/status`, tok.restaurant, { orderStatus: 'cancelled_by_restaurant', note: 'out of stock' });
            assert.equal(res.status, 200, res.text);
            assert.ok(lifecycle);
            const p = await waitFor(c, 'refund_processed');
            assert.equal(p.orderMongoId, String(o._id));
            assert.ok(p.amount > 0);
            const stored = await FoodOrder.findById(o._id).lean();
            assert.equal(stored.payment.refund.status, 'processed');
            await events.idle(); await push.flush();
            const titles = fcm.messages.map((m) => m.notification?.title);
            assert.ok(titles.includes('Refund processed'), titles.join());
            assert.ok(titles.some((t) => /Order cancelled/.test(t)));
        });
    });

    describe('support and admin', () => {
        test('a new ticket reaches admins with the support section and bumps the right sidebar badge', async () => {
            const a = await connect(tok.admin);
            const ops = await connect(tok.orderAdmin); // may read orders, not support
            const r = await createSupportService().create({ role: 'RESTAURANT', userId: String(restaurant._id) }, { subject: 'Payout missing', description: 'My payout has not arrived yet.' });
            const p = await waitFor(a, 'support_ticket_created');
            assert.equal(p.ticketId, r.ticket.ticketId);
            assert.deepEqual((await waitFor(a, 'admin_badges_changed', (x) => x.keys.includes('userSupportTickets'))).keys, ['userSupportTickets']);
            await silence(ops, 'support_ticket_created');
        });

        test('an admin reply reaches the ticket owner by socket, push and inbox (and nobody else)', async () => {
            const { ticket } = await createSupportService().create({ role: 'DELIVERY_PARTNER', userId: String(rider._id) }, { subject: 'Wrong payout', description: 'The amount is lower than expected.' });
            const [d, other] = await Promise.all([connect(tok.rider), connect(tok.otherRider)]);
            const res = await api('PATCH', `/food/admin/delivery/support-tickets/${ticket._id}`, tok.admin, { adminResponse: 'We corrected your payout.' });
            assert.equal(res.status, 200, res.text);
            const p = await waitFor(d, 'support_reply');
            assert.equal(p.message, 'We corrected your payout.');
            await silence(other, 'support_reply');
            await events.idle(); await push.flush();
            const msg = fcm.messages.find((m) => m.notification?.title === 'Support replied');
            assert.equal(msg.token, 'rider-1');
            assert.equal(msg.notification.body, 'We corrected your payout.');
            assert.equal(await Notification.countDocuments({ recipientType: 'DELIVERY_PARTNER', recipientId: rider._id, category: 'support' }), 1);
        });

        test('the admin broadcast pushes ONLY the chosen audience, writes the inbox, and pings live sockets of that role', async () => {
            await Customer.updateOne({ _id: otherCustomer._id }, { $set: { fcmTokens: ['other-cust'] } });
            const [c, r, d] = await Promise.all([connect(tok.customer), connect(tok.restaurant), connect(tok.rider)]);
            const res = await api('POST', '/food/admin/notifications/broadcast', tok.admin, { title: 'Weekend sale', message: 'Half price on biryani', targetType: 'CUSTOMERS' });
            assert.equal(res.status, 201, res.text);
            assert.ok(res.body.data.broadcast.pushJobs >= 1);
            await waitFor(c, 'admin_notification', (p) => p.title === 'Weekend sale');
            await silence(r, 'admin_notification', 200);
            await silence(d, 'admin_notification', 100);
            await events.idle(); await push.flush();
            assert.deepEqual(fcm.messages.map((m) => m.token).sort(), ['cust-web', 'other-cust'], 'customers only: no restaurant or rider token');
            assert.equal(fcm.messages[0].data.category, 'broadcast');
            assert.equal(await Notification.countDocuments({ recipientType: 'USER', category: 'broadcast' }), 2);
            assert.equal(await Notification.countDocuments({ recipientType: 'RESTAURANT' }), 0);
        });

        test('a CUSTOM broadcast reaches exactly the named accounts', async () => {
            const [r, d] = await Promise.all([connect(tok.restaurant), connect(tok.rider)]);
            const res = await api('POST', '/food/admin/notifications/broadcast', tok.admin, { title: 'Just you', message: 'hello', targetType: 'CUSTOM', targets: [{ ownerType: 'RESTAURANT', ownerId: String(restaurant._id) }] });
            assert.equal(res.status, 201, res.text);
            await waitFor(r, 'admin_notification');
            await silence(d, 'admin_notification', 150);
            await events.idle(); await push.flush();
            assert.deepEqual(fcm.messages.map((m) => m.token), ['rest-web']);
        });

        test('a dead token reported by FCM is pruned from the account during a real push', async () => {
            fcm.plan = (token) => (token === 'rest-web' ? { ok: false, error: { code: 'messaging/registration-token-not-registered', message: 'gone' } } : { ok: true });
            const o = await mkOrder({ orderStatus: 'created' });
            events.publish(EVENTS.ORDER_PLACED, { orderMongoId: String(o._id), orderId: o.order_id, userId: String(customer._id), restaurantId: String(restaurant._id), total: 1 });
            await events.idle(); await push.flush();
            assert.deepEqual((await FoodRestaurant.findById(restaurant._id).lean()).fcmTokens, []);
        });

        test('admin sockets only get the sections they may read', async () => {
            const ops = await connect(tok.orderAdmin);
            const o = await mkOrder();
            events.publish(EVENTS.ORDER_PLACED, { orderMongoId: String(o._id), orderId: o.order_id, userId: String(customer._id), restaurantId: String(restaurant._id) });
            await waitFor(ops, 'admin_new_order');
            const rooms = (await waitFor(ops, 'realtime-ready')).rooms;
            assert.ok(rooms.includes('admin:orders') && !rooms.includes('admin:support'));
        });
    });

    // ================================================================================================ nothing is announced for a change that did not happen
    describe('announce only after the change is committed', () => {
        test('a transition that is refused, or a repeat, announces nothing; a real one announces exactly once with from/to', async () => {
            const o = await mkOrder({ orderStatus: 'created' });
            const seen = capture();
            await assert.rejects(transitionOrder(FoodOrder, { orderId: o._id, to: 'delivered', actor: { role: 'RESTAURANT', id: String(restaurant._id) } }), /cannot set/);
            await assert.rejects(transitionOrder(FoodOrder, { orderId: o._id, to: 'preparing', actor: { role: 'RESTAURANT', id: String(restaurant._id) } }), /cannot be moved|'created'/);
            await events.idle();
            assert.equal(seen.got.length, 0);

            const first = await transitionOrder(FoodOrder, { orderId: o._id, to: 'confirmed', actor: { role: 'RESTAURANT', id: String(restaurant._id) } });
            const again = await transitionOrder(FoodOrder, { orderId: o._id, to: 'confirmed', actor: { role: 'RESTAURANT', id: String(restaurant._id) } });
            await events.idle();
            seen.off();
            assert.equal(first.changed, true);
            assert.equal(again.changed, false);
            assert.equal(seen.got.length, 1);
            assert.deepEqual([seen.got[0].type, seen.got[0].payload.from, seen.got[0].payload.to], [EVENTS.ORDER_STATUS_CHANGED, 'created', 'confirmed']);
            // by the time the event exists, the database already shows the new status
            assert.equal((await FoodOrder.findById(o._id).lean()).orderStatus, 'confirmed');
        });

        test('two quick transitions are announced in the order they were committed', async () => {
            const o = await mkOrder({ orderStatus: 'created' });
            const seen = capture();
            const actor = { role: 'RESTAURANT', id: String(restaurant._id) };
            await transitionOrder(FoodOrder, { orderId: o._id, to: 'confirmed', actor });
            await transitionOrder(FoodOrder, { orderId: o._id, to: 'preparing', actor });
            await transitionOrder(FoodOrder, { orderId: o._id, to: 'ready_for_pickup', actor });
            await events.idle();
            seen.off();
            assert.deepEqual(seen.got.map((e) => e.payload.to), ['confirmed', 'preparing', 'ready_for_pickup']);
        });

        test('an event buffered inside a Mongo transaction that rolls back is never announced; one that commits is, after the commit', async () => {
            const o = await mkOrder({ orderStatus: 'created' });
            const seen = capture();

            const rolledBack = events.buffer();
            const s1 = await mongoose.startSession();
            await assert.rejects(s1.withTransaction(async () => {
                await FoodOrder.updateOne({ _id: o._id }, { $set: { orderStatus: 'confirmed' } }, { session: s1 });
                rolledBack.publish(EVENTS.ORDER_STATUS_CHANGED, { orderMongoId: String(o._id), to: 'confirmed' });
                throw new Error('crash before commit');
            }), /crash before commit/);
            await s1.endSession();
            rolledBack.discard();
            await events.idle();
            assert.equal(seen.got.length, 0);
            assert.equal((await FoodOrder.findById(o._id).lean()).orderStatus, 'created', 'the change really rolled back');

            const committed = events.buffer();
            const s2 = await mongoose.startSession();
            await s2.withTransaction(async () => {
                await FoodOrder.updateOne({ _id: o._id }, { $set: { orderStatus: 'confirmed' } }, { session: s2 });
                committed.publish(EVENTS.ORDER_STATUS_CHANGED, { orderMongoId: String(o._id), to: 'confirmed' });
            });
            await s2.endSession();
            await events.idle();
            assert.equal(seen.got.length, 0, 'nothing announced while only buffered');
            committed.flush();
            await events.idle();
            seen.off();
            assert.equal(seen.got.length, 1);
        });
    });

    describe('shutdown', () => {
        test('sockets get a notice and are disconnected (covered end to end in platform/__tests__/socketServer.test.js)', () => {
            assert.equal(typeof rt.close, 'function');
            assert.equal(rt.rt.adapterMode, 'memory', 'REDIS is not enabled in this process, so the in-process adapter is used');
            assert.ok(sockets);
        });
    });
});
