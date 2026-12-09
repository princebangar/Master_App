import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createEventBus, EVENTS } from '../events.js';
import { createSocketDispatcher } from '../dispatcher.js';
import { roomsForIdentity, tokenFromHandshake } from '../socketAuth.js';
import { rooms } from '../rooms.js';

const quiet = { error() {}, warn() {}, info() {}, debug() {} };

describe('event bus', () => {
    test('a subscriber sees events in the order they were published, one at a time, even when it is slow', async () => {
        const bus = createEventBus({ log: quiet });
        const seen = []; let running = 0; let overlap = false;
        bus.subscribe(async (e) => {
            running += 1; if (running > 1) overlap = true;
            await new Promise((r) => setTimeout(r, e.payload.n === 1 ? 30 : 1)); // the first one is the slowest
            seen.push(e.payload.n); running -= 1;
        });
        for (let n = 1; n <= 5; n += 1) bus.publish('x', { n });
        await bus.idle();
        assert.deepEqual(seen, [1, 2, 3, 4, 5]);
        assert.equal(overlap, false);
    });

    test('publish never throws and a failing subscriber does not stop the others', async () => {
        const errors = [];
        const bus = createEventBus({ log: { ...quiet, error: (m) => errors.push(m) } });
        const got = [];
        bus.subscribe(() => { throw new Error('boom'); });
        bus.subscribe((e) => { got.push(e.type); });
        assert.doesNotThrow(() => bus.publish('a'));
        bus.publish('b');
        await bus.idle();
        assert.deepEqual(got, ['a', 'b']);
        assert.equal(errors.length, 2);
    });

    test('publish does not wait for subscribers (the caller has already committed)', async () => {
        const bus = createEventBus({ log: quiet });
        let handled = false;
        bus.subscribe(() => { handled = true; });
        bus.publish('x');
        assert.equal(handled, false, 'handlers run after the publishing code yields');
        await bus.idle();
        assert.equal(handled, true);
    });

    test('a buffer announces nothing until flushed, and flush keeps the order', async () => {
        const bus = createEventBus({ log: quiet });
        const got = [];
        bus.subscribe((e) => { got.push(e.payload.n); });
        const buf = bus.buffer();
        buf.publish('x', { n: 1 }); buf.publish('x', { n: 2 });
        await bus.idle();
        assert.deepEqual(got, []);
        buf.flush();
        await bus.idle();
        assert.deepEqual(got, [1, 2]);
        buf.flush(); buf.publish('x', { n: 3 }); // spent: a second flush or a late publish does nothing
        await bus.idle();
        assert.deepEqual(got, [1, 2]);
    });

    test('a discarded buffer (rolled-back change) announces nothing, ever', async () => {
        const bus = createEventBus({ log: quiet });
        const got = [];
        bus.subscribe((e) => { got.push(e.type); });
        const buf = bus.buffer();
        buf.publish('order.status_changed', { n: 1 });
        buf.discard();
        buf.flush();
        await bus.idle();
        assert.deepEqual(got, []);
    });

    test('an unsubscribed handler hears nothing more', async () => {
        const bus = createEventBus({ log: quiet });
        const got = [];
        const off = bus.subscribe((e) => { got.push(e.type); });
        bus.publish('a'); off(); bus.publish('b');
        await bus.idle();
        assert.deepEqual(got, ['a']);
    });
});

