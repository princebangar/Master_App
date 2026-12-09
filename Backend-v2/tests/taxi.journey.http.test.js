import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { io as ioc } from 'socket.io-client';
import { startAdminApp } from './helpers/adminHarness.js';
import { makeGateway } from './helpers/partnerHarness.js';
import { makeClock, stubDistance, makeSettings, PICKUP, DROP, at } from './helpers/taxiRideFixtures.js';
import { createRideEngine } from '../src/verticals/taxi/domains/rides/rides.mounts.js';
import { createTaxiRealtime } from '../src/verticals/taxi/domains/realtime/taxi.sockets.js';
import { createTaxiMoney } from '../src/verticals/taxi/domains/money/money.mounts.js';
import { driverDeps } from '../src/verticals/taxi/domains/people/drivers/drivers.mounts.js';
import { createOtpService, OtpChallenge } from '../src/core/otp/otp.js';
import { config } from '../src/platform/config/env.js';
import { AdminAccount } from '../src/core/identity/admin.model.js';
import { hashPassword } from '../src/core/identity/password.js';
import { LedgerEntry, accountBalance } from '../src/core/ledger/ledger.js';
import { CustomerWallet } from '../src/core/wallet/wallet.model.js';
import { walletBalance } from './helpers/wallet.js';
import { getBalance } from '../src/core/wallet/customerWallet.js';
import { TaxiVehicle } from '../src/verticals/taxi/domains/catalog/models/vehicle.models.js';
import { TaxiRide, TaxiRideOffer, TaxiRideBid, TaxiCancellationDue } from '../src/verticals/taxi/domains/rides/ride.model.js';
import { TaxiDriver } from '../src/verticals/taxi/domains/people/drivers/driver.model.js';
import { TaxiPayment, TaxiMoneyTask } from '../src/verticals/taxi/domains/money/money.models.js';
import { FoodDeliveryPartner } from '../src/verticals/food/domains/delivery/deliveryPartner.model.js';
import { signAccessToken } from '../src/core/auth/token.js';

/**
 * TAXI: the end-to-end acceptance journey. One app, one real (in-memory) replica set, real HTTP and real Socket.IO clients, and the
 * whole product wired the way production wires it (Food mounted beside Taxi, same registry). Only the outside world is faked:
 * the payment gateway (Razorpay), the SMS sender of the DRIVER sign-in, the clock, the road-distance resolver and the dispatch settings.
 *
 * How each actor gets in:
 *   admins       one platform admin is seeded (what a fresh deployment has); everyone else is created through the admin API and signs
 *                in through the real login route (POST /food/auth/admin/login)
 *   passengers   the real OTP sign-in + signup routes; the code is read the way a person reads their SMS: the test recomputes the
 *                HMAC of the code that the service stored (the passenger sender in core only logs)
 *   drivers      the real onboarding routes (OTP, personal, vehicle, documents, complete), then an admin approves them
 *
 * Scenarios are numbered like the acceptance list (1-12) so the report maps one to one. Services and Grocery are not built in
 * Backend-v2 yet, so scenario 12 can only prove Food: those two are NOT APPLICABLE, not passed.
 *
 *   node --import ./tests/setup.js --test tests/taxi.journey.http.test.js
 */
const quiet = { error() {}, warn() {}, info() {}, debug() {} };
const WAIT = 5000;
const SEC = 1000;
const MIN = 60_000;
const PWD = 'Passw0rd!x';
const JPG = `data:image/jpeg;base64,/9j/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAAIAAgDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAT/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAB//EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/ALwBMX3/2Q==`;
const LICENCE = { dataUrl: JPG, identifyNumber: 'DL-0420110012345', expiryDate: '2099-01-01', fileName: 'licence.jpg' };
const sq = (a, b, c, d) => [{ lat: a, lng: c }, { lat: a, lng: d }, { lat: b, lng: d }, { lat: b, lng: c }];
const r2 = (n) => Math.round(n * 100) / 100;

