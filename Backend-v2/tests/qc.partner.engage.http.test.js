import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestDb } from './helpers/testDb.js';
import { startPartnerApp } from './helpers/qcPartnerHarness.js';
import { makeRestaurant } from './helpers/qcFactories.js';
import { signAccessToken } from '../src/core/auth/token.js';
import { QCSeller } from '../src/verticals/quickCommerce/domains/restaurants/restaurant.model.js';
import { QCOrder } from '../src/verticals/quickCommerce/domains/orders/order.model.js';
import { createPartnerFinance } from '../src/verticals/quickCommerce/domains/partner/partnerFinance.service.js';
import { createPartnerAccount } from '../src/verticals/quickCommerce/domains/partner/partnerAccount.service.js';
import { AuthSession } from '../src/core/auth/sessions.js';
import { Customer } from '../src/core/customers/customer.model.js';

const at = (days) => new Date(Date.now() - days * 86_400_000);
const day = (d) => new Date(d.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10);

/** The checks shared by the service-level and the HTTP describes: `api` hides how the call is made. */
const suite = (ctx, api) => {
    const order = (...args) => ctx.order(...args);
    describe('reviews', () => {
        test('the owner answers a rating; the reply is saved, shown with the star breakdown, and can be edited', async () => {
            const o = await order(ctx.a._id, { ratings: { restaurant: { rating: 5, comment: 'Fresh produce' } } });
            const r = await api.reply(o._id, { reply: 'Thank you Asha!' });
            assert.equal(r.reply, 'Thank you Asha!');
            const got = await api.reviews();
            assert.deepEqual([got.reviews[0].comment, got.reviews[0].reply], ['Fresh produce', 'Thank you Asha!']);
            assert.deepEqual(got.summary.breakdown, { 1: 0, 2: 0, 3: 0, 4: 0, 5: 1 });
            await api.reply(o._id, { reply: 'Thanks again, come back soon' });
            assert.equal((await api.reviews()).reviews[0].reply, 'Thanks again, come back soon');
        });

        test('refused: empty or too long reply, an unrated order, another store review, a made-up id', async () => {
            const rated = await order(ctx.a._id, { ratings: { restaurant: { rating: 2, comment: 'Late' } } });
            const unrated = await order(ctx.a._id);
            const theirs = await order(ctx.b._id, { ratings: { restaurant: { rating: 4, comment: 'Fine' } } });
            assert.equal(await api.replyStatus(rated._id, { reply: '' }), 400);
            assert.equal(await api.replyStatus(rated._id, { reply: 'x'.repeat(501) }), 400);
            assert.equal(await api.replyStatus(unrated._id, { reply: 'Hello there' }), 404);
            assert.equal(await api.replyStatus(theirs._id, { reply: 'Hello there' }), 404);
            assert.equal(await api.replyStatus('nope', { reply: 'Hello there' }), 404);
            assert.equal((await QCOrder.findById(theirs._id).lean()).ratings.restaurant.reply, '', 'nothing leaked to another store');
        });
    });

    describe('statements', () => {
        test('one statement per month, newest first: delivered orders only, this month open and earlier ones closed', async () => {
            await order(ctx.a._id, { deliveryState: { deliveredAt: new Date() }, pricing: { subtotal: 300, total: 300 } });
            await order(ctx.a._id, { deliveryState: { deliveredAt: new Date() }, pricing: { subtotal: 100, total: 100 } });
            await order(ctx.a._id, { deliveryState: { deliveredAt: at(45) }, pricing: { subtotal: 500, total: 500 } });
            await order(ctx.a._id, { orderStatus: 'cancelled_by_user', deliveryState: { deliveredAt: new Date() }, pricing: { subtotal: 999, total: 999 } });
            await order(ctx.b._id, { deliveryState: { deliveredAt: new Date() }, pricing: { subtotal: 777, total: 777 } });
            const list = (await api.invoices('?months=3')).invoices;
            assert.equal(list.length, 3);
            assert.deepEqual([list[0].status, list[0].orders, list[0].sales], ['open', 2, 400]);
            assert.ok(list.slice(1).every((x) => x.status === 'closed'));
            assert.equal(list.reduce((n, x) => n + x.orders, 0), 3);
            assert.match(list[0].month, /^[A-Z][a-z]+ \d{4}$/);
        });
        test('months is clamped; a store with no orders still gets empty statements', async () => {
            const list = (await api.invoices('?months=999')).invoices;
            assert.equal(list.length, 12);
            assert.ok(list.every((x) => x.orders === 0 && x.sales === 0));
        });
    });

    describe('the earnings and sales report (one store)', () => {
        beforeEach(async () => {
            await order(ctx.a._id, { deliveryState: { deliveredAt: new Date() }, pricing: { subtotal: 300, total: 300 }, items: [{ itemId: 'i1', name: 'Milk', price: 100, quantity: 3 }] });
            await order(ctx.a._id, { deliveryState: { deliveredAt: at(3) }, pricing: { subtotal: 200, total: 200 }, items: [{ itemId: 'i2', name: 'Bread', price: 50, quantity: 4 }], payment: { method: 'razorpay', status: 'paid' } });
            await order(ctx.a._id, { deliveryState: { deliveredAt: at(20) }, pricing: { subtotal: 1000, total: 1000 } });
            await order(ctx.b._id, { deliveryState: { deliveredAt: at(1) }, pricing: { subtotal: 5000, total: 5000 } });
            await order(ctx.a._id, { orderStatus: 'cancelled_by_user', cancelledAt: new Date(), pricing: { subtotal: 99, total: 99 } });
        });
        test('today / week / month / year / custom: totals, series, best sellers, hours, payment mix; no outlets', async () => {
            const today = await api.report('?range=today');
            assert.deepEqual([today.totals.orders, today.totals.sales, today.totals.cancelled], [1, 300, 1]);
            assert.equal(today.series.length, 1);
            const week = await api.report('?range=week');
            assert.deepEqual([week.totals.orders, week.totals.sales, week.series.length], [2, 500, 7]);
            assert.equal(typeof week.totals.other, 'number', 'the app shows the packaging/discount gap');
            assert.equal(week.totals.other, Math.round((week.totals.earnings - (week.totals.sales - week.totals.commission)) * 100) / 100);
            assert.deepEqual([week.outlet, week.outlets.length, week.byOutlet], ['all', 1, []]);
            assert.equal(week.outlets[0].id, String(ctx.a._id));
            assert.equal(week.topItems[0].name, 'Milk');
            assert.ok(week.peakHours.length >= 1 && week.paymentMix.length === 2);
            assert.ok((await api.report('?range=month')).totals.orders >= 1);
            const custom = await api.report(`?range=custom&from=${day(at(25))}&to=${day(new Date())}`);
            assert.deepEqual([custom.totals.orders, custom.totals.sales, custom.series.length], [3, 1500, 26]);
            assert.equal((await api.report('?range=year')).period.range, 'year');
        });
        test('the period just before is compared: change in percent, or null when there was nothing before', async () => {
            await order(ctx.a._id, { deliveryState: { deliveredAt: at(9) }, pricing: { subtotal: 250, total: 250 } });
            const week = await api.report('?range=week');
            assert.equal(week.previous.sales, 250);
            assert.equal(week.change.sales, 100, 'sales doubled: 500 against 250');
            assert.equal((await api.report(`?range=custom&from=${day(at(60))}&to=${day(at(50))}`)).change.sales, null);
        });
        test('refused: a custom period with no dates, backwards, longer than a year', async () => {
            for (const bad of ['?range=custom', `?range=custom&from=${day(new Date())}&to=${day(at(2))}`, '?range=custom&from=2020-01-01&to=2026-01-01', '?range=custom&from=nope&to=nope']) {
                assert.equal(await api.reportStatus(bad), 400, bad);
            }
        });
    });

    describe('insights', () => {
        test('best sellers, cancellations and acceptance for the last days', async () => {
            await order(ctx.a._id, { deliveryState: { deliveredAt: new Date() }, items: [{ itemId: 'i1', name: 'Milk', price: 30, quantity: 5 }] });
            await order(ctx.a._id, { orderStatus: 'cancelled_by_restaurant', cancelledAt: new Date(), cancellationReason: 'Out of stock' });
            const d = await api.insights();
            assert.equal(d.orders, 2);
            assert.deepEqual([d.topItems[0].name, d.topItems[0].quantity], ['Milk', 5]);
            assert.equal(d.cancellations.byRestaurant, 1);
            assert.equal(d.cancellations.topReasons[0].reason, 'Out of stock');
            assert.equal(d.acceptanceRate, 50);
        });
    });

    describe('the rules screen', () => {
        test('commission, the free-delivery rule, tax and payout rules in one place, with a worked example', async () => {
            await QCSeller.updateOne({ _id: ctx.a._id }, { $set: { commissionPercent: 15, serviceRadiusKm: 6, freeDeliveryRule: { mode: 'custom', maxDistanceKm: 3, minOrderAmount: 300 } } });
            const d = await api.rules();
            assert.deepEqual([d.commission.percent, d.commission.label, d.commission.example], [15, '15%', { orderValue: 500, platformKeeps: 75, youEarn: 425 }]);
            assert.deepEqual([d.delivery.freeDelivery.mode, d.delivery.freeDelivery.maxDistanceKm, d.delivery.freeDelivery.minOrderAmount], ['custom', 3, 300]);
            assert.equal(d.delivery.radius.serviceRadiusKm, 6);
            assert.deepEqual([d.payouts.withdrawalsEnabled, d.payouts.bankChangeHoldHours, d.payouts.minimumWithdrawal > 0], [true, 24, true]);
            assert.equal(typeof d.tax.gstRate, 'number');
        });
        test('a store with no commission set says so', async () => {
            const d = await api.rules();
            assert.deepEqual([d.commission.percent, d.commission.label, d.commission.example.platformKeeps], [0, 'No commission', 0]);
        });
    });

    describe('preferences', () => {
        test('themeMode is saved on the store; anything else is refused', async () => {
            assert.equal((await api.prefs({ themeMode: 'dark' })).themeMode, 'dark');
            assert.equal((await QCSeller.findById(ctx.a._id).lean()).themeMode, 'dark');
            assert.equal(await api.prefsStatus({ themeMode: 'purple' }), 400);
        });
    });
};

