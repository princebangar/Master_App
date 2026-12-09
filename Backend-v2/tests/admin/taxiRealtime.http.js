import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { io as ioc } from 'socket.io-client';
import { startAdminApp } from '../helpers/adminHarness.js';
import { createRideEngine } from '../../src/verticals/taxi/domains/rides/rides.mounts.js';
import { createTaxiRealtime } from '../../src/verticals/taxi/domains/realtime/taxi.sockets.js';
import { TaxiRide, TaxiRideOffer, TaxiCancellationDue } from '../../src/verticals/taxi/domains/rides/ride.model.js';
import { TaxiDriver } from '../../src/verticals/taxi/domains/people/drivers/driver.model.js';
import { Notification } from '../../src/core/notifications/inbox.js';
import { createPushService, pushTokens, PushOutbox } from '../../src/core/notifications/push.js';
import { setPushPreferences } from '../../src/core/notifications/preferences.js';
import { registerFoodNotificationPrefs } from '../../src/verticals/food/domains/admin/notificationPrefs.js';
import { FoodDeliveryPartner } from '../../src/verticals/food/domains/delivery/deliveryPartner.model.js';
import { signAccessToken } from '../../src/core/auth/token.js';
import { makeClock, stubDistance, makeSettings, makeWorld, makePassenger, makeDriver, PICKUP, DROP, at } from '../helpers/taxiRideFixtures.js';

const quiet = { error() {}, warn() {}, info() {}, debug() {} };
const WAIT = 4000;
const SEC = 1000;

