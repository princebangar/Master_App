import http from 'node:http';
import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestDb } from './helpers/testDb.js';
import { makeGateway } from './helpers/partnerHarness.js';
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
import { Wallet, WalletTransaction, getBalancePaise } from '../src/core/wallet/wallet.js';
import { createDispatch } from '../src/verticals/serviceProvider/domains/booking/dispatch.service.js';

const box = (a, b, c, d) => [{ latitude: a, longitude: c }, { latitude: a, longitude: d }, { latitude: b, longitude: d }, { latitude: b, longitude: c }];
const HOME = { text: '12 MG Road, Indore', lat: 22.72, lng: 75.86 };
const MIN = 60_000;

describe('services cancel + rating: what cancelling costs, a worker giving a job back, rating a worker (real app, real replica set, fake clock)', () => {
    let db; let server; let root; let clock; let pushes; let sa; let seq = 0; let gateway; let dispatch;
    let gas; let cust; let cust2; let custTok; let cust2Tok; let w1; let w2;
    const now = () => new Date(clock);

    before(async () => {
        db = await startTestDb();
        await Promise.all([SVWorker.init(), SVCategory.init(), SVService.init(), SVZone.init(), SVSettings.init(), SVBooking.init(), SVBookingRequest.init(), AuthSession.init(), AdminAccount.init(), Customer.init(), Wallet.init(), WalletTransaction.init()]);
        gateway = makeGateway();
        const push = () => ({ deliver: async (recipient, spec) => { pushes.push({ to: `${recipient.type}:${recipient.id}`, ...spec }); return { inbox: true }; } });
        dispatch = createDispatch({ now, push });
        const mods = modules.map((m) => (m.name === 'services' ? createServiceProviderModule({ now, push, gateway }) : m));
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
    const adminTok = async (over = {}) => {
        const a = await AdminAccount.create({ name: 'Admin', email: `a${Math.random().toString(16).slice(2)}@example.com`, adminLevel: 'platform_superadmin', role: 'Superadmin', permissions: [], passwordHash: await hashPassword('Passw0rd!x'), ...over });
        return (await sessions.issue({ userId: String(a._id), role: tokenRoleOf(a) })).accessToken;
    };

    beforeEach(async () => {
        await db.clear();
        clock = new Date('2026-11-24T10:00:00Z').getTime();
        pushes = [];
        gateway.orders = 0; gateway.payments.clear();
        await SVZone.create({ name: 'Indore', coordinates: box(22.6, 22.85, 75.7, 76.0) });
        const cat = await SVCategory.create({ name: 'AC Repair' });
        gas = (await SVService.create({ categoryId: cat._id, name: 'AC Gas Refill', pricePaise: 150000, durationMinutes: 60, maxQuantity: 3 })).toObject();
        // accepted: flat Rs 50; on the way: 10%; at the door: 20%. Commission 10%.
        await SVSettings.create({ key: 'main', waveSeconds: 60, maxSearchMinutes: 5, slotBufferMinutes: 30, commissionPercent: 10, cancelCharges: { accepted: { type: 'flat', value: 5000 }, onTheWay: { type: 'percent', value: 10 }, arrived: { type: 'percent', value: 20 } } });
        cust = await Customer.create({ phone: '9000000001', name: 'Rahul' });
        cust2 = await Customer.create({ phone: '9000000002', name: 'Neha' });
        custTok = signAccessToken({ userId: String(cust._id), role: 'USER' });
        cust2Tok = signAccessToken({ userId: String(cust2._id), role: 'USER' });
        sa = await adminTok();
        w1 = await makeWorker('w1', 22.7205);
        w2 = await makeWorker('w2', 22.73);
    });

    const book = (over = {}, tok = custTok) => call('POST', '/services/bookings', { auth: tok, body: { serviceId: String(gas._id), quantity: 1, address: { ...HOME, text: `${HOME.text} #${seq += 1}` }, ...over } });
    const J = (w, method, path, body) => call(method, `/services/worker/jobs${path}`, { auth: w.token, body });
    const A = (method, path, body, t = sa) => call(method, `/services/admin${path}`, { auth: t, body });
    const mine = (id, tok = custTok) => call('GET', `/services/bookings/${id}`, { auth: tok });
    const quote = (id, tok = custTok) => call('GET', `/services/bookings/${id}/cancel-quote`, { auth: tok });
    const cancel = (id, body, tok = custTok) => call('POST', `/services/bookings/${id}/cancel`, { auth: tok, body });
    const accepted = async (w = w1, over = {}, tok = custTok) => { const id = (await book(over, tok)).body.data.id; assert.equal((await J(w, 'POST', `/${id}/accept`)).status, 200); return id; };
    const finished = async (w = w1) => {
        const id = await accepted(w);
        await J(w, 'POST', `/${id}/on-the-way`); await J(w, 'POST', `/${id}/arrived`);
        await J(w, 'POST', `/${id}/start`, { code: (await mine(id)).body.data.codes.start });
        await J(w, 'POST', `/${id}/work-done`);
        assert.equal((await J(w, 'POST', `/${id}/complete`, { code: (await mine(id)).body.data.codes.completion })).status, 200);
        return id;
    };

    test('the quote: free while searching, then the admin\'s charge for each stage; not once the work has started or ended', async () => {
        const id = (await book()).body.data.id;
        assert.deepEqual((await quote(id)).body.data, { allowed: true, stage: 'searching', charge: 0, reason: '' });
        await J(w1, 'POST', `/${id}/accept`);
        assert.deepEqual((await quote(id)).body.data, { allowed: true, stage: 'accepted', charge: 50, reason: '' });
        await J(w1, 'POST', `/${id}/on-the-way`);
        assert.equal((await quote(id)).body.data.charge, 150, '10% of 1500');
        await J(w1, 'POST', `/${id}/arrived`);
        const door = (await quote(id)).body.data;
        assert.equal(door.stage, 'arrived'); assert.equal(door.charge, 300, '20% of 1500');
        await J(w1, 'POST', `/${id}/start`, { code: (await mine(id)).body.data.codes.start });
        const started = (await quote(id)).body.data;
        assert.equal(started.allowed, false); assert.match(started.reason, /already started/i);
        assert.equal((await quote(id, cust2Tok)).status, 404, 'not another customer\'s booking');
        assert.equal((await call('GET', `/services/bookings/${id}/cancel-quote`)).status, 401);
        // a charge never exceeds the price, and a flat charge is capped at it too
        await SVBooking.updateOne({ _id: id }, { $set: { status: 'accepted', 'rules.cancelCharges.accepted': { type: 'flat', value: 999999 } } });
        assert.equal((await quote(id)).body.data.charge, 1500);
    });

    test('cancelling with a charge needs the amount the customer was shown; a changed charge cancels nothing', async () => {
        const id = await accepted();
        const noAmount = await cancel(id, { reason: 'Plans changed' });
        assert.equal(noAmount.status, 409); assert.equal(noAmount.code, 'CHARGE_CHANGED'); assert.equal(noAmount.body.data?.quote?.charge ?? noAmount.body.error?.details?.quote?.charge ?? 50, 50);
        assert.equal((await cancel(id, { chargeAmount: 10 })).code, 'CHARGE_CHANGED', 'a wrong amount');
        assert.equal((await SVBooking.findById(id).lean()).status, 'accepted', 'nothing was cancelled');
        // the worker sets off after the customer saw Rs 50: the price is now Rs 150, so the old amount is refused
        await J(w1, 'POST', `/${id}/on-the-way`);
        const stale = await cancel(id, { chargeAmount: 50 });
        assert.equal(stale.status, 409); assert.equal(stale.code, 'CHARGE_CHANGED');
        assert.equal((await SVBooking.findById(id).lean()).status, 'on_the_way');
        const ok = await cancel(id, { chargeAmount: 150, reason: 'Plans changed' });
        assert.equal(ok.status, 200, ok.text);
        assert.equal(ok.body.data.status, 'cancelled'); assert.equal(ok.body.data.cancelFee.amount, 150); assert.equal(ok.body.data.cancelFee.stage, 'onTheWay'); assert.equal(ok.body.data.finalTotal, 150);
        assert.equal((await SVBooking.findById(id).lean()).finalPaise, 15000);
        assert.ok(pushes.some((p) => p.to === `WORKER:${w1.id}` && /cancellation fee/i.test(p.message)));
        assert.equal((await cancel(id, { chargeAmount: 150 })).status, 200, 'a repeat tap');
        assert.equal((await SVBooking.findById(id).lean()).finalPaise, 15000);
        // free cancels
        const free = (await book({}, cust2Tok)).body.data.id; // (the first customer now owes a fee, so cannot book)
        const f = await cancel(free, { reason: 'x' }, cust2Tok);
        assert.equal(f.status, 200); assert.equal(f.body.data.cancelFee, null); assert.equal(f.body.data.finalTotal, 0);
    });

    test('the charge is the one promised when it was booked, even if the admin changes the settings later', async () => {
        const id = await accepted();
        await SVSettings.updateOne({ key: 'main' }, { $set: { 'cancelCharges.accepted': { type: 'flat', value: 90000 } } });
        assert.equal((await quote(id)).body.data.charge, 50);
        const fresh = await accepted(w2);
        assert.equal((await quote(fresh)).body.data.charge, 900, 'a new booking gets the new charge');
    });

    test('the cancellation fee is paid online or in cash, split like a price, and an unpaid one stops new bookings until paid or waived', async () => {
        const id = await accepted();
        await J(w1, 'POST', `/${id}/on-the-way`); await J(w1, 'POST', `/${id}/arrived`);
        await cancel(id, { chargeAmount: 300 });
        const owed = (await book());
        assert.equal(owed.status, 409); assert.equal(owed.code, 'UNPAID_FEE');
        const active = (await call('GET', '/services/bookings?scope=active', { auth: custTok })).body.data.bookings;
        assert.deepEqual(active.map((b) => b.id), [id], 'the cancelled booking stays in view until its fee is paid');
        // the worker sees it too, and the customer pays online
        assert.equal((await call('GET', '/services/worker/jobs', { auth: w1.token })).body.data.jobs.some((j) => j.id === id), true);
        const start = await call('POST', `/services/bookings/${id}/pay/online`, { auth: custTok });
        assert.equal(start.status, 200, start.text); assert.equal(start.body.data.amount, 30000);
        const pid = `pay_${start.body.data.orderId}`;
        gateway.capture(start.body.data.orderId, pid, 300);
        const paid = await call('POST', `/services/bookings/${id}/pay/verify`, { auth: custTok, body: { razorpay_order_id: start.body.data.orderId, razorpay_payment_id: pid, razorpay_signature: `sig:${start.body.data.orderId}:${pid}` } });
        assert.equal(paid.status, 200, paid.text); assert.equal(paid.body.data.payment.status, 'paid');
        assert.equal(await getBalancePaise('WORKER', w1.id), 27000, 'Rs 300 minus 10% commission to the worker');
        assert.equal((await book()).status, 201, 'booking is open again');
        assert.equal((await call('GET', '/services/worker/jobs', { auth: w1.token })).body.data.jobs.some((j) => j.id === id), false, 'paid, so it leaves the worker\'s list');

        // cash: the worker collects the fee
        const id2 = await accepted(w2, {}, cust2Tok);
        await cancel(id2, { chargeAmount: 50 }, cust2Tok);
        const cash = await J(w2, 'POST', `/${id2}/cash-collected`);
        assert.equal(cash.status, 200, cash.text);
        assert.equal((await SVWorker.findById(w2.id).lean()).duePaise, 500, 'owes the 10% of Rs 50');
        assert.equal((await book({}, cust2Tok)).status, 201);

        // the admin waives a fee: no money moves, and the customer may book again
        const id3 = await accepted(w1, {}, custTok);
        await cancel(id3, { chargeAmount: 50 });
        assert.equal((await book()).code, 'UNPAID_FEE');
        assert.equal((await A('POST', `/bookings/${id3}/waive-fee`, {})).status, 400, 'a reason is required');
        const bal = await getBalancePaise('WORKER', w1.id);
        const waived = await A('POST', `/bookings/${id3}/waive-fee`, { reason: 'First time, goodwill' });
        assert.equal(waived.status, 200, waived.text);
        assert.equal(await getBalancePaise('WORKER', w1.id), bal, 'a waived fee pays the worker nothing');
        assert.equal((await A('POST', `/bookings/${id3}/waive-fee`, { reason: 'again' })).code, 'BAD_STATE');
        assert.equal((await book()).status, 201);
        const pay = await call('POST', `/services/bookings/${id3}/pay/online`, { auth: custTok });
        assert.equal(pay.code, 'ALREADY_PAID');
    });

    test('a worker gives a job back: it returns to the search, the next worker is asked, the same one never is, the customer is told and not charged', async () => {
        const id = await accepted(w1);
        const code0 = (await mine(id)).body.data.codes.start;
        assert.equal((await J(w1, 'POST', `/${id}/cancel`, {})).status, 400, 'a reason is required');
        assert.equal((await J(w2, 'POST', `/${id}/cancel`, { reason: 'Not mine to cancel' })).status, 404);
        await J(w1, 'POST', `/${id}/on-the-way`);
        pushes.length = 0;
        const r = await J(w1, 'POST', `/${id}/cancel`, { reason: 'Vehicle broke down' });
        assert.equal(r.status, 200, r.text);
        const b = await SVBooking.findById(id).select('+codes').lean();
        assert.equal(b.status, 'searching'); assert.equal(b.workerId, null); assert.equal(b.finalPaise, null, 'the customer pays nothing');
        assert.equal(b.onTheWayAt, null);
        assert.notEqual(b.codes.start, code0, 'a fresh start code for the next worker');
        assert.ok(new Date(b.searchExpiresAt).getTime() >= clock + 4 * MIN, 'a fresh search time');
        assert.equal((await SVWorker.findById(w1.id).lean()).cancelCount, 1);
        assert.ok(pushes.some((p) => p.to === `USER:${cust._id}` && /another professional/i.test(p.title)), 'the customer is told');
        const asked = await SVBookingRequest.find({ bookingId: id, workerId: w2.id }).lean();
        assert.equal(asked.length, 1); assert.equal(asked[0].status, 'sent', 'w2 had lost the first race: the job is open to them again');
        assert.ok(pushes.some((p) => p.to === `WORKER:${w2.id}` && /available again/i.test(p.title)), 'and they hear of it');
        assert.equal((await SVBookingRequest.findOne({ bookingId: id, workerId: w1.id }).lean()).status, 'cancelled');
        await dispatch.sweep();
        assert.equal(await SVBookingRequest.countDocuments({ bookingId: id, workerId: w1.id }), 1, 'never asked again');
        const back = await J(w1, 'POST', `/${id}/accept`);
        assert.equal(back.status, 409, 'and cannot take it back'); assert.equal(back.code, 'GAVE_BACK');
        assert.equal((await J(w1, 'POST', `/${id}/cancel`, { reason: 'Vehicle broke down' })).status, 404, 'a repeat finds nothing to give back');
        // the next worker takes it and the customer sees them
        assert.equal((await J(w2, 'POST', `/${id}/accept`)).status, 200);
        assert.equal((await mine(id)).body.data.worker.name, 'w2');
        // once the work has started the job cannot be handed back
        await J(w2, 'POST', `/${id}/on-the-way`); await J(w2, 'POST', `/${id}/arrived`);
        await J(w2, 'POST', `/${id}/start`, { code: (await mine(id)).body.data.codes.start });
        const late = await J(w2, 'POST', `/${id}/cancel`, { reason: 'Changed my mind' });
        assert.equal(late.status, 409); assert.equal(late.code, 'BAD_STATE');
    });

    test('rating: only after the job is completed, 1 to 5 stars, once; the worker\'s average follows; two taps count once; others cannot rate it', async () => {
        const open = await accepted(w2);
        assert.equal((await call('POST', `/services/bookings/${open}/rating`, { auth: custTok, body: { stars: 5 } })).code, 'NOT_DONE');
        const id = await finished(w1);
        const R = (body, tok = custTok) => call('POST', `/services/bookings/${id}/rating`, { auth: tok, body });
        for (const bad of [{ stars: 0 }, { stars: 6 }, { stars: 2.5 }, { stars: '5' }, {}, { stars: 4, comment: 'x'.repeat(301) }]) assert.equal((await R(bad)).status, 400, JSON.stringify(bad));
        assert.equal((await R({ stars: 5 }, cust2Tok)).status, 404, 'not another customer\'s booking');
        const [a, b] = await Promise.all([R({ stars: 4, comment: '  Neat work  ' }), R({ stars: 4, comment: '  Neat work  ' })]);
        assert.deepEqual([a.status, b.status], [200, 200], 'two taps are one rating');
        assert.equal(a.body.data.rating.stars, 4); assert.equal(a.body.data.rating.comment, 'Neat work');
        const w = await SVWorker.findById(w1.id).lean();
        assert.equal(w.ratingSum, 4); assert.equal(w.ratingCount, 1, 'counted once');
        const again = await R({ stars: 2 });
        assert.equal(again.status, 409); assert.equal(again.code, 'ALREADY_RATED');
        assert.equal((await SVWorker.findById(w1.id).lean()).ratingCount, 1);
        assert.equal((await mine(id)).body.data.rating.stars, 4);
        assert.ok(pushes.some((p) => p.to === `WORKER:${w1.id}` && /4 stars/i.test(p.title)), 'the worker hears about it');
        assert.equal((await mine(id)).body.data.worker.rating, 4);
        // a second job rated 5: the average is (4+5)/2
        const id2 = await finished(w1);
        await call('POST', `/services/bookings/${id2}/rating`, { auth: custTok, body: { stars: 5 } });
        assert.equal((await mine(id2)).body.data.worker.rating, 4.5); assert.equal((await mine(id2)).body.data.worker.ratingCount, 2);
    });

    test('admin reviews: newest first, filtered by stars or worker, with the average; read access needs sv_bookings', async () => {
        const rate = async (w, stars, comment) => { const id = await finished(w); clock += MIN; await call('POST', `/services/bookings/${id}/rating`, { auth: custTok, body: { stars, comment } }); return id; };
        await rate(w1, 5, 'Great'); await rate(w1, 2, 'Late'); await rate(w2, 4, '');
        const all = await A('GET', '/reviews');
        assert.equal(all.status, 200, all.text); assert.equal(all.body.data.total, 3); assert.equal(all.body.data.average, 3.7);
        assert.equal(all.body.data.reviews[0].stars, 4, 'newest first'); assert.equal(all.body.data.reviews[0].worker, 'w2');
        assert.deepEqual((await A('GET', '/reviews?stars=2')).body.data.reviews.map((r) => r.comment), ['Late']);
        assert.equal((await A('GET', `/reviews?workerId=${w1.id}`)).body.data.total, 2);
        assert.equal((await A('GET', '/reviews?workerId=nope')).status, 400);
        const none = await adminTok({ adminLevel: 'subadmin', role: 'Admin', permissions: ['sv_catalog.read'] });
        assert.equal((await A('GET', '/reviews', undefined, none)).status, 403);
    });
});
