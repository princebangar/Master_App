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
import { PayoutRequest } from '../src/core/wallet/payout.js';
import { LedgerEntry } from '../src/core/ledger/ledger.js';

const box = (a, b, c, d) => [{ latitude: a, longitude: c }, { latitude: a, longitude: d }, { latitude: b, longitude: d }, { latitude: b, longitude: c }];
const HOME = { text: '12 MG Road, Indore', lat: 22.72, lng: 75.86 };
const MIN = 60_000;

describe('services money: pay online or cash, commission, wallet, dues and the cash limit, withdrawals (real app, real replica set, fake clock and gateway)', () => {
    let db; let server; let root; let clock; let pushes; let sa; let seq = 0; let gateway; let mod;
    let gas; let cust; let custTok; let w1; let w2;
    const now = () => new Date(clock);

    before(async () => {
        db = await startTestDb();
        await Promise.all([SVWorker.init(), SVCategory.init(), SVService.init(), SVZone.init(), SVSettings.init(), SVBooking.init(), SVBookingRequest.init(), AuthSession.init(), AdminAccount.init(), Customer.init(), Wallet.init(), WalletTransaction.init(), PayoutRequest.init(), LedgerEntry.init()]);
        gateway = makeGateway();
        gateway.refundCalls = []; // what was sent to the gateway to refund
        const realRefund = gateway.refund;
        gateway.refund = async (...args) => { gateway.refundCalls.push(args); return realRefund(...args); };
        const push = () => ({ deliver: async (recipient, spec) => { pushes.push({ to: `${recipient.type}:${recipient.id}`, ...spec }); return { inbox: true }; } });
        mod = createServiceProviderModule({ now, push, gateway });
        const mods = modules.map((m) => (m.name === 'services' ? mod : m));
        server = http.createServer(createApp({ modules: mods, healthCheck: async () => ({ status: 'UP' }), rateLimit: false }));
        await new Promise((r) => server.listen(0, r));
        root = `http://127.0.0.1:${server.address().port}/api/v1`;
    }, { timeout: 180000 });
    after(async () => { await new Promise((r) => server?.close(r)); await db?.stop(); });

    const call = async (method, path, { body, auth, raw, headers = {} } = {}) => {
        const h = { ...headers };
        if (auth) h.authorization = `Bearer ${auth}`;
        if (body !== undefined) h['content-type'] = 'application/json';
        const res = await fetch(`${root}${path}`, { method, headers: h, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) });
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
        gateway.orders = 0; gateway.refunds.length = 0; gateway.refundCalls.length = 0; gateway.payments.clear();
        await SVZone.create({ name: 'Indore', coordinates: box(22.6, 22.85, 75.7, 76.0) });
        const cat = await SVCategory.create({ name: 'AC Repair' });
        gas = (await SVService.create({ categoryId: cat._id, name: 'AC Gas Refill', pricePaise: 149900, durationMinutes: 60, maxQuantity: 3 })).toObject();
        await SVSettings.create({ key: 'main', waveSeconds: 60, maxSearchMinutes: 5, slotBufferMinutes: 30, commissionPercent: 10, cashLimitPaise: 0 });
        cust = await Customer.create({ phone: '9000000001', name: 'Rahul' });
        custTok = signAccessToken({ userId: String(cust._id), role: 'USER' });
        sa = await adminTok();
        w1 = await makeWorker('w1', 22.7205);
        w2 = await makeWorker('w2', 22.73);
    });

    const book = (over = {}) => call('POST', '/services/bookings', { auth: custTok, body: { serviceId: String(gas._id), quantity: 1, address: { ...HOME, text: `${HOME.text} #${seq += 1}` }, ...over } });
    const J = (w, method, path, body) => call(method, `/services/worker/jobs${path}`, { auth: w.token, body });
    const W = (w, method, path, body) => call(method, `/services/worker${path}`, { auth: w.token, body });
    const A = (method, path, body, t = sa) => call(method, `/services/admin${path}`, { auth: t, body });
    const mine = (id) => call('GET', `/services/bookings/${id}`, { auth: custTok });
    /** Books, has `w` do the whole job, and returns the booking id (completed, payment still pending). */
    const finished = async (w = w1, over = {}) => {
        const id = (await book(over)).body.data.id;
        assert.equal((await J(w, 'POST', `/${id}/accept`)).status, 200);
        await J(w, 'POST', `/${id}/on-the-way`); await J(w, 'POST', `/${id}/arrived`);
        await J(w, 'POST', `/${id}/start`, { code: (await mine(id)).body.data.codes.start });
        await J(w, 'POST', `/${id}/work-done`);
        const done = await J(w, 'POST', `/${id}/complete`, { code: (await mine(id)).body.data.codes.completion });
        assert.equal(done.status, 200, done.text);
        return id;
    };
    const payOnline = async (id) => {
        const s = await call('POST', `/services/bookings/${id}/pay/online`, { auth: custTok });
        assert.equal(s.status, 200, s.text);
        const paymentId = `pay_${s.body.data.orderId}`;
        gateway.capture(s.body.data.orderId, paymentId, s.body.data.amount / 100);
        return { orderId: s.body.data.orderId, paymentId, amount: s.body.data.amount, body: { razorpay_order_id: s.body.data.orderId, razorpay_payment_id: paymentId, razorpay_signature: `sig:${s.body.data.orderId}:${paymentId}` } };
    };
    const verify = (id, body) => call('POST', `/services/bookings/${id}/pay/verify`, { auth: custTok, body });
    const bal = (id) => getBalancePaise('WORKER', id);
    const dueOf = async (w) => (await SVWorker.findById(w.id).select('duePaise').lean()).duePaise;

    test('online: the customer pays after the job; commission is the rate booked at, the worker\'s share goes to the wallet, the ledger balances', async () => {
        const id = await finished();
        assert.equal((await mine(id)).body.data.payment.status, 'pending');
        const p = await payOnline(id);
        assert.equal(p.amount, 149900);
        const ok = await verify(id, p.body);
        assert.equal(ok.status, 200, ok.text); assert.equal(ok.body.data.payment.status, 'paid'); assert.equal(ok.body.data.payment.method, 'online');
        assert.equal(await bal(w1.id), 134910, '1499.00 - 10% = 1349.10 to the worker');
        const doc = await SVBooking.findById(id).lean();
        assert.equal(doc.payment.commissionPaise, 14990); assert.equal(doc.payment.workerPaise, 134910); assert.ok(doc.payment.settledAt);
        const legs = await LedgerEntry.find({ postingKey: `svsettle:${id}` }).lean();
        const sum = (d) => legs.filter((l) => l.direction === d).reduce((n, l) => n + l.amountPaise, 0);
        assert.equal(sum('debit'), sum('credit')); assert.equal(sum('debit'), 149900);
        assert.equal(await dueOf(w1), 0, 'an online job leaves nothing owed');
        assert.ok(pushes.some((x) => x.to === `WORKER:${w1.id}` && /payment received/i.test(x.title)));
        // a repeat of the same confirmation is the same payment; nothing is paid twice
        const again = await verify(id, p.body);
        assert.equal(again.status, 200); assert.equal(await bal(w1.id), 134910); assert.equal(await WalletTransaction.countDocuments({ ownerType: 'WORKER', ownerId: w1.id }), 1);
        const wrongWay = await call('POST', `/services/worker/jobs/${id}/cash-collected`, { auth: w1.token });
        assert.equal(wrongWay.status, 409); assert.equal(wrongWay.code, 'ALREADY_PAID');
    });

    test('online payment is only taken for a finished job, matching, signed, for this booking; a stolen or wrong payment is refused', async () => {
        const id = (await book()).body.data.id;
        const early = await call('POST', `/services/bookings/${id}/pay/online`, { auth: custTok });
        assert.equal(early.status, 409); assert.equal(early.code, 'NOT_DONE');
        const done = await finished();
        const p = await payOnline(done);
        assert.equal((await verify(done, { ...p.body, razorpay_signature: 'sig:wrong:wrong' })).code, 'BAD_SIGNATURE');
        assert.equal((await verify(done, { ...p.body, razorpay_order_id: 'order_other_1', razorpay_signature: `sig:order_other_1:${p.paymentId}` })).code, 'ORDER_MISMATCH');
        gateway.capture(p.orderId, p.paymentId, 100); // a Rs 100 payment against a Rs 1499 booking
        assert.equal((await verify(done, p.body)).code, 'PAYMENT_MISMATCH');
        assert.equal((await SVBooking.findById(done).lean()).payment.status, 'pending');
        assert.equal((await verify(done, { razorpay_order_id: 'x' })).status, 400);
        const other = await Customer.create({ phone: '9000000002', name: 'Neha' });
        const otherTok = signAccessToken({ userId: String(other._id), role: 'USER' });
        assert.equal((await call('POST', `/services/bookings/${done}/pay/online`, { auth: otherTok })).status, 404, 'not another customer\'s booking');
        assert.equal((await call('POST', `/services/bookings/${done}/pay/online`)).status, 401);
        const cash = await finished(w2);
        assert.equal((await call('POST', `/services/worker/jobs/${cash}/cash-collected`, { auth: w1.token })).status, 404, 'only the worker who did the job');
    });

    test('cash: the worker marks it paid; the commission becomes what they owe, nothing goes to the wallet; a repeat tap is harmless', async () => {
        const id = await finished();
        assert.equal((await J(w2, 'POST', `/${id}/cash-collected`)).status, 404);
        const r = await J(w1, 'POST', `/${id}/cash-collected`);
        assert.equal(r.status, 200, r.text); assert.equal(r.body.data.payment.method, 'cash'); assert.equal(r.body.data.payment.status, 'paid');
        assert.equal(await dueOf(w1), 14990, 'owes the 10% commission'); assert.equal(await bal(w1.id), 0);
        assert.equal((await J(w1, 'POST', `/${id}/cash-collected`)).status, 200); assert.equal(await dueOf(w1), 14990, 'not counted twice');
        assert.ok(pushes.some((x) => x.to === `USER:${cust._id}` && /payment received/i.test(x.title)));
        const late = await call('POST', `/services/bookings/${id}/pay/online`, { auth: custTok });
        assert.equal(late.status, 409); assert.equal(late.code, 'ALREADY_PAID');
        assert.equal((await W(w1, 'GET', '/wallet')).body.data.due, 149.9);
        const notDone = (await book()).body.data.id;
        await J(w1, 'POST', `/${notDone}/accept`);
        assert.equal((await J(w1, 'POST', `/${notDone}/cash-collected`)).code, 'NOT_DONE');
    });

    test('a cash job is netted against earnings the worker already has; what is left stays owed', async () => {
        const first = await finished(); const p = await payOnline(first); await verify(first, p.body); // wallet 1349.10
        const second = await finished(); await J(w1, 'POST', `/${second}/cash-collected`);
        assert.equal(await dueOf(w1), 0, 'the commission was taken from the wallet at once');
        assert.equal(await bal(w1.id), 134910 - 14990);
        // an empty wallet cannot cover it
        await Wallet.updateOne({ ownerType: 'WORKER', ownerId: w1.id }, { $set: { balancePaise: 5000 } });
        const third = await finished(); await J(w1, 'POST', `/${third}/cash-collected`);
        assert.equal(await bal(w1.id), 0); assert.equal(await dueOf(w1), 14990 - 5000, 'the rest is still owed');
    });

    test('the cash limit: at or over it no new jobs are offered or taken; a cash deposit recorded by the admin clears it', async () => {
        await SVSettings.updateOne({ key: 'main' }, { $set: { cashLimitPaise: 20000 } });
        const a = await finished(); await J(w1, 'POST', `/${a}/cash-collected`); // owes 149.90, under the limit
        assert.equal((await book()).status, 201);
        const b = await finished(); await J(w1, 'POST', `/${b}/cash-collected`); // owes 299.80, over
        assert.equal(await dueOf(w1), 29980);
        const offered = (await book()).body.data.id;
        assert.equal(await SVBookingRequest.countDocuments({ bookingId: offered, workerId: w1.id }), 0, 'w1 is not asked');
        assert.equal(await SVBookingRequest.countDocuments({ bookingId: offered, workerId: w2.id }), 1);
        await SVBookingRequest.create({ bookingId: offered, workerId: w1.id, wave: 1, status: 'sent' }); // even if it were offered
        const refused = await J(w1, 'POST', `/${offered}/accept`);
        assert.equal(refused.status, 409); assert.equal(refused.code, 'CASH_LIMIT');
        assert.equal((await W(w1, 'GET', '/wallet')).body.data.overLimit, true);

        assert.equal((await A('POST', `/workers/${w1.id}/cash-deposit`, { amount: 500 })).code, 'MORE_THAN_DUE');
        const dep = await A('POST', `/workers/${w1.id}/cash-deposit`, { amount: 200, requestId: 'dep-1' });
        assert.equal(dep.status, 200, dep.text); assert.equal(dep.body.data.due, 99.8);
        await A('POST', `/workers/${w1.id}/cash-deposit`, { amount: 200, requestId: 'dep-1' }); // a double click
        assert.equal(await dueOf(w1), 9980, 'recorded once');
        assert.equal((await J(w1, 'POST', `/${offered}/accept`)).status, 200, 'under the limit again');
        assert.equal((await A('POST', `/workers/${w1.id}/cash-deposit`, { amount: 0 })).status, 400);
        const nobody = await adminTok({ adminLevel: 'subadmin', role: 'Admin', permissions: ['sv_finance.read'] });
        assert.equal((await A('POST', `/workers/${w1.id}/cash-deposit`, { amount: 10 }, nobody)).status, 403, 'read-only cannot record money');
    });

    test('online payment after the worker took cash is refunded, never kept; cash after online is refused', async () => {
        const id = await finished();
        const p = await payOnline(id); // the customer opened the payment sheet and paid ...
        await J(w1, 'POST', `/${id}/cash-collected`); // ... but the worker had marked it cash a moment before the confirmation arrived
        const late = await verify(id, p.body);
        assert.equal(late.status, 409); assert.equal(late.code, 'ALREADY_PAID');
        assert.equal(gateway.refundCalls.length, 1, 'the online payment was sent back');
        assert.equal(gateway.refundCalls[0][0], p.paymentId); assert.equal(gateway.refundCalls[0][1], 1499, 'the whole amount');
        assert.match(late.body.message, /refunded/i);
        // naming a payment without proving it is this booking's (bad signature, another order) must NEVER cause a refund
        const forged = await verify(id, { ...p.body, razorpay_signature: 'sig:forged:forged' });
        assert.equal(forged.code, 'BAD_SIGNATURE'); assert.equal(gateway.refundCalls.length, 1, 'no refund for an unproven payment');
        assert.equal((await verify(id, { ...p.body, razorpay_order_id: 'order_someone_else', razorpay_signature: 'sig:order_someone_else:x' })).code, 'ORDER_MISMATCH'); assert.equal(gateway.refundCalls.length, 1);
        assert.equal(await dueOf(w1), 14990, 'the cash settlement stands'); assert.equal(await bal(w1.id), 0);
    });

    test('the Razorpay webhook pays a booking whose customer closed the app; wrong amounts and bad signatures do nothing', async () => {
        const id = await finished();
        const p = await payOnline(id);
        const hook = (event, sig = 'good') => call('POST', '/services/payments/webhook', { raw: JSON.stringify(event), headers: { 'content-type': 'application/json', 'x-razorpay-signature': sig } });
        const ev = (amount) => ({ event: 'payment.captured', payload: { payment: { entity: { id: p.paymentId, order_id: p.orderId, amount, status: 'captured' } } } });
        assert.equal((await hook(ev(149900), 'bad')).status, 400);
        assert.equal((await hook(ev(100))).status, 200);
        assert.equal((await SVBooking.findById(id).lean()).payment.status, 'pending', 'a wrong amount is not a payment');
        assert.equal((await hook({ event: 'order.paid', payload: {} })).status, 200);
        assert.equal((await hook({ event: 'payment.captured', payload: { payment: { entity: { id: 'pay_x', order_id: 'order_of_food', amount: 100 } } } })).status, 200, 'another vertical\'s payment is none of our business');
        assert.equal((await hook(ev(149900))).status, 200);
        const doc = await SVBooking.findById(id).lean();
        assert.equal(doc.payment.status, 'paid'); assert.equal(doc.payment.paymentId, p.paymentId); assert.equal(await bal(w1.id), 134910);
        assert.equal((await hook(ev(149900))).status, 200); assert.equal(await bal(w1.id), 134910, 'a repeated event pays once');
        assert.equal((await verify(id, p.body)).status, 200, 'the app\'s own confirmation after the webhook is the same payment');
    });

    test('a settlement a crash left half done is finished by the sweep, once', async () => {
        const id = await finished();
        await SVBooking.updateOne({ _id: id }, { $set: { 'payment.status': 'paid', 'payment.method': 'online', 'payment.paymentId': 'pay_x', 'payment.paidAt': now() } }); // paid, never settled
        const sweep = mod.jobs.find((j) => j.name === 'services:services-settle-backlog');
        assert.equal(await sweep.run(), 1);
        assert.equal(await bal(w1.id), 134910);
        assert.equal(await sweep.run(), 0); assert.equal(await bal(w1.id), 134910);
    });

    test('withdrawals: bank first, a minimum, only what is not owed, one at a time; the admin approves, pays or turns one down', async () => {
        const id = await finished(); const p = await payOnline(id); await verify(id, p.body); // 1349.10 in the wallet
        assert.equal((await W(w1, 'POST', '/withdrawals', { amount: 500 })).code, 'BANK_REQUIRED');
        for (const bad of [{ holderName: 'A', accountNumber: '123456789', ifsc: 'HDFC0001234' }, { holderName: 'Imran', accountNumber: '12ab', ifsc: 'HDFC0001234' }, { holderName: 'Imran', accountNumber: '123456789012', ifsc: 'BAD' }, { holderName: 'Imran', accountNumber: '123456789012', ifsc: 'HDFC0001234', upiId: 'nope' }]) {
            assert.equal((await W(w1, 'PUT', '/bank', bad)).status, 400, JSON.stringify(bad));
        }
        const saved = await W(w1, 'PUT', '/bank', { holderName: 'Imran Khan', accountNumber: '123456789012', ifsc: 'hdfc0001234', bankName: 'HDFC' });
        assert.equal(saved.status, 200, saved.text); assert.equal(saved.body.data.bank.accountNumberLast4, '9012'); assert.equal(JSON.stringify(saved.body).includes('123456789012'), false, 'the number is never sent back whole');
        assert.equal((await W(w1, 'POST', '/withdrawals', { amount: 50 })).code, 'BELOW_MINIMUM');
        assert.equal((await W(w1, 'POST', '/withdrawals', { amount: 5000 })).code, 'INSUFFICIENT_FUNDS');
        const [x, y] = await Promise.all([W(w1, 'POST', '/withdrawals', { amount: 400 }), W(w1, 'POST', '/withdrawals', { amount: 400 })]);
        assert.deepEqual([x.status, y.status].sort(), [201, 409], `${x.text} ${y.text}`);
        assert.equal(await bal(w1.id), 134910 - 40000, 'the amount left the wallet at once');
        const list = await A('GET', '/payouts?status=pending');
        assert.equal(list.body.data.payouts.length, 1); assert.equal(list.body.data.payouts[0].worker.name, 'w1'); assert.equal(list.body.data.payouts[0].bank.ifsc, 'HDFC0001234');
        const pid = list.body.data.payouts[0].id;
        assert.equal((await A('POST', `/payouts/${pid}/process`, {})).status, 400, 'a reference is required');
        assert.equal((await A('POST', `/payouts/${pid}/approve`)).status, 200);
        assert.equal((await A('POST', `/payouts/${pid}/process`, { reference: 'UTR123456' })).body.data.payout.status, 'processed');
        assert.equal((await A('POST', `/payouts/${pid}/reject`, { reason: 'too late' })).status, 409, 'a paid withdrawal cannot be turned down');
        const next = await W(w1, 'POST', '/withdrawals', { amount: 300 });
        assert.equal(next.status, 201, next.text);
        const nid = (await A('GET', '/payouts?status=pending')).body.data.payouts[0].id;
        assert.equal((await A('POST', `/payouts/${nid}/reject`, { reason: 'Bank details wrong' })).body.data.payout.status, 'rejected');
        assert.equal(await bal(w1.id), 134910 - 40000, 'a turned-down withdrawal goes back to the wallet');
        const w = (await W(w1, 'GET', '/wallet')).body.data;
        assert.equal(w.payouts.length, 2); assert.ok(w.transactions.length >= 3);
        const none = await adminTok({ adminLevel: 'subadmin', role: 'Admin', permissions: ['sv_catalog.read'] });
        assert.equal((await A('GET', '/payouts', undefined, none)).status, 403);
    });

    test('a worker who owes cannot withdraw that part of the balance; the money summary adds up', async () => {
        const a = await finished(); const pa = await payOnline(a); await verify(a, pa.body); // wallet 1349.10
        await W(w1, 'PUT', '/bank', { holderName: 'Imran Khan', accountNumber: '123456789012', ifsc: 'HDFC0001234' });
        await Wallet.updateOne({ ownerType: 'WORKER', ownerId: w1.id }, { $set: { balancePaise: 30000 } });
        await SVWorker.updateOne({ _id: w1.id }, { $set: { duePaise: 25000 } }); // owes 250, has 300: only 50 is free
        assert.equal((await W(w1, 'GET', '/wallet')).body.data.withdrawable, 50);
        assert.equal((await W(w1, 'POST', '/withdrawals', { amount: 100 })).code, 'INSUFFICIENT_FUNDS');
        const b = await finished(w2); await J(w2, 'POST', `/${b}/cash-collected`);
        const s = (await A('GET', '/finance/summary')).body.data.summary;
        assert.equal(s.online.jobs, 1); assert.equal(s.online.gross, 1499); assert.equal(s.cash.jobs, 1); assert.equal(s.cash.commission, 149.9); assert.equal(s.commissionTotal, 299.8);
        assert.equal(s.workerBalances, 300); assert.ok(s.owing.some((x) => x.name === 'w1' && x.due === 250));
    });
});
