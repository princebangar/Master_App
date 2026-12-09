// THE FOOD JOURNEY, END TO END, THROUGH THE PUBLIC HTTP API ONLY.
//
// One app, one in-memory replica set, steps run in order and share state (S). The only things created straight in the
// database are the super admin account (the bootstrap `npm run seed:admin` does) and the fake payment gateway.
// Everything else (zones, fees, restaurants, riders, menu, offers, orders, money) is made by calling the same routes the
// apps call, including the customer: OTP sign-in creates the account, wallet top-up goes through the gateway fake.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { startTestDb } from './helpers/testDb.js';
import { makeGateway, multipart, PNG, JPG, PDF } from './helpers/partnerHarness.js';
import { createApp } from '../apps/api/app.js';
import { modules } from '../src/registry.js';
import { createFoodModule } from '../src/verticals/food/food.module.js';
import { createOtpService } from '../src/core/otp/otp.js';
import { config } from '../src/platform/config/env.js';
import { AdminAccount } from '../src/core/identity/admin.model.js';
import { hashPassword } from '../src/core/identity/password.js';
import { LedgerEntry } from '../src/core/ledger/ledger.js';
import { AuditLog } from '../src/core/audit/audit.js';
import { FoodOrder } from '../src/engines/commerce/orders/order.model.js';
import { FoodOffer } from '../src/verticals/food/domains/offers/offers.models.js';
import { Wallet, getBalancePaise } from '../src/core/wallet/wallet.js';
import { PayoutRequest } from '../src/core/wallet/payout.js';
import { FoodDeliveryPartner } from '../src/verticals/food/domains/delivery/deliveryPartner.model.js';
import { FoodRestaurant } from '../src/verticals/food/domains/restaurants/restaurant.model.js';
import { settings } from '../src/core/settings/resolver.js';
import { mapSettings } from '../src/core/settings/mapSettings.js';

const sq = (a, b, c, d) => [{ latitude: a, longitude: c }, { latitude: a, longitude: d }, { latitude: b, longitude: d }, { latitude: b, longitude: c }];
const ADMIN_EMAIL = 'root@superapp.test';
const ADMIN_PASSWORD = 'Passw0rd!x';
const OWNER_PHONE = '9811111111';
const RIDER_PHONES = ['9877000001', '9877000002'];
const CUSTOMER_PHONE = '9400000001';
const r2 = (n) => Math.round(Number(n) * 100) / 100;
const paise = (n) => Math.round(Number(n) * 100);

