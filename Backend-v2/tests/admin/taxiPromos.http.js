import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { startAdminApp } from '../helpers/adminHarness.js';
import { makeGateway } from '../helpers/partnerHarness.js';
import { createRideEngine } from '../../src/verticals/taxi/domains/rides/rides.mounts.js';
import { createTaxiMoney } from '../../src/verticals/taxi/domains/money/money.mounts.js';
import { createPromos } from '../../src/verticals/taxi/domains/operations/promos/promos.mounts.js';
import { createBroadcasts } from '../../src/verticals/taxi/domains/operations/promos/broadcast.service.js';
import { PromoCode, PromoRedemption, PromoUserCounter, Banner, BroadcastNotification, ReferralReward, ReferrerCount } from '../../src/verticals/taxi/domains/operations/promos/promo.models.js';
import { parseDay } from '../../src/verticals/taxi/domains/operations/promos/promo.rules.js';
import { TaxiRide } from '../../src/verticals/taxi/domains/rides/ride.model.js';
import { TaxiDriver } from '../../src/verticals/taxi/domains/people/drivers/driver.model.js';
import { TaxiSetPrice } from '../../src/verticals/taxi/domains/catalog/models/pricing.models.js';
import { TaxiZone, TaxiServiceLocation } from '../../src/verticals/taxi/domains/catalog/models/geo.models.js';
import { TaxiPayment, TaxiMoneyTask } from '../../src/verticals/taxi/domains/money/money.models.js';
import { LedgerEntry, accountBalance } from '../../src/core/ledger/ledger.js';
import { CustomerWallet } from '../../src/core/wallet/wallet.model.js';
import { getBalance, credit as walletCredit } from '../../src/core/wallet/customerWallet.js';
import { Customer } from '../../src/core/customers/customer.model.js';
import { AuditLog } from '../../src/core/audit/audit.js';
import { makeClock, stubDistance, makeSettings, makeWorld, makePassenger, makeDriver, PICKUP, DROP } from '../helpers/taxiRideFixtures.js';

const moneySettings = {
    wallet: async () => ({ minTopup: 100, driverMinBalanceForRide: 100, minTransfer: 100, transferDriver: true }),
    tip: async () => ({ enabled: true, minAmount: 10 }),
};
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const IST = 5.5 * 3600_000;

/**
 * Promo codes, referrals, banners and admin notifications (Slice 5C), on a real app and replica set with a fake clock, fake gateway
 * and fake push. Every ride is priced at exactly Rs 200 (a fare rule inside its base distance, no tax or platform fee) and the driver
 * commission is 10%, so the money in each test can be written down.
 *
 * WORKED EXAMPLE (the money path tests): fare Rs 200, flat promo Rs 30, driver commission 10%.
 *   the passenger is charged        170     (the ride's fare, frozen at booking with the promo in `fareSnapshot.promo`)
 *   the driver is settled on        200     (gross = fare + promo: commission and earnings ignore the discount)
 *   commission 10% of 200           20      earnings 200 - 20 = 180
 *   platform  fare - earnings       170 - 180 = -10   (the platform pays Rs 30, receives Rs 20 commission)
 *   cash ride:   the driver holds 170 in cash and is owed 180, so his wallet moves +10
 *   online ride: the platform holds 170 and pays the driver 180
 */
