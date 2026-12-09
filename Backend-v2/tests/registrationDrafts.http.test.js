import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestDb } from './helpers/testDb.js';
import { startPartnerApp, multipart, PNG, JPG, PDF } from './helpers/partnerHarness.js';
import { FoodDeliveryPartner } from '../src/verticals/food/domains/delivery/deliveryPartner.model.js';
import { FoodRestaurant } from '../src/verticals/food/domains/restaurants/restaurant.model.js';
import { OtpChallenge, PhoneProof } from '../src/core/otp/otp.js';
import { AuthSession } from '../src/core/auth/sessions.js';
import { RegistrationDraft, signDraftToken } from '../src/core/registrationDrafts/registrationDrafts.js';

const NEW = '9866000321';

describe('registration drafts: a half-filled rider sign-up is kept on the server (real app, real replica set)', () => {
    let db; let app;
    before(async () => {
        db = await startTestDb();
        await Promise.all([FoodDeliveryPartner.init(), FoodRestaurant.init(), OtpChallenge.init(), PhoneProof.init(), AuthSession.init(), RegistrationDraft.init()]);
        app = await startPartnerApp();
    }, { timeout: 180000 });
    after(async () => { await app?.close(); await db?.stop(); });
    beforeEach(async () => { await db.clear(); app.sent.length = 0; });

    const verify = async (phone = NEW) => {
        await app.call('POST', '/food/auth/delivery/request-otp', { body: { phone } });
        return app.call('POST', '/food/auth/delivery/verify-otp', { body: { phone, otp: app.lastCode() } });
    };
    const tokenOf = async (phone = NEW) => (await verify(phone)).body.data.draftToken;
    const D = (method, path, { token, body, mp } = {}) => app.call(method, `/registration-drafts/rider${path}`, { headers: token ? { 'x-draft-token': token } : {}, body, mp });
    const photo = (token, field, buffer = PNG, type = 'image/png') => D('POST', '/photo', { token, mp: multipart({ field }, [{ name: 'file', buffer, type }]) });

    test('the code step for a NEW number hands out a draftToken; an unknown form and a missing or wrong token are refused', async () => {
        const v = await verify();
        assert.equal(v.body.data.needsRegistration, true);
        assert.ok(v.body.data.draftToken);
        assert.equal((await D('GET', '')).status, 401);
        assert.equal((await D('GET', '', { token: 'nonsense' })).status, 401);
        // a token made for another form does not open this one
        assert.equal((await D('GET', '', { token: signDraftToken('restaurant', NEW) })).status, 401);
        assert.equal((await app.call('GET', '/registration-drafts/unknown', { headers: { 'x-draft-token': v.body.data.draftToken } })).status, 404);
    });

    test('no draft yet: { draft: null }. Saving a step keeps the step and the typed values; unknown fields are dropped', async () => {
        const token = await tokenOf();
        assert.equal((await D('GET', '', { token })).body.data.draft, null);
        const put = await D('PUT', '', { token, body: { step: 1, data: { name: 'Sunil Verma', city: 'Indore', evil: 'x', bank: { ifscCode: 'SBIN0001234', hack: 'y' }, acceptTerms: true } } });
        assert.equal(put.status, 200, put.text);
        const got = (await D('GET', '', { token })).body.data.draft;
        assert.equal(got.step, 1);
        assert.deepEqual(got.data, { name: 'Sunil Verma', city: 'Indore', bank: { ifscCode: 'SBIN0001234' }, acceptTerms: true });
        // a later save replaces the values and moves the step
        await D('PUT', '', { token, body: { step: 2, data: { name: 'Sunil V' } } });
        const again = (await D('GET', '', { token })).body.data.draft;
        assert.equal(again.step, 2);
        assert.deepEqual(again.data, { name: 'Sunil V' });
    });

    test('photos: a face photo is public, a document is private with a signed link; a wrong field, a PDF face photo and no file are refused', async () => {
        const token = await tokenOf();
        const face = await photo(token, 'profilePhoto');
        assert.equal(face.status, 201, face.text);
        assert.match(face.body.data.ref, /\/api\/v1\/files\/public\//);
        const rc = await photo(token, 'rcPhoto', PDF, 'application/pdf');
        assert.equal(rc.status, 201, rc.text);
        assert.match(rc.body.data.ref, /^private\//);
        assert.match(rc.body.data.url, /\/api\/v1\/files\/private\?key=/);
        assert.equal((await photo(token, 'passportPhoto')).status, 400);
        assert.equal((await photo(token, 'profilePhoto', PDF, 'application/pdf')).status, 400);
        assert.equal((await D('POST', '/photo', { token, mp: multipart({ field: 'rcPhoto' }, []) })).status, 400);
        const files = (await D('GET', '', { token })).body.data.draft.files;
        assert.deepEqual(Object.keys(files).sort(), ['profilePhoto', 'rcPhoto']);
        // a photo added before any step was saved does not break the step save that follows
        assert.equal((await D('PUT', '', { token, body: { step: 0, data: { name: 'A B' } } })).status, 200);
        assert.equal(Object.keys((await D('GET', '', { token })).body.data.draft.files).length, 2);
    });

    test('THE POINT: the app is closed or uninstalled, the same number signs in again with a new code, and the draft comes back at the same step', async () => {
        const first = await tokenOf();
        await D('PUT', '', { token: first, body: { step: 2, data: { name: 'Sunil Verma', vehicleNumber: 'MP09AB1234', aadharNumber: '234567890123' } } });
        await photo(first, 'profilePhoto');
        await photo(first, 'aadharPhoto', JPG, 'image/jpeg');

        const second = await tokenOf(); // a fresh install: new code, new token
        assert.notEqual(second, undefined);
        const draft = (await D('GET', '', { token: second })).body.data.draft;
        assert.equal(draft.step, 2);
        assert.equal(draft.data.name, 'Sunil Verma');
        assert.equal(draft.data.vehicleNumber, 'MP09AB1234');
        assert.deepEqual(Object.keys(draft.files).sort(), ['aadharPhoto', 'profilePhoto']);
    });

    test('a photo can be taken out of the draft; `services` (what the rider chose to do) is kept', async () => {
        const token = await tokenOf();
        await D('PUT', '', { token, body: { step: 1, data: { services: ['food', 'rides'] } } });
        await photo(token, 'profilePhoto');
        assert.deepEqual((await D('GET', '', { token })).body.data.draft.data.services, ['food', 'rides']);
        assert.equal((await D('DELETE', '/photo/profilePhoto', { token })).body.data.removed, true);
        assert.deepEqual((await D('GET', '', { token })).body.data.draft.files, {});
        assert.equal((await D('DELETE', '/photo/passportPhoto', { token })).status, 400);
    });

    // ------------------------------------------------------------------ the other sign-up forms (restaurant, store seller, worker)
    const DA = (appName, method, path, { token, body, mp } = {}) => app.call(method, `/registration-drafts/${appName}${path}`, { headers: token ? { 'x-draft-token': token } : {}, body, mp });
    const photoOf = (appName, token, field, buffer = PNG, type = 'image/png') => DA(appName, 'POST', '/photo', { token, mp: multipart({ field }, [{ name: 'file', buffer, type }]) });

    test('RESTAURANT: the code step gives a draftToken; the half-filled form comes back after a reinstall; submitting with the draft photos works and clears the draft', async () => {
        const login = async () => {
            await app.call('POST', '/food/auth/restaurant/request-otp', { body: { phone: NEW } });
            return app.call('POST', '/food/auth/restaurant/verify-otp', { body: { phone: NEW, otp: app.lastCode() } });
        };
        const first = (await login()).body.data;
        assert.equal(first.needsRegistration, true);
        assert.ok(first.draftToken);
        await DA('restaurant', 'PUT', '', { token: first.draftToken, body: { step: 1, data: { restaurantName: 'Spice Garden', ownerName: 'Ravi Kumar', gstRegistered: false, panNumber: 'ABCDE1234F', evil: 'x' } } });
        const pan = await photoOf('restaurant', first.draftToken, 'panImage', JPG, 'image/jpeg');
        const logo = await photoOf('restaurant', first.draftToken, 'profileImage');
        const fssai = await photoOf('restaurant', first.draftToken, 'fssaiImage', PDF, 'application/pdf');
        assert.deepEqual([pan.status, logo.status, fssai.status], [201, 201, 201]);
        assert.match(pan.body.data.ref, /^private\//);
        assert.match(logo.body.data.ref, /\/api\/v1\/files\/public\//);
        assert.equal((await photoOf('restaurant', first.draftToken, 'aadharPhoto')).status, 400, 'a rider field is not part of the restaurant form');

        const again = (await login()).body.data; // reinstalled: a fresh code and token
        const draft = (await DA('restaurant', 'GET', '', { token: again.draftToken })).body.data.draft;
        assert.equal(draft.step, 1);
        assert.deepEqual(draft.data, { restaurantName: 'Spice Garden', ownerName: 'Ravi Kumar', gstRegistered: false, panNumber: 'ABCDE1234F' });
        assert.deepEqual(Object.keys(draft.files).sort(), ['fssaiImage', 'panImage', 'profileImage']);
        assert.equal((await DA('rider', 'GET', '', { token: again.draftToken })).status, 401, 'a restaurant token does not open the rider form');

        const fields = {
            restaurantName: 'Spice Garden', pureVegRestaurant: 'false', ownerName: 'Ravi Kumar', ownerEmail: 'ravi@example.com', ownerPhone: NEW, primaryContactNumber: NEW,
            panNumber: 'abcde1234f', nameOnPan: 'Ravi Kumar', gstRegistered: 'false', fssaiNumber: '12345678901234', fssaiExpiry: '2031-01-01',
            accountNumber: '123456789012', ifscCode: 'hdfc0001234', accountHolderName: 'Ravi Kumar', accountType: 'current',
            panImage: pan.body.data.ref, fssaiImage: fssai.body.data.ref, profileImage: logo.body.data.ref,
        };
        const r = await app.call('POST', '/food/restaurant/register', { mp: multipart(fields, []) });
        assert.equal(r.status, 201, r.text);
        const doc = await FoodRestaurant.findOne({ ownerPhoneLast10: NEW }).lean();
        assert.equal(doc.panImage, pan.body.data.ref);
        assert.equal(doc.profileImage, logo.body.data.ref);
        assert.equal(await RegistrationDraft.countDocuments({ app: 'restaurant', phone: NEW }), 0);
    });

    test('SELLER: map pin as numbers, store photos and gallery slots (public), documents (private); unknown fields and photos are refused', async () => {
        const token = signDraftToken('seller', NEW);
        const put = await DA('seller', 'PUT', '', { token, body: { step: 2, data: { restaurantName: 'Fresh Mart', storeType: 'kirana', latitude: '22.72', longitude: 75.86, pincode: '452001', pureVegRestaurant: true, junk: 1 } } });
        assert.equal(put.status, 200, put.text);
        const draft = (await DA('seller', 'GET', '', { token })).body.data.draft;
        assert.equal(draft.step, 2);
        assert.deepEqual(draft.data, { restaurantName: 'Fresh Mart', storeType: 'kirana', latitude: 22.72, longitude: 75.86, pincode: '452001', pureVegRestaurant: true });
        for (const f of ['ownerImage', 'coverImage', 'storeFrontImage', 'gallery0', 'gallery3']) assert.equal((await photoOf('seller', token, f)).status, 201, f);
        const pan = await photoOf('seller', token, 'panImage', PDF, 'application/pdf');
        assert.match(pan.body.data.ref, /^private\//);
        assert.equal((await photoOf('seller', token, 'gallery4')).status, 400);
        assert.equal((await photoOf('seller', token, 'profilePhoto')).status, 400);
        assert.equal(Object.keys((await DA('seller', 'GET', '', { token })).body.data.draft.files).length, 6);
    });

    test('WORKER: chosen services are kept; any doc_<key> is a private document, a badly named one is refused; the face photo is public', async () => {
        const token = signDraftToken('worker', NEW);
        await DA('worker', 'PUT', '', { token, body: { step: 1, data: { name: 'Imran', city: 'Indore', acceptTerms: true, serviceIds: ['64b0c0c0c0c0c0c0c0c0c0c1', '64b0c0c0c0c0c0c0c0c0c0c2'], evil: 'x' } } });
        const doc = await photoOf('worker', token, 'doc_aadhaar', PDF, 'application/pdf');
        assert.equal(doc.status, 201, doc.text);
        assert.match(doc.body.data.ref, /^private\//);
        assert.equal((await photoOf('worker', token, 'doc_bad key!')).status, 400);
        assert.equal((await photoOf('worker', token, 'doc_')).status, 400);
        const face = await photoOf('worker', token, 'profilePhoto');
        assert.match(face.body.data.ref, /\/api\/v1\/files\/public\//);
        const got = (await DA('worker', 'GET', '', { token })).body.data.draft;
        assert.deepEqual(got.data, { name: 'Imran', city: 'Indore', acceptTerms: true, serviceIds: ['64b0c0c0c0c0c0c0c0c0c0c1', '64b0c0c0c0c0c0c0c0c0c0c2'] });
        assert.deepEqual(Object.keys(got.files).sort(), ['doc_aadhaar', 'profilePhoto']);
        assert.equal((await DA('worker', 'DELETE', '/photo/doc_aadhaar', { token })).body.data.removed, true);
    });

    test('WORKER: each of the three steps is kept with its step number, and the bank block comes back with the draft', async () => {
        const token = signDraftToken('worker', NEW);
        const bank = { holderName: 'Imran', accountNumber: '123456789012', confirmAccount: '123456789012', ifsc: 'HDFC0001234', upiId: 'imran@bank' };
        await DA('worker', 'PUT', '', { token, body: { step: 1, data: { name: 'Imran', city: 'Indore', serviceIds: ['64b0c0c0c0c0c0c0c0c0c0c1'] } } });
        let got = (await DA('worker', 'GET', '', { token })).body.data.draft;
        assert.equal(got.step, 1);
        await DA('worker', 'PUT', '', { token, body: { step: 2, data: { name: 'Imran', city: 'Indore', bank, somethingElse: 'x' } } });
        got = (await DA('worker', 'GET', '', { token })).body.data.draft;
        assert.equal(got.step, 2);
        assert.deepEqual(got.data.bank, bank);
        assert.equal(got.data.somethingElse, undefined, 'unknown fields are dropped');
    });

    test('another number never sees the draft', async () => {
        const mine = await tokenOf();
        await D('PUT', '', { token: mine, body: { step: 1, data: { name: 'Sunil Verma' } } });
        const other = await tokenOf('9866000322');
        assert.equal((await D('GET', '', { token: other })).body.data.draft, null);
    });

    test('submitting the sign-up with the DRAFT photos (no files in the request) works, and the draft is gone afterwards', async () => {
        const token = await tokenOf();
        const refs = {};
        for (const [field, buf, type] of [['profilePhoto', PNG, 'image/png'], ['aadharPhoto', JPG, 'image/jpeg'], ['drivingLicensePhoto', PDF, 'application/pdf'], ['rcPhoto', PNG, 'image/png'], ['vehicleFrontPhoto', PNG, 'image/png'], ['vehicleBackPhoto', PNG, 'image/png']]) {
            const r = await photo(token, field, buf, type);
            assert.equal(r.status, 201, r.text);
            refs[field] = r.body.data.ref;
        }
        await D('PUT', '', { token, body: { step: 2, data: { name: 'Sunil Verma' } } });
        const fields = {
            name: 'Sunil Verma', phone: NEW, countryCode: '+91', email: '', address: '5 Rajwada', city: 'Indore', state: 'MP', vehicleType: 'bike', vehicleName: 'Honda Shine',
            vehicleNumber: 'mp09 ab 1234', drivingLicenseNumber: 'mp0920190001234', aadharNumber: '234567890123', vehicleColor: 'Black', dob: '1995-04-12', gender: 'male',
            emergencyName: 'Asha Verma', emergencyPhone: '9866000555', drivingLicenseExpiry: '2099-12-31', deliveryType: 'both', acceptTerms: 'true', acceptBackgroundCheck: 'true', ...refs,
        };
        const r = await app.call('POST', '/food/delivery/register', { mp: multipart(fields, []) });
        assert.equal(r.status, 201, r.text);
        const doc = await FoodDeliveryPartner.findOne({ phone: NEW }).lean();
        assert.equal(doc.status, 'pending');
        assert.equal(doc.rcPhoto, refs.rcPhoto);
        assert.equal(doc.profilePhoto, refs.profilePhoto);
        assert.equal(await RegistrationDraft.countDocuments({ app: 'rider', phone: NEW }), 0);
    });

    test('starting over (DELETE) removes the draft; the token of one number cannot delete another number\'s draft', async () => {
        const token = await tokenOf();
        await D('PUT', '', { token, body: { step: 1, data: { name: 'Sunil Verma' } } });
        await photo(token, 'profilePhoto');
        const other = await tokenOf('9866000322');
        await D('DELETE', '', { token: other });
        assert.ok((await D('GET', '', { token })).body.data.draft);
        assert.equal((await D('DELETE', '', { token })).body.data.cleared, true);
        assert.equal((await D('GET', '', { token })).body.data.draft, null);
    });
});
