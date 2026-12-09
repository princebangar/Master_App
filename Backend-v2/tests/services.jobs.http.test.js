import http from 'node:http';
import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestDb } from './helpers/testDb.js';
import { createApp } from '../apps/api/app.js';
import { modules } from '../src/registry.js';
import { createServiceProviderModule } from '../src/verticals/serviceProvider/serviceProvider.module.js';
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

describe('services jobs: on the way, start code, extra work, completion code (real app, real replica set, fake clock)', () => {
    let db; let server; let root; let clock; let pushes; let sa; let seq = 0;
    let gas; let cust; let cust2; let custTok; let cust2Tok; let w1; let w2;
    const now = () => new Date(clock);

    before(async () => {
        db = await startTestDb();
        await Promise.all([SVWorker.init(), SVCategory.init(), SVService.init(), SVZone.init(), SVSettings.init(), SVBooking.init(), SVBookingRequest.init(), AuthSession.init(), AdminAccount.init(), Customer.init()]);
        const push = () => ({ deliver: async (recipient, spec) => { pushes.push({ to: `${recipient.type}:${recipient.id}`, ...spec }); return { inbox: true }; } });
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
        return { status: res.status, body: json, text, code: json?.code ?? json?.error?.code };
    };
    const makeWorker = (name, lat) => SVWorker.create({
        name, phone: `98${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`, status: 'approved', city: 'Indore', address: 'x', serviceIds: [gas._id],
        isOnline: true, location: { type: 'Point', coordinates: [75.86, lat] }, lastSeenAt: new Date(clock - MIN),
    }).then((w) => ({ id: String(w._id), token: signAccessToken({ userId: String(w._id), role: 'WORKER' }) }));

    beforeEach(async () => {
        await db.clear();
        clock = new Date('2026-11-24T10:00:00Z').getTime();
        pushes = [];
        await SVZone.create({ name: 'Indore', coordinates: box(22.6, 22.85, 75.7, 76.0) });
        const cat = await SVCategory.create({ name: 'AC Repair' });
        gas = (await SVService.create({ categoryId: cat._id, name: 'AC Gas Refill', pricePaise: 149900, durationMinutes: 60, maxQuantity: 3 })).toObject();
        await SVSettings.create({ key: 'main', waveSeconds: 60, maxSearchMinutes: 5, slotBufferMinutes: 30 });
        cust = await Customer.create({ phone: '9000000001', name: 'Rahul' });
        cust2 = await Customer.create({ phone: '9000000002', name: 'Neha' });
        custTok = signAccessToken({ userId: String(cust._id), role: 'USER' });
        cust2Tok = signAccessToken({ userId: String(cust2._id), role: 'USER' });
        const admin = await AdminAccount.create({ name: 'Admin', email: `a${Math.random().toString(16).slice(2)}@example.com`, adminLevel: 'platform_superadmin', role: 'Superadmin', permissions: [], passwordHash: await hashPassword('Passw0rd!x') });
        sa = (await sessions.issue({ userId: String(admin._id), role: tokenRoleOf(admin) })).accessToken;
        w1 = await makeWorker('w1', 22.7205);
        w2 = await makeWorker('w2', 22.73);
    });

    const book = (over = {}, who = custTok) => call('POST', '/services/bookings', { auth: who, body: { serviceId: String(gas._id), quantity: 1, address: { ...HOME, text: `${HOME.text} #${seq += 1}` }, ...over } });
    const J = (w, method, path, body) => call(method, `/services/worker/jobs${path}`, { auth: w.token, body });
    const mine = (id, who = custTok) => call('GET', `/services/bookings/${id}`, { auth: who });
    const customerPushes = () => pushes.filter((p) => p.to === `USER:${cust._id}`);
    /** A booking that w1 has accepted. */
    const accepted = async (over) => {
        const b = (await book(over)).body.data;
        assert.equal((await J(w1, 'POST', `/${b.id}/accept`)).status, 200);
        return b.id;
    };
    const upTo = async (id, step) => {
        const order = ['on-the-way', 'arrived', 'start', 'work-done'];
        for (const s of order.slice(0, order.indexOf(step) + 1)) {
            const body = s === 'start' ? { code: (await mine(id)).body.data.codes.start } : undefined;
            const r = await J(w1, 'POST', `/${id}/${s}`, body);
            assert.equal(r.status, 200, `${s}: ${r.text}`);
        }
    };

    test('the whole job: set off, arrive, start with the customer\'s code, extra work approved, finish, complete with the second code', async () => {
        const id = await accepted();
        const c0 = (await mine(id)).body.data;
        assert.equal(c0.status, 'accepted'); assert.match(c0.codes.start, /^\d{4}$/); assert.equal(c0.codes.completion, null, 'the completion code is not shown yet');
        const jobs = (await call('GET', '/services/worker/jobs', { auth: w1.token })).body.data.jobs;
        assert.equal(JSON.stringify(jobs).includes(c0.codes.start), false, 'the worker never sees a code'); assert.equal(jobs[0].codes, undefined);

        assert.equal((await J(w1, 'POST', `/${id}/on-the-way`)).body.data.status, 'on_the_way');
        assert.equal((await J(w1, 'POST', `/${id}/arrived`)).body.data.status, 'arrived');
        const wrong = await J(w1, 'POST', `/${id}/start`, { code: c0.codes.start === '1234' ? '4321' : '1234' });
        assert.equal(wrong.status, 400); assert.equal(wrong.code, 'WRONG_CODE');
        assert.equal((await J(w1, 'POST', `/${id}/start`, { code: 'abc' })).status, 400, 'a code is 4 digits');
        const started = await J(w1, 'POST', `/${id}/start`, { code: c0.codes.start });
        assert.equal(started.status, 200, started.text); assert.equal(started.body.data.status, 'in_progress');

        const add = await J(w1, 'POST', `/${id}/extras`, { title: 'Replace capacitor', amount: 600 });
        assert.equal(add.status, 200, add.text); assert.equal(add.body.data.extras[0].status, 'pending');
        const blocked = await J(w1, 'POST', `/${id}/work-done`);
        assert.equal(blocked.status, 409); assert.equal(blocked.code, 'EXTRA_PENDING');
        const seen = (await mine(id)).body.data;
        assert.equal(seen.extras[0].title, 'Replace capacitor'); assert.equal(seen.extrasTotal, 0, 'not charged until approved'); assert.equal(seen.finalTotal, 1499);
        const ok = await call('POST', `/services/bookings/${id}/extras/${seen.extras[0].id}/approve`, { auth: custTok });
        assert.equal(ok.status, 200, ok.text); assert.equal(ok.body.data.extrasTotal, 600); assert.equal(ok.body.data.finalTotal, 2099);

        const done = await J(w1, 'POST', `/${id}/work-done`);
        assert.equal(done.status, 200, done.text); assert.equal(done.body.data.status, 'work_done');
        const c1 = (await mine(id)).body.data;
        assert.match(c1.codes.completion, /^\d{4}$/); assert.equal(c1.codes.start, null, 'the start code is no longer needed');
        const badEnd = await J(w1, 'POST', `/${id}/complete`, { code: c1.codes.completion === '1234' ? '4321' : '1234' });
        assert.equal(badEnd.code, 'WRONG_CODE');
        const fin = await J(w1, 'POST', `/${id}/complete`, { code: c1.codes.completion });
        assert.equal(fin.status, 200, fin.text); assert.equal(fin.body.data.status, 'completed'); assert.equal(fin.body.data.finalTotal, 2099);
        const end = (await mine(id)).body.data;
        assert.equal(end.status, 'completed'); assert.equal(end.codes.start, null); assert.equal(end.codes.completion, null, 'no code once it is over');
        assert.equal((await SVBooking.findById(id).lean()).finalPaise, 209900, 'the final price is fixed in paise');
        const titles = customerPushes().map((p) => p.title);
        for (const t of [/on the way/i, /arrived/i, /extra work/i, /finished/i, /completed/i]) assert.ok(titles.some((x) => t.test(x)), `the customer was told: ${t}`);
        assert.ok(pushes.some((p) => p.to === `WORKER:${w1.id}` && /approved/i.test(p.title)), 'the worker hears the approval');
    });

    test('steps only go in order, only for the worker who holds the job; a repeated tap is harmless and does not notify twice', async () => {
        const id = await accepted();
        for (const [path, body] of [['arrived'], ['start', { code: '1234' }], ['work-done'], ['complete', { code: '1234' }], ['extras', { title: 'Something', amount: 10 }]]) {
            const r = await J(w1, 'POST', `/${id}/${path}`, body);
            assert.equal(r.status, 409, `${path} too early: ${r.text}`); assert.equal(r.code, 'BAD_STATE');
        }
        assert.equal((await J(w2, 'POST', `/${id}/on-the-way`)).status, 404, 'another worker cannot touch it');
        assert.equal((await J(w1, 'POST', '/nope/on-the-way')).status, 400);
        await J(w1, 'POST', `/${id}/on-the-way`);
        const again = await J(w1, 'POST', `/${id}/on-the-way`);
        assert.equal(again.status, 200); assert.equal(again.body.data.status, 'on_the_way');
        assert.equal(customerPushes().filter((p) => /on the way/i.test(p.title)).length, 1, 'told once');
        await J(w1, 'POST', `/${id}/arrived`);
        assert.equal((await J(w1, 'POST', `/${id}/arrived`)).status, 200);
        assert.equal((await call('POST', `/services/worker/jobs/${id}/on-the-way`, { auth: custTok })).status, 403, 'a customer is not a worker');
    });

    test('a job for later cannot be started more than 90 minutes early; inside that window it can', async () => {
        const at = new Date(clock + 5 * 3600_000).toISOString();
        const b = (await book({ scheduledFor: at })).body.data;
        await J(w1, 'POST', `/${b.id}/accept`);
        const early = await J(w1, 'POST', `/${b.id}/on-the-way`);
        assert.equal(early.status, 409); assert.equal(early.code, 'TOO_EARLY');
        clock += 4 * 3600_000; // an hour before the job
        assert.equal((await J(w1, 'POST', `/${b.id}/on-the-way`)).status, 200);
    });

    test('five wrong codes lock the booking\'s codes for 15 minutes, even for the right code; then it works again', async () => {
        const id = await accepted();
        await J(w1, 'POST', `/${id}/on-the-way`); await J(w1, 'POST', `/${id}/arrived`);
        const right = (await mine(id)).body.data.codes.start;
        const wrongCode = right === '1111' ? '2222' : '1111';
        for (let i = 0; i < 4; i += 1) assert.equal((await J(w1, 'POST', `/${id}/start`, { code: wrongCode })).code, 'WRONG_CODE');
        const fifth = await J(w1, 'POST', `/${id}/start`, { code: wrongCode });
        assert.equal(fifth.status, 429); assert.equal(fifth.code, 'CODE_LOCKED');
        assert.equal((await J(w1, 'POST', `/${id}/start`, { code: right })).status, 429, 'locked even for the right code');
        clock += 16 * MIN;
        assert.equal((await J(w1, 'POST', `/${id}/start`, { code: right })).status, 200, 'after the lock');
    });

    test('extra work: declined is not charged, taken back stays out, amounts are checked, ten at most, answers are final', async () => {
        const id = await accepted();
        await upTo(id, 'start');
        const X = (body) => J(w1, 'POST', `/${id}/extras`, body);
        for (const bad of [{ title: 'ab', amount: 10 }, { title: 'Valid title', amount: 0 }, { title: 'Valid title', amount: -5 }, { title: 'Valid title', amount: 10.123 }, { title: 'Valid title', amount: 60000 }, { title: 'Valid title', amount: '1e3' }, {}]) {
            assert.equal((await X(bad)).status, 400, JSON.stringify(bad));
        }
        const a = (await X({ title: 'Extra pipe', amount: 250.5 })).body.data.extras[0];
        assert.equal(a.amount, 250.5);
        assert.equal((await call('POST', `/services/bookings/${id}/extras/${a.id}/approve`, { auth: cust2Tok })).status, 404, 'not another customer\'s booking');
        const no = await call('POST', `/services/bookings/${id}/extras/${a.id}/reject`, { auth: custTok });
        assert.equal(no.status, 200); assert.equal(no.body.data.extrasTotal, 0); assert.equal(no.body.data.extras[0].status, 'rejected');
        assert.equal((await call('POST', `/services/bookings/${id}/extras/${a.id}/reject`, { auth: custTok })).status, 200, 'a repeat tap');
        const flip = await call('POST', `/services/bookings/${id}/extras/${a.id}/approve`, { auth: custTok });
        assert.equal(flip.status, 409, 'an answer is final'); assert.equal(flip.code, 'BAD_STATE');

        const b = (await X({ title: 'Second extra', amount: 100 })).body.data.extras.find((e) => e.status === 'pending');
        assert.equal((await J(w1, 'DELETE', `/${id}/extras/${b.id}`)).body.data.extras.find((e) => e.id === b.id).status, 'withdrawn');
        assert.equal((await J(w1, 'DELETE', `/${id}/extras/${b.id}`)).status, 200, 'a repeat tap');
        assert.equal((await call('POST', `/services/bookings/${id}/extras/${b.id}/approve`, { auth: custTok })).status, 409, 'cannot approve what was taken back');
        assert.equal((await J(w1, 'DELETE', `/${id}/extras/${a.id}`)).status, 409, 'cannot take back an answered extra');
        for (let i = 0; i < 8; i += 1) assert.equal((await X({ title: `Item number ${i}`, amount: 10 })).status, 200);
        const eleventh = await X({ title: 'One too many', amount: 10 });
        assert.equal(eleventh.status, 400); assert.equal(eleventh.code, 'TOO_MANY_EXTRAS');
        // ten are pending now; finishing needs them answered
        assert.equal((await J(w1, 'POST', `/${id}/work-done`)).code, 'EXTRA_PENDING');
    });

    test('a customer who declined every extra is charged the booking price only; a rejected extra does not block finishing', async () => {
        const id = await accepted();
        await upTo(id, 'start');
        const e = (await J(w1, 'POST', `/${id}/extras`, { title: 'Premium part', amount: 900 })).body.data.extras[0];
        await call('POST', `/services/bookings/${id}/extras/${e.id}/reject`, { auth: custTok });
        assert.equal((await J(w1, 'POST', `/${id}/work-done`)).status, 200);
        const code = (await mine(id)).body.data.codes.completion;
        const fin = await J(w1, 'POST', `/${id}/complete`, { code });
        assert.equal(fin.body.data.finalTotal, 1499);
        assert.equal((await J(w1, 'POST', `/${id}/complete`, { code })).status, 200, 'a repeat tap on a finished job');
        assert.equal((await J(w1, 'POST', `/${id}/extras`, { title: 'Too late', amount: 5 })).status, 409, 'nothing can be added after it ends');
        assert.equal((await call('POST', `/services/bookings/${id}/cancel`, { auth: custTok })).status, 409, 'a finished job cannot be cancelled');
    });

    test('the codes are customer-only: the admin\'s view and the booking list never carry them; an old booking without codes gets them on first look', async () => {
        const id = await accepted();
        const adm = await call('GET', `/services/admin/bookings/${id}`, { auth: sa });
        assert.equal(adm.status, 200); assert.equal(JSON.stringify(adm.body).includes('"start":"'), false); assert.equal(adm.body.data.booking.codes, null);
        const list = (await call('GET', '/services/bookings', { auth: custTok })).body.data.bookings[0];
        assert.equal(list.codes, null, 'a list never shows a code');
        await SVBooking.collection.updateOne({ _id: new (await import('mongoose')).default.Types.ObjectId(id) }, { $unset: { codes: '' } });
        const lazy = (await mine(id)).body.data;
        assert.match(lazy.codes.start, /^\d{4}$/, 'made on first look');
        assert.equal((await mine(id)).body.data.codes.start, lazy.codes.start, 'and then the same one');
        assert.equal(adm.body.data.booking.extras.length, 0);
    });
    test('live tracking: hidden until the worker sets off, then place + distance + estimate, old when not updated, gone once the work begins', async () => {
        const id = await accepted();
        const T = (who = custTok) => call('GET', `/services/bookings/${id}/tracking`, { auth: who });
        const before = await T();
        assert.equal(before.status, 200, before.text); assert.equal(before.body.data.visible, false); assert.equal(before.body.data.worker, null, 'no place before the worker sets off');
        const at = (lat) => call('POST', '/services/worker/location', { auth: w1.token, body: { lat, lng: 75.86 } });
        assert.equal((await at(22.7205)).status, 200);
        assert.equal((await T()).body.data.visible, false, 'accepted is not on the way yet');
        await J(w1, 'POST', `/${id}/on-the-way`);

        assert.equal((await at(22.78)).status, 200);
        const far = (await T()).body.data;
        assert.equal(far.visible, true); assert.equal(far.status, 'on_the_way'); assert.equal(far.estimate, true);
        assert.deepEqual(far.destination, { lat: HOME.lat, lng: HOME.lng });
        assert.ok(Math.abs(far.worker.lat - 22.78) < 1e-9 && far.worker.stale === false);
        assert.ok(far.distanceKm > 8 && far.distanceKm < 10, `about 6.7 km straight x 1.4: ${far.distanceKm}`);
        assert.ok(far.etaMinutes >= 20 && far.etaMinutes <= 24, `about 22 min: ${far.etaMinutes}`);
        assert.equal(JSON.stringify(far).includes('phone'), false, 'nothing personal travels with the point');

        await at(22.725);
        const near = (await T()).body.data;
        assert.ok(near.distanceKm < far.distanceKm && near.etaMinutes < far.etaMinutes, 'closer means a shorter estimate');

        clock += 3 * MIN; // no update for 3 minutes
        assert.equal((await T()).body.data.worker.stale, true);

        await J(w1, 'POST', `/${id}/arrived`);
        const here = (await T()).body.data;
        assert.equal(here.status, 'arrived'); assert.equal(here.etaMinutes, 0);

        const adm = await call('GET', `/services/admin/bookings/${id}`, { auth: sa });
        assert.ok(Math.abs(adm.body.data.booking.workerLocation.lat - 22.725) < 1e-9, 'the admin sees where the worker is');

        const code = (await mine(id)).body.data.codes.start;
        await J(w1, 'POST', `/${id}/start`, { code });
        const gone = (await T()).body.data;
        assert.equal(gone.visible, false); assert.equal(gone.worker, null, 'once the work begins there is nothing to follow');
        assert.equal((await call('GET', `/services/admin/bookings/${id}`, { auth: sa })).body.data.booking.workerLocation !== null, true, 'the admin still sees an in-progress job');
        const ongoing = (await call('GET', '/services/admin/bookings?status=ongoing', { auth: sa })).body.data;
        assert.ok(ongoing.bookings.some((b) => b.id === id), 'an in-progress job is listed under "ongoing"');
        assert.ok(ongoing.bookings.every((b) => ['accepted', 'on_the_way', 'arrived', 'in_progress', 'work_done'].includes(b.status)), 'and nothing finished or searching is');

        assert.equal((await T(cust2Tok)).status, 404, "not another customer's booking");
        assert.equal((await call('GET', '/services/bookings/not-an-id/tracking', { auth: custTok })).status, 400);
        assert.equal((await call('GET', `/services/bookings/${id}/tracking`)).status, 401);
    });

    test("the worker's place is validated; a booking that is not on the way has nothing to follow", async () => {
        for (const bad of [{ lat: 95, lng: 75 }, { lat: 22, lng: 200 }, { lat: 'x', lng: 75 }, { lat: 22 }]) {
            assert.equal((await call('POST', '/services/worker/location', { auth: w1.token, body: bad })).status, 400, JSON.stringify(bad));
        }
        const searching = (await book()).body.data;
        const t = await call('GET', `/services/bookings/${searching.id}/tracking`, { auth: custTok });
        assert.equal(t.body.data.visible, false);
        await J(w1, 'POST', `/${searching.id}/accept`);
        await J(w1, 'POST', `/${searching.id}/on-the-way`);
        const noPlace = await SVWorker.updateOne({ _id: w1.id }, { $unset: { location: '' } });
        assert.equal(noPlace.matchedCount, 1);
        const blank = (await call('GET', `/services/bookings/${searching.id}/tracking`, { auth: custTok })).body.data;
        assert.equal(blank.visible, true); assert.equal(blank.worker, null); assert.equal(blank.etaMinutes, null);
    });
});
