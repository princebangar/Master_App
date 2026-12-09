import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { startTestDb } from './helpers/testDb.js';
import { startPartnerApp, multipart, PNG, PDF } from './helpers/partnerHarness.js';
import { makeRestaurant, makeItem, makeCategory } from './helpers/foodFactories.js';
import { signAccessToken } from '../src/core/auth/token.js';
import { FoodRestaurant } from '../src/verticals/food/domains/restaurants/restaurant.model.js';
import { FoodCategory } from '../src/verticals/food/domains/menu/category.model.js';
import { FoodItem } from '../src/verticals/food/domains/menu/food.model.js';
import { FoodAddon } from '../src/verticals/food/domains/menu/addon.model.js';
import { FoodOffer } from '../src/verticals/food/domains/offers/offers.models.js';
import { FoodOrder } from '../src/engines/commerce/orders/order.model.js';
import { FoodServiceRadiusSettings } from '../src/verticals/food/domains/admin/pricingConfig.models.js';
import { FoodFeeSettings } from '../src/verticals/food/domains/admin/feeSettings.model.js';
import { Wallet, WalletTransaction, creditWallet, getBalancePaise } from '../src/core/wallet/wallet.js';
import { LedgerEntry, accountBalance } from '../src/core/ledger/ledger.js';
import { PayoutRequest, resolvePayout } from '../src/core/wallet/payout.js';
import { SupportTicket } from '../src/core/support/tickets.js';
import { Notification, notify } from '../src/core/notifications/inbox.js';
import { IdempotencyKey } from '../src/core/idempotency/idempotency.js';
import { Counter } from '../src/core/counters/counter.js';
import { OtpChallenge } from '../src/core/otp/otp.js';
import { AuthSession } from '../src/core/auth/sessions.js';
import { PlatformSetting } from '../src/core/settings/setting.model.js';
import { Customer } from '../src/core/customers/customer.model.js';
import { settings } from '../src/core/settings/resolver.js';

const BANK = { accountHolderName: 'Ravi Kumar', accountNumber: '123456789012', ifscCode: 'HDFC0001234', accountType: 'current' };
const longAgo = () => new Date(Date.now() - 3 * 24 * 3600_000);