describe('taxi promos, referrals, banners and notifications (real app, real replica set, fake clock, gateway and push)', () => {
    let app; let engine; let money; let promos; let world; let gateway;
    const clock = makeClock(); const settings = makeSettings();
    const pushed = []; let pushFails = false;
    const fakePush = { deliver: async (recipient, spec) => { if (pushFails) throw new Error('fcm is down'); pushed.push({ recipient, spec }); return { inbox: true, push: { queued: true } }; } };

    before(async () => {
        gateway = makeGateway();
        engine = createRideEngine({ now: clock.now, distance: stubDistance(), settings, sweepEveryMs: 3_600_000 });
        money = createTaxiMoney({ engine, gateway, settings: moneySettings, now: clock.now, config: { payments: { mockGateway: false } }, sweepEveryMs: 3_600_000 });
        promos = createPromos({ engine, money, now: clock.now, push: () => fakePush, broadcast: { batchSize: 2, batchesPerRun: 1 } });
        const ops = { promos, jobs: promos.jobs, mounts: (ctx) => promos.mounts(ctx), stop: () => promos.stop() };
        app = await startAdminApp({ taxi: { engine, money, ops } });
        await Promise.all([TaxiRide.init(), TaxiDriver.init(), TaxiPayment.init(), TaxiMoneyTask.init(), LedgerEntry.init(), CustomerWallet.init(), promos.init()]);
    }, { timeout: 180000 });
    after(async () => { promos?.stop(); money?.stop(); await app?.stop(); });

    beforeEach(async () => {
        await app.db.clear();
        clock.t = makeClock().t; pushed.length = 0; pushFails = false;
        gateway.orders = 0; gateway.payments.clear(); gateway.refunds.length = 0;
        world = await makeWorld();
        await TaxiSetPrice.updateOne({ _id: world.rule._id }, { $set: { base_price: 200, base_distance: 100, price_per_distance: 0, time_price: 0, service_tax: 0, admin_commision: 0, admin_commission_type_from_driver: 1, admin_commission_from_driver: 10, payment_type: ['cash', 'online'] } });
    });

    // ------------------------------------------------------------------------------------------ helpers
    const rides = (method, path, token, body, headers) => app.call(method, `/taxi/rides${path}`, { token, body, headers });
    const api = (method, path, token, body) => app.call(method, `/taxi${path}`, { token, body: method === 'GET' || method === 'DELETE' ? undefined : body });
    const ride = (id) => TaxiRide.findById(id).lean();
    const waitFor = async (fn, ms = 4000) => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('waitFor timed out'); await new Promise((r) => setTimeout(r, 25)); } };
    const bookBody = (over = {}) => ({ pickup: PICKUP, drop: DROP, vehicleTypeId: String(world.sedan._id), paymentMethod: 'Cash', pickupAddress: 'Vijay Nagar', dropAddress: 'Palasia', ...over });
    const tryBook = (p, over = {}, headers) => rides('POST', '', p.token, bookBody(over), headers);
    const book = async (p, over = {}, headers) => { const r = await tryBook(p, over, headers); assert.equal(r.status, 201, r.text); return r.body.data.ride; };
    const promo = (over = {}) => PromoCode.create({
        code: 'SAVE30', from_date: parseDay('2026-01-01', 'from'), to_date: parseDay('2026-12-31', 'to'), discount_type: 'flat', discount_amount: 30, uses_per_user: 1, max_uses_total: 0, active: true, ...over,
    });
    const quote = async (p, over = {}) => { const r = await rides('POST', '/quote', p.token, { pickup: PICKUP, drop: DROP, vehicleTypeIds: [String(world.sedan._id)], ...over }); assert.equal(r.status, 200, r.text); return r.body.data.quotes[0]; };
    const matched = async (p, d, over = {}) => { const r = await book(p, over); const a = await rides('POST', `/${r.id}/accept`, d.token); assert.equal(a.status, 200, a.text); return r; };
    const step = async (d, id, body) => { const r = await rides('PATCH', `/${id}/status`, d.token, body); assert.equal(r.status, 200, r.text); return r; };
    const completedRide = async (p, d, over = {}) => {
        const r = await matched(p, d, over);
        await TaxiDriver.updateOne({ _id: d.id }, { $set: { location: { type: 'Point', coordinates: PICKUP } } });
        await step(d, r.id, { status: 'arriving' });
        await step(d, r.id, { status: 'started', otp: (await ride(r.id)).otp });
        await step(d, r.id, { status: 'arrived' });
        await step(d, r.id, { status: 'completed' });
        return r.id;
    };
    const pair = async (over = {}) => ({ p: await makePassenger(), d: await makeDriver({ world, clock, ...over }) });
    const settled = (id) => waitFor(async () => (await ride(id)).settledAt && ride(id));
    const paise = (rupees) => Math.round(rupees * 100);
    const acct = (account, id = null) => accountBalance(account, id ? new mongoose.Types.ObjectId(String(id)) : null);
    const everyPostingBalances = async () => {
        const rows = await LedgerEntry.aggregate([{ $group: { _id: '$postingKey', debit: { $sum: { $cond: [{ $eq: ['$direction', 'debit'] }, '$amountPaise', 0] } }, credit: { $sum: { $cond: [{ $eq: ['$direction', 'credit'] }, '$amountPaise', 0] } } } }]);
        for (const r of rows) assert.equal(r.debit, r.credit, `ledger posting ${r._id} is unbalanced`);
        return rows.length;
    };
    const usage = async (code = 'SAVE30') => (await PromoCode.findOne({ code }).lean()).usage_count;
    const taxiAdmin = (over = {}) => app.makeAdmin({ adminLevel: 'taxi_superadmin', ...over });
    const sub = (...permissions) => app.makeAdmin({ permissions });
    const rewardOf = (refereeId) => ReferralReward.findOne({ referee_id: refereeId }).lean();
    const setReferral = async (a, type, body) => { const r = await api('PATCH', `/admin/referral/settings/${type}`, a.token, body); assert.equal(r.status, 200, r.text); return r.body.data; };
    const referred = async (referrer, over = {}) => makePassenger({ referredBy: referrer.user._id, ...over });

    // =============================================================================================== promo admin
    describe('admin: promo code management', () => {
        const valid = { code: 'welcome50', discount_type: 'percentage', discount_percentage: '20', maximum_discount_amount: '50', from: '2026-01-01', to: '2026-12-31', uses_per_user: '1', max_uses_total: '100', active: true, audience_type: 'all', transport_type: 'taxi' };

        test('sign-in and the right permission are required on every route', async () => {
            const sa = await taxiAdmin(); const reader = await sub('taxi_promotions.read'); const food = await app.makeAdmin({ adminLevel: 'food_superadmin' });
            for (const [method, path] of [['GET', '/admin/promos'], ['POST', '/admin/promos'], ['GET', '/admin/promotions/bootstrap'], ['GET', '/admin/banners'], ['GET', '/admin/notifications'], ['GET', '/admin/referral/settings/user'], ['PATCH', '/admin/referrals/settings/driver']]) {
                assert.equal((await api(method, path, null, {})).status, 401, `${method} ${path} without a token`);
                assert.equal((await api(method, path, food.token, {})).status, 403, `${method} ${path} as a food admin`);
            }
            assert.equal((await api('GET', '/admin/promos', reader.token)).status, 200);
            assert.equal((await api('POST', '/admin/promos', reader.token, valid)).status, 403, 'read-only cannot create');
            assert.equal((await api('PATCH', '/admin/referral/settings/user', reader.token, { amount: 5 })).status, 403);
            assert.equal((await api('POST', '/admin/promos', sa.token, valid)).status, 201);
            const customer = await makePassenger();
            assert.equal((await api('GET', '/admin/promos', customer.token)).status, 403, 'a passenger is not an admin');
        });

        test('create, list, update, toggle: dates are India calendar days, the code is upper case, every write is audited', async () => {
            const sa = await taxiAdmin();
            const c = await api('POST', '/admin/promos', sa.token, valid); assert.equal(c.status, 201, c.text);
            const p = c.body.data;
            assert.equal(p.code, 'WELCOME50'); assert.equal(p.from, '2026-01-01'); assert.equal(p.to, '2026-12-31'); assert.equal(p.usage_count, 0);
            assert.equal(new Date(p.from_date).getTime(), Date.UTC(2026, 0, 1) - IST); assert.equal(new Date(p.to_date).getTime(), Date.UTC(2027, 0, 1) - IST - 1);
            assert.equal((await api('GET', '/admin/promos', sa.token)).body.data.results.length, 1);
            const u = await api('PATCH', `/admin/promos/${p._id}`, sa.token, { discount_percentage: '25', to: '2026-11-30' }); assert.equal(u.status, 200, u.text);
            assert.equal(u.body.data.discount_percentage, 25); assert.equal(u.body.data.to, '2026-11-30'); assert.equal(u.body.data.code, 'WELCOME50', 'a partial update keeps the rest');
            const t = await api('PATCH', `/admin/promos/${p._id}/toggle`, sa.token, {}); assert.equal(t.body.data.active, false);
            assert.equal((await api('PATCH', `/admin/promos/${p._id}/toggle`, sa.token, {})).body.data.active, true);
            for (const action of ['taxi.promo.create', 'taxi.promo.update', 'taxi.promo.toggle']) assert.ok(await AuditLog.countDocuments({ action }) >= 1, action);
        });

        test('validation: bad percent, dates the wrong way round, a missing discount, bad ids and odd characters are refused; no mass assignment', async () => {
            const sa = await taxiAdmin();
            const bad = async (over, why) => { const r = await api('POST', '/admin/promos', sa.token, { ...valid, ...over }); assert.equal(r.status, 400, `${why}: ${r.text}`); };
            await bad({ discount_percentage: '150' }, 'percent over 100');
            await bad({ discount_percentage: '-5' }, 'negative percent');
            await bad({ discount_percentage: 'abc' }, 'not a number');
            await bad({ from: '2026-05-01', to: '2026-04-01' }, 'end before start');
            await bad({ from: '2026-02-31' }, 'impossible date');
            await bad({ discount_type: 'flat', discount_amount: '0' }, 'a flat code with no amount');
            await bad({ code: 'a b' }, 'a space in the code');
            await bad({ code: 'ab' }, 'too short');
            await bad({ service_location_ids: ['nope'] }, 'bad id');
            await bad({ service_location_ids: ['665f1f77bcf86cd799439011'] }, 'a service location that does not exist');
            await bad({ audience_type: 'specific_user' }, 'a specific-user code without a user');
            const ok = await api('POST', '/admin/promos', sa.token, { ...valid, usage_count: 99, _id: '665f1f77bcf86cd799439011', createdAt: '2000-01-01' });
            assert.equal(ok.status, 201); assert.equal(ok.body.data.usage_count, 0, 'usage_count is not client-settable'); assert.notEqual(ok.body.data._id, '665f1f77bcf86cd799439011');
        });

        test('the code is unique ignoring case; a used code cannot be renamed or deleted, only deactivated; an unused one can be deleted', async () => {
            const sa = await taxiAdmin();
            assert.equal((await api('POST', '/admin/promos', sa.token, valid)).status, 201);
            assert.equal((await api('POST', '/admin/promos', sa.token, { ...valid, code: 'WELCOME50' })).status, 409);
            const used = await promo({ code: 'USED1' }); const unused = await promo({ code: 'UNUSED1' });
            const p = await makePassenger(); await book(p, { promo_code: 'used1' });
            assert.equal((await api('PATCH', `/admin/promos/${used._id}`, sa.token, { code: 'RENAMED' })).status, 409);
            assert.equal((await api('DELETE', `/admin/promos/${used._id}`, sa.token)).status, 409);
            assert.equal((await api('PATCH', `/admin/promos/${used._id}/toggle`, sa.token, { active: false })).status, 200);
            assert.equal((await api('DELETE', `/admin/promos/${unused._id}`, sa.token)).status, 200);
            assert.equal(await PromoCode.countDocuments({ code: 'UNUSED1' }), 0);
        });

        test('bootstrap gives each admin only the parts they may read', async () => {
            const sa = await taxiAdmin(); await promo(); await Banner.create({ title: 'b', image: '/x.png' });
            const full = (await api('GET', '/admin/promotions/bootstrap', sa.token)).body.data;
            assert.equal(full.promo_codes.length, 1); assert.equal(full.banners.length, 1);
            const cms = await sub('taxi_cms.read');
            const only = (await api('GET', '/admin/promotions/bootstrap', cms.token)).body.data;
            assert.equal(only.promo_codes.length, 0, 'a notifications admin does not see the promo codes'); assert.equal(only.banners.length, 1);
        });
    });

    // =============================================================================================== passenger: validate / available / quote
    describe('passenger: validate, available and the quote', () => {
        const validate = (p, over = {}) => api('POST', '/promos/validate', p.token, { code: 'SAVE30', fare: 200, pickup: PICKUP, ...over });

        test('validate answers what the code gives without using it; a code that does not apply is a 200 with the reason', async () => {
            const p = await makePassenger(); await promo();
            const ok = await validate(p); assert.equal(ok.status, 200, ok.text);
            assert.equal(ok.body.data.eligible, true); assert.equal(ok.body.data.breakdown.discount_amount, 30); assert.equal(ok.body.data.breakdown.fare_after_discount, 170);
            assert.equal(ok.body.data.promo.usage_count, undefined, 'no admin fields'); assert.equal(await usage(), 0, 'validating uses nothing');
            const no = await validate(p, { code: 'NOPE' }); assert.equal(no.status, 200); assert.equal(no.body.data.eligible, false); assert.equal(no.body.data.reason, 'NOT_FOUND');
            assert.equal((await api('POST', '/promos/validate', null, { code: 'SAVE30', fare: 200 })).status, 401);
            const d = await makeDriver({ world, clock });
            assert.equal((await api('POST', '/promos/validate', d.token, { code: 'SAVE30', fare: 200 })).status, 403, 'a driver is not a passenger');
        });

        test('percent, the per-ride cap and the minimum trip amount', async () => {
            const p = await makePassenger();
            await promo({ code: 'P10', discount_type: 'percentage', discount_percentage: 10, maximum_discount_amount: 0 });
            await promo({ code: 'CAPPED', discount_type: 'percentage', discount_percentage: 100, maximum_discount_amount: 45 });
            await promo({ code: 'BIG', minimum_trip_amount: 500 });
            assert.equal((await validate(p, { code: 'p10' })).body.data.breakdown.discount_amount, 20);
            assert.equal((await validate(p, { code: 'CAPPED' })).body.data.breakdown.discount_amount, 45);
            const big = await validate(p, { code: 'BIG' }); assert.equal(big.body.data.eligible, false); assert.equal(big.body.data.reason, 'MIN_TRIP');
        });

        test('the validity window is India calendar days: usable from IST midnight, through the last minute of the last day', async () => {
            const p = await makePassenger();
            await promo({ code: 'DAY', from_date: parseDay('2026-01-06', 'from'), to_date: parseDay('2026-01-07', 'to') });
            const at = async (ms) => { clock.t = ms; return (await validate(p, { code: 'DAY' })).body.data; };
            const start = Date.UTC(2026, 0, 6) - IST; const end = Date.UTC(2026, 0, 8) - IST - 1;
            assert.equal((await at(start - 1)).reason, 'NOT_STARTED');
            assert.equal((await at(start)).eligible, true);
            assert.equal((await at(end)).eligible, true, 'the last millisecond of the last day');
            assert.equal((await at(end + 1)).reason, 'EXPIRED');
        });

        test('first-ride-only, a specific passenger, and the per-passenger limit', async () => {
            const { p, d } = await pair(); const other = await makePassenger();
            await promo({ code: 'NEW', audience_type: 'new_users' });
            await promo({ code: 'ONLYME', audience_type: 'specific_user', user_id: p.id });
            assert.equal((await validate(p, { code: 'NEW' })).body.data.eligible, true);
            assert.equal((await validate(other, { code: 'ONLYME' })).body.data.reason, 'USER_MISMATCH');
            assert.equal((await validate(p, { code: 'ONLYME' })).body.data.eligible, true);
            await completedRide(p, d); await settled((await TaxiRide.findOne({ userId: p.id }).lean())._id);
            assert.equal((await validate(p, { code: 'NEW' })).body.data.reason, 'NEW_USERS_ONLY', 'a completed ride ends "first ride only"');
        });

        test('the quote says what the booking will charge, per vehicle: zone, vehicle and payment restrictions are judged there', async () => {
            const p = await makePassenger();
            await promo({ code: 'SEDAN', vehicle_type_ids: [world.sedan._id], payment_methods: ['cash'] });
            const q = await rides('POST', '/quote', p.token, { pickup: PICKUP, drop: DROP, vehicleTypeIds: [String(world.sedan._id), String(world.bike._id)], promo_code: 'sedan', paymentMethod: 'cash' });
            assert.equal(q.status, 200, q.text);
            const [sedan, bike] = q.body.data.quotes;
            assert.equal(sedan.fare.total, 200); assert.equal(sedan.payable, 170); assert.equal(sedan.promo.discount, 30); assert.equal(sedan.promo.usage_count, undefined);
            assert.equal(bike.promo.applied, false); assert.equal(bike.promo.reason, 'VEHICLE_MISMATCH'); assert.equal(bike.payable, bike.fare.total);
            const online = await quote(p, { promo_code: 'sedan', paymentMethod: 'online' }); assert.equal(online.promo.reason, 'PAYMENT_METHOD_MISMATCH'); assert.equal(online.payable, 200);
            await promo({ code: 'ELSEWHERE', zone_ids: [new mongoose.Types.ObjectId()] });
            assert.equal((await quote(p, { promo_code: 'elsewhere' })).promo.reason, 'ZONE_MISMATCH');
            const none = await quote(p); assert.equal(none.payable, 200); assert.equal(none.promo, undefined);
        });

        test('the quote can be asked about a service location restriction too', async () => {
            const p = await makePassenger();
            const loc = await TaxiServiceLocation.create({ name: 'Indore', service_location_name: 'Indore' });
            await TaxiZone.updateOne({ _id: world.zone._id }, { $set: { service_location_id: loc._id } });
            await promo({ code: 'INDORE', service_location_ids: [loc._id] }); await promo({ code: 'DELHI', service_location_ids: [new mongoose.Types.ObjectId()] });
            assert.equal((await quote(p, { promo_code: 'indore' })).payable, 170);
            assert.equal((await quote(p, { promo_code: 'delhi' })).promo.reason, 'SERVICE_LOCATION_MISMATCH');
        });

        test('available lists only what this passenger can use now', async () => {
            const { p, d } = await pair(); const other = await makePassenger();
            await promo({ code: 'OK1' });
            await promo({ code: 'OFF', active: false });
            await promo({ code: 'OLD', to_date: parseDay('2026-01-02', 'to') });
            await promo({ code: 'LATER', from_date: parseDay('2026-03-01', 'from') });
            await promo({ code: 'MINE', audience_type: 'specific_user', user_id: other.id });
            await promo({ code: 'USEDUP', max_uses_total: 1, usage_count: 1 });
            await promo({ code: 'FIRST', audience_type: 'new_users' });
            const loc = new mongoose.Types.ObjectId(); await TaxiServiceLocation.create({ _id: loc, name: 'Indore', service_location_name: 'Indore' });
            const codes = async (u) => (await api('GET', `/promos/available?service_location_id=${loc}`, u.token)).body.data.map((x) => x.code).sort();
            assert.deepEqual(await codes(p), ['FIRST', 'OK1']);
            assert.deepEqual(await codes(other), ['FIRST', 'MINE', 'OK1']);
            await completedRide(p, d); await settled((await TaxiRide.findOne({ userId: p.id }).lean())._id);
            assert.deepEqual(await codes(p), ['OK1'], 'a completed ride ends the first-ride-only offer; the open one stays');
            assert.equal((await api('GET', '/promos/available', p.token)).status, 400, 'the service location is required');
        });
    });

    // =============================================================================================== booking with a promo
    describe('booking with a promo code', () => {
        test('the discounted quote equals the booking charge, and the ride freezes the promo', async () => {
            const p = await makePassenger(); await promo();
            const q = await quote(p, { promo_code: 'save30' });
            const r = await book(p, { promo_code: 'save30' });
            assert.equal(r.fare, q.payable, 'what the quote showed is what is charged'); assert.equal(r.fare, 170);
            const stored = await ride(r.id);
            assert.deepEqual({ code: stored.fareSnapshot.promo.code, discount: stored.fareSnapshot.promo.discount, before: stored.fareSnapshot.promo.fareBeforeDiscount, payable: stored.fareSnapshot.promo.payable }, { code: 'SAVE30', discount: 30, before: 200, payable: 170 });
            assert.equal(stored.fareSnapshot.agreed_fare, 170);
            assert.equal(await usage(), 1); assert.equal((await PromoRedemption.findOne({ ride_id: r.id }).lean()).status, 'reserved');
            // editing the code afterwards changes nothing about this ride
            await PromoCode.updateOne({ code: 'SAVE30' }, { $set: { discount_amount: 90 } });
            assert.equal((await ride(r.id)).fare, 170); assert.equal((await ride(r.id)).fareSnapshot.promo.discount, 30);
        });

        test('without a code nothing changes: the fare is the full fare and no use is taken', async () => {
            const p = await makePassenger(); await promo();
            const r = await book(p); assert.equal(r.fare, 200); assert.equal(await usage(), 0); assert.equal((await ride(r.id)).fareSnapshot.promo, undefined);
        });

        test('a refused code costs nothing and books nothing', async () => {
            const p = await makePassenger(); await promo({ code: 'OFF', active: false });
            const r = await tryBook(p, { promo_code: 'OFF' }); assert.equal(r.status, 400); assert.match(r.body.message, /not active/i);
            assert.equal((await tryBook(p, { promo_code: 'MISSING' })).status, 400);
            assert.equal(await TaxiRide.countDocuments({}), 0);
        });

        test('the discount never exceeds the cap or the fare', async () => {
            const p = await makePassenger();
            await promo({ code: 'HALF', discount_type: 'percentage', discount_percentage: 100, maximum_discount_amount: 50 });
            const r = await book(p, { promo_code: 'half' }); assert.equal(r.fare, 150);
            await rides('PATCH', `/${r.id}/cancel`, p.token, { reason: 'test' });
            await promo({ code: 'HUGE', discount_amount: 5000 });
            const big = await book(p, { promo_code: 'huge' }); assert.equal(big.fare, 1, 'at least one rupee is always left to pay'); assert.equal((await ride(big.id)).fareSnapshot.promo.discount, 199);
        });

        test('THE LAST USE: parallel bookings for the last remaining use, exactly one wins', async () => {
            await promo({ code: 'LAST', max_uses_total: 1 });
            const people = await Promise.all([1, 2, 3, 4, 5].map(() => makePassenger()));
            const results = await Promise.all(people.map((p) => tryBook(p, { promo_code: 'LAST' })));
            const wins = results.filter((r) => r.status === 201); const losses = results.filter((r) => r.status !== 201);
            assert.equal(wins.length, 1, results.map((r) => r.status).join());
            for (const l of losses) { assert.equal(l.status, 400); assert.match(l.body.message, /no longer available|fully used/i); }
            assert.equal(await usage('LAST'), 1); assert.equal(await PromoRedemption.countDocuments({ code: 'LAST' }), 1);
            assert.equal(await TaxiRide.countDocuments({}), 1, 'the losers have no ride either');
        });

        test('the total limit of N lets exactly N bookings through', async () => {
            await promo({ code: 'THREE', max_uses_total: 3 });
            const people = await Promise.all([...Array(8)].map(() => makePassenger()));
            const results = await Promise.all(people.map((p) => tryBook(p, { promo_code: 'THREE' })));
            assert.equal(results.filter((r) => r.status === 201).length, 3); assert.equal(await usage('THREE'), 3);
        });

        test('the per-passenger limit holds when the same passenger races: one use, never two', async () => {
            const p = await makePassenger(); const c = await promo({ code: 'ONE', uses_per_user: 1 });
            const mk = async () => { const ev = await promos.promos.evaluate({ userId: p.id, code: 'ONE', fare: 200, context: {} }); return promos.promos.reserve({ evaluation: ev, userId: p.id, rideId: new mongoose.Types.ObjectId(), context: {} }); };
            const out = await Promise.allSettled([mk(), mk(), mk(), mk()]);
            assert.equal(out.filter((o) => o.status === 'fulfilled').length, 1, out.map((o) => o.status).join());
            assert.equal((await PromoUserCounter.findOne({ promo_id: c._id, user_id: p.id }).lean()).uses_count, 1); assert.equal(await usage('ONE'), 1);
            assert.equal(await PromoRedemption.countDocuments({ promo_id: c._id }), 1, 'a refused reservation leaves no redemption behind');
        });

        test('a booking that fails after the use was taken gives it back (two parallel bookings by one passenger)', async () => {
            const p = await makePassenger(); await promo({ code: 'MANY', uses_per_user: 5, max_uses_total: 5 });
            const results = await Promise.all([tryBook(p, { promo_code: 'MANY' }), tryBook(p, { promo_code: 'MANY' })]);
            assert.equal(results.filter((r) => r.status === 201).length, 1); assert.ok(results.some((r) => r.status === 409));
            assert.equal(await usage('MANY'), 1, 'only the ride that exists holds a use'); assert.equal((await PromoUserCounter.findOne({ user_id: p.id }).lean()).uses_count, 1);
            assert.equal(await PromoRedemption.countDocuments({ status: 'reserved' }), 1);
        });

        test('a retried booking (same Idempotency-Key) is the same ride and consumes one use', async () => {
            const p = await makePassenger(); await promo({ code: 'RETRY', uses_per_user: 3, max_uses_total: 3 });
            const first = await book(p, { promo_code: 'RETRY' }, { 'Idempotency-Key': 'abc-123' });
            const again = await tryBook(p, { promo_code: 'RETRY' }, { 'Idempotency-Key': 'abc-123' });
            assert.equal(again.status, 200, 'a replay is a 200, not a new 201'); assert.equal(again.body.data.ride.id, first.id);
            assert.equal(await usage('RETRY'), 1); assert.equal(await PromoRedemption.countDocuments({ code: 'RETRY' }), 1);
            const parallel = await Promise.all([1, 2, 3].map(() => tryBook(p, { promo_code: 'RETRY' }, { 'Idempotency-Key': 'abc-123' })));
            assert.ok(parallel.every((r) => r.status === 200 && r.body.data.ride.id === first.id)); assert.equal(await usage('RETRY'), 1);
        });

        test('the use is given back when the passenger cancels, when no driver is found, and for ever only once', async () => {
            const p = await makePassenger(); await promo({ code: 'BACK', uses_per_user: 1, max_uses_total: 1 });
            const r = await book(p, { promo_code: 'BACK' }); assert.equal(await usage('BACK'), 1);
            assert.equal((await rides('PATCH', `/${r.id}/cancel`, p.token, { reason: 'changed my mind' })).status, 200);
            await waitFor(async () => (await usage('BACK')) === 0);
            assert.equal((await PromoRedemption.findOne({ ride_id: r.id }).lean()).status, 'cancelled');
            assert.equal((await PromoUserCounter.findOne({ user_id: p.id }).lean()).uses_count, 0, 'the passenger can use it again');
            await promos.promos.release({ rideId: r.id }); await promos.promos.release({ rideId: r.id });
            assert.equal(await usage('BACK'), 0, 'releasing again does not go below the truth');
            const r2 = await book(p, { promo_code: 'BACK' }); assert.equal(r2.fare, 170);
            clock.advance(301_000); await engine.dispatch.sweep();
            await waitFor(async () => (await usage('BACK')) === 0);
            assert.equal((await ride(r2.id)).cancellation_reason, 'no_driver_available');
            assert.equal((await PromoRedemption.findOne({ ride_id: r2.id }).lean()).status, 'cancelled');
        });

        test('the reconcile job catches a missed event: a cancelled ride releases, a completed one is applied, an orphan expires', async () => {
            const p = await makePassenger(); await promo({ code: 'REC', uses_per_user: 9, max_uses_total: 9 });
            const r = await book(p, { promo_code: 'REC' });
            await TaxiRide.updateOne({ _id: r.id }, { $set: { status: 'cancelled', liveStatus: 'cancelled' }, $unset: { activeKey: 1 } });
            const orphan = new mongoose.Types.ObjectId();
            await PromoRedemption.create({ promo_id: (await PromoCode.findOne({ code: 'REC' }))._id, code: 'REC', user_id: p.id, ride_id: orphan, fare_before_discount: 200, discount_amount: 30, fare_after_discount: 170, status: 'reserved', createdAt: new Date(clock.now() - 11 * 60_000) });
            await PromoCode.updateOne({ code: 'REC' }, { $inc: { usage_count: 1 } });
            const out = await promos.promos.reconcile();
            assert.equal(out.released, 2); assert.equal(await usage('REC'), 0);
        });

        test('a code deactivated, or expired, after it was validated is refused at booking with a clear message', async () => {
            const p = await makePassenger(); await promo({ code: 'FLIP' });
            assert.equal((await api('POST', '/promos/validate', p.token, { code: 'FLIP', fare: 200, pickup: PICKUP })).body.data.eligible, true);
            await PromoCode.updateOne({ code: 'FLIP' }, { $set: { active: false } });
            const off = await tryBook(p, { promo_code: 'FLIP' }); assert.equal(off.status, 400); assert.match(off.body.message, /not active/i);
            await PromoCode.updateOne({ code: 'FLIP' }, { $set: { active: true } });
            clock.t = Date.UTC(2027, 0, 2);
            const late = await tryBook(p, { promo_code: 'FLIP' }); assert.equal(late.status, 400); assert.match(late.body.message, /expired/i);
            assert.equal(await usage('FLIP'), 0);
        });

        test('a code for another passenger, or the wrong vehicle, cannot be used at booking', async () => {
            const p = await makePassenger(); const other = await makePassenger();
            await promo({ code: 'MINE', audience_type: 'specific_user', user_id: other.id }); await promo({ code: 'BIKEONLY', vehicle_type_ids: [world.bike._id] });
            assert.equal((await tryBook(p, { promo_code: 'MINE' })).status, 400);
            assert.equal((await tryBook(p, { promo_code: 'BIKEONLY' })).status, 400);
            assert.equal((await tryBook(other, { promo_code: 'MINE' })).status, 201);
        });
    });

    // =============================================================================================== money
    describe('the money path with a promo: the platform funds the discount', () => {
        test('cash ride: driver settled on the pre-discount fare, platform absorbs the discount, ledger balances, settlement runs once', async () => {
            const { p, d } = await pair(); const c = await promo();
            const id = await completedRide(p, d, { promo_code: 'SAVE30' });
            const done = await settled(id);
            assert.equal(done.fare, 170); assert.equal(done.paymentStatus, 'paid');
            assert.deepEqual({ fare: done.settlement.fare, promo: done.settlement.promo, gross: done.settlement.gross, commission: done.settlement.commission, earnings: done.settlement.earnings, platform: done.settlement.platform },
                { fare: 17000, promo: 3000, gross: 20000, commission: 2000, earnings: 18000, platform: -1000 });
            assert.equal(await acct('taxi_driver', d.id), 1000, 'he holds Rs 170 cash and is owed Rs 180: +10');
            assert.equal(await acct('taxi_platform'), -1000);
            assert.ok(await everyPostingBalances() >= 1);
            const rows = await LedgerEntry.countDocuments({ postingKey: `ride:${id}:settle` });
            await Promise.all([...Array(10)].map(() => money.settlement.settleRide(id)));
            engine.events.emit('ride.completed', { rideId: id }); await money.sweep(); await new Promise((r) => setTimeout(r, 100));
            assert.equal(await LedgerEntry.countDocuments({ postingKey: `ride:${id}:settle` }), rows, 'settling again writes nothing');
            assert.equal(await acct('taxi_driver', d.id), 1000); assert.equal(await acct('taxi_platform'), -1000);
            await waitFor(async () => (await PromoRedemption.findOne({ ride_id: id }).lean()).status === 'applied'); // completed: the use stays for good
            assert.equal((await PromoCode.findById(c._id).lean()).usage_count, 1);
        });

        test('online ride: nothing is credited before the payment is verified; then the driver gets Rs 180 and the platform pays the Rs 30', async () => {
            const { p, d } = await pair(); await promo();
            const id = await completedRide(p, d, { promo_code: 'SAVE30', paymentMethod: 'Online' });
            assert.equal((await ride(id)).fare, 170); assert.equal((await ride(id)).settledAt, null);
            assert.equal(await acct('taxi_driver', d.id), 0, 'unpaid: no credit yet');
            const o = await rides('POST', `/${id}/complete-payment/razorpay/order`, p.token, {}); assert.equal(o.status, 200, o.text);
            assert.equal(o.body.data.amount, 17000, 'the order is for the discounted fare');
            gateway.capture(o.body.data.orderId, 'pay_p1', 170);
            const v = await rides('POST', `/${id}/complete-payment/razorpay/verify`, p.token, { razorpay_order_id: o.body.data.orderId, razorpay_payment_id: 'pay_p1', razorpay_signature: `sig:${o.body.data.orderId}:pay_p1` });
            assert.equal(v.status, 200, v.text);
            const done = await settled(id);
            assert.equal(done.settlement.earnings, 18000); assert.equal(done.settlement.platform, -1000);
            assert.equal(await acct('taxi_driver', d.id), 18000); assert.equal(await acct('taxi_platform'), -1000); assert.equal(await acct('taxi_collected'), 0, 'the Rs 170 collected is all paid out');
            assert.ok(await everyPostingBalances() >= 2);
        });
    });

    // =============================================================================================== referrals
    describe('referral rewards', () => {
        test('settings: both spellings, validation, permission, audit', async () => {
            const sa = await taxiAdmin(); const reader = await sub('taxi_promotions.read');
            assert.equal((await api('GET', '/admin/referrals/settings/user', reader.token)).body.data.enabled, false);
            assert.equal((await api('PATCH', '/admin/referral/settings/user', sa.token, { enabled: true })).status, 400, 'on with no reward amount');
            const saved = await setReferral(sa, 'user', { enabled: true, type: 'instant_referrer_new', amount: '50', ride_count: '0' });
            assert.deepEqual({ e: saved.enabled, t: saved.type, a: saved.amount }, { e: true, t: 'instant_referrer_new', a: 50 });
            assert.equal((await api('GET', '/admin/referral/settings/user', reader.token)).body.data.amount, 50);
            assert.equal((await api('PATCH', '/admin/referrals/settings/user', sa.token, { amount: -4 })).status, 400);
            assert.equal((await api('PATCH', '/admin/referrals/settings/user', sa.token, { type: 'nope' })).status, 400);
            assert.equal((await api('GET', '/admin/referrals/settings/pilot', sa.token)).status, 404);
            const driver = await setReferral(sa, 'driver', { enabled: true, amount: 100, milestone_programs: [{ id: 'm1', payout_amount: '500', required_weeks: 4, name: '<b>x</b>' }] });
            assert.equal(driver.milestone_programs[0].payout_amount, 500); assert.ok(!driver.milestone_programs[0].name.includes('<'));
            assert.ok(await AuditLog.countDocuments({ action: 'taxi.referral.settings' }) >= 2);
            const pub = await api('GET', '/common/referrals/settings'); assert.equal(pub.status, 200); assert.equal(pub.body.data.user.amount, 50); assert.equal(pub.body.data.user.max_rewards_per_referrer, undefined);
        });

        test('a passenger is rewarded ONCE after the referee\'s first settled ride, through the wallet and a balanced ledger', async () => {
            const sa = await taxiAdmin(); await setReferral(sa, 'user', { enabled: true, type: 'instant_referrer', amount: 50 });
            const referrer = await makePassenger(); const referee = await referred(referrer); const d = await makeDriver({ world, clock });
            const id = await completedRide(referee, d); await settled(id);
            const reward = await waitFor(async () => { const r = await rewardOf(referee.user._id); return r?.status === 'paid' && r; });
            assert.equal(reward.amount_paise, 5000); assert.equal(await getBalance(referrer.id), 50); assert.equal(await getBalance(referee.id), 0, 'instant_referrer pays the referrer only');
            assert.ok(await everyPostingBalances() >= 2);
            assert.equal(await LedgerEntry.countDocuments({ postingKey: `referral:${referee.id}:user:referrer` }), 2);
            // a second ride, a replay, and ten events at once: still one reward
            const id2 = await completedRide(referee, d); await settled(id2);
            await Promise.all([...Array(10)].map(() => promos.referrals.process({ rideId: id })));
            await promos.referrals.catchUp();
            assert.equal(await ReferralReward.countDocuments({ referee_id: referee.user._id }), 1); assert.equal(await getBalance(referrer.id), 50);
        });

        test('the *_new types pay the new passenger too; conditional types wait for the ride count', async () => {
            const sa = await taxiAdmin(); await setReferral(sa, 'user', { enabled: true, type: 'conditional_referrer_new', amount: 40, ride_count: 2 });
            const referrer = await makePassenger(); const referee = await referred(referrer); const d = await makeDriver({ world, clock });
            const a = await completedRide(referee, d); await settled(a);
            await promos.referrals.process({ rideId: a }); assert.equal(await rewardOf(referee.user._id), null, 'one ride is not enough');
            const b = await completedRide(referee, d); await settled(b);
            const reward = await waitFor(async () => { const r = await rewardOf(referee.user._id); return r?.status === 'paid' && r; });
            assert.equal(reward.pay_new, true); assert.equal(await getBalance(referrer.id), 40); assert.equal(await getBalance(referee.id), 40);
        });

        test('abuse is refused: no reward for a passenger who is not referred, refers themselves, shares a phone with the referrer, or whose referrer is deactivated', async () => {
            const sa = await taxiAdmin(); await setReferral(sa, 'user', { enabled: true, type: 'instant_referrer', amount: 50 });
            const d = await makeDriver({ world, clock });
            const plain = await makePassenger();
            const self = await makePassenger(); await Customer.updateOne({ _id: self.user._id }, { $set: { referredBy: self.user._id } });
            const referrer = await makePassenger({ phone: '9999900001' }); const twin = await referred(referrer, { phone: '+91 99999 00001' });
            const gone = await makePassenger(); const orphan = await referred(gone); await Customer.updateOne({ _id: gone.user._id }, { $set: { isActive: false } });
            for (const person of [plain, self, twin, orphan]) { const id = await completedRide(person, d); await settled(id); await promos.referrals.process({ rideId: id }); }
            assert.equal(await ReferralReward.countDocuments({}), 0); assert.equal(await CustomerWallet.countDocuments({}), 0);
        });

        test('the cap per referrer is enforced atomically: with a cap of 1, two referees finishing together pay one reward', async () => {
            const sa = await taxiAdmin();
            const referrer = await makePassenger(); const a = await referred(referrer); const b = await referred(referrer); const d = await makeDriver({ world, clock });
            const ra = await completedRide(a, d); await settled(ra); const rb = await completedRide(b, d); await settled(rb);
            await setReferral(sa, 'user', { enabled: true, type: 'instant_referrer', amount: 20, max_rewards_per_referrer: 1 }); // both rides are settled before the programme exists: the race below is the only one
            await Promise.all([promos.referrals.process({ rideId: ra }), promos.referrals.process({ rideId: rb }), promos.referrals.process({ rideId: ra }), promos.referrals.process({ rideId: rb })]);
            assert.equal(await ReferralReward.countDocuments({ referrer_id: referrer.user._id }), 1); assert.equal(await getBalance(referrer.id), 20);
            assert.equal((await ReferrerCount.findOne({ referrer_id: referrer.user._id }).lean()).count, 1);
        });

        test('two different rewards for one brand-new wallet, paid at the same moment, both land (core credit can drop one on a first-wallet race)', async () => {
            const sa = await taxiAdmin();
            const referrer = await makePassenger(); const a = await referred(referrer); const b = await referred(referrer); const d = await makeDriver({ world, clock });
            const ra = await completedRide(a, d); await settled(ra); const rb = await completedRide(b, d); await settled(rb);
            await setReferral(sa, 'user', { enabled: true, type: 'instant_referrer', amount: 25 });
            await Promise.all([promos.referrals.process({ rideId: ra }), promos.referrals.process({ rideId: rb })]);
            assert.equal(await ReferralReward.countDocuments({ status: 'paid' }), 2); assert.equal(await getBalance(referrer.id), 50, 'Rs 25 for each referee: none lost');
            assert.ok(await everyPostingBalances() >= 2);
        });

        test('switched off, nothing is paid; a driver referral pays the referring DRIVER\'s wallet through the ledger', async () => {
            const sa = await taxiAdmin();
            const referrerD = await makeDriver({ world, clock, over: { isOnline: false } }); const refereeD = await makeDriver({ world, clock, over: { referredBy: referrerD.driver._id } }); const p = await makePassenger();
            const first = await completedRide(p, refereeD); await settled(first); await promos.referrals.process({ rideId: first });
            assert.equal(await ReferralReward.countDocuments({}), 0, 'disabled by default');
            await setReferral(sa, 'driver', { enabled: true, type: 'instant_referrer', amount: 100 });
            const before = await acct('taxi_driver', referrerD.id);
            await promos.referrals.process({ rideId: first });
            await waitFor(async () => (await rewardOf(refereeD.driver._id))?.status === 'paid');
            assert.equal(await acct('taxi_driver', referrerD.id) - before, 10000);
            const p2 = await makePassenger(); const second = await completedRide(p2, refereeD); await settled(second); await promos.referrals.process({ rideId: second });
            assert.equal(await acct('taxi_driver', referrerD.id) - before, 10000, 'one reward for the first settled trip only');
            assert.ok(await everyPostingBalances() >= 2);
        });

        test('a reward whose payment was cut short is finished by catch-up, once, even when several workers finish it at the same moment', async () => {
            const referrer = await makePassenger(); const referee = await referred(referrer);
            await walletCredit(referrer.id, 1, { referenceKey: 'seed', type: 'addition' }); // an existing wallet: Rs 1
            const claimed = await ReferralReward.create({ audience: 'user', referee_id: referee.user._id, referrer_id: referrer.user._id, amount_paise: 5000, pay_new: false, status: 'pending' });
            await Promise.all([...Array(6)].map(() => promos.referrals.finish(claimed.toObject())));
            assert.equal(await getBalance(referrer.id), 51, 'six concurrent finishers, one payment of Rs 50');
            await promos.referrals.catchUp(); await promos.referrals.catchUp();
            assert.equal(await getBalance(referrer.id), 51); assert.equal((await rewardOf(referee.user._id)).status, 'paid');
            assert.ok(await everyPostingBalances() >= 1);
        });

        test('dashboard numbers come from real data; translations are sanitised, per language, and readable by the apps', async () => {
            const sa = await taxiAdmin(); const referrer = await makePassenger(); await referred(referrer); await makePassenger();
            const dash = (await api('GET', '/admin/referral/dashboard', sa.token)).body.data;
            assert.equal(dash.total_users, 3); assert.equal(dash.user_referrals.referral_user, 1); assert.equal(dash.user_referrals.normal_user, 2); assert.equal(dash.user_referrals.monthly.length, 12);
            assert.equal((await api('GET', '/admin/referrals/dashboard', sa.token)).status, 200);
            const t = await api('PATCH', '/admin/referrals/translation/en', sa.token, { language_name: 'English', user_referral: { instant_referrer_user: '<b onclick="x()">Invite</b><script>alert(1)</script>', banner_text: 'Earn <i>more</i>', not_a_field: 'x' }, driver_referral: {} });
            assert.equal(t.status, 200, t.text); assert.equal(t.body.data.user_referral.instant_referrer_user, '<b>Invite</b>'); assert.equal(t.body.data.user_referral.banner_text, 'Earn more'); assert.equal(t.body.data.user_referral.not_a_field, undefined);
            const list = (await api('GET', '/admin/referrals/translation', sa.token)).body.data.results; assert.ok(list.some((x) => x.language_code === 'en'));
            const pub = await api('GET', '/common/referrals/translation?language_code=en'); assert.equal(pub.body.data.results[0].user_referral.instant_referrer_user, '<b>Invite</b>');
            assert.equal((await api('PATCH', '/admin/referrals/translation/not_a_lang!', sa.token, {})).status, 400);
        });
    });

    // =============================================================================================== banners
    describe('banners', () => {
        test('admin CRUD with permissions; https links only; an inline image is stored and replaced by its URL; every write audited', async () => {
            const sa = await taxiAdmin(); const reader = await sub('taxi_cms.read'); const food = await app.makeAdmin({ adminLevel: 'food_superadmin' });
            assert.equal((await api('POST', '/admin/banners', reader.token, { image: '/x.png' })).status, 403);
            assert.equal((await api('GET', '/admin/banners', food.token)).status, 403);
            const bad = async (over) => assert.equal((await api('POST', '/admin/banners', sa.token, { title: 't', image: PNG, ...over })).status, 400, JSON.stringify(over).slice(0, 80));
            await bad({ external_link: 'javascript:alert(1)' }); await bad({ redirect_url: 'http://plain.example' }); await bad({ image: 'ftp://x/y.png' }); await bad({ deep_link: '<x>' }); await bad({ from: '2026-05-01', to: '2026-04-01' }); await bad({ image: undefined, image_url: '' });
            const c = await api('POST', '/admin/banners', sa.token, { title: 'Diwali', image: PNG, external_link: 'https://example.com/offer', from: '2026-01-01', to: '2026-12-31' });
            assert.equal(c.status, 201, c.text); assert.ok(/^\/|^https?:/.test(c.body.data.image) && !c.body.data.image.startsWith('data:'), c.body.data.image);
            const u = await api('PATCH', `/admin/banners/${c.body.data._id}`, sa.token, { active: false }); assert.equal(u.body.data.active, false); assert.equal(u.body.data.title, 'Diwali');
            assert.equal((await api('GET', '/admin/banners', reader.token)).body.data.results.length, 1);
            assert.equal((await api('DELETE', `/admin/banners/${c.body.data._id}`, sa.token)).status, 200);
            for (const action of ['taxi.banner.create', 'taxi.banner.update', 'taxi.banner.delete']) assert.equal(await AuditLog.countDocuments({ action }), 1, action);
        });

        test('the public read shows only active banners inside their window, for that place and audience, and no admin fields', async () => {
            const loc = new mongoose.Types.ObjectId(); const elsewhere = new mongoose.Types.ObjectId();
            await Banner.create([
                { title: 'A everywhere', image: '/a.png' }, { title: 'B off', image: '/b.png', active: false },
                { title: 'C future', image: '/c.png', from_date: parseDay('2026-03-01', 'from') }, { title: 'D past', image: '/d.png', to_date: parseDay('2026-01-02', 'to') },
                { title: 'E here', image: '/e.png', service_location_ids: [loc] }, { title: 'F there', image: '/f.png', service_location_ids: [elsewhere] },
                { title: 'G drivers', image: '/g.png', audience: 'drivers' },
            ]);
            const titles = async (q) => (await api('GET', `/banners${q}`)).body.data.results.map((b) => b.title).sort();
            assert.deepEqual(await titles(''), ['A everywhere', 'G drivers']);
            assert.deepEqual(await titles(`?service_location_id=${loc}`), ['A everywhere', 'E here', 'G drivers']);
            assert.deepEqual(await titles('?audience=users'), ['A everywhere']);
            const one = (await api('GET', '/banners')).body.data.results[0]; assert.equal(one.push_count, undefined); assert.equal(one.active, undefined);
            clock.t = Date.UTC(2026, 2, 5); assert.ok((await titles('')).includes('C future'), 'inside its window now');
        });
    });

    // =============================================================================================== admin notifications
    describe('admin notifications', () => {
        const mk = async () => {
            const users = await Promise.all([1, 2, 3, 4].map(() => makePassenger()));
            await Customer.updateOne({ _id: users[3].user._id }, { $set: { isActive: false } });
            const loc = await TaxiServiceLocation.create({ name: 'Indore', service_location_name: 'Indore' });
            const drivers = [await makeDriver({ world, clock, over: { service_location_id: loc._id } }), await makeDriver({ world, clock }), await makeDriver({ world, clock, over: { status: 'pending' } })];
            return { users, drivers, loc };
        };
        const send = (a, over = {}) => api('POST', '/admin/notifications/send', a.token, { send_to: 'all', push_title: 'Diwali offer', title: 'Diwali offer', message: 'Flat Rs 30 off today', ...over });
        const drain = async () => { for (let i = 0; i < 20; i++) { const r = await promos.broadcasts.run(); if (!r.processed) return; } };

        test('permissions: sign-in, taxi_cms write to send, read to list; a food admin is refused', async () => {
            const sa = await taxiAdmin(); const reader = await sub('taxi_cms.read'); const food = await app.makeAdmin({ adminLevel: 'food_superadmin' });
            assert.equal((await api('POST', '/admin/notifications/send', null, { message: 'x' })).status, 401);
            assert.equal((await send(food)).status, 403); assert.equal((await send(reader)).status, 403);
            assert.equal((await api('GET', '/admin/notifications', reader.token)).status, 200); assert.equal((await send(sa)).status, 201);
        });

        test('sending only QUEUES: the request answers with the count, a job delivers in bounded batches and keeps the history', async () => {
            const sa = await taxiAdmin(); const { users, drivers } = await mk();
            const r = await send(sa); assert.equal(r.status, 201, r.text);
            assert.equal(r.body.data.delivery.targetCount, 3 + 2, '3 live passengers + 2 approved drivers'); assert.equal(r.body.data.status, 'queued'); assert.equal(pushed.length, 0, 'nothing is sent inside the request');
            await promos.broadcasts.run();
            assert.equal(pushed.length, 2, 'one batch of 2 per run');
            const mid = await BroadcastNotification.findById(r.body.data._id).lean(); assert.equal(mid.status, 'sending'); assert.equal(mid.counts.sent, 2);
            await drain();
            const done = await BroadcastNotification.findById(r.body.data._id).lean();
            assert.equal(done.status, 'sent'); assert.deepEqual({ total: done.counts.total, sent: done.counts.sent, failed: done.counts.failed }, { total: 5, sent: 5, failed: 0 });
            const targets = pushed.map((x) => `${x.recipient.type}:${x.recipient.id}`).sort();
            assert.deepEqual(targets, [...users.slice(0, 3).map((u) => `USER:${u.id}`), ...drivers.slice(0, 2).map((d) => `DRIVER:${d.id}`)].sort());
            await drain(); assert.equal(pushed.length, 5, 'a finished send is never sent again');
            const list = (await api('GET', '/admin/notifications', sa.token)).body.data.results[0]; assert.equal(list.delivery.deliveredCount, 5); assert.equal(list.cursor, undefined);
        });

        test('segments: passengers only, drivers only, one person, and a service location', async () => {
            const sa = await taxiAdmin(); const { users, drivers, loc } = await mk();
            const who = async (over) => { pushed.length = 0; const r = await send(sa, over); assert.equal(r.status, 201, r.text); await drain(); return pushed.map((x) => x.recipient.type).sort(); };
            assert.deepEqual(await who({ send_to: 'users' }), ['USER', 'USER', 'USER']);
            assert.deepEqual(await who({ send_to: 'drivers' }), ['DRIVER', 'DRIVER']);
            pushed.length = 0; await send(sa, { user_id: users[1].id, role: 'user' }); await drain(); assert.deepEqual(pushed.map((x) => x.recipient.id), [users[1].id]);
            pushed.length = 0; await send(sa, { send_to: 'drivers', service_location_id: String(loc._id) }); await drain(); assert.deepEqual(pushed.map((x) => x.recipient.id), [drivers[0].id], 'only the driver registered in that location');
            assert.equal((await send(sa, { user_id: '665f1f77bcf86cd799439011', role: 'driver' })).status, 400, 'a person that does not exist');
            assert.equal((await send(sa, { service_location_id: '665f1f77bcf86cd799439011' })).status, 400);
        });

        test('a push failure never stops the job: it is counted as failed and the rest still go; a repeat run does not double-notify', async () => {
            const sa = await taxiAdmin(); await mk();
            pushFails = true;
            const r = await send(sa, { send_to: 'users' }); await drain();
            let row = await BroadcastNotification.findById(r.body.data._id).lean();
            assert.equal(row.status, 'sent'); assert.deepEqual({ sent: row.counts.sent, failed: row.counts.failed }, { sent: 0, failed: 3 });
            pushFails = false;
            const again = await send(sa, { send_to: 'users' }); await Promise.all([promos.broadcasts.run(), promos.broadcasts.run(), promos.broadcasts.run()]); await drain();
            row = await BroadcastNotification.findById(again.body.data._id).lean(); assert.equal(row.counts.sent, 3, 'three workers at once: every person once');
            assert.equal(pushed.length, 3);
        });

        test('markup in the title and message is stripped; a bad link or image is refused; the opt-out switch skips the whole send', async () => {
            const sa = await taxiAdmin(); await mk();
            const r = await send(sa, { send_to: 'users', push_title: '<b>Hi</b>', title: '<b>Hi</b>', message: 'Go <script>alert(1)</script> now' });
            assert.equal(r.body.data.push_title, 'Hi'); assert.ok(!r.body.data.message.includes('<'));
            assert.equal((await send(sa, { deep_link: '<x>' })).status, 400); assert.equal((await send(sa, { image: 'javascript:alert(1)' })).status, 400);
            const off = createBroadcasts({ now: clock.now, push: () => fakePush, allowed: async () => false });
            pushed.length = 0; await BroadcastNotification.deleteMany({});
            const row = await off.create({ send_to: 'users', title: 'Hello', message: 'There' });
            await off.run(); const done = await BroadcastNotification.findById(row._id).lean();
            assert.equal(done.status, 'sent'); assert.equal(done.counts.skipped, 3); assert.equal(pushed.length, 0, 'switched off: nobody is notified');
        });

        test('scheduled sends wait for their time; a queued one can be deleted, a sending one cannot', async () => {
            const sa = await taxiAdmin(); await mk();
            const when = new Date(clock.now() + 3600_000).toISOString();
            const r = await send(sa, { send_to: 'users', scheduled_at: when }); assert.equal(r.body.data.status, 'scheduled');
            await drain(); assert.equal(pushed.length, 0, 'not yet');
            assert.equal((await send(sa, { scheduled_at: new Date(clock.now() + 90 * 24 * 3600_000).toISOString() })).status, 400, 'too far ahead');
            clock.advance(3601_000); await drain(); assert.equal(pushed.length, 3);
            const q = await send(sa, { send_to: 'drivers' });
            assert.equal((await api('DELETE', `/admin/notifications/${q.body.data._id}`, sa.token)).status, 200);
            const s = await send(sa, { send_to: 'users' }); await BroadcastNotification.updateOne({ _id: s.body.data._id }, { $set: { status: 'sending', lease_until: new Date(clock.now() + 60_000) } });
            assert.equal((await api('DELETE', `/admin/notifications/${s.body.data._id}`, sa.token)).status, 409);
            assert.equal((await api('DELETE', '/admin/notifications/nope', sa.token)).status, 404);
        });

        test('a push problem does not touch a ride: a booking with a failing push service still works end to end', async () => {
            pushFails = true; const { p, d } = await pair(); await promo();
            const id = await completedRide(p, d, { promo_code: 'SAVE30' }); const done = await settled(id);
            assert.equal(done.status, 'completed'); assert.equal(done.fare, 170);
        });
    });
});
