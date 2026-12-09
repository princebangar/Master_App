import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { config } from '../src/platform/config/env.js';
import { startTestDb } from './helpers/testDb.js';
import { startPartnerApp, multipart, PNG, PDF } from './helpers/qcPartnerHarness.js';
import { QCSeller } from '../src/verticals/quickCommerce/domains/restaurants/restaurant.model.js';
import { QCZone } from '../src/verticals/quickCommerce/domains/admin/pricingConfig.models.js';
import { OtpChallenge, PhoneProof } from '../src/core/otp/otp.js';
import { AuthSession } from '../src/core/auth/sessions.js';
import { makeRestaurant as makeFoodRestaurant } from './helpers/foodFactories.js';
import { FoodRestaurant } from '../src/verticals/food/domains/restaurants/restaurant.model.js';

const box = [{ latitude: 22.6, longitude: 75.7 }, { latitude: 22.6, longitude: 76.0 }, { latitude: 22.85, longitude: 76.0 }, { latitude: 22.85, longitude: 75.7 }];
const PHONE = '9822222222';
const onboardingTokenFor = (phone, type) => jwt.sign({ purpose: 'partner_onboarding', phone, type }, `${config.auth.accessSecret}:partner-onboarding`, { expiresIn: '1h' });

describe('quick commerce partner sign-up: phone check, application, review states (real app, real replica set)', () => {
    let db; let app; let zone;
    before(async () => {
        db = await startTestDb();
        await Promise.all([QCSeller.init(), OtpChallenge.init(), PhoneProof.init(), AuthSession.init(), QCZone.init()]);
        app = await startPartnerApp();
    }, { timeout: 180000 });
    after(async () => { await app?.close(); await db?.stop(); });
    beforeEach(async () => {
        await db.clear();
        app.sent.length = 0;
        zone = await QCZone.create({ name: 'Indore Quick', coordinates: box });
    });

    const P = (method, path, opts) => app.call(method, `/qc/partner${path}`, opts);
    const verify = async (type = 'store', phone = PHONE, extra = {}) => {
        const sent = await P('POST', '/request-otp', { body: { phone, type, ...extra } });
        if (sent.status !== 200) return sent;
        return P('POST', '/verify-otp', { body: { phone, type, otp: app.lastCode(), ...extra } });
    };
    const token = async (type = 'store', phone = PHONE) => (await verify(type, phone)).body.data.onboardingToken;
    const withToken = (t) => ({ headers: { 'x-onboarding-token': t } });

    const storeForm = (over = {}) => ({
        termsAccepted: true, restaurantName: 'Fresh Mart', ownerName: 'Meena', ownerEmail: 'meena@example.com', addressLine1: '4 Palasia', city: 'Indore', state: 'MP', pincode: '452001',
        latitude: 22.72, longitude: 75.86, accountHolderName: 'Meena', accountNumber: '123456789012', ifscCode: 'hdfc0001234', ...over,
    });

    describe('the phone check', () => {
        test('a new number is told to apply; the code is single use; type is required and restaurants and medical stores are sent elsewhere / refused', async () => {
            const r = await verify('store');
            assert.equal(r.status, 200, r.text);
            assert.equal(r.body.data.state, 'new');
            assert.equal(r.body.data.phone, PHONE);
            assert.ok(r.body.data.onboardingToken);
            assert.ok(r.body.data.draftToken, 'a new applicant is given the key to the saved half-filled form');
            assert.equal(r.body.data.application, null);
            assert.ok(r.body.data.checklist.items.length > 5, 'the checklist is shown from the start');
            const again = await P('POST', '/verify-otp', { body: { phone: PHONE, type: 'store', otp: app.lastCode() } });
            assert.notEqual(again.status, 200, 'a used code is refused');
            assert.equal((await P('POST', '/request-otp', { body: { phone: PHONE } })).status, 400);
            assert.match((await P('POST', '/request-otp', { body: { phone: PHONE, type: 'restaurant' } })).body.message, /restaurant partner login/i);
            assert.equal((await P('POST', '/request-otp', { body: { phone: PHONE, type: 'medical' } })).status, 400, 'there is no medical store sign-up in Quick Commerce');
            assert.equal((await P('POST', '/request-otp', { body: { phone: '123', type: 'store' } })).status, 400);
        });

        test('purpose: register refuses a number that already has a store, login refuses one that has none (before a code is sent)', async () => {
            assert.match((await P('POST', '/request-otp', { body: { phone: PHONE, type: 'store', purpose: 'login' } })).body.message, /Register first/);
            assert.equal(app.sent.length, 0, 'no code was spent');
            await QCSeller.create({ restaurantName: 'Old', ownerName: 'O', ownerPhone: PHONE, status: 'pending', storeType: 'grocery' });
            assert.match((await P('POST', '/request-otp', { body: { phone: PHONE, type: 'store', purpose: 'register' } })).body.message, /already registered/);
            assert.equal((await P('POST', '/request-otp', { body: { phone: PHONE, type: 'store', purpose: 'login' } })).status, 200);
        });
    });

    describe('applying', () => {
        test('a store applies: it waits as pending in a zone, grocery type, phone from the token; the saved form comes back', async () => {
            const t = await token();
            const r = await P('POST', '/application', { ...withToken(t), body: storeForm({ ownerPhone: '9000000000' }) });
            assert.equal(r.status, 200, r.text);
            assert.equal(r.body.data.state, 'pending');
            const doc = await QCSeller.findOne({ restaurantName: 'Fresh Mart' }).lean();
            assert.equal(doc.status, 'pending');
            assert.equal(doc.storeType, 'grocery');
            assert.equal(doc.ownerPhone, PHONE, 'the phone is the one the code proved, never the body');
            assert.equal(String(doc.zoneId), String(zone._id));
            assert.equal(r.body.data.application.latitude, 22.72);
            const got = await P('GET', '/application', withToken(t));
            assert.equal(got.body.data.application.restaurantName, 'Fresh Mart');
        });

        test('the push address of the phone is kept with the application, so the decision reaches this phone', async () => {
            const t = await token();
            const r = await P('POST', '/application', { ...withToken(t), body: storeForm({ fcmToken: 'store-phone-1' }) });
            assert.equal(r.status, 200, r.text);
            const doc = await QCSeller.findOne({ restaurantName: 'Fresh Mart' }).lean();
            assert.deepEqual(doc.fcmTokenMobile, ['store-phone-1']);
        });

        test('a store applies with only the partner list (no address, pin or zone): those are filled in later for the outlet', async () => {
            const t = await token();
            const r = await P('POST', '/application', { ...withToken(t), body: {
                termsAccepted: true, restaurantName: 'Fresh Mart', description: 'Daily needs since 1998', ownerName: 'Meena', ownerEmail: 'meena@example.com', primaryContactNumber: '9811112222',
                panNumber: 'abcde1234f', nameOnPan: 'Meena', gstRegistered: false, fssaiNumber: '12345678901234', fssaiExpiry: '2031-01-01',
                bankName: 'HDFC Bank', accountNumber: '123456789012', ifscCode: 'hdfc0001234', accountType: 'savings', upiId: 'meena@hdfc',
            } });
            assert.equal(r.status, 200, r.text);
            const row = await QCSeller.findOne({ ownerPhoneLast10: PHONE }).lean();
            assert.equal(row.status, 'pending');
            assert.equal(row.description, 'Daily needs since 1998');
            assert.equal(row.bankName, 'HDFC Bank');
            assert.equal(row.primaryContactNumber, '9811112222');
            assert.equal(row.accountHolderName, 'Meena', 'defaults to the owner name');
            assert.equal(row.panNumber, 'ABCDE1234F');
            assert.ok(row.fssaiExpiry instanceof Date);
            assert.equal(row.zoneId, undefined);
            assert.equal(r.body.data.checklist.complete, false, 'photos / address stay optional, but the partner list is what is checked');
            assert.ok(!r.body.data.checklist.missing.includes('Store address'));
            assert.equal((await P('POST', '/application', { ...withToken(await token('store', '9833333333')), body: { restaurantName: 'X Mart', ownerName: 'Ravi', fssaiExpiry: '2001-01-01' } })).status, 400, 'an expired licence is refused');
        });

        test('the token is the only way in: none, garbage and a store access token are refused', async () => {
            assert.equal((await P('GET', '/application')).status, 401);
            assert.equal((await P('GET', '/application', withToken('nope'))).status, 401);
            assert.equal((await P('POST', '/application', { ...withToken('nope'), body: storeForm() })).status, 401);
            await QCSeller.create({ restaurantName: 'Live', ownerName: 'O', ownerPhone: '9833333333', status: 'approved', storeType: 'grocery' });
            await app.call('POST', '/qc/auth/restaurant/request-otp', { body: { phone: '9833333333' } });
            const session = await app.call('POST', '/qc/auth/restaurant/verify-otp', { body: { phone: '9833333333', otp: app.lastCode() } });
            assert.equal((await P('GET', '/application', { headers: { 'x-onboarding-token': session.body.data.accessToken } })).status, 401, 'a session is not an onboarding token');
        });

        test('a store with no zone covering the pin, or a bad pin, is refused with a clear message', async () => {
            const t = await token();
            const out = await P('POST', '/application', { ...withToken(t), body: storeForm({ latitude: 28.6, longitude: 77.2 }) });
            assert.equal(out.status, 400);
            assert.match(out.body.message, /zone/i);
            assert.equal((await P('POST', '/application', { ...withToken(t), body: storeForm({ latitude: 'x', longitude: 'y' }) })).status, 400);
            assert.equal((await P('POST', '/application', { ...withToken(t), body: storeForm({ restaurantName: '' }) })).status, 400);
            assert.equal(await QCSeller.countDocuments({}), 0, 'nothing was created');
        });

        test('a chosen zone works, an unknown or inactive one is refused', async () => {
            const t = await token();
            const inactive = await QCZone.create({ name: 'Closed', coordinates: box, isActive: false });
            assert.equal((await P('POST', '/application', { ...withToken(t), body: storeForm({ zoneId: String(inactive._id) }) })).status, 400);
            const right = await P('POST', '/application', { ...withToken(t), body: storeForm({ zoneId: String(zone._id) }) });
            assert.equal(right.status, 200, right.text);
        });

        test('a store cannot set its own status / commission / store type to something unlisted through the form', async () => {
            const t = await token();
            const r = await P('POST', '/application', { ...withToken(t), body: storeForm({ storeType: 'pharmacy', status: 'approved', commissionPercent: 0, isAcceptingOrders: true }) });
            assert.equal(r.status, 400, 'an unlisted store type is refused, not quietly changed');
            const ok = await P('POST', '/application', { ...withToken(t), body: storeForm({ storeType: 'kirana', status: 'approved', commissionPercent: 0 }) });
            assert.equal(ok.status, 200, ok.text);
            const doc = await QCSeller.findOne({ restaurantName: 'Fresh Mart' }).lean();
            assert.equal(doc.storeType, 'kirana');
            assert.equal(doc.status, 'pending');
            assert.equal(doc.commissionPercent ?? null, null);
        });
    });

    describe('review states', () => {
        const apply = async (form = storeForm()) => {
            const t = await token();
            const r = await P('POST', '/application', { ...withToken(t), body: form });
            assert.equal(r.status, 200, r.text);
            return QCSeller.findOne({ ownerPhoneLast10: PHONE }).lean();
        };

        test('pending: the partner can come back, sees the status and updates the form (still pending, one record)', async () => {
            await apply();
            const again = await verify('store');
            assert.equal(again.body.data.state, 'pending');
            assert.ok(again.body.data.onboardingToken);
            const upd = await P('POST', '/application', { ...withToken(again.body.data.onboardingToken), body: { upiId: 'meena@upi', restaurantName: 'Fresh Mart' } });
            assert.equal(upd.status, 200, upd.text);
            assert.equal(await QCSeller.countDocuments({}), 1);
            assert.equal((await QCSeller.findOne({}).lean()).upiId, 'meena@upi');
        });

        test('rejected: the reason is shown, and a fixed application goes back to pending with the reason cleared', async () => {
            const doc = await apply();
            await QCSeller.updateOne({ _id: doc._id }, { $set: { status: 'rejected', rejectionReason: 'Photo is blurry' } });
            const r = await verify('store');
            assert.equal(r.body.data.state, 'rejected');
            assert.equal(r.body.data.application.rejectionReason, 'Photo is blurry');
            const fix = await P('POST', '/application', { ...withToken(r.body.data.onboardingToken), body: { storeFrontImage: 'https://x/new.png' } });
            assert.equal(fix.status, 200, fix.text);
            const after = await QCSeller.findById(doc._id).lean();
            assert.equal(after.status, 'pending');
            assert.ok(!after.rejectionReason);
        });

        test('rejected: corrected documents are kept as private files and shown as fresh signed links; an outside address is refused', async () => {
            const doc = await apply();
            await QCSeller.updateOne({ _id: doc._id }, { $set: { status: 'rejected', rejectionReason: 'PAN photo is blurry' } });
            const r = await verify('store');
            const t = r.body.data.onboardingToken;
            const up = await P('POST', '/upload', { ...withToken(t), mp: multipart({ kind: 'pan' }, [{ name: 'file', filename: 'pan.png', buffer: PNG, type: 'image/png' }]) });
            assert.equal(up.status, 201, up.text);
            const fix = await P('POST', '/application', { ...withToken(t), body: { panNumber: 'ZZZZZ9999Z', panImage: up.body.data.url } });
            assert.equal(fix.status, 200, fix.text);
            const after = await QCSeller.findById(doc._id).lean();
            assert.equal(after.status, 'pending');
            assert.equal(after.panNumber, 'ZZZZZ9999Z');
            assert.match(after.panImage, /^private\/qc\/partners\/pan\/[a-f0-9]{32}\.webp$/, 'a key, not the expiring link the upload gave');
            assert.match(fix.body.data.application.panImage, /files\/private\?key=private(%2F|\/)qc(%2F|\/)partners(%2F|\/)pan/, 'shown as a signed link');
            assert.equal((await P('POST', '/application', { ...withToken(t), body: { panImage: 'https://evil.example/a.png' } })).status, 400, 'an outside address cannot be a document');
            assert.equal((await QCSeller.findById(doc._id).lean()).panImage, after.panImage);
        });

        test('rejected, one document: only that document opens up; an accepted one cannot be changed, and the named one must really be corrected', async () => {
            const doc = await apply();
            await QCSeller.updateOne({ _id: doc._id }, { $set: {
                status: 'rejected', rejectionReason: 'PAN card: PAN photo is blurry',
                documentChecks: { pan: { status: 'rejected', reason: 'PAN photo is blurry' }, gst: { status: 'approved' }, fssai: { status: 'approved' } },
            } });
            const r = await verify('store');
            assert.equal(r.body.data.state, 'rejected');
            assert.deepEqual(r.body.data.application.toFix, ['pan']);
            assert.equal(r.body.data.application.documentChecks.pan.reason, 'PAN photo is blurry');
            const t = r.body.data.onboardingToken;
            const noFix = await P('POST', '/application', { ...withToken(t), body: { fssaiNumber: '99999999999999' } });
            assert.equal(noFix.status, 400, noFix.text);
            assert.match(noFix.body.message, /corrected PAN card/);
            assert.equal((await QCSeller.findById(doc._id).lean()).status, 'rejected');
            const before = await QCSeller.findById(doc._id).lean();
            const fix = await P('POST', '/application', { ...withToken(t), body: { panNumber: 'ZZZZZ9999Z', fssaiNumber: '99999999999999' } });
            assert.equal(fix.status, 200, fix.text);
            const after = await QCSeller.findById(doc._id).lean();
            assert.deepEqual([after.status, after.panNumber, after.fssaiNumber], ['pending', 'ZZZZZ9999Z', before.fssaiNumber], 'the accepted FSSAI number was not touched');
            assert.deepEqual([after.documentChecks.pan.status, after.documentChecks.fssai.status], ['pending', 'approved']);
        });

        test('approved: the phone check signs the partner in with tokens and no application edit is allowed', async () => {
            const doc = await apply();
            await QCSeller.updateOne({ _id: doc._id }, { $set: { status: 'approved' } });
            const r = await verify('store');
            assert.equal(r.status, 200, r.text);
            assert.equal(r.body.data.state, 'approved');
            assert.ok(r.body.data.session.accessToken && r.body.data.session.refreshToken);
            assert.equal(r.body.data.onboardingToken, undefined);
            const t = onboardingTokenFor(PHONE, 'store'); // a still-valid token must not edit a LIVE store
            assert.equal((await P('POST', '/application', { ...withToken(t), body: { upiId: 'x@upi' } })).status, 400);
        });
    });

    describe('documents', () => {
        test('an upload needs the token; photos are public, identity papers private; a non-image photo is refused', async () => {
            const t = await token();
            const file = (name, buffer, type) => multipart({ folder: name }, [{ name: 'file', filename: `${name}.png`, buffer, type }]);
            assert.equal((await P('POST', '/upload', { mp: file('front', PNG, 'image/png') })).status, 401);
            const front = await P('POST', '/upload', { ...withToken(t), mp: file('front', PNG, 'image/png') });
            assert.equal(front.status, 201, front.text);
            assert.ok(front.body.data.url);
            const pan = await P('POST', '/upload', { ...withToken(t), mp: file('pan', PDF, 'application/pdf') });
            assert.equal(pan.status, 201, pan.text);
            const junk = await P('POST', '/upload', { ...withToken(t), mp: file('front', Buffer.from('<html>nope</html>'), 'image/png') });
            assert.notEqual(junk.status, 201, 'a file that is not an image is refused');
            assert.equal((await P('POST', '/upload', { ...withToken(t), body: {} })).status, 400, 'no file');
        });
    });

    describe('web login (email + password, then the code)', () => {
        test('a wrong password is a plain 401, a medical type is refused, and the right password + code signs the store in', async () => {
            const { hashPassword } = await import('../src/core/identity/password.js');
            await QCSeller.create({ restaurantName: 'Web Mart', ownerName: 'W', ownerPhone: '9844444444', ownerEmail: 'web@example.com', status: 'approved', storeType: 'grocery', portalPassword: await hashPassword('Passw0rd!x') });
            assert.equal((await P('POST', '/web-login/request-otp', { body: { email: 'web@example.com', password: 'Passw0rd!x', type: 'medical' } })).status, 400);
            const bad = await P('POST', '/web-login/request-otp', { body: { email: 'web@example.com', password: 'nope', type: 'store' } });
            assert.equal(bad.status, 401);
            const ok = await P('POST', '/web-login/request-otp', { body: { email: 'web@example.com', password: 'Passw0rd!x', type: 'store' } });
            assert.equal(ok.status, 200, ok.text);
            assert.ok(ok.body.data.ticket);
            const done = await P('POST', '/web-login/verify-otp', { body: { ticket: ok.body.data.ticket, email: 'web@example.com', otp: app.lastCode(), type: 'store' } });
            assert.equal(done.status, 200, done.text);
            assert.equal(done.body.data.state, 'approved');
            assert.ok(done.body.data.session.accessToken);
        });
    });

    describe('one number can run a restaurant and a store', () => {
        const FOOD_PHONE = '9833333333';
        for (const status of ['pending', 'approved', 'rejected']) {
            test(`a number with a ${status} restaurant account still gets a store code`, async () => {
                await makeFoodRestaurant({ restaurantName: 'Spice Garden', ownerPhone: FOOD_PHONE, status });
                const r = await P('POST', '/request-otp', { body: { phone: FOOD_PHONE, type: 'store' } });
                assert.equal(r.status, 200, r.text);
                assert.equal(app.sent.length, 1, 'a code was sent');
            });
        }
    });

    describe('zones', () => {
        test('/zones/public and /zones/detect list and find the active Quick Commerce zones', async () => {
            const names = (await app.call('GET', '/qc/zones/public')).body.data.zones.map((z) => z.name);
            assert.deepEqual(names, ['Indore Quick']);
            const hit = await app.call('GET', '/qc/zones/detect?lat=22.72&lng=75.86');
            assert.equal(hit.body.data.zone.name, 'Indore Quick');
            assert.equal((await app.call('GET', '/qc/zones/detect?lat=28.6&lng=77.2')).body.data.status, 'OUT_OF_SERVICE');
        });
    });
});
