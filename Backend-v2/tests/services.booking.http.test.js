import http from 'node:http';
import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestDb } from './helpers/testDb.js';
import { createApp } from '../apps/api/app.js';
import { modules } from '../src/registry.js';
import { createServiceProviderModule } from '../src/verticals/serviceProvider/serviceProvider.module.js';
import { createDispatch } from '../src/verticals/serviceProvider/domains/booking/dispatch.service.js';
import { signAccessToken } from '../src/core/auth/token.js';
import { AdminAccount, tokenRoleOf } from '../src/core/identity/admin.model.js';
import { hashPassword } from '../src/core/identity/password.js';
import { sessions, AuthSession } from '../src/core/auth/sessions.js';
import { Customer } from '../src/core/customers/customer.model.js';
import { SVWorker } from '../src/verticals/serviceProvider/domains/worker/worker.model.js';
import { SVCategory, SVService, SVZone } from '../src/verticals/serviceProvider/domains/catalog/catalog.models.js';
import { SVSettings } from '../src/verticals/serviceProvider/domains/settings/settings.model.js';
import { SVBooking, SVBookingRequest } from '../src/verticals/serviceProvider/domains/booking/booking.model.js';

const box = (a, b, c, d) => [{ latitude: a, longitude: c }, { latitude: a, longitude: d }, { latitude: b, longitude: d }, { latitude: b, longitude: c }];
const HOME = { text: '12 MG Road, Indore', lat: 22.72, lng: 75.86 };
const MIN = 60_000;

