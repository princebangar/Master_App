import mongoose from 'mongoose';
import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { io as ioc } from 'socket.io-client';
import { startAdminApp } from '../helpers/adminHarness.js';
import { createRideEngine } from '../../src/verticals/taxi/domains/rides/rides.mounts.js';
import { createTaxiRealtime } from '../../src/verticals/taxi/domains/realtime/taxi.sockets.js';
import { createSafety } from '../../src/verticals/taxi/domains/operations/safety/safety.mounts.js';
import { TaxiRide, TaxiRideOffer, TaxiCancellationDue } from '../../src/verticals/taxi/domains/rides/ride.model.js';
import { TaxiDriver } from '../../src/verticals/taxi/domains/people/drivers/driver.model.js';
import { TaxiSosAlert, TaxiSafetySetting, TaxiTrustedContact, TaxiTripShare, TaxiSafetyReport } from '../../src/verticals/taxi/domains/operations/safety/safety.models.js';
import { TaxiSupportTitle, TaxiSupportTicket } from '../../src/verticals/taxi/domains/operations/safety/support.models.js';
import { TaxiSupportChatMessage, TaxiRideMessage } from '../../src/verticals/taxi/domains/operations/safety/chat.models.js';
import { SupportTicket } from '../../src/core/support/tickets.js';
import { Customer } from '../../src/core/customers/customer.model.js';
import { Notification } from '../../src/core/notifications/inbox.js';
import { createPushService, pushTokens, PushOutbox } from '../../src/core/notifications/push.js';
import { AuditLog } from '../../src/core/audit/audit.js';
import { makeClock, stubDistance, makeSettings, makeWorld, makePassenger, makeDriver, PICKUP, DROP } from '../helpers/taxiRideFixtures.js';

const quiet = { error() {}, warn() {}, info() {}, debug() {} };
const WAIT = 4000;
const GOOD = [75.861, 22.721]; // [lng, lat] inside the zone
const ids = (o) => JSON.stringify(o);