describe('taxi realtime: sockets, ride rooms, location stream, presence, push (real app, real sockets, real replica set, fake clock)', () => {
    let app; let engine; let realtime; let world; let url;
    const clock = makeClock(); const settings = makeSettings();
    const open = [];
    let fcm; let pushService; let currentPush;

    before(async () => {
        engine = createRideEngine({ now: clock.now, distance: stubDistance(), settings, sweepEveryMs: 3_600_000 });
        fcm = { configured: true, messages: [], sendEach: async (messages) => { fcm.messages.push(...messages); return messages.map(() => ({ ok: true })); } };
        pushService = createPushService({ transport: fcm, registry: pushTokens, log: quiet });
        currentPush = pushService;
        realtime = createTaxiRealtime({ engine, now: clock.now, push: () => currentPush, log: quiet, graceMs: 60 * SEC });
        realtime.startNotifications();
        app = await startAdminApp({ taxi: { engine, realtime }, sockets: true });
        url = app.origin;
        await Promise.all([TaxiRide.init(), TaxiRideOffer.init(), TaxiCancellationDue.init(), TaxiDriver.init(), Notification.init(), PushOutbox.init()]);
    }, { timeout: 180000 });

    after(async () => {
        open.splice(0).forEach((s) => s.close());
        realtime?.stop();
        await app?.stop();
    });

    beforeEach(async () => {
        open.splice(0).forEach((s) => s.close());
        await app.db.clear();
        clock.t = makeClock().t;
        Object.assign(settings.cfg, { dispatchMode: 'one_by_one', searchRadiusKm: 5, driverAcceptSeconds: 10, maxSearchSeconds: 300 });
        realtime.presence.clear();
        fcm.messages.length = 0;
        currentPush = pushService;
        world = await makeWorld();
    });

    // ------------------------------------------------------------------------------------------------ helpers
    const connect = (token, { expectFail = false } = {}) => new Promise((resolve, reject) => {
        const s = ioc(url, { auth: token === undefined ? {} : { token }, transports: ['websocket'], reconnection: false, forceNew: true });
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
    const quietFor = async (s, ev, ms = 300) => { await new Promise((r) => setTimeout(r, ms)); return s.log.filter((x) => x.ev === ev); };
    const ask = (s, ev, ...args) => new Promise((resolve) => s.emit(ev, ...args, resolve));
    const count = (s, ev) => s.log.filter((x) => x.ev === ev).length;
    const until = async (fn, ms = WAIT) => { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('condition not met in time'); await new Promise((r) => setTimeout(r, 25)); } };
    const rides = (method, path, token, body, headers) => app.call(method, `/taxi/rides${path}`, { token, body, headers });
    const book = async (p, over = {}) => { const r = await rides('POST', '', p.token, { pickup: PICKUP, drop: DROP, vehicleTypeId: String(world.sedan._id), paymentMethod: 'Cash', pickupAddress: 'Vijay Nagar', dropAddress: 'Palasia', ...over }); assert.equal(r.status, 201, r.text); return r.body.data.ride; };
    const ride = (id) => TaxiRide.findById(id).lean();
    const taxiAdmin = (permissions) => app.makeAdmin(permissions ? { adminLevel: 'subadmin', permissions } : { adminLevel: 'taxi_superadmin' });
    /** passenger + driver sockets, a booked and accepted ride. */
    const matched = async ({ north = 300 } = {}) => {
        const p = await makePassenger(); const d = await makeDriver({ world, clock, north });
        const ps = await connect(p.token); const ds = await connect(d.token);
        const r = await book(p);
        await waitFor(ds, 'rideRequest', (x) => x.rideId === r.id);
        const ack = await ask(ds, 'acceptRide', { rideId: r.id });
        assert.equal(ack.ok, true, JSON.stringify(ack));
        await waitFor(ps, 'rideAccepted');
        return { p, d, ps, ds, r };
    };

    // =============================================================================================== handshake
    describe('connecting', () => {
        test('no token and a garbage token are refused; a suspended driver and a deactivated passenger too; a pending driver may connect', async () => {
            assert.match((await connect(undefined, { expectFail: true })).message, /unauthorized/);
            assert.match((await connect('nope', { expectFail: true })).message, /unauthorized/);
            const d = await makeDriver({ world, clock });
            await TaxiDriver.updateOne({ _id: d.id }, { $set: { status: 'suspended' } });
            assert.match((await connect(d.token, { expectFail: true })).message, /forbidden/);
            const p = await makePassenger();
            await (await import('../../src/core/customers/customer.model.js')).Customer.updateOne({ _id: p.id }, { $set: { isActive: false } });
            assert.match((await connect(p.token, { expectFail: true })).message, /unauthorized/);
            const pending = await makeDriver({ world, clock, over: { status: 'pending', approve: false } });
            const s = await connect(pending.token);
            assert.ok(s.connected);
        });
        test('each role lands in its own personal rooms; a taxi admin joins the live feed, a food admin does not', async () => {
            const d = await makeDriver({ world, clock }); const p = await makePassenger();
            const ds = await connect(d.token); const ps = await connect(p.token);
            assert.deepEqual((await waitFor(ds, 'realtime-ready')).rooms.sort(), [`driver:${d.id}`, 'role:DRIVER'].sort());
            assert.deepEqual((await waitFor(ps, 'realtime-ready')).rooms.sort(), [`user:${p.id}`, 'role:USER'].sort());
            const ta = await taxiAdmin(['taxi_rides.read']); const fa = await app.makeAdmin({ adminLevel: 'food_superadmin' });
            const tas = await connect(ta.token); const fas = await connect(fa.token);
            const ids = (await app.rt.rt.io.in('taxi-admin:rides').fetchSockets()).map((x) => x.id);
            assert.ok(ids.includes(tas.id)); assert.ok(!ids.includes(fas.id));
        });
    });

    // =============================================================================================== ride rooms
    describe('ride room authorization', () => {
        test('own passenger, assigned driver and a taxi_rides admin join; everyone else gets the same refusal', async () => {
            const { p, d, ps, ds, r } = await matched();
            const otherP = await makePassenger(); const otherD = await makeDriver({ world, clock, north: 900 });
            const ra = await app.makeAdmin({ adminLevel: 'subadmin', permissions: ['taxi_rides.read'] });
            const noRides = await app.makeAdmin({ adminLevel: 'subadmin', permissions: ['taxi_pricing.read'] });
            const foodRider = await FoodDeliveryPartner.create({ phone: '9877000999', name: 'Food Rider', status: 'approved', isOnline: true });
            const sockets = {
                otherP: await connect(otherP.token), otherD: await connect(otherD.token), admin: await connect(ra.token), noRides: await connect(noRides.token),
                foodRider: await connect(signAccessToken({ userId: String(foodRider._id), role: 'DELIVERY_PARTNER' })),
            };
            for (const s of [ps, ds, sockets.admin]) assert.equal((await ask(s, 'ride:join', { rideId: r.id })).ok, true);
            for (const [name, s] of Object.entries(sockets)) {
                if (name === 'admin') continue;
                const ack = await ask(s, 'ride:join', { rideId: r.id });
                assert.deepEqual(ack, { ok: false }, name);
                assert.equal(count(s, 'ride:state'), 0, `${name} must not get the ride state`);
            }
            // a ride that does not exist and a malformed id look exactly like another person's ride
            const ghost = await ask(sockets.otherP, 'ride:join', { rideId: '665f1f77bcf86cd799439011' });
            const bad = await ask(sockets.otherP, 'ride:join', { rideId: 'not-an-id' });
            const object = await ask(sockets.otherP, 'ride:join', { rideId: { $ne: null } });
            assert.deepEqual([ghost, bad, object], [{ ok: false }, { ok: false }, { ok: false }]);
            // and a refused client never receives the driver's position
            await ask(ds, 'locationUpdate', { coordinates: at(120) });
            await waitFor(ps, 'ride:driver-location:updated');
            for (const name of ['otherP', 'otherD', 'noRides', 'foodRider']) assert.equal(count(sockets[name], 'ride:driver-location:updated'), 0, name);
        });
        test('a driver who cancels leaves the ride room and stops hearing about it', async () => {
            const { p, d, ps, ds, r } = await matched();
            assert.equal((await ask(ds, 'ride:join', { rideId: r.id })).ok, true);
            const out = await rides('PATCH', `/${r.id}/cancel`, d.token, { reason: 'flat tyre' });
            assert.equal(out.status, 200, out.text);
            await waitFor(ps, 'rideSearchUpdate', (x) => x.phase === 'reopened');
            assert.deepEqual(await ask(ds, 'ride:join', { rideId: r.id }), { ok: false });
            await ask(ds, 'locationUpdate', { coordinates: at(50) });
            assert.equal((await rides('GET', `/${r.id}`, d.token)).status, 403);
            void p;
        });
    });

    // =============================================================================================== the trip PIN
    describe('the trip PIN', () => {
        test('only the passenger ever gets it: every frame to the driver and to an admin is checked', async () => {
            const { p, d, ps, ds, r } = await matched();
            const ra = await taxiAdmin(['taxi_rides.read']); const as = await connect(ra.token);
            await ask(as, 'ride:join', { rideId: r.id }); await ask(ds, 'ride:join', { rideId: r.id });
            const pin = (await ride(r.id)).otp;
            assert.match(pin, /^\d{4}$/);
            await TaxiDriver.updateOne({ _id: d.id }, { $set: { location: { type: 'Point', coordinates: PICKUP } } });
            assert.equal((await ask(ds, 'ride:status:update', { rideId: r.id, status: 'arriving' })).ok, true);
            assert.deepEqual((await ask(ds, 'ride:status:update', { rideId: r.id, status: 'started', otp: '0000' })).ok, false);
            assert.equal((await ask(ds, 'ride:status:update', { rideId: r.id, status: 'started', otp: pin })).ok, true);
            clock.advance(2000);
            await ask(ds, 'locationUpdate', { coordinates: at(500) });
            assert.equal((await ask(ds, 'ride:status:update', { rideId: r.id, status: 'completed' })).ok, true);
            await waitFor(ps, 'ride:status:updated', (x) => x.liveStatus === 'completed');
            await waitFor(as, 'ride:status:updated', (x) => x.liveStatus === 'completed');

            const accepted = await waitFor(ps, 'rideAccepted');
            assert.equal(accepted.otp, pin, 'the passenger sees the PIN while the driver is on the way');
            for (const [name, s] of [['driver', ds], ['admin', as]]) {
                assert.ok(s.log.length > 3, `${name} received frames`);
                for (const { ev, payload } of s.log) {
                    const text = JSON.stringify(payload ?? null);
                    assert.ok(!/"otp"\s*:/.test(text), `${name} frame ${ev} carries an otp key`);
                    assert.ok(!text.includes(`"${pin}"`), `${name} frame ${ev} carries the PIN value`);
                }
            }
            void p;
        });
    });

    // =============================================================================================== offers and the accept race
    describe('offers', () => {
        test('the nearest eligible driver is asked first, without the passenger phone; offline drivers are not asked', async () => {
            const p = await makePassenger();
            const near = await makeDriver({ world, clock, north: 200 }); const far = await makeDriver({ world, clock, north: 900 });
            const offline = await makeDriver({ world, clock, north: 100, over: { isOnline: false } });
            const [ps, ns, fs, os] = await Promise.all([connect(p.token), connect(near.token), connect(far.token), connect(offline.token)]);
            const r = await book(p);
            const offer = await waitFor(ns, 'rideRequest', (x) => x.rideId === r.id);
            assert.equal(offer.type, 'ride'); assert.ok(offer.fare > 0); assert.ok(offer.expiresAt);
            const text = JSON.stringify(offer);
            assert.ok(!text.includes(p.user.phone) && !/"user"|"phone"|"otp"/.test(text), 'no passenger identity before accept');
            const update = await waitFor(ps, 'rideSearchUpdate', (x) => x.phase === 'offered');
            assert.equal(update.driversNotified, 1);
            assert.equal((await quietFor(fs, 'rideRequest')).length, 0, 'one-by-one: the second driver waits');
            assert.equal((await quietFor(os, 'rideRequest')).length, 0);
        });
        test('three sockets accept at the same moment: exactly one wins and the others are told it was taken', async () => {
            settings.cfg.dispatchMode = 'broadcast';
            const p = await makePassenger();
            const ds = await Promise.all([300, 400, 500].map((north) => makeDriver({ world, clock, north })));
            const socks = await Promise.all(ds.map((d) => connect(d.token)));
            const ps = await connect(p.token);
            const r = await book(p);
            await Promise.all(socks.map((s) => waitFor(s, 'rideRequest', (x) => x.rideId === r.id)));
            const acks = await Promise.all(socks.map((s) => ask(s, 'acceptRide', { rideId: r.id })));
            assert.equal(acks.filter((a) => a.ok).length, 1, JSON.stringify(acks));
            assert.ok(acks.filter((a) => !a.ok).every((a) => a.status === 409));
            const winner = ds[acks.findIndex((a) => a.ok)];
            assert.equal(String((await ride(r.id)).driverId), winner.id);
            await waitFor(ps, 'rideAccepted');
            for (let i = 0; i < socks.length; i += 1) if (!acks[i].ok) await waitFor(socks[i], 'rideRequestClosed', (x) => x.rideId === r.id && x.reason === 'taken');
            assert.equal(count(ps, 'rideAccepted'), 1);
            // the REST twin answers the same way for a latecomer
            const late = await rides('POST', `/${r.id}/accept`, ds[acks.findIndex((a) => !a.ok)].token);
            assert.equal(late.status, 409);
        });
        test('a pending driver, a passenger and a food rider cannot accept over a socket', async () => {
            const p = await makePassenger(); const pending = await makeDriver({ world, clock, over: { status: 'pending', approve: false } });
            const near = await makeDriver({ world, clock, north: 100 });
            const [ps, pds, ns] = await Promise.all([connect(p.token), connect(pending.token), connect(near.token)]);
            const r = await book(p);
            await waitFor(ns, 'rideRequest', (x) => x.rideId === r.id);
            assert.deepEqual(await ask(pds, 'acceptRide', { rideId: r.id }), { ok: false });
            assert.deepEqual(await ask(ps, 'acceptRide', { rideId: r.id }), { ok: false });
            assert.equal((await ride(r.id)).driverId, null);
        });
        test('a driver who disconnects with an offer pending does not block the sweep: the offer expires', async () => {
            const p = await makePassenger(); const d = await makeDriver({ world, clock, north: 100 });
            const ds = await connect(d.token);
            const r = await book(p);
            await waitFor(ds, 'rideRequest', (x) => x.rideId === r.id);
            ds.close();
            clock.advance(15 * SEC);
            await engine.dispatch.sweep();
            const offers = await TaxiRideOffer.find({ rideId: r.id }).lean();
            assert.equal(offers.find((o) => o.round === 1).status, 'expired');
            assert.equal((await ride(r.id)).liveStatus, 'searching');
        });
    });

    // =============================================================================================== location
    describe('location stream', () => {
        test('bad coordinates, a future timestamp and a stale timestamp are rejected and never stored', async () => {
            const d = await makeDriver({ world, clock }); const ds = await connect(d.token);
            const before = (await TaxiDriver.findById(d.id).lean()).location.coordinates;
            for (const [bad, reason] of [
                [{ coordinates: [75.8, 95] }, 'invalid_coordinates'], [{ coordinates: [0, 0] }, 'invalid_coordinates'], [{ coordinates: ['x', 'y'] }, 'invalid_coordinates'], [{ coordinates: [200, 10] }, 'invalid_coordinates'],
                [{ coordinates: [75.8, 22.7], timestamp: clock.now() + 60 * SEC }, 'future_timestamp'], [{ coordinates: [75.8, 22.7], timestamp: clock.now() - 120 * SEC }, 'stale'], [{ coordinates: [75.8, 22.7], timestamp: 'garbage' }, 'invalid_timestamp'],
            ]) {
                const ack = await ask(ds, 'locationUpdate', bad);
                assert.deepEqual([ack.ok, ack.reason], [false, reason], JSON.stringify(bad));
                clock.advance(1100);
            }
            assert.deepEqual((await TaxiDriver.findById(d.id).lean()).location.coordinates, before);
        });
        test('pings are throttled per driver, and the database is written at most every few seconds', async () => {
            const d = await makeDriver({ world, clock, north: 0 }); const ds = await connect(d.token);
            const stored = async () => (await TaxiDriver.findById(d.id).lean()).location.coordinates[1];
            clock.advance(1100); // the fixture driver was "seen" a moment ago: the engine allows one database write per second
            const a = await ask(ds, 'locationUpdate', { coordinates: at(100) });
            assert.deepEqual([a.ok, a.persisted], [true, true]);
            const b = await ask(ds, 'locationUpdate', { coordinates: at(130) });
            assert.deepEqual([b.ok, b.reason], [false, 'throttled'], 'a second ping inside a second is dropped');
            clock.advance(1100);
            const c = await ask(ds, 'locationUpdate', { coordinates: at(160) });
            assert.deepEqual([c.ok, c.persisted], [true, false], 'accepted for forwarding, not written yet');
            assert.ok(Math.abs((await stored()) - at(100)[1]) < 1e-9);
            clock.advance(5000);
            const e = await ask(ds, 'locationUpdate', { coordinates: at(200) });
            assert.deepEqual([e.ok, e.persisted], [true, true]);
            assert.ok(Math.abs((await stored()) - at(200)[1]) < 1e-9);
            assert.equal(count(ds, 'location_rejected'), 0, 'throttling is silent');
        });
        test('the position is forwarded only while the driver is on a ride, only to that ride, heading only when sent', async () => {
            const p = await makePassenger(); const d = await makeDriver({ world, clock, north: 300 });
            const [ps, ds] = await Promise.all([connect(p.token), connect(d.token)]);
            const other = await makePassenger(); const os = await connect(other.token);
            await ask(ds, 'locationUpdate', { coordinates: at(250) });
            assert.equal((await quietFor(ps, 'ride:driver-location:updated')).length, 0, 'no ride yet: nothing to forward');
            const r = await book(p);
            await waitFor(ds, 'rideRequest', (x) => x.rideId === r.id);
            assert.equal((await ask(ds, 'acceptRide', { rideId: r.id })).ok, true);
            await waitFor(ps, 'rideAccepted');
            clock.advance(1100);
            assert.equal((await ask(ds, 'locationUpdate', { coordinates: at(220) })).ok, true);
            const first = await waitFor(ps, 'ride:driver-location:updated');
            assert.deepEqual(Object.keys(first).sort(), ['at', 'coordinates', 'rideId']);
            clock.advance(1100);
            await ask(ds, 'ride:driver-location:update', { rideId: r.id, coordinates: at(180), heading: 90 });
            const second = await waitFor(ps, 'ride:driver-location:updated', (x) => x.heading === 90);
            assert.deepEqual(second.coordinates, at(180));
            clock.advance(6000);
            await ask(ds, 'locationUpdate', { coordinates: at(120) }); // a persisted ping goes through the engine event
            await until(() => ps.log.filter((x) => x.ev === 'ride:driver-location:updated').length >= 3);
            assert.equal(count(os, 'ride:driver-location:updated'), 0);
            // another driver's ride id in the location event is refused
            const d2 = await makeDriver({ world, clock, north: 700 }); const d2s = await connect(d2.token);
            const refused = await ask(d2s, 'ride:driver-location:update', { rideId: r.id, coordinates: at(90) });
            assert.deepEqual([refused.ok, refused.reason], [false, 'not_your_ride']);
        });
    });

    // =============================================================================================== reconnect + presence
    describe('reconnecting and presence', () => {
        test('a passenger and a driver who reconnect are put back in the ride and sent its state; the driver also gets offers still open', async () => {
            const { p, d, ps, ds, r } = await matched();
            ps.close(); ds.close();
            const ps2 = await connect(p.token); const ds2 = await connect(d.token);
            const mine = await waitFor(ps2, 'ride:state', (x) => x.rideId === r.id);
            assert.equal(mine.liveStatus, 'accepted'); assert.equal(mine.driver.name, d.driver.name);
            const theirs = await waitFor(ds2, 'ride:state', (x) => x.rideId === r.id);
            assert.equal(theirs.user.name, p.user.name);
            await waitFor(ds2, 'resync_complete');
            // back in the room: the position reaches the passenger again
            clock.advance(1100);
            await ask(ds2, 'locationUpdate', { coordinates: at(80) });
            await waitFor(ps2, 'ride:driver-location:updated');
            // a second ride's open offer is re-sent on reconnect
            const p2 = await makePassenger(); const d3 = await makeDriver({ world, clock, north: 200 });
            const r2 = await book(p2);
            const s3 = await connect(d3.token);
            const offer = await waitFor(s3, 'rideRequest', (x) => x.rideId === r2.id);
            assert.equal(offer.rideId, r2.id);
        });
        test('a driver gone longer than the grace goes offline; one back within it stays; one on a ride stays and the ride is told once', async () => {
            const idle = await makeDriver({ world, clock, north: 100 }); const quick = await makeDriver({ world, clock, north: 200 });
            const s1 = await connect(idle.token); const s2 = await connect(quick.token);
            s1.close(); s2.close();
            await until(() => realtime.presence.get(idle.id)?.sockets === 0 && realtime.presence.get(quick.id)?.sockets === 0);
            clock.advance(30 * SEC);
            assert.deepEqual(await realtime.sweepPresence(), { offline: 0, flagged: 0 }, 'inside the grace nothing happens');
            const back = await connect(quick.token); void back;
            clock.advance(40 * SEC);
            assert.deepEqual(await realtime.sweepPresence(), { offline: 1, flagged: 0 });
            assert.equal((await TaxiDriver.findById(idle.id).lean()).isOnline, false);
            assert.equal((await TaxiDriver.findById(quick.id).lean()).isOnline, true);

            const { p, d, ps, ds, r } = await matched({ north: 150 });
            ds.close();
            await until(() => realtime.presence.get(d.id)?.sockets === 0);
            clock.advance(61 * SEC);
            assert.deepEqual(await realtime.sweepPresence(), { offline: 0, flagged: 1 });
            const flag = await waitFor(ps, 'ride:driver-connection', (x) => x.connected === false);
            assert.equal(flag.rideId, r.id);
            assert.deepEqual(await realtime.sweepPresence(), { offline: 0, flagged: 0 }, 'flagged once');
            assert.equal((await TaxiDriver.findById(d.id).lean()).isOnline, true, 'on a ride: kept');
            const ds2 = await connect(d.token);
            await waitFor(ps, 'ride:driver-connection', (x) => x.connected === true);
            void p; void ds2;
        });
    });

    // =============================================================================================== push + inbox
    describe('push and inbox', () => {
        const inbox = (type, id, title) => Notification.find({ recipientType: type, recipientId: id, ...(title ? { title } : {}) }).lean();
        test('the whole trip produces taxi-worded inbox rows and pushes, once each, for the right person', async () => {
            const p = await makePassenger(); const d = await makeDriver({ world, clock, north: 200, over: { fcmTokenMobile: 'drv-device' } });
            await (await import('../../src/core/customers/customer.model.js')).Customer.updateOne({ _id: p.id }, { $set: { fcmTokens: ['pass-device'] } });
            const ds = await connect(d.token);
            const r = await book(p);
            await waitFor(ds, 'rideRequest', (x) => x.rideId === r.id);
            await until(async () => (await inbox('DRIVER', d.driver._id, 'New ride request')).length === 1);
            assert.equal((await ask(ds, 'acceptRide', { rideId: r.id })).ok, true);
            await until(async () => (await inbox('USER', p.user._id, 'Driver on the way')).length === 1);
            await TaxiDriver.updateOne({ _id: d.id }, { $set: { location: { type: 'Point', coordinates: PICKUP } } });
            await ask(ds, 'ride:status:update', { rideId: r.id, status: 'arriving' });
            await until(async () => (await inbox('USER', p.user._id, 'Your driver has arrived')).length === 1);
            await ask(ds, 'ride:status:update', { rideId: r.id, status: 'started', otp: (await ride(r.id)).otp });
            await until(async () => (await inbox('USER', p.user._id, 'Trip started')).length === 1);
            clock.advance(2000);
            await ask(ds, 'ride:status:update', { rideId: r.id, status: 'completed' });
            await until(async () => (await inbox('USER', p.user._id, 'Ride completed')).length === 1 && (await inbox('DRIVER', d.driver._id, 'Trip completed')).length === 1);
            await pushService.flush(); await pushService.drain();
            // The driver's offer is a DATA-ONLY push (no notification block: the driver app's own service rings and opens it full screen), so it is
            // recognised by its type; every other push carries its title.
            const titles = fcm.messages.map((m) => `${m.data.role}:${m.notification ? m.notification.title : `(data-only ${m.data.type})`}`);
            assert.ok(titles.includes('DRIVER:(data-only ride_request)') && titles.includes('USER:Ride completed'), titles.join(' | '));
            assert.ok(fcm.messages.every((m) => !/order/i.test(m.notification?.title || '')), 'taxi words, not food words');
            // the same event published again changes nothing: the dedupe key holds
            const replay = (await ride(r.id));
            engine.events.emit('ride.completed', { rideId: r.id, userId: p.id, driverId: d.id, fare: replay.fare, ride: replay });
            engine.events.emit('ride.accepted', { rideId: r.id, userId: p.id, driverId: d.id, ride: replay });
            await new Promise((res) => setTimeout(res, 300));
            assert.equal((await inbox('USER', p.user._id, 'Ride completed')).length, 1);
            assert.equal((await inbox('USER', p.user._id, 'Driver on the way')).length, 1);
        });
        test('a passenger cancel tells the driver; no driver available tells the passenger', async () => {
            const p = await makePassenger(); const d = await makeDriver({ world, clock, north: 200 });
            const ds = await connect(d.token);
            const r = await book(p);
            await waitFor(ds, 'rideRequest', (x) => x.rideId === r.id);
            await ask(ds, 'acceptRide', { rideId: r.id });
            assert.equal((await rides('PATCH', `/${r.id}/cancel`, p.token, { reason: 'changed my mind' })).status, 200);
            await until(async () => (await inbox('DRIVER', d.driver._id, 'Ride cancelled')).length === 1);
            await waitFor(ds, 'rideCancelled', (x) => x.rideId === r.id && x.by === 'user');
            const p2 = await makePassenger();
            await TaxiDriver.updateMany({}, { $set: { isOnline: false } });
            const r2 = await book(p2);
            clock.advance(10 * 60 * SEC);
            await engine.dispatch.sweep();
            assert.equal((await ride(r2.id)).status, 'cancelled');
            await until(async () => (await inbox('USER', p2.user._id, 'No driver available')).length === 1);
            assert.equal((await inbox('USER', p2.user._id, 'Ride cancelled')).length, 0, 'the system "no driver" cancel is not announced twice');
        });
        test('a push that fails never fails the ride, and the sockets still carry the news', async () => {
            currentPush = { deliver: async () => { throw new Error('FCM is down'); } };
            const { ps, r, ds } = await matched();
            assert.equal((await ride(r.id)).liveStatus, 'accepted');
            assert.equal((await ask(ds, 'ride:status:update', { rideId: r.id, status: 'started', otp: (await ride(r.id)).otp })).ok, true);
            await waitFor(ps, 'ride:status:updated', (x) => x.liveStatus === 'started');
        });
        test('the passenger can switch ride notifications off in the admin Notification Channels; nothing is sent to them', async () => {
            setPushPreferences({ allowed: async (key) => key !== 'taxi.customer.ride', template: async () => null });
            try {
                const { p, ds } = await matched();
                await ask(ds, 'ride:status:update', { rideId: (await TaxiRide.findOne({}).lean())._id.toString(), status: 'arriving' });
                await new Promise((res) => setTimeout(res, 400));
                assert.equal((await Notification.countDocuments({ recipientType: 'USER', recipientId: p.user._id })).valueOf(), 0);
                assert.ok((await Notification.countDocuments({ recipientType: 'DRIVER' })) >= 1, 'the driver offer still went out');
            } finally { registerFoodNotificationPrefs(); }
        });
    });
});