describe('services bookings: book, ask workers in waves, accept, slot lock, give up, cancel (real app, real replica set, fake clock)', () => {
    let closes = [];
    let db; let server; let root; let clock; let pushes; let dispatch; let sa; let seq = 0;
    let zone; let cat; let gas; let tap; let cust; let cust2; let custTok; let cust2Tok;
    const workers = {};
    let fakePush;
    const now = () => new Date(clock);

    before(async () => {
        db = await startTestDb();
        await Promise.all([SVWorker.init(), SVCategory.init(), SVService.init(), SVZone.init(), SVSettings.init(), SVBooking.init(), SVBookingRequest.init(), AuthSession.init(), AdminAccount.init(), Customer.init()]);
        fakePush = () => ({
            deliver: async (recipient, spec) => { pushes.push({ to: `${recipient.type}:${recipient.id}`, ...spec }); return { inbox: true }; },
            enqueue: async (targets, spec) => { closes.push({ targets, spec }); return { queued: true }; },
        });
        const push = fakePush;
        const mods = modules.map((m) => (m.name === 'services' ? createServiceProviderModule({ now, push }) : m));
        server = http.createServer(createApp({ modules: mods, healthCheck: async () => ({ status: 'UP' }), rateLimit: false }));
        await new Promise((r) => server.listen(0, r));
        root = `http://127.0.0.1:${server.address().port}/api/v1`;
    }, { timeout: 180000 });
    after(async () => { await new Promise((r) => server?.close(r)); await db?.stop(); });

    const call = async (method, path, { body, auth } = {}) => {
        const h = {};
        if (auth) h.authorization = `Bearer ${auth}`;
        if (body !== undefined) h['content-type'] = 'application/json';
        const res = await fetch(`${root}${path}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
        const text = await res.text();
        let json = null;
        try { json = JSON.parse(text); } catch { /* not JSON */ }
        return { status: res.status, body: json, text };
    };

    const makeWorker = (name, lat, over = {}) => SVWorker.create({
        name, phone: `98${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`, status: 'approved', city: 'Indore', address: 'x', serviceIds: [gas._id],
        isOnline: true, location: { type: 'Point', coordinates: [75.86, lat] }, lastSeenAt: new Date(clock - MIN), ...over,
    }).then((w) => ({ id: String(w._id), doc: w.toObject(), token: signAccessToken({ userId: String(w._id), role: 'WORKER' }) }));

    beforeEach(async () => {
        await db.clear();
        clock = new Date('2026-11-24T10:00:00Z').getTime();
        pushes = [];
        closes = [];
        dispatch = createDispatch({ now, push: fakePush }); // the test's own sweeper: same clock, same fake push
        zone = (await SVZone.create({ name: 'Indore', coordinates: box(22.6, 22.85, 75.7, 76.0) })).toObject();
        cat = (await SVCategory.create({ name: 'AC Repair' })).toObject();
        gas = (await SVService.create({ categoryId: cat._id, name: 'AC Gas Refill', pricePaise: 149900, durationMinutes: 60, maxQuantity: 3 })).toObject();
        tap = (await SVService.create({ categoryId: cat._id, name: 'Tap Repair', pricePaise: 29900, durationMinutes: 30 })).toObject();
        await SVSettings.create({ key: 'main', waveSeconds: 60, maxSearchMinutes: 5, slotBufferMinutes: 30 });
        cust = await Customer.create({ phone: '9000000001', name: 'Rahul' });
        cust2 = await Customer.create({ phone: '9000000002', name: 'Neha' });
        custTok = signAccessToken({ userId: String(cust._id), role: 'USER' });
        cust2Tok = signAccessToken({ userId: String(cust2._id), role: 'USER' });
        const admin = await AdminAccount.create({ name: 'Admin', email: `a${Math.random().toString(16).slice(2)}@example.com`, adminLevel: 'platform_superadmin', role: 'Superadmin', permissions: [], passwordHash: await hashPassword('Passw0rd!x') });
        sa = (await sessions.issue({ userId: String(admin._id), role: tokenRoleOf(admin) })).accessToken;
        // five workers at growing distance from HOME (22.72, 75.86); w1 is nearest
        for (const [k, lat] of [['w1', 22.7205], ['w2', 22.73], ['w3', 22.75], ['w4', 22.80], ['w5', 22.84]]) workers[k] = await makeWorker(k, lat);
    });

    // Each call differs a little (the address text), because the same body from the same customer within 10 seconds is ONE booking
    // (that is the double-tap protection, tested on its own below).
    const book = (over = {}, who = custTok) => call('POST', '/services/bookings', { auth: who, body: { serviceId: String(gas._id), quantity: 1, address: { ...HOME, text: `${HOME.text} #${seq += 1}` }, ...over } });
    const bookSame = (who = custTok) => call('POST', '/services/bookings', { auth: who, body: { serviceId: String(gas._id), quantity: 1, address: HOME } });
    const askedOf = async (bookingId) => (await SVBookingRequest.find({ bookingId }).sort({ wave: 1, distanceKm: 1 }).lean()).map((r) => Object.keys(workers).find((k) => workers[k].id === String(r.workerId)) || String(r.workerId));
    const pushedTo = (k) => pushes.filter((p) => p.to === `WORKER:${workers[k].id}`);
    const W = (k, method, path, body) => call(method, `/services/worker${path}`, { auth: workers[k].token, body });
    const tick = async (ms) => { clock += ms; await dispatch.sweep(); };

    test('a booking asks the 3 nearest eligible workers first, nearest first, and rings for an instant one', async () => {
        const far = await makeWorker('far', 28.6, { location: { type: 'Point', coordinates: [77.2, 28.6] } }); // online, but outside the zone
        await makeWorker('offline', 22.7201, { isOnline: false });
        await makeWorker('stale', 22.7202, { lastSeenAt: new Date(clock - 20 * MIN) });
        await makeWorker('other-service', 22.7203, { serviceIds: [tap._id] });
        await makeWorker('pending', 22.7204, { status: 'pending' });
        const r = await book();
        assert.equal(r.status, 201, r.text);
        const b = r.body.data;
        assert.equal(b.status, 'searching'); assert.equal(b.instant, true); assert.equal(b.total, 1499); assert.equal(b.service.name, 'AC Gas Refill'); assert.match(b.number, /^SV\d{6}[0-9A-F]{6}$/);
        assert.deepEqual(await askedOf(b.id), ['w1', 'w2', 'w3']);
        assert.equal(far.id && (await SVBookingRequest.countDocuments({ workerId: far.id })), 0);
        assert.equal(pushedTo('w1').length, 1); assert.equal(pushedTo('w1')[0].data.ring, '1'); assert.equal(pushedTo('w4').length, 0);
        const doc = await SVBooking.findById(b.id).lean();
        assert.equal(doc.wave, 1); assert.equal(String(doc.zoneId), String(zone._id)); assert.equal(doc.service.unitPricePaise, 149900); assert.equal(doc.totalPaise, 149900);
    });

    test('the request card: an instant job is a data-only push with the details; its pass can only pass on that job; the others are told when it is taken', async () => {
        const b = (await book()).body.data;
        const p = pushedTo('w1')[0];
        assert.equal(p.dataOnly, true);
        assert.equal(p.data.type, 'new_job'); assert.equal(p.data.bookingId, b.id); assert.equal(p.data.service, 'AC Gas Refill'); assert.equal(p.data.total, 1499);
        assert.ok(p.data.area.startsWith('12 MG Road')); assert.ok(p.data.km >= 0); assert.equal(p.data.expiresInSeconds, 60);
        assert.equal((await call('POST', '/services/worker/offers/refuse', { body: { pass: 'nonsense.pass' } })).status, 400);
        // the pass is signed with the test's clock in the past or future of the real one: it is read against the real time
        const { signPass } = await import('../src/core/notifications/offerPass.js');
        const pass = signPass({ scope: 'sv', id: b.id, who: workers.w1.id, expiresAt: new Date(Date.now() + 60_000) });
        assert.equal((await call('POST', '/services/worker/offers/refuse', { body: { pass } })).status, 200);
        assert.equal((await call('POST', '/services/worker/offers/refuse', { body: { pass } })).status, 200, 'a repeat is fine');
        assert.equal((await SVBookingRequest.findOne({ bookingId: b.id, workerId: workers.w1.id }).lean()).status, 'declined');
        assert.equal((await W('w2', 'POST', `/jobs/${b.id}/accept`)).status, 200);
        const closed = closes.filter((c) => c.spec.data.key === b.id).flatMap((c) => c.targets.map((t) => String(t.id)));
        assert.deepEqual(closed, [workers.w3.id], 'only the worker still asked is told');
    });

    test('the worker keeps this phone\'s push token fresh and can remove it', async () => {
        assert.equal((await W('w1', 'POST', '/fcm-token', { token: 'phone-1' })).status, 200);
        assert.equal((await W('w1', 'POST', '/fcm-token', { token: 'phone-1' })).status, 200);
        assert.deepEqual((await SVWorker.findById(workers.w1.id).lean()).fcmTokens, ['phone-1']);
        assert.equal((await W('w1', 'POST', '/fcm-token', {})).status, 400);
        assert.equal((await W('w1', 'DELETE', '/fcm-token', { token: 'phone-1' })).status, 200);
        assert.deepEqual((await SVWorker.findById(workers.w1.id).lean()).fcmTokens, []);
        assert.equal((await call('POST', '/services/worker/fcm-token', { body: { token: 'x' } })).status, 401);
    });

    test('waves: nothing new before the wave time; then the next 3; the same worker is never asked twice', async () => {
        const b = (await book()).body.data;
        await tick(30_000);
        assert.deepEqual(await askedOf(b.id), ['w1', 'w2', 'w3'], 'too early for wave 2');
        await tick(31_000);
        assert.deepEqual(await askedOf(b.id), ['w1', 'w2', 'w3', 'w4', 'w5'], 'wave 2 asks the 2 that are left');
        await tick(61_000);
        assert.equal((await SVBookingRequest.countDocuments({ bookingId: b.id })), 5);
        assert.equal(pushedTo('w1').length, 1, 'w1 was asked once');
        const doc = await SVBooking.findById(b.id).lean();
        assert.equal(doc.wave, 2);
    });

    test('the first worker to accept gets the job; the rest are told it is gone; two accepts at once give it to one', async () => {
        const b = (await book()).body.data;
        const [x, y] = await Promise.all([W('w1', 'POST', `/jobs/${b.id}/accept`), W('w2', 'POST', `/jobs/${b.id}/accept`)]);
        assert.deepEqual([x.status, y.status].sort(), [200, 409], `${x.text} ${y.text}`);
        const winner = x.status === 200 ? 'w1' : 'w2'; const loser = winner === 'w1' ? 'w2' : 'w1';
        const doc = await SVBooking.findById(b.id).lean();
        assert.equal(doc.status, 'accepted'); assert.equal(String(doc.workerId), workers[winner].id);
        const late = await W('w3', 'POST', `/jobs/${b.id}/accept`);
        assert.equal(late.status, 409); assert.equal(late.body.code ?? late.body.error?.code, 'JOB_GONE');
        assert.equal(await W(loser, 'POST', `/jobs/${b.id}/accept`).then((r) => r.status), 409);
        assert.equal((await W(winner, 'POST', `/jobs/${b.id}/accept`)).status, 200, 'a repeat tap by the winner is fine');
        assert.equal((await SVBookingRequest.findOne({ bookingId: b.id, workerId: workers.w3.id }).lean()).status, 'lost');
        const mine = await call('GET', `/services/bookings/${b.id}`, { auth: custTok });
        assert.equal(mine.body.data.status, 'accepted'); assert.equal(mine.body.data.worker.name, winner);
        assert.ok(pushes.some((p) => p.to === `USER:${cust._id}` && /confirmed/i.test(p.title)), 'the customer is told');
        assert.equal((await W('w5', 'POST', `/jobs/${b.id}/accept`)).status, 403, 'a worker who was never asked cannot take it');
    });

    test('a worker sees the jobs asked of them with distance and ring, may pass, and the customer\'s phone is hidden until they hold the job', async () => {
        const b = (await book()).body.data;
        const list = await W('w1', 'GET', '/jobs/requests');
        assert.equal(list.status, 200, list.text);
        assert.equal(list.body.data.requests.length, 1);
        const j = list.body.data.requests[0];
        assert.equal(j.id, b.id); assert.equal(j.ring, true); assert.equal(j.customer, null); assert.ok(j.distanceKm >= 0); assert.equal(j.total, 1499);
        assert.equal((await W('w4', 'GET', '/jobs/requests')).body.data.requests.length, 0, 'w4 was not asked');
        assert.equal((await W('w1', 'POST', `/jobs/${b.id}/decline`)).status, 200);
        assert.equal((await W('w1', 'GET', '/jobs/requests')).body.data.requests.length, 0);
        const again = await W('w1', 'POST', `/jobs/${b.id}/accept`);
        assert.equal(again.status, 409, 'a job that was passed on cannot be taken'); assert.equal(again.body.code ?? again.body.error?.code, 'PASSED');
        assert.equal((await W('w2', 'POST', `/jobs/${b.id}/accept`)).status, 200);
        const mine = (await W('w2', 'GET', '/jobs')).body.data.jobs;
        assert.equal(mine.length, 1); assert.deepEqual(mine[0].customer, { name: 'Rahul', phone: '9000000001' });
    });

    test('nobody accepts in the admin\'s search time: the booking ends as no_worker and a late accept is refused', async () => {
        const b = (await book()).body.data;
        await tick(6 * MIN);
        const doc = await SVBooking.findById(b.id).lean();
        assert.equal(doc.status, 'no_worker'); assert.equal(doc.cancelledBy, 'system');
        assert.equal((await SVBookingRequest.countDocuments({ bookingId: b.id, status: 'sent' })), 0);
        assert.equal((await W('w1', 'POST', `/jobs/${b.id}/accept`)).status, 409);
        assert.ok(pushes.some((p) => p.to === `USER:${cust._id}` && /no professional/i.test(p.title)));
        assert.equal((await W('w1', 'GET', '/jobs/requests')).body.data.requests.length, 0);
    });

    test('with nobody online the booking waits (no empty wave) and a worker who comes online later is asked', async () => {
        await SVWorker.updateMany({}, { $set: { isOnline: false } });
        const b = (await book()).body.data;
        assert.equal((await SVBooking.findById(b.id).lean()).wave, 0);
        const on = await W('w3', 'POST', '/online', { online: true, lat: 22.75, lng: 75.86 });
        assert.equal(on.status, 200, on.text); assert.equal(on.body.data.online, true);
        await tick(10_000);
        assert.deepEqual(await askedOf(b.id), ['w3']);
        assert.equal((await W('w3', 'POST', '/online', { online: true })).status, 400, 'going online needs a place');
        assert.equal((await W('w3', 'POST', '/online', { online: false })).body.data.online, false);
    });

    test('a scheduled booking asks silently, is checked for lead time, and locks the accepting worker\'s time', async () => {
        const at = (h) => new Date(clock + h * 3600_000).toISOString();
        assert.equal((await book({ scheduledFor: at(0.2) })).status, 400, 'less than 30 minutes ahead');
        assert.equal((await book({ scheduledFor: at(24 * 31) })).status, 400, 'more than 30 days ahead');
        assert.equal((await book({ scheduledFor: 'tomorrow' })).status, 400);
        const a = (await book({ scheduledFor: at(5) })).body.data;
        assert.equal(a.instant, false);
        assert.equal(pushedTo('w1')[0].data.ring, '0', 'scheduled: no ring');
        assert.equal((await W('w1', 'POST', `/jobs/${a.id}/accept`)).status, 200);
        // 5h..6h is w1's now (+30 min gap each side). A booking at 5:30 overlaps: w1 is not asked; a booking at 8h is fine.
        pushes.length = 0;
        const overlap = (await book({ scheduledFor: at(5.5) }, cust2Tok)).body.data;
        assert.ok(!(await askedOf(overlap.id)).includes('w1'), 'w1 is busy then');
        assert.deepEqual(await askedOf(overlap.id), ['w2', 'w3', 'w4']);
        const later = (await book({ scheduledFor: at(8) }, cust2Tok)).body.data;
        assert.ok((await askedOf(later.id)).includes('w1'), 'w1 is free at 8h');
        // a request that was already open still cannot be taken once it clashes
        const clash = await W('w2', 'POST', `/jobs/${overlap.id}/accept`);
        assert.equal(clash.status, 200, 'w2 is free then');
        assert.equal((await W('w1', 'POST', `/jobs/${later.id}/accept`)).status, 200, 'w1 takes the 8h job (the gap is respected)');
    });

    test('booking slots: admin days and arrival windows (India time); the window end is kept on the booking', async () => {
        // the clock is 10:00Z = 15:30 IST: today still has 16:00-18:00 and 18:00-20:00 (30 minutes ahead at least)
        const res = await call('GET', '/services/bookings/slots', { auth: custTok });
        assert.equal(res.status, 200, res.text);
        const { days, daysAhead } = res.body.data;
        assert.equal(daysAhead, 10); assert.equal(days.length, 10);
        assert.equal(days[0].label, 'Today');
        assert.deepEqual(days[0].windows.map((w) => w.label), ['4:00 pm - 6:00 pm', '6:00 pm - 8:00 pm']);
        assert.equal(days[1].windows.length, 6);
        const w = days[1].windows[2]; // tomorrow 12:00-14:00 IST
        const b = (await book({ scheduledFor: w.start })).body.data;
        assert.equal(b.scheduledFor, w.start); assert.equal(b.scheduledUntil, w.end);
        const past = new Date(clock + 11 * 86_400_000).toISOString();
        assert.equal((await book({ scheduledFor: past })).status, 400, 'beyond the 10 admin days');
        await SVSettings.updateOne({ key: 'main' }, { $set: { bookingDaysAhead: 3, timeWindows: [{ start: '13:00', end: '15:00', active: true }, { start: '09:00', end: '11:00', active: false }] } });
        const after = (await call('GET', '/services/bookings/slots', { auth: custTok })).body.data;
        assert.deepEqual(after.days.map((d) => d.windows.map((x) => x.label).join()), ['1:00 pm - 3:00 pm', '1:00 pm - 3:00 pm'], '13:00 today is gone; 3 days; the switched-off window is hidden');
        assert.equal((await book({ scheduledFor: days[5].windows[0].start })).status, 400, 'day 6 is now too far');
    });

    test('a worker cannot take two jobs at the same time, even when both accepts arrive together', async () => {
        const at = new Date(clock + 5 * 3600_000).toISOString();
        const a = (await book({ scheduledFor: at })).body.data;
        const c = (await book({ scheduledFor: at }, cust2Tok)).body.data;
        const [x, y] = await Promise.all([W('w1', 'POST', `/jobs/${a.id}/accept`), W('w1', 'POST', `/jobs/${c.id}/accept`)]);
        assert.deepEqual([x.status, y.status].sort(), [200, 409], `${x.text} ${y.text}`);
        const held = await SVBooking.countDocuments({ workerId: workers.w1.id, status: 'accepted' });
        assert.equal(held, 1, 'exactly one job is held');
        const loserId = x.status === 200 ? c.id : a.id;
        const back = await SVBooking.findById(loserId).lean();
        assert.equal(back.status, 'searching'); assert.equal(back.workerId, null, 'the job went back to the search');
    });

    test('the customer cancels: free while searching or accepted; the workers asked are released; a repeat is fine; not once on the way', async () => {
        const b = (await book()).body.data;
        const c1 = await call('POST', `/services/bookings/${b.id}/cancel`, { auth: custTok, body: { reason: 'Changed my mind' } });
        assert.equal(c1.status, 200, c1.text); assert.equal(c1.body.data.status, 'cancelled'); assert.equal(c1.body.data.cancelReason, 'Changed my mind');
        assert.equal((await SVBookingRequest.countDocuments({ bookingId: b.id, status: 'sent' })), 0);
        assert.equal((await W('w1', 'POST', `/jobs/${b.id}/accept`)).status, 409);
        assert.equal((await call('POST', `/services/bookings/${b.id}/cancel`, { auth: custTok })).status, 200, 'a repeat tap');

        const b2 = (await book()).body.data;
        assert.equal((await W('w1', 'POST', `/jobs/${b2.id}/accept`)).status, 200);
        pushes.length = 0;
        assert.equal((await call('POST', `/services/bookings/${b2.id}/cancel`, { auth: custTok })).status, 200, 'cancel after accept is free');
        assert.ok(pushes.some((p) => p.to === `WORKER:${workers.w1.id}` && /cancelled/i.test(p.title)), 'the worker is told');
        assert.equal((await W('w1', 'GET', '/jobs')).body.data.jobs.length, 0);

        const b3 = (await book()).body.data;
        await W('w1', 'POST', `/jobs/${b3.id}/accept`);
        await SVBooking.updateOne({ _id: b3.id }, { $set: { status: 'in_progress' } }); // the work has started: no cancelling here (before that it is allowed, with the admin's charge)
        const late = await call('POST', `/services/bookings/${b3.id}/cancel`, { auth: custTok });
        assert.equal(late.status, 409); assert.equal(late.body.code ?? late.body.error?.code, 'CANNOT_CANCEL');
        assert.equal((await call('POST', `/services/bookings/${b3.id}/cancel`, { auth: cust2Tok })).status, 404, 'not someone else\'s booking');
    });

    test('the customer lists, filters and reads their own bookings only', async () => {
        const a = (await book()).body.data;
        const other = (await book({}, cust2Tok)).body.data;
        await call('POST', `/services/bookings/${a.id}/cancel`, { auth: custTok });
        const all = (await call('GET', '/services/bookings', { auth: custTok })).body.data.bookings;
        assert.deepEqual(all.map((x) => x.id), [a.id]);
        assert.equal((await call('GET', '/services/bookings?scope=past', { auth: custTok })).body.data.bookings.length, 1);
        assert.equal((await call('GET', '/services/bookings?scope=active', { auth: custTok })).body.data.bookings.length, 0);
        assert.equal((await call('GET', `/services/bookings/${other.id}`, { auth: custTok })).status, 404);
        assert.equal((await call('GET', '/services/bookings/not-an-id', { auth: custTok })).status, 400);
        assert.equal((await call('GET', '/services/bookings')).status, 401);
        assert.equal((await call('GET', '/services/bookings', { auth: workers.w1.token })).status, 403, 'a worker is not a customer');
    });

    test('bad bookings: outside the zones, too many units, no service, bad address, a switched-off service, too many open searches', async () => {
        assert.equal((await book({ address: { text: 'Mumbai', lat: 19.07, lng: 72.87 } })).status, 400, 'outside every zone');
        assert.equal((await book({ quantity: 4 })).status, 400, 'more than the admin allows');
        assert.equal((await book({ quantity: 0 })).status, 400);
        assert.equal((await book({ serviceId: 'nope' })).status, 400);
        assert.equal((await book({ address: { text: 'x', lat: 22.7, lng: 75.8 } })).status, 400, 'address too short');
        assert.equal((await book({ address: { text: 'Somewhere', lat: 200, lng: 75.8 } })).status, 400);
        assert.equal((await book({ serviceId: String(tap._id), scheduledFor: null })).status, 201, 'null means now');
        await SVService.updateOne({ _id: gas._id }, { $set: { status: 'inactive' } });
        assert.equal((await book()).status, 404, 'a switched-off service cannot be booked');
        await SVService.updateOne({ _id: gas._id }, { $set: { status: 'active' } });
        assert.equal((await book({ quantity: 1, scheduledFor: new Date(clock + 3 * 3600_000).toISOString() })).status, 201);
        assert.equal((await book({ scheduledFor: new Date(clock + 9 * 3600_000).toISOString() })).status, 201);
        const many = await book({ scheduledFor: new Date(clock + 20 * 3600_000).toISOString() });
        assert.equal(many.status, 429, 'a fourth open search');
    });

    test('a double tap books once', async () => {
        const [a, b] = await Promise.all([bookSame(), bookSame()]);
        assert.ok([a.status, b.status].includes(201), `${a.text} ${b.text}`);
        assert.equal(await SVBooking.countDocuments({ customerId: cust._id }), 1);
        await bookSame();
        assert.equal(await SVBooking.countDocuments({ customerId: cust._id }), 1, 'a third tap does not make a second booking either');
    });

    test('admin: list with counts and filters, detail with everyone asked, cancel once; sub-admins need sv_bookings', async () => {
        const a = (await book()).body.data;
        await W('w2', 'POST', `/jobs/${a.id}/accept`);
        const b = (await book({}, cust2Tok)).body.data;
        const A = (m, p, body, t = sa) => call(m, `/services/admin${p}`, { auth: t, body });
        const list = await A('GET', '/bookings');
        assert.equal(list.status, 200, list.text); assert.equal(list.body.data.total, 2); assert.equal(list.body.data.counts.accepted, 1); assert.equal(list.body.data.counts.searching, 1);
        assert.equal((await A('GET', '/bookings?status=accepted')).body.data.bookings[0].worker.name, 'w2');
        assert.equal((await A('GET', '/bookings?search=neha')).body.data.bookings.length, 1);
        assert.equal((await A('GET', `/bookings?search=${a.number}`)).body.data.bookings.length, 1);
        const one = await A('GET', `/bookings/${b.id}`);
        // w2 holds the first booking (its time plus the gap overlaps this one), so it is not asked
        assert.deepEqual(one.body.data.asked.map((x) => x.name), ['w1', 'w3', 'w4']); assert.equal(one.body.data.booking.customer.name, 'Neha');
        assert.equal((await A('POST', `/bookings/${b.id}/cancel`, {})).status, 400, 'a reason is required');
        assert.equal((await A('POST', `/bookings/${b.id}/cancel`, { reason: 'Customer asked by phone' })).status, 200);
        assert.equal((await A('POST', `/bookings/${b.id}/cancel`, { reason: 'Customer asked by phone' })).status, 409);
        assert.ok(pushes.some((p) => p.to === `USER:${cust2._id}` && /cancelled/i.test(p.title)));
        const none = await AdminAccount.create({ name: 'S', email: `s${Math.random().toString(16).slice(2)}@example.com`, adminLevel: 'subadmin', role: 'Admin', permissions: ['sv_catalog.read'], passwordHash: await hashPassword('Passw0rd!x') });
        const tok = (await sessions.issue({ userId: String(none._id), role: tokenRoleOf(none) })).accessToken;
        assert.equal((await A('GET', '/bookings', undefined, tok)).status, 403);
    });
});