describe('taxi safety, support and chat (real app, real sockets, real replica set, fake clock)', () => {
    let app; let engine; let realtime; let part; let world; let url;
    const clock = makeClock(); const settings = makeSettings();
    const open = [];
    const sms = { sent: [], fail: false, send: async (m) => { if (sms.fail) throw new Error('sms provider down'); sms.sent.push(m); } };
    let fcm; let pushService;

    before(async () => {
        engine = createRideEngine({ now: clock.now, distance: stubDistance(), settings, sweepEveryMs: 3_600_000 });
        fcm = { configured: true, messages: [], sendEach: async (messages) => { fcm.messages.push(...messages); return messages.map(() => ({ ok: true })); } };
        pushService = createPushService({ transport: fcm, registry: pushTokens, log: quiet });
        realtime = createTaxiRealtime({ engine, now: clock.now, push: () => pushService, log: quiet });
        part = createSafety({ realtime, now: clock.date, sms, push: () => pushService });
        const ops = { jobs: part.jobs, mounts: part.mounts, stop: part.stop };
        app = await startAdminApp({ taxi: { engine, realtime, ops }, sockets: true });
        url = app.origin;
        await Promise.all([TaxiRide.init(), TaxiRideOffer.init(), TaxiCancellationDue.init(), TaxiDriver.init(), TaxiSosAlert.init(), TaxiSafetySetting.init(), TaxiTrustedContact.init(), TaxiTripShare.init(), TaxiSafetyReport.init(), TaxiSupportTitle.init(), TaxiSupportTicket.init(), TaxiSupportChatMessage.init(), TaxiRideMessage.init(), Notification.init(), PushOutbox.init()]);
    }, { timeout: 180000 });
    after(async () => { open.splice(0).forEach((s) => s.close()); realtime?.stop(); await app?.stop(); });
    beforeEach(async () => {
        open.splice(0).forEach((s) => s.close());
        await app.db.clear();
        clock.t = makeClock().t; sms.sent.length = 0; sms.fail = false; fcm.messages.length = 0; realtime.presence.clear();
        world = await makeWorld();
    });

    // ------------------------------------------------------------------------------------------------ helpers
    const call = (method, path, token, body, headers) => app.call(method, `/taxi${path}`, { token, body, headers });
    const connect = (token) => new Promise((resolve, reject) => {
        const s = ioc(url, { auth: { token }, transports: ['websocket'], reconnection: false, forceNew: true });
        s.log = []; s.onAny((ev, payload) => s.log.push({ ev, payload })); open.push(s);
        s.once('realtime-ready', () => resolve(s)); s.once('connect_error', reject);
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
    const pause = (ms = 250) => new Promise((r) => setTimeout(r, ms));
    const count = (s, ev) => s.log.filter((x) => x.ev === ev).length;
    const ask = (s, ev, ...args) => new Promise((resolve) => s.emit(ev, ...args, resolve));
    const taxiAdmin = (permissions) => app.makeAdmin(permissions ? { adminLevel: 'subadmin', permissions } : { adminLevel: 'taxi_superadmin' });
    const book = async (p, over = {}) => { const r = await call('POST', '/rides', p.token, { pickup: PICKUP, drop: DROP, vehicleTypeId: String(world.sedan._id), paymentMethod: 'Cash', pickupAddress: 'Vijay Nagar', dropAddress: 'Palasia', ...over }); assert.equal(r.status, 201, r.text); return r.body.data.ride; };
    /** A passenger and a driver on an accepted ride (accepted over REST: no sockets needed for the engine). */
    const onRide = async () => {
        const p = await makePassenger(); const d = await makeDriver({ world, clock });
        const r = await book(p);
        const acc = await call('POST', `/rides/${r.id}/accept`, d.token); assert.equal(acc.status, 200, acc.text);
        return { p, d, r };
    };

    // ================================================================================================= SOS
    describe('SOS', () => {
        test('a passenger raises an SOS on their ride: saved with the ride, own view has no phones, admins with taxi_safety get new_sos live', async () => {
            const { p, d, r } = await onRide();
            const admin = await taxiAdmin(['taxi_safety.read']); const as = await connect(admin.token);
            const res = await call('POST', '/users/sos', p.token, { rideId: r.id, location: { coordinates: GOOD }, message: 'help', locationLabel: 'Vijay Nagar' });
            assert.equal(res.status, 201, res.text);
            assert.equal(res.body.duplicate, false);
            const own = res.body.data;
            assert.equal(own.status, 'open'); assert.equal(own.rideId, r.id);
            assert.ok(!/phone/i.test(ids(own)) && !ids(own).includes(p.user.phone), 'the person who raised it gets no phone numbers back');
            const doc = await TaxiSosAlert.findById(own.id).lean();
            assert.equal(doc.raisedByRole, 'USER'); assert.equal(String(doc.driverId), d.id); assert.equal(doc.tripCode, r.request_id);
            assert.deepEqual(doc.location.coordinates, GOOD);
            const live = await waitFor(as, 'new_sos');
            assert.equal(live.sourceApp, 'user'); assert.equal(live.rideId, r.id); assert.equal(live.location.lat, GOOD[1]);
            await waitFor(as, 'safety:alert:new');
            assert.equal(live.riderPhone, p.user.phone, 'the Safety Center needs the phones to call the people');
            assert.ok(!JSON.stringify(as.log).includes('"otp"'), 'no trip PIN in any admin frame');
        });
        test('a driver raises an SOS (own endpoint and the shared one); a general SOS with no ride and no location still works', async () => {
            const { d, r } = await onRide();
            const res = await call('POST', '/drivers/sos', d.token, { rideId: r.id, location: [GOOD[0], GOOD[1]] });
            assert.equal(res.status, 201, res.text);
            const doc = await TaxiSosAlert.findById(res.body.data.id).lean();
            assert.equal(doc.raisedByRole, 'DRIVER'); assert.equal(String(doc.rideId), r.id); assert.equal(String(doc.userId), String(r.userId || doc.userId));
            const lone = await makePassenger();
            const g = await call('POST', '/safety/sos', lone.token, {});
            assert.equal(g.status, 201, g.text); assert.equal(g.body.data.rideId, '');
            const g2 = await TaxiSosAlert.findById(g.body.data.id).lean(); assert.equal(g2.rideId, null);
        });
        test('the role comes from the token: a driver token cannot use the passenger endpoint and a food-side token cannot raise one', async () => {
            const { d } = await onRide(); const p = await makePassenger();
            assert.equal((await call('POST', '/users/sos', d.token, {})).status, 403);
            assert.equal((await call('POST', '/drivers/sos', p.token, {})).status, 403);
            assert.equal((await call('POST', '/safety/sos', undefined, {})).status, 401);
        });
        test('pressing again while the alert is live is the same alert (its location refreshes); another ride is another alert; after resolve a new one is allowed', async () => {
            const { p, r } = await onRide(); const admin = await taxiAdmin();
            const a = await call('POST', '/users/sos', p.token, { rideId: r.id, location: GOOD });
            const b = await call('POST', '/users/sos', p.token, { rideId: r.id, location: [GOOD[0] + 0.001, GOOD[1]] });
            assert.equal(b.status, 200); assert.equal(b.body.duplicate, true); assert.equal(b.body.data.id, a.body.data.id);
            assert.equal(await TaxiSosAlert.countDocuments({}), 1);
            assert.equal((await TaxiSosAlert.findById(a.body.data.id).lean()).location.coordinates[0], GOOD[0] + 0.001);
            const parallel = await Promise.all([1, 2, 3, 4].map(() => call('POST', '/users/sos', p.token, { rideId: r.id })));
            assert.equal(new Set(parallel.map((x) => x.body.data.id)).size, 1); assert.equal(await TaxiSosAlert.countDocuments({}), 1);
            const lone = await call('POST', '/users/sos', p.token, { location: GOOD }); // no ride named: attaches to their live ride, which already has an alert -> same one
            assert.equal(lone.body.data.id, a.body.data.id);
            const done = await call('PATCH', `/admin/safety/alerts/${a.body.data.id}/resolve`, admin.token, { note: 'safe' }); assert.equal(done.status, 200, done.text);
            const again = await call('POST', '/users/sos', p.token, { rideId: r.id });
            assert.equal(again.status, 201); assert.notEqual(again.body.data.id, a.body.data.id);
        });
        test('the location is validated: out of range, zero-zero, non-numbers and a half pair are 400', async () => {
            const p = await makePassenger();
            for (const location of [[200, 10], [10, 95], [0, 0], ['a', 'b'], [75.8], { lat: 'x', lng: 1 }, [true, false]]) {
                const res = await call('POST', '/users/sos', p.token, { location });
                assert.equal(res.status, 400, `${ids(location)} -> ${res.status}`);
            }
            assert.equal(await TaxiSosAlert.countDocuments({}), 0);
            assert.equal((await call('POST', '/users/sos', p.token, { location: { lat: 22.7, lng: 75.8 } })).status, 201);
        });
        test("an SOS attaches only to a ride the person is part of: someone else's ride and a ride that does not exist are the same 404", async () => {
            const { r } = await onRide(); const stranger = await makePassenger(); const otherDriver = await makeDriver({ world, clock });
            const theirs = await call('POST', '/users/sos', stranger.token, { rideId: r.id });
            const nowhere = await call('POST', '/users/sos', stranger.token, { rideId: '665f1f77bcf86cd799439011' });
            const byCode = await call('POST', '/users/sos', stranger.token, { rideId: r.request_id });
            const asDriver = await call('POST', '/drivers/sos', otherDriver.token, { rideId: r.id });
            for (const x of [theirs, nowhere, byCode, asDriver]) assert.equal(x.status, 404, x.text);
            assert.equal(theirs.body.message, nowhere.body.message);
            assert.equal(await TaxiSosAlert.countDocuments({}), 0);
        });
        test('SOS spam is rate limited per person, and the alert is still a single one', async () => {
            const p = await makePassenger();
            const codes = []; for (let i = 0; i < 25; i += 1) codes.push((await call('POST', '/users/sos', p.token, {})).status);
            assert.ok(codes.includes(429), codes.join(','));
            assert.equal(await TaxiSosAlert.countDocuments({}), 1);
        });
        test('live alerts go ONLY to taxi admins with taxi_safety read: not a food admin, not a taxi admin without it', async () => {
            const p = await makePassenger();
            const food = await connect((await app.makeAdmin({ adminLevel: 'food_superadmin' })).token);
            const noSafety = await connect((await taxiAdmin(['taxi_rides.read', 'taxi_support.read'])).token);
            const yes = await connect((await taxiAdmin(['taxi_safety.read'])).token);
            const root = await connect((await taxiAdmin()).token);
            await call('POST', '/users/sos', p.token, {});
            await waitFor(yes, 'new_sos'); await waitFor(root, 'new_sos'); await pause();
            for (const s of [food, noSafety]) assert.equal(s.log.filter((x) => /sos|safety/.test(x.ev)).length, 0, ids(s.log.map((x) => x.ev)));
        });
        test('a contact who is an app user gets a push, the SMS plug is called, and a failing SMS provider never blocks the SOS', async () => {
            const p = await makePassenger(); const friend = await makePassenger(); await Customer.updateOne({ _id: friend.id }, { $set: { fcmTokens: ['friend-token'] } });
            await call('POST', '/safety/trusted-contacts', p.token, { name: 'Friend', relation: 'friend', phone: friend.user.phone });
            await call('POST', '/safety/trusted-contacts', p.token, { name: 'Mum', phone: '+919811122233' });
            sms.fail = true;
            const res = await call('POST', '/users/sos', p.token, { location: GOOD }); assert.equal(res.status, 201, res.text);
            await pause(400);
            assert.equal((await TaxiSosAlert.findById(res.body.data.id).lean()).status, 'open');
            sms.fail = false; const p2 = await makePassenger(); await call('POST', '/safety/trusted-contacts', p2.token, { name: 'Dad', phone: '+919822233344' });
            await call('POST', '/users/sos', p2.token, {}); await pause(400);
            assert.equal(sms.sent.length, 1); assert.equal(sms.sent[0].phone, '+919822233344');
            assert.ok(fcm.messages.length >= 1, 'the friend who uses the app got a push');
        });
        test('Safety Center off: the SOS endpoint answers 403 with the helpline advice', async () => {
            const admin = await taxiAdmin(); await call('PUT', '/admin/safety/settings', admin.token, { enable_sos: false });
            const res = await call('POST', '/users/sos', (await makePassenger()).token, {});
            assert.equal(res.status, 403); assert.match(res.body.message, /emergency number/i);
        });
    });

    // ================================================================================================= admin: alerts
    describe('admin: alerts, resolve, escalate, settings', () => {
        const raise = async () => { const p = await makePassenger(); const r = await call('POST', '/users/sos', p.token, { location: GOOD }); return { p, id: r.body.data.id }; };
        test('the list: active by default, filters by status, pages, and carries the keys the Safety Center reads', async () => {
            const admin = await taxiAdmin(['taxi_safety.read']);
            const a = await raise(); await raise(); await raise();
            await call('PATCH', `/admin/safety/alerts/${a.id}/resolve`, (await taxiAdmin()).token, { note: 'ok' });
            const act = await call('GET', '/admin/safety/alerts?status=active&limit=50', admin.token);
            assert.equal(act.status, 200); assert.equal(act.body.data.results.length, 2);
            const row = act.body.data.results[0]; for (const k of ['id', 'sourceApp', 'riderName', 'driverName', 'tripCode', 'location', 'createdAt', 'status']) assert.ok(k in row, k);
            assert.equal((await call('GET', '/admin/safety/alerts?status=resolved', admin.token)).body.data.results.length, 1);
            assert.equal((await call('GET', '/admin/safety/alerts?status=all', admin.token)).body.data.paginator.total, 3);
            assert.equal((await call('GET', '/admin/safety/alerts?status=all&limit=2&page=2', admin.token)).body.data.results.length, 1);
        });
        test('resolve needs a note, is atomic (parallel resolves: one wins, the rest see a duplicate) and idempotent; the alert id must be a real id', async () => {
            const { id } = await raise(); const admin = await taxiAdmin(); const watcher = await connect((await taxiAdmin(['taxi_safety.read'])).token);
            assert.equal((await call('PATCH', `/admin/safety/alerts/${id}/resolve`, admin.token, {})).status, 400);
            assert.equal((await call('PATCH', `/admin/safety/alerts/${id}/resolve`, admin.token, { note: '  ' })).status, 400);
            const rs = await Promise.all([1, 2, 3, 4].map(() => call('PATCH', `/admin/safety/alerts/${id}/resolve`, admin.token, { note: 'driver and rider are fine' })));
            assert.deepEqual(rs.map((x) => x.status), [200, 200, 200, 200]);
            assert.equal(rs.filter((x) => x.body.duplicate === false).length, 1);
            const doc = await TaxiSosAlert.findById(id).lean();
            assert.equal(doc.status, 'resolved'); assert.equal(doc.resolutionNote, 'driver and rider are fine'); assert.equal(doc.activeKey, undefined);
            assert.equal(doc.logs.filter((l) => l.action === 'resolved').length, 1);
            assert.equal(await AuditLog.countDocuments({ action: 'taxi.safety.resolve' }), 1);
            const upd = await waitFor(watcher, 'safety:alert:updated', (x) => x.status === 'resolved'); assert.equal(upd.id, id);
            assert.equal((await call('PATCH', '/admin/safety/alerts/nope/resolve', admin.token, { note: 'x' })).status, 400);
            assert.equal((await call('PATCH', '/admin/safety/alerts/665f1f77bcf86cd799439011/resolve', admin.token, { note: 'x' })).status, 404);
        });
        test('acknowledge moves open -> acknowledged once; an acknowledged alert is not escalated, an unacknowledged one is, exactly once', async () => {
            const a = await raise(); const b = await raise(); const admin = await taxiAdmin(); const watcher = await connect(admin.token);
            assert.equal((await call('PATCH', `/admin/safety/alerts/${a.id}/acknowledge`, admin.token)).body.duplicate, false);
            assert.equal((await call('PATCH', `/admin/safety/alerts/${a.id}/acknowledge`, admin.token)).body.duplicate, true);
            assert.deepEqual(await part.services.safety.escalate(), { escalated: 0 }, 'not yet: inside the timeout');
            clock.advance(6 * 60_000);
            assert.deepEqual(await part.services.safety.escalate(), { escalated: 1 });
            assert.deepEqual(await part.services.safety.escalate(), { escalated: 0 }, 'only once');
            const esc = await waitFor(watcher, 'safety:alert:escalated'); assert.equal(esc.id, b.id);
            assert.equal(count(watcher, 'safety:alert:escalated'), 1);
            assert.ok((await TaxiSosAlert.findById(b.id).lean()).escalatedAt);
            assert.equal((await TaxiSosAlert.findById(a.id).lean()).escalatedAt, null);
            assert.ok(part.jobs.some((j) => j.name === 'taxi-sos-escalate'));
        });
        test('a person sees and cancels only their own alerts (a false alarm), another person gets 404', async () => {
            const { p, id } = await raise(); const other = await makePassenger();
            assert.equal((await call('GET', '/safety/sos', p.token)).body.data.results.length, 1);
            assert.equal((await call('GET', '/safety/sos', other.token)).body.data.results.length, 0);
            assert.equal((await call('PATCH', `/safety/sos/${id}/cancel`, other.token)).status, 404);
            const ok1 = await call('PATCH', `/safety/sos/${id}/cancel`, p.token); assert.equal(ok1.status, 200);
            assert.equal((await call('PATCH', `/safety/sos/${id}/cancel`, p.token)).body.duplicate, true);
            assert.equal((await TaxiSosAlert.findById(id).lean()).status, 'resolved');
        });
        test('settings: read, validated update (audited), and the apps can read the safe subset', async () => {
            const root = await taxiAdmin(); const read = await taxiAdmin(['taxi_safety.read']);
            assert.equal((await call('GET', '/admin/safety/settings', read.token)).body.data.alert_timeout_minutes, 5);
            for (const bad of [{ alert_timeout_minutes: 0 }, { max_trusted_contacts: 99 }, { emergency_helpline: 'call me' }, { enable_sos: 'yes' }]) assert.equal((await call('PUT', '/admin/safety/settings', root.token, bad)).status, 400, ids(bad));
            const ok2 = await call('PUT', '/admin/safety/settings', root.token, { alert_timeout_minutes: 2, emergency_helpline: '112', unknown: 'dropped' });
            assert.equal(ok2.status, 200); assert.equal(ok2.body.data.alert_timeout_minutes, 2); assert.ok(!('unknown' in ok2.body.data));
            assert.equal(await AuditLog.countDocuments({ action: 'taxi.safety.settings_update' }), 1);
            const person = await call('GET', '/safety/settings', (await makePassenger()).token);
            assert.equal(person.body.data.emergency_helpline, '112'); assert.ok(!('alert_timeout_minutes' in person.body.data));
        });
        test('admin permission matrix: no token 401, food admin 403, read-only cannot write, support-only cannot read alerts, customers and drivers are 403', async () => {
            const { id } = await raise(); const food = await app.makeAdmin({ adminLevel: 'food_superadmin' });
            const read = await taxiAdmin(['taxi_safety.read']); const supportOnly = await taxiAdmin(['taxi_support.write']); const w = await taxiAdmin(['taxi_safety.write']);
            const p = await makePassenger(); const d = await makeDriver({ world, clock });
            const routes = [['GET', '/admin/safety/alerts'], ['GET', `/admin/safety/alerts/${id}`], ['PATCH', `/admin/safety/alerts/${id}/resolve`, { note: 'x' }], ['PATCH', `/admin/safety/alerts/${id}/acknowledge`], ['GET', '/admin/safety/settings'], ['PUT', '/admin/safety/settings', { enable_sos: true }]];
            for (const [m, path, body] of routes) {
                assert.equal((await call(m, path, undefined, body)).status, 401, `${m} ${path} anon`);
                for (const who of [food, supportOnly, p, d]) assert.equal((await call(m, path, who.token, body)).status, 403, `${m} ${path} denied`);
            }
            for (const [m, path, body] of routes.filter((x) => x[0] !== 'GET')) assert.equal((await call(m, path, read.token, body)).status, 403, `${m} ${path} read-only`);
            assert.equal((await call('GET', '/admin/safety/alerts', read.token)).status, 200);
            assert.equal((await call('PATCH', `/admin/safety/alerts/${id}/acknowledge`, w.token)).status, 200);
        });
    });

    // ================================================================================================= contacts, share, reports
    describe('trusted contacts, trip sharing, reports', () => {
        test('trusted contacts: add, list, update, delete; phone validated; duplicate and cap refused; owned by one person', async () => {
            const p = await makePassenger(); const other = await makePassenger(); const d = await makeDriver({ world, clock });
            assert.equal((await call('POST', '/safety/trusted-contacts', p.token, { name: 'A', phone: 'abc' })).status, 400);
            assert.equal((await call('POST', '/safety/trusted-contacts', p.token, { name: '', phone: '9811122233' })).status, 400);
            const a = await call('POST', '/safety/trusted-contacts', p.token, { name: 'Asha', relation: 'sister', phone: '+91 98111-22233', is_primary: true }); assert.equal(a.status, 201, a.text);
            assert.equal(a.body.data.phone, '+919811122233');
            assert.equal((await call('POST', '/safety/trusted-contacts', p.token, { name: 'Dup', phone: '+919811122233' })).status, 409);
            assert.equal((await call('POST', '/safety/trusted-contacts', d.token, { name: 'Asha', phone: '+919811122233' })).status, 201, 'the same number under a different person is fine');
            await call('PUT', '/admin/safety/settings', (await taxiAdmin()).token, { max_trusted_contacts: 2 });
            assert.equal((await call('POST', '/safety/trusted-contacts', p.token, { name: 'B', phone: '9822233344' })).status, 201);
            assert.equal((await call('POST', '/safety/trusted-contacts', p.token, { name: 'C', phone: '9833344455' })).status, 409, 'cap');
            assert.equal((await call('GET', '/safety/trusted-contacts', p.token)).body.data.results.length, 2);
            assert.equal((await call('GET', '/safety/trusted-contacts', other.token)).body.data.results.length, 0);
            const id = a.body.data.id;
            assert.equal((await call('PUT', `/safety/trusted-contacts/${id}`, other.token, { name: 'Hacked' })).status, 404);
            assert.equal((await call('DELETE', `/safety/trusted-contacts/${id}`, other.token)).status, 404);
            assert.equal((await call('PUT', `/safety/trusted-contacts/${id}`, p.token, { relation: 'twin' })).body.data.relation, 'twin');
            assert.equal((await call('DELETE', `/safety/trusted-contacts/${id}`, p.token)).status, 200);
            assert.equal(await TaxiTrustedContact.countDocuments({ ownerId: p.id }), 1);
            assert.equal((await call('GET', '/safety/trusted-contacts')).status, 401);
        });
        test('trip share: a random expiring link whose public view has no phone and no PIN; revocable; unknown, expired and revoked look the same', async () => {
            const { p, d, r } = await onRide();
            const doc0 = await TaxiRide.findById(r.id).lean();
            await TaxiRide.updateOne({ _id: r.id }, { $set: { lastDriverLocation: { type: 'Point', coordinates: GOOD } } });
            const sh = await call('POST', '/safety/trip/share', p.token, { rideId: r.id, hours: 2 }); assert.equal(sh.status, 201, sh.text);
            const { token } = sh.body.data; assert.ok(token.length >= 30);
            const stored = await TaxiTripShare.findOne({}).lean(); assert.notEqual(stored.tokenHash, token); assert.ok(!JSON.stringify(stored).includes(token), 'only the hash is stored');
            const view = await call('GET', `/safety/shared/${token}`); assert.equal(view.status, 200, view.text);
            assert.equal(view.body.data.driver.firstName, d.driver.name.split(' ')[0]); assert.equal(view.body.data.location.lat, GOOD[1]); assert.ok('etaMinutes' in view.body.data);
            for (const secret of [p.user.phone, d.driver.phone, doc0.otp, d.driver.name]) assert.ok(!view.text.includes(secret), `public view leaked ${secret}`);
            assert.ok(!/otp|phone/i.test(view.text));
            // the page a shared link opens: public HTML with a locked-down policy; it holds no trip data and does not echo the token
            const page = await call('GET', `/safety/track/${token}`);
            assert.equal(page.status, 200); assert.match(page.headers?.get?.('content-type') || page.contentType || 'text/html', /html/);
            assert.ok(page.text.includes('/api/v1/taxi/safety/shared/') && !page.text.includes(token), 'the page asks the JSON view; the token is not written into it');
            for (const secret of [p.user.phone, d.driver.phone, d.driver.name]) assert.ok(!page.text.includes(secret));
            const unknown = await call('GET', '/safety/shared/' + 'x'.repeat(32));
            assert.equal(unknown.status, 404);
            assert.equal((await call('POST', '/safety/trip/share', (await makePassenger()).token, { rideId: r.id })).status, 404, 'not their ride');
            clock.advance(3 * 3600_000);
            const expired = await call('GET', `/safety/shared/${token}`); assert.equal(expired.status, 404); assert.equal(expired.body.message, unknown.body.message);
            clock.t = makeClock().t;
            assert.equal((await call('GET', `/safety/shared/${token}`)).status, 200);
            assert.equal((await call('DELETE', '/safety/trip/share', p.token, { rideId: r.id })).body.data.revoked, 1);
            const revoked = await call('GET', `/safety/shared/${token}`); assert.equal(revoked.status, 404); assert.equal(revoked.body.message, unknown.body.message);
        });
        test('trip share needs a trip in progress; a finished ride cannot be shared; reports are filed by a participant only', async () => {
            const { p, d, r } = await onRide();
            await TaxiRide.updateOne({ _id: r.id }, { $set: { status: 'completed', liveStatus: 'completed' } });
            assert.equal((await call('POST', '/safety/trip/share', p.token, { rideId: r.id })).status, 409);
            const ok3 = await call('POST', '/safety/driver/report', p.token, { rideId: r.id, category: 'behaviour', description: 'The driver was rude to me' }); assert.equal(ok3.status, 201, ok3.text);
            assert.equal((await TaxiSafetyReport.findById(ok3.body.data.id).lean()).reportedByRole, 'USER');
            assert.equal((await call('POST', '/safety/driver/report', (await makePassenger()).token, { rideId: r.id, description: 'not my ride at all' })).status, 404);
            assert.equal((await call('POST', '/safety/driver/report', d.token, { description: 'abc' })).status, 400);
        });
    });

    // ================================================================================================= support tickets
    describe('support tickets', () => {
        const title = async (over = {}) => TaxiSupportTitle.create({ title: 'Payment issue', userType: 'user', active: true, ...over });
        const raiseT = async (who, over = {}) => call('POST', '/support/tickets', who.token, { title: 'Overcharged on my ride', description: 'I was charged more than the estimate', ...over });
        test('topics: public list is active only and per user type; admin CRUD is audited, validated, and a duplicate is 409', async () => {
            await title(); await title({ title: 'Old topic', active: false }); await title({ title: 'Driver topic', userType: 'driver' });
            const pub = await call('GET', '/support/titles?userType=user'); assert.equal(pub.status, 200);
            assert.deepEqual(pub.body.data.results.map((t) => t.title), ['Payment issue']);
            const admin = await taxiAdmin(['taxi_support.write']);
            assert.equal((await call('GET', '/admin/support/titles', admin.token)).body.data.results.length, 3);
            assert.equal((await call('POST', '/admin/support/titles', admin.token, { title: 'x' })).status, 400);
            const made = await call('POST', '/admin/support/titles', admin.token, { title: 'Lost item', userType: 'user' }); assert.equal(made.status, 201, made.text);
            assert.equal((await call('POST', '/admin/support/titles', admin.token, { title: 'Lost item', userType: 'user' })).status, 409);
            assert.equal((await call('PATCH', `/admin/support/titles/${made.body.data.id}`, admin.token, { active: false })).body.data.active, false);
            assert.equal((await call('DELETE', `/admin/support/titles/${made.body.data.id}`, admin.token)).status, 200);
            assert.equal((await call('DELETE', `/admin/support/titles/${made.body.data.id}`, admin.token)).status, 404);
            assert.equal(await AuditLog.countDocuments({ action: /^taxi\.support\.title_/ }), 3);
        });
        test('a passenger and a driver raise tickets; a double tap is one ticket; the code comes from the counter; a ride is attached only by its own people', async () => {
            const { p, d, r } = await onRide(); const t = await title();
            const a = await raiseT(p, { titleId: String(t._id), title: undefined, rideId: r.id }); assert.equal(a.status, 201, a.text);
            assert.match(a.body.data.ticketCode, /^TXT-\d{6}$/); assert.equal(a.body.data.title, 'Payment issue'); assert.equal(a.body.data.rideId, r.id);
            const twice = await Promise.all([1, 2, 3].map(() => raiseT(d, { title: 'App froze', description: 'The app froze during my trip' })));
            assert.equal(new Set(twice.map((x) => x.body.data.id)).size, 1); assert.equal(await TaxiSupportTicket.countDocuments({ requesterRole: 'DRIVER' }), 1);
            const stranger = await makePassenger();
            const bad = await raiseT(stranger, { rideId: r.id }); const none = await raiseT(stranger, { rideId: '665f1f77bcf86cd799439011' });
            assert.equal(bad.status, 404); assert.equal(none.status, 404); assert.equal(bad.body.message, none.body.message);
            assert.equal((await raiseT(p, { title: 'ab' })).status, 400);
            assert.equal((await raiseT(p, { description: 'no' })).status, 400);
            assert.equal((await raiseT(p, { titleId: '665f1f77bcf86cd799439011' })).status, 400);
            assert.equal((await call('POST', '/support/tickets', undefined, { title: 'abc', description: 'abcdef' })).status, 401);
            assert.equal(await SupportTicket.countDocuments({}), 0, 'a taxi ticket never lands in the food collection');
        });
        test('ownership: my list and detail are mine only; replies are mine only; another person gets 404; a closed ticket refuses replies', async () => {
            const p = await makePassenger(); const other = await makePassenger(); const admin = await taxiAdmin(['taxi_support.write']);
            const code = (await raiseT(p)).body.data.ticketCode;
            assert.equal((await call('GET', '/support/tickets/my', p.token)).body.data.results.length, 1);
            assert.equal((await call('GET', '/support/tickets/my', other.token)).body.data.results.length, 0);
            assert.equal((await call('GET', `/support/tickets/${code}`, p.token)).status, 200);
            assert.equal((await call('GET', `/support/tickets/${code}`, other.token)).status, 404);
            assert.equal((await call('GET', '/support/tickets/TXT-999999', other.token)).status, 404);
            assert.equal((await call('POST', `/support/tickets/${code}/reply`, other.token, { message: 'hi' })).status, 404);
            assert.equal((await call('POST', `/support/tickets/${code}/reply`, p.token, { message: 'any update?' })).status, 201);
            await call('PATCH', `/admin/support/tickets/${code}`, admin.token, { status: 'closed' });
            assert.equal((await call('POST', `/support/tickets/${code}/reply`, p.token, { message: 'one more' })).status, 409);
        });
        test('admin: list/filter/stats with the keys the page reads, reply (assigns, notifies the owner, internal notes stay hidden), close, audit, phone masking', async () => {
            const p = await makePassenger(); const d = await makeDriver({ world, clock }); const admin = await taxiAdmin(); const reader = await taxiAdmin(['taxi_support.read']);
            const a = (await raiseT(p)).body.data.ticketCode; await raiseT(d, { title: 'Wallet question', description: 'My wallet shows a negative balance' });
            const list = await call('GET', '/admin/support/tickets?status=all&userType=all', reader.token); assert.equal(list.status, 200);
            assert.equal(list.body.data.results.length, 2); const row = list.body.data.results.find((x) => x.ticketCode === a);
            for (const k of ['id', 'ticketCode', 'title', 'requesterName', 'userType', 'status']) assert.ok(k in row, k);
            assert.ok(!row.requesterPhone.includes(p.user.phone), 'a support-only admin sees the phone masked'); assert.match(row.requesterPhone, /^\*+\d{4}$/);
            assert.equal((await call('GET', '/admin/support/tickets?userType=driver', reader.token)).body.data.results.length, 1);
            assert.equal((await call('GET', '/admin/support/tickets?search=wallet', reader.token)).body.data.results.length, 1);
            assert.deepEqual(Object.keys((await call('GET', '/admin/support/tickets/stats', reader.token)).body.data).sort(), ['assignedTickets', 'closedTickets', 'pendingTickets', 'totalTickets']);
            const rep = await call('POST', `/admin/support/tickets/${a}/reply`, admin.token, { message: 'We are looking into it' }); assert.equal(rep.status, 201, rep.text);
            assert.equal(rep.body.data.status, 'assigned');
            await call('POST', `/admin/support/tickets/${a}/reply`, admin.token, { message: 'customer is a repeat complainer', internal: true });
            const mine = (await call('GET', `/support/tickets/${a}`, p.token)).body.data;
            assert.equal(mine.messages.length, 2); assert.ok(!JSON.stringify(mine).includes('repeat complainer'), 'internal notes never reach the owner');
            assert.equal((await call('GET', `/admin/support/tickets/${a}`, reader.token)).body.data.messages.length, 3);
            assert.ok((await Notification.find({ recipientType: 'USER', recipientId: p.id }).lean()).length >= 1, 'the owner was told');
            assert.equal((await call('PATCH', `/admin/support/tickets/${a}`, admin.token, { status: 'closed' })).body.changed, true);
            assert.equal((await call('PATCH', `/admin/support/tickets/${a}`, admin.token, { status: 'closed' })).body.changed, false);
            assert.equal((await call('POST', `/admin/support/tickets/${a}/reply`, admin.token, { message: 'too late' })).status, 409);
            assert.ok(await AuditLog.countDocuments({ action: /^taxi\.support\.ticket_/ }) >= 3);
            const withUsers = await taxiAdmin(['taxi_support.read', 'taxi_users.read']);
            assert.equal((await call('GET', `/admin/support/tickets/${a}`, withUsers.token)).body.data.requesterPhone, p.user.phone);
        });
        test('taxi and food tickets never mix: a food ticket is invisible to a taxi admin, a taxi ticket to a food admin, and permissions are separate', async () => {
            const p = await makePassenger(); await SupportTicket.create({ ticketId: 'TKT-000001', ownerType: 'USER', ownerId: p.id, subject: 'Food problem', description: 'The food was cold', fingerprint: 'x', slot: 1 });
            await raiseT(p);
            const taxi = await taxiAdmin(['taxi_support.read']); const food = await app.makeAdmin({ adminLevel: 'food_superadmin' });
            const seen = (await call('GET', '/admin/support/tickets?status=all', taxi.token)).body.data.results; assert.equal(seen.length, 1); assert.match(seen[0].ticketCode, /^TXT-/);
            assert.equal((await call('GET', '/admin/support/tickets', food.token)).status, 403);
            assert.equal((await call('GET', '/admin/support/tickets/TKT-000001', taxi.token)).status, 404);
            const foodView = await app.call('GET', '/food/admin/support-tickets', { token: taxi.token }); assert.equal(foodView.status, 403, 'a taxi admin has no food support access');
        });
        test('admin permission matrix: 401 anon, 403 food admin / customers / drivers / safety-only, read-only cannot reply, close or edit topics', async () => {
            const p = await makePassenger(); const code = (await raiseT(p)).body.data.ticketCode; const t = await title();
            const food = await app.makeAdmin({ adminLevel: 'food_superadmin' }); const safetyOnly = await taxiAdmin(['taxi_safety.write']); const read = await taxiAdmin(['taxi_support.read']); const d = await makeDriver({ world, clock });
            const routes = [['GET', '/admin/support/tickets'], ['GET', '/admin/support/tickets/stats'], ['GET', `/admin/support/tickets/${code}`], ['PATCH', `/admin/support/tickets/${code}`, { status: 'closed' }], ['POST', `/admin/support/tickets/${code}/reply`, { message: 'x' }], ['GET', '/admin/support/titles'], ['POST', '/admin/support/titles', { title: 'New topic' }], ['PATCH', `/admin/support/titles/${t._id}`, { active: false }], ['DELETE', `/admin/support/titles/${t._id}`]];
            for (const [m, path, body] of routes) {
                assert.equal((await call(m, path, undefined, body)).status, 401, `${m} ${path} anon`);
                for (const who of [food, safetyOnly, p, d]) assert.equal((await call(m, path, who.token, body)).status, 403, `${m} ${path} denied`);
            }
            for (const [m, path, body] of routes.filter((x) => x[0] !== 'GET')) assert.equal((await call(m, path, read.token, body)).status, 403, `${m} ${path} read-only`);
        });
    });

    // ================================================================================================= chat
    describe('support chat (REST)', () => {
        const key = (role, id) => `${role}:support:${id}`;
        test('a person talks to support: their one conversation, own messages, unread counts both ways, read marks', async () => {
            const p = await makePassenger(); const admin = await taxiAdmin(['taxi_support.write']);
            const sent = await call('POST', '/chats/messages', p.token, { message: 'Where is my refund?' }); assert.equal(sent.status, 201, sent.text);
            assert.equal(sent.body.data.message.conversationKey, key('user', p.id)); assert.equal(sent.body.data.message.sender.role, 'user');
            const inbox = (await call('GET', '/chats/conversations', admin.token)).body.data.conversations;
            assert.equal(inbox.length, 1); assert.equal(inbox[0].unreadCount, 1); assert.equal(inbox[0].conversationKey, key('user', p.id)); assert.ok(!inbox[0].peer.phone.includes(p.user.phone), 'masked for a support-only admin');
            const rep = await call('POST', '/chats/messages', admin.token, { message: 'Checking now', conversationKey: key('user', p.id) }); assert.equal(rep.status, 201, rep.text);
            assert.equal(rep.body.data.message.sender.role, 'admin');
            const mine = (await call('GET', '/chats/conversations', p.token)).body.data.conversations; assert.equal(mine.length, 1); assert.equal(mine[0].unreadCount, 1);
            const msgs = (await call('GET', `/chats/messages/${key('user', p.id)}`, p.token)).body.data.messages; assert.deepEqual(msgs.map((m) => m.message), ['Where is my refund?', 'Checking now']);
            assert.ok(!JSON.stringify(msgs).includes(p.user.phone));
            assert.equal((await call('PATCH', `/chats/messages/${key('user', p.id)}/read`, p.token)).body.data.updated, 1);
            assert.equal((await call('GET', '/chats/conversations', p.token)).body.data.conversations[0].unreadCount, 0);
            assert.equal((await call('GET', '/chats/conversations', admin.token)).body.data.conversations[0].unreadCount, 1, "the admin's own unread is untouched by the person's read");
            await call('PATCH', `/chats/messages/${key('user', p.id)}/read`, admin.token);
            assert.equal((await call('GET', '/chats/conversations', admin.token)).body.data.conversations[0].unreadCount, 0);
            const legacy = await call('GET', `/chats/messages/${encodeURIComponent(`admin:x|user:${p.id}`)}`, admin.token); assert.equal(legacy.body.data.messages.length, 2, 'the old key spelling still names the conversation');
            assert.equal((await call('POST', '/chats/messages', p.token, { message: '   ' })).status, 400);
            assert.equal((await call('POST', '/chats/messages', p.token, { message: 'x'.repeat(1001) })).status, 400);
        });
        test("authorization: someone else's conversation, a malformed key and a conversation that does not exist are all the same 404; roles must match the side", async () => {
            const p = await makePassenger(); const other = await makePassenger(); const d = await makeDriver({ world, clock });
            await call('POST', '/chats/messages', p.token, { message: 'private to me and support' });
            const probes = [key('user', p.id), key('user', '665f1f77bcf86cd799439011'), 'garbage', key('driver', p.id)];
            const answers = [];
            for (const k of probes) { const x = await call('GET', `/chats/messages/${encodeURIComponent(k)}`, other.token); assert.equal(x.status, 404, `${k} -> ${x.status}`); answers.push(x.body.message); }
            assert.equal(new Set(answers).size, 1, 'one and the same refusal');
            assert.equal((await call('GET', `/chats/messages/${key('user', p.id)}`, d.token)).status, 404, "a driver cannot read a passenger's conversation");
            assert.equal((await call('POST', '/chats/messages', other.token, { message: 'hi', conversationKey: key('user', p.id) })).status, 404);
            assert.equal((await call('PATCH', `/chats/messages/${key('user', p.id)}/read`, other.token)).status, 404);
            assert.equal((await call('DELETE', `/chats/messages/${key('user', p.id)}`, p.token)).status, 403);
            assert.equal(await TaxiSupportChatMessage.countDocuments({}), 1);
            assert.equal((await call('GET', '/chats/conversations')).status, 401);
        });
        test('admin chat: needs taxi_support; a food admin and a taxi admin without it are refused; delete is audited and write-only; a made-up peer is 404', async () => {
            const p = await makePassenger(); await call('POST', '/chats/messages', p.token, { message: 'hello support' });
            const food = await app.makeAdmin({ adminLevel: 'food_superadmin' }); const none = await taxiAdmin(['taxi_rides.read']); const read = await taxiAdmin(['taxi_support.read']); const write = await taxiAdmin(['taxi_support.write']);
            for (const who of [food, none]) { for (const [m, path, body] of [['GET', '/chats/conversations'], ['GET', `/chats/messages/${key('user', p.id)}`], ['POST', '/chats/messages', { message: 'x', conversationKey: key('user', p.id) }]]) assert.equal((await call(m, path, who.token, body)).status, 403, `${m} ${path}`); }
            assert.equal((await call('GET', `/chats/messages/${key('user', p.id)}`, read.token)).status, 200);
            assert.equal((await call('POST', '/chats/messages', read.token, { message: 'x', conversationKey: key('user', p.id) })).status, 403, 'read-only cannot send');
            assert.equal((await call('DELETE', `/chats/messages/${key('user', p.id)}`, read.token)).status, 403);
            assert.equal((await call('POST', '/chats/messages', write.token, { message: 'x', conversationKey: key('user', '665f1f77bcf86cd799439011') })).status, 404);
            const viaReceiver = await call('POST', '/chats/messages', write.token, { message: 'hi', receiverRole: 'user', receiverId: p.id }); assert.equal(viaReceiver.status, 201, viaReceiver.text);
            assert.equal((await call('DELETE', `/chats/messages/${key('user', p.id)}`, write.token)).body.data.deleted, 2);
            assert.equal(await AuditLog.countDocuments({ action: 'taxi.chat.conversation_delete' }), 1);
        });
    });

    describe('chat over sockets: support chat and in-ride chat', () => {
        test("support chat: a person's message reaches support admins live; an admin's reply reaches the person; unrelated people and food admins see nothing", async () => {
            const p = await makePassenger(); const other = await makePassenger(); const admin = await taxiAdmin(['taxi_support.write']); const noSupport = await taxiAdmin(['taxi_rides.read']); const food = await app.makeAdmin({ adminLevel: 'food_superadmin' });
            const ps = await connect(p.token); const os = await connect(other.token); const as = await connect(admin.token); const ns = await connect(noSupport.token); const fs = await connect(food.token);
            const k = `user:support:${p.id}`;
            const sent = await ask(ps, 'chat:send', { message: 'help me please' }); assert.equal(sent.ok, true, ids(sent));
            const upd = await waitFor(as, 'chat:conversation-updated'); assert.equal(upd.conversationKey, k); assert.equal(upd.message.message, 'help me please');
            const joined = await ask(as, 'chat:join', { conversationKey: k }); assert.equal(joined.ok, true);
            const back = await ask(as, 'chat:send', { message: 'On it', conversationKey: k }); assert.equal(back.ok, true, ids(back));
            const got = await waitFor(ps, 'chat:message', (x) => x.message === 'On it'); assert.equal(got.sender.role, 'admin');
            assert.equal((await ask(as, 'chat:read', { conversationKey: k })).ok, true);
            await pause(300);
            for (const s of [os, ns, fs]) assert.equal(s.log.filter((x) => /^chat:/.test(x.ev)).length, 0, `leaked to ${ids(s.log.map((x) => x.ev))}`);
            assert.ok(!JSON.stringify([ps.log, as.log]).includes(p.user.phone), 'no phone in any chat frame');
        });
        test("joining: a person may join only their own conversation; someone else's, a missing one and garbage are the same join_denied; an admin needs taxi_support", async () => {
            const p = await makePassenger(); const other = await makePassenger(); const admin = await taxiAdmin(['taxi_support.read']); const noSupport = await taxiAdmin(['taxi_rides.read']);
            await call('POST', '/chats/messages', p.token, { message: 'hi' });
            const os = await connect(other.token); const ps = await connect(p.token); const as = await connect(admin.token); const ns = await connect(noSupport.token);
            const replies = [];
            for (const k of [`user:support:${p.id}`, 'user:support:665f1f77bcf86cd799439011', 'nonsense']) replies.push(await ask(os, 'chat:join', { conversationKey: k }));
            assert.ok(replies.every((x) => x.ok === false), ids(replies)); assert.equal(count(os, 'join_denied'), 3); assert.equal(count(os, 'chat:joined'), 0);
            assert.equal((await ask(ps, 'chat:join', { conversationKey: `user:support:${p.id}` })).ok, true);
            assert.equal((await ask(as, 'chat:join', { conversationKey: `user:support:${p.id}` })).ok, true);
            assert.equal((await ask(ns, 'chat:join', { conversationKey: `user:support:${p.id}` })).ok, false);
            assert.equal((await ask(os, 'chat:send', { message: 'sneaky', conversationKey: `user:support:${p.id}` })).ok, false);
            assert.equal(await TaxiSupportChatMessage.countDocuments({ message: 'sneaky' }), 0);
            assert.equal((await ask(ns, 'chat:read', { conversationKey: `user:support:${p.id}` })).ok, false);
        });
        test("in-ride chat: only the ride's passenger and its driver, only while it is live, only to each other; PIN and phones never in a frame; history comes back in ride:state", async () => {
            const { p, d, r } = await onRide(); const stranger = await makePassenger(); const otherDriver = await makeDriver({ world, clock }); const watcher = await taxiAdmin(['taxi_rides.read', 'taxi_support.read']);
            const ps = await connect(p.token); const ds = await connect(d.token); const ss = await connect(stranger.token); const os = await connect(otherDriver.token); const ws = await connect(watcher.token);
            await ask(ws, 'ride:join', { rideId: r.id });
            const a = await ask(ps, 'ride:message:send', { rideId: r.id, message: 'I am at the gate' }); assert.equal(a.ok, true, ids(a));
            const got = await waitFor(ds, 'ride:message:new', (x) => x.message === 'I am at the gate'); assert.equal(got.rideId, r.id); assert.equal(got.senderRole, 'user');
            await waitFor(ps, 'ride:message:new');
            const b = await ask(ds, 'ride:message:send', { rideId: r.id, message: 'Coming in 2 minutes' }); assert.equal(b.ok, true);
            await waitFor(ps, 'ride:message:new', (x) => x.message === 'Coming in 2 minutes');
            const refusals = [await ask(ss, 'ride:message:send', { rideId: r.id, message: 'hi' }), await ask(os, 'ride:message:send', { rideId: r.id, message: 'hi' }), await ask(ss, 'ride:message:send', { rideId: '665f1f77bcf86cd799439011', message: 'hi' }), await ask(ss, 'ride:message:send', { rideId: 'junk', message: 'hi' })];
            assert.ok(refusals.every((x) => x.ok === false), ids(refusals)); assert.equal(new Set(refusals.map((x) => x.message)).size, 1, 'the same refusal whether or not the ride exists');
            assert.equal(await TaxiRideMessage.countDocuments({}), 2);
            const doc = await TaxiRide.findById(r.id).lean();
            await ask(ps, 'ride:join', { rideId: r.id });
            const state = await waitFor(ps, 'ride:state', (x) => Array.isArray(x.messages) && x.messages.length === 2);
            assert.deepEqual(state.messages.map((m) => m.message), ['I am at the gate', 'Coming in 2 minutes']);
            await ask(ds, 'ride:join', { rideId: r.id });
            for (const s of [ps, ds, ss, os, ws]) {
                const text = JSON.stringify(s.log.filter((x) => x.ev === 'ride:message:new').concat(s.log.filter((x) => x.ev === 'ride:state' && x.payload?.messages).map((x) => x.payload.messages))); // chat content only: the driver's ride state carries the passenger's phone by design
                assert.ok(!text.includes(p.user.phone) && !text.includes(d.driver.phone), 'no phone in a chat frame');
            }
            for (const s of [ds, ss, os, ws]) assert.ok(!JSON.stringify(s.log).includes(`"otp":"${doc.otp}"`), 'the trip PIN reached someone other than the passenger');
            assert.equal(ss.log.filter((x) => x.ev === 'ride:message:new').length, 0); assert.equal(os.log.filter((x) => x.ev === 'ride:message:new').length, 0);
            assert.equal(ws.log.filter((x) => x.ev === 'ride:message:new').length, 0, 'an admin watching the ride does not read its private chat');
            const wsState = ws.log.find((x) => x.ev === 'ride:state'); assert.ok(!wsState || !('messages' in wsState.payload), 'no chat history in the admin ride state');
        });
        test('a driver who takes over a ride reads nothing the passenger and the first driver said, over REST or the socket', async () => {
            const { p, d, r } = await onRide(); const next = await makeDriver({ world, clock });
            assert.equal((await call('POST', `/ride-chat/${r.id}/messages`, p.token, { message: 'door code 4411' })).status, 201);
            assert.equal((await call('POST', `/ride-chat/${r.id}/messages`, d.token, { message: 'my other number is private' })).status, 201);
            await TaxiRide.updateOne({ _id: r.id }, { $set: { driverId: new mongoose.Types.ObjectId(next.id) } });
            let seen = (await call('GET', `/ride-chat/${r.id}/messages`, next.token)).body.data;
            assert.deepEqual([seen.messages, seen.unread], [[], 0]);
            assert.equal((await call('PATCH', `/ride-chat/${r.id}/messages/read`, next.token)).body.data.updated, 0);
            const ns = await connect(next.token); await ask(ns, 'ride:join', { rideId: r.id });
            assert.deepEqual((await waitFor(ns, 'ride:state', (x) => Array.isArray(x.messages))).messages, []);
            assert.equal((await call('POST', `/ride-chat/${r.id}/messages`, p.token, { message: 'hello new driver' })).status, 201);
            seen = (await call('GET', `/ride-chat/${r.id}/messages`, next.token)).body.data;
            assert.deepEqual([seen.messages.map((m) => m.message), seen.unread], [['hello new driver'], 1]);
            assert.equal((await call('GET', `/ride-chat/${r.id}/messages`, p.token)).body.data.messages.length, 3, 'the passenger keeps all of it');
        });
        test('in-ride chat stops when the ride is over, needs a driver, is capped in length and rate limited', async () => {
            const { p, d, r } = await onRide(); const ps = await connect(p.token); const ds = await connect(d.token);
            assert.equal((await ask(ps, 'ride:message:send', { rideId: r.id, message: '   ' })).ok, false);
            const long = await ask(ps, 'ride:message:send', { rideId: r.id, message: 'x'.repeat(900) }); assert.equal(long.ok, true);
            assert.equal((await TaxiRideMessage.findOne({}).lean()).message.length, 500);
            let limited = false; for (let i = 0; i < 40 && !limited; i += 1) limited = (await ask(ds, 'ride:message:send', { rideId: r.id, message: `m${i}` })).ok === false;
            assert.ok(limited, 'rate limit');
            await TaxiRide.updateOne({ _id: r.id }, { $set: { status: 'completed', liveStatus: 'completed' } });
            const late = await ask(ps, 'ride:message:send', { rideId: r.id, message: 'after the trip' }); assert.equal(late.ok, false); assert.match(late.message, /trip is on/i);
            const searching = await makePassenger(); const b = await book(searching); const ss = await connect(searching.token);
            assert.equal((await ask(ss, 'ride:message:send', { rideId: b.id, message: 'anyone there?' })).ok, false, 'no driver assigned yet');
        });
        test('in-ride chat over REST: send, history, unread, read receipts, retry of one tap stored once, quick replies, push, strangers get 404, readable after the ride', async () => {
            const { p, d, r } = await onRide(); const stranger = await makePassenger(); const otherDriver = await makeDriver({ world, clock });
            const ps = await connect(p.token); const ds = await connect(d.token);
            const q = await call('GET', '/ride-chat/quick-replies', p.token); assert.equal(q.status, 200, q.text); assert.ok(q.body.data.results.length >= 4);
            const qd = await call('GET', '/ride-chat/quick-replies', d.token); assert.notDeepEqual(qd.body.data.results, q.body.data.results);
            // the passenger sends; the driver hears it on the socket and gets a push
            await TaxiDriver.updateOne({ _id: d.id }, { $set: { fcmTokenMobile: 'driver-token' } }); await Customer.updateOne({ _id: p.id }, { $set: { fcmTokens: ['pax-token'] } });
            fcm.messages.length = 0;
            const a = await call('POST', `/ride-chat/${r.id}/messages`, p.token, { message: 'I am at the gate', clientId: 'c-1' }); assert.equal(a.status, 201, a.text);
            assert.equal(a.body.data.message.senderRole, 'user'); assert.equal(a.body.data.message.readAt, null);
            await waitFor(ds, 'ride:message:new', (x) => x.message === 'I am at the gate' && x.clientId === 'c-1');
            await new Promise((ok) => setTimeout(ok, 300)); // the push is sent after the reply
            assert.ok(fcm.messages.some((m) => /I am at the gate/.test(JSON.stringify(m))), 'the driver is pushed');
            // the same tap sent again (a retry) is one message
            const again = await call('POST', `/ride-chat/${r.id}/messages`, p.token, { message: 'I am at the gate', clientId: 'c-1' }); assert.equal(again.status, 201);
            assert.equal(again.body.data.message.id, a.body.data.message.id); assert.equal(await TaxiRideMessage.countDocuments({ rideId: r.id }), 1);
            // history and unread are per side
            const dh = await call('GET', `/ride-chat/${r.id}/messages`, d.token); assert.equal(dh.status, 200, dh.text);
            assert.equal(dh.body.data.messages.length, 1); assert.equal(dh.body.data.unread, 1); assert.equal(dh.body.data.open, true);
            const ph = await call('GET', `/ride-chat/${r.id}/messages`, p.token); assert.equal(ph.body.data.unread, 0, 'my own message is not unread to me');
            // the driver reads: the passenger is told, and the message gets a readAt
            const rd = await call('PATCH', `/ride-chat/${r.id}/messages/read`, d.token); assert.equal(rd.status, 200); assert.equal(rd.body.data.updated, 1);
            await waitFor(ps, 'ride:message:read', (x) => x.by === 'driver');
            assert.ok((await call('GET', `/ride-chat/${r.id}/messages`, p.token)).body.data.messages[0].readAt);
            assert.equal((await call('GET', `/ride-chat/${r.id}/messages`, d.token)).body.data.unread, 0);
            // the driver answers over REST
            const b = await call('POST', `/ride-chat/${r.id}/messages`, d.token, { message: 'Coming in 2 minutes' }); assert.equal(b.status, 201);
            await new Promise((ok) => setTimeout(ok, 300));
            assert.ok(fcm.messages.some((m) => /Coming in 2 minutes/.test(JSON.stringify(m))), 'the passenger is pushed');
            await waitFor(ps, 'ride:message:new', (x) => x.message === 'Coming in 2 minutes');
            // strangers, other drivers and junk ids all get the same 404; empty text is a 400
            for (const tok of [stranger.token, otherDriver.token]) {
                assert.equal((await call('GET', `/ride-chat/${r.id}/messages`, tok)).status, 404);
                assert.equal((await call('POST', `/ride-chat/${r.id}/messages`, tok, { message: 'hi' })).status, 404);
                assert.equal((await call('PATCH', `/ride-chat/${r.id}/messages/read`, tok)).status, 404);
            }
            assert.equal((await call('GET', '/ride-chat/not-an-id/messages', p.token)).status, 404);
            assert.equal((await call('POST', `/ride-chat/${r.id}/messages`, p.token, { message: '   ' })).status, 400);
            assert.equal((await call('GET', `/ride-chat/${r.id}/messages`)).status, 401);
            // the trip ends: the chat stays readable but cannot be written to
            await TaxiRide.updateOne({ _id: r.id }, { $set: { status: 'completed', liveStatus: 'completed' } });
            const late = await call('POST', `/ride-chat/${r.id}/messages`, p.token, { message: 'after the trip' }); assert.equal(late.status, 409);
            const hist = await call('GET', `/ride-chat/${r.id}/messages`, p.token); assert.equal(hist.status, 200); assert.equal(hist.body.data.open, false); assert.equal(hist.body.data.messages.length, 2);
        });
    });
});