const setup = () => {
    const ctx = {};
    const init = async (db) => {
        await db.clear();
        ctx.a = await makeRestaurant({ restaurantName: 'Fresh Mart' });
        ctx.b = await makeRestaurant({ restaurantName: 'Somebody Else' });
        ctx.user = await Customer.create({ phone: '9400000301', name: 'Asha Rao' });
    };
    ctx.order = (restaurantId, over = {}) => QCOrder.create({
        userId: ctx.user._id, restaurantId, customerName: 'Asha Rao', customerPhone: '9400000301', items: [{ itemId: 'i1', name: 'Milk', price: 200, quantity: 1 }],
        deliveryAddress: { street: '12 MG Road', city: 'Indore', state: 'MP' }, pricing: { subtotal: 200, total: 200 }, payment: { method: 'cash', status: 'cod_pending' }, orderStatus: 'delivered', ...over,
    });
    return { ctx, init };
};

describe('QC partner engage: service level (reviews, statements, report, insights, rules, preferences)', () => {
    let db; const { ctx, init } = setup();
    const finance = createPartnerFinance(); const account = createPartnerAccount();
    const fails = async (p) => { try { await p; return 200; } catch (e) { return e.statusCode || e.status || 500; } };
    const q = (qs) => Object.fromEntries(new URLSearchParams(qs));
    before(async () => { db = await startTestDb(); await Promise.all([QCSeller.init(), QCOrder.init(), AuthSession.init()]); }, { timeout: 180000 });
    after(async () => { await db?.stop(); });
    beforeEach(() => init(db));
    const rid = () => ctx.a._id;
    suite(ctx, {
        reply: (id, body) => finance.replyToReview(rid(), id, body),
        replyStatus: (id, body) => fails(finance.replyToReview(rid(), id, body)),
        reviews: () => finance.reviews(rid()),
        invoices: (qs) => finance.invoices(rid(), q(qs)),
        report: (qs) => finance.report(rid(), q(qs)),
        reportStatus: (qs) => fails(finance.report(rid(), q(qs))),
        insights: () => finance.insights(rid()),
        rules: () => account.rules(rid()),
        prefs: (b) => account.setPreferences(rid(), b),
        prefsStatus: (b) => fails(account.setPreferences(rid(), b)),
    });
});