describe('TAXI end-to-end acceptance journey (real app, real sockets, real replica set, fake gateway / clock / distance)', () => {
    let app; let engine; let realtime; let money; let gateway; let url;
    const clock = makeClock(Date.now());
    const settings = makeSettings();
    const sms = {}; // driver sign-in codes: `${purpose}:${phone}` -> code
    const open = [];
    const S = { admins: {}, passengers: {}, drivers: {}, rides: {} };

    before(async () => {
        gateway = makeGateway();
        driverDeps.otp = createOtpService({ sender: { send: async ({ phone, code, purpose }) => { sms[`${purpose}:${phone}`] = code; } }, cooldownMs: 0, maxPerHour: 1000 });
        engine = createRideEngine({ now: clock.now, distance: stubDistance(), settings, sweepEveryMs: 3_600_000 });
        realtime = createTaxiRealtime({ engine, now: clock.now, log: quiet, graceMs: 60 * SEC });
        money = createTaxiMoney({
            engine, gateway, now: clock.now, config: { payments: { mockGateway: false } }, sweepEveryMs: 3_600_000,
            settings: { wallet: async () => ({ minTopup: 100, driverMinBalanceForRide: 100, minTransfer: 100, transferDriver: true }), tip: async () => ({ enabled: true, minAmount: 10 }) },
        });
        app = await startAdminApp({ gateway, taxi: { engine, realtime, money }, sockets: true });
        url = app.origin;
        await Promise.all([TaxiRide.init(), TaxiRideOffer.init(), TaxiCancellationDue.init(), TaxiDriver.init(), TaxiPayment.init(), TaxiMoneyTask.init(), LedgerEntry.init(), CustomerWallet.init()]);
    }, { timeout: 180000 });

    after(async () => {
        open.splice(0).forEach((s) => s.close());
        money?.stop();
        realtime?.stop();
        delete driverDeps.otp;
        await app?.stop();
    });

    // ------------------------------------------------------------------------------------------------------------ helpers
    const call = (method, path, { token, body, headers } = {}) => app.call(method, path, { token, body, headers });
    const rides = (method, path, token, body, headers) => call(method, `/taxi/rides${path}`, { token, body, headers });
    const adm = (method, path, token, body) => call(method, `/taxi/admin${path}`, { token, body });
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
    const quietFor = async (s, ev, pred = () => true, ms = 350) => { await new Promise((r) => setTimeout(r, ms)); return s.log.filter((x) => x.ev === ev && pred(x.payload)); };
    const ask = (s, ev, ...args) => new Promise((resolve) => s.emit(ev, ...args, resolve));
    const until = async (fn, ms = WAIT) => { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('condition not met in time'); await new Promise((r) => setTimeout(r, 25)); } };
    const ride = (id) => TaxiRide.findById(id).lean();
    const driverDoc = (d) => TaxiDriver.findById(d.id).lean();
    const accountPaise = (account, id = null) => accountBalance(account, id ? new mongoose.Types.ObjectId(String(id)) : null);
    const everyPostingBalances = async () => {
        const rows = await LedgerEntry.aggregate([{ $group: { _id: '$postingKey', debit: { $sum: { $cond: [{ $eq: ['$direction', 'debit'] }, '$amountPaise', 0] } }, credit: { $sum: { $cond: [{ $eq: ['$direction', 'credit'] }, '$amountPaise', 0] } } } }]);
        for (const r of rows) assert.equal(r.debit, r.credit, `ledger posting ${r._id} is unbalanced`);
        return rows.length;
    };
    const paise = (rupees) => Math.round(rupees * 100);

    /** The code a person would read off their SMS: recompute the stored HMAC (core/otp) for every 4-digit code. */
    const smsCode = async (purpose, rawPhone) => {
        const phone = String(rawPhone).replace(/\D/g, '').slice(-10);
        const row = await OtpChallenge.findOne({ purpose, phone, consumedAt: null }).sort({ createdAt: -1 }).lean();
        assert.ok(row, `no live code for ${purpose} ${phone}`);
        for (let i = 0; i < 10000; i += 1) {
            const code = String(i).padStart(4, '0');
            if (crypto.createHmac('sha256', config.auth.refreshSecret).update(`${purpose}|${phone}|${code}`).digest('hex') === row.codeHash) return code;
        }
        throw new Error('code not found');
    };

    const login = async (email, password = PWD) => {
        const r = await call('POST', '/food/auth/admin/login', { body: { email, password } });
        assert.equal(r.status, 200, r.text);
        return r.body.data.accessToken;
    };
    const makeAdminViaApi = async (boss, body) => {
        const email = `${body.name.toLowerCase().replace(/\W+/g, '.')}@journey.test`;
        const r = await call('POST', '/food/admin/admin-management/admins', { token: boss, body: { email, password: PWD, password_confirmation: PWD, ...body } });
        assert.equal(r.status, 201, r.text);
        return login(email);
    };

    const signUpPassenger = async (phone, name) => {
        assert.equal((await call('POST', '/taxi/users/auth/send-otp', { body: { phone } })).status, 201);
        const v = await call('POST', '/taxi/users/auth/verify-otp', { body: { phone, otp: await smsCode('customer-login', phone) } });
        assert.equal(v.status, 200, v.text);
        assert.equal(v.body.data.exists, false);
        const s = await call('POST', '/taxi/users/signup', { body: { name, phone, email: `${phone}@journey.test`, gender: 'female' } });
        assert.equal(s.status, 201, s.text);
        const d = s.body.data;
        return { token: d.accessToken || d.token, refreshToken: d.refreshToken, id: String(d.user?.id || d.user?._id || d.userId), phone, name };
    };

    /** The whole driver sign-up through the public API: OTP, personal, vehicle, documents, complete. A pending driver comes out. */
    const signUpDriver = async (phone, { vehicleTypeId, number, name }) => {
        const start = await call('POST', '/taxi/drivers/onboarding/send-otp', { body: { phone } });
        assert.equal(start.status, 201, start.text);
        const registrationId = start.body.data.session.registrationId;
        const v = await call('POST', '/taxi/drivers/onboarding/verify-otp', { body: { registrationId, phone, otp: sms[`taxi_driver_signup:${phone}`] } });
        assert.equal(v.status, 200, v.text);
        const step = async (path, body) => { const r = await call('PATCH', `/taxi/drivers/onboarding/${path}`, { body: { registrationId, ...body } }); assert.equal(r.status, 200, r.text); };
        await step('personal', { fullName: name, email: `${phone}@journey.test`, gender: 'Male' });
        await step('vehicle', { locationId: S.locationId, vehicleTypeId, make: 'Maruti', model: 'Dzire', year: '2021', number, color: 'White' });
        await step('documents', { documents: { drivingLicence: LICENCE } });
        const done = await call('POST', '/taxi/drivers/onboarding/complete', { body: { registrationId } });
        assert.equal(done.status, 201, done.text);
        return { token: done.body.data.token, id: String(done.body.data.driver.id || done.body.data.driver._id), phone, number };
    };
    const approveDriver = async (d) => { const r = await adm('POST', `/drivers/${d.id}/approve`, S.admins.taxi, {}); assert.equal(r.status, 200, r.text); };
    const goOnline = async (d, north = 300) => { const r = await call('PATCH', '/taxi/drivers/online', { token: d.token, body: { location: at(north) } }); assert.equal(r.status, 200, r.text); return r; };
    /** Move a driver (over his socket, like the app) to `north` metres north of the pickup, and wait until the server stored it. */
    const place = async (d, north, base = PICKUP) => {
        clock.advance(6 * SEC); // the location stream writes the database at most every 5 s
        const target = at(north, base);
        const ack = await ask(d.sock, 'locationUpdate', { coordinates: target });
        assert.equal(ack.ok, true, JSON.stringify(ack));
        await until(async () => { const c = (await driverDoc(d)).location?.coordinates; return c && Math.abs(c[1] - target[1]) < 1e-7; });
    };

    const book = async (p, over = {}, headers) => {
        const r = await rides('POST', '', p.token, { pickup: PICKUP, drop: DROP, vehicleTypeId: S.sedan, paymentMethod: 'Cash', pickupAddress: 'Vijay Nagar', dropAddress: 'Palasia', ...over }, headers);
        assert.equal(r.status, 201, r.text);
        return r.body.data.ride;
    };
    const step = async (d, id, body) => { const r = await rides('PATCH', `/${id}/status`, d.token, body); assert.equal(r.status, 200, r.text); return r; };
    /** The chosen driver 300 m from the pickup and every other sedan driver farther away, so the one-by-one dispatch asks him first. */
    const nearest = async (d) => {
        const others = ['d1', 'd2', 'd3'].map((k) => S.drivers[k]).filter((x) => x.id !== d.id);
        for (const [i, o] of others.entries()) await place(o, 2200 + i * 500);
        await place(d, 300);
    };
    /** accept (REST) -> to the pickup -> arriving -> started (PIN from the passenger's own view) -> drop -> arrived -> completed. Returns the ride id. */
    const driveRide = async (p, d, { over = {}, waitMin = 0 } = {}) => {
        await nearest(d);
        const r = await book(p, over);
        const acc = await rides('POST', `/${r.id}/accept`, d.token);
        assert.equal(acc.status, 200, acc.text);
        await place(d, 40);
        await step(d, r.id, { status: 'arriving' });
        if (waitMin) clock.advance(waitMin * MIN);
        const pin = (await ride(r.id)).otp;
        await step(d, r.id, { status: 'started', otp: pin });
        clock.advance(8 * MIN);
        await place(d, 5500);
        await step(d, r.id, { status: 'arrived' });
        await step(d, r.id, { status: 'completed' });
        return r.id;
    };
    const settled = (id) => until(async () => { const r = await ride(id); return r.settledAt && r; });

    // ================================================================================================================ 0: who is there
    describe('0. a fresh deployment: one platform admin', () => {
        test('the platform admin signs in through the real login; a taxi super admin, a pricing sub-admin and a food admin are created through the admin API', async () => {
            await AdminAccount.create({ name: 'Platform Owner', email: 'owner@journey.test', adminLevel: 'platform_superadmin', role: 'Superadmin', passwordHash: await hashPassword(PWD) });
            S.admins.owner = await login('owner@journey.test');
            S.admins.taxi = await makeAdminViaApi(S.admins.owner, { name: 'Taxi Boss', adminLevel: 'taxi_superadmin' });
            S.admins.pricing = await makeAdminViaApi(S.admins.owner, { name: 'Pricing Clerk', adminLevel: 'subadmin', permissions: ['taxi_pricing.write'] });
            S.admins.food = await makeAdminViaApi(S.admins.owner, { name: 'Food Boss', adminLevel: 'food_superadmin' });
            const me = await call('GET', '/platform/admins/me', { token: S.admins.taxi });
            assert.deepEqual(me.body.data.servicesAccess, ['taxi']);
            const meFood = await call('GET', '/platform/admins/me', { token: S.admins.food });
            assert.ok(!meFood.body.data.servicesAccess.includes('taxi'));
        });
    });

    // ================================================================================================================ 1
    describe('1. admin sets up the service: location, zone, vehicle categories, fare rules (and a food-only admin cannot)', () => {
        test('1a a food-only admin and a passenger-less caller cannot touch taxi pricing', async () => {
            assert.equal((await adm('POST', '/service-locations', S.admins.food, { name: 'Nope City', country: 'India' })).status, 403);
            assert.equal((await adm('GET', '/zones', S.admins.food)).status, 403);
            assert.equal((await adm('POST', '/service-locations', null, { name: 'Nope' })).status, 401);
        });
        test('1b the taxi super admin creates the location, the zone, the Sedan category and its fare rule', async () => {
            const loc = await adm('POST', '/service-locations', S.admins.taxi, { name: 'Indore', country: 'India', currency_code: 'inr', currency_symbol: '₹', timezone: 'Asia/Kolkata' });
            assert.equal(loc.status, 201, loc.text);
            S.locationId = loc.body.data.id;
            const zone = await adm('POST', '/zones', S.admins.taxi, { name: 'Indore City', service_location_id: S.locationId, boundary_mode: 'polygon', coordinates: sq(22.6, 22.8, 75.7, 75.9), unit: 'km' });
            assert.equal(zone.status, 201, zone.text);
            S.zoneId = zone.body.data.id;
            const sedan = await adm('POST', '/types/vehicle-types', S.admins.taxi, { name: 'Sedan', transport_type: 'taxi', icon_types: 'car', capacity: 4 });
            assert.equal(sedan.status, 201, sedan.text);
            S.sedan = sedan.body.data.id;
            S.fareBody = {
                transport_type: 'taxi', base_price: '50', base_distance: '2', price_per_distance: '12', time_price: '1', service_tax: '5',
                admin_commision_type: '1', admin_commision: '10', // the platform fee on the rider's fare: 10 % of the subtotal
                admin_commission_type_from_driver: '1', admin_commission_from_driver: '10', // what the driver hands over: 10 % of the fare
                waiting_charge: '2', free_waiting_before: '3', payment_type: ['cash', 'online'],
                enable_cancellation_charge: true, free_cancellation_time: '2', fixed_cancellation_charge: '20', charge_after_driver_accepted: true, charge_after_driver_reached_pickup: true,
                cancellation_fee_goes_to: 'driver', driver_cancellation_fee_type: 'fixed', driver_cancellation_fee: '15',
            };
            const rule = await adm('POST', '/types/set-prices', S.admins.taxi, { zone_id: S.zoneId, vehicle_type: S.sedan, ...S.fareBody });
            assert.equal(rule.status, 201, rule.text);
            S.sedanRule = rule.body.data.id;
        });
        test('1c a taxi sub-admin with taxi_pricing.write adds the Bike category and its fare rule, and nothing else', async () => {
            const bike = await adm('POST', '/types/vehicle-types', S.admins.pricing, { name: 'Bike', transport_type: 'taxi', icon_types: 'bike', capacity: 1 });
            assert.equal(bike.status, 201, bike.text);
            S.bike = bike.body.data.id;
            const rule = await adm('POST', '/types/set-prices', S.admins.pricing, { zone_id: S.zoneId, vehicle_type: S.bike, ...S.fareBody, base_price: '20', price_per_distance: '5' });
            assert.equal(rule.status, 201, rule.text);
            assert.equal((await adm('GET', '/drivers', S.admins.pricing)).status, 403, 'pricing rights do not open the driver list');
            assert.equal((await adm('GET', '/wallet/drivers/negative-balance', S.admins.pricing)).status, 403);
        });
        test('1d the driver document the apps ask for is configured by the admin; the passenger app can read the catalog', async () => {
            const doc = await adm('POST', '/owner-management/driver-needed-document', S.admins.taxi, { template_type: 'document', name: 'Driving Licence', image_type: 'image', is_required: true, has_expiry_date: true, has_identify_number: true });
            assert.equal(doc.status, 201, doc.text);
            const cat = await call('GET', '/taxi/users/vehicle-types');
            assert.equal(cat.status, 200, cat.text);
            const names = (cat.body.data.results || cat.body.data).map((v) => v.name).sort();
            assert.deepEqual(names, ['Bike', 'Sedan']);
        });
    });

    // ================================================================================================================ actors
    describe('actors sign up through the real flows', () => {
        test('passengers A, B and C: real OTP sign-in and signup', async () => {
            S.passengers.A = await signUpPassenger('9100000001', 'Asha Rider');
            S.passengers.B = await signUpPassenger('9100000002', 'Bhavna Rider');
            S.passengers.C = await signUpPassenger('9100000003', 'Chetan Rider');
            for (const p of Object.values(S.passengers)) assert.ok(p.token && p.id.length === 24, JSON.stringify(p));
        });
        test('eight drivers sign up; admin approves; sedan drivers go online near the pickup, the others by design are not eligible', async () => {
            const specs = {
                d1: { phone: '9200000001', type: 'sedan', number: 'MP09AA0001', name: 'Ravi Kumar' }, d2: { phone: '9200000002', type: 'sedan', number: 'MP09AA0002', name: 'Suresh Patel' }, d3: { phone: '9200000003', type: 'sedan', number: 'MP09AA0003', name: 'Imran Khan' },
                bike: { phone: '9200000004', type: 'bike', number: 'MP09BB0004', name: 'Deepak Sharma' }, far: { phone: '9200000005', type: 'sedan', number: 'MP09AA0005', name: 'Farhan Ali' },
                off: { phone: '9200000006', type: 'sedan', number: 'MP09AA0006', name: 'Omkar Joshi' }, pending: { phone: '9200000007', type: 'sedan', number: 'MP09AA0007', name: 'Pankaj Verma' }, susp: { phone: '9200000008', type: 'sedan', number: 'MP09AA0008', name: 'Sunil Rao' },
            };
            for (const [key, s] of Object.entries(specs)) S.drivers[key] = await signUpDriver(s.phone, { vehicleTypeId: s.type === 'bike' ? S.bike : S.sedan, number: s.number, name: s.name });
            for (const key of ['d1', 'd2', 'd3', 'bike', 'far', 'off', 'susp']) await approveDriver(S.drivers[key]);
            assert.equal((await adm('POST', `/drivers/${S.drivers.susp.id}/suspend`, S.admins.taxi, { reason: 'Customer complaint under review' })).status, 200);
            const pend = await call('PATCH', '/taxi/drivers/online', { token: S.drivers.pending.token, body: { location: at(200) } });
            assert.equal(pend.status, 403, 'a driver who is not approved cannot go online');
            await goOnline(S.drivers.d1, 300); await goOnline(S.drivers.d2, 600); await goOnline(S.drivers.d3, 900);
            await goOnline(S.drivers.bike, 200); await goOnline(S.drivers.far, -13000);
            for (const key of ['d1', 'd2', 'd3', 'bike', 'far', 'off', 'pending']) S.drivers[key].sock = await connect(S.drivers[key].token);
            for (const p of Object.values(S.passengers)) p.sock = await connect(p.token);
            assert.equal((await driverDoc(S.drivers.off)).isOnline, false);
            assert.equal((await driverDoc(S.drivers.d1)).isOnline, true);
        });
        test('a phone signing out takes its push token off the driver (another phone\'s token is left alone)', async () => {
            const token = S.drivers.off.token;
            assert.equal((await call('POST', '/taxi/drivers/fcm-token', { token, body: { token: 'phone-a', platform: 'android' } })).status, 200);
            assert.equal((await driverDoc(S.drivers.off)).fcmTokenMobile, 'phone-a');
            assert.equal((await call('DELETE', '/taxi/drivers/fcm-token', { token, body: { token: 'phone-b' } })).status, 200);
            assert.equal((await driverDoc(S.drivers.off)).fcmTokenMobile, 'phone-a', 'a token that is not the kept one changes nothing');
            assert.equal((await call('DELETE', '/taxi/drivers/fcm-token', { token, body: { token: 'phone-a' } })).status, 200);
            assert.equal((await driverDoc(S.drivers.off)).fcmTokenMobile, '');
            assert.equal((await call('DELETE', '/taxi/drivers/fcm-token', { token, body: {} })).status, 400);
            assert.equal((await call('DELETE', '/taxi/drivers/fcm-token', { body: { token: 'phone-a' } })).status, 401);
        });
    });

    // ================================================================================================================ 2
    describe('2. the passenger gets a valid, server-calculated estimate', () => {
        test('the quote is priced from the rule (exact rupees), a surge slot raises it after rounding, a vehicle without a rule is unavailable', async () => {
            const p = S.passengers.A;
            const q = await rides('POST', '/quote', p.token, { pickup: PICKUP, drop: DROP, vehicleTypeIds: [S.sedan, S.bike], transport_type: 'taxi' });
            assert.equal(q.status, 200, q.text);
            const sedan = q.body.data.quotes.find((x) => x.vehicleTypeId === S.sedan);
            const bike = q.body.data.quotes.find((x) => x.vehicleTypeId === S.bike);
            assert.equal(sedan.available, true);
            // The same arithmetic on paper, from the rule values and the distance/time the server measured:
            const km = q.body.data.trip.distanceMeters / 1000;
            const minutes = q.body.data.trip.durationMinutes;
            assert.ok(km > 7 && km < 8, `road distance ${km} km (straight line x 1.3, about 5.6 km straight)`);
            const expected = (base, perKm, perMin) => {
                const subtotal = base + (km - 2) * perKm + minutes * perMin; // past the 2 km base distance
                const tax = subtotal * 0.05; const platformFee = subtotal * 0.10;
                return { subtotal, total: Math.round(subtotal + tax + platformFee) };
            };
            const e = expected(50, 12, 1);
            assert.equal(sedan.fare.total, e.total, `sedan fare ${sedan.fare.total} vs ${e.total}`);
            assert.equal(sedan.fare.baseFare, 50);
            assert.equal(r2(sedan.fare.serviceTax), r2(e.subtotal * 0.05));
            assert.equal(r2(sedan.fare.platformFee), r2(e.subtotal * 0.10));
            assert.equal(bike.fare.total, expected(20, 5, 1).total);
            assert.ok(bike.fare.total < sedan.fare.total);
            assert.equal(JSON.stringify(q.body).includes('admin_commis'), false, 'no commission internals in a public quote');
            S.quote = { total: sedan.fare.total, km, minutes };

            // A surge slot (admin API) covering every day and all day: +20 % of the fare, added AFTER the rupee rounding.
            const slot = await adm('POST', '/types/surge-slots', S.admins.taxi, { name: 'All day', zone_ids: [S.zoneId], all_vehicles: true, days: [0, 1, 2, 3, 4, 5, 6], start_time: '00:00', end_time: '23:59', percent: 20 });
            assert.equal(slot.status, 201, slot.text);
            const surged = (await rides('POST', '/quote', p.token, { pickup: PICKUP, drop: DROP, vehicleTypeIds: [S.sedan] })).body.data.quotes[0];
            assert.equal(surged.fare.surge, Math.round(e.total * 0.2));
            assert.equal(surged.fare.total, e.total + Math.round(e.total * 0.2));
            assert.equal((await adm('DELETE', `/types/surge-slots/${slot.body.data.id}`, S.admins.taxi)).status, 200);
            assert.equal((await rides('POST', '/quote', p.token, { pickup: PICKUP, drop: DROP, vehicleTypeIds: [S.sedan] })).body.data.quotes[0].fare.total, e.total, 'the surge is gone with the slot');
        });
        test('a pickup outside every service zone is refused; a driver token cannot ask for a quote', async () => {
            const out = await rides('POST', '/quote', S.passengers.A.token, { pickup: [77.5, 28.6], drop: DROP, vehicleTypeIds: [S.sedan] });
            assert.ok([400, 404].includes(out.status), out.text);
            assert.equal((await rides('POST', '/quote', S.drivers.d1.token, { pickup: PICKUP, drop: DROP })).status, 403);
        });
    });

    // ================================================================================================================ 3
    describe('3. booking happens exactly once, and only eligible drivers are asked', () => {
        test('five parallel retries with one Idempotency-Key make one ride, and the nearest eligible driver gets the request over his socket', async () => {
            settings.cfg.dispatchMode = 'one_by_one';
            const p = S.passengers.A;
            await place(S.drivers.d1, 300); await place(S.drivers.d2, 600); await place(S.drivers.d3, 900); await place(S.drivers.bike, 200);
            const results = await Promise.all(Array.from({ length: 5 }, () => rides('POST', '', p.token, { pickup: PICKUP, drop: DROP, vehicleTypeId: S.sedan, paymentMethod: 'Cash', pickupAddress: 'Vijay Nagar', dropAddress: 'Palasia' }, { 'Idempotency-Key': 'journey-booking-1' })));
            assert.ok(results.every((r) => [200, 201].includes(r.status)), results.map((r) => r.status).join());
            const ids = new Set(results.map((r) => r.body.data.ride.id));
            assert.equal(ids.size, 1);
            S.rides.first = [...ids][0];
            assert.equal(await TaxiRide.countDocuments({ userId: p.id }), 1, 'one ride, however many retries');
            const offer = await waitFor(S.drivers.d1.sock, 'rideRequest', (x) => x.rideId === S.rides.first);
            assert.ok(offer.fare > 0 && offer.expiresAt);
            const text = JSON.stringify(offer);
            assert.ok(!text.includes(p.phone) && !/"user"|"phone"|"otp"/.test(text), 'no passenger identity before accept');
            // everyone else: not eligible, or waiting their turn (one by one)
            for (const key of ['d2', 'd3', 'bike', 'far', 'off', 'pending']) assert.equal((await quietFor(S.drivers[key].sock, 'rideRequest', (x) => x.rideId === S.rides.first, 150)).length, 0, `${key} must not get this request`);
        });
        test('a driver who rejects passes the request to the next one; the passenger can cancel before anyone accepts, free of charge', async () => {
            const p = S.passengers.A;
            assert.equal((await ask(S.drivers.d1.sock, 'rejectRide', { rideId: S.rides.first })).ok, true);
            await waitFor(S.drivers.d2.sock, 'rideRequest', (x) => x.rideId === S.rides.first);
            assert.equal((await quietFor(S.drivers.d3.sock, 'rideRequest', (x) => x.rideId === S.rides.first, 150)).length, 0, 'one at a time');
            // "add more for higher acceptance": the passenger raises the fare while it is still searching; others cannot, bad steps are refused
            const fareBefore = (await ride(S.rides.first)).fare;
            const view0 = await rides('GET', `/${S.rides.first}`, p.token);
            assert.ok(view0.body.data.boostSteps.length > 0 && view0.body.data.fareBoost === 0, view0.text);
            const bad = await rides('POST', `/${S.rides.first}/boost`, p.token, { amount: 7 });
            assert.equal(bad.status, 400, bad.text);
            const other = await rides('POST', `/${S.rides.first}/boost`, S.passengers.B.token, { amount: 10 });
            assert.equal(other.status, 404, 'a ride of another passenger is not found');
            const boosted = await rides('POST', `/${S.rides.first}/boost`, p.token, { amount: 10 });
            assert.equal(boosted.status, 200, boosted.text);
            assert.equal(boosted.body.data.ride.fareBoost, 10);
            const afterBoost = await ride(S.rides.first);
            assert.equal(r2(afterBoost.fare), r2(fareBefore + 10)); assert.equal(r2(afterBoost.baseFare), r2(fareBefore + 10));
            const c = await rides('PATCH', `/${S.rides.first}/cancel`, p.token, { reason: 'plans changed' });
            assert.equal(c.status, 200, c.text);
            const after = await ride(S.rides.first);
            assert.equal(after.status, 'cancelled'); assert.equal(after.cancellation_charge || 0, 0);
            await waitFor(S.drivers.d2.sock, 'rideRequestClosed', (x) => x.rideId === S.rides.first);
        });
    });

    // ================================================================================================================ 3b
    describe('3b. bidding: a driver counters the price, the passenger takes it', () => {
        test('counter-offer choices, one driver per bid, the passenger accepts: the fare becomes the bid and that driver gets the ride', async () => {
            await TaxiVehicle.updateOne({ _id: S.sedan }, { $set: { dispatch_type: 'bidding', bid_step_amount: 10, bid_step_count: 3 } });
            try {
                const p = S.passengers.B;
                const d = S.drivers.d1;
                await nearest(d);
                const r = await book(p);
                const offers = await rides('GET', '/offers/pending', d.token);
                const mine = (offers.body.data.results || []).find((o) => String(o.rideId || o.id) === String(r.id));
                assert.ok(mine, offers.text);
                assert.equal(mine.counterChoices.length, 3);
                const fare = (await ride(r.id)).fare;
                assert.deepEqual(mine.counterChoices, [10, 20, 30].map((x) => r2(fare + x)));
                assert.equal((await rides('POST', `/${r.id}/counter`, d.token, { amount: fare + 7 })).status, 400, 'not one of the offered prices');
                assert.equal((await rides('POST', `/${r.id}/counter`, S.drivers.d2.token, { amount: fare + 10 })).status, 409, 'a driver who was not offered the ride');
                const c = await rides('POST', `/${r.id}/counter`, d.token, { amount: fare + 20 });
                assert.equal(c.status, 200, c.text);
                const list = await rides('GET', `/${r.id}/bids`, p.token);
                assert.equal(list.body.data.results.length, 1, list.text);
                assert.equal(list.body.data.results[0].amount, r2(fare + 20));
                assert.equal((await rides('GET', `/${r.id}/bids`, S.passengers.A.token)).status, 404, 'another passenger sees nothing');
                const bidId = list.body.data.results[0].id;
                assert.equal((await rides('POST', `/${r.id}/bids/${bidId}/accept`, S.passengers.A.token)).status, 404);
                const acc = await rides('POST', `/${r.id}/bids/${bidId}/accept`, p.token);
                assert.equal(acc.status, 200, acc.text);
                const after = await ride(r.id);
                assert.equal(String(after.driverId), d.id); assert.equal(r2(after.fare), r2(fare + 20)); assert.equal(r2(after.fareBoost), 20);
                assert.equal((await rides('POST', `/${r.id}/bids/${bidId}/accept`, p.token)).status, 409, 'the ride already has its driver');
                assert.equal((await TaxiRideBid.findById(bidId).lean()).status, 'accepted');
                const cx = await rides('PATCH', `/${r.id}/cancel`, p.token, { reason: 'test over' });
                assert.equal(cx.status, 200, cx.text);
                // the journey's later totals count the rides of the story; this side ride leaves no trace
                await TaxiRide.deleteOne({ _id: r.id }); await TaxiRideOffer.deleteMany({ rideId: r.id }); await TaxiRideBid.deleteMany({ rideId: r.id });
            } finally {
                await TaxiVehicle.updateOne({ _id: S.sedan }, { $set: { dispatch_type: 'normal' } });
            }
        });
    });

    // ================================================================================================================ 4
    describe('4. three drivers accept the same ride at the same moment: exactly one wins', () => {
        test('the request is broadcast to the three eligible drivers only; two sockets and one REST call accept together', async () => {
            settings.cfg.dispatchMode = 'broadcast';
            const p = S.passengers.A;
            await place(S.drivers.d1, 300); await place(S.drivers.d2, 600); await place(S.drivers.d3, 900);
            const r = await book(p);
            S.rides.main = r.id;
            await Promise.all(['d1', 'd2', 'd3'].map((k) => waitFor(S.drivers[k].sock, 'rideRequest', (x) => x.rideId === r.id)));
            for (const k of ['bike', 'far', 'off', 'pending']) assert.equal((await quietFor(S.drivers[k].sock, 'rideRequest', (x) => x.rideId === r.id, 100)).length, 0, `${k} must not be asked`);

            const [a1, a2, a3] = await Promise.all([ask(S.drivers.d1.sock, 'acceptRide', { rideId: r.id }), ask(S.drivers.d2.sock, 'acceptRide', { rideId: r.id }), rides('POST', `/${r.id}/accept`, S.drivers.d3.token)]);
            const won = [a1.ok === true, a2.ok === true, a3.status === 200];
            assert.equal(won.filter(Boolean).length, 1, JSON.stringify({ a1, a2, s3: a3.status }));
            const keys = ['d1', 'd2', 'd3'];
            S.winner = keys[won.indexOf(true)];
            S.others = keys.filter((k) => k !== S.winner); // the two sedan drivers who did not win: used for the next rides
            const winner = S.drivers[S.winner];
            assert.ok(a1.ok || a1.status === 409); assert.ok(a2.ok || a2.status === 409); assert.ok(a3.status === 200 || a3.status === 409);
            // d1 and d2 accepted over their sockets: each loser is told on screen that the request is closed. d3 used REST: his answer is the 409 itself.
            for (const k of ['d1', 'd2'].filter((x) => x !== S.winner)) await waitFor(S.drivers[k].sock, 'rideRequestClosed', (x) => x.rideId === r.id);
            if (S.winner !== 'd3') assert.equal(a3.status, 409);
            const row = await ride(r.id);
            assert.equal(String(row.driverId), winner.id); assert.equal(row.status, 'accepted');
            const doc = await driverDoc(winner);
            assert.equal(doc.isOnRide, true); assert.equal((doc.activeAssignments || []).length, 1);
            for (const k of keys.filter((x) => x !== S.winner)) assert.equal((await driverDoc(S.drivers[k])).isOnRide, false);
            const accepted = await waitFor(p.sock, 'rideAccepted', (x) => x.rideId === r.id);
            assert.match(accepted.otp, /^\d{4}$/, 'the passenger is given the trip PIN');
            // a latecomer is refused; the winner asking again changes nothing
            const loser = S.drivers[keys.find((k) => k !== S.winner)];
            assert.equal((await rides('POST', `/${r.id}/accept`, loser.token)).status, 409);
            assert.equal((await rides('POST', `/${r.id}/accept`, winner.token)).status, 200);
            assert.equal((await TaxiRideOffer.countDocuments({ rideId: r.id, status: 'accepted' })), 1);
        });
    });

    // ================================================================================================================ 5
    describe('5. the driver reaches the pickup and starts the ride with the trip PIN', () => {
        test('arriving is refused while the driver is far from the pickup and accepted within 500 m', async () => {
            const w = S.drivers[S.winner]; const id = S.rides.main;
            await place(w, 1500);
            const far = await rides('PATCH', `/${id}/status`, w.token, { status: 'arriving' });
            assert.ok([400, 409].includes(far.status), far.text);
            assert.equal((await ride(id)).liveStatus, 'accepted');
            await place(w, 40);
            await step(w, id, { status: 'arriving' });
            assert.ok((await ride(id)).arrivedAt, 'arrival is stamped');
        });
        test('the PIN reaches only the passenger; a wrong PIN does not start the trip; the right one does, after the driver waited 5 minutes', async () => {
            const w = S.drivers[S.winner]; const id = S.rides.main; const p = S.passengers.A;
            const pin = (await ride(id)).otp;
            const mine = await rides('GET', `/${id}`, p.token);
            assert.equal(mine.status, 200, mine.text);
            assert.ok(mine.text.includes(`"otp":"${pin}"`), 'the passenger reads the PIN');
            const driversView = await rides('GET', `/${id}`, w.token);
            assert.equal(driversView.status, 200); assert.ok(!/"otp"\s*:/.test(driversView.text) && !driversView.text.includes(`"${pin}"`), 'the driver never sees the PIN');
            const wrong = await rides('PATCH', `/${id}/status`, w.token, { status: 'started', otp: pin === '0000' ? '1111' : '0000' });
            assert.ok(wrong.status >= 400 && wrong.status < 500, wrong.text);
            assert.equal((await ride(id)).liveStatus, 'arriving', 'a wrong PIN starts nothing');
            const missing = await rides('PATCH', `/${id}/status`, w.token, { status: 'started' });
            assert.ok(missing.status >= 400 && missing.status < 500, 'no PIN, no trip');
            clock.advance(5 * MIN); // waiting at the pickup: 3 minutes are free, then Rs 2 a minute
            await step(w, id, { status: 'started', otp: pin });
            const started = await ride(id);
            assert.equal(started.status, 'ongoing'); assert.ok(started.startedAt);
        });
        test('five wrong PINs lock the start of another ride (so the PIN cannot be guessed); the admin then cancels that ride with a reason', async () => {
            settings.cfg.dispatchMode = 'one_by_one';
            const p = S.passengers.C; const d = S.drivers[S.others[0]];
            await nearest(d);
            const r = await book(p);
            assert.equal((await rides('POST', `/${r.id}/accept`, d.token)).status, 200);
            await place(d, 40);
            await step(d, r.id, { status: 'arriving' });
            const pin = (await ride(r.id)).otp; const bad = pin === '0000' ? '1111' : '0000';
            for (let i = 0; i < 5; i += 1) assert.ok((await rides('PATCH', `/${r.id}/status`, d.token, { status: 'started', otp: bad })).status >= 400);
            const locked = await rides('PATCH', `/${r.id}/status`, d.token, { status: 'started', otp: pin });
            assert.ok(locked.status >= 400, 'after five wrong tries even the right PIN is refused');
            assert.equal((await ride(r.id)).liveStatus, 'arriving');
            const x = await adm('POST', `/ride-requests/${r.id}/cancel`, S.admins.taxi, { reason: 'Driver could not start the trip', confirm: true });
            assert.equal(x.status, 200, x.text);
            const after = await ride(r.id);
            assert.equal(after.status, 'cancelled'); assert.equal(after.cancelled_by, 'admin');
            assert.equal((await driverDoc(d)).isOnRide, false, 'the driver is free again');
        });
    });

    // ================================================================================================================ 6
    describe('6. the passenger sees accurate status and driver-location updates in real time', () => {
        test('status changes and the driver position reach the passenger; nobody else hears them', async () => {
            const w = S.drivers[S.winner]; const id = S.rides.main; const p = S.passengers.A;
            await waitFor(p.sock, 'ride:status:updated', (x) => x.rideId === id && x.liveStatus === 'arriving');
            const started = await waitFor(p.sock, 'ride:status:updated', (x) => x.rideId === id && x.liveStatus === 'started');
            assert.equal(started.status, 'ongoing');
            const lat = (x) => (x.coordinates || x.location?.coordinates || x.lastDriverLocation?.coordinates || [])[1];
            await place(w, 1200);
            await waitFor(p.sock, 'ride:driver-location:updated', (x) => x.rideId === id && Math.abs(lat(x) - at(1200)[1]) < 1e-6);
            await place(w, 3000);
            await waitFor(p.sock, 'ride:driver-location:updated', (x) => x.rideId === id && Math.abs(lat(x) - at(3000)[1]) < 1e-6);
            for (const other of [S.passengers.B.sock, S.passengers.C.sock, S.drivers.bike.sock, ...S.others.map((k) => S.drivers[k].sock)]) {
                assert.equal(other.log.filter((x) => x.ev === 'ride:driver-location:updated' && x.payload.rideId === id).length, 0, 'a stranger got the driver position');
            }
            // positions sent while the driver was NOT on a ride were never forwarded: nothing before the ride was accepted
            const log = p.sock.log;
            const acceptedAt = log.findIndex((x) => x.ev === 'rideAccepted' && x.payload.rideId === id);
            assert.ok(acceptedAt >= 0);
            assert.equal(log.slice(0, acceptedAt).filter((x) => x.ev === 'ride:driver-location:updated').length, 0);
        });
        test('only the ride\'s own people can join its room: another passenger, an unassigned driver, a made-up id and a food rider are all refused alike', async () => {
            const w = S.drivers[S.winner]; const id = S.rides.main;
            const loser = S.drivers[S.others[1]]; // did not win and is not on any ride
            S.admins.taxiSock = await connect(S.admins.taxi);
            const rider = await FoodDeliveryPartner.create({ phone: '9877000999', name: 'Food Rider', status: 'approved', isOnline: true });
            const foodSock = await connect(signAccessToken({ userId: String(rider._id), role: 'DELIVERY_PARTNER' }));
            for (const s of [S.passengers.A.sock, w.sock, S.admins.taxiSock]) assert.equal((await ask(s, 'ride:join', { rideId: id })).ok, true);
            for (const s of [S.passengers.B.sock, loser.sock, foodSock]) assert.deepEqual(await ask(s, 'ride:join', { rideId: id }), { ok: false });
            assert.deepEqual(await ask(S.passengers.B.sock, 'ride:join', { rideId: '665f1f77bcf86cd799439011' }), { ok: false }, 'a ride that does not exist looks the same');
            await place(w, 3400);
            for (const s of [S.passengers.B.sock, loser.sock, foodSock]) assert.equal(s.log.filter((x) => x.ev === 'ride:driver-location:updated' && x.payload.rideId === id).length, 0);
        });
    });

    // ================================================================================================================ 7
    describe('7. the driver completes the trip; fare, payment and wallets reconcile (cash, online, wallet)', () => {
        S.done = [];
        test('7a cash: two completions at the same moment complete once; the agreed fare plus the waiting charge is charged; the books balance', async () => {
            const w = S.drivers[S.winner]; const id = S.rides.main; const p = S.passengers.A;
            await place(w, 5500);
            await step(w, id, { status: 'arrived' });
            const both = await Promise.all([rides('PATCH', `/${id}/status`, w.token, { status: 'completed' }), rides('PATCH', `/${id}/status`, w.token, { status: 'completed' })]);
            assert.deepEqual(both.map((r) => r.status), [200, 200], both.map((r) => r.text).join(' | '));
            const done = await settled(id);
            assert.equal(done.status, 'completed');
            assert.equal(done.statusHistory.filter((h) => h.to === 'completed').length, 1, 'completed once');
            assert.equal(done.waitingChargeAmount, 4, '5 minutes waiting, 3 free, Rs 2 a minute');
            assert.equal(done.fare, S.quote.total + 4, 'the fare agreed at booking plus the waiting charge; nothing the driver app says can change it');
            const fare = paise(done.fare); const commission = Math.round(fare * 0.1);
            assert.equal(done.paymentStatus, 'paid'); assert.equal(done.payment.paidVia, 'cash');
            assert.equal(done.settlement.commission, commission); assert.equal(done.settlement.earnings, fare - commission);
            assert.equal(await accountPaise('taxi_driver', w.id), -commission, 'the driver took the cash, so he owes the platform its commission');
            assert.equal(await accountPaise('taxi_platform'), commission);
            const rows = await LedgerEntry.countDocuments({ postingKey: `ride:${id}:settle` });
            await Promise.all([...Array(8)].map(() => money.settlement.settleRide(id)));
            await money.sweep();
            assert.equal(await LedgerEntry.countDocuments({ postingKey: `ride:${id}:settle` }), rows, 'settlement runs once however often it is asked');
            assert.ok(await everyPostingBalances() >= 1);
            assert.equal((await driverDoc(w)).isOnRide, false, 'the driver is free for the next ride');
            const view = await call('GET', '/taxi/drivers/wallet', { token: w.token });
            assert.equal(view.status, 200, view.text);
            assert.equal(view.body.data.wallet.balance, -commission / 100);
            // the position of a driver who finished is no longer forwarded to anyone
            const before = p.sock.log.filter((x) => x.ev === 'ride:driver-location:updated').length;
            await place(w, 100);
            assert.equal((await quietFor(p.sock, 'ride:driver-location:updated', () => true, 200)).length, before);
            S.done.push({ id, passenger: 'A', driver: S.winner, method: 'cash', fare: done.fare, commission });
        });

        test('7b online (Razorpay): nothing is paid before the gateway confirms; a declined payment leaves the ride unpaid; the paid ride pays the driver once', async () => {
            settings.cfg.dispatchMode = 'one_by_one';
            const p = S.passengers.B; const d = S.drivers[S.others[1]];
            const id = await driveRide(p, d, { over: { paymentMethod: 'Online' } });
            await new Promise((r) => setTimeout(r, 150));
            const unpaid = await ride(id);
            assert.equal(unpaid.status, 'completed'); assert.equal(unpaid.settledAt, null, 'completed but unpaid: not settled');
            assert.equal(await accountPaise('taxi_driver', d.id), 0, 'the driver is not paid before the passenger has');
            const fare = paise(unpaid.fare); const commission = Math.round(fare * 0.1);

            const order = await rides('POST', `/${id}/complete-payment/razorpay/order`, p.token, {});
            assert.equal(order.status, 200, order.text);
            const orderId = order.body.data.orderId;
            assert.equal(order.body.data.amount, fare, 'the order is for the SERVER fare');
            const verify = (sig, payId = 'pay_j1') => rides('POST', `/${id}/complete-payment/razorpay/verify`, p.token, { razorpay_order_id: orderId, razorpay_payment_id: payId, razorpay_signature: sig });
            assert.ok((await verify('forged-signature')).status >= 400, 'a forged signature');
            assert.ok((await verify(`sig:${orderId}:pay_j1`)).status >= 400, 'a valid signature for a payment the gateway never captured');
            const failed = await app.call('POST', '/taxi/payments/webhook', { raw: JSON.stringify({ event: 'payment.failed', payload: { payment: { entity: { id: 'pay_j1', order_id: orderId, amount: fare, status: 'failed', error_description: 'Declined by the bank' } } } }), headers: { 'x-razorpay-signature': 'good' } });
            assert.ok(failed.status < 500, failed.text);
            assert.equal((await ride(id)).paymentStatus, 'pending', 'a declined payment leaves the ride unpaid');
            assert.equal((await ride(id)).settledAt, null);
            assert.equal(await accountPaise('taxi_driver', d.id), 0, 'and the driver uncredited');

            gateway.capture(orderId, 'pay_j2', fare / 100); // the passenger retries and the bank accepts
            const ok = await verify(`sig:${orderId}:pay_j2`, 'pay_j2');
            assert.equal(ok.status, 200, ok.text); assert.equal(ok.body.data.paymentStatus, 'paid');
            const done = await settled(id);
            assert.equal(done.payment.paidVia, 'razorpay');
            assert.equal(await accountPaise('taxi_driver', d.id), fare - commission);
            assert.equal(await accountPaise('taxi_platform'), S.done[0].commission + commission);
            assert.equal(await accountPaise('taxi_gateway'), -fare);
            assert.equal(await accountPaise('taxi_collected'), 0);
            const again = await verify(`sig:${orderId}:pay_j2`, 'pay_j2');
            assert.equal(again.status, 200); assert.equal(again.body.data.duplicate, true);
            // webhook: a replay of the same capture changes nothing; a forged one and a wrong amount are refused
            const rowsBefore = await LedgerEntry.countDocuments();
            const event = { event: 'payment.captured', payload: { payment: { entity: { id: 'pay_j2', order_id: orderId, amount: fare, status: 'captured' } } } };
            for (let i = 0; i < 2; i += 1) assert.equal((await app.call('POST', '/taxi/payments/webhook', { raw: JSON.stringify(event), headers: { 'x-razorpay-signature': 'good' } })).status, 200);
            assert.ok((await app.call('POST', '/taxi/payments/webhook', { raw: JSON.stringify(event), headers: { 'x-razorpay-signature': 'tampered' } })).status >= 400);
            await app.call('POST', '/taxi/payments/webhook', { raw: JSON.stringify({ ...event, payload: { payment: { entity: { ...event.payload.payment.entity, amount: fare + 100 } } } }), headers: { 'x-razorpay-signature': 'good' } });
            assert.equal(await LedgerEntry.countDocuments(), rowsBefore, 'no webhook moved money twice');
            assert.equal(await TaxiPayment.countDocuments({ rideId: id, status: 'paid' }), 1);
            assert.equal(await accountPaise('taxi_driver', d.id), fare - commission);
            await everyPostingBalances();
            S.done.push({ id, passenger: 'B', driver: S.others[1], method: 'online', fare: done.fare, commission });
        });

        test('7c wallet: the passenger tops up through the gateway, pays from the wallet (three submits at once debit it once), and both wallets agree', async () => {
            const p = S.passengers.A; const d = S.drivers[S.others[0]];
            const top = await call('POST', '/taxi/users/wallet/razorpay/order', { token: p.token, body: { amount: 500 } });
            assert.equal(top.status, 200, top.text);
            gateway.capture(top.body.data.orderId, 'pay_top1', 500);
            const topOk = await call('POST', '/taxi/users/wallet/razorpay/verify', { token: p.token, body: { razorpay_order_id: top.body.data.orderId, razorpay_payment_id: 'pay_top1', razorpay_signature: `sig:${top.body.data.orderId}:pay_top1` } });
            assert.equal(topOk.status, 200, topOk.text);
            assert.equal(await getBalance(p.id), 500);
            const id = await driveRide(p, d, { over: { paymentMethod: 'wallet' } });
            const rs = await Promise.all([...Array(3)].map(() => rides('POST', `/${id}/complete-payment/wallet`, p.token, {})));
            // the wallet ride is paid by itself when it completes, so a manual pay is either the one that did it (200) or refused as already paid (409), never a second charge
            assert.ok(rs.every((r) => r.status === 200 || r.status === 409), rs.map((r) => r.text).join(' | '));
            const done = await settled(id);
            const fare = paise(done.fare); const commission = Math.round(fare * 0.1);
            assert.equal(done.payment.paidVia, 'wallet');
            assert.equal(await getBalance(p.id), r2(500 - done.fare), 'the passenger was charged the fare exactly once');
            assert.equal(await accountPaise('taxi_driver', d.id), fare - commission, 'and the driver was paid his share once');
            assert.equal(await TaxiPayment.countDocuments({ rideId: id, status: 'paid' }), 1);
            const mine = await call('GET', '/taxi/drivers/wallet', { token: d.token });
            assert.equal(mine.body.data.wallet.balance, (fare - commission) / 100);
            await everyPostingBalances();
            S.done.push({ id, passenger: 'A', driver: S.others[0], method: 'wallet', fare: done.fare, commission });
        });
    });

    // ================================================================================================================ 8
    describe('8. the admin sees the right ride, customer, driver and money', () => {
        const sumCommission = () => S.done.reduce((n, d) => n + d.commission, 0);
        const sumFare = () => S.done.reduce((n, d) => n + paise(d.fare), 0);

        test('8a the ride: timeline from the status history, fare lines from the frozen snapshot, driver and passenger, no PIN and no commission internals', async () => {
            const w = S.drivers[S.winner]; const id = S.rides.main;
            const out = await adm('GET', `/ride-requests/${id}`, S.admins.taxi);
            assert.equal(out.status, 200, out.text);
            const d = out.body.data;
            const steps = d.statusHistory.map((h) => h.to);
            assert.equal(d.statusHistory[0].from, ''); assert.equal(steps[0], 'searching');
            for (const state of ['accepted', 'completed']) assert.ok(steps.includes(state), `timeline has ${state}: ${steps.join(' > ')}`);
            assert.ok(steps.indexOf('accepted') < steps.indexOf('completed'));
            assert.equal(d.statusHistory.at(-1).to, 'completed');
            assert.equal(d.pricingSnapshot.agreed_fare, S.quote.total, 'the fare agreed at booking is kept apart from what was finally charged');
            assert.equal(d.fare, S.quote.total + 4); assert.equal(d.waitingChargeAmount, 4);
            assert.equal(d.user.name, 'Asha Rider'); assert.equal(d.driver.vehicleNumber, w.number);
            assert.ok(!/"otp"\s*:/.test(out.text), 'no PIN for an admin'); assert.ok(!out.text.includes('admin_commis'), 'no commission internals');
            const trips = (await adm('GET', '/trips?limit=50', S.admins.taxi)).body.data;
            const byStatus = (st) => trips.results.filter((r) => r.status === st).length;
            assert.equal(trips.results.length, 5); assert.equal(byStatus('completed'), 3); assert.equal(byStatus('cancelled'), 2);
            for (const done of S.done) assert.ok(trips.results.some((r) => r.id === done.id), `${done.method} ride is listed`);
        });

        test('8b the numbers: dashboard, today and overall earnings, admin earnings and the finance overview all equal what the ledger says', async () => {
            const commission = sumCommission(); const gross = sumFare();
            assert.equal(await accountPaise('taxi_platform'), commission, 'the platform ledger holds exactly the commissions');
            const dash = (await adm('GET', '/dashboard/data', S.admins.taxi)).body.data;
            assert.equal(dash.todayTrips.total, 5); assert.equal(dash.todayTrips.completed, 3); assert.equal(dash.todayTrips.cancelled, 2);
            assert.equal(dash.totalDrivers.total, 8); assert.equal(dash.totalDrivers.approved, 6); assert.equal(dash.totalDrivers.pending, 1); assert.equal(dash.totalDrivers.suspended, 1);
            assert.equal(dash.passengers.total, 3);
            const today = (await adm('GET', '/dashboard/today-earnings', S.admins.taxi)).body.data;
            assert.equal(today.trips, 3); assert.equal(today.total, gross / 100); assert.equal(today.admin_commission, commission / 100);
            assert.equal(today.driver_earnings, (gross - commission) / 100);
            assert.equal(today.by_cash, S.done[0].fare, 'cash collected by the driver'); assert.equal(today.by_wallet, S.done[2].fare); assert.equal(today.by_card, S.done[1].fare);
            const earn = (await adm('GET', '/dashboard/admin-earnings', S.admins.taxi)).body.data.summary;
            assert.equal(earn.totalTrips, 3); assert.equal(earn.grossFare, gross / 100); assert.equal(earn.adminCommission, commission / 100);
            assert.equal(earn.driverEarnings, (gross - commission) / 100);
            assert.equal(earn.cashCollected, paise(S.done[0].fare) / 100, 'cash taken by the driver');
            assert.equal(earn.onlineCollected, (paise(S.done[1].fare) + paise(S.done[2].fare)) / 100, 'online and wallet payments');
            const ov = (await adm('GET', '/finance/overview', S.admins.taxi)).body.data;
            assert.equal(ov.summary.platformNet, commission / 100); assert.equal(ov.summary.grossFare, gross / 100);
            assert.equal(ov.daily.reduce((n, r) => n + r.trips, 0), 3);
            await everyPostingBalances();
        });

        test('8c the people: the driver wallet history and the negative-balance list; the passenger record with its taxi summary and ride list', async () => {
            const w = S.drivers[S.winner]; const A = S.passengers.A;
            const hist = (await adm('GET', `/wallet/drivers/${w.id}/history`, S.admins.taxi)).body.data;
            assert.equal(hist.balance, -S.done[0].commission / 100);
            assert.ok(hist.results.some((r) => r.entryType === 'commission_deduction' && r.rideId === S.rides.main), 'the cash ride commission is in his history');
            const neg = (await adm('GET', '/wallet/drivers/negative-balance', S.admins.taxi)).body.data;
            const row = neg.results.find((r) => r.id === w.id);
            assert.ok(row, 'the driver who owes the platform is listed'); assert.equal(row.outstanding, S.done[0].commission / 100);
            const user = (await adm('GET', `/users/${A.id}`, S.admins.taxi)).body.data;
            assert.deepEqual({ total: user.taxi.total, completed: user.taxi.completed, cancelled: user.taxi.cancelled, ongoing: user.taxi.ongoing }, { total: 3, completed: 2, cancelled: 1, ongoing: 0 }, 'the passenger page counts her rides');
            assert.equal(user.wallet_balance, r2(500 - S.done[2].fare));
            const reqs = (await adm('GET', `/users/${A.id}/requests`, S.admins.taxi)).body.data.results;
            assert.equal(reqs.length, 3); assert.equal(reqs.filter((r) => r.is_completed).length, 2); assert.equal(reqs.filter((r) => r.is_cancelled).length, 1);
            const driver = (await adm('GET', `/drivers/${w.id}`, S.admins.taxi)).body.data;
            assert.equal(driver.vehicle_number, w.number); assert.equal(driver.isOnRide, false);
        });
    });

    // ================================================================================================================ 9
    describe('9. customer and driver histories show the final result', () => {
        test('the passenger sees her own rides and their final state; another passenger sees none of them', async () => {
            const A = S.passengers.A; const B = S.passengers.B;
            const mine = (await rides('GET', '?limit=20', A.token)).body.data.results;
            assert.equal(mine.length, 3); assert.equal(mine.filter((r) => r.status === 'completed').length, 2); assert.equal(mine.filter((r) => r.status === 'cancelled').length, 1);
            const main = mine.find((r) => r.id === S.rides.main);
            assert.equal(main.fare, S.quote.total + 4); assert.equal(main.paymentStatus, 'paid'); assert.equal(main.liveStatus, 'completed');
            const one = (await rides('GET', `/${S.rides.main}`, A.token)).body.data;
            assert.equal(one.status, 'completed'); assert.ok(one.driver.name);
            const bs = (await rides('GET', '?limit=20', B.token)).body.data.results;
            assert.equal(bs.length, 1); assert.equal(bs[0].id, S.done[1].id); assert.ok(!bs.some((r) => r.id === S.rides.main));
        });
        test('each driver sees only the rides he drove, and his earnings screen matches the ledger', async () => {
            const w = S.drivers[S.winner];
            const hers = (await rides('GET', '?limit=20', w.token)).body.data.results;
            assert.equal(hers.length, 1); assert.equal(hers[0].id, S.rides.main); assert.equal(hers[0].status, 'completed');
            const view = (await call('GET', '/taxi/drivers/wallet', { token: w.token })).body.data;
            assert.equal(view.wallet.balance, -S.done[0].commission / 100);
            assert.ok(view.transactions.some((t) => t.type === 'commission_deduction'));
            const y = S.drivers[S.others[1]];
            const online = (await call('GET', '/taxi/drivers/wallet', { token: y.token })).body.data;
            assert.equal(online.wallet.balance, (paise(S.done[1].fare) - S.done[1].commission) / 100, 'earnings of the online ride');
            assert.ok(!(await rides('GET', '?limit=20', y.token)).body.data.results.some((r) => r.id === S.rides.main));
        });
    });

    // ================================================================================================================ 10
    describe('10. cancellation, rejection, timeout and no driver available', () => {
        test('10a the passenger cancels inside the free window: no fee, the driver is free again', async () => {
            settings.cfg.dispatchMode = 'one_by_one';
            const C = S.passengers.C; const x = S.drivers[S.others[0]];
            await nearest(x);
            const r = await book(C);
            assert.equal((await rides('POST', `/${r.id}/accept`, x.token)).status, 200);
            const rows = await LedgerEntry.countDocuments();
            const c = await rides('PATCH', `/${r.id}/cancel`, C.token, { reason: 'wrong pickup point' });
            assert.equal(c.status, 200, c.text);
            const after = await ride(r.id);
            assert.equal(after.status, 'cancelled'); assert.equal(after.cancellation_charge || 0, 0);
            assert.equal(await TaxiCancellationDue.countDocuments({ rideId: r.id }), 0);
            assert.equal((await driverDoc(x)).isOnRide, false);
            assert.equal(await LedgerEntry.countDocuments(), rows, 'no money moved');
        });

        test('10b the passenger cancels after the free window: the fee is paid to the driver and added once to her next ride, then recovered', async () => {
            const C = S.passengers.C; const x = S.drivers[S.others[0]]; const y = S.drivers[S.others[1]];
            await nearest(x);
            const r = await book(C);
            assert.equal((await rides('POST', `/${r.id}/accept`, x.token)).status, 200);
            clock.advance(5 * MIN);
            const before = await accountPaise('taxi_driver', x.id);
            const c = await rides('PATCH', `/${r.id}/cancel`, C.token, { reason: 'changed my mind' });
            assert.equal(c.status, 200, c.text);
            assert.equal((await ride(r.id)).cancellation_charge, 20);
            await until(async () => TaxiMoneyTask.findOne({ kind: 'cancel_fee_to_driver', status: 'done' }));
            assert.equal(await accountPaise('taxi_driver', x.id), before + 2000, 'the driver is paid the fee by the platform at once');
            assert.equal((await TaxiCancellationDue.findOne({ rideId: r.id })).amount, 20);
            // the next ride of this passenger carries the fee once, and the platform is made whole from it
            const yBefore = await accountPaise('taxi_driver', y.id);
            const next = await driveRide(C, y);
            const done = await settled(next);
            assert.equal(done.recovered_cancellation_due, 20); assert.equal(done.settlement.recovered, 2000);
            assert.equal(done.fare, S.quote.total + 20, 'the fare of the next ride includes the old fee exactly once');
            assert.equal((await TaxiCancellationDue.findOne({ rideId: r.id })).status, 'recovered');
            const fare = paise(done.fare);
            assert.equal(await accountPaise('taxi_driver', y.id), yBefore - (Math.round((fare - 2000) * 0.1) + 2000), 'cash ride: the driver hands over his commission and the recovered fee');
            const again = await driveRide(C, y);
            assert.equal((await settled(again)).recovered_cancellation_due || 0, 0, 'and it is never charged a second time');
            await everyPostingBalances();
        });

        test('10c a driver who cancels an accepted ride is charged and the passenger is credited once; the ride goes back to the other drivers; an admin reassignment charges nobody', async () => {
            const A = S.passengers.A; const z = S.drivers.far; const refundOf = async (id) => (await walletBalance(id));
            await nearest(z);
            const refundBefore = await refundOf(A.id);
            const r = await book(A);
            assert.equal((await rides('POST', `/${r.id}/accept`, z.token)).status, 200);
            const c = await rides('PATCH', `/${r.id}/cancel`, z.token, { reason: 'flat tyre' });
            assert.equal(c.status, 200, c.text);
            await waitFor(A.sock, 'rideSearchUpdate', (x) => x.rideId === r.id && x.phase === 'reopened');
            const reopened = await ride(r.id);
            assert.equal(reopened.status, 'searching'); assert.equal(reopened.driverId, null);
            await until(async () => TaxiMoneyTask.findOne({ kind: 'driver_cancel_fee', status: 'done' }));
            assert.equal(await accountPaise('taxi_driver', z.id), -1500, 'the driver pays the rule\'s Rs 15');
            assert.equal(await refundOf(A.id), refundBefore + 15, 'and the passenger is credited it, once');
            // someone else takes it; the admin reassigns it (no one is charged), then cancels it with a reason
            const next = S.drivers[S.winner];
            await place(next, 200);
            await place(z, 6000); // keep the driver who cancelled out of reach
            await engine.dispatch.sweep();
            await waitFor(next.sock, 'rideRequest', (x) => x.rideId === r.id).catch(() => null);
            const accepted = await rides('POST', `/${r.id}/accept`, next.token);
            if (accepted.status === 200) {
                const re = await adm('POST', `/ride-requests/${r.id}/reassign`, S.admins.taxi, { reason: 'Driver unreachable on the phone', confirm: true });
                assert.equal(re.status, 200, re.text);
                assert.equal((await driverDoc(next)).isOnRide, false, 'the first driver is released');
                assert.equal(await TaxiMoneyTask.countDocuments({ kind: 'driver_cancel_fee' }), 1, 'an admin reassignment charges nobody');
            }
            const x = await adm('POST', `/ride-requests/${r.id}/cancel`, S.admins.taxi, { reason: 'Passenger asked support to stop', confirm: true });
            assert.equal(x.status, 200, x.text);
            assert.equal((await ride(r.id)).cancelled_by, 'admin');
            assert.equal(await refundOf(A.id), refundBefore + 15, 'still one credit');
            await everyPostingBalances();
        });

        test('10d a driver who rejects passes the ride on; an offer nobody answers expires on the clock and moves to the next driver', async () => {
            settings.cfg.dispatchMode = 'one_by_one';
            const B = S.passengers.B; const x = S.drivers[S.others[0]];
            await nearest(x);
            const r = await book(B);
            const first = await waitFor(x.sock, 'rideRequest', (e) => e.rideId === r.id);
            assert.ok(first.expiresAt);
            assert.equal((await ask(x.sock, 'rejectRide', { rideId: r.id })).ok, true);
            assert.equal((await TaxiRideOffer.findOne({ rideId: r.id, driverId: x.id }).lean()).status, 'rejected', 'his offer is marked rejected');
            const nextKey = await until(async () => { const o = await TaxiRideOffer.findOne({ rideId: r.id, status: 'offered' }).lean(); return o && String(o.driverId); });
            assert.notEqual(nextKey, x.id, 'the next driver is asked');
            clock.advance(11 * SEC); // the accept window is 10 seconds
            await engine.dispatch.sweep();
            const offers = await TaxiRideOffer.find({ rideId: r.id }).lean();
            assert.ok(offers.some((o) => o.status === 'expired'), `an unanswered offer expires: ${offers.map((o) => o.status).join()}`);
            assert.ok(offers.some((o) => o.status === 'offered' && String(o.driverId) !== nextKey), 'and the next driver is asked');
            assert.equal((await ride(r.id)).status, 'searching');
            const c = await rides('PATCH', `/${r.id}/cancel`, B.token, { reason: 'tired of waiting' });
            assert.equal(c.status, 200, c.text);
        });

        test('10e no driver available: the search ends on the clock, the ride is cancelled with that reason and the passenger is told', async () => {
            const A = S.passengers.A;
            const sedans = ['d1', 'd2', 'd3', 'far'].map((k) => S.drivers[k]);
            for (const d of sedans) assert.equal((await call('PATCH', '/taxi/drivers/offline', { token: d.token })).status, 200);
            const r = await book(A);
            await waitFor(A.sock, 'rideSearchUpdate', (x) => x.rideId === r.id);
            assert.equal((await ride(r.id)).status, 'searching');
            clock.advance(301 * SEC); // the search lasts at most 300 seconds
            await engine.dispatch.sweep();
            const after = await ride(r.id);
            assert.equal(after.status, 'cancelled'); assert.equal(after.cancellation_reason, 'no_driver_available');
            assert.equal(await TaxiCancellationDue.countDocuments({ rideId: r.id }), 0, 'the passenger owes nothing for a ride nobody took');
            const told = await waitFor(A.sock, 'rideCancelled', (x) => x.rideId === r.id);
            assert.match(String(told.reason), /no_driver|driver/i);
            for (const [i, d] of sedans.entries()) await goOnline(d, 300 + i * 100); // the drivers come back
        });
    });

    // ================================================================================================================ edge: offline recovery
    describe('edge case: the driver loses the network in the middle of a ride', () => {
        test('the ride keeps going, the passenger is told the connection is stale, and the reconnecting driver gets the ride state back', async () => {
            settings.cfg.dispatchMode = 'one_by_one';
            const A = S.passengers.A; const d = S.drivers[S.others[0]];
            await nearest(d);
            const r = await book(A);
            assert.equal((await rides('POST', `/${r.id}/accept`, d.token)).status, 200);
            await place(d, 40);
            await step(d, r.id, { status: 'arriving' });
            await step(d, r.id, { status: 'started', otp: (await ride(r.id)).otp });
            assert.equal((await ask(A.sock, 'ride:join', { rideId: r.id })).ok, true);

            d.sock.disconnect(); // the phone loses signal
            await until(() => realtime.presence.get(d.id)?.sockets === 0);
            clock.advance(61 * SEC); // past the 60 s grace
            const sweep = await realtime.sweepPresence();
            assert.deepEqual(sweep, { offline: 0, flagged: 1 }, 'a driver on a ride is not taken offline; the connection is flagged');
            await waitFor(A.sock, 'ride:driver-connection', (x) => x.rideId === r.id && x.connected === false);
            assert.equal((await driverDoc(d)).isOnline, true); assert.equal((await ride(r.id)).status, 'ongoing', 'the ride goes on');

            d.sock = await connect(d.token); // the signal is back
            await waitFor(A.sock, 'ride:driver-connection', (x) => x.rideId === r.id && x.connected === true);
            const state = await waitFor(d.sock, 'ride:state', (x) => (x.rideId || x.id) === r.id);
            assert.equal(state.liveStatus, 'started', 'the driver\'s screen catches up from the server');
            assert.ok(!/"otp"\s*:/.test(JSON.stringify(state)), 'and the catch-up carries no PIN');
            await place(d, 5500);
            await step(d, r.id, { status: 'arrived' });
            await step(d, r.id, { status: 'completed' });
            const done = await settled(r.id);
            assert.equal(done.paymentStatus, 'paid');
            assert.equal(await ride(r.id).then((x) => x.statusHistory.filter((h) => h.to === 'completed').length), 1);
        });
    });

    // ================================================================================================================ 11
    describe('11. nobody can reach what is not theirs', () => {
        test('another passenger cannot read or cancel my ride (404, no hint that it exists); another driver cannot touch it (403)', async () => {
            settings.cfg.dispatchMode = 'one_by_one';
            const A = S.passengers.A; const B = S.passengers.B; const x = S.drivers[S.others[0]]; const y = S.drivers[S.others[1]];
            await nearest(x);
            const r = await book(A);
            assert.equal((await rides('POST', `/${r.id}/accept`, x.token)).status, 200);
            const peek = await rides('GET', `/${r.id}`, B.token);
            const ghost = await rides('GET', '/665f1f77bcf86cd799439011', B.token);
            assert.equal(peek.status, 404); assert.equal(ghost.status, 404); assert.equal(peek.body.message, ghost.body.message, 'a stranger cannot tell a real ride from a made-up one');
            assert.ok([403, 404].includes((await rides('PATCH', `/${r.id}/cancel`, B.token, { reason: 'x' })).status));
            assert.equal((await rides('PATCH', `/${r.id}/status`, y.token, { status: 'arriving' })).status, 403, 'a driver who is not assigned');
            assert.equal((await rides('GET', `/${r.id}`, y.token)).status, 403);
            assert.equal((await rides('POST', `/${r.id}/accept`, y.token)).status >= 400, true);
            assert.equal((await ride(r.id)).status, 'accepted', 'nothing changed');
            assert.equal((await rides('PATCH', `/${r.id}/cancel`, A.token, { reason: 'test over' })).status, 200);
        });

        test('passenger and driver tokens cannot use admin routes; a food admin cannot use taxi admin routes and a taxi admin cannot use food admin routes; no token is 401', async () => {
            const A = S.passengers.A; const d = S.drivers.d1;
            for (const path of ['/trips', '/dashboard/data', '/wallet/drivers/negative-balance', '/users', '/drivers', '/finance/overview']) {
                assert.equal((await adm('GET', path, null)).status, 401, `${path} without a token`);
                assert.ok([401, 403].includes((await adm('GET', path, A.token)).status), `${path} with a passenger token`);
                assert.ok([401, 403].includes((await adm('GET', path, d.token)).status), `${path} with a driver token`);
                assert.equal((await adm('GET', path, S.admins.food)).status, 403, `${path} with a food admin`);
            }
            assert.equal((await adm('POST', '/types/set-prices', A.token, {})).status >= 401, true);
            assert.equal((await call('GET', '/food/admin/orders', { token: S.admins.taxi })).status, 403);
            assert.equal((await call('GET', '/food/admin/restaurants', { token: S.admins.taxi })).status, 403);
            assert.equal((await call('GET', '/food/admin/orders', { token: S.admins.pricing })).status, 403);
        });

        test('a suspended driver and a deactivated passenger are refused on HTTP and on sockets; money screens belong to their owner', async () => {
            const susp = S.drivers.susp; const C = S.passengers.C;
            assert.equal((await call('GET', '/taxi/drivers/wallet', { token: susp.token })).status, 403, 'suspended driver over HTTP');
            assert.match((await connect(susp.token, { expectFail: true })).message, /forbidden/, 'and over a socket');
            const off = await adm('PATCH', `/users/${C.id}`, S.admins.taxi, { active: false, reason: 'Abusive language' });
            assert.equal(off.status, 200, off.text);
            assert.equal((await call('GET', '/taxi/users/me', { token: C.token })).status, 401, 'deactivated passenger over HTTP');
            assert.equal((await call('GET', '/food/user/profile', { token: C.token })).status, 401, 'one account: food refuses too');
            assert.equal((await rides('POST', '', C.token, { pickup: PICKUP, drop: DROP, vehicleTypeId: S.sedan })).status, 401);
            assert.match((await connect(C.token, { expectFail: true })).message, /unauthorized/, 'and over a socket');
            assert.equal((await adm('PATCH', `/users/${C.id}/status`, S.admins.taxi, { active: true })).status, 200);
            // wallets: a passenger cannot open a driver's wallet, a driver cannot open a passenger's, and no driver reaches the admin wallet history of another
            const d1 = S.drivers.d1; const d2 = S.drivers.d2; const A = S.passengers.A;
            assert.equal((await call('GET', '/taxi/drivers/wallet', { token: A.token })).status, 403);
            assert.equal((await call('GET', '/taxi/users/wallet', { token: d1.token })).status, 403);
            assert.ok([401, 403].includes((await adm('GET', `/wallet/drivers/${d2.id}/history`, d1.token)).status));
            assert.ok([401, 403].includes((await call('GET', '/taxi/drivers/wallet/withdrawals', { token: A.token })).status));
            // a driver's wallet screen shows his own money only: two drivers, two different balances
            const w1 = (await call('GET', '/taxi/drivers/wallet', { token: S.drivers[S.winner].token })).body.data.wallet.balance;
            const w2 = (await call('GET', '/taxi/drivers/wallet', { token: S.drivers[S.others[1]].token })).body.data.wallet.balance;
            assert.notEqual(w1, w2);
        });
    });

    // ================================================================================================================ 12
    describe('12. Food keeps working beside Taxi (same app, same registry)', () => {
        // Services and Grocery are not built in Backend-v2 yet: nothing to run for them. NOT APPLICABLE, not "passed".
        test('a taxi passenger is also a food customer (one account); public food routes and the food admin answer; a food rider\'s resync still answers once', async () => {
            const A = S.passengers.A;
            assert.equal((await call('GET', '/food/user/profile', { token: A.token })).status, 200, 'the taxi sign-in works in food');
            assert.equal((await call('GET', '/food/restaurant/categories/public')).status, 200);
            assert.equal((await call('GET', '/food/zones/detect?lat=22.72&lng=75.86')).status, 200);
            assert.equal((await call('GET', '/food/admin/orders', { token: S.admins.owner })).status, 200);
            assert.equal((await call('GET', '/food/admin/orders', { token: S.admins.food })).status, 200);
            const rider = await FoodDeliveryPartner.create({ phone: '9877000111', name: 'Food Rider Two', status: 'approved', isOnline: true });
            const sock = await connect(signAccessToken({ userId: String(rider._id), role: 'DELIVERY_PARTNER' }));
            const before = sock.log.filter((x) => x.ev === 'resync_complete').length;
            const ack = await ask(sock, 'resync');
            assert.deepEqual(ack, { ok: true, offers: 0 });
            await until(() => sock.log.filter((x) => x.ev === 'resync_complete').length > before);
            assert.equal((await quietFor(sock, 'resync_complete', () => true, 250)).length, before + 1, 'exactly one resync_complete: taxi\'s handler does not answer a food rider');
            assert.equal(sock.log.filter((x) => x.ev === 'rideRequest' || x.ev === 'ride:state').length, 0, 'and no taxi frames reach a food rider');
            assert.ok(await LedgerEntry.countDocuments() > 0);
        });
    });

    // ================================================================================================================ 13 (last: it adds a ride to the passenger's history, which the earlier history checks count)
    describe('13. the passenger sets her own price before booking', () => {
        test('"set a price that works for you": the quote carries the allowed range, the booking keeps the price the passenger chose, and a price outside the range is refused', async () => {
            const p = S.passengers.A;
            const q = await rides('POST', '/quote', p.token, { pickup: PICKUP, drop: DROP, vehicleTypeIds: [S.sedan], transport_type: 'taxi' });
            const sedan = q.body.data.quotes.find((x) => x.vehicleTypeId === S.sedan);
            const range = sedan.priceRange;
            assert.ok(range && range.min < range.suggested && range.suggested === sedan.payable && range.max > range.suggested && range.step >= 1, q.text);
            const tooLow = await rides('POST', '', p.token, { pickup: PICKUP, drop: DROP, vehicleTypeId: S.sedan, paymentMethod: 'Cash', pickupAddress: 'Vijay Nagar', dropAddress: 'Palasia', offeredFare: 10 });
            assert.equal(tooLow.status, 400, tooLow.text);
            const tooHigh = await rides('POST', '', p.token, { pickup: PICKUP, drop: DROP, vehicleTypeId: S.sedan, paymentMethod: 'Cash', pickupAddress: 'Vijay Nagar', dropAddress: 'Palasia', offeredFare: range.max + 1 });
            assert.equal(tooHigh.status, 400, tooHigh.text);
            const ok = await rides('POST', '', p.token, { pickup: PICKUP, drop: DROP, vehicleTypeId: S.sedan, paymentMethod: 'Cash', pickupAddress: 'Vijay Nagar', dropAddress: 'Palasia', offeredFare: range.min });
            assert.equal(ok.status, 201, ok.text);
            const view = ok.body.data.ride;
            assert.equal(r2(view.fare), r2(range.min)); assert.equal(r2(view.fareOffer), r2(range.min - range.suggested));
            assert.equal(r2((await ride(view.id || view._id)).fareSnapshot.agreed_fare), r2(range.min), 'what the ride is finally charged starts from the chosen price');
            const c = await rides('PATCH', `/${view.id || view._id}/cancel`, p.token, { reason: 'test' });
            assert.equal(c.status, 200, c.text);
        });
    });

});