describe('socket dispatcher: domain events -> the event names and rooms the apps use', () => {
    const run = async (type, payload) => {
        const bus = createEventBus({ log: quiet });
        const out = [];
        createSocketDispatcher({ bus, emit: (r, ev, p) => out.push({ rooms: r, ev, p }) });
        bus.publish(type, payload);
        await bus.idle();
        return out;
    };
    const order = { orderMongoId: 'o1', orderId: 'FOD-1', userId: 'u1', restaurantId: 'r1', riderId: 'd1', zoneId: 'z1' };

    test('new order: new_order + sound to the restaurant, admin_new_order to admins of that zone', async () => {
        const out = await run(EVENTS.ORDER_PLACED, { ...order, total: 300 });
        const names = out.map((x) => x.ev);
        assert.deepEqual(names.slice(0, 2), ['new_order', 'play_notification_sound']);
        assert.ok(names.includes('admin_new_order'));
        assert.deepEqual(out[0].rooms, [rooms.restaurant('r1')]);
        assert.ok(out.find((x) => x.ev === 'admin_new_order').rooms.includes(rooms.adminSectionZone('orders', 'z1')));
    });

    test('status change reaches customer, restaurant, assigned rider, the order room and admins in ONE emit', async () => {
        const out = await run(EVENTS.ORDER_STATUS_CHANGED, { ...order, from: 'confirmed', to: 'preparing' });
        const e = out.find((x) => x.ev === 'order_status_update');
        for (const r of [rooms.user('u1'), rooms.restaurant('r1'), rooms.rider('d1'), rooms.order('o1'), rooms.adminSection('orders')]) assert.ok(e.rooms.includes(r), r);
        assert.equal(e.p.orderStatus, 'preparing');
        assert.equal(e.p.orderId, 'FOD-1');
        assert.equal(e.p.orderMongoId, 'o1');
    });

    test('the step that merely confirms a payment is not shown to the restaurant', async () => {
        const out = await run(EVENTS.ORDER_STATUS_CHANGED, { ...order, from: 'pending_payment', to: 'created' });
        const e = out.find((x) => x.ev === 'order_status_update');
        assert.ok(!e.rooms.includes(rooms.restaurant('r1')));
        assert.ok(e.rooms.includes(rooms.user('u1')));
    });

    test('a cancellation also fires order_cancelled at the rider', async () => {
        const out = await run(EVENTS.ORDER_STATUS_CHANGED, { ...order, from: 'confirmed', to: 'cancelled_by_user' });
        assert.ok(out.some((x) => x.ev === 'order_cancelled' && x.rooms[0] === rooms.rider('d1')));
    });

    test('offers go to each rider; taken and expired clear the alert via order_claimed', async () => {
        const offer = await run(EVENTS.RIDER_OFFER, { ...order, riderIds: ['d1', 'd2'], total: 100 });
        assert.equal(offer.filter((x) => x.ev === 'new_order_available').length, 2);
        const taken = await run(EVENTS.RIDER_OFFER_TAKEN, { ...order, otherRiderIds: ['d2'] });
        assert.deepEqual(taken.map((x) => [x.ev, x.rooms[0]]), [['order_claimed', rooms.rider('d2')]]);
        const expired = await run(EVENTS.RIDER_OFFER_EXPIRED, { ...order, riderIds: ['d2'] });
        assert.deepEqual(expired.map((x) => x.ev), ['order_offer_expired', 'order_claimed']);
    });

    test('the handover code goes only to the customer room', async () => {
        const out = await run(EVENTS.ORDER_DROP_OTP, { ...order, otp: '1234' });
        assert.equal(out.length, 1);
        assert.deepEqual(out[0].rooms, [rooms.user('u1')]);
        assert.equal(out[0].ev, 'delivery_drop_otp');
    });

    test('rider location: customer tracking room (both id spellings) and the admin monitor', async () => {
        const out = await run(EVENTS.RIDER_LOCATION, { ...order, lat: 22.7, lng: 75.8, heading: 90, timestamp: 1 });
        const byRoom = Object.fromEntries(out.map((x) => [x.rooms[0], x]));
        assert.equal(byRoom[rooms.order('o1')].p.orderId, 'o1');
        assert.equal(byRoom[rooms.orderAlias('FOD-1')].p.orderId, 'FOD-1');
        assert.equal(byRoom[rooms.adminSection('orders')].ev, 'rider_location_update');
        assert.equal(byRoom[rooms.order('o1')].ev, 'location-update');
    });

    test('payment, refund, support and broadcast events', async () => {
        assert.equal((await run(EVENTS.PAYMENT_CONFIRMED, { ...order, amount: 5 }))[0].ev, 'payment_confirmed');
        assert.equal((await run(EVENTS.REFUND_PROCESSED, { ...order, amount: 5 }))[0].ev, 'refund_processed');
        const t = await run(EVENTS.SUPPORT_TICKET_CREATED, { ticketId: 'T', ownerType: 'USER' });
        assert.deepEqual(t.map((x) => x.ev), ['support_ticket_created', 'admin_badges_changed']);
        assert.deepEqual(t[1].p.keys, ['userSupportTickets']);
        const reply = await run(EVENTS.SUPPORT_REPLY, { ticketId: 'T', ownerType: 'RESTAURANT', ownerId: 'r1', message: 'hi' });
        assert.deepEqual(reply[0].rooms, [rooms.restaurant('r1')]);
        const all = await run(EVENTS.BROADCAST_SENT, { title: 'a', message: 'b', targetType: 'RESTAURANTS' });
        assert.deepEqual(all[0].rooms, [rooms.role('RESTAURANT')]);
        const custom = await run(EVENTS.BROADCAST_SENT, { title: 'a', message: 'b', targetType: 'CUSTOM', recipients: [{ type: 'USER', id: 'u9' }] });
        assert.deepEqual(custom[0].rooms, [rooms.user('u9')]);
    });

    test('services support ticket: the owner (customer or worker) and the services admins hear it; a worker connects to its own room', async () => {
        const m = { id: 'm1', by: 'customer', text: 'hi', attachments: [] };
        const a = await run(EVENTS.SV_SUPPORT_TICKET, { kind: 'message', ownerType: 'USER', ownerId: 'u1', ticket: { id: 't1' }, message: m });
        assert.deepEqual(a[0].rooms, [rooms.user('u1'), rooms.adminSection('sv_support')]);
        assert.equal(a[0].ev, 'sv_support:ticket'); assert.equal(a[1].ev, 'admin_badges_changed');
        const w = await run(EVENTS.SV_SUPPORT_TICKET, { kind: 'message', ownerType: 'WORKER', ownerId: 'w1', ticket: { id: 't1' }, message: { ...m, by: 'admin' } });
        assert.deepEqual(w[0].rooms, [rooms.worker('w1'), rooms.adminSection('sv_support')]);
        assert.equal(w.length, 1, 'an admin reply does not raise the admin badge');
        assert.deepEqual(roomsForIdentity({ role: 'WORKER', userId: 'w1' }), ['worker:w1', 'role:WORKER']);
    });
});