describe('QC partner engage: over HTTP', () => {
    let db; let app; let ta; const { ctx, init } = setup();
    before(async () => { db = await startTestDb(); await Promise.all([QCSeller.init(), QCOrder.init(), AuthSession.init()]); app = await startPartnerApp(); }, { timeout: 180000 });
    after(async () => { await app?.close(); await db?.stop(); });
    beforeEach(async () => { await init(db); ta = signAccessToken({ userId: String(ctx.a._id), role: 'RESTAURANT' }); });
    const R = (method, path, body, token = ta) => app.call(method, `/qc/restaurant${path}`, { auth: token, body });
    const data = async (p) => { const r = await p; assert.equal(r.status, 200, r.text); return r.body.data; };
    suite(ctx, {
        reply: (id, body) => data(R('POST', `/reviews/${id}/reply`, body)),
        replyStatus: async (id, body) => (await R('POST', `/reviews/${id}/reply`, body)).status,
        reviews: () => data(R('GET', '/reviews')),
        invoices: (qs) => data(R('GET', `/invoices${qs}`)),
        report: (qs) => data(R('GET', `/report${qs}`)),
        reportStatus: async (qs) => (await R('GET', `/report${qs}`)).status,
        insights: () => data(R('GET', '/insights')),
        rules: () => data(R('GET', '/rules')),
        prefs: (b) => data(R('PATCH', '/preferences', b)),
        prefsStatus: async (b) => (await R('PATCH', '/preferences', b)).status,
    });
    test('no sign-in is 401 on every new route', async () => {
        for (const [m, p] of [['GET', '/report'], ['GET', '/invoices'], ['POST', '/reviews/x/reply'], ['GET', '/rules'], ['GET', '/insights'], ['PATCH', '/preferences'], ['GET', '/referral']]) {
            assert.equal((await app.call(m, `/qc/restaurant${p}`, {})).status, 401, p);
        }
    });
});
