import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { startAdminApp } from '../helpers/adminHarness.js';
import { makeGateway } from '../helpers/partnerHarness.js';
import { createRideEngine } from '../../src/verticals/taxi/domains/rides/rides.mounts.js';
import { createTaxiMoney } from '../../src/verticals/taxi/domains/money/money.mounts.js';
import { TaxiPayment, TaxiMoneyTask } from '../../src/verticals/taxi/domains/money/money.models.js';
import { TaxiWithdrawalRequest, TaxiPaymentMethod, TaxiWithdrawalLock } from '../../src/verticals/taxi/domains/money/finance/finance.models.js';
import { TaxiRide } from '../../src/verticals/taxi/domains/rides/ride.model.js';
import { TaxiDriver } from '../../src/verticals/taxi/domains/people/drivers/driver.model.js';
import { TaxiSetPrice } from '../../src/verticals/taxi/domains/catalog/models/pricing.models.js';
import { LedgerEntry, accountBalance } from '../../src/core/ledger/ledger.js';
import { CustomerWallet } from '../../src/core/wallet/wallet.model.js';
import { AuditLog } from '../../src/core/audit/audit.js';
import { sessions } from '../../src/core/auth/sessions.js';
import { makeClock, stubDistance, makeSettings, makeWorld, makePassenger, makeDriver, PICKUP, DROP } from '../helpers/taxiRideFixtures.js';

/**
 * Taxi finance (Slice 4B): driver withdrawals (hold -> approve -> paid | rejected), the admin wallet / earnings / refund / payout-method
 * screens. Real app, real replica set, fake gateway, fake clock. Money checks are on the LEDGER (integer paise), not on the cache.
 *
 * Worked example used by the earnings tests: a ride whose fare is F paise with a 10% commission from the driver: commission = 0.1 F,
 * driver earnings = 0.9 F, platform net = 0.1 F (no surge, no recovered fee, no insurance, no promo).
 */
const walletCfg = { minTopup: 100, driverMinBalanceForRide: 100, minTransfer: 100, transferDriver: true };
const moneySettings = { wallet: async () => ({ ...walletCfg }), tip: async () => ({ enabled: true, minAmount: 10 }) };
const KEY = (n) => `req-${String(n).padStart(8, '0')}-abcd`;

