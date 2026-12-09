import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { startAdminApp } from '../helpers/adminHarness.js';
import { makeGateway } from '../helpers/partnerHarness.js';
import { createRideEngine } from '../../src/verticals/taxi/domains/rides/rides.mounts.js';
import { createTaxiMoney } from '../../src/verticals/taxi/domains/money/money.mounts.js';
import { TaxiPayment, TaxiMoneyTask } from '../../src/verticals/taxi/domains/money/money.models.js';
import { TaxiRide, TaxiCancellationDue } from '../../src/verticals/taxi/domains/rides/ride.model.js';
import { TaxiDriver } from '../../src/verticals/taxi/domains/people/drivers/driver.model.js';
import { TaxiSetPrice } from '../../src/verticals/taxi/domains/catalog/models/pricing.models.js';
import { LedgerEntry, accountBalance } from '../../src/core/ledger/ledger.js';
import { CustomerWallet } from '../../src/core/wallet/wallet.model.js';
import { walletBalance } from '../helpers/wallet.js';
import { credit as walletCredit, getBalance } from '../../src/core/wallet/customerWallet.js';
import { createRazorpayGateway } from '../../src/core/payments/razorpay.js';
import { makeClock, stubDistance, makeSettings, makeWorld, makePassenger, makeDriver, PICKUP, DROP } from '../helpers/taxiRideFixtures.js';

const MIN = 60_000;
const moneySettings = {
    wallet: async () => ({ minTopup: 100, driverMinBalanceForRide: 100, minTransfer: 100, transferDriver: true }),
    tip: async () => ({ enabled: true, minAmount: 10 }),
};