describe('FOOD JOURNEY: admin sets up -> restaurant -> rider -> customer orders -> delivery -> money -> reports (public HTTP API only)', () => {
    let db; let server; let root; let gw; let clockSkewMs = 0;
    const sent = [];
    const S = { rider: [{}, {}], orders: {} }; // shared state between steps

    before(async () => {
        db = await startTestDb();
        gw = makeGateway();
        const refundOk = gw.refund; // the shared fake does not remember refunds; this journey needs to see them
        gw.refund = async (paymentId, rupees, ...rest) => { gw.refunds.push({ paymentId, rupees }); return refundOk(paymentId, rupees, ...rest); };
        const otp = createOtpService({ sender: { send: async (m) => { sent.push(m); } }, config, cooldownMs: 0, maxPerHour: 1000 });
        const mods = modules.map((m) => (m.name === 'food'
            ? createFoodModule({ gateway: gw, otp, now: () => new Date(Date.now() + clockSkewMs), admin: { auth: { mailer: { send: async () => ({ sent: true }) } } } })
            : m));
        server = http.createServer(createApp({ modules: mods, healthCheck: async () => ({ status: 'UP' }), rateLimit: false }));
        await new Promise((r) => server.listen(0, r));
        root = `http://127.0.0.1:${server.address().port}/api/v1`;
        // the one thing the database is seeded with: the super admin (what scripts/seedAdmin.js does)
        await AdminAccount.create({ name: 'Root', email: ADMIN_EMAIL, adminLevel: 'platform_superadmin', role: 'Superadmin', permissions: [], passwordHash: await hashPassword(ADMIN_PASSWORD) });
        settings.invalidateCache(); mapSettings.invalidateCache();
    }, { timeout: 240000 });
    after(async () => { await new Promise((r) => server?.close(r)); await db?.stop(); });

    // ------------------------------------------------------------------------------------------------ http helpers
    const call = async (method, path, { body, token, mp, headers = {} } = {}) => {
        const h = { ...headers };
        if (token) h.authorization = `Bearer ${token}`;
        let payload;
        if (mp) { h['content-type'] = mp.contentType; payload = mp.body; } else if (body !== undefined) { h['content-type'] = 'application/json'; payload = JSON.stringify(body); }
        const res = await fetch(`${root}${path}`, { method, headers: h, body: payload });
        const text = await res.text();
        let json = null;
        try { json = JSON.parse(text); } catch { /* not json */ }
        return { status: res.status, headers: res.headers, body: json, data: json?.data, text };
    };
    /** Assert a status and hand the response back; a failure prints the server's answer. */
    const expect = (res, status, what = '') => { assert.equal(res.status, status, `${what} -> ${res.status} ${res.text.slice(0, 400)}`); return res; };
    const ADM = (m, p, body, o = {}) => call(m, `/food/admin${p}`, { body, token: S.adminToken, ...o });
    const REST = (m, p, o = {}) => call(m, `/food/restaurant${p}`, { token: S.ownerToken, ...o });
    const RIDER = (i) => (m, p, o = {}) => call(m, `/food/delivery${p}`, { token: S.rider[i].token, ...o });
    const CUST = (m, p, o = {}) => call(m, `/food${p}`, { token: S.custToken, ...o });
    const lastCode = () => sent.at(-1)?.code;
    const otpLogin = async (kind, phone) => {
        await call('POST', `/food/auth/${kind}/request-otp`, { body: { phone } });
        return call('POST', `/food/auth/${kind}/verify-otp`, { body: { phone, otp: lastCode() } });
    };
    const orderDoc = (id) => FoodOrder.findById(id).select('+deliveryOtp').lean();

    // =====================================================================================================================
    // STEP 1. Admin signs in and sets up the platform
    // =====================================================================================================================
    describe('1. admin signs in and sets up the platform', () => {
        test('1.1 login route gives tokens; /me answers', async () => {
            const bad = await call('POST', '/food/auth/admin/login', { body: { email: ADMIN_EMAIL, password: 'nope-nope-1' } });
            expect(bad, 401, 'wrong password');
            const r = expect(await call('POST', '/food/auth/admin/login', { body: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD } }), 200, 'login');
            assert.ok(r.data.accessToken && r.data.refreshToken);
            S.adminToken = r.data.accessToken;
            const me = expect(await call('GET', '/food/auth/me', { token: S.adminToken }), 200, 'me');
            assert.equal(me.data.user.email, ADMIN_EMAIL);
        });

        test('1.2 zone', async () => {
            const z = expect(await ADM('POST', '/zones', { name: 'Indore', coordinates: sq(22.6, 22.85, 75.7, 76.0) }), 201, 'zone');
            S.zoneId = z.data.zone.id;
            const hit = expect(await ADM('GET', '/zones/detect?lat=22.72&lng=75.86'), 200, 'detect');
            assert.equal(hit.data.zoneId, S.zoneId);
            const far = await ADM('GET', '/zones/detect?lat=28.6&lng=77.2');
            assert.equal(far.data.zoneId, null);
        });

        test('1.3 fee settings: platform fee + GST, free-delivery rule, COD limit; delivery pay table', async () => {
            expect(await ADM('PUT', '/fee-settings', { platformFee: 10, gstRate: 5, platformFeeGstRate: 18, codOrderLimit: 5000, freeDeliveryRule: { isEnabled: false, maxDistanceKm: 3, minOrderAmount: 300 } }), 200, 'fee-settings');
            const got = (await ADM('GET', '/fee-settings')).data.feeSettings;
            assert.equal(got.platformFee, 10);
            assert.equal(got.gstRate, 5);
            assert.equal(got.codOrderLimit, 5000);
            // distance bands: customer delivery fee and rider pay
            expect(await ADM('POST', '/delivery/commission-rules', { name: 'All distances', minDistance: 0, maxDistance: null, userDeliveryFee: 20, commissionPerKm: 0, basePayout: 15 }), 201, 'rule');
            assert.equal((await ADM('GET', '/delivery/commission-rules')).data.rules.length, 1);
        });

        test('1.4 business settings, platform service radius, restaurant-withdrawal setting', async () => {
            expect(await ADM('PATCH', '/business-settings', { companyName: 'Journey Foods', email: 'hello@journey.test', phone: { countryCode: '+91', number: '9000000000' }, address: '1 Palasia', state: 'MP', pincode: '452001' }), 200, 'business');
            const b = (await ADM('GET', '/business-settings')).data;
            assert.equal(b.companyName, 'Journey Foods');
            const pub = expect(await call('GET', '/food/admin/business-settings/public'), 200, 'public business');
            assert.equal(pub.data.companyName, 'Journey Foods');
            expect(await ADM('PUT', '/service-radius/settings', { maxRadiusKm: 12 }), 200, 'service radius');
            expect(await ADM('PUT', '/restaurant-withdrawal-setting', { minimumAmount: 100, isEnabled: true }), 200, 'withdrawal setting');
        });

        test('1.5 rider cash limit', async () => {
            expect(await ADM('PATCH', '/delivery-cash-limit', { deliveryCashLimit: 100000 }), 200, 'cash limit');
            assert.equal((await ADM('GET', '/delivery-cash-limit')).data.deliveryCashLimit, 100000);
        });

        test('1.6 platform coupon', async () => {
            const c = expect(await ADM('POST', '/deals', { couponCode: 'save20', discountType: 'flat-price', discountValue: 20, minOrderValue: 100, usageLimit: 50, perUserLimit: 1 }), 201, 'deal');
            S.couponId = c.data.offer.id;
            assert.equal(c.data.offer.couponCode, 'SAVE20');
        });

        test('1.7 cancellation policy: the admin reads the default (the shipped rule), rejects nonsense, sets a fee in rupees, and it is versioned and audited', async () => {
            const page = expect(await ADM('GET', '/order-cancellation'), 200, 'cancellation page').data;
            assert.equal(page.allowAfterAccept, true);
            assert.equal(page.policy.feeFlat, 0, 'no fee until an admin sets one');
            assert.equal(page.policy.restaurantCompensationPercent, 100, 'default: the food is kept while it is cooking');
            assert.equal(page.version, 0);
            assert.equal((await ADM('PUT', '/order-cancellation', { feePercent: 250 })).status, 400);
            assert.equal((await ADM('PUT', '/order-cancellation', { customerCancelStates: ['delivered'] })).status, 400);
            const saved = expect(await ADM('PUT', '/order-cancellation', { feeFlat: 10, restaurantCompensationPercent: 50, reason: 'journey' }), 200, 'set policy').data;
            assert.equal(saved.version, 1);
            assert.equal(saved.policy.feeFlat, 10);
            assert.equal(expect(await ADM('PUT', '/order-cancellation', { feeFlat: 0, restaurantCompensationPercent: 100 }), 200, 'restore').data.version, 2, 'put back to the default behaviour; the version only goes up');
            assert.ok(await AuditLog.findOne({ action: 'cancellation_policy.update', 'meta.toVersion': 2 }), 'both changes are in the audit log');
        });
    });

    // =====================================================================================================================
    // STEP 2. Restaurant owner registers through the partner API; admin approves; owner builds the menu
    // =====================================================================================================================
    describe('2. restaurant owner: register, get approved, menu, open, offer', () => {
        const form = (over = {}) => ({
            restaurantName: 'Spice Garden', pureVegRestaurant: 'false', ownerName: 'Ravi Kumar', ownerEmail: 'ravi@example.com', ownerPhone: OWNER_PHONE,
            primaryContactNumber: OWNER_PHONE, zoneId: '', addressLine1: '12 MG Road', area: 'Vijay Nagar', city: 'Indore', state: 'MP', pincode: '452010',
            latitude: '22.72', longitude: '75.86', cuisines: 'North Indian,Chinese', estimatedDeliveryTime: '30-35 mins', openingTime: '00:00', closingTime: '23:59',
            openDays: 'Monday,Tuesday,Wednesday,Thursday,Friday,Saturday,Sunday', panNumber: 'ABCDE1234F', nameOnPan: 'Ravi Kumar', gstRegistered: 'false',
            fssaiNumber: '12345678901234', fssaiExpiry: '2031-01-01', accountNumber: '123456789012', ifscCode: 'HDFC0001234', accountHolderName: 'Ravi Kumar', accountType: 'current',
            ...over,
        });

        test('2.1 OTP proves the phone; an unknown number is told to register; no proof, no sign-up', async () => {
            const noProof = await call('POST', '/food/restaurant/register', { mp: multipart(form(), [{ name: 'panImage', buffer: PNG }, { name: 'fssaiImage', buffer: JPG }]) });
            assert.equal(noProof.status, 403);
            const v = expect(await otpLogin('restaurant', OWNER_PHONE), 200, 'verify-otp');
            assert.equal(v.data.needsRegistration, true);
            assert.equal(v.data.accessToken, undefined);
        });

        test('2.2 documents are uploaded ahead (private for identity papers, public for photos), then the form is sent', async () => {
            const pan = expect(await call('POST', '/food/restaurant/upload-attachment', { mp: multipart({ folder: 'pan' }, [{ name: 'file', buffer: PNG }]) }), 201, 'upload pan');
            assert.match(pan.data.url, /files\/private\?key=private/);
            const photo = expect(await call('POST', '/food/restaurant/upload-attachment', { mp: multipart({ folder: 'profile' }, [{ name: 'file', buffer: PNG }]) }), 201, 'upload photo');
            assert.match(photo.data.url, /\/api\/v1\/files\/public\//);
            const r = expect(await call('POST', '/food/restaurant/register', { mp: multipart(form({ panImage: pan.data.url, profileImage: photo.data.url }), [{ name: 'fssaiImage', buffer: JPG }]) }), 201, 'register');
            assert.equal(r.data.status, 'pending');
        });

        test('2.3 a pending restaurant gets no tokens, is hidden from customers, and shows in the admin pending list', async () => {
            const login = expect(await otpLogin('restaurant', OWNER_PHONE), 200, 'pending login');
            assert.equal(login.data.pendingApproval, true);
            assert.equal(login.data.accessToken, undefined);
            const pending = expect(await ADM('GET', '/restaurants/pending'), 200, 'pending list');
            const mine = pending.data.restaurants.find((x) => x.restaurantName === 'Spice Garden');
            assert.ok(mine, 'the new restaurant is in the pending list');
            S.restaurantId = mine.id || mine._id;
            assert.equal(String(mine.zoneId?._id || mine.zoneId || mine.zone?.id || S.zoneId), S.zoneId, 'zone found from the pin');
            assert.ok(!/"portalPassword"|scrypt\$|"fcmToken/.test(JSON.stringify(mine)), 'no secrets in the admin list');
            const pub = await call('GET', `/food/restaurant/restaurants/${S.restaurantId}`);
            assert.equal(pub.status, 404);
            const detail = expect(await ADM('GET', `/restaurants/${S.restaurantId}`), 200, 'detail');
            assert.equal(detail.data.restaurant.status, 'pending');
        });

        test('2.4 admin approves, sets its commission, and tunes its service radius', async () => {
            expect(await ADM('PATCH', `/restaurants/${S.restaurantId}/approve`, {}), 200, 'approve');
            const c = expect(await ADM('POST', '/restaurant-commissions', { restaurantId: S.restaurantId, defaultCommission: { type: 'percentage', value: 10 } }), 201, 'commission');
            S.commissionId = c.data.commission._id || c.data.commission.id;
            const list = (await ADM('GET', '/restaurants?status=approved')).data.restaurants;
            assert.ok(list.some((x) => (x.id || x._id) === S.restaurantId));
            assert.equal((await ADM('GET', '/restaurants/pending')).data.restaurants.length, 0);
        });

        test('2.5 owner signs in with OTP and sees the restaurant', async () => {
            const login = expect(await otpLogin('restaurant', OWNER_PHONE), 200, 'owner login');
            assert.ok(login.data.accessToken && login.data.refreshToken);
            S.ownerToken = login.data.accessToken;
            const cur = expect(await REST('GET', '/current'), 200, 'current');
            assert.equal(cur.data.restaurant.name, 'Spice Garden');
            assert.equal(cur.data.restaurant.accountNumber, '123456789012', 'bank details given at sign-up are stored');
            assert.equal(cur.data.restaurant.commissionPercent, undefined, 'commission is not shown as editable data');
            assert.deepEqual((await REST('GET', '/commission')).data, { commissionType: 'percentage', commissionValue: 10, commissionLabel: '10%' });
        });

        test('2.6 owner sets timings, service radius, profile', async () => {
            const week = Object.fromEntries(['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map((d) => [d, { isOpen: true, openingTime: '00:00', closingTime: '23:59' }]));
            expect(await REST('PUT', '/outlet-timings', { body: { outletTimings: week } }), 200, 'timings');
            const rad = expect(await REST('PUT', '/service-radius', { body: { serviceRadiusKm: 8 } }), 200, 'radius');
            assert.equal(rad.data.serviceRadiusKm, 8);
            assert.equal((await REST('PUT', '/service-radius', { body: { serviceRadiusKm: 13 } })).status, 400, 'above the platform ceiling of 12');
            expect(await REST('PATCH', '/profile', { body: { description: 'Best biryani in town', cuisines: ['North Indian', 'Biryani'] } }), 200, 'profile');
            const img = expect(await REST('POST', '/profile/profile-image', { mp: multipart({}, [{ name: 'file', buffer: PNG }]) }), 200, 'profile image');
            assert.match(img.data.profileImage.url, /files\/public/);
        });

        test('2.7 owner builds the menu: category, add-on, dishes (one with sizes); new items wait for approval', async () => {
            const cat = expect(await REST('POST', '/categories', { body: { name: 'Biryani', foodTypeScope: 'Both' } }), 201, 'category');
            S.categoryId = cat.data.category.id;
            assert.equal(cat.data.category.approvalStatus, 'pending');
            const addon = expect(await REST('POST', '/item-extras', { body: { name: 'Raita', price: 25 } }), 201, 'addon');
            S.addonId = addon.data.addon.id;
            const d1 = expect(await REST('POST', '/foods', { body: { name: 'Chicken Biryani', description: 'Dum cooked', basePrice: 280, foodType: 'Non-Veg', categoryId: S.categoryId, addonIds: [S.addonId], isAvailable: true } }), 201, 'dish 1');
            S.dish1 = d1.data.food.id;
            assert.equal(d1.data.food.approvalStatus, 'pending');
            const d2 = expect(await REST('POST', '/foods', { body: { name: 'Veg Pulao', basePrice: undefined, foodType: 'Veg', categoryId: S.categoryId, variantsEnabled: true, variants: [{ name: 'Half', price: 120 }, { name: 'Full', price: 200 }], isAvailable: true } }), 201, 'dish 2');
            S.dish2 = d2.data.food.id;
            S.variantFull = d2.data.food.variants.find((v) => v.name === 'Full').id;
            const hidden = await call('GET', `/food/restaurant/restaurants/${S.restaurantId}/menu`);
            const itemsOf = (m) => m.data.menu.sections.flatMap((s) => [...s.items, ...(s.subsections || []).flatMap((x) => x.items)]);
            assert.equal(itemsOf(hidden).length, 0, 'customers see no unapproved dish');
        });

        test('2.8 owner opens/closes; a closed restaurant is flagged to customers', async () => {
            expect(await REST('PATCH', '/availability', { body: { isAcceptingOrders: false } }), 200, 'close');
            assert.equal((await call('GET', `/food/restaurant/restaurants/${S.restaurantId}/outlet-timings`)).data.isAcceptingOrders, false);
            expect(await REST('PATCH', '/availability', { body: { isAcceptingOrders: true } }), 200, 'open');
            assert.equal((await call('GET', `/food/restaurant/restaurants/${S.restaurantId}/outlet-timings`)).data.isAcceptingOrders, true);
        });

        test('2.9 owner creates a coupon of its own', async () => {
            const c = expect(await REST('POST', '/my-deals', { body: { couponCode: 'resto10', discountType: 'percentage', discountValue: 10, minOrderValue: 200, maxDiscount: 100, usageLimit: 20, perUserLimit: 2, startDate: '2026-01-01', endDate: '2099-12-31', status: 'active' } }), 201, 'my-deal');
            assert.equal(c.data.offer.couponCode, 'RESTO10');
        });
    });

    // =====================================================================================================================
    // STEP 3. Admin approves the pending categories and dishes
    // =====================================================================================================================
    describe('3. admin approves the pending menu', () => {
        test('3.1 pending queues list what the owner created; approval is required before customers see anything', async () => {
            const foods = expect(await ADM('GET', '/foods/pending-approvals'), 200, 'pending foods');
            const names = (foods.data.requests || foods.data.foods || []).map((x) => x.name);
            assert.ok(names.includes('Chicken Biryani') && names.includes('Veg Pulao'), JSON.stringify(names));
            const cats = (await ADM('GET', '/categories?approvalStatus=pending')).data;
            assert.ok(JSON.stringify(cats).includes('Biryani'));
            const addons = (await ADM('GET', '/item-extras?approvalStatus=pending')).data;
            assert.ok(JSON.stringify(addons).includes('Raita'));
        });

        test('3.2 approve category, add-on and dishes; customers now see the menu', async () => {
            expect(await ADM('PATCH', `/categories/${S.categoryId}/approve`, {}), 200, 'approve category');
            expect(await ADM('PATCH', `/item-extras/${S.addonId}/approve`, {}), 200, 'approve addon');
            expect(await ADM('PATCH', `/foods/${S.dish1}/approve`, {}), 200, 'approve dish1');
            expect(await ADM('PATCH', `/foods/${S.dish2}/approve`, {}), 200, 'approve dish2');
            const m = expect(await call('GET', `/food/restaurant/restaurants/${S.restaurantId}/menu`), 200, 'public menu');
            const items = m.data.menu.sections.flatMap((s) => [...s.items, ...(s.subsections || []).flatMap((x) => x.items)]);
            assert.deepEqual(items.map((i) => i.name).sort(), ['Chicken Biryani', 'Veg Pulao']);
            const ex = expect(await call('GET', `/food/restaurant/restaurants/${S.restaurantId}/item-extras`), 200, 'public addons');
            assert.equal(ex.data.addons.length, 1);
        });
    });

    // =====================================================================================================================
    // STEP 4. Riders register (OTP, documents, bank), admin approves, riders go on duty
    // =====================================================================================================================
    describe('4. riders: register, get approved, go on duty', () => {
        const fields = (phone, n) => ({
            name: `Rider ${n}`, phone, countryCode: '+91', email: `rider${n}@example.com`, address: '5 Rajwada', city: 'Indore', state: 'MP', vehicleType: 'bike', vehicleName: 'Honda Shine',
            vehicleNumber: `MP09AB10${n}${n}`, drivingLicenseNumber: `MP092019000123${n}`, 'documents[drivingLicense][number]': `MP092019000123${n}`, aadharNumber: `23456789012${n}`, vehicleColor: 'Black', dob: '1995-04-12', gender: 'male', emergencyName: 'Asha Verma', emergencyPhone: '9866000555', drivingLicenseExpiry: '2099-12-31', deliveryType: 'both', acceptTerms: 'true', acceptBackgroundCheck: 'true',
        });
        const files = [{ name: 'profilePhoto', buffer: PNG }, { name: 'aadharPhoto', buffer: JPG }, { name: 'drivingLicensePhoto', buffer: PDF, type: 'application/pdf' }, { name: 'rcPhoto', buffer: PNG }, { name: 'vehicleFrontPhoto', buffer: PNG }, { name: 'vehicleBackPhoto', buffer: PNG }];

        test('4.1 both riders: OTP, sign-up with documents, then they wait for review (no tokens)', async () => {
            for (const [i, phone] of RIDER_PHONES.entries()) {
                const v = expect(await otpLogin('delivery', phone), 200, 'rider otp');
                assert.equal(v.data.needsRegistration, true);
                expect(await call('POST', '/food/delivery/register', { mp: multipart(fields(phone, i + 1), files) }), 201, 'rider register');
                const pending = expect(await otpLogin('delivery', phone), 200, 'rider pending login');
                assert.equal(pending.data.pendingApproval, true);
                assert.equal(pending.data.accessToken, undefined);
            }
        });

        test('4.2 admin sees both in join requests and approves them', async () => {
            const list = expect(await ADM('GET', '/delivery/join-requests'), 200, 'join requests');
            assert.equal(list.data.requests.length, 2);
            for (const [i, phone] of RIDER_PHONES.entries()) {
                const row = list.data.requests.find((x) => String(x.phone || x.phoneNumber).endsWith(phone.slice(-10)));
                assert.ok(row, `rider ${phone} in the list`);
                S.rider[i].id = row.id || row._id;
                expect(await ADM('PATCH', `/delivery/${S.rider[i].id}/approve`, {}), 200, 'approve rider');
            }
            assert.equal((await ADM('GET', '/delivery/join-requests')).data.requests.length, 0);
            assert.equal((await ADM('GET', '/delivery/partners')).data.deliveryPartners.length, 2);
        });

        test('4.3 riders sign in, add bank details, and go on duty with a location', async () => {
            for (const [i, phone] of RIDER_PHONES.entries()) {
                const ok = expect(await otpLogin('delivery', phone), 200, 'rider login');
                assert.ok(ok.data.accessToken);
                S.rider[i].token = ok.data.accessToken;
                const bank = expect(await RIDER(i)('PATCH', '/profile/bank-details', {
                    mp: multipart({
                        'documents[bankDetails][accountHolderName]': `Rider ${i + 1}`, 'documents[bankDetails][accountNumber]': `55667788990${i}`, 'documents[bankDetails][ifscCode]': 'SBIN0001234',
                        'documents[bankDetails][bankName]': 'SBI', 'documents[bankDetails][upiId]': `rider${i + 1}@oksbi`,
                    }, []),
                }), 200, 'bank details');
                assert.equal(bank.data.profile.documents.bankDetails.ifscCode, 'SBIN0001234');
                const on = expect(await RIDER(i)('PATCH', '/availability', { body: { status: 'online', latitude: 22.721 + i * 0.001, longitude: 75.861 } }), 200, 'go online');
                assert.equal(on.data.isOnline, true);
            }
        });
    });

    // =====================================================================================================================
    // STEP 5. Customer: address, browse, search, quote, coupon, place orders
    // =====================================================================================================================
    describe('5. customer: address, browse, quote', () => {
        test('5.0 customer signs in by OTP: the first correct code creates the account, the name is added after, refresh and /me work', async () => {
            const bad = await call('POST', '/food/auth/user/verify-otp', { body: { phone: CUSTOMER_PHONE, otp: '0000' } });
            assert.equal(bad.status, 400, 'no code was asked for yet');
            const r = await otpLogin('user', CUSTOMER_PHONE);
            expect(r, 200, 'customer verify-otp');
            assert.equal(r.data.isNewUser, true);
            assert.equal(r.data.needsNamePrompt, true);
            S.custToken = r.data.accessToken;
            S.custRefresh = r.data.refreshToken;
            S.custId = r.data.user.id;
            expect(await call('PATCH', '/food/user/profile', { token: S.custToken, body: { name: 'Asha' } }), 200, 'name');
            const me = expect(await call('GET', '/food/auth/me', { token: S.custToken }), 200, 'me');
            assert.equal(me.data.user.name, 'Asha');
            assert.equal(me.data.user.phone, CUSTOMER_PHONE);
            const ref = expect(await call('POST', '/food/auth/refresh-token', { body: { refreshToken: S.custRefresh } }), 200, 'refresh');
            S.custToken = ref.data.accessToken;
            expect(await call('GET', '/food/user/wallet', { token: S.custToken }), 200, 'wallet');
            // The checkout chips the admin keeps in Delivery Instructions: only the active ones, in the admin's order.
            await ADM('POST', '/delivery-instructions', { label: 'Leave at the door' });
            const hidden = await ADM('POST', '/delivery-instructions', { label: 'Call on arrival', isActive: false });
            assert.equal(hidden.status, 201);
            const chips = expect(await call('GET', '/food/user/delivery-instructions', { token: S.custToken }), 200, 'chips');
            assert.deepEqual(chips.data.map((x) => x.label), ['Leave at the door']);
        });

        test('5.1 a saved address inside the zone', async () => {
            const a = expect(await CUST('POST', '/user/addresses', { body: { label: 'Home', street: '7 Palasia Square', city: 'Indore', state: 'MP', latitude: 22.75, longitude: 75.9 } }), 201, 'address');
            S.addressId = a.data.address._id;
            assert.equal((await CUST('GET', '/user/addresses')).data.addresses.length, 1);
        });

        test('5.2 browse: restaurant list, detail, menu, deals, search (no sign-in needed)', async () => {
            const list = expect(await call('GET', '/food/restaurant/restaurants?lat=22.75&lng=75.9'), 200, 'list');
            assert.equal(list.data.restaurants.length, 1);
            assert.equal(list.data.restaurants[0].restaurantName, 'Spice Garden');
            assert.equal(list.data.restaurants[0].ownerPhone, undefined);
            expect(await call('GET', `/food/restaurant/restaurants/${S.restaurantId}`), 200, 'detail');
            const menu = expect(await call('GET', `/food/restaurant/restaurants/${S.restaurantId}/menu`), 200, 'menu');
            const items = menu.data.menu.sections.flatMap((s) => [...s.items, ...(s.subsections || []).flatMap((x) => x.items)]);
            S.item1 = items.find((i) => i.name === 'Chicken Biryani');
            S.item2 = items.find((i) => i.name === 'Veg Pulao');
            assert.ok(S.item1 && S.item2);
            assert.equal(S.item2.variants.length, 2);
            const s = expect(await call('GET', '/food/search/unified?q=biryani'), 200, 'search');
            assert.ok(s.data.restaurants.length >= 1);
            const deals = expect(await call('GET', '/food/restaurant/deals'), 200, 'deals');
            const codes = deals.data.allOffers.map((o) => o.couponCode);
            assert.ok(codes.includes('SAVE20') && codes.includes('RESTO10'), codes.join());
        });

        test('5.3 quote: the server prices from the menu; fees and GST come from the admin settings of step 1', async () => {
            S.cartBody = (over = {}) => ({
                restaurantId: S.restaurantId, deliveryAddressId: S.addressId,
                items: [{ itemId: S.item1._id || S.item1.id, quantity: 1, addonIds: [S.addonId] }, { itemId: S.item2._id || S.item2.id, quantity: 1, variantId: S.variantFull }],
                ...over,
            });
            const q = expect(await CUST('POST', '/orders/calculate', { body: S.cartBody() }), 200, 'calculate');
            const p = q.data.pricing;
            S.quote0 = p;
            assert.equal(p.subtotal, 505, '280 + 25 raita + 200 full pulao');
            assert.equal(p.tax, 25.25, '5% GST from fee settings');
            assert.equal(p.platformFee, 10, 'platform fee from fee settings');
            assert.equal(p.platformFeeGst, 1.8, '18% GST on the platform fee');
            assert.equal(p.deliveryFee, 20, 'the delivery band the admin created');
            assert.equal(p.discount, 0);
            assert.equal(p.total, 562);
            assert.equal(r2(p.subtotal + p.tax + p.deliveryFee + p.platformFee + p.platformFeeGst + p.roundOff), p.total, 'the bill adds up');
            assert.equal(p.serviceability.deliverable, true);
            assert.equal(p.serviceability.radiusKm, 8, 'the restaurant\'s own radius (set in step 2)');
        });

        test('5.4 quote with the platform coupon; a made-up code is refused with a reason; the client cannot set the price', async () => {
            const q = expect(await CUST('POST', '/orders/calculate', { body: S.cartBody({ couponCode: 'save20' }) }), 200, 'calculate+coupon');
            S.quoteA = q.data.pricing;
            assert.equal(q.data.pricing.discount, 20);
            assert.equal(q.data.pricing.appliedCoupon?.code ?? q.data.pricing.couponCode, 'SAVE20');
            const drop = r2(S.quote0.total - S.quoteA.total);
            assert.ok(drop >= 20 && drop <= 21.05, `total fell by the discount (and the GST on it): ${drop}`);
            const bad = expect(await CUST('POST', '/orders/calculate', { body: S.cartBody({ couponCode: 'NOPE99' }) }), 200, 'bad coupon quote');
            assert.ok(bad.data.pricing.couponRejectedReason, 'a reason is given');
            assert.equal(bad.data.pricing.discount, 0);
            const forged = await CUST('POST', '/orders', { body: { ...S.cartBody(), paymentMethod: 'cash', pricing: { total: 1 } }, headers: { 'idempotency-key': 'forged-1' } });
            assert.equal(forged.status, 409, 'a client-claimed total is refused, not charged');
        });
    });

    // =====================================================================================================================
    // STEP 6. Orders: place, cook, dispatch, deliver, cancel, reject, hand back
    // =====================================================================================================================
    describe('6. orders end to end', () => {
        let keyN = 0;
        const place = (method, over = {}) => CUST('POST', '/orders', { body: { ...S.cartBody(), paymentMethod: method, note: `order ${keyN}`, ...over }, headers: { 'idempotency-key': `journey-${(keyN += 1)}` } });
        const restOrder = (id, orderStatus, extra = {}) => REST('PATCH', `/orders/${id}/status`, { body: { orderStatus, ...extra } });
        const detail = async (id) => (await CUST('GET', `/orders/${id}`)).data.order;
        const capture = (rz, paymentId, rupees) => gw.capture(rz.orderId, paymentId, rupees);
        const verifyBody = (order, rz, paymentId) => ({ orderId: order._id, razorpayOrderId: rz.orderId, razorpayPaymentId: paymentId, razorpaySignature: `sig:${rz.orderId}:${paymentId}` });
        const webhook = (rz, paymentId, rupees) => call('POST', '/food/payments/webhook', {
            headers: { 'x-razorpay-signature': 'good' },
            body: { event: 'payment.captured', payload: { payment: { entity: { id: paymentId, order_id: rz.orderId, amount: paise(rupees), status: 'captured' } } } },
        });
        const placeOnline = async (over, { via }) => {
            const r = expect(await place('razorpay', over), 201, 'place online');
            const { order, razorpay } = r.data;
            assert.equal(order.orderStatus, 'pending_payment');
            assert.equal(razorpay.amount, paise(order.pricing.total));
            // an unpaid online order is invisible to the restaurant
            assert.equal((await REST('GET', `/orders/${order._id}`)).status, 404);
            const pid = `pay_${order._id}`;
            capture(razorpay, pid, order.pricing.total);
            if (via === 'verify') expect(await CUST('POST', '/orders/verify-payment', { body: verifyBody(order, razorpay, pid) }), 200, 'verify-payment');
            else expect(await webhook(razorpay, pid, order.pricing.total), 200, 'webhook');
            const d = await detail(order._id);
            assert.equal(d.orderStatus, 'created');
            assert.equal(d.payment.status, 'paid');
            return { order: d, razorpay, pid };
        };
        S.placeOnline = placeOnline;
        const ledgerFor = (key) => LedgerEntry.find({ postingKey: key }).lean();

        /** The rest of a trip. Returns every status the CUSTOMER saw, in order. */
        const trip = async (id, ri, { cash = false, seen = [] } = {}) => {
            const R = RIDER(ri);
            const see = async () => { const st = (await detail(id)).orderStatus; if (seen.at(-1) !== st) seen.push(st); };
            await see();
            expect(await restOrder(id, 'preparing'), 200, 'preparing'); await see();
            const avail = expect(await R('GET', '/orders/available'), 200, 'available').data.data;
            assert.ok(avail.some((o) => o._id === id), 'the rider is offered the order');
            expect(await R('PATCH', `/orders/${id}/accept`, { body: {} }), 200, 'accept');
            expect(await restOrder(id, 'ready_for_pickup'), 200, 'ready'); await see();
            expect(await R('PATCH', `/orders/${id}/reached-pickup`, { body: {} }), 200, 'reached-pickup'); await see();
            const o = await orderDoc(id);
            // OTP is the built-in pickup method: the kitchen reads its code to the rider
            const pickCode = expect(await REST('GET', `/orders/${id}/pickup-code`), 200, 'pickup code').data.pickup.code;
            assert.equal((await R('PATCH', `/orders/${id}/confirm-pickup`, { body: { confirmedOrderId: o.orderId || o.order_id } })).status, 400, 'the order number alone is not a pickup proof');
            expect(await R('PATCH', `/orders/${id}/confirm-pickup`, { body: { pickupOtp: pickCode, latitude: 22.72, longitude: 75.86 } }), 200, 'confirm-pickup'); await see();
            expect(await R('PATCH', `/orders/${id}/reached-drop`, { body: {} }), 200, 'reached-drop'); await see();
            assert.equal((await R('PATCH', `/orders/${id}/complete`, { body: {} })).status, 409, 'no customer code, no delivery');
            const code = (await detail(id)).deliveryOtp;
            assert.match(code, /^\d{4}$/, 'the customer sees the handover code');
            const wrong = code === '0000' ? '1111' : '0000';
            assert.equal((await R('POST', `/orders/${id}/verify-drop-otp`, { body: { otp: wrong } })).status, 400);
            expect(await R('POST', `/orders/${id}/verify-drop-otp`, { body: { otp: code } }), 200, 'verify-drop-otp');
            if (cash) {
                expect(await R('POST', `/orders/${id}/collect/cash`, { body: {} }), 200, 'collect cash');
            }
            expect(await R('PATCH', `/orders/${id}/complete`, { body: { rating: 5 } }), 200, 'complete'); await see();
            return seen;
        };

        test('6.1 a closed restaurant refuses orders; the customer is told why', async () => {
            expect(await REST('PATCH', '/availability', { body: { isAcceptingOrders: false } }), 200, 'close');
            const r = await place('cash');
            assert.equal(r.status, 400);
            assert.match(r.body.message, /not accepting orders/);
            expect(await REST('PATCH', '/availability', { body: { isAcceptingOrders: true } }), 200, 'open');
        });

        test('6.2 ORDER A (cash + platform coupon): placed, cooked, delivered by rider 1, cash collected, rated', async () => {
            const placed = expect(await place('cash', { couponCode: 'SAVE20' }), 201, 'place A');
            const o = placed.data.order;
            S.orders.A = { id: o._id, total: o.pricing.total, ref: o.orderId };
            assert.equal(o.payment.status, 'cod_pending');
            assert.equal(o.orderStatus, 'created');
            assert.equal(o.pricing.discount, 20);
            assert.equal(o.pricing.total, S.quoteA.total, 'the order is priced exactly as the quote was');
            assert.match(o.orderId, /^FOD-\d{8}$/);
            // the platform coupon was counted once (visible to the admin)
            const deal = (await ADM('GET', '/deals?search=SAVE20')).data.offers[0];
            assert.equal(deal.usedCount, 1);
            // the same customer cannot use a once-per-customer coupon again
            const again = expect(await CUST('POST', '/orders/calculate', { body: S.cartBody({ couponCode: 'SAVE20' }) }), 200, 'second quote');
            assert.equal(again.data.pricing.discount, 0, 'a once-per-customer coupon is not given twice');
            assert.ok(again.data.pricing.couponRejectedReason, 'and the customer is told why');
            // the restaurant sees it, without the customer's phone or handover code
            const list = expect(await REST('GET', '/orders'), 200, 'restaurant orders').data.data;
            assert.equal(list.length, 1);
            assert.equal(list[0].customerPhone, undefined);
            assert.equal(list[0].deliveryOtp, undefined);
            S.orders.A.seen = await trip(o._id, 0, { cash: true });
            assert.deepEqual(S.orders.A.seen, ['created', 'preparing', 'ready_for_pickup', 'reached_pickup', 'picked_up', 'reached_drop', 'delivered']);
            const d = await detail(o._id);
            assert.equal(d.payment.status, 'paid');
            assert.equal(d.deliveryOtp ?? '', '', 'the code is gone once delivered');
            // customer rates once
            const rate = expect(await CUST('PATCH', `/orders/${o._id}/ratings`, { body: { restaurantRating: 5, deliveryPartnerRating: 4 } }), 200, 'rate');
            assert.equal(rate.data.order.ratings.restaurant.rating, 5);
            assert.equal((await CUST('PATCH', `/orders/${o._id}/ratings`, { body: { restaurantRating: 1 } })).status, 409, 'only once');
            // delivered orders cannot be cancelled by anyone
            assert.equal((await CUST('PATCH', `/orders/${o._id}/cancel`, { body: {} })).status, 409);
            assert.equal((await restOrder(o._id, 'cancelled_by_restaurant')).status, 409);
        });

        test('6.3 ORDER B (online, verify): customer cancels before the restaurant accepts -> full refund to the gateway, once', async () => {
            const { order, pid } = await placeOnline({}, { via: 'verify' });
            S.orders.B = { id: order._id, total: order.pricing.total };
            // the restaurant sees it
            assert.ok((await REST('GET', '/orders')).data.data.some((x) => x._id === order._id));
            const before = gw.refunds.length;
            const c = expect(await CUST('PATCH', `/orders/${order._id}/cancel`, { body: { reason: 'changed my mind' } }), 200, 'cancel');
            assert.equal(c.data.refund.amount, order.pricing.total);
            assert.equal(gw.refunds.length, before + 1);
            assert.equal(gw.refunds.at(-1).paymentId, pid);
            assert.equal(gw.refunds.at(-1).rupees, order.pricing.total);
            const d = await detail(order._id);
            assert.equal(d.orderStatus, 'cancelled_by_user');
            assert.equal(d.payment.status, 'refunded');
            // cancelling again refunds nothing more
            await CUST('PATCH', `/orders/${order._id}/cancel`, { body: {} });
            assert.equal(gw.refunds.length, before + 1, 'refunded once');
            // the restaurant can no longer cook it
            assert.equal((await restOrder(order._id, 'preparing')).status, 409);
            assert.equal((await ledgerFor(`refund:${order._id}:0`)).length, 2, 'refund posted in the ledger, two balanced legs');
        });

        test('6.4 admin changes the restaurant commission to 20% (affects orders delivered from now on)', async () => {
            expect(await ADM('PATCH', `/restaurant-commissions/${S.commissionId}`, { defaultCommission: { type: 'percentage', value: 20 } }), 200, 'commission 20');
            const r = (await ADM('GET', `/restaurants/${S.restaurantId}`)).data.restaurant;
            assert.equal(r.commissionPercent ?? r.commission?.value, 20);
        });

        test('6.5 ORDER C (online, paid by WEBHOOK, restaurant coupon): delivered by rider 2; webhook replays book the payment once', async () => {
            const { order, razorpay, pid } = await placeOnline({ couponCode: 'RESTO10' }, { via: 'webhook' });
            S.orders.C = { id: order._id, total: order.pricing.total };
            assert.ok(order.pricing.discount > 0 && order.pricing.discount <= 100, `RESTO10 gave ${order.pricing.discount}`);
            // the gateway retries the webhook: nothing changes
            expect(await webhook(razorpay, pid, order.pricing.total), 200, 'webhook replay');
            assert.equal((await ledgerFor(`pay:${order._id}`)).length, 2, 'payment booked once');
            await trip(order._id, 1);
            assert.equal((await detail(order._id)).orderStatus, 'delivered');
            assert.equal((await ADM('GET', '/deals?search=RESTO10')).data.offers[0].usedCount, 1);
        });

        test('6.6 ORDER D (online): the restaurant rejects it -> the customer is refunded in full', async () => {
            const { order, pid } = await placeOnline({}, { via: 'verify' });
            S.orders.D = { id: order._id, total: order.pricing.total };
            const before = gw.refunds.length;
            expect(await restOrder(order._id, 'cancelled_by_restaurant', { reason: 'Out of stock' }), 200, 'reject');
            const d = await detail(order._id);
            assert.equal(d.orderStatus, 'cancelled_by_restaurant');
            assert.equal(d.payment.status, 'refunded');
            assert.equal(gw.refunds.length, before + 1);
            assert.deepEqual([gw.refunds.at(-1).paymentId, gw.refunds.at(-1).rupees], [pid, order.pricing.total]);
        });

        test('6.7 ORDER E (online): customer cancels while it is being cooked -> everything back except the food', async () => {
            const { order, pid } = await placeOnline({}, { via: 'webhook' });
            S.orders.E = { id: order._id, total: order.pricing.total };
            expect(await restOrder(order._id, 'preparing'), 200, 'preparing');
            const before = gw.refunds.length;
            const c = expect(await CUST('PATCH', `/orders/${order._id}/cancel`, { body: { reason: 'too slow' } }), 200, 'cancel while cooking');
            const food = r2(order.pricing.subtotal + order.pricing.tax);
            const expected = r2(order.pricing.total - food);
            assert.equal(c.data.refund.amount, expected, 'the made food is not refunded; delivery and fees are');
            assert.equal(gw.refunds.length, before + 1);
            assert.deepEqual([gw.refunds.at(-1).paymentId, gw.refunds.at(-1).rupees], [pid, expected]);
            assert.equal((await detail(order._id)).orderStatus, 'cancelled_by_user');
            S.orders.E.refund = expected;
        });

        test('6.8 ORDER F (cash): rider 1 accepts then hands it back; rider 1 is not offered it again; rider 2 delivers', async () => {
            const o = expect(await place('cash'), 201, 'place F').data.order;
            S.orders.F = { id: o._id, total: o.pricing.total };
            expect(await restOrder(o._id, 'preparing'), 200, 'preparing');
            assert.ok((await RIDER(0)('GET', '/orders/available')).data.data.some((x) => x._id === o._id), 'rider 1 offered');
            assert.ok((await RIDER(1)('GET', '/orders/available')).data.data.some((x) => x._id === o._id), 'rider 2 offered');
            expect(await RIDER(0)('PATCH', `/orders/${o._id}/accept`, { body: {} }), 200, 'rider 1 accepts');
            assert.equal((await RIDER(1)('PATCH', `/orders/${o._id}/accept`, { body: {} })).status, 409, 'rider 2 is too late');
            assert.equal((await RIDER(1)('PATCH', `/orders/${o._id}/reached-pickup`, { body: {} })).status, 404, 'and cannot move it');
            expect(await RIDER(0)('PATCH', `/orders/${o._id}/reject`, { body: { reason: 'bike broke down' } }), 200, 'hand back');
            assert.equal((await RIDER(0)('PATCH', `/orders/${o._id}/accept`, { body: {} })).status, 409, 'rider 1 is not offered it again');
            assert.equal((await RIDER(0)('GET', '/orders/available')).data.data.length, 0);
            const seen = await trip(o._id, 1, { cash: false });
            assert.equal(seen.at(-1), 'delivered');
            assert.equal((await detail(o._id)).payment.status, 'paid', 'cash was collected on completion');
        });
    });

    // =====================================================================================================================
    // STEP 6b. The rider cash limit blocks new cash work until the cash is handed in
    // =====================================================================================================================
    describe('6b. rider cash limit', () => {
        test('6.9 with a ceiling below the cash rider 1 holds, rider 1 is refused a new cash order; handing the cash in lifts it', async () => {
            const holds = (await RIDER(0)('GET', '/cash-limit')).data;
            assert.equal(holds.cashInHand, S.orders.A.total, 'rider 1 holds the cash of order A');
            expect(await ADM('PATCH', '/delivery-cash-limit', { deliveryCashLimit: 500 }), 200, 'limit 500');
            const view = (await RIDER(0)('GET', '/cash-limit')).data;
            assert.equal(view.totalCashLimit, 500);
            assert.equal(view.limitReached, true);

            const g = (await CUST('POST', '/orders', { body: { ...S.cartBody(), paymentMethod: 'cash', note: 'order G' }, headers: { 'idempotency-key': 'journey-G' } })).data.order;
            S.orders.G = { id: g._id, total: g.pricing.total };
            expect(await REST('PATCH', `/orders/${g._id}/status`, { body: { orderStatus: 'preparing' } }), 200, 'G preparing');
            const refused = await RIDER(0)('PATCH', `/orders/${g._id}/accept`, { body: {} });
            assert.ok([403, 409].includes(refused.status), `a rider over the cash limit must not take cash work: ${refused.status} ${refused.text.slice(0, 200)}`);
            assert.equal((await orderDoc(g._id)).dispatch.status, 'unassigned');

            // the admin records that rider 1 handed the cash in
            const dep = expect(await ADM('POST', '/delivery/cash-limit-settlements', { deliveryPartnerId: S.rider[0].id, amount: S.orders.A.total, method: 'cash' }), 201, 'cash deposit');
            assert.equal(dep.data.settlement.cashInHand, 0);
            assert.equal((await RIDER(0)('GET', '/cash-limit')).data.limitReached, false);
            // a rider at the ceiling was never offered G; once the cash is in, the next round of asking (the store's "ask again" here,
            // the worker's sweep otherwise) reaches rider 1
            expect(await REST('POST', `/orders/${g._id}/resend-notification`, { body: {} }), 200, 'store asks riders again');
            expect(await RIDER(0)('PATCH', `/orders/${g._id}/accept`, { body: {} }), 200, 'now rider 1 can accept');
            // rider 1 delivers G
            const R = RIDER(0);
            await REST('PATCH', `/orders/${g._id}/status`, { body: { orderStatus: 'ready_for_pickup' } });
            assert.equal((await R('PATCH', `/orders/${g._id}/reached-pickup`, { body: {} })).status, 200);
            const doc = await orderDoc(g._id);
            assert.equal((await R('PATCH', `/orders/${g._id}/confirm-pickup`, { body: { pickupOtp: (await REST('GET', `/orders/${g._id}/pickup-code`)).data.pickup.code } })).status, 200);
            assert.equal((await R('PATCH', `/orders/${g._id}/reached-drop`, { body: {} })).status, 200);
            const code = (await CUST('GET', `/orders/${g._id}`)).data.order.deliveryOtp;
            assert.equal((await R('POST', `/orders/${g._id}/verify-drop-otp`, { body: { otp: code } })).status, 200);
            assert.equal((await R('PATCH', `/orders/${g._id}/complete`, { body: {} })).status, 200);
            assert.equal((await CUST('GET', `/orders/${g._id}`)).data.order.orderStatus, 'delivered');
            // everyone hands their cash in, so the cash account nets to zero
            expect(await ADM('POST', '/delivery/cash-limit-settlements', { deliveryPartnerId: S.rider[0].id, amount: S.orders.G.total, method: 'cash' }), 201, 'rider 1 hands in G');
            expect(await ADM('POST', '/delivery/cash-limit-settlements', { deliveryPartnerId: S.rider[1].id, amount: S.orders.F.total, method: 'cash' }), 201, 'rider 2 hands in F');
            expect(await ADM('PATCH', '/delivery-cash-limit', { deliveryCashLimit: 100000 }), 200, 'limit restored');
        });
    });

    // =====================================================================================================================
    // STEP 7. Money after delivery
    // =====================================================================================================================
    describe('7. money: ledger, wallets, commission, coupons, withdrawals', () => {
        const DELIVERED = [['A', 0, 10], ['C', 1, 20], ['F', 1, 20], ['G', 0, 20]]; // order, rider, commission % in force at the time
        const sumPaise = (xs) => xs.reduce((a, b) => a + b, 0);
        let docs;

        test('7.1 every delivered order settled once; commission is the percentage in force when it was delivered; the three shares add up to what the customer paid', async () => {
            docs = {}; S.docs = docs;
            for (const [k, , pct] of DELIVERED) {
                const o = await FoodOrder.findById(S.orders[k].id).lean();
                docs[k] = o;
                assert.equal(o.orderStatus, 'delivered', k);
                assert.ok(o.settledAt, `${k} settled`);
                assert.equal(o.pricing.restaurantCommission, r2(o.pricing.subtotal * pct / 100), `${k}: commission ${pct}% of ${o.pricing.subtotal}`);
                const foodGross = r2(o.pricing.subtotal + o.pricing.tax);
                const funded = o.pricing.discountFundedByPlatform ? 0 : r2(o.pricing.discount);
                o.expectedRestaurantPaise = Math.max(0, paise(foodGross - funded - o.pricing.restaurantCommission));
                o.riderPaise = paise(o.riderTotalPayout);
                o.platformPaise = paise(o.pricing.total) - o.expectedRestaurantPaise - o.riderPaise;
                assert.equal(paise(o.platformProfit), o.platformPaise, `${k}: platform share`);
                // ledger: four legs, integer paise, balanced
                const legs = await LedgerEntry.find({ postingKey: `settle:${o._id}` }).lean();
                assert.equal(legs.length, 4, k);
                assert.ok(legs.every((l) => Number.isSafeInteger(l.amountPaise) && l.amountPaise > 0), `${k}: whole paise`);
                const dr = sumPaise(legs.filter((l) => l.direction === 'debit').map((l) => l.amountPaise));
                const cr = sumPaise(legs.filter((l) => l.direction === 'credit').map((l) => l.amountPaise));
                assert.equal(dr, cr, `${k}: balanced`);
                assert.equal(legs.find((l) => l.account === 'restaurant').amountPaise, o.expectedRestaurantPaise, `${k}: restaurant leg`);
                assert.equal(legs.find((l) => l.account === 'rider').amountPaise, o.riderPaise, `${k}: rider leg`);
                const source = o.payment.method === 'cash' ? 'cod_cash' : 'escrow';
                assert.ok(legs.some((l) => l.account === source && l.direction === 'debit' && l.amountPaise === paise(o.pricing.total)), `${k}: paid from ${source}`);
            }
            assert.ok(docs.C.pricing.restaurantCommission > docs.A.pricing.restaurantCommission, 'the commission change of 6.4 changed the settlement');
        });

        const eFoodPaise = async () => { const e = await FoodOrder.findById(S.orders.E.id).lean(); return paise(e.pricing.subtotal + e.pricing.tax); };

        test('7.2 the restaurant wallet is food minus commission, as the owner sees it; the rider wallets are their payouts', async () => {
            // DELIBERATE CHANGE (cancellation policy): the food of order E, cancelled while cooking, used to sit in escrow forever; it is now
            // paid to the restaurant that cooked it (default policy: 100% of the food, borne by the customer).
            const expectedRest = sumPaise(DELIVERED.map(([k]) => docs[k].expectedRestaurantPaise)) + (await eFoodPaise());
            assert.equal(await getBalancePaise('RESTAURANT', S.restaurantId), expectedRest);
            const fin = expect(await REST('GET', '/finance'), 200, 'finance').data;
            assert.equal(fin.currentCycle.netAvailable, expectedRest / 100);
            assert.equal(fin.currentCycle.totalOrders, 4);
            const daily = (await REST('GET', '/earnings/daily?days=7')).data.summary;
            assert.equal(daily.range.orders, 4);
            for (const ri of [0, 1]) {
                const mine = DELIVERED.filter(([, r]) => r === ri).map(([k]) => docs[k].riderPaise);
                const w = expect(await RIDER(ri)('GET', '/wallet'), 200, 'rider wallet').data.wallet;
                assert.equal(w.balance, sumPaise(mine) / 100, `rider ${ri + 1} earnings`);
                assert.equal(w.cashInHand, 0, 'cash was handed in');
                const e = (await RIDER(ri)('GET', '/earnings')).data;
                assert.equal(e.totalTrips, mine.length);
            }
        });

        test('7.3 the platform keeps the rest; admin finance summary agrees and the whole ledger balances in paise', async () => {
            const sum = expect(await ADM('GET', '/finance/summary'), 200, 'finance summary').data;
            assert.equal(sum.ledgerBalanced, true);
            const platform = sumPaise(DELIVERED.map(([k]) => docs[k].platformPaise));
            assert.equal(sum.balances.platform.balancePaise, platform);
            assert.equal(sum.balances.restaurant.balancePaise, sumPaise(DELIVERED.map(([k]) => docs[k].expectedRestaurantPaise)) + (await eFoodPaise()), 'plus the compensation for the food of order E');
            assert.equal(sum.balances.rider.balancePaise, sumPaise(DELIVERED.map(([k]) => docs[k].riderPaise)));
            assert.equal(sum.balances.cod_cash.balancePaise, 0, 'every rupee of cash collected was handed in');
            // all ledger rows are whole paise
            const all = await LedgerEntry.find({}).lean();
            assert.ok(all.length > 0 && all.every((l) => Number.isSafeInteger(l.amountPaise) && l.amountPaise > 0));
            const dr = sumPaise(all.filter((l) => l.direction === 'debit').map((l) => l.amountPaise));
            const cr = sumPaise(all.filter((l) => l.direction === 'credit').map((l) => l.amountPaise));
            assert.equal(dr, cr);
            // the admin ledger endpoint lists an order's postings
            const led = expect(await ADM('GET', `/finance/ledger?orderId=${S.orders.A.id}`), 200, 'ledger').data;
            assert.ok(led.entries.length >= 4 && led.entries.every((e) => Number.isInteger(e.amountPaise)));
            const acct = (await ADM('GET', `/finance/accounts/restaurant/${S.restaurantId}`)).data;
            assert.equal(acct.balancePaise, sum.balances.restaurant.balancePaise);
        });

        test('7.4 online money: escrow is empty once every online order is delivered or refunded', async () => {
            const sum = (await ADM('GET', '/finance/summary')).data;
            // B and D refunded in full, C delivered; E: the customer got everything back except the food.
            // That food (kept by the platform for the restaurant that cooked it) is the only thing that may remain.
            // DELIBERATE CHANGE: that food is now settled to the restaurant at cancellation, so nothing is left behind in escrow.
            const e = await FoodOrder.findById(S.orders.E.id).lean();
            assert.equal(e.cancellationResult.restaurantCompensationPaise, await eFoodPaise());
            assert.ok(e.cancellationResult.settledAt);
            assert.equal(sum.balances.escrow.balancePaise, 0, 'escrow is empty: the food of order E went to the restaurant');
        });

        test('7.5 coupons were used exactly once each, and the discount was not given twice', async () => {
            for (const code of ['SAVE20', 'RESTO10']) {
                const offer = (await ADM('GET', `/deals?search=${code}`)).data.offers[0];
                assert.equal(offer.usedCount, 1, code);
            }
            assert.equal(await FoodOrder.countDocuments({ 'pricing.discount': { $gt: 0 } }), 2);
        });

        test('7.6 withdrawals: restaurant and rider each ask; the admin processes one and rejects the other; balances end consistent', async () => {
            clockSkewMs = 25 * 3600_000; // the 24 h hold after a bank-detail change has passed
            // the platform pays rider 1 a bonus so the wallet clears the minimum
            expect(await ADM('POST', '/delivery/bonus', { deliveryPartnerId: S.rider[0].id, amount: 100, reference: 'Rain bonus' }), 201, 'bonus');

            // the admin raises the restaurant withdrawal minimum: a smaller request is refused (admin setting must matter)
            expect(await ADM('PUT', '/restaurant-withdrawal-setting', { minimumAmount: 5000, isEnabled: true }), 200, 'raise minimum');
            const tooSmall = await REST('POST', '/withdraw', { body: { amount: 200 } });
            assert.equal(tooSmall.status, 400, `the admin's minimum (5000) applies: ${tooSmall.status} ${tooSmall.text.slice(0, 160)}`);
            expect(await ADM('PUT', '/restaurant-withdrawal-setting', { minimumAmount: 100, isEnabled: true }), 200, 'restore minimum');

            const bankBefore = (await ADM('GET', '/finance/summary')).data.balances.bank.balancePaise;
            const restBefore = await getBalancePaise('RESTAURANT', S.restaurantId);
            const rw = expect(await REST('POST', '/withdraw', { body: { amount: 200 } }), 201, 'restaurant withdraw');
            S.restaurantPayout = rw.data.withdrawal.id || rw.data.withdrawal._id;
            assert.equal(await getBalancePaise('RESTAURANT', S.restaurantId), restBefore - 20000, 'the money leaves the wallet at once');
            assert.equal((await REST('POST', '/withdraw', { body: { amount: 99999999 } })).status, 400, 'more than the balance is refused');

            const riderBefore = await getBalancePaise('DELIVERY_PARTNER', S.rider[0].id);
            const dw = expect(await RIDER(0)('POST', '/wallet/withdraw', { body: { amount: 100 } }), 201, 'rider withdraw');
            S.riderPayout = dw.data.withdrawal.id || dw.data.withdrawal._id;
            assert.equal(await getBalancePaise('DELIVERY_PARTNER', S.rider[0].id), riderBefore - 10000);

            // admin sees both pending
            const rl = (await ADM('GET', '/withdrawals?status=Pending')).data.requests;
            assert.ok(rl.some((x) => x.id === String(S.restaurantPayout) && x.amount === 200));
            const dl = (await ADM('GET', '/delivery/withdrawals?status=Pending')).data.requests;
            assert.ok(dl.some((x) => x.id === String(S.riderPayout) && x.amount === 100));

            // approve + process the restaurant's, reject the rider's
            expect(await ADM('PATCH', `/withdrawals/${S.restaurantPayout}`, { status: 'approved' }), 200, 'approve');
            expect(await ADM('PATCH', `/withdrawals/${S.restaurantPayout}`, { status: 'processed', reference: 'UTR-JOURNEY-1' }), 200, 'process');
            assert.equal((await ADM('PATCH', `/delivery/withdrawals/${S.riderPayout}`, { status: 'rejected' })).status, 400);
            expect(await ADM('PATCH', `/delivery/withdrawals/${S.riderPayout}`, { status: 'rejected', rejectionReason: 'Bank name mismatch' }), 200, 'reject');
            assert.equal((await ADM('PATCH', `/delivery/withdrawals/${S.riderPayout}`, { status: 'rejected', rejectionReason: 'again' })).data.changed, false);

            assert.equal(await getBalancePaise('RESTAURANT', S.restaurantId), restBefore - 20000, 'a processed withdrawal stays paid out');
            assert.equal(await getBalancePaise('DELIVERY_PARTNER', S.rider[0].id), riderBefore, 'a rejected withdrawal gives the money back, once');
            const mine = (await REST('GET', '/withdrawals')).data.withdrawals[0];
            assert.equal(mine.status, 'Processed');
            const rmine = (await RIDER(0)('GET', '/wallet')).data.wallet;
            assert.equal(rmine.balance * 100, riderBefore);
            const rtx = rmine.transactions.find((t) => t.type === 'withdrawal');
            assert.equal(rtx.status, 'Rejected');
            // ledger still balances after payouts; payout_pending holds nothing now
            const sum = (await ADM('GET', '/finance/summary')).data;
            assert.equal(sum.ledgerBalanced, true);
            assert.equal(sum.balances.payout_pending.balancePaise, 0, 'pending holds nothing: one was paid out, one returned');
            assert.equal(sum.balances.bank.balancePaise, bankBefore + 20000, 'the bank paid 200 out to the restaurant (a credit)');
        });
    });

    // =====================================================================================================================
    // STEP 7b. Admin views reflect the orders
    // =====================================================================================================================
    describe('7b. admin reports, dashboard, orders tabs, audit log', () => {
        test('7.7 orders list: right tabs, detail with no secrets', async () => {
            const tab = async (status) => (await ADM('GET', `/orders?status=${status}&limit=100`)).data.orders.map((o) => o.id || o._id);
            const delivered = await tab('delivered');
            for (const k of ['A', 'C', 'F', 'G']) assert.ok(delivered.includes(S.orders[k].id), `${k} is in delivered`);
            assert.equal(delivered.length, 4);
            const canceled = await tab('canceled');
            assert.ok(canceled.includes(S.orders.B.id) && canceled.includes(S.orders.E.id), 'customer cancellations are in canceled');
            const resto = await tab('restaurant-cancelled');
            assert.deepEqual(resto, [S.orders.D.id], 'the restaurant rejection');
            const all = (await ADM('GET', '/orders?limit=100')).data.orders;
            assert.equal(all.length, 7);
            const one = expect(await ADM('GET', `/orders/${S.orders.A.id}`), 200, 'detail').data.order;
            assert.equal(one.orderStatus, 'delivered');
            assert.equal(one.pricing.total, S.orders.A.total);
            assert.ok(!/"deliveryOtp":"\d|razorpaySignature/.test(JSON.stringify(one)), 'no handover code or signature');
            const found = (await ADM('GET', `/orders?search=${S.orders.A.ref}`)).data.orders;
            assert.equal(found.length, 1);
        });

        test('7.8 dashboard stats, reports and customer view reflect the orders', async () => {
            const dash = expect(await ADM('GET', '/dashboard-stats'), 200, 'dashboard').data;
            const flat = JSON.stringify(dash);
            assert.ok(flat.length > 50);
            const totalOrders = dash.stats?.totalOrders ?? dash.totalOrders ?? dash.orders?.total;
            assert.equal(totalOrders, 7, `dashboard total orders: ${flat.slice(0, 300)}`);
            const tx = expect(await ADM('GET', '/reports/transactions'), 200, 'transactions report').data;
            assert.equal(tx.summary.completedTransaction, 4);
            assert.equal(tx.summary.refundedTransaction, 3, 'B, D and E were refunded');
            const adminEarning = r2(['A', 'C', 'F', 'G'].reduce((a, k) => a + (S.docs[k].platformProfit || 0), 0));
            assert.equal(tx.summary.adminEarning, adminEarning);
            const cust = (await ADM('GET', `/customers/${S.custId}`)).data.user;
            assert.equal(cust.totalOrders, 7);
            const rep = (await ADM('GET', '/reports/restaurants')).data;
            assert.ok(JSON.stringify(rep).includes('Spice Garden'));
            const badges = expect(await ADM('GET', '/sidebar-badges'), 200, 'badges').body.counts;
            assert.deepEqual([badges.foodApprovals, badges.restaurants, badges.deliveryPartners, badges.orders], [0, 0, 0, 0], 'nothing waits for the admin any more');
        });

        test('7.9 the audit log has every state change the admin made', async () => {
            const logs = expect(await ADM('GET', '/audit-logs?limit=200'), 200, 'audit').data;
            const rows = logs.logs || logs.entries || logs.items || logs.auditLogs || [];
            const actions = rows.map((r) => r.action);
            for (const a of ['zone.create', 'pricing.fee_settings', 'pricing.rule_create', 'settings.cash_limit', 'offer.create', 'restaurant.approve', 'category.approve', 'food.approve', 'delivery.approve',
                'withdrawal.approve', 'withdrawal.process', 'withdrawal.reject', 'delivery.bonus', 'delivery.cash_deposit']) {
                assert.ok(actions.includes(a), `audit has ${a}; has: ${[...new Set(actions)].join(', ')}`);
            }
            assert.equal(actions.filter((a) => a === 'delivery.approve').length, 2, 'one row per rider approval');
            assert.equal(actions.filter((a) => a === 'withdrawal.reject').length, 1);
            assert.ok(rows.every((r) => !JSON.stringify(r).includes(ADMIN_PASSWORD)));
        });
    });

    // =====================================================================================================================
    // STEP 8. Every setting changed in step 1 really changes behaviour (each is changed, observed, and put back)
    // =====================================================================================================================
    describe('8. settings change behaviour', () => {
        const quote = async (over = {}) => expect(await CUST('POST', '/orders/calculate', { body: S.cartBody(over) }), 200, 'quote').data.pricing;

        test('8.1 platform fee and its GST: the quote follows the admin setting', async () => {
            const base = await quote();
            expect(await ADM('PUT', '/fee-settings', { platformFee: 15, platformFeeGstRate: 12 }), 200, 'fee up');
            const up = await quote();
            assert.equal(up.platformFee, 15);
            assert.equal(up.platformFeeGst, 1.8, '12% of 15');
            assert.ok(up.total > base.total && up.total <= base.total + 5.1, `${base.total} -> ${up.total}`);
            expect(await ADM('PUT', '/fee-settings', { platformFee: 10, platformFeeGstRate: 18 }), 200, 'fee restored');
            assert.deepEqual(await quote(), base);
        });

        test('8.2 food GST rate', async () => {
            const base = await quote();
            expect(await ADM('PUT', '/fee-settings', { gstRate: 12 }), 200, 'gst 12');
            const up = await quote();
            assert.equal(up.tax, r2(505 * 0.12));
            expect(await ADM('PUT', '/fee-settings', { gstRate: 5 }), 200, 'gst restored');
            assert.equal((await quote()).tax, base.tax);
        });

        test('8.3 the delivery band the admin created sets the delivery fee', async () => {
            const rule = (await ADM('GET', '/delivery/commission-rules')).data.rules[0];
            expect(await ADM('PATCH', `/delivery/commission-rules/${rule.id}`, { userDeliveryFee: 35 }), 200, 'band 35');
            assert.equal((await quote()).deliveryFee, 35);
            expect(await ADM('PATCH', `/delivery/commission-rules/${rule.id}`, { userDeliveryFee: 20 }), 200, 'band restored');
            assert.equal((await quote()).deliveryFee, 20);
        });

        test('8.4 free-delivery rule (platform-wide), and a restaurant-level "off" overrides it', async () => {
            expect(await ADM('PUT', '/fee-settings', { freeDeliveryRule: { isEnabled: true, maxDistanceKm: 10, minOrderAmount: 300 } }), 200, 'free on');
            assert.equal((await quote()).deliveryFee, 0, 'within 10 km and over 300: free');
            expect(await ADM('PUT', `/restaurants/${S.restaurantId}/free-delivery`, { mode: 'off' }), 200, 'restaurant off');
            assert.equal((await quote()).deliveryFee, 20, 'this restaurant opted out');
            expect(await ADM('PUT', `/restaurants/${S.restaurantId}/free-delivery`, { mode: 'inherit' }), 200, 'restaurant inherit');
            assert.equal((await quote()).deliveryFee, 0);
            expect(await ADM('PUT', '/fee-settings', { freeDeliveryRule: { isEnabled: false, maxDistanceKm: 3, minOrderAmount: 300 } }), 200, 'free off');
            assert.equal((await quote()).deliveryFee, 20);
        });

        test('8.5 admin sets the restaurant service radius: the same address becomes undeliverable, and the order is refused', async () => {
            expect(await ADM('PUT', `/restaurants/${S.restaurantId}/service-radius`, { serviceRadiusKm: 5 }), 200, 'radius 5');
            const q = await quote();
            assert.equal(q.serviceability.deliverable, false);
            const r = await CUST('POST', '/orders', { body: { ...S.cartBody(), paymentMethod: 'cash', note: 'too far' }, headers: { 'idempotency-key': 'journey-far' } });
            assert.equal(r.status, 400, r.text.slice(0, 200));
            expect(await ADM('PUT', `/restaurants/${S.restaurantId}/service-radius`, { serviceRadiusKm: 8 }), 200, 'radius restored');
            assert.equal((await quote()).serviceability.deliverable, true);
            assert.equal(await FoodOrder.countDocuments(), 7, 'the refused order was not created');
        });

        test('8.6 cash-on-delivery limit', async () => {
            expect(await ADM('PUT', '/fee-settings', { codOrderLimit: 100 }), 200, 'cod 100');
            const r = await CUST('POST', '/orders', { body: { ...S.cartBody(), paymentMethod: 'cash', note: 'cod' }, headers: { 'idempotency-key': 'journey-cod' } });
            assert.equal(r.status, 400);
            assert.match(r.body.message, /up to/);
            expect(await ADM('PUT', '/fee-settings', { codOrderLimit: 5000 }), 200, 'cod restored');
            assert.equal(await FoodOrder.countDocuments(), 7);
        });

        test('8.7 a coupon the admin pauses stops working on the next quote and works again when resumed', async () => {
            const c = expect(await ADM('POST', '/deals', { couponCode: 'FRESH5', discountType: 'flat-price', discountValue: 5, usageLimit: 10, perUserLimit: 3 }), 201, 'coupon');
            const id = c.data.offer.id;
            assert.equal((await quote({ couponCode: 'FRESH5' })).discount, 5);
            expect(await ADM('PATCH', `/deals/${id}/status`, { status: 'paused' }), 200, 'pause');
            const paused = await quote({ couponCode: 'FRESH5' });
            assert.equal(paused.discount, 0);
            assert.ok(paused.couponRejectedReason);
            expect(await ADM('PATCH', `/deals/${id}/status`, { status: 'active' }), 200, 'resume');
            assert.equal((await quote({ couponCode: 'FRESH5' })).discount, 5);
        });

        test('8.8 admin switches a restaurant off, then sends it back to review: customers can no longer order; approving again restores it', async () => {
            expect(await ADM('PATCH', `/restaurants/${S.restaurantId}/status`, { status: false }), 200, 'stop accepting');
            const closed = await CUST('POST', '/orders', { body: { ...S.cartBody(), paymentMethod: 'cash', note: 'closed' }, headers: { 'idempotency-key': 'journey-closed' } });
            assert.equal(closed.status, 400);
            assert.match(closed.body.message, /not accepting orders/);
            expect(await ADM('PATCH', `/restaurants/${S.restaurantId}/status`, { status: true }), 200, 'accept again');
            expect(await ADM('PATCH', `/restaurants/${S.restaurantId}/reject`, { reason: 'Licence under review' }), 200, 'reject');
            assert.equal((await call('GET', `/food/restaurant/restaurants/${S.restaurantId}`)).status, 404, 'hidden from customers');
            const r = await CUST('POST', '/orders', { body: { ...S.cartBody(), paymentMethod: 'cash', note: 'gone' }, headers: { 'idempotency-key': 'journey-gone' } });
            assert.ok(r.status >= 400 && r.status < 500, `${r.status}`);
            expect(await ADM('PATCH', `/restaurants/${S.restaurantId}/approve`, {}), 200, 'approve again');
            assert.equal((await call('GET', `/food/restaurant/restaurants/${S.restaurantId}`)).status, 200);
            assert.equal(await FoodOrder.countDocuments(), 7, 'no order was created while it was off');
        });

        test('8.9 cancellation policy changes the refund: a fee and a 50% food charge are quoted before, taken exactly, and an edit afterwards does not touch the order', async () => {
            expect(await ADM('PUT', '/order-cancellation', { feeFlat: 10, restaurantCompensationPercent: 50 }), 200, 'policy on');
            const placed = expect(await CUST('POST', '/orders', { body: { ...S.cartBody(), paymentMethod: 'razorpay', note: 'policy order' }, headers: { 'idempotency-key': 'journey-policy-1' } }), 201, 'place online');
            const { order, razorpay } = placed.data;
            gw.capture(razorpay.orderId, 'pay_policy_1', order.pricing.total);
            expect(await CUST('POST', '/orders/verify-payment', { body: { orderId: order._id, razorpayOrderId: razorpay.orderId, razorpayPaymentId: 'pay_policy_1', razorpaySignature: `sig:${razorpay.orderId}:pay_policy_1` } }), 200, 'verify');
            expect(await REST('PATCH', `/orders/${order._id}/status`, { body: { orderStatus: 'preparing' } }), 200, 'preparing');
            // the policy is edited AFTER the order was placed: this order must not feel it
            expect(await ADM('PUT', '/order-cancellation', { feeFlat: 0, restaurantCompensationPercent: 100 }), 200, 'policy back to default');
            const food = Math.round((order.pricing.subtotal + order.pricing.tax) * 100);
            const comp = Math.round(food * 0.5);
            const quote = expect(await CUST('GET', `/orders/${order._id}/cancel-quote`), 200, 'quote').data.quote;
            assert.equal(quote.fee, 10);
            assert.equal(Math.round(quote.restaurantCompensation * 100), comp);
            assert.equal(Math.round(quote.refundAmount * 100), Math.round(order.pricing.total * 100) - 1000 - comp);
            const before = gw.refunds.length;
            const c = expect(await CUST('PATCH', `/orders/${order._id}/cancel`, { body: { reason: 'journey policy' } }), 200, 'cancel');
            assert.equal(c.data.refund.amount, quote.refundAmount, 'the refund is what the customer was shown');
            assert.equal(gw.refunds.length, before + 1);
            assert.equal(gw.refunds.at(-1).rupees, quote.refundAmount);
            const d = await orderDoc(order._id);
            assert.equal(d.cancellationResult.feePaise, 1000);
            assert.equal(d.cancellationPolicy.version, 3, 'placed under policy version 3 (the 1.7 edits were versions 1 and 2)');
            const legs = await LedgerEntry.find({ orderId: order._id }).lean();
            const bal = {};
            for (const l of legs) bal[l.account] = (bal[l.account] || 0) + (l.direction === 'credit' ? l.amountPaise : -l.amountPaise);
            assert.equal(bal.escrow, 0, 'every paisa of the order is accounted for');
            assert.equal(bal.platform, 1000, 'the fee goes to the platform');
            assert.equal(bal.restaurant, comp, 'the restaurant is compensated for the food');
        });
        test('8.10 wallet: top-up through the gateway (verified twice, credited once), pay an order from the wallet, cancel it and get the money back', async () => {
            const o = expect(await CUST('POST', '/user/wallet/topup/order', { body: { amount: 1000 } }), 200, 'top-up order');
            assert.equal(o.data.razorpay.amount, 100000);
            const rz = o.data.razorpay;
            gw.capture(rz.orderId, 'pay_journey_topup', 1000);
            const body = { razorpayOrderId: rz.orderId, razorpayPaymentId: 'pay_journey_topup', razorpaySignature: `sig:${rz.orderId}:pay_journey_topup`, amount: 1000 };
            assert.equal(expect(await CUST('POST', '/user/wallet/topup/verify', { body }), 200, 'verify').data.wallet.balance, 1000);
            assert.equal(expect(await CUST('POST', '/user/wallet/topup/verify', { body }), 200, 'verify again').data.alreadyCredited, true);
            const w0 = expect(await CUST('GET', '/user/wallet'), 200, 'wallet').data.wallet;
            assert.equal(w0.balance, 1000);
            assert.equal(w0.transactions.length, 1);

            const r = expect(await CUST('POST', '/orders', { body: { ...S.cartBody(), paymentMethod: 'wallet', note: 'wallet order' }, headers: { 'idempotency-key': 'journey-wallet-1' } }), 201, 'wallet order');
            const order = r.data.order;
            assert.equal(order.payment.status, 'paid');
            const after = (await CUST('GET', '/user/wallet')).data.wallet;
            assert.equal(Math.round(after.balance * 100), 100000 - Math.round(order.pricing.total * 100));
            assert.equal(after.transactions[0].type, 'deduction');

            const c = expect(await CUST('PATCH', `/orders/${order._id}/cancel`, { body: { reason: 'wallet refund check' } }), 200, 'cancel');
            assert.equal(c.data.refund.amount, order.pricing.total);
            await CUST('PATCH', `/orders/${order._id}/cancel`, { body: {} });
            const back = (await CUST('GET', '/user/wallet')).data.wallet;
            assert.equal(back.balance, 1000, 'refunded once');
            assert.deepEqual(back.transactions.map((t) => t.type), ['refund', 'deduction', 'addition']);

            // signing out ends the customer's refresh token
            expect(await call('POST', '/food/auth/logout', { body: { refreshToken: S.custRefresh } }), 200, 'logout');
            assert.equal((await call('POST', '/food/auth/refresh-token', { body: { refreshToken: S.custRefresh } })).status, 401);
        });
    });
});