describe('taxi finance: withdrawals, admin wallet, earnings, refunds, payout methods (real app, real replica set)', () => {
    let app; let engine; let money; let world; let gateway; let seq = 0;
    const clock = makeClock(); const settings = makeSettings();
    const fin = () => money.finance;

    before(async () => {
        gateway = makeGateway();
        engine = createRideEngine({ now: clock.now, distance: stubDistance(), settings, sweepEveryMs: 3_600_000 });
        money = createTaxiMoney({ engine, gateway, settings: moneySettings, now: clock.now, config: { payments: { mockGateway: false } }, sweepEveryMs: 3_600_000 });
        app = await startAdminApp({ taxi: { engine, money } });
        await Promise.all([TaxiRide.init(), TaxiDriver.init(), TaxiPayment.init(), TaxiMoneyTask.init(), LedgerEntry.init(), CustomerWallet.init(), TaxiWithdrawalRequest.init(), TaxiWithdrawalLock.init()]);
    }, { timeout: 180000 });
    after(async () => { money?.stop(); await app?.stop(); });

    beforeEach(async () => {
        await app.db.clear();
        clock.t = makeClock().t;
        Object.assign(walletCfg, { minTransfer: 100, transferDriver: true });
        gateway.orders = 0; gateway.payments.clear(); gateway.refunds.length = 0;
        world = await makeWorld();
        await TaxiSetPrice.updateOne({ _id: world.rule._id }, { $set: { admin_commission_type_from_driver: 1, admin_commission_from_driver: 10, payment_type: ['cash', 'online'] } });
    });

    // ------------------------------------------------------------------------------------------ helpers
    const rides = (method, path, token, body) => app.call(method, `/taxi/rides${path}`, { token, body });
    const waitFor = async (fn, ms = 4000) => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('waitFor timed out'); await new Promise((r) => setTimeout(r, 25)); } };
    const ride = (id) => TaxiRide.findById(id).lean();
    const accountPaise = (account, id = null) => accountBalance(account, id ? new mongoose.Types.ObjectId(String(id)) : null);
    const driverPaise = (d) => accountPaise('taxi_driver', d.id);
    const book = async (p, over = {}) => { const r = await rides('POST', '', p.token, { pickup: PICKUP, drop: DROP, vehicleTypeId: String(world.sedan._id), paymentMethod: 'Cash', pickupAddress: 'Vijay Nagar', dropAddress: 'Palasia', ...over }); assert.equal(r.status, 201, r.text); return r.body.data.ride; };
    const step = async (d, id, body) => { const r = await rides('PATCH', `/${id}/status`, d.token, body); assert.equal(r.status, 200, r.text); return r; };
    const completedRide = async (p, d, over = {}) => {
        const r = await book(p, over);
        const a = await rides('POST', `/${r.id}/accept`, d.token); assert.equal(a.status, 200, a.text);
        await TaxiDriver.updateOne({ _id: d.id }, { $set: { location: { type: 'Point', coordinates: PICKUP } } });
        await step(d, r.id, { status: 'arriving' });
        await step(d, r.id, { status: 'started', otp: (await ride(r.id)).otp });
        await step(d, r.id, { status: 'arrived' });
        await step(d, r.id, { status: 'completed' });
        return r.id;
    };
    const settled = (id) => waitFor(async () => (await ride(id)).settledAt && ride(id));
    const pair = async (over = {}) => ({ p: await makePassenger(), d: await makeDriver({ world, clock, ...over }) });
    const payOnline = async (p, id, paymentId = 'pay_1') => {
        const o = await rides('POST', `/${id}/complete-payment/razorpay/order`, p.token, {}); assert.equal(o.status, 200, o.text);
        gateway.capture(o.body.data.orderId, paymentId, o.body.data.amount / 100);
        const v = await rides('POST', `/${id}/complete-payment/razorpay/verify`, p.token, { razorpay_order_id: o.body.data.orderId, razorpay_payment_id: paymentId, razorpay_signature: `sig:${o.body.data.orderId}:${paymentId}` });
        assert.equal(v.status, 200, v.text);
    };
    const everyPostingBalances = async () => {
        const rows = await LedgerEntry.aggregate([{ $group: { _id: '$postingKey', debit: { $sum: { $cond: [{ $eq: ['$direction', 'debit'] }, '$amountPaise', 0] } }, credit: { $sum: { $cond: [{ $eq: ['$direction', 'credit'] }, '$amountPaise', 0] } } } }]);
        for (const r of rows) assert.equal(r.debit, r.credit, `ledger posting ${r._id} is unbalanced`);
        return rows.length;
    };
    /** Give a driver money the honest way: an admin adjustment through the wallet service (a keyed, balanced posting). */
    const fund = async (d, rupees) => { seq += 1; await money.wallet.adjust({ driverId: d.id, amountPaise: Math.round(rupees * 100), requestId: `fund-${seq}-${d.id}`, reason: 'test funding' }); };
    const holdOf = () => accountPaise('taxi_withdrawal');
    const ledgerRows = (postingKey) => LedgerEntry.countDocuments({ postingKey });

    const taxiAdmin = () => app.makeAdmin({ adminLevel: 'taxi_superadmin', role: 'Taxi Superadmin' });
    const sub = (permissions) => app.makeAdmin({ adminLevel: 'subadmin', permissions });
    const as = (a) => (method, path, body) => app.call(method, `/taxi/admin${path}`, { token: a.token, body });
    const mine = (d) => (method, path, body, headers) => app.call(method, `/taxi/drivers/wallet${path}`, { token: d.token, body, headers });
    const ask = (d, amount, extra = {}, headers) => mine(d)('POST', '/withdrawals', { amount, ...extra }, headers);

    // =============================================================================================== withdrawals: the happy path and the ledger
    describe('a withdrawal: hold, approve, pay', () => {
        test('the hold leaves the wallet at the request, approve changes no money, paying moves the hold to the bank; every posting balances', async () => {
            const d = await makeDriver({ world, clock }); const a = as(await taxiAdmin());
            await fund(d, 1000);
            const r = await ask(d, 400);
            assert.equal(r.status, 201, r.text);
            const req = r.body.data.request;
            assert.equal(req.status, 'pending'); assert.equal(req.amount, 400);
            assert.equal(await driverPaise(d), 60_000, 'the driver can no longer spend the held Rs 400');
            assert.equal(await holdOf(), 40_000);
            assert.equal((await TaxiDriver.findById(d.id).lean()).wallet.balance, 600, 'the cache follows the ledger');

            const ap = await a('PATCH', `/wallet/drivers/withdrawals/${req.id}/approve`);
            assert.equal(ap.status, 200, ap.text); assert.equal(ap.body.data.request.status, 'approved');
            assert.equal(await driverPaise(d), 60_000); assert.equal(await holdOf(), 40_000);

            const noRef = await a('PATCH', `/wallet/drivers/withdrawals/${req.id}/pay`, {});
            assert.equal(noRef.status, 400, 'the payout reference is required');
            const paid = await a('PATCH', `/wallet/drivers/withdrawals/${req.id}/pay`, { reference: 'UTR123456', note: 'IMPS' });
            assert.equal(paid.status, 200, paid.text); assert.equal(paid.body.data.request.status, 'paid'); assert.equal(paid.body.data.request.payoutReference, 'UTR123456');
            assert.equal(await holdOf(), 0, 'nothing is held any more');
            assert.equal(await accountPaise('taxi_bank'), 40_000);
            assert.equal(await driverPaise(d), 60_000);
            assert.ok(await everyPostingBalances() >= 3);
            const synced = await TaxiWithdrawalRequest.findById(req.id).lean();
            assert.ok(synced.ledgerSyncedAt && synced.holdPosted);
            assert.deepEqual(synced.history.map((h) => h.status), ['pending', 'approved', 'paid']);
            assert.equal(await AuditLog.countDocuments({ action: { $in: ['taxi.withdrawal.approved', 'taxi.withdrawal.paid'] } }), 2);
        });

        test('repeating an approve / pay / reject changes nothing: no second ledger row, no second history entry', async () => {
            const d = await makeDriver({ world, clock }); const a = as(await taxiAdmin());
            await fund(d, 500);
            const id = (await ask(d, 200)).body.data.request.id;
            await a('PATCH', `/wallet/drivers/withdrawals/${id}/approve`);
            const again = await a('POST', `/wallet/drivers/withdrawals/${id}/approve`);
            assert.equal(again.status, 200); assert.equal(again.body.data.duplicate, true);
            await a('PATCH', `/wallet/drivers/withdrawals/${id}/pay`, { reference: 'REF-ONE' });
            const rows = await LedgerEntry.countDocuments();
            const dup = await a('PATCH', `/wallet/drivers/withdrawals/${id}/pay`, { reference: 'REF-ONE' });
            assert.equal(dup.status, 200); assert.equal(dup.body.data.duplicate, true);
            assert.equal(await LedgerEntry.countDocuments(), rows);
            assert.equal((await TaxiWithdrawalRequest.findById(id).lean()).history.length, 3);
        });

        test('what a driver can still ask for is read from the LEDGER, never from the cached balance', async () => {
            const d = await makeDriver({ world, clock });
            await fund(d, 600);
            await TaxiDriver.updateOne({ _id: d.id }, { $set: { 'wallet.balance': 99_999 } }); // a stale / tampered cache
            const r = await ask(d, 700);
            assert.equal(r.status, 409, r.text);
            assert.match(r.body.message, /available balance/);
            assert.equal(await holdOf(), 0);
        });

        test('concurrent requests can never overdraw: five at once for Rs 300 against Rs 500, exactly one wins', async () => {
            const d = await makeDriver({ world, clock });
            await fund(d, 500);
            const out = await Promise.all([...Array(5)].map(() => ask(d, 300)));
            assert.equal(out.filter((r) => r.status === 201).length, 1, out.map((r) => r.status).join(','));
            assert.ok(out.filter((r) => r.status !== 201).every((r) => r.status === 409));
            assert.equal(await driverPaise(d), 20_000); assert.equal(await holdOf(), 30_000);
            assert.equal(await TaxiWithdrawalRequest.countDocuments({ driver_id: d.id }), 1);
        });

        test('a retry with the same Idempotency-Key is the same request: one request, one hold', async () => {
            const d = await makeDriver({ world, clock });
            await fund(d, 800);
            const first = await ask(d, 300, {}, { 'idempotency-key': KEY(1) });
            const second = await ask(d, 300, {}, { 'idempotency-key': KEY(1) });
            assert.equal(first.status, 201); assert.equal(second.status, 200); assert.equal(second.body.data.duplicate, true);
            assert.equal(first.body.data.request.id, second.body.data.request.id);
            assert.equal(await holdOf(), 30_000); assert.equal(await TaxiWithdrawalRequest.countDocuments({ driver_id: d.id }), 1);
            const bad = await ask(d, 100, {}, { 'idempotency-key': 'short' });
            assert.equal(bad.status, 400);
            const parallel = await Promise.all([...Array(4)].map(() => ask(d, 100, {}, { 'idempotency-key': KEY(2) })));
            assert.equal(new Set(parallel.map((r) => r.body.data?.request?.id)).size, 1, 'four taps at once are one request');
            assert.equal(await holdOf(), 40_000);
        });
    });

    // =============================================================================================== refusals
    describe('who may not withdraw, and how much', () => {
        test('amounts: zero, negative, text, three decimals, above the cap, below the minimum, above the balance', async () => {
            const d = await makeDriver({ world, clock });
            await fund(d, 500);
            for (const amount of [0, -5, 'abc', 100.123, 99_999_999, null]) assert.equal((await ask(d, amount)).status, 400, String(amount));
            assert.equal((await ask(d, 50)).status, 400, 'below the admin minimum of Rs 100');
            assert.equal((await ask(d, 600)).status, 409);
            assert.equal(await TaxiWithdrawalRequest.countDocuments(), 0); assert.equal(await holdOf(), 0);
        });

        test('a driver with no balance, or who owes cash commission, cannot withdraw', async () => {
            const empty = await makeDriver({ world, clock, over: { isOnline: false } }); // offline, so it is not offered the ride below
            assert.equal((await ask(empty, 100)).status, 409);
            const { p, d } = await pair();
            await settled(await completedRide(p, d)); // a cash ride: the driver now owes the commission
            assert.ok(await driverPaise(d) < 0);
            const r = await ask(d, 100);
            assert.equal(r.status, 409, r.text);
            assert.equal(await TaxiWithdrawalRequest.countDocuments(), 0);
        });

        test('withdrawals switched off by the admin, an unapproved or suspended driver, a passenger, and no token', async () => {
            const d = await makeDriver({ world, clock });
            await fund(d, 500);
            walletCfg.transferDriver = false;
            assert.equal((await ask(d, 100)).status, 403);
            walletCfg.transferDriver = true;
            const pending = await makeDriver({ world, clock, over: { status: 'pending', approve: false } });
            assert.equal((await ask(pending, 100)).status, 403);
            await TaxiDriver.updateOne({ _id: d.id }, { $set: { status: 'suspended' } });
            await new Promise((r) => setTimeout(r, 20));
            assert.equal((await ask(d, 100)).status, 403, 'a suspended driver is refused at the door');
            const p = await makePassenger();
            assert.equal((await app.call('POST', '/taxi/drivers/wallet/withdrawals', { token: p.token, body: { amount: 100 } })).status, 403);
            assert.equal((await app.call('POST', '/taxi/drivers/wallet/withdrawals', { body: { amount: 100 } })).status, 401);
            assert.equal(await TaxiWithdrawalRequest.countDocuments(), 0);
        });

        test('only a few requests may wait at once', async () => {
            const d = await makeDriver({ world, clock });
            await fund(d, 2000);
            for (let i = 0; i < 3; i += 1) assert.equal((await ask(d, 100)).status, 201);
            const fourth = await ask(d, 100);
            assert.equal(fourth.status, 409, fourth.text);
            assert.match(fourth.body.message, /waiting/);
        });
    });

    // =============================================================================================== reject, cancel, state machine
    describe('reject, cancel and the state machine', () => {
        test('reject needs a reason, gives the hold back exactly once, and a rejected request cannot be approved or paid', async () => {
            const d = await makeDriver({ world, clock }); const a = as(await taxiAdmin());
            await fund(d, 500);
            const id = (await ask(d, 300)).body.data.request.id;
            assert.equal((await a('PATCH', `/wallet/drivers/withdrawals/${id}/reject`, {})).status, 400, 'a reason is required');
            const both = await Promise.all([a('PATCH', `/wallet/drivers/withdrawals/${id}/reject`, { reason: 'Bank details do not match' }), a('PATCH', `/wallet/drivers/withdrawals/${id}/reject`, { reason: 'Bank details do not match' })]);
            assert.deepEqual(both.map((r) => r.status), [200, 200]);
            assert.equal(both.filter((r) => r.body.data.duplicate).length, 1, 'one rejected it, the other saw it already rejected');
            assert.equal(await driverPaise(d), 50_000); assert.equal(await holdOf(), 0);
            assert.equal(await ledgerRows(`withdrawal:${id}:release`), 2, 'one release posting of two legs, once');
            assert.equal((await a('PATCH', `/wallet/drivers/withdrawals/${id}/approve`)).status, 409);
            assert.equal((await a('PATCH', `/wallet/drivers/withdrawals/${id}/pay`, { reference: 'REF-XYZ' })).status, 409);
            assert.equal((await TaxiWithdrawalRequest.findById(id).lean()).reason, 'Bank details do not match');
            await everyPostingBalances();
        });

        test('invalid moves are 409 and move no money: pay before approve, approve or reject after paid', async () => {
            const d = await makeDriver({ world, clock }); const a = as(await taxiAdmin());
            await fund(d, 500);
            const id = (await ask(d, 200)).body.data.request.id;
            assert.equal((await a('PATCH', `/wallet/drivers/withdrawals/${id}/pay`, { reference: 'REF-EARLY' })).status, 409);
            await a('PATCH', `/wallet/drivers/withdrawals/${id}/approve`);
            await a('PATCH', `/wallet/drivers/withdrawals/${id}/pay`, { reference: 'REF-REAL' });
            const rows = await LedgerEntry.countDocuments();
            assert.equal((await a('PATCH', `/wallet/drivers/withdrawals/${id}/reject`, { reason: 'too late to reject' })).status, 409);
            assert.equal((await a('PATCH', `/wallet/drivers/withdrawals/${id}/approve`)).status, 409);
            assert.equal(await LedgerEntry.countDocuments(), rows);
            assert.equal((await a('PATCH', `/wallet/drivers/withdrawals/${'1'.repeat(24)}/approve`)).status, 404);
            assert.equal((await a('PATCH', '/wallet/drivers/withdrawals/not-an-id/approve')).status, 404);
        });

        test('ten approves at once: one wins, the rest are repeats, one history entry', async () => {
            const d = await makeDriver({ world, clock }); const a = as(await taxiAdmin());
            await fund(d, 500);
            const id = (await ask(d, 200)).body.data.request.id;
            const out = await Promise.all([...Array(10)].map(() => a('PATCH', `/wallet/drivers/withdrawals/${id}/approve`)));
            assert.ok(out.every((r) => r.status === 200));
            assert.equal(out.filter((r) => !r.body.data.duplicate).length, 1);
            assert.equal((await TaxiWithdrawalRequest.findById(id).lean()).history.filter((h) => h.status === 'approved').length, 1);
        });

        test('the driver can cancel a pending request (the hold goes back) but not an approved one, and not someone else\'s', async () => {
            const d = await makeDriver({ world, clock }); const other = await makeDriver({ world, clock }); const a = as(await taxiAdmin());
            await fund(d, 600);
            const id = (await ask(d, 200)).body.data.request.id;
            assert.equal((await mine(other)('PATCH', `/withdrawals/${id}/cancel`)).status, 404, 'another driver sees nothing of it');
            const c = await mine(d)('PATCH', `/withdrawals/${id}/cancel`);
            assert.equal(c.status, 200, c.text); assert.equal(c.body.data.request.status, 'cancelled');
            assert.equal(await driverPaise(d), 60_000); assert.equal(await holdOf(), 0);
            const id2 = (await ask(d, 200)).body.data.request.id;
            await a('PATCH', `/wallet/drivers/withdrawals/${id2}/approve`);
            assert.equal((await mine(d)('PATCH', `/withdrawals/${id2}/cancel`)).status, 409);
            assert.equal(await holdOf(), 20_000);
            await everyPostingBalances();
        });

        test('a crash between a status change and its ledger posting is finished by the sweep', async () => {
            const d = await makeDriver({ world, clock });
            await fund(d, 500);
            const id = (await ask(d, 300)).body.data.request.id;
            // The process died right after the conditional update: status is paid, the ledger still only has the hold.
            await TaxiWithdrawalRequest.updateOne({ _id: id }, { $set: { status: 'paid', payoutReference: 'REF-CRASH', paidAt: new Date(), ledgerSyncedAt: null } });
            assert.equal(await accountPaise('taxi_bank'), 0);
            const r = await fin().withdrawals.repair({ graceMs: -3_600_000 });
            assert.equal(r.fixed, 1);
            assert.equal(await accountPaise('taxi_bank'), 30_000); assert.equal(await holdOf(), 0);
            await fin().withdrawals.repair({ graceMs: -3_600_000 });
            assert.equal(await accountPaise('taxi_bank'), 30_000, 'a second sweep writes nothing');
            // And a request whose HOLD was never written (died between insert and posting) gets its hold.
            const lost = await TaxiWithdrawalRequest.create({ driver_id: d.id, amountPaise: 10_000, amount: 100, status: 'pending', history: [{ status: 'pending' }] });
            await fin().withdrawals.repair({ graceMs: -3_600_000 });
            assert.equal(await holdOf(), 10_000);
            assert.equal((await TaxiWithdrawalRequest.findById(lost._id).lean()).holdPosted, true);
            await everyPostingBalances();
        });

        test('a request made by the old backend is shown but cannot be moved here', async () => {
            const d = await makeDriver({ world, clock }); const a = as(await taxiAdmin());
            const old = await TaxiWithdrawalRequest.create({ driver_id: d.id, amount: 250, status: 'pending' });
            const list = await a('GET', '/wallet/drivers/withdrawals?status=pending');
            assert.equal(list.status, 200); assert.equal(list.body.data.results[0].pending_amount, 250);
            assert.equal((await a('PATCH', `/wallet/drivers/withdrawals/${old._id}/approve`)).status, 409);
            const done = await TaxiWithdrawalRequest.create({ driver_id: d.id, amount: 90, status: 'completed' });
            const got = await a('GET', `/wallet/drivers/${d.id}/withdrawals`);
            assert.equal(got.body.data.results.find((r) => r.id === String(done._id)).status, 'paid', 'the old "completed" reads as paid');
        });
    });

    // =============================================================================================== admin lists
    describe('admin withdrawal lists', () => {
        test('grouped by driver in the keys the page reads, filters by status, search, bounded pages, masked phone for a narrow admin', async () => {
            const [d1, d2] = [await makeDriver({ world, clock }), await makeDriver({ world, clock })];
            await fund(d1, 1000); await fund(d2, 1000);
            await ask(d1, 200); await ask(d1, 300); const second = (await ask(d2, 400)).body.data.request.id;
            const root = as(await taxiAdmin());
            const list = await root('GET', '/wallet/drivers/withdrawals?status=pending&limit=1&page=1');
            assert.equal(list.status, 200, list.text);
            assert.equal(list.body.data.paginator.total, 2); assert.equal(list.body.data.paginator.per_page, 1); assert.equal(list.body.data.results.length, 1);
            const all = (await root('GET', '/wallet/drivers/withdrawals?status=pending')).body.data.results;
            const row1 = all.find((r) => r.driver_id === d1.id);
            assert.equal(row1.pending_amount, 500); assert.equal(row1.status, 'pending'); assert.ok(row1.latest_request_id && row1.driver.name && row1.driver.mobile);
            assert.equal((await root('GET', `/wallet/drivers/withdrawals?status=completed`)).body.data.results.length, 0);
            await root('PATCH', `/wallet/drivers/withdrawals/${second}/reject`, { reason: 'Not eligible yet' });
            assert.equal((await root('GET', '/wallet/drivers/withdrawals?status=cancelled')).body.data.results.length, 1);
            const bySearch = await root('GET', `/wallet/drivers/withdrawals?status=all&search=${encodeURIComponent(d1.driver.phone.slice(-5))}`);
            assert.deepEqual(bySearch.body.data.results.map((r) => r.driver_id), [d1.id]);
            assert.equal((await root('GET', '/wallet/drivers/withdrawals?status=all&limit=100000&page=-4')).status, 200);
            assert.ok((await root('GET', '/wallet/drivers/withdrawals?limit=100000')).body.data.paginator.per_page <= 100);
            const ctx = await root('GET', `/wallet/drivers/withdrawals/request/${row1.latest_request_id}`);
            assert.equal(ctx.body.data.driver.id, d1.id); assert.equal(ctx.body.data.results.length, 2); assert.equal(ctx.body.data.driver.wallet.balance, 500);
            const narrow = as(await sub(['taxi_finance.read']));
            const masked = (await narrow('GET', '/wallet/drivers/withdrawals?status=all')).body.data.results[0].driver.mobile;
            assert.match(masked, /^\*+\d{4}$/, 'a finance-only admin does not see driver phone numbers');
            const flat = await root('GET', '/wallet/withdrawals?status=all');
            assert.equal(flat.body.data.paginator.total, 3); assert.equal(flat.body.data.totals.pending.count, 2); assert.equal(flat.body.data.totals.rejected.count, 1);
        });

        test('payout details are stored masked: the full number never lands in the database or a response', async () => {
            const d = await makeDriver({ world, clock }); const root = as(await taxiAdmin());
            await fund(d, 500);
            const r = await ask(d, 200, { payment_method: 'bank_transfer', payment_details: { account_number: '123456789012', ifsc: 'HDFC0001234' } });
            assert.equal(r.status, 201, r.text);
            assert.ok(!r.text.includes('123456789012') && !r.text.includes('HDFC0001234'));
            const doc = await TaxiWithdrawalRequest.findById(r.body.data.request.id).lean();
            assert.match(doc.paymentDetails.account_number, /^\*+9012$/);
            assert.ok(!JSON.stringify(doc).includes('123456789012'));
            const adminView = await root('GET', `/wallet/drivers/${d.id}/withdrawals`);
            assert.ok(!adminView.text.includes('123456789012'));
        });
    });

    // =============================================================================================== admin driver wallet
    describe('admin: driver wallet history, adjust, negative balance', () => {
        test('adjust needs a reason and a requestId, is applied once, and a debit below zero needs allowNegative', async () => {
            const d = await makeDriver({ world, clock }); const a = as(await taxiAdmin());
            const body = (o) => ({ amount: 100, operation: 'credit', description: 'Goodwill credit', requestId: KEY(10), ...o });
            assert.equal((await a('POST', `/wallet/drivers/${d.id}/adjust`, body({ description: undefined }))).status, 400, 'a reason is required');
            assert.equal((await a('POST', `/wallet/drivers/${d.id}/adjust`, body({ requestId: undefined }))).status, 400, 'a requestId is required');
            for (const amount of [0, -1, 'x', 1.234]) assert.equal((await a('POST', `/wallet/drivers/${d.id}/adjust`, body({ amount }))).status, 400, String(amount));
            assert.equal((await a('POST', `/wallet/drivers/${d.id}/adjust`, body({ operation: 'sideways' }))).status, 400);
            const first = await a('POST', `/wallet/drivers/${d.id}/adjust`, body());
            assert.equal(first.status, 200, first.text); assert.equal(first.body.data.balance, 100);
            const retry = await a('POST', `/wallet/drivers/${d.id}/adjust`, body());
            assert.equal(retry.body.data.duplicate, true); assert.equal(await driverPaise(d), 10_000);
            const burst = await Promise.all([...Array(6)].map(() => a('POST', `/wallet/drivers/${d.id}/adjust`, body({ requestId: KEY(11), amount: 5 }))));
            assert.equal(burst.filter((r) => r.body.data.applied).length, 1); assert.equal(await driverPaise(d), 10_500);
            const over = await a('POST', `/wallet/drivers/${d.id}/adjust`, body({ operation: 'debit', amount: 500, requestId: KEY(12) }));
            assert.equal(over.status, 409, over.text); assert.equal(over.body.error?.code ?? over.body.code ?? 'WOULD_GO_NEGATIVE', 'WOULD_GO_NEGATIVE');
            const forced = await a('POST', `/wallet/drivers/${d.id}/adjust`, body({ operation: 'debit', amount: 500, requestId: KEY(12), allowNegative: true }));
            assert.equal(forced.status, 200, forced.text); assert.equal(await driverPaise(d), -39_500);
            const hist = await a('GET', `/wallet/drivers/${d.id}/history?limit=2`);
            assert.equal(hist.body.data.results.length, 2); assert.equal(hist.body.data.balance, -395); assert.ok(['credit', 'debit'].includes(hist.body.data.results[0].type));
            assert.equal(await AuditLog.countDocuments({ action: 'taxi.driverwallet.adjust' }), 3);
            await everyPostingBalances();
            assert.equal((await a('GET', `/wallet/drivers/${'2'.repeat(24)}/history`)).status, 404);
        });

        test('the negative-balance list shows who owes the platform, with the total, search and bounded pages', async () => {
            const { p, d } = await pair(); const other = await makeDriver({ world, clock }); const a = as(await taxiAdmin());
            await fund(other, 300);
            await settled(await completedRide(p, d));
            const debt = -(await driverPaise(d));
            const out = await a('GET', '/wallet/drivers/negative-balance');
            assert.equal(out.status, 200, out.text);
            assert.deepEqual(out.body.data.results.map((r) => r._id), [d.id]);
            assert.equal(out.body.data.summary.total_outstanding, debt / 100); assert.equal(out.body.data.results[0].balance, -debt / 100);
            assert.equal((await a('GET', '/wallet/drivers/negative-balance?search=zzz-nobody')).body.data.results.length, 0);
            assert.ok((await a('GET', '/wallet/drivers/negative-balance?limit=99999')).body.data.paginator.per_page <= 100);
        });
    });

    // =============================================================================================== earnings, overview, payments, refunds
    describe('earnings, the finance overview, payments and refunds', () => {
        test('earnings equal the ledger for a known set of rides: cash + online + a cancelled one + a partial refund', async () => {
            const { p, d } = await pair(); const a = as(await taxiAdmin());
            const cash = await settled(await completedRide(p, d));
            const onlineId = await completedRide(p, d, { paymentMethod: 'Online' });
            await payOnline(p, onlineId, 'pay_e1');
            const online = await settled(onlineId);
            const q = await book(p); await rides('PATCH', `/${q.id}/cancel`, p.token, { reason: 'changed my mind' }); // a cancelled ride: no settlement, no earnings
            const refund = await a('POST', `/rides/${onlineId}/refund`, { amount: 25, reason: 'Goodwill refund', requestKey: KEY(20), confirm: true });
            assert.equal(refund.status, 200, refund.text);

            const fares = [cash.settlement.fare, online.settlement.fare];
            const commission = Math.round(cash.settlement.fare * 0.1) + Math.round(online.settlement.fare * 0.1);
            const out = await a('GET', '/dashboard/admin-earnings');
            assert.equal(out.status, 200, out.text);
            const s = out.body.data.summary;
            assert.equal(s.totalTrips, 2); assert.equal(s.grossFare, (fares[0] + fares[1]) / 100);
            assert.equal(s.adminCommission, commission / 100); assert.equal(s.driverEarnings, (fares[0] + fares[1] - commission) / 100);
            assert.equal(s.byCash, Math.round(cash.settlement.fare * 0.1) / 100); assert.equal(s.byOnline, Math.round(online.settlement.fare * 0.1) / 100);
            assert.equal(s.cashCollected, fares[0] / 100); assert.equal(s.onlineCollected, fares[1] / 100);
            assert.equal(s.averageCommission, Math.round(commission / 2) / 100);
            // The platform's ledger account says the same: its commission minus the refund it funded.
            assert.equal(await accountPaise('taxi_platform'), commission - 2500);
            const ov = (await a('GET', '/finance/overview')).body.data;
            assert.equal(ov.summary.ledger.refunds, 25); assert.equal(ov.summary.platformNet, commission / 100);
            assert.equal(ov.daily.reduce((n, r) => n + r.trips, 0), 2); assert.equal(ov.withdrawalsWaiting.count, 0);
            // breakdowns and the list add up to the summary; filters narrow it
            const zoneSum = out.body.data.breakdowns.zones.reduce((n, z) => n + z.adminCommission, 0);
            assert.equal(Math.round(zoneSum * 100), commission);
            assert.equal(out.body.data.results.length, 2); assert.equal(out.body.data.paginator.total, 2);
            assert.equal(out.body.data.results.reduce((n, r) => n + r.grossFare, 0), (fares[0] + fares[1]) / 100);
            const onlyCash = (await a('GET', '/dashboard/admin-earnings?paymentMethod=cash')).body.data;
            assert.equal(onlyCash.summary.totalTrips, 1); assert.equal(onlyCash.summary.grossFare, fares[0] / 100);
            assert.equal((await a('GET', '/dashboard/admin-earnings?from=2030-01-01&to=2030-01-31')).body.data.summary.totalTrips, 0);
            assert.equal((await a('GET', `/dashboard/admin-earnings?zone=${world.zone._id}&vehicle=${world.sedan._id}`)).body.data.summary.totalTrips, 2);
            assert.equal((await a('GET', `/dashboard/admin-earnings?search=${cash.request_id}`)).body.data.summary.totalTrips, 1);
            assert.ok((await a('GET', '/dashboard/admin-earnings?limit=99999')).body.data.paginator.per_page <= 100);
            await everyPostingBalances();
        });

        test('a refund: bounded by what was captured, idempotent by requestKey, needs confirm and a reason; a cash ride has nothing to refund', async () => {
            const { p, d } = await pair(); const a = as(await taxiAdmin());
            const id = await completedRide(p, d, { paymentMethod: 'Online' }); await payOnline(p, id, 'pay_r1'); await settled(id);
            const fare = (await ride(id)).fare;
            const body = (o) => ({ amount: 10, reason: 'Wrong route taken', requestKey: KEY(30), confirm: true, ...o });
            assert.equal((await a('POST', `/rides/${id}/refund`, body({ confirm: undefined }))).status, 400);
            assert.equal((await a('POST', `/rides/${id}/refund`, body({ reason: undefined }))).status, 400);
            assert.equal((await a('POST', `/rides/${id}/refund`, body({ requestKey: 'x' }))).status, 400);
            assert.equal((await a('POST', `/rides/${id}/refund`, body({ amount: 0 }))).status, 400);
            const first = await a('POST', `/rides/${id}/refund`, body());
            assert.equal(first.status, 200, first.text); assert.equal(first.body.data.applied, true);
            const again = await a('POST', `/rides/${id}/refund`, body());
            assert.equal(again.body.data.duplicate, true); assert.equal((await TaxiPayment.findOne({ rideId: id }).lean()).refunds.length, 1);
            const tooMuch = await a('POST', `/rides/${id}/refund`, body({ amount: fare, requestKey: KEY(31) }));
            assert.equal(tooMuch.status, 409, tooMuch.text);
            const rest = await a('POST', `/rides/${id}/refund`, body({ amount: undefined, requestKey: KEY(32) }));
            assert.equal(rest.status, 200, rest.text);
            const seen = await a('GET', `/rides/${id}/refunds`);
            assert.equal(seen.body.data.payments[0].refunded, fare); assert.equal(seen.body.data.payments[0].refundable, 0);
            const cashRide = await completedRide(p, d);
            assert.equal((await a('POST', `/rides/${cashRide}/refund`, body({ requestKey: KEY(33) }))).status, 409);
            assert.equal((await a('POST', `/rides/${'3'.repeat(24)}/refund`, body())).status, 404);
            await everyPostingBalances();
        });

        test('the passengers\' payments list is read only, filterable, with the gateway id masked and phones masked for a narrow admin', async () => {
            const { p, d } = await pair(); const root = as(await taxiAdmin());
            const id = await completedRide(p, d, { paymentMethod: 'Online' }); await payOnline(p, id, 'pay_secret_123456');
            const list = await root('GET', '/wallet/payments?status=paid&via=razorpay');
            assert.equal(list.status, 200, list.text); assert.equal(list.body.data.paginator.total, 1);
            const row = list.body.data.results[0];
            assert.equal(row.status, 'paid'); assert.equal(row.refundable, row.amount); assert.ok(row.requestId);
            assert.ok(!list.text.includes('pay_secret_123456'), 'the full gateway payment id is not shown'); assert.match(row.razorpayPaymentId, /^\*{6}123456$/);
            assert.equal((await root('GET', '/wallet/payments?status=failed')).body.data.results.length, 0);
            assert.equal((await root('GET', `/wallet/payments?search=${row.requestId}`)).body.data.results.length, 1);
            const narrow = as(await sub(['taxi_finance.read']));
            assert.match((await narrow('GET', '/wallet/payments')).body.data.results[0].userPhone, /^\*+\d{4}$/);
            assert.equal((await root('POST', '/wallet/payments', {})).status, 404, 'there is nothing to write here');
        });
    });

    // =============================================================================================== payout methods
    describe('payout methods', () => {
        test('CRUD with validation, unique names, and the driver sees only the active ones; required details are enforced', async () => {
            const d = await makeDriver({ world, clock }); const a = as(await taxiAdmin());
            await fund(d, 500);
            const m = { name: 'Bank transfer', fields: [{ type: 'text', name: 'account_number', placeholder: 'Account number', is_required: true }, { type: 'text', name: 'ifsc', is_required: true }] };
            const made = await a('POST', '/payment-methods', m);
            assert.equal(made.status, 201, made.text);
            assert.equal((await a('POST', '/payment-methods', { ...m, name: 'bank TRANSFER' })).status, 409, 'names are unique, ignoring case');
            assert.equal((await a('POST', '/payment-methods', { name: 'x' })).status, 400);
            assert.equal((await a('POST', '/payment-methods', { method_name: 'Cheque', fields: [{ type: 'text', name: 'payee', is_required: false }] })).status, 201, 'the panel posts the name as method_name');
            assert.equal((await a('POST', '/payment-methods', { name: 'Many', fields: Array(13).fill({ name: 'f' }) })).status, 400);
            await a('POST', '/payment-methods', { name: 'UPI', fields: [{ name: 'upi_id', is_required: true }], active: false });
            const list = await a('GET', '/payment-methods');
            assert.equal(list.body.data.results.length, 3); assert.equal(list.body.data.results.find((r) => r.name === 'Bank transfer').fields.length, 2);
            const theirs = await mine(d)('GET', '/payment-methods');
            assert.deepEqual(theirs.body.data.results.map((r) => r.name), ['Bank transfer', 'Cheque'], 'a switched-off method (UPI) is not offered');
            assert.equal((await ask(d, 200, { payment_method: 'Bank transfer', payment_details: { account_number: '1234567890' } })).status, 400, 'IFSC is required');
            const okAsk = await ask(d, 200, { payment_method: 'Bank transfer', payment_details: { account_number: '1234567890', ifsc: 'HDFC0001234' } });
            assert.equal(okAsk.status, 201, okAsk.text);
            assert.equal((await a('DELETE', `/payment-methods/${made.body.data.id}`)).status, 409, 'requests are still waiting on it');
            assert.equal((await a('PATCH', `/payment-methods/${made.body.data.id}`, { active: false })).body.data.active, false);
            const upi = list.body.data.results.find((r) => r.name === 'UPI');
            assert.equal((await a('DELETE', `/payment-methods/${upi.id}`)).status, 200);
            assert.equal((await a('DELETE', `/payment-methods/${upi.id}`)).status, 404);
            assert.equal(await TaxiPaymentMethod.countDocuments(), 2);
        });
    });

    // =============================================================================================== who may call what
    describe('permissions', () => {
        test('every admin finance route: no token 401, food admin 403, rides-only admin 403, finance reader can read but not write, writer can write', async () => {
            const d = await makeDriver({ world, clock }); await fund(d, 500);
            const id = (await ask(d, 200)).body.data.request.id;
            const reads = ['/wallet/drivers/withdrawals', `/wallet/drivers/withdrawals/request/${id}`, '/wallet/drivers/negative-balance', `/wallet/drivers/${d.id}/withdrawals`, `/wallet/drivers/${d.id}/history`,
                '/wallet/withdrawals', '/wallet/payments', '/dashboard/admin-earnings', '/finance/overview', '/payment-methods', `/rides/${'4'.repeat(24)}/refunds`];
            const writes = [['PATCH', `/wallet/drivers/withdrawals/${id}/approve`], ['PATCH', `/wallet/drivers/withdrawals/${id}/pay`], ['PATCH', `/wallet/drivers/withdrawals/${id}/reject`],
                ['POST', `/wallet/drivers/${d.id}/adjust`], ['POST', '/payment-methods'], ['PATCH', `/payment-methods/${'4'.repeat(24)}`], ['DELETE', `/payment-methods/${'4'.repeat(24)}`], ['POST', `/rides/${'4'.repeat(24)}/refund`]];
            const food = await app.makeAdmin({ adminLevel: 'food_superadmin' });
            const ridesOnly = as(await sub(['taxi_rides.write', 'taxi_drivers.write']));
            const reader = as(await sub(['taxi_finance.read'])); const writer = as(await sub(['taxi_finance.write']));
            for (const path of reads) {
                assert.equal((await app.call('GET', `/taxi/admin${path}`)).status, 401, `no token: ${path}`);
                assert.equal((await app.call('GET', `/taxi/admin${path}`, { token: food.token })).status, 403, `food admin: ${path}`);
                assert.equal((await ridesOnly('GET', path)).status, 403, `rides-only: ${path}`);
                assert.notEqual((await reader('GET', path)).status, 403, `finance reader may read ${path}`);
            }
            for (const [method, path] of writes) {
                assert.equal((await app.call(method, `/taxi/admin${path}`, { body: {} })).status, 401, `no token: ${method} ${path}`);
                assert.equal((await app.call(method, `/taxi/admin${path}`, { token: food.token, body: {} })).status, 403, `food admin: ${method} ${path}`);
                assert.equal((await reader(method, path, {})).status, 403, `finance reader may not ${method} ${path}`);
                assert.notEqual((await writer(method, path, {})).status, 403, `finance writer may ${method} ${path}`);
            }
            assert.equal((await as(await taxiAdmin())('GET', '/wallet/drivers/withdrawals')).status, 200);
        });

        test('driver routes: only an approved driver, only their own requests, a passenger or a food rider is refused', async () => {
            const a = await makeDriver({ world, clock }); const b = await makeDriver({ world, clock });
            await fund(a, 500); await fund(b, 500);
            const ida = (await ask(a, 200)).body.data.request.id; await ask(b, 300);
            const listB = await mine(b)('GET', '/withdrawals');
            assert.equal(listB.status, 200); assert.equal(listB.body.data.results.length, 1); assert.equal(listB.body.data.results[0].amount, 300);
            assert.ok(!listB.text.includes(ida));
            const view = await mine(a)('GET', '');
            assert.equal(view.body.data.withdrawalRequests.length, 1, 'the wallet screen lists the driver\'s own requests');
            const p = await makePassenger();
            assert.equal((await app.call('GET', '/taxi/drivers/wallet/withdrawals', { token: p.token })).status, 403);
            const foodRider = (await sessions.issue({ userId: String(new mongoose.Types.ObjectId()), role: 'DELIVERY_PARTNER' })).accessToken;
            assert.ok([401, 403].includes((await app.call('GET', '/taxi/drivers/wallet/withdrawals', { token: foodRider })).status));
            assert.equal((await app.call('GET', '/taxi/drivers/wallet/withdrawals')).status, 401);
        });
    });
});