describe('restaurant partner: everyday work (real app, real replica set)', () => {
    let db; let app; let a; let b; let ta; let tb;
    before(async () => {
        db = await startTestDb();
        await Promise.all([FoodRestaurant.init(), FoodOffer.init(), PayoutRequest.init(), Wallet.init(), WalletTransaction.init(), LedgerEntry.init(), SupportTicket.init(),
            Notification.init(), IdempotencyKey.init(), Counter.init(), OtpChallenge.init(), AuthSession.init(), FoodOrder.init(), FoodCategory.init(), FoodItem.init()]);
        app = await startPartnerApp();
    }, { timeout: 180000 });
    after(async () => { await app?.close(); await db?.stop(); });

    beforeEach(async () => {
        await db.clear();
        settings.invalidateCache();
        app.sent.length = 0;
        a = await makeRestaurant({ restaurantName: 'Spice Garden', ownerEmail: 'a@example.com', ownerPhone: '9811111111', primaryContactNumber: '9811111111', ...BANK, bankUpdatedAt: longAgo(), city: 'Indore', addressLine1: '12 MG Road' });
        b = await makeRestaurant({ restaurantName: 'Other Place', ownerPhone: '9822222222' });
        ta = signAccessToken({ userId: String(a._id), role: 'RESTAURANT' });
        tb = signAccessToken({ userId: String(b._id), role: 'RESTAURANT' });
    });

    const A = (method, path, opts = {}) => app.call(method, `/food/restaurant${path}`, { auth: ta, ...opts });
    const B = (method, path, opts = {}) => app.call(method, `/food/restaurant${path}`, { auth: tb, ...opts });
    const fund = (id, paise, key = `seed:${id}:${paise}`) => creditWallet('RESTAURANT', id, paise, { key });
    const code = (r) => r.body?.code ?? r.body?.error?.code;

    // ====================================================================================================== profile
    describe('profile', () => {
        test('GET /current has the shape the app reads', async () => {
            const r = await A('GET', '/current');
            const d = r.body.data.restaurant;
            assert.equal(r.status, 200);
            assert.equal(d.name, 'Spice Garden');
            assert.match(d.restaurantId, /^REST[0-9A-F]{6}$/);
            assert.equal(d.accountNumber, '123456789012');
            assert.equal(d.portalPassword, undefined);
            assert.equal(d.commissionPercent, undefined, 'admin-only fields do not leak');
        });

        test('PATCH /profile changes what is allowed and silently ignores what is not', async () => {
            const r = await A('PATCH', '/profile', { body: { ownerName: 'New Owner', cuisines: ['Pizza', 'Pasta'], status: 'rejected', commissionPercent: 0, rating: 5, ownerPhone: '9000000000', approvedAt: '2020-01-01', _id: String(b._id), serviceRadiusKm: 3, isAcceptingOrders: false } });
            assert.equal(r.status, 200, r.text);
            const doc = await FoodRestaurant.findById(a._id).lean();
            assert.equal(doc.ownerName, 'New Owner');
            assert.deepEqual(doc.cuisines, ['Pizza', 'Pasta']);
            assert.equal(doc.status, 'approved');
            assert.equal(doc.rating, 0);
            assert.equal(doc.ownerPhone, '9811111111');
            assert.equal(doc.serviceRadiusKm, null, 'the radius has its own endpoint with a ceiling');
            assert.equal(doc.isAcceptingOrders, true);
            assert.equal((await FoodRestaurant.findById(b._id).lean()).ownerName, 'Owner', 'the other restaurant is untouched');
        });

        test('an empty or unknown-only body is a 400; invalid values are 400s', async () => {
            assert.equal((await A('PATCH', '/profile', { body: {} })).status, 400);
            assert.equal((await A('PATCH', '/profile', { body: { status: 'approved', foo: 1 } })).status, 400);
            for (const body of [{ ownerEmail: 'nope' }, { restaurantName: 'x' }, { cuisines: Array(40).fill('a') }, { accountNumber: '12' }, { ifscCode: 'x' }, { upiId: 'bad' }, { openingTime: '25:00' }, { location: { latitude: 99, longitude: 10 } }]) {
                assert.equal((await A('PATCH', '/profile', { body })).status, 400, JSON.stringify(body));
            }
        });

        test('the location update keeps the address and the 2dsphere point in step', async () => {
            const r = await A('PATCH', '/profile', { body: { location: { latitude: 22.7, longitude: 75.8, formattedAddress: 'Near Palasia' } } });
            assert.equal(r.status, 200, r.text);
            const doc = await FoodRestaurant.findById(a._id).lean();
            assert.deepEqual(doc.location.coordinates, [75.8, 22.7]);
            assert.equal(doc.location.formattedAddress, 'Near Palasia');
            assert.equal((await A('PATCH', '/profile', { body: { location: { latitude: 22.7 } } })).status, 400, 'half a point');
        });

        test('images: our own links pass; an outside link, a private document as a photo, and junk do not', async () => {
            const up = await app.call('POST', '/uploads/image', { auth: ta, mp: multipart({ folder: 'restaurant' }, [{ name: 'file', buffer: PNG }]) });
            assert.equal(up.status, 201);
            const ok = await A('PATCH', '/profile', { body: { profileImage: up.body.data.url, menuImages: [up.body.data.url] } });
            assert.equal(ok.status, 200, ok.text);
            assert.deepEqual(ok.body.data.restaurant.profileImage, { url: up.body.data.url, publicId: '' });
            for (const bad of ['https://evil.example/a.png', 'javascript:alert(1)', { url: 'http://169.254.169.254/' }, 'private/x/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png']) {
                assert.equal((await A('PATCH', '/profile', { body: { profileImage: bad } })).status, 400, JSON.stringify(bad));
            }
            assert.equal((await A('PATCH', '/profile', { body: { menuImages: Array(11).fill(up.body.data.url) } })).status, 200, 'duplicates collapse');
        });

        test('profile image upload (multipart) sets it; a non-image is refused', async () => {
            const r = await A('POST', '/profile/profile-image', { mp: multipart({}, [{ name: 'file', buffer: PNG }]) });
            assert.equal(r.status, 200, r.text);
            assert.match(r.body.data.profileImage.url, /\/api\/v1\/files\/public\//);
            assert.match((await FoodRestaurant.findById(a._id).lean()).profileImage, /files\/public/);
            assert.equal((await A('POST', '/profile/profile-image', { mp: multipart({}, [{ name: 'file', buffer: PDF, type: 'application/pdf' }]) })).status, 400);
            assert.equal((await A('POST', '/profile/profile-image', { mp: multipart({}, [{ name: 'other', buffer: PNG }]) })).status, 400);
            const cover = await A('POST', '/profile/cover-images', { mp: multipart({}, [{ name: 'files', buffer: PNG }, { name: 'files', buffer: PNG }]) });
            assert.equal(cover.body.data.coverImages.length, 2);
            assert.equal((await FoodRestaurant.findById(a._id).lean()).status, 'approved', 'new photos do not take the restaurant offline');
        });

        test('availability: only a real boolean; the toggle is visible on the public timings', async () => {
            assert.equal((await A('PATCH', '/availability', { body: { isAcceptingOrders: 'yes' } })).status, 400);
            assert.equal((await A('PATCH', '/availability', { body: {} })).status, 400);
            const r = await A('PATCH', '/availability', { body: { isAcceptingOrders: false } });
            assert.equal(r.body.data.isAcceptingOrders, false);
            const pub = await app.call('GET', `/food/restaurant/restaurants/${a._id}/outlet-timings`);
            assert.equal(pub.body.data.isAcceptingOrders, false);
        });

        test('rush mode: saved on the server, shown on the owner record, and it lengthens the delivery time customers see (the stored time never changes)', async () => {
            await FoodRestaurant.updateOne({ _id: a._id }, { $set: { estimatedDeliveryTime: '30 mins', estimatedDeliveryTimeMinutes: 30, status: 'approved' } });
            const listed = async () => (await app.call('GET', `/food/restaurant/restaurants/${a._id}`)).body.data;
            assert.equal((await A('PATCH', '/rush-mode', { body: {} })).status, 400, 'a real boolean is required');
            assert.equal((await A('PATCH', '/rush-mode', { body: { active: 'yes' } })).status, 400);
            for (const bad of [4, 61, 12.5, 'abc']) assert.equal((await A('PATCH', '/rush-mode', { body: { active: true, extraMinutes: bad } })).status, 400, `extraMinutes ${bad}`);
            assert.equal((await FoodRestaurant.findById(a._id).lean()).rushMode?.active ?? false, false, 'a refused request changes nothing');

            const on = await A('PATCH', '/rush-mode', { body: { active: true } });
            assert.equal(on.status, 200, on.text);
            assert.equal(on.body.data.isRushMode, true);
            assert.equal(on.body.data.rushExtraMinutes, 15, 'default extra is 15 minutes');
            assert.equal((await A('GET', '/current')).body.data.restaurant.isRushMode, true, 'still on after the app reloads');
            let pub = await listed();
            assert.equal(pub.estimatedDeliveryTimeMinutes, 45);
            assert.equal(pub.estimatedDeliveryTime, '45 mins');
            assert.equal(pub.isRush, true);
            assert.equal(pub.rushMode, undefined, 'internal field is not leaked');
            assert.equal((await FoodRestaurant.findById(a._id).lean()).estimatedDeliveryTimeMinutes, 30, 'the base time is untouched');

            assert.equal((await A('PATCH', '/rush-mode', { body: { active: true, extraMinutes: 25 } })).body.data.rushExtraMinutes, 25);
            assert.equal((await listed()).estimatedDeliveryTimeMinutes, 55);

            const off = await A('PATCH', '/rush-mode', { body: { active: false } });
            assert.equal(off.body.data.isRushMode, false);
            pub = await listed();
            assert.equal(pub.estimatedDeliveryTimeMinutes, 30);
            assert.notEqual(pub.isRush, true);
        });

        test('dining settings are bounded', async () => {
            assert.equal((await A('PATCH', '/dining-settings', { body: { isEnabled: true, maxGuests: 8 } })).status, 200);
            assert.equal((await A('PATCH', '/dining-settings', { body: { maxGuests: 9999 } })).status, 400);
            assert.equal((await FoodRestaurant.findById(a._id).lean()).diningSettings.maxGuests, 8);
        });
    });

    // ====================================================================================================== timings, radius, tax
    describe('outlet timings, delivery radius, tax', () => {
        const week = (over = {}) => Object.fromEntries(['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map((d) => [d, { isOpen: true, openingTime: '09:00', closingTime: '22:00', ...(over[d] || {}) }]));

        test('timings are saved per day and the single-window fields the customer app reads stay in step', async () => {
            const put = await A('PUT', '/outlet-timings', { body: { outletTimings: week({ Sunday: { isOpen: false }, Monday: { openingTime: '07:30' }, Friday: { closingTime: '23:45' } }) } });
            assert.equal(put.status, 200, put.text);
            const get = await A('GET', '/outlet-timings');
            assert.equal(get.body.data.outletTimings.Sunday.isOpen, false);
            assert.equal(get.body.data.outletTimings.Monday.openingTime, '07:30');
            const doc = await FoodRestaurant.findById(a._id).lean();
            assert.equal(doc.openingTime, '07:30');
            assert.equal(doc.closingTime, '23:45');
            assert.equal(doc.openDays.length, 6);
            const pub = await app.call('GET', `/food/restaurant/restaurants/${a._id}/outlet-timings`);
            assert.equal(pub.body.data.openingTime, '07:30');
        });

        test('bad timings are refused and change nothing', async () => {
            const before = await FoodRestaurant.findById(a._id).lean();
            for (const body of [{ outletTimings: week({ Monday: { openingTime: '25:99' } }) }, { outletTimings: week({ Monday: { openingTime: '10:00', closingTime: '10:00' } }) },
                { outletTimings: { Funday: { isOpen: true, openingTime: '09:00', closingTime: '10:00' } } }, { outletTimings: week({ Monday: { openingTime: '' } }) }, {}, { outletTimings: 'x' }]) {
                assert.equal((await A('PUT', '/outlet-timings', { body })).status, 400, JSON.stringify(body).slice(0, 80));
            }
            assert.deepEqual((await FoodRestaurant.findById(a._id).lean()).outletTimings, before.outletTimings);
        });

        test('a store with no saved timings reports defaults from its single window', async () => {
            await FoodRestaurant.updateOne({ _id: a._id }, { $set: { openingTime: '10:00', closingTime: '20:00', openDays: ['Monday'] } });
            const g = (await A('GET', '/outlet-timings')).body.data.outletTimings;
            assert.deepEqual(g.Monday, { isOpen: true, openingTime: '10:00', closingTime: '20:00' });
            assert.equal(g.Tuesday.isOpen, false);
        });

        test('service radius: the platform ceiling holds, blank clears, junk is refused', async () => {
            await FoodServiceRadiusSettings.create({ key: 'default', maxRadiusKm: 12 });
            const ok = await A('PUT', '/service-radius', { body: { serviceRadiusKm: 8 } });
            assert.equal(ok.status, 200, ok.text);
            assert.equal(ok.body.data.serviceRadiusKm, 8);
            for (const v of [13, 0.2, 'abc', [5], true, { $gt: 1 }, -3]) assert.equal((await A('PUT', '/service-radius', { body: { serviceRadiusKm: v } })).status, 400, JSON.stringify(v));
            assert.equal((await FoodRestaurant.findById(a._id).lean()).serviceRadiusKm, 8);
            const cleared = await A('PUT', '/service-radius', { body: { serviceRadiusKm: null } });
            assert.equal(cleared.body.data.serviceRadiusKm, null);
            assert.equal(cleared.body.data.radiusKm, 12, 'back to the platform radius');
            assert.equal((await A('GET', '/service-radius')).body.data.maxRadiusKm, 12);
        });

        test('tax setting needs a real boolean and reports the platform GST rate', async () => {
            await FoodFeeSettings.create({ platformFee: 10, gstRate: 5, platformFeeGstRate: 18 });
            assert.equal((await A('PUT', '/tax-settings', { body: { priceIncludesGst: 'true' } })).status, 400);
            const r = await A('PUT', '/tax-settings', { body: { priceIncludesGst: true } });
            assert.deepEqual(r.body.data, { priceIncludesGst: true, gstRate: 5 });
            assert.equal((await A('GET', '/tax-settings')).body.data.priceIncludesGst, true);
        });

        test('commission is shown, never set, by the restaurant', async () => {
            await FoodRestaurant.updateOne({ _id: a._id }, { $set: { commissionPercent: 12 } });
            assert.deepEqual((await A('GET', '/commission')).body.data, { commissionType: 'percentage', commissionValue: 12, commissionLabel: '12%' });
            assert.equal((await A('PUT', '/commission', { body: { commissionValue: 0 } })).status, 404, 'there is no way to write it');
            assert.equal((await FoodRestaurant.findById(a._id).lean()).commissionPercent, 12);
        });
    });

    // ====================================================================================================== documents
    describe('compliance documents', () => {
        test('a change waits for review while the stored documents (and the outlet) stay as they were', async () => {
            await FoodRestaurant.updateOne({ _id: a._id }, { $set: { panNumber: 'ABCDE1234F', nameOnPan: 'Ravi', fssaiNumber: '12345678901234', fssaiExpiry: new Date('2030-01-01') } });
            const g = (await A('GET', '/documents')).body.data;
            assert.ok(g.fields.includes('panImage') && g.labels.panNumber);
            assert.equal(g.values.panNumber, 'ABCDE1234F');
            assert.equal(g.values.fssaiExpiry, '2030-01-01');
            assert.equal(g.review.status, 'none');

            // the form sends every field, blank ones included
            const body = Object.fromEntries(g.fields.map((f) => [f, g.values[f]]));
            const r = await A('PUT', '/documents', { body: { ...body, fssaiNumber: '99999999999999', gstNumber: '', gstLegalName: '' } });
            assert.equal(r.status, 200, r.text);
            assert.equal(r.body.data.review.status, 'pending');
            assert.equal(r.body.data.review.changes.fssaiNumber, '99999999999999');
            assert.deepEqual(Object.keys(r.body.data.review.changes), ['fssaiNumber']);
            const doc = await FoodRestaurant.findById(a._id).lean();
            assert.equal(doc.fssaiNumber, '12345678901234', 'the approved value is unchanged until an admin accepts');
            assert.equal(doc.status, 'approved');
            assert.equal(doc.documentReview.status, 'pending');
        });

        test('a turned-down request shows the admin reason and what was sent; fixing one field adds to it and sends it back for review', async () => {
            await FoodRestaurant.updateOne({ _id: a._id }, { $set: { panNumber: 'ABCDE1234F', nameOnPan: 'Ravi', fssaiNumber: '12345678901234', fssaiExpiry: new Date('2030-01-01') } });
            assert.equal((await A('PUT', '/documents', { body: { fssaiNumber: '99999999999999', panNumber: 'ZZZZZ9999Z' } })).status, 200);
            // the admin turns it down, with a reason
            await FoodRestaurant.updateOne({ _id: a._id }, { $set: { 'documentReview.status': 'rejected', 'documentReview.rejectionReason': 'FSSAI number does not match the certificate', 'documentReview.reviewedAt': new Date() } });
            const g = (await A('GET', '/documents')).body.data;
            assert.equal(g.review.status, 'rejected');
            assert.equal(g.review.reason, 'FSSAI number does not match the certificate', 'the owner sees why');
            assert.deepEqual(Object.keys(g.review.changes).sort(), ['fssaiNumber', 'panNumber'], 'and what they had sent');
            const fix = await A('PUT', '/documents', { body: { fssaiNumber: '88888888888888' } });
            assert.equal(fix.status, 200, fix.text);
            assert.equal(fix.body.data.review.status, 'pending');
            assert.deepEqual(Object.keys(fix.body.data.review.changes).sort(), ['fssaiNumber', 'panNumber'], 'the first change is kept, not dropped');
            assert.equal(fix.body.data.review.changes.fssaiNumber, '88888888888888');
            assert.equal((await FoodRestaurant.findById(a._id).lean()).documentReview.rejectionReason || '', '', 'the old reason is cleared');
            assert.equal((await FoodRestaurant.findById(a._id).lean()).fssaiNumber, '12345678901234', 'nothing is on file until an admin approves');
        });

        test('nothing changed, bad numbers, an expired licence and foreign images are refused', async () => {
            assert.equal((await A('PUT', '/documents', { body: {} })).status, 400);
            for (const body of [{ panNumber: 'bad' }, { gstNumber: 'bad' }, { fssaiNumber: '12' }, { fssaiExpiry: '2001-01-01' }, { panImage: 'https://evil.example/a.png' }, { gstRegistered: true }]) {
                assert.equal((await A('PUT', '/documents', { body })).status, 400, JSON.stringify(body));
            }
        });

        test('a new photo through the uploader is accepted and stored privately', async () => {
            const up = await app.call('POST', '/food/restaurant/upload-attachment', { mp: multipart({ folder: 'documents' }, [{ name: 'file', buffer: PNG }]) });
            const r = await A('PUT', '/documents', { body: { panImage: up.body.data.url } });
            assert.equal(r.status, 200, r.text);
            const doc = await FoodRestaurant.findById(a._id).lean();
            assert.match(doc.documentReview.changes.panImage, /^private\//);
            const priv = r.body.data.review.changes.panImage;
            assert.match(priv, /files\/private\?key=/);
            const file = await app.call('GET', new URL(priv, 'http://x').pathname.replace('/api/v1', '') + new URL(priv, 'http://x').search);
            assert.equal(file.status, 200);
            assert.equal((await app.call('GET', '/files/private?key=private/x/y.png&exp=9999999999999&sig=bad')).status, 403);
        });
    });

    // ====================================================================================================== login number
    describe('changing the login number', () => {
        test('code to the NEW number, then it moves; old sessions are signed out', async () => {
            const login = (await app.call('POST', '/food/auth/restaurant/request-otp', { body: { phone: '9811111111' } }), await app.call('POST', '/food/auth/restaurant/verify-otp', { body: { phone: '9811111111', otp: app.lastCode() } }));
            assert.ok(login.body.data.accessToken);
            const req = await A('POST', '/profile/phone/request-otp', { body: { phone: '9833333333' } });
            assert.equal(req.status, 200, req.text);
            assert.equal(app.sent.at(-1).phone, '9833333333');
            const wrong = await A('POST', '/profile/phone/verify', { body: { phone: '9833333333', otp: app.lastCode() === '0000' ? '1111' : '0000' } });
            assert.equal(wrong.status, 400);
            const ok = await A('POST', '/profile/phone/verify', { body: { phone: '9833333333', otp: app.lastCode() } });
            assert.equal(ok.status, 200, ok.text);
            const doc = await FoodRestaurant.findById(a._id).lean();
            assert.equal(doc.ownerPhone, '9833333333');
            assert.equal(doc.ownerPhoneLast10, '9833333333');
            assert.equal((await app.call('POST', '/food/auth/refresh-token', { body: { refreshToken: login.body.data.refreshToken } })).status, 401);
        });

        test('a number that belongs to another restaurant, the same number, and a code for a different number are refused', async () => {
            assert.equal((await A('POST', '/profile/phone/request-otp', { body: { phone: '9822222222' } })).status, 409);
            assert.equal((await A('POST', '/profile/phone/request-otp', { body: { phone: '9811111111' } })).status, 400);
            assert.equal((await A('POST', '/profile/phone/request-otp', { body: { phone: 'x' } })).status, 400);
            await A('POST', '/profile/phone/request-otp', { body: { phone: '9844444444' } });
            const code = app.lastCode();
            assert.equal((await A('POST', '/profile/phone/verify', { body: { phone: '9855555555', otp: code } })).status, 400, 'the code is for 9844444444 only');
            assert.equal((await B('POST', '/profile/phone/verify', { body: { phone: '9844444444', otp: code } })).status, 400, 'and for the restaurant that asked');
        });
    });

    // ====================================================================================================== menu
    describe('categories', () => {
        test('create, list (with counts and edit rights), rename, hide, delete', async () => {
            const global = await makeCategory({ name: 'Starters' });
            const c = await A('POST', '/categories', { body: { name: 'Biryani', foodTypeScope: 'Both', sortOrder: 2 } });
            assert.equal(c.status, 201, c.text);
            assert.equal(c.body.data.category.approvalStatus, 'pending');
            const id = c.body.data.category.id;
            await makeItem(a._id, { categoryId: id });

            const list = (await A('GET', '/categories', { query: {} })).body.data.categories;
            assert.deepEqual(list.map((x) => x.name).sort(), ['Biryani', 'Starters']);
            const withCounts = (await app.call('GET', '/food/restaurant/categories?withCounts=true&includeInactive=true', { auth: ta })).body.data.categories;
            const mine = withCounts.find((x) => x.name === 'Biryani');
            assert.equal(mine.itemCount, 1);
            assert.equal(mine.canEdit, true);
            assert.equal(mine.canDelete, false, 'it has a dish');
            assert.equal(withCounts.find((x) => x.name === 'Starters').canEdit, false, 'a platform category is not theirs to edit');
            const compact = (await app.call('GET', '/food/restaurant/categories?compact=true', { auth: ta })).body.data.categories;
            assert.deepEqual(Object.keys(compact[0]).sort(), ['_id', 'id', 'name', 'parentId']);

            const rename = await A('PATCH', `/categories/${id}`, { body: { name: 'Dum Biryani' } });
            assert.equal(rename.body.data.category.approvalStatus, 'pending');
            await FoodCategory.updateOne({ _id: id }, { $set: { approvalStatus: 'approved', isApproved: true } });
            const hide = await A('PATCH', `/categories/${id}`, { body: { isActive: false } });
            assert.equal(hide.body.data.category.approvalStatus, 'approved', 'hiding it needs no new approval');
            assert.equal((await A('DELETE', `/categories/${id}`)).status, 409);
            await FoodItem.deleteMany({});
            assert.equal((await A('DELETE', `/categories/${id}`)).status, 200);
            assert.equal((await A('PATCH', `/categories/${global._id}`, { body: { name: 'Hacked' } })).status, 404);
            assert.equal((await A('DELETE', `/categories/${global._id}`)).status, 404);
            assert.equal((await FoodCategory.findById(global._id).lean()).name, 'Starters');
        });

        test('names are unique per restaurant; sub-categories nest one level; an admin-controlled one is locked', async () => {
            const top = (await A('POST', '/categories', { body: { name: 'Rice' } })).body.data.category;
            assert.equal((await A('POST', '/categories', { body: { name: 'rice' } })).status, 409);
            assert.equal((await B('POST', '/categories', { body: { name: 'Rice' } })).status, 201, 'another restaurant may use the same name');
            const sub = await A('POST', '/categories', { body: { name: 'Biryani', parentId: top.id } });
            assert.equal(sub.status, 201, sub.text);
            assert.equal((await A('POST', '/categories', { body: { name: 'Deeper', parentId: sub.body.data.category.id } })).status, 400, 'two levels only');
            assert.equal((await A('POST', '/categories', { body: { name: 'Lost', parentId: String(new mongoose.Types.ObjectId()) } })).status, 400);
            assert.equal((await A('DELETE', `/categories/${top.id}`)).status, 409, 'has a sub-category');
            await FoodCategory.updateOne({ _id: top.id }, { $set: { globalizedAt: new Date() } });
            assert.equal((await A('PATCH', `/categories/${top.id}`, { body: { name: 'Mine now' } })).status, 403);
            assert.equal((await A('DELETE', `/categories/${top.id}`)).status, 403);
        });

        test('hostile input: empty name, huge name, operators, foreign category ids', async () => {
            for (const body of [{}, { name: '' }, { name: 'x' }, { name: 'n'.repeat(500) }, { name: { $ne: 1 } }, { name: 'ok name', sortOrder: -1 }, { name: 'ok name', foodTypeScope: 'Meat' }]) {
                assert.equal((await A('POST', '/categories', { body })).status, 400, JSON.stringify(body).slice(0, 60));
            }
            const theirs = (await B('POST', '/categories', { body: { name: 'Secret' } })).body.data.category.id;
            assert.equal((await A('PATCH', `/categories/${theirs}`, { body: { name: 'Stolen' } })).status, 404);
            assert.equal((await A('DELETE', `/categories/${theirs}`)).status, 404);
            assert.equal((await A('PATCH', '/categories/not-an-id', { body: { name: 'xx' } })).status, 404);
        });
    });

    describe('dishes', () => {
        const dish = (over = {}) => ({ name: 'Paneer Tikka', description: 'Smoky', basePrice: 220, foodType: 'Veg', isAvailable: true, ...over });

        test('a new dish waits for approval; the price is derived on the server', async () => {
            const cat = (await A('POST', '/categories', { body: { name: 'Starters' } })).body.data.category;
            const r = await A('POST', '/foods', { body: dish({ categoryId: cat.id, price: 1, discountPercent: 10, mrp: 5, approvalStatus: 'approved', rating: 5, restaurantId: String(b._id) }) });
            assert.equal(r.status, 201, r.text);
            const f = r.body.data.food;
            assert.equal(f.approvalStatus, 'pending');
            assert.equal(f.basePrice, 220);
            assert.equal(f.price, 198, '10% standing discount applied to the base');
            assert.equal(String(f.restaurantId), String(a._id), 'always the token restaurant');
            assert.equal(f.categoryName, 'Starters');
            assert.equal(await FoodItem.countDocuments({ restaurantId: b._id }), 0);
        });

        test('prices and fields are validated: zero, negative, text, fractions of paise, huge', async () => {
            for (const over of [{ basePrice: 0 }, { basePrice: -5 }, { basePrice: 'abc' }, { basePrice: 1e9 }, { basePrice: undefined }, { name: '' }, { name: 'x' }, { foodType: 'Meat' }, { discountPercent: 101 }, { minOrderQuantity: 5, maxOrderQuantity: 2 }, { variantsEnabled: true, variants: [] },
                { variants: [{ name: 'Half', price: 100 }, { name: 'half', price: 120 }] }, { variants: [{ name: 'Half', price: 0 }] }, { categoryId: String(new mongoose.Types.ObjectId()) }, { addonIds: [String(new mongoose.Types.ObjectId())] }]) {
                assert.equal((await A('POST', '/foods', { body: dish(over) })).status, 400, JSON.stringify(over));
            }
            assert.equal(await FoodItem.countDocuments(), 0);
            const frac = await A('POST', '/foods', { body: dish({ basePrice: 99.999 }) });
            assert.equal(frac.body.data.food.price, 100, 'rounded to the paisa');
        });

        test('sizes: stored with ids; the dish shows the lowest; an add-on of another restaurant cannot be attached', async () => {
            const mine = await FoodAddon.create({ restaurantId: a._id, draft: { name: 'Raita', price: 20 }, published: { name: 'Raita', price: 20 }, approvalStatus: 'approved' });
            const theirs = await FoodAddon.create({ restaurantId: b._id, draft: { name: 'Cheese', price: 30 }, published: { name: 'Cheese', price: 30 }, approvalStatus: 'approved' });
            const r = await A('POST', '/foods', { body: dish({ basePrice: undefined, variantsEnabled: true, variants: [{ name: 'Half', price: 150, addons: [{ addonId: String(mine._id), price: 15 }] }, { name: 'Full', price: 250 }], addonIds: [String(mine._id)] }) });
            assert.equal(r.status, 201, r.text);
            const f = r.body.data.food;
            assert.equal(f.variants.length, 2);
            assert.ok(f.variants[0].id);
            assert.equal(f.price, 150);
            assert.equal(f.variants[0].addons[0].price, 15);
            const steal = await A('PATCH', `/foods/${f.id}`, { body: { addonIds: [String(theirs._id)] } });
            assert.equal(steal.status, 400);
            const stealVariant = await A('PATCH', `/foods/${f.id}`, { body: { variants: [{ _id: f.variants[0].id, name: 'Half', price: 150, addons: [{ addonId: String(theirs._id) }] }] } });
            assert.equal(stealVariant.status, 400);
            // editing a size keeps its id
            const edit = await A('PATCH', `/foods/${f.id}`, { body: { variants: [{ _id: f.variants[0].id, name: 'Half', price: 160 }, { name: 'Full', price: 250 }] } });
            assert.equal(edit.status, 200, edit.text);
            assert.equal(edit.body.data.food.variants[0].id, f.variants[0].id);
            assert.equal(edit.body.data.food.price, 160);
        });

        test('a pure-veg restaurant cannot add a non-veg dish', async () => {
            await FoodRestaurant.updateOne({ _id: a._id }, { $set: { pureVegRestaurant: true } });
            assert.equal((await A('POST', '/foods', { body: dish({ foodType: 'Non-Veg' }) })).status, 400);
            const d = dish(); delete d.foodType;
            assert.equal((await A('POST', '/foods', { body: d })).body.data.food.foodType, 'Veg');
        });

        test('edits: stock applies at once; every other change to a live dish waits for the admin while it keeps selling', async () => {
            const f = await makeItem(a._id, { name: 'Dal', price: 100, basePrice: 100, approvalStatus: 'approved', foodType: 'Veg' });
            const price = await A('PATCH', `/foods/${f._id}`, { body: { basePrice: 120, isAvailable: false, isRecommended: true, preparationTime: '15 mins', maxOrderQuantity: 5, packagingCharge: { isEnabled: true, amount: 10, unitsPerCharge: 2 } } });
            assert.equal(price.status, 200, price.text);
            assert.equal(price.body.data.food.approvalStatus, 'approved');
            assert.equal(price.body.data.food.price, 120);
            assert.equal(price.body.data.food.isAvailable, false);
            assert.equal(price.body.data.food.packagingCharge.amount, 10);
            const rename = await A('PATCH', `/foods/${f._id}`, { body: { name: 'Dal Makhani' } });
            assert.equal(rename.body.data.food.approvalStatus, 'approved', 'the live dish keeps selling');
            assert.equal(rename.body.data.food.review.status, 'pending');
            assert.equal(rename.body.data.food.name, 'Dal Makhani', 'the owner sees what they sent');
            const live = await FoodItem.findById(f._id).lean();
            assert.deepEqual([live.name, live.price, live.isAvailable], ['Dal', 100, false], 'live: old name and price, stock applied at once');
            assert.equal((await A('PATCH', `/foods/${f._id}`, { body: {} })).status, 400);
        });

        test('availability schedule is normalised; an all-days-off schedule is refused', async () => {
            const f = await makeItem(a._id, { approvalStatus: 'approved' });
            const ok = await A('PATCH', `/foods/${f._id}`, { body: { availabilitySchedule: { isEnabled: true, days: { Monday: { isAvailable: true, startTime: '09:00', endTime: '12:00' } } } } });
            assert.equal(ok.status, 200, ok.text);
            assert.equal(ok.body.data.food.availabilitySchedule.days.length, 7);
            const off = Object.fromEntries(['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map((d) => [d, { isAvailable: false }]));
            assert.equal((await A('PATCH', `/foods/${f._id}`, { body: { availabilitySchedule: { isEnabled: true, days: off } } })).status, 400);
        });

        test('ownership: another restaurant\'s dish is a 404 to read-modify-delete; its id in the body is ignored', async () => {
            const theirs = await makeItem(b._id, { name: 'Their Dish', approvalStatus: 'approved' });
            assert.equal((await A('PATCH', `/foods/${theirs._id}`, { body: { basePrice: 1 } })).status, 404);
            assert.equal((await A('DELETE', `/foods/${theirs._id}`)).status, 404);
            assert.equal((await A('PATCH', '/foods/nope', { body: { basePrice: 1 } })).status, 404);
            assert.equal((await FoodItem.findById(theirs._id).lean()).price, 100);
            const sug = await A('POST', '/foods', { body: dish({ suggestedItemIds: [String(theirs._id)] }) });
            assert.equal(sug.status, 400, 'cannot suggest someone else\'s dish');
        });

        test('a double tap on Save makes one dish; the same dish under a category twice is refused', async () => {
            const body = dish();
            const rs = await Promise.all([A('POST', '/foods', { body }), A('POST', '/foods', { body })]);
            assert.equal(rs.filter((r) => r.status === 201).length, 1);
            assert.equal(await FoodItem.countDocuments({ restaurantId: a._id }), 1);
            const again = await A('POST', '/foods', { body, headers: { 'idempotency-key': 'k-other' } });
            assert.equal(again.status, 409);
        });

        test('GET /menu: sections with sub-sections, every status visible to the owner, nothing of another restaurant', async () => {
            const rice = await FoodCategory.create({ name: 'Rice', restaurantId: a._id });
            const bir = await FoodCategory.create({ name: 'Biryani', restaurantId: a._id, parentId: rice._id });
            await makeItem(a._id, { name: 'Veg Biryani', categoryId: bir._id, approvalStatus: 'pending' });
            await makeItem(a._id, { name: 'Steamed Rice', categoryId: rice._id, approvalStatus: 'approved' });
            await makeItem(a._id, { name: 'No Category' });
            await makeItem(b._id, { name: 'Not Mine' });
            const m = (await A('GET', '/menu')).body.data;
            const sections = m.menu.sections;
            assert.deepEqual(m.sections, sections);
            const riceSec = sections.find((s) => s.name === 'Rice');
            assert.equal(riceSec.items[0].name, 'Steamed Rice');
            assert.equal(riceSec.subsections[0].items[0].approvalStatus, 'pending');
            assert.ok(sections.find((s) => s.name === 'Others').items.some((i) => i.name === 'No Category'));
            assert.ok(!JSON.stringify(m).includes('Not Mine'));
            assert.equal((await A('PATCH', '/menu', { body: { sections: [] } })).status, 400, 'an empty whole-menu save is refused (the save itself is tested in food.partner.extras)');
        });

        test('delete a dish', async () => {
            const f = await makeItem(a._id);
            assert.equal((await A('DELETE', `/foods/${f._id}`)).status, 200);
            assert.equal(await FoodItem.countDocuments({ _id: f._id }), 0);
        });
    });

    describe('add-ons (item-extras)', () => {
        test('create waits for approval; editing keeps the approved price live until the new one is approved', async () => {
            const c = await A('POST', '/item-extras', { body: { name: 'Extra Cheese', price: 30, description: 'Grated' } });
            assert.equal(c.status, 201, c.text);
            const id = c.body.data.addon.id;
            assert.equal(c.body.data.addon.approvalStatus, 'pending');
            await FoodAddon.updateOne({ _id: id }, { $set: { approvalStatus: 'approved', published: { name: 'Extra Cheese', price: 30 } } });
            const e = await A('PATCH', `/item-extras/${id}`, { body: { price: 45 } });
            assert.equal(e.body.data.addon.price, 45, 'the owner sees what they asked for');
            assert.equal(e.body.data.addon.published.price, 30, 'customers are still charged the approved price');
            assert.equal(e.body.data.addon.approvalStatus, 'pending');
            const toggle = await A('PATCH', `/item-extras/${id}`, { body: { isAvailable: false } });
            assert.equal(toggle.body.data.addon.isAvailable, false);
            const list = (await A('GET', '/item-extras')).body.data;
            assert.equal(list.addons.length, 1);
            assert.equal(list.pagination.total, 1);
        });

        test('validation and ownership; deleting detaches it from dishes', async () => {
            for (const body of [{}, { name: 'x', price: 5 }, { name: 'Cheese', price: -1 }, { name: 'Cheese' }, { name: 'Cheese', price: 'free' }, { name: { $ne: 1 }, price: 1 }]) {
                assert.equal((await A('POST', '/item-extras', { body })).status, 400, JSON.stringify(body));
            }
            const mine = (await A('POST', '/item-extras', { body: { name: 'Dip', price: 10 } })).body.data.addon.id;
            const theirs = (await B('POST', '/item-extras', { body: { name: 'Sauce', price: 10 } })).body.data.addon.id;
            assert.equal((await A('PATCH', `/item-extras/${theirs}`, { body: { price: 1 } })).status, 404);
            assert.equal((await A('DELETE', `/item-extras/${theirs}`)).status, 404);
            const f = await A('POST', '/foods', { body: { name: 'Fries', basePrice: 80, foodType: 'Veg', addonIds: [mine] } });
            assert.deepEqual(f.body.data.food.addonIds.map(String), [mine]);
            assert.equal((await A('DELETE', `/item-extras/${mine}`)).status, 200);
            assert.equal((await FoodItem.findOne({ name: 'Fries' }).lean()).addonIds.length, 0);
            assert.equal((await A('GET', '/item-extras')).body.data.addons.length, 0);
            assert.equal((await A('PATCH', `/item-extras/${mine}`, { body: { price: 1 } })).status, 404, 'a deleted add-on cannot be edited');
        });
    });

    describe('combos, bulk upload, analytics', () => {
        test('are built (no 501 any more); bad input is a clear 4xx, not a crash (full tests in food.partner.extras)', async () => {
            for (const [m, p, want] of [['GET', '/combos', 200], ['POST', '/combos', 400], ['PUT', '/combos/abc', 404], ['GET', '/bulk-upload/template', 200], ['POST', '/bulk-upload', 400], ['GET', '/analytics', 200]]) {
                assert.equal((await A(m, p, { body: m === 'GET' ? undefined : {} })).status, want, `${m} ${p}`);
            }
        });
    });

    // ====================================================================================================== offers
    describe('coupons, buy-one-get-one, free-item ladder', () => {
        const coupon = (over = {}) => ({ couponCode: 'save20', discountType: 'percentage', discountValue: 20, minOrderValue: 200, maxDiscount: 100, usageLimit: 50, perUserLimit: 2, startDate: '2026-01-01', endDate: '2099-12-31', status: 'active', ...over });

        test('create, list, pause, resume, delete; tied to this restaurant and funded by it', async () => {
            const c = await A('POST', '/my-deals', { body: coupon() });
            assert.equal(c.status, 201, c.text);
            const o = c.body.data.offer;
            assert.equal(o.couponCode, 'SAVE20');
            assert.equal(o.restaurantScope, 'selected');
            const doc = await FoodOffer.findById(o.id).lean();
            assert.equal(String(doc.restaurantId), String(a._id));
            assert.equal(doc.createdByRole, 'RESTAURANT');
            assert.equal((await A('GET', '/my-deals')).body.data.offers.length, 1);
            assert.equal((await B('GET', '/my-deals')).body.data.offers.length, 0);
            assert.equal((await A('PATCH', `/my-deals/${o.id}/status`, { body: { status: 'paused' } })).body.data.offer.status, 'paused');
            assert.equal((await A('PATCH', `/my-deals/${o.id}/status`, { body: { status: 'active' } })).body.data.offer.status, 'active');
            assert.equal((await A('PATCH', `/my-deals/${o.id}/status`, { body: { status: 'deleted' } })).status, 400);
            assert.equal((await A('DELETE', `/my-deals/${o.id}`)).status, 200);
        });

        test('what a restaurant must not be able to do with a coupon', async () => {
            const admin = await FoodOffer.create({ couponCode: 'WELCOME', discountType: 'percentage', discountValue: 10, createdByRole: 'ADMIN' });
            assert.equal((await A('POST', '/my-deals', { body: coupon({ couponCode: 'welcome' }) })).status, 409, 'cannot take an admin\'s code');
            assert.equal((await A('PATCH', `/my-deals/${admin._id}/status`, { body: { status: 'inactive' } })).status, 404);
            assert.equal((await A('DELETE', `/my-deals/${admin._id}`)).status, 404);
            const theirs = (await B('POST', '/my-deals', { body: coupon({ couponCode: 'THEIRS' }) })).body.data.offer;
            assert.equal((await A('PATCH', `/my-deals/${theirs.id}/status`, { body: { status: 'inactive' } })).status, 404);
            assert.equal((await A('DELETE', `/my-deals/${theirs.id}`)).status, 404);
            assert.equal((await A('POST', '/my-deals', { body: coupon({ couponCode: 'THEIRS' }) })).status, 409);
            assert.equal((await FoodOffer.findById(theirs.id).lean()).status, 'active');
            // sending scope fields does not widen it
            const sneaky = await A('POST', '/my-deals', { body: coupon({ couponCode: 'SNEAKY', restaurantScope: 'all', createdByRole: 'ADMIN', usedCount: -5, restaurantId: String(b._id) }) });
            const doc = await FoodOffer.findById(sneaky.body.data.offer.id).lean();
            assert.deepEqual([doc.restaurantScope, doc.createdByRole, doc.usedCount, String(doc.restaurantId)], ['selected', 'RESTAURANT', 0, String(a._id)]);
        });

        test('invalid coupons: percentage over 100, zero, text, dates the wrong way round or in the past, odd codes', async () => {
            for (const over of [{ discountValue: 150 }, { discountValue: 0 }, { discountValue: 'lots' }, { discountValue: -5 }, { discountType: 'bogus' }, { couponCode: 'a b' }, { couponCode: 'x' }, { couponCode: '<script>' },
                { startDate: '2026-06-01', endDate: '2026-05-01' }, { endDate: '2001-01-01' }, { startDate: 'not a date' }, { minOrderValue: -1 }, { usageLimit: -2 }, { discountType: 'flat-price', discountValue: 500, minOrderValue: 100 }]) {
                assert.equal((await A('POST', '/my-deals', { body: coupon(over) })).status, 400, JSON.stringify(over));
            }
            assert.equal(await FoodOffer.countDocuments(), 0);
        });

        test('a coupon customers have used can be paused but never deleted; an expired one cannot be re-activated', async () => {
            const o = (await A('POST', '/my-deals', { body: coupon() })).body.data.offer;
            await FoodOffer.updateOne({ _id: o.id }, { $set: { usedCount: 3 } });
            assert.equal((await A('DELETE', `/my-deals/${o.id}`)).status, 409);
            assert.equal((await A('PATCH', `/my-deals/${o.id}/status`, { body: { status: 'paused' } })).status, 200);
            await FoodOffer.updateOne({ _id: o.id }, { $set: { endDate: new Date(Date.now() - 1000) } });
            assert.equal((await A('PATCH', `/my-deals/${o.id}/status`, { body: { status: 'active' } })).status, 400);
        });

        test('a double tap on Create makes one coupon', async () => {
            const body = coupon({ couponCode: 'TWICE' });
            const rs = await Promise.all([A('POST', '/my-deals', { body }), A('POST', '/my-deals', { body })]);
            assert.equal(rs.filter((r) => r.status === 201).length, 1);
            assert.equal(await FoodOffer.countDocuments({ couponCode: 'TWICE' }), 1);
        });

        test('buy-one-get-one: own dishes only, validated, and the flag can flip alone', async () => {
            const mine = await makeItem(a._id, { approvalStatus: 'approved' });
            const theirs = await makeItem(b._id, { approvalStatus: 'approved' });
            const put = await A('PUT', '/bogo-offer', { body: { isActive: true, offers: [{ itemId: String(mine._id), buyQty: 2, getQty: 1, maxFreeUnitsPerOrder: 3 }] } });
            assert.equal(put.status, 200, put.text);
            assert.equal(put.body.data.offer.offers.length, 1);
            // the customer menu carries the badge only while the offer is on
            const badge = async () => (await app.call('GET', `/food/restaurant/restaurants/${a._id}/menu`)).body.data.menu.sections
                .flatMap((s) => [...s.items, ...s.subsections.flatMap((x) => x.items)]).find((i) => i.id === String(mine._id))?.bogo;
            assert.equal((await badge())?.label, 'Buy 2 Get 1 Free');
            assert.equal((await A('PUT', '/bogo-offer', { body: { offers: [{ itemId: String(theirs._id) }] } })).status, 400);
            assert.equal((await A('PUT', '/bogo-offer', { body: { offers: [{ itemId: String(mine._id), buyQty: 0 }] } })).status, 400);
            assert.equal((await A('PUT', '/bogo-offer', { body: { offers: [{ itemId: String(mine._id) }, { itemId: String(mine._id) }] } })).status, 400);
            assert.equal((await A('PUT', '/bogo-offer', { body: {} })).status, 400);
            const off = await A('PUT', '/bogo-offer', { body: { isActive: false } });
            assert.equal(off.body.data.offer.isActive, false);
            assert.equal(await badge(), null);
            assert.equal(off.body.data.offer.offers.length, 1, 'rows are kept when the offer is switched off');
            assert.equal((await A('GET', '/bogo-offer')).body.data.offer.offers.length, 1);
            assert.equal((await B('GET', '/bogo-offer')).body.data.offer.offers.length, 0);
        });

        test('free-item ladder: reward must be the restaurant\'s own dish or add-on', async () => {
            const mine = await makeItem(a._id, { approvalStatus: 'approved' });
            const theirs = await makeItem(b._id, { approvalStatus: 'approved' });
            const addon = await FoodAddon.create({ restaurantId: b._id, draft: { name: 'X', price: 1 } });
            const ok = await A('PUT', '/freebie-offer', { body: { tiers: [{ minOrderValue: 500, rewardType: 'item', rewardItemId: String(mine._id) }, { minOrderValue: 300, rewardType: 'manual', rewardName: 'Free cola' }] } });
            assert.equal(ok.status, 200, ok.text);
            assert.deepEqual(ok.body.data.offer.tiers.map((t) => t.minOrderValue), [300, 500]);
            assert.equal((await A('PUT', '/freebie-offer', { body: { tiers: [{ minOrderValue: 500, rewardType: 'item', rewardItemId: String(theirs._id) }] } })).status, 400);
            assert.equal((await A('PUT', '/freebie-offer', { body: { tiers: [{ minOrderValue: 500, rewardType: 'addon', rewardAddonId: String(addon._id) }] } })).status, 400);
            assert.equal((await A('PUT', '/freebie-offer', { body: { tiers: [{ minOrderValue: -1, rewardType: 'manual', rewardName: 'x' }] } })).status, 400);
        });
    });

    // ====================================================================================================== money
    describe('finance, withdrawals, earnings', () => {
        const deliver = async (restaurant, { subtotal = 400, total = 450, at = new Date(), commissionPercent, rated, method = 'cash' } = {}) => {
            const n = await FoodOrder.countDocuments();
            const uid = new mongoose.Types.ObjectId();
            const o = await FoodOrder.create({
                order_id: `FOD-9000${n}`, orderId: `FOD-9000${n}`, userId: uid, restaurantId: restaurant._id,
                items: [{ itemId: new mongoose.Types.ObjectId(), name: 'Dish', quantity: 1, price: subtotal }],
                deliveryAddress: { street: 'x', city: 'y', state: 'MP', location: { type: 'Point', coordinates: [75.9, 22.7] } },
                pricing: { subtotal, tax: 0, total, discount: 0, restaurantCommission: 0 }, payment: { method, status: 'paid' },
                orderStatus: 'delivered', deliveryState: { deliveredAt: at }, customerName: 'Meera Joshi',
                ...(rated ? { ratings: { restaurant: { rating: rated.rating, comment: rated.comment, ratedAt: at } } } : {}),
            });
            void commissionPercent;
            return o;
        };

        test('GET /finance: this week\'s delivered orders, what the restaurant earns, what it can withdraw', async () => {
            await FoodRestaurant.updateOne({ _id: a._id }, { $set: { commissionPercent: 10 } });
            await deliver(a, { subtotal: 400, total: 450 });
            await deliver(a, { subtotal: 200, total: 230 });
            await deliver(b, { subtotal: 999, total: 999 });
            await fund(a._id, 123_456);
            const r = await A('GET', '/finance');
            assert.equal(r.status, 200, r.text);
            const d = r.body.data;
            assert.equal(d.restaurant.name, 'Spice Garden');
            assert.match(d.restaurant.restaurantId, /^REST/);
            assert.equal(d.currentCycle.totalOrders, 2);
            assert.equal(d.currentCycle.estimatedPayout, 540, '(400 + 200) minus 10% commission');
            assert.equal(d.currentCycle.orders[0].commission, 20);
            assert.equal(d.currentCycle.netAvailable, 1234.56);
            assert.equal(d.currentCycle.minimumWithdrawalAmount, 100);
            assert.ok(d.currentCycle.start.day && d.currentCycle.start.month && d.currentCycle.end.year);
            const past = await app.call('GET', `/food/restaurant/finance?startDate=${new Date(Date.now() - 86400_000).toISOString()}&endDate=${new Date(Date.now() + 86400_000).toISOString()}`, { auth: ta });
            assert.equal(past.body.data.pastCycles.totalOrders, 2);
        });

        test('withdraw: exact paise, the money leaves the wallet and sits in the ledger hold', async () => {
            await fund(a._id, 100_000);
            const r = await A('POST', '/withdraw', { body: { amount: 250.5 } });
            assert.equal(r.status, 201, r.text);
            assert.equal(r.body.data.withdrawal.amount, 250.5);
            assert.equal(r.body.data.withdrawal.status, 'Pending');
            assert.equal(r.body.data.withdrawal.account.accountNumber, '********9012', 'the account number is masked in the answer');
            assert.equal(await getBalancePaise('RESTAURANT', a._id), 100_000 - 25_050);
            assert.equal(await accountBalance('payout_pending'), 25_050);
            const list = (await A('GET', '/withdrawals')).body.data.withdrawals;
            assert.equal(list.length, 1);
            assert.equal(list[0].status, 'Pending');
            assert.ok(list[0].requestedAt);
            assert.equal((await B('GET', '/withdrawals')).body.data.withdrawals.length, 0);
        });

        test('amounts that are not exact money are refused and nothing moves', async () => {
            await fund(a._id, 100_000);
            for (const amount of [100.123, 0, -100, '1e3', 'abc', null, undefined, NaN, Infinity, '', '  ', { $gt: 0 }, [500], 1e12, '100,50', '0x64', true, 99.99]) {
                const r = await A('POST', '/withdraw', { body: { amount } });
                assert.equal(r.status, 400, JSON.stringify(amount));
            }
            assert.equal(await getBalancePaise('RESTAURANT', a._id), 100_000);
            assert.equal(await PayoutRequest.countDocuments(), 0);
        });

        test('more than the balance, and the platform minimum', async () => {
            await fund(a._id, 50_000);
            assert.equal(code(await A('POST', '/withdraw', { body: { amount: 500.01 } })), 'INSUFFICIENT_FUNDS');
            assert.equal(code(await A('POST', '/withdraw', { body: { amount: 99.99 } })), 'BELOW_MINIMUM');
            await settings.set('finance.minimumWithdrawal', { level: 'global', value: 300, updatedBy: 'test' });
            const r300 = await A('POST', '/withdraw', { body: { amount: 250 } });
            assert.equal(code(r300), 'BELOW_MINIMUM', `the admin-set minimum applies: ${r300.status} ${r300.text}`);
        });

        test('a double tap, ten parallel taps and a retry with the same key take the money once', async () => {
            await fund(a._id, 100_000);
            const rs = await Promise.all(Array.from({ length: 10 }, () => A('POST', '/withdraw', { body: { amount: 400 } })));
            assert.equal(rs.filter((r) => r.status === 201).length, 1);
            assert.ok(rs.filter((r) => r.status !== 201).every((r) => [409, 429].includes(r.status)), rs.map((r) => r.status).join());
            assert.equal(await getBalancePaise('RESTAURANT', a._id), 60_000);
            const k = await A('POST', '/withdraw', { body: { amount: 100 }, headers: { 'idempotency-key': 'w-1' } });
            assert.equal(k.status, 409, 'one request waits at a time');
            assert.equal(await PayoutRequest.countDocuments(), 1);
        });

        test('changing the bank account holds withdrawals for 24 hours', async () => {
            await fund(a._id, 100_000);
            const change = await A('PATCH', '/profile', { body: { accountNumber: '999988887777' } });
            assert.equal(change.status, 200);
            assert.equal(code(await A('POST', '/withdraw', { body: { amount: 200 } })), 'BANK_RECENTLY_CHANGED');
            await FoodRestaurant.updateOne({ _id: a._id }, { $set: { bankUpdatedAt: new Date(Date.now() - 25 * 3600_000) } });
            const ok = await A('POST', '/withdraw', { body: { amount: 200 } });
            assert.equal(ok.status, 201, ok.text);
            assert.equal((await PayoutRequest.findOne().lean()).bank.accountNumber, '999988887777', 'the request carries the account as it was when asked');
            // an unchanged save does not restart the clock
            await resolvePayout((await PayoutRequest.findOne())._id, 'reject', { reason: 'test' });
            await A('PATCH', '/profile', { body: { accountNumber: '999988887777', ownerName: 'Same Bank' } });
            assert.equal((await A('POST', '/withdraw', { body: { amount: 200 } })).status, 201);
        });

        test('no bank details, or a store that is not approved, cannot withdraw', async () => {
            await fund(a._id, 100_000);
            await FoodRestaurant.updateOne({ _id: a._id }, { $unset: { accountNumber: 1 } });
            assert.equal(code(await A('POST', '/withdraw', { body: { amount: 200 } })), 'BANK_REQUIRED');
            await FoodRestaurant.updateOne({ _id: a._id }, { $set: { accountNumber: '123456789012', status: 'pending' } });
            assert.equal((await A('POST', '/withdraw', { body: { amount: 200 } })).status, 403);
        });

        test('a rejected withdrawal gives the money back once; the list shows the reason', async () => {
            await fund(a._id, 100_000);
            await A('POST', '/withdraw', { body: { amount: 300 } });
            const req = await PayoutRequest.findOne();
            await resolvePayout(req._id, 'reject', { reason: 'Account name mismatch' });
            await resolvePayout(req._id, 'reject', { reason: 'again' });
            assert.equal(await getBalancePaise('RESTAURANT', a._id), 100_000);
            const w = (await A('GET', '/withdrawals')).body.data.withdrawals[0];
            assert.deepEqual([w.status, w.rejectionReason], ['Rejected', 'Account name mismatch']);
        });

        test('daily earnings: Indian days, 7/30/90, summary blocks the screen reads', async () => {
            await FoodRestaurant.updateOne({ _id: a._id }, { $set: { commissionPercent: 10 } });
            const now = new Date();
            await deliver(a, { subtotal: 1000, total: 1100, at: now });
            await deliver(a, { subtotal: 500, total: 550, at: new Date(now.getTime() - 86400_000) });
            await deliver(a, { subtotal: 100, total: 120, at: new Date(now.getTime() - 40 * 86400_000) });
            await FoodOrder.collection.insertOne({ ...(await FoodOrder.findOne().lean()), _id: new mongoose.Types.ObjectId(), order_id: 'FOD-C1', orderId: 'FOD-C1', orderStatus: 'cancelled_by_restaurant', cancelledAt: now });
            const r = await A('GET', '/earnings/daily', { query: {} });
            assert.equal(r.status, 200, r.text);
            const w7 = (await app.call('GET', '/food/restaurant/earnings/daily?days=7', { auth: ta })).body.data;
            assert.equal(w7.daily.length, 7);
            assert.equal(w7.summary.today.orders, 1);
            assert.equal(w7.summary.today.earnings, 900, '1000 less 10%');
            assert.equal(w7.summary.today.commission, 100);
            assert.equal(w7.summary.yesterday.earnings, 450);
            assert.equal(w7.summary.range.orders, 2);
            assert.equal(w7.summary.range.cancelled, 1);
            assert.equal(w7.summary.range.sales, 1500);
            const w90 = (await app.call('GET', '/food/restaurant/earnings/daily?days=90', { auth: ta })).body.data;
            assert.equal(w90.summary.range.orders, 3);
            const junk = (await app.call('GET', '/food/restaurant/earnings/daily?days=abc', { auth: ta })).body.data;
            assert.equal(junk.daily.length, 30, 'unknown range falls back to 30 days');
            assert.equal((await B('GET', '/earnings/daily')).body.data.summary.range.orders, 0);
        });
    });

    describe('reviews and complaints', () => {
        test('the owner sees their reviews; the public sees only an approved restaurant\'s, first name only', async () => {
            const rated = (rating, comment, name = 'Meera Joshi') => FoodOrder.collection.insertOne({
                _id: new mongoose.Types.ObjectId(), order_id: `FOD-R${rating}${comment.length}`, restaurantId: a._id, orderStatus: 'delivered', customerName: name,
                ratings: { restaurant: { rating, comment, ratedAt: new Date() } }, items: [{ name: 'Dal' }],
            });
            await rated(5, 'Superb'); await rated(1, 'Cold food', 'Ankit Rao'); await rated(2, 'Late');
            const mine = (await A('GET', '/reviews')).body.data;
            assert.equal(mine.reviews.length, 3);
            assert.ok(mine.reviews[0].orderId);
            const comp = (await A('GET', '/complaints')).body.data.complaints;
            assert.deepEqual(comp.map((c) => c.rating).sort(), [1, 2]);
            const pub = await app.call('GET', `/food/restaurant/restaurants/${a._id}/reviews`);
            assert.equal(pub.status, 200);
            assert.equal(pub.body.data.reviews.length, 3);
            assert.ok(pub.body.data.reviews.every((r) => !r.orderId && !r.customerName.includes(' ')));
            assert.equal((await B('GET', '/reviews')).body.data.reviews.length, 0);
            await FoodRestaurant.updateOne({ _id: a._id }, { $set: { status: 'pending' } });
            assert.equal((await app.call('GET', `/food/restaurant/restaurants/${a._id}/reviews`)).status, 404);
            assert.equal((await app.call('GET', '/food/restaurant/restaurants/zzz/reviews')).status, 404);
        });
    });

    // ====================================================================================================== help
    describe('support tickets and notifications', () => {
        test('raise, list, open one; private to the restaurant', async () => {
            const body = { category: 'orders', issueType: 'Wrong item', subject: 'Order mix-up', orderRef: 'FOD-1', priority: 'high', description: 'The rider took the wrong bag from the counter.' };
            const c = await A('POST', '/support/tickets', { body });
            assert.equal(c.status, 201, c.text);
            const t = c.body.data.ticket;
            assert.match(t.ticketId, /^TKT-/);
            assert.equal((await A('POST', '/support/tickets', { body })).status, 200, 'a repeat is the same ticket');
            const list = (await A('GET', '/support/tickets', { query: {} })).body.data.tickets;
            assert.equal(list.length, 1);
            assert.equal((await A('GET', `/support/tickets/${t.id}`)).body.data.ticket.subject, 'Order mix-up');
            assert.equal((await B('GET', `/support/tickets/${t.id}`)).status, 404);
            assert.equal((await B('GET', '/support/tickets')).body.data.tickets.length, 0);
            assert.equal((await A('POST', '/support/tickets', { body: { subject: 'x' } })).status, 400);
        });

        test('the inbox: list, mark read, dismiss — only your own', async () => {
            await notify('RESTAURANT', a._id, { title: 'New order', message: 'FOD-1', link: '/orders/1' });
            await notify('RESTAURANT', b._id, { title: 'Not yours' });
            const inbox = await app.call('GET', '/food/notifications/inbox?page=1&limit=100', { auth: ta });
            assert.equal(inbox.body.data.items.length, 1);
            assert.equal(inbox.body.data.unreadCount, 1);
            const id = inbox.body.data.items[0]._id;
            assert.equal((await app.call('PATCH', `/food/notifications/${id}/read`, { auth: tb, body: {} })).status, 404);
            assert.equal((await app.call('PATCH', `/food/notifications/${id}/read`, { auth: ta, body: {} })).status, 200);
            assert.equal((await app.call('GET', '/food/notifications/inbox', { auth: ta })).body.data.unreadCount, 0);
            assert.equal((await app.call('DELETE', `/food/notifications/${id}`, { auth: ta })).status, 200);
            assert.equal((await app.call('GET', '/food/notifications/inbox', { auth: ta })).body.data.items.length, 0);
            await notify('RESTAURANT', a._id, { title: 'One' });
            await notify('RESTAURANT', a._id, { title: 'Two' });
            assert.equal((await app.call('DELETE', '/food/notifications/inbox/all', { auth: ta })).body.data.cleared, 2);
            assert.equal((await app.call('GET', '/food/notifications/inbox', { auth: tb })).body.data.items.length, 1);
            assert.equal((await app.call('GET', '/food/notifications/inbox', {})).status, 401);
            assert.equal((await app.call('PATCH', '/food/notifications/zzz/read', { auth: ta, body: {} })).status, 404);
        });
    });

    // ====================================================================================================== closing the account
    describe('closing the account', () => {
        test('blocked while orders are open or money remains; then it closes, signs out and hides the store', async () => {
            const o = await FoodOrder.create({
                order_id: 'FOD-OPEN', orderId: 'FOD-OPEN', userId: new mongoose.Types.ObjectId(), restaurantId: a._id, items: [{ itemId: new mongoose.Types.ObjectId(), name: 'Dal', quantity: 1, price: 100 }],
                deliveryAddress: { street: 'x', city: 'y', state: 'MP', location: { type: 'Point', coordinates: [75.9, 22.7] } }, pricing: { subtotal: 100, total: 100 }, payment: { method: 'cash' }, orderStatus: 'preparing',
            });
            assert.equal(code(await A('DELETE', '/profile/account')), 'OPEN_ORDERS');
            await FoodOrder.updateOne({ _id: o._id }, { $set: { orderStatus: 'delivered' } });
            await fund(a._id, 5_000);
            assert.equal(code(await A('DELETE', '/profile/account')), 'BALANCE_REMAINS');
            await creditWallet('RESTAURANT', a._id, 1, { key: 'noop' });
            await Wallet.updateOne({ ownerId: a._id }, { $set: { balancePaise: 0 } });
            const done = await A('DELETE', '/profile/account');
            assert.equal(done.status, 200, done.text);
            const doc = await FoodRestaurant.findById(a._id).lean();
            assert.ok(doc.deletedAt);
            assert.equal(doc.isAcceptingOrders, false);
            // the sign-in check remembers an account for 15 s, so right after closing it is a 404 from the service; later it is a 401
            assert.ok([401, 404].includes((await A('GET', '/current')).status), 'the token stops working');
            assert.equal((await app.call('GET', `/food/restaurant/restaurants/${a._id}`)).status, 404, 'and the store disappears from the app');
        });
    });

    describe('hostile requests across the whole surface', () => {
        test('every signed-in route refuses no token and the wrong role', async () => {
            const customer = await Customer.create({ phone: '9400000077', name: 'C' });
            const ct = signAccessToken({ userId: String(customer._id), role: 'USER' });
            const routes = [['GET', '/current'], ['PATCH', '/profile'], ['GET', '/outlet-timings'], ['PUT', '/outlet-timings'], ['GET', '/categories'], ['POST', '/categories'], ['GET', '/menu'], ['POST', '/foods'], ['PATCH', '/foods/x'],
                ['GET', '/item-extras'], ['GET', '/my-deals'], ['POST', '/my-deals'], ['GET', '/finance'], ['POST', '/withdraw'], ['GET', '/withdrawals'], ['GET', '/earnings/daily'], ['GET', '/documents'], ['PUT', '/documents'],
                ['GET', '/support/tickets'], ['POST', '/support/tickets'], ['DELETE', '/profile/account'], ['GET', '/bogo-offer'], ['GET', '/service-radius'], ['GET', '/reviews']];
            for (const [m, p] of routes) {
                assert.equal((await app.call(m, `/food/restaurant${p}`, { body: m === 'GET' ? undefined : {} })).status, 401, `${m} ${p} anonymous`);
                assert.equal((await app.call(m, `/food/restaurant${p}`, { auth: ct, body: m === 'GET' ? undefined : {} })).status, 403, `${m} ${p} as a customer`);
            }
        });

        test('prototype pollution and operator keys in bodies do nothing', async () => {
            const r = await A('PATCH', '/profile', { body: { ownerName: 'Fine Name', __proto__: { admin: true }, constructor: { prototype: { x: 1 } }, 'a.b': 1, $set: { status: 'rejected' } } });
            assert.ok([200, 400].includes(r.status));
            assert.equal(({}).admin, undefined);
            assert.equal((await FoodRestaurant.findById(a._id).lean()).status, 'approved');
            const raw = await app.call('PATCH', '/food/restaurant/profile', { auth: ta, headers: { 'content-type': 'application/json' }, mp: undefined, body: undefined });
            assert.equal(raw.status, 400);
        });

        test('a 20 MB body and a malformed multipart are rejected, not buffered into the database', async () => {
            const big = await A('POST', '/profile/profile-image', { mp: { body: Buffer.alloc(30 * 1024 * 1024, 1), contentType: 'multipart/form-data; boundary=zzz' } });
            assert.ok([400, 413].includes(big.status), String(big.status));
            const bad = await A('POST', '/profile/profile-image', { mp: { body: Buffer.from('not multipart at all'), contentType: 'multipart/form-data; boundary=zzz' } });
            assert.equal(bad.status, 400);
        });
    });
});