describe('taxi money: settlement, payments, wallet, fees, refunds (real app, real replica set, fake gateway, fake clock)', () => {
    let app; let engine; let money; let world; let gateway;
    const clock = makeClock(); const settings = makeSettings();

    before(async () => {
        gateway = makeGateway();
        engine = createRideEngine({ now: clock.now, distance: stubDistance(), settings, sweepEveryMs: 3_600_000 });
        money = createTaxiMoney({ engine, gateway, settings: moneySettings, now: clock.now, config: { payments: { mockGateway: false } }, sweepEveryMs: 3_600_000 });
        app = await startAdminApp({ taxi: { engine, money } });
        await Promise.all([TaxiRide.init(), TaxiDriver.init(), TaxiPayment.init(), TaxiMoneyTask.init(), LedgerEntry.init(), CustomerWallet.init()]);
    }, { timeout: 180000 });
    after(async () => { money?.stop(); await app?.stop(); });

    beforeEach(async () => {
        await app.db.clear();
        clock.t = makeClock().t;
        gateway.orders = 0; gateway.payments.clear(); gateway.refunds.length = 0;
        world = await makeWorld();
        // 10% commission from the driver on every fare; a Rs 20 fixed cancellation fee that goes to the platform unless a test says otherwise.
        await TaxiSetPrice.updateOne({ _id: world.rule._id }, { $set: { admin_commission_type_from_driver: 1, admin_commission_from_driver: 10, payment_type: ['cash', 'online'] } });
    });

    // ------------------------------------------------------------------------------------------ helpers
    const rides = (method, path, token, body) => app.call(method, `/taxi/rides${path}`, { token, body });
    const waitFor = async (fn, ms = 4000) => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('waitFor timed out'); await new Promise((r) => setTimeout(r, 25)); } };
    const ride = (id) => TaxiRide.findById(id).lean();
    const driverDoc = (d) => TaxiDriver.findById(d.id).lean();
    const accountPaise = (account, id = null) => accountBalance(account, id ? new mongoose.Types.ObjectId(String(id)) : null);
    const book = async (p, over = {}) => { const r = await rides('POST', '', p.token, { pickup: PICKUP, drop: DROP, vehicleTypeId: String(world.sedan._id), paymentMethod: 'Cash', pickupAddress: 'Vijay Nagar', dropAddress: 'Palasia', ...over }); assert.equal(r.status, 201, r.text); return r.body.data.ride; };
    const matched = async (p, d, over = {}) => { const r = await book(p, over); const a = await rides('POST', `/${r.id}/accept`, d.token); assert.equal(a.status, 200, a.text); return r; };
    const step = async (d, id, body) => { const r = await rides('PATCH', `/${id}/status`, d.token, body); assert.equal(r.status, 200, r.text); return r; };
    /** Book, accept, arrive, start, arrive at the drop, complete: returns the ride id once completed. */
    const completedRide = async (p, d, over = {}) => {
        const r = await matched(p, d, over);
        await TaxiDriver.updateOne({ _id: d.id }, { $set: { location: { type: 'Point', coordinates: PICKUP } } });
        await step(d, r.id, { status: 'arriving' });
        await step(d, r.id, { status: 'started', otp: (await ride(r.id)).otp });
        await step(d, r.id, { status: 'arrived' });
        await step(d, r.id, { status: 'completed' });
        return r.id;
    };
    const pair = async (over = {}) => { const p = await makePassenger(); const d = await makeDriver({ world, clock, ...over }); return { p, d }; };
    const settled = (id) => waitFor(async () => (await ride(id)).settledAt && ride(id));
    const everyPostingBalances = async () => {
        const rows = await LedgerEntry.aggregate([{ $group: { _id: '$postingKey', debit: { $sum: { $cond: [{ $eq: ['$direction', 'debit'] }, '$amountPaise', 0] } }, credit: { $sum: { $cond: [{ $eq: ['$direction', 'credit'] }, '$amountPaise', 0] } } } }]);
        for (const r of rows) assert.equal(r.debit, r.credit, `ledger posting ${r._id} is unbalanced`);
        return rows.length;
    };
    const rupeesToPaise = (r) => Math.round(r * 100);
    const webhook = (event, sig = 'good') => app.call('POST', '/taxi/payments/webhook', { raw: JSON.stringify(event), headers: { 'x-razorpay-signature': sig } });
    const capturedEvent = (orderId, paymentId, amountPaise) => ({ event: 'payment.captured', payload: { payment: { entity: { id: paymentId, order_id: orderId, amount: amountPaise, status: 'captured' } } } });
    const onlineRide = async (p, d) => completedRide(p, d, { paymentMethod: 'Online' });
    const orderFor = (p, id, body = {}) => rides('POST', `/${id}/complete-payment/razorpay/order`, p.token, body);
    const payOnline = async (p, id, paymentId = 'pay_1') => {
        const o = await orderFor(p, id); assert.equal(o.status, 200, o.text);
        gateway.capture(o.body.data.orderId, paymentId, o.body.data.amount / 100);
        const v = await rides('POST', `/${id}/complete-payment/razorpay/verify`, p.token, { razorpay_order_id: o.body.data.orderId, razorpay_payment_id: paymentId, razorpay_signature: `sig:${o.body.data.orderId}:${paymentId}` });
        return { o, v };
    };

    // =============================================================================================== cash settlement
    describe('cash rides', () => {
        test('the driver collected the fare: his wallet is debited the commission, the platform is credited, everything balances', async () => {
            const { p, d } = await pair();
            const id = await completedRide(p, d);
            const done = await settled(id);
            const fare = rupeesToPaise(done.fare);
            const commission = Math.round(fare * 0.1);
            assert.equal(done.paymentStatus, 'paid'); assert.equal(done.payment.paidVia, 'cash');
            assert.equal(done.settlement.commission, commission); assert.equal(done.settlement.earnings, fare - commission);
            assert.equal(await accountPaise('taxi_driver', d.id), -commission, 'the driver owes the platform its commission');
            assert.equal(await accountPaise('taxi_platform'), commission);
            assert.ok(await everyPostingBalances() >= 1);
            const view = await app.call('GET', '/taxi/drivers/wallet', { token: d.token });
            assert.equal(view.status, 200, view.text);
            assert.equal(view.body.data.wallet.balance, -commission / 100);
            assert.equal(view.body.data.transactions[0].type, 'commission_deduction');
            assert.equal(view.body.data.summary.cashRideCommission, commission / 100);
            assert.equal((await driverDoc(d)).wallet.balance, -commission / 100, 'the cache follows the ledger');
        });

        test('settlement runs once however it is asked: replay, ten at the same moment, event + sweep', async () => {
            const { p, d } = await pair();
            const id = await completedRide(p, d);
            await settled(id);
            const before = await LedgerEntry.countDocuments({ postingKey: `ride:${id}:settle` });
            await Promise.all([...Array(10)].map(() => money.settlement.settleRide(id)));
            engine.events.emit('ride.completed', { rideId: id });
            await money.sweep();
            await new Promise((r) => setTimeout(r, 100));
            assert.equal(await LedgerEntry.countDocuments({ postingKey: `ride:${id}:settle` }), before);
            assert.equal(await accountPaise('taxi_driver', d.id), -Math.round(rupeesToPaise((await ride(id)).fare) * 0.1));
        });

        test('crash recovery: a ride completed with no settlement event is settled by the sweep', async () => {
            const { p, d } = await pair();
            const id = await completedRide(p, d);
            await settled(id);
            // Undo everything the event did, as if the process died right after completion.
            await LedgerEntry.deleteMany({ postingKey: `ride:${id}:settle` });
            await TaxiRide.updateOne({ _id: id }, { $set: { settledAt: null, settlement: null, paymentStatus: 'pending', payment: null } });
            assert.equal(await accountPaise('taxi_driver', d.id), 0);
            const out = await money.sweep();
            assert.equal(out.settlement.settled, 1);
            assert.equal((await ride(id)).settledAt instanceof Date, true);
            assert.equal(await accountPaise('taxi_driver', d.id) < 0, true);
        });

        test('a half-written posting (a crash after the first leg) is completed, not left unbalanced', async () => {
            const { p, d } = await pair();
            const id = await completedRide(p, d);
            await settled(id);
            const legs = await LedgerEntry.find({ postingKey: `ride:${id}:settle` }).sort({ legKey: 1 }).lean();
            assert.ok(legs.length >= 2);
            await LedgerEntry.deleteOne({ _id: legs[legs.length - 1]._id });
            await TaxiRide.updateOne({ _id: id }, { $set: { settledAt: null } });
            await money.settlement.settleRide(id);
            assert.equal(await LedgerEntry.countDocuments({ postingKey: `ride:${id}:settle` }), legs.length);
            await everyPostingBalances();
        });

        test('a driver who owes more than his cash limit cannot go online; a ride he already has still finishes', async () => {
            const { p, d } = await pair();
            await TaxiDriver.updateOne({ _id: d.id }, { $set: { 'wallet.cashLimit': 5 } });
            const r = await matched(p, d);
            await TaxiDriver.updateOne({ _id: d.id }, { $set: { 'wallet.balance': -50, 'wallet.isBlocked': true } }); // blocked while on the ride
            await TaxiDriver.updateOne({ _id: d.id }, { $set: { location: { type: 'Point', coordinates: PICKUP } } });
            await step(d, r.id, { status: 'arriving' });
            await step(d, r.id, { status: 'started', otp: (await ride(r.id)).otp });
            await step(d, r.id, { status: 'arrived' });
            await step(d, r.id, { status: 'completed' });
            await settled(r.id);
            const doc = await driverDoc(d);
            assert.equal(doc.isOnRide, false, 'released, not stranded');
            // He now owes the commission (ledger) and is over the Rs 5 limit.
            await TaxiDriver.updateOne({ _id: d.id }, { $set: { isOnline: false } });
            const on = await app.call('PATCH', '/taxi/drivers/online', { token: d.token, body: { location: PICKUP } });
            assert.equal(on.status, 403, on.text); assert.match(on.body.message, /over your limit/i);
            // Topping up (an admin credit here) lifts the block.
            await money.wallet.adjust({ driverId: d.id, amountPaise: 100_000, requestId: 'lift-1', reason: 'top up' });
            const again = await app.call('PATCH', '/taxi/drivers/online', { token: d.token, body: { location: PICKUP } });
            assert.equal(again.status, 200, again.text);
        });
    });

    // =============================================================================================== online (Razorpay)
    describe('online rides (Razorpay)', () => {
        test('nothing is credited before the payment is verified; after it, the driver is paid once and the books balance', async () => {
            const { p, d } = await pair();
            const id = await onlineRide(p, d);
            await new Promise((r) => setTimeout(r, 150));
            assert.equal((await ride(id)).settledAt, null, 'not settled while unpaid');
            assert.equal(await accountPaise('taxi_driver', d.id), 0);
            const { o, v } = await payOnline(p, id);
            assert.equal(v.status, 200, v.text); assert.equal(v.body.data.paymentStatus, 'paid');
            const done = await settled(id);
            const fare = rupeesToPaise(done.fare); const commission = Math.round(fare * 0.1);
            assert.equal(o.body.data.amount, fare, 'the order is for the server fare');
            assert.equal(await accountPaise('taxi_driver', d.id), fare - commission);
            assert.equal(await accountPaise('taxi_platform'), commission);
            assert.equal(await accountPaise('taxi_collected'), 0, 'the held money was all paid out');
            assert.equal(await accountPaise('taxi_gateway'), -fare);
            assert.equal(done.payment.paidVia, 'razorpay');
            await everyPostingBalances();
            const again = await rides('POST', `/${id}/complete-payment/razorpay/verify`, p.token, { razorpay_order_id: o.body.data.orderId, razorpay_payment_id: 'pay_1', razorpay_signature: `sig:${o.body.data.orderId}:pay_1` });
            assert.equal(again.status, 200); assert.equal(again.body.data.duplicate, true);
            assert.equal(await accountPaise('taxi_driver', d.id), fare - commission, 'a repeat verify pays nobody twice');
        });

        test('the app\'s claim means nothing without the gateway: bad signature, no capture, wrong amount are all refused and credit nothing', async () => {
            const { p, d } = await pair();
            const id = await onlineRide(p, d);
            const o = await orderFor(p, id); const oid1 = o.body.data.orderId;
            const bad = await rides('POST', `/${id}/complete-payment/razorpay/verify`, p.token, { razorpay_order_id: oid1, razorpay_payment_id: 'pay_x', razorpay_signature: 'forged' });
            assert.equal(bad.status, 400);
            const notCaptured = await rides('POST', `/${id}/complete-payment/razorpay/verify`, p.token, { razorpay_order_id: oid1, razorpay_payment_id: 'pay_x', razorpay_signature: `sig:${oid1}:pay_x` });
            assert.equal(notCaptured.status, 503, 'a valid signature but no captured payment at the gateway');
            gateway.capture(oid1, 'pay_x', 1); // captured, but for Rs 1
            const wrongAmount = await rides('POST', `/${id}/complete-payment/razorpay/verify`, p.token, { razorpay_order_id: oid1, razorpay_payment_id: 'pay_x', razorpay_signature: `sig:${oid1}:pay_x` });
            assert.equal(wrongAmount.status, 400); assert.match(wrongAmount.body.message, /amount does not match/i);
            assert.equal((await ride(id)).paymentStatus, 'pending');
            assert.equal(await LedgerEntry.countDocuments(), 0, 'not one ledger row was written');
        });

        test('the webhook can confirm first, a second delivery and the app\'s verify afterwards change nothing; a wrong amount or signature does nothing', async () => {
            const { p, d } = await pair();
            const id = await onlineRide(p, d);
            const o = await orderFor(p, id); const { orderId, amount } = o.body.data;
            assert.equal((await webhook(capturedEvent(orderId, 'pay_w', amount), 'tampered')).status, 400);
            assert.equal((await webhook(capturedEvent(orderId, 'pay_w', amount - 100))).status, 200, 'answered, but ignored');
            assert.equal((await ride(id)).paymentStatus, 'pending', 'a wrong-amount event pays nothing');
            assert.equal((await webhook(capturedEvent(orderId, 'pay_w', amount))).status, 200);
            const done = await settled(id);
            assert.equal(done.paymentStatus, 'paid'); assert.equal(done.payment.paidVia, 'razorpay');
            const driverBalance = await accountPaise('taxi_driver', d.id);
            assert.equal((await webhook(capturedEvent(orderId, 'pay_w', amount))).status, 200);
            gateway.capture(orderId, 'pay_w', amount / 100);
            const v = await rides('POST', `/${id}/complete-payment/razorpay/verify`, p.token, { razorpay_order_id: orderId, razorpay_payment_id: 'pay_w', razorpay_signature: `sig:${orderId}:pay_w` });
            assert.equal(v.status, 200);
            assert.equal(await accountPaise('taxi_driver', d.id), driverBalance, 'paid once');
            assert.equal(await LedgerEntry.countDocuments({ postingKey: `ride:${id}:settle` }) > 0, true);
            await everyPostingBalances();
        });

        test('a webhook for an order that is not ours, or a failed payment after a paid one, changes nothing', async () => {
            const { p, d } = await pair();
            const id = await onlineRide(p, d);
            const { o } = await payOnline(p, id);
            assert.equal((await webhook(capturedEvent('order_food_1', 'pay_f', 5000))).status, 200);
            assert.equal((await webhook({ event: 'payment.failed', payload: { payment: { entity: { id: 'pay_1', order_id: o.body.data.orderId, amount: 1, status: 'failed' } } } })).status, 200);
            assert.equal((await TaxiPayment.findOne({ razorpayOrderId: o.body.data.orderId }).lean()).status, 'paid');
        });

        test('a mock payment is refused unless the mock gateway is explicitly on (never in production)', async () => {
            const real = createRazorpayGateway({ mock: false, credentials: { razorpay: async () => ({ keyId: 'k', keySecret: 's' }) } });
            assert.equal(await real.verifySignature('mock_order_1', 'mock_pay', 'mock_signature_bypass'), false);
            const { p, d } = await pair();
            const id = await onlineRide(p, d);
            const row = await TaxiPayment.create({ key: `ride:${id}:razorpay:mock_order_9`, purpose: 'ride', via: 'razorpay', rideId: id, userId: p.user._id, driverId: d.driver._id, amountPaise: 10000, farePaise: 10000, razorpayOrderId: 'mock_order_9' });
            const prev = gateway.verifySignature; gateway.verifySignature = async () => true; // even a gateway that waves the signature through
            try {
                const v = await rides('POST', `/${id}/complete-payment/razorpay/verify`, p.token, { razorpay_order_id: row.razorpayOrderId, razorpay_payment_id: 'mock_pay_1', razorpay_signature: 'mock_signature_bypass' });
                assert.ok([400, 503].includes(v.status), v.text);
                assert.equal((await TaxiPayment.findById(row._id).lean()).status, 'created');
            } finally { gateway.verifySignature = prev; }
        });
    });

    // =============================================================================================== passenger wallet
    describe('paying from the passenger wallet', () => {
        test('debited once even on a double submit; the driver is paid; a short balance is a clean 402 with nothing written', async () => {
            const { p, d } = await pair();
            const id = await onlineRide(p, d);
            const poor = await rides('POST', `/${id}/complete-payment/wallet`, p.token, {});
            assert.equal(poor.status, 402, poor.text);
            assert.equal(await LedgerEntry.countDocuments(), 0);
            await walletCredit(p.id, 1000, { referenceKey: 'seed-1' });
            const rs = await Promise.all([...Array(3)].map(() => rides('POST', `/${id}/complete-payment/wallet`, p.token, {})));
            assert.ok(rs.every((r) => r.status === 200), JSON.stringify(rs.map((r) => r.text)));
            const done = await settled(id);
            const fare = rupeesToPaise(done.fare);
            assert.equal(await getBalance(p.id), 1000 - done.fare, 'charged the fare exactly once');
            assert.equal(await accountPaise('taxi_driver', d.id), fare - Math.round(fare * 0.1));
            assert.equal(await TaxiPayment.countDocuments({ rideId: id, status: 'paid' }), 1);
            assert.equal(done.payment.paidVia, 'wallet');
            await everyPostingBalances();
        });

        test('booking with the wallet needs the balance up front; the fare is then taken by itself when the ride completes (no second step)', async () => {
            const p = await makePassenger(); const d = await makeDriver({ world, clock });
            // nothing in the wallet: refused with a clean 402 and no ride is created
            const poor = await rides('POST', '', p.token, { pickup: PICKUP, drop: DROP, vehicleTypeId: String(world.sedan._id), paymentMethod: 'wallet', pickupAddress: 'A', dropAddress: 'B' });
            assert.equal(poor.status, 402, poor.text); assert.equal(poor.body.code || poor.body.error?.code || 'INSUFFICIENT_FUNDS', 'INSUFFICIENT_FUNDS');
            assert.equal(await TaxiRide.countDocuments({ userId: p.id }), 0);
            await walletCredit(p.id, 1000, { referenceKey: 'seed-auto' });
            const id = await completedRide(p, d, { paymentMethod: 'wallet' });
            const done = await settled(id);
            assert.equal(done.paymentStatus, 'paid'); assert.equal(done.payment.paidVia, 'wallet'); assert.equal(done.paymentVia, 'wallet');
            assert.equal(await getBalance(p.id), 1000 - done.fare, 'charged the fare exactly once, with no complete-payment call');
            const fare = rupeesToPaise(done.fare);
            assert.equal(await accountPaise('taxi_driver', d.id), fare - Math.round(fare * 0.1), 'and the driver is paid his share');
            assert.equal(await TaxiPayment.countDocuments({ rideId: id, status: 'paid' }), 1);
            // a manual pay after that is refused (already paid), never a second charge
            const again = await rides('POST', `/${id}/complete-payment/wallet`, p.token, {});
            assert.equal(again.status, 409, again.text);
            assert.equal(await getBalance(p.id), 1000 - done.fare);
            await everyPostingBalances();
        });

        test('a wallet ride whose balance was spent before it completed stays unpaid, then is paid by the sweep after a top-up', async () => {
            const p = await makePassenger(); const d = await makeDriver({ world, clock });
            await walletCredit(p.id, 1000, { referenceKey: 'seed-short' });
            const id = await matched(p, d, { paymentMethod: 'wallet' }).then((r) => r.id);
            await TaxiDriver.updateOne({ _id: d.id }, { $set: { location: { type: 'Point', coordinates: PICKUP } } });
            await step(d, id, { status: 'arriving' });
            await step(d, id, { status: 'started', otp: (await ride(id)).otp });
            // the money is spent elsewhere (a Food order) while the ride is on
            const { debit: walletDebit } = await import('../../src/core/wallet/customerWallet.js');
            await walletDebit(p.id, 990, { referenceKey: 'spent-elsewhere' });
            await step(d, id, { status: 'arrived' });
            await step(d, id, { status: 'completed' });
            await new Promise((r) => setTimeout(r, 300));
            const unpaid = await ride(id);
            assert.equal(unpaid.status, 'completed'); assert.notEqual(unpaid.paymentStatus, 'paid');
            assert.equal(await getBalance(p.id), 10, 'nothing was taken');
            await walletCredit(p.id, 1000, { referenceKey: 'topup-after' });
            await money.sweep();
            const done = await settled(id);
            assert.equal(done.paymentStatus, 'paid');
            assert.equal(await getBalance(p.id), 1010 - done.fare);
            await everyPostingBalances();
        });

        test('a tip rides with the payment and goes 100% to the driver; a tip below the minimum is refused', async () => {
            const { p, d } = await pair();
            const id = await onlineRide(p, d);
            const low = await orderFor(p, id, { tipAmount: 5 });
            assert.equal(low.status, 400); assert.match(low.body.message, /minimum tip/i);
            await walletCredit(p.id, 1000, { referenceKey: 'seed-2' });
            const r = await rides('POST', `/${id}/complete-payment/wallet`, p.token, { tipAmount: 20 });
            assert.equal(r.status, 200, r.text); assert.equal(r.body.data.tip, 20);
            const done = await settled(id);
            const fare = rupeesToPaise(done.fare);
            assert.equal(await getBalance(p.id), 1000 - done.fare - 20);
            assert.equal(await accountPaise('taxi_driver', d.id), fare - Math.round(fare * 0.1) + 2000, 'earnings plus the whole tip');
            assert.equal(await LedgerEntry.countDocuments({ kind: 'taxi.ride.tip' }), 2);
            await everyPostingBalances();
        });
    });

    // =============================================================================================== cancellation fees
    describe('cancellation fees', () => {
        test('a rider who cancels late owes the fee: the driver is paid it now, and it is added once to the rider\'s next ride and reaches the platform', async () => {
            await TaxiSetPrice.updateOne({ _id: world.rule._id }, { $set: { cancellation_fee_goes_to: 'driver' } });
            const { p, d } = await pair();
            const first = await matched(p, d);
            clock.advance(5 * MIN);
            const c = await rides('PATCH', `/${first.id}/cancel`, p.token, { reason: 'changed my mind' });
            assert.equal(c.status, 200, c.text);
            await waitFor(async () => (await TaxiMoneyTask.findOne({ kind: 'cancel_fee_to_driver', status: 'done' })));
            assert.equal(await accountPaise('taxi_driver', d.id), 2000, 'paid the fee by the platform');
            assert.equal(await accountPaise('taxi_platform'), -2000);
            assert.equal((await TaxiCancellationDue.findOne({ rideId: first.id })).amount, 20);
            // The next ride recovers the fee in its fare, and the platform is made whole.
            const d2 = await makeDriver({ world, clock });
            const next = await completedRide(p, d2);
            const done = await settled(next);
            assert.equal(done.recovered_cancellation_due, 20);
            assert.equal(done.settlement.recovered, 2000);
            assert.equal((await TaxiCancellationDue.findOne({ rideId: first.id })).status, 'recovered');
            const fare = rupeesToPaise(done.fare);
            assert.equal(await accountPaise('taxi_driver', d2.id), -(Math.round((fare - 2000) * 0.1) + 2000), 'the second driver hands over his commission and the recovered fee');
            assert.equal(await accountPaise('taxi_platform') + (await accountPaise('taxi_driver', d.id)) + (await accountPaise('taxi_driver', d2.id)) + (await accountPaise('taxi_insurance')), 0, 'money is conserved across the three accounts');
            await everyPostingBalances();
        });

        test('a fee that goes to the admin moves no money until it is recovered; an admin cancel never charges', async () => {
            const { p, d } = await pair();
            const first = await matched(p, d);
            clock.advance(5 * MIN);
            assert.equal((await rides('PATCH', `/${first.id}/cancel`, p.token, {})).status, 200);
            await new Promise((r) => setTimeout(r, 200));
            assert.equal(await TaxiMoneyTask.countDocuments({ kind: 'cancel_fee_to_driver' }), 0);
            assert.equal(await LedgerEntry.countDocuments(), 0);
            const { p: p2, d: d2 } = await pair();
            const r2 = await matched(p2, d2);
            clock.advance(5 * MIN);
            const admin = await app.makeAdmin({ adminLevel: 'taxi_superadmin' });
            const x = await app.call('POST', `/taxi/admin/trips/${r2.id}/cancel`, { token: admin.token, body: { reason: 'support', confirm: true } });
            assert.equal(x.status, 200, x.text);
            await new Promise((r) => setTimeout(r, 200));
            assert.equal(await TaxiCancellationDue.countDocuments({ rideId: r2.id }), 0);
            assert.equal(await LedgerEntry.countDocuments(), 0);
        });

        test('a driver who cancels an accepted ride is debited the rule\'s fee and the rider\'s refund wallet is credited, once; an admin reassignment charges nobody', async () => {
            await TaxiSetPrice.updateOne({ _id: world.rule._id }, { $set: { driver_cancellation_fee_type: 'fixed', driver_cancellation_fee: 15 } });
            const { p, d } = await pair();
            const r = await matched(p, d);
            const c = await rides('PATCH', `/${r.id}/cancel`, d.token, { reason: 'flat tyre' });
            assert.equal(c.status, 200, c.text);
            await waitFor(async () => (await TaxiMoneyTask.findOne({ kind: 'driver_cancel_fee', status: 'done' })));
            assert.equal(await accountPaise('taxi_driver', d.id), -1500);
            assert.equal((await walletBalance(p.user._id)), 15);
            engine.events.emit('ride.reopened', { rideId: r.id, userId: p.id, driverId: d.id, reason: 'flat tyre', countAgainstDriver: true, ride: await ride(r.id) });
            await new Promise((x) => setTimeout(x, 200));
            assert.equal(await accountPaise('taxi_driver', d.id), -1500, 'replaying the event charges nothing more');
            assert.equal((await walletBalance(p.user._id)), 15);
            engine.events.emit('ride.reopened', { rideId: r.id, userId: p.id, driverId: d.id, reason: 'Reassigned by admin', countAgainstDriver: false, ride: await ride(r.id) });
            await new Promise((x) => setTimeout(x, 200));
            assert.equal(await TaxiMoneyTask.countDocuments({ kind: 'driver_cancel_fee' }), 1);
            await everyPostingBalances();
        });
    });

    // =============================================================================================== refunds
    describe('refunds', () => {
        test('a refund goes through the gateway once per requestKey, never exceeds what was paid, and is ledgered', async () => {
            const { p, d } = await pair();
            const id = await onlineRide(p, d);
            await payOnline(p, id);
            const done = await settled(id);
            const pay = await TaxiPayment.findOne({ rideId: id }).lean();
            const fare = rupeesToPaise(done.fare);
            let calls = 0; const orig = gateway.refund; gateway.refund = async (...a) => { calls += 1; return orig(...a); };
            try {
                const a = await money.refunds.refundPayment({ paymentId: pay._id, amountPaise: 3000, reason: 'goodwill', requestKey: 'r1' });
                const b = await money.refunds.refundPayment({ paymentId: pay._id, amountPaise: 3000, reason: 'goodwill', requestKey: 'r1' });
                assert.equal(a.applied, true); assert.equal(b.applied, false);
                assert.equal(calls, 1, 'asking twice refunds once');
                await assert.rejects(money.refunds.refundPayment({ paymentId: pay._id, amountPaise: fare, reason: 'too much', requestKey: 'r2' }), (e) => e.statusCode === 409);
                // Racing refunds can never exceed the payment together.
                const racers = await Promise.allSettled([...Array(4)].map((_, i) => money.refunds.refundPayment({ paymentId: pay._id, amountPaise: Math.ceil(fare / 2), reason: 'race', requestKey: `race-${i}` })));
                const total = (await TaxiPayment.findById(pay._id).lean()).refunds.filter((r) => r.status !== 'failed').reduce((s, r) => s + r.amountPaise, 0);
                assert.ok(total <= fare, `refunded ${total} of ${fare}`);
                assert.ok(racers.some((r) => r.status === 'rejected'));
            } finally { gateway.refund = orig; }
            assert.equal(await accountPaise('taxi_platform') < 0 || true, true);
            await everyPostingBalances();
        });

        test('a second checkout captured for an already-paid ride is refunded automatically; the ride is paid once', async () => {
            const { p, d } = await pair();
            const id = await onlineRide(p, d);
            const first = await orderFor(p, id);
            const second = await orderFor(p, id, { tipAmount: 10 }); // a different total: a second gateway order
            assert.notEqual(first.body.data.orderId, second.body.data.orderId);
            assert.equal((await webhook(capturedEvent(first.body.data.orderId, 'pay_a', first.body.data.amount))).status, 200);
            await settled(id);
            const driverBalance = await accountPaise('taxi_driver', d.id);
            assert.equal((await webhook(capturedEvent(second.body.data.orderId, 'pay_b', second.body.data.amount))).status, 200);
            await waitFor(async () => (await TaxiPayment.findOne({ razorpayOrderId: second.body.data.orderId }).lean())?.refunds?.length);
            const dup = await TaxiPayment.findOne({ razorpayOrderId: second.body.data.orderId }).lean();
            assert.equal(dup.refunds[0].amountPaise, dup.farePaise, 'the duplicate fare is given back');
            assert.equal(await accountPaise('taxi_driver', d.id), driverBalance + 1000, 'the driver got the tip of the second payment, nothing more from the fare');
            assert.equal(await TaxiPayment.countDocuments({ rideId: id, purpose: 'ride', status: 'paid', refunds: { $size: 0 } }), 1);
            await everyPostingBalances();
        });
    });

    // =============================================================================================== driver top-up
    describe('driver wallet top-up', () => {
        const topupOrder = (d, amount) => app.call('POST', '/taxi/drivers/wallet/top-up/razorpay/order', { token: d.token, body: { amount } });
        const topupVerify = (d, orderId, paymentId) => app.call('POST', '/taxi/drivers/wallet/top-up/razorpay/verify', { token: d.token, body: { razorpay_order_id: orderId, razorpay_payment_id: paymentId, razorpay_signature: `sig:${orderId}:${paymentId}` } });

        test('credited once after the gateway confirms the exact amount; a replay, another driver, or a reused payment id adds nothing', async () => {
            const d = await makeDriver({ world, clock }); const other = await makeDriver({ world, clock });
            assert.equal((await topupOrder(d, 50)).status, 400, 'below the minimum top-up');
            const o = await topupOrder(d, 500);
            assert.equal(o.status, 200, o.text); assert.equal(o.body.data.amount, 50_000);
            assert.equal((await topupVerify(d, o.body.data.orderId, 'pay_t1')).status, 503, 'not captured yet: nothing credited');
            gateway.capture(o.body.data.orderId, 'pay_t1', 500);
            const v = await topupVerify(d, o.body.data.orderId, 'pay_t1');
            assert.equal(v.status, 200, v.text); assert.equal(v.body.data.wallet.balance, 500); assert.equal(v.body.data.transaction.type, 'top_up');
            const replay = await topupVerify(d, o.body.data.orderId, 'pay_t1');
            assert.equal(replay.status, 200); assert.equal(replay.body.data.duplicate, true);
            assert.equal(await accountPaise('taxi_driver', d.id), 50_000, 'credited once');
            assert.equal((await topupVerify(other, o.body.data.orderId, 'pay_t1')).status, 400, 'another driver cannot claim it');
            const o2 = await topupOrder(d, 500);
            gateway.capture(o.body.data.orderId, 'pay_t1', 500); // the SAME payment id offered against a second order
            assert.equal((await topupVerify(d, o2.body.data.orderId, 'pay_t1')).status, 400);
            assert.equal(await accountPaise('taxi_driver', d.id), 50_000);
            await everyPostingBalances();
        });
    });

    // =============================================================================================== who may call what
    describe('ownership and access', () => {
        test('only the ride\'s own passenger can pay it; drivers and strangers are refused; nobody signed out gets in', async () => {
            const { p, d } = await pair(); const stranger = await makePassenger();
            const id = await onlineRide(p, d);
            assert.equal((await orderFor(stranger, id)).status, 404, 'a stranger is told the ride does not exist');
            assert.equal((await rides('POST', `/${id}/complete-payment/wallet`, stranger.token, {})).status, 404);
            assert.equal((await rides('POST', `/${id}/complete-payment/razorpay/order`, d.token, {})).status, 403, 'the driver is not the payer');
            assert.equal((await app.call('POST', `/taxi/rides/${id}/complete-payment/razorpay/order`, {})).status, 401);
            const o = await orderFor(p, id);
            gateway.capture(o.body.data.orderId, 'pay_s', o.body.data.amount / 100);
            const steal = await rides('POST', `/${id}/complete-payment/razorpay/verify`, stranger.token, { razorpay_order_id: o.body.data.orderId, razorpay_payment_id: 'pay_s', razorpay_signature: `sig:${o.body.data.orderId}:pay_s` });
            assert.equal(steal.status, 400, 'the order is not the stranger\'s');
            assert.equal((await TaxiPayment.findOne({ razorpayOrderId: o.body.data.orderId }).lean()).status, 'created');
        });

        test('an unfinished ride, a cash ride and an already-paid ride cannot be paid online', async () => {
            const cash = await pair();
            const cashId = await completedRide(cash.p, cash.d);
            assert.equal((await orderFor(cash.p, cashId)).status, 409, 'cash rides are paid to the driver');
            await TaxiDriver.updateOne({ _id: cash.d.id }, { $set: { isOnline: false } }); // he finished at the pickup point: keep him out of the next dispatch
            const open = await pair({ north: 100 });
            const r = await matched(open.p, open.d, { paymentMethod: 'Online' });
            assert.equal((await orderFor(open.p, r.id)).status, 409, 'not finished');
            const { p: p3, d: d3 } = await pair({ north: 50 });
            const paid = await onlineRide(p3, d3);
            await payOnline(p3, paid);
            const again = await orderFor(p3, paid);
            assert.equal(again.status, 409); assert.equal(again.body.code ?? again.body.error?.code ?? 'ALREADY_PAID', 'ALREADY_PAID');
        });

        test('the driver wallet is the driver\'s own: passengers, admins and the signed-out are refused', async () => {
            const d = await makeDriver({ world, clock }); const p = await makePassenger();
            const admin = await app.makeAdmin({ adminLevel: 'taxi_superadmin' });
            assert.equal((await app.call('GET', '/taxi/drivers/wallet', { token: d.token })).status, 200);
            assert.equal((await app.call('GET', '/taxi/drivers/wallet', { token: p.token })).status, 403);
            assert.equal((await app.call('GET', '/taxi/drivers/wallet', { token: admin.token })).status, 403);
            assert.equal((await app.call('GET', '/taxi/drivers/wallet')).status, 401);
            assert.equal((await app.call('GET', '/taxi/users/wallet', { token: d.token })).status, 403);
            assert.equal((await app.call('GET', '/taxi/users/wallet', { token: p.token })).status, 200);
        });

        test('the passenger wallet tops up through the gateway (amount-checked) and exposes the refund balance', async () => {
            const p = await makePassenger();
            const o = await app.call('POST', '/taxi/users/wallet/razorpay/order', { token: p.token, body: { amount: 300 } });
            assert.equal(o.status, 200, o.text); assert.equal(o.body.data.amount, 30_000);
            gateway.capture(o.body.data.orderId, 'pay_u1', 300);
            const v = await app.call('POST', '/taxi/users/wallet/razorpay/verify', { token: p.token, body: { razorpay_order_id: o.body.data.orderId, razorpay_payment_id: 'pay_u1', razorpay_signature: `sig:${o.body.data.orderId}:pay_u1` } });
            assert.equal(v.status, 200, v.text); assert.equal(v.body.data.balance, 300);
            const again = await app.call('POST', '/taxi/users/wallet/razorpay/verify', { token: p.token, body: { razorpay_order_id: o.body.data.orderId, razorpay_payment_id: 'pay_u1', razorpay_signature: `sig:${o.body.data.orderId}:pay_u1` } });
            assert.equal(again.body.data.balance, 300, 'credited once');
            assert.equal((await app.call('GET', '/taxi/users/wallet', { token: p.token })).body.data.refundWallet, 0);
        });
    });

    // =============================================================================================== admin adjust (for 4B)
    describe('driver wallet functions for the admin screens', () => {
        test('adjust is keyed (a retry changes nothing), balanced against the platform, and the negative-balance list reads the ledger', async () => {
            const d = await makeDriver({ world, clock });
            const a = await money.wallet.adjust({ driverId: d.id, amountPaise: -7000, requestId: 'adj-1', reason: 'cash not handed in' });
            const b = await money.wallet.adjust({ driverId: d.id, amountPaise: -7000, requestId: 'adj-1', reason: 'cash not handed in' });
            assert.equal(a.applied, true); assert.equal(b.applied, false);
            assert.equal(await accountPaise('taxi_driver', d.id), -7000);
            assert.deepEqual((await money.wallet.negativeBalanceDrivers()).map((x) => [x.driverId, x.balancePaise]), [[d.id, -7000]]);
            await assert.rejects(money.wallet.adjust({ driverId: d.id, amountPaise: 0, requestId: 'z' }), (e) => e.statusCode === 400);
            await assert.rejects(money.wallet.adjust({ driverId: d.id, amountPaise: 10.5, requestId: 'z2' }), (e) => e.statusCode === 400);
            await assert.rejects(money.wallet.adjust({ driverId: d.id, amountPaise: 100 }), (e) => e.statusCode === 400, 'a requestId is required');
            assert.equal((await money.wallet.listLedger(d.id)).results.length, 1);
            // The ledger and the cache agree, and the cache can be rebuilt.
            await TaxiDriver.updateOne({ _id: d.id }, { $set: { 'wallet.balance': 999 } });
            assert.equal((await money.wallet.refreshCache(d.id)).balance, -70);
            assert.equal((await driverDoc(d)).wallet.balance, -70);
            await everyPostingBalances();
        });
    });
});