describe('rooms and token extraction', () => {
    test('rooms come from the verified identity', () => {
        assert.deepEqual(roomsForIdentity({ role: 'USER', userId: 'a' }), ['user:a', 'role:USER']);
        assert.deepEqual(roomsForIdentity({ role: 'RESTAURANT', userId: 'a' }), ['restaurant:a', 'role:RESTAURANT']);
        assert.deepEqual(roomsForIdentity({ role: 'DELIVERY_PARTNER', userId: 'a' }), ['rider:a', 'role:DELIVERY_PARTNER']);
    });

    test('admins get only the sections they may read, and a zone-limited sub-admin only their zones', () => {
        const sub = roomsForIdentity({ role: 'ADMIN', userId: 'a', admin: { adminLevel: 'subadmin', permissions: ['orders.read'], zoneIds: ['z1', 'z2'], isSuper: false } });
        assert.ok(sub.includes('admin:orders:zone:z1') && sub.includes('admin:orders:zone:z2'));
        assert.ok(!sub.includes('admin:orders') && !sub.includes('admin:support'));
        const sup = roomsForIdentity({ role: 'SUPER_ADMIN', userId: 'a', admin: { adminLevel: 'platform_superadmin', permissions: [], zoneIds: [], isSuper: true } });
        assert.ok(sup.includes('admin') && sup.includes('admin:orders') && sup.includes('admin:support'));
    });

    test('the token is read from auth.token, ?token= or an Authorization header', () => {
        assert.equal(tokenFromHandshake({ auth: { token: 'a' } }), 'a');
        assert.equal(tokenFromHandshake({ auth: {}, query: { token: 'b' } }), 'b');
        assert.equal(tokenFromHandshake({ headers: { authorization: 'Bearer c' } }), 'c');
        assert.equal(tokenFromHandshake({ auth: { token: 'Bearer d' } }), 'd');
        assert.equal(tokenFromHandshake({ auth: { token: 42 } }), '');
        assert.equal(tokenFromHandshake({}), '');
    });
});
