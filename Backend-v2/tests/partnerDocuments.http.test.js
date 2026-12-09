import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { startTestDb } from './helpers/testDb.js';
import { startPartnerApp, multipart, PNG, JPG } from './helpers/partnerHarness.js';
import { config } from '../src/platform/config/env.js';
import { FoodRestaurant } from '../src/verticals/food/domains/restaurants/restaurant.model.js';
import { FoodZone } from '../src/verticals/food/domains/admin/pricingConfig.models.js';
import { QCSeller } from '../src/verticals/quickCommerce/domains/restaurants/restaurant.model.js';
import { QCZone } from '../src/verticals/quickCommerce/domains/admin/pricingConfig.models.js';
import { OtpChallenge, PhoneProof } from '../src/core/otp/otp.js';
import { AuthSession } from '../src/core/auth/sessions.js';
import { AdminAccount, tokenRoleOf } from '../src/core/identity/admin.model.js';
import { hashPassword } from '../src/core/identity/password.js';
import { sessions } from '../src/core/auth/sessions.js';
import { signApplicantToken } from '../src/verticals/food/domains/partner/applicantToken.js';
import { PartnerDocumentSettings, saveDocumentSettings, getDocumentSettings, legalWarnings, missingDocument } from '../src/core/partners/partnerDocuments.js';

const box = [{ latitude: 22.6, longitude: 75.7 }, { latitude: 22.6, longitude: 76.0 }, { latitude: 22.85, longitude: 76.0 }, { latitude: 22.85, longitude: 75.7 }];
const PHONE = '9844444444';
const row = (key, label, over = {}) => ({ key, label, required: true, active: true, askNumber: false, numberLabel: '', askExpiry: false, foodOnly: false, ...over });
const onboardingTokenFor = (phone, type) => jwt.sign({ purpose: 'partner_onboarding', phone, type }, `${config.auth.accessSecret}:partner-onboarding`, { expiresIn: '1h' });

describe('partner documents: the admin decides what a restaurant / store uploads at sign-up (real app, real replica set)', () => {
    let db; let app;
    before(async () => {
        db = await startTestDb();
        await Promise.all([FoodRestaurant.init(), QCSeller.init(), OtpChallenge.init(), PhoneProof.init(), AuthSession.init(), QCZone.init(), PartnerDocumentSettings.init()]);
        app = await startPartnerApp();
    }, { timeout: 180000 });
    after(async () => { await app?.close(); await db?.stop(); });
    beforeEach(async () => {
        await db.clear();
        app.sent.length = 0;
        await FoodZone.create({ name: 'Indore', coordinates: box });
        await QCZone.create({ name: 'Indore Quick', coordinates: box });
    });

    describe('the list', () => {
        test('no settings: PAN and FSSAI required, GST optional, FSSAI food-only; the public config shows them', async () => {
            const r = await app.call('GET', '/food/restaurant/documents-config');
            assert.equal(r.status, 200, r.text);
            const keys = r.body.data.documents.map((d) => `${d.key}:${d.required}`);
            assert.deepEqual(keys, ['pan:true', 'gst:false', 'fssai:true']);
            const q = await app.call('GET', '/qc/partner/documents-config');
            assert.equal(q.status, 200, q.text);
            assert.equal(q.body.data.documents.find((d) => d.key === 'fssai').foodOnly, true);
        });

        test('a saved list: a new document appears, a switched-off one is hidden; built-ins cannot be deleted; duplicate or bad keys are refused', async () => {
            await saveDocumentSettings('food', { documents: [row('pan', 'PAN card', { askNumber: true }), row('fssai', 'FSSAI licence', { active: false }), row('shop_licence', 'Shop licence', { askNumber: true, numberLabel: 'Licence number' })] });
            const list = await getDocumentSettings('food');
            assert.equal(list.find((d) => d.key === 'gst').active, false, 'a built-in left out is kept, switched off');
            const r = await app.call('GET', '/food/restaurant/documents-config');
            assert.deepEqual(r.body.data.documents.map((d) => d.key), ['pan', 'shop_licence']);
            assert.equal(r.body.data.documents[1].numberLabel, 'Licence number');
            await assert.rejects(saveDocumentSettings('food', { documents: [row('pan', 'A'.repeat(3)), row('pan', 'Again')] }), /same key/);
            await assert.rejects(saveDocumentSettings('food', { documents: [row('Bad Key!', 'Bad')] }));
            assert.equal(legalWarnings(list).length, 2, 'GST and FSSAI off: two warnings');
            // the qc list is its own
            assert.equal((await getDocumentSettings('qc')).find((d) => d.key === 'fssai').active, true);
        });

        test('an off document is never required, even if it was marked required', async () => {
            const saved = await saveDocumentSettings('qc', { documents: [row('pan', 'PAN', { active: false, required: true })] });
            assert.equal(saved.find((d) => d.key === 'pan').required, false);
        });

        test('missingDocument names the first thing missing', () => {
            const asked = [row('pan', 'PAN card'), row('trade', 'Trade licence', { askNumber: true })];
            assert.match(missingDocument(asked, {}), /PAN number/);
            assert.match(missingDocument(asked, { panNumber: 'X', panImage: 'k' }), /Trade licence/);
            assert.match(missingDocument(asked, { panNumber: 'X', panImage: 'k', extraDocuments: [{ key: 'trade', file: 'f' }] }), /Trade licence number/);
            assert.equal(missingDocument(asked, { panNumber: 'X', panImage: 'k', extraDocuments: [{ key: 'trade', file: 'f', number: '12' }] }), null);
        });
    });

    describe('restaurant sign-up follows the list', () => {
        const login = async () => {
            await app.call('POST', '/food/auth/restaurant/request-otp', { body: { phone: PHONE } });
            return app.call('POST', '/food/auth/restaurant/verify-otp', { body: { phone: PHONE, otp: app.lastCode() } });
        };
        const base = (over = {}) => ({
            restaurantName: 'Tandoor House', ownerName: 'Asha Verma', ownerEmail: 'asha@example.com', ownerPhone: PHONE, gstRegistered: 'false',
            accountNumber: '123456789012', ifscCode: 'HDFC0001234', accountHolderName: 'Asha Verma', ...over,
        });
        const register = (fields, files) => app.call('POST', '/food/restaurant/register', { mp: multipart(fields, files) });

        test('defaults: without FSSAI the sign-up is refused (as before)', async () => {
            await login();
            const r = await register(base({ panNumber: 'ABCDE1234F', nameOnPan: 'Asha Verma' }), [{ name: 'panImage', buffer: PNG }]);
            assert.equal(r.status, 400, r.text);
            assert.match(r.body.message, /FSSAI/);
        });

        test('FSSAI switched off and a Shop licence added: the restaurant signs up with PAN + Shop licence; the licence is kept privately with its number', async () => {
            await saveDocumentSettings('food', { documents: [row('pan', 'PAN card', { askNumber: true }), row('fssai', 'FSSAI licence', { active: false }), row('shop_licence', 'Shop licence', { askNumber: true })] });
            await login();
            const missing = await register(base({ panNumber: 'ABCDE1234F', nameOnPan: 'Asha Verma' }), [{ name: 'panImage', buffer: PNG }]);
            assert.equal(missing.status, 400, missing.text);
            assert.match(missing.body.message, /Shop licence/);
            const r = await register(base({ panNumber: 'ABCDE1234F', nameOnPan: 'Asha Verma', doc_shop_licence_number: 'SL-77' }), [{ name: 'panImage', buffer: PNG }, { name: 'doc_shop_licence', buffer: JPG, filename: 's.jpg', type: 'image/jpeg' }]);
            assert.equal(r.status, 201, r.text);
            const saved = await FoodRestaurant.findOne({ ownerPhoneLast10: PHONE }).lean();
            assert.equal(saved.fssaiNumber, undefined);
            assert.equal(saved.extraDocuments.length, 1);
            assert.equal(saved.extraDocuments[0].key, 'shop_licence');
            assert.equal(saved.extraDocuments[0].number, 'SL-77');
            assert.equal(saved.extraDocuments[0].status, 'pending');
            assert.match(saved.extraDocuments[0].file, /^private\//);
        });

        test('PAN made optional: a restaurant may sign up without it', async () => {
            await saveDocumentSettings('food', { documents: [row('pan', 'PAN card', { required: false, askNumber: true }), row('fssai', 'FSSAI licence', { active: false })] });
            await login();
            const r = await register(base(), []);
            assert.equal(r.status, 201, r.text);
        });
    });

    describe('store application follows the list', () => {
        const P = (method, path, opts) => app.call(method, `/qc/partner${path}`, opts);
        const form = (over = {}) => ({
            termsAccepted: true, restaurantName: 'Fresh Mart', ownerName: 'Meena', ownerEmail: 'meena@example.com', addressLine1: '4 Palasia', city: 'Indore', state: 'MP', pincode: '452001',
            latitude: 22.72, longitude: 75.86, accountHolderName: 'Meena', accountNumber: '123456789012', ifscCode: 'hdfc0001234', ...over,
        });

        test('a required Trade licence: refused without it, kept with it (as a private file, pending review)', async () => {
            await saveDocumentSettings('qc', { documents: [row('trade', 'Trade licence', { askNumber: true })] });
            const headers = { 'x-onboarding-token': onboardingTokenFor(PHONE, 'store') };
            const no = await P('POST', '/application', { headers, body: form() });
            assert.equal(no.status, 400, no.text);
            assert.match(no.body.message, /Trade licence/);
            const outside = await P('POST', '/application', { headers, body: form({ doc_trade: 'https://evil.example.com/x.jpg', doc_trade_number: 'T1' }) });
            assert.equal(outside.status, 400, 'an outside address is never stored as a document');
            const ok = await P('POST', '/application', { headers, body: form({ doc_trade: 'private/qc/partners/documents/0123456789abcdef0123456789abcdef.webp', doc_trade_number: 'T1' }) });
            assert.equal(ok.status, 200, ok.text);
            const s = await QCSeller.findOne({ ownerPhone: PHONE }).lean();
            assert.equal(s.extraDocuments[0].key, 'trade');
            assert.equal(s.extraDocuments[0].number, 'T1');
        });

        test('a food-only document is not asked of a store that sells no food', async () => {
            await saveDocumentSettings('qc', { documents: [row('fssai', 'FSSAI', { askNumber: true }), row('drug', 'Food safety extra', { foodOnly: true })] });
            const headers = { 'x-onboarding-token': onboardingTokenFor(PHONE, 'store') };
            const r = await P('POST', '/application', { headers, body: form({ storeType: 'electronics' }) });
            assert.equal(r.status, 200, r.text);
        });
    });

    describe('the admin checks each added document', () => {
        const JPG2 = Buffer.concat([JPG]); // a second picture: the server stores each upload under its own name
        const adminToken = async () => {
            const admin = await AdminAccount.create({ name: 'Boss', email: `boss-${Date.now()}@example.com`, adminLevel: 'platform_superadmin', role: 'Superadmin', permissions: [], passwordHash: await hashPassword('Passw0rd!x') });
            return (await sessions.issue({ userId: String(admin._id), role: tokenRoleOf(admin) })).accessToken;
        };
        const signUp = async () => {
            await saveDocumentSettings('food', { documents: [row('pan', 'PAN card', { askNumber: true }), row('fssai', 'FSSAI', { active: false }), row('shop_licence', 'Shop licence', { askNumber: true })] });
            await app.call('POST', '/food/auth/restaurant/request-otp', { body: { phone: PHONE } });
            await app.call('POST', '/food/auth/restaurant/verify-otp', { body: { phone: PHONE, otp: app.lastCode() } });
            const fields = { restaurantName: 'Tandoor House', ownerName: 'Asha Verma', ownerEmail: 'asha@example.com', ownerPhone: PHONE, gstRegistered: 'false', accountNumber: '123456789012', ifscCode: 'HDFC0001234', panNumber: 'ABCDE1234F', nameOnPan: 'Asha Verma', doc_shop_licence_number: 'SL-1' };
            const r = await app.call('POST', '/food/restaurant/register', { mp: multipart(fields, [{ name: 'panImage', buffer: PNG }, { name: 'doc_shop_licence', buffer: JPG, filename: 's.jpg', type: 'image/jpeg' }]) });
            assert.equal(r.status, 201, r.text);
            return FoodRestaurant.findOne({ ownerPhoneLast10: PHONE }).lean();
        };

        test('turned down -> the application goes back with that reason; it cannot be approved; the partner must send a new one; then approved', async () => {
            const rest = await signUp();
            const tok = await adminToken();
            const A = (path, body) => app.call('POST', `/food/admin/restaurants/${rest._id}${path}`, { auth: tok, body });

            const view = await app.call('GET', `/food/admin/restaurants/${rest._id}`, { auth: tok });
            assert.equal(view.status, 200, view.text);
            const shown = (view.body.data.restaurant || view.body.data).extraDocuments;
            assert.equal(shown[0].key, 'shop_licence');
            assert.match(shown[0].image, /files\/private/, 'the admin sees a short-lived link, never the storage key');

            assert.equal((await A('/extra-documents/nope/reject', { reason: 'blurry photo' })).status, 404);
            assert.equal((await A('/extra-documents/shop_licence/reject', {})).status, 400, 'a reason is needed');
            const no = await A('/extra-documents/shop_licence/reject', { reason: 'Photo is blurry' });
            assert.equal(no.status, 200, no.text);
            let r = await FoodRestaurant.findById(rest._id).lean();
            assert.equal(r.status, 'rejected');
            assert.match(r.rejectionReason, /Shop licence: Photo is blurry/);
            assert.equal(r.extraDocuments[0].status, 'rejected');

            const t = signApplicantToken(PHONE);
            const H = { 'x-onboarding-token': t };
            const seen = await app.call('GET', '/food/restaurant/applicant/documents', { headers: H });
            assert.deepEqual(seen.body.data.extrasToFix, ['shop_licence']);
            assert.deepEqual(seen.body.data.toFix, [], 'PAN was not turned down: nothing to fix there');
            const same = await app.call('PUT', '/food/restaurant/applicant/documents', { headers: H, mp: multipart({}, []) });
            assert.equal(same.status, 400);
            assert.match(same.body.message, /corrected Shop licence/);
            const fixed = await app.call('PUT', '/food/restaurant/applicant/documents', { headers: H, mp: multipart({ doc_shop_licence_number: 'SL-2' }, [{ name: 'doc_shop_licence', buffer: JPG2, filename: 's2.jpg', type: 'image/jpeg' }]) });
            assert.equal(fixed.status, 200, fixed.text);
            r = await FoodRestaurant.findById(rest._id).lean();
            assert.equal(r.status, 'pending');
            assert.equal(r.extraDocuments[0].status, 'pending');
            assert.equal(r.extraDocuments[0].number, 'SL-2');

            const yes = await app.call('PATCH', `/food/admin/restaurants/${rest._id}/approve`, { auth: tok, body: {} });
            const approve = yes.status === 404 ? await A('/approve', {}) : yes;
            assert.equal(approve.status, 200, approve.text);
            r = await FoodRestaurant.findById(rest._id).lean();
            assert.equal(r.status, 'approved');
            assert.equal(r.extraDocuments[0].status, 'approved', 'approving the application approves every document');
        });

        test('a document the admin made required after the restaurant applied is asked when it sends its application again', async () => {
            const rest = await signUp();
            const tok = await adminToken();
            assert.equal((await app.call('POST', `/food/admin/restaurants/${rest._id}/document-checks/pan/reject`, { auth: tok, body: { reason: 'PAN photo cut off' } })).status, 200);
            await saveDocumentSettings('food', { documents: [row('pan', 'PAN card', { askNumber: true }), row('fssai', 'FSSAI', { active: false }), row('shop_licence', 'Shop licence', { askNumber: true }), row('trade', 'Trade licence')] });
            const H = { 'x-onboarding-token': signApplicantToken(PHONE) };
            const seen = await app.call('GET', '/food/restaurant/applicant/documents', { headers: H });
            assert.deepEqual(seen.body.data.toFix, ['pan']);
            assert.deepEqual(seen.body.data.extrasToFix, ['trade'], 'the new required document is asked; the accepted-as-sent Shop licence is not');
            const noTrade = await app.call('PUT', '/food/restaurant/applicant/documents', { headers: H, mp: multipart({ panNumber: 'ABCDE1234G', nameOnPan: 'Asha Verma' }, [{ name: 'panImage', buffer: JPG, filename: 'p.jpg', type: 'image/jpeg' }]) });
            assert.equal(noTrade.status, 400);
            assert.match(noTrade.body.message, /Trade licence/);
            const ok = await app.call('PUT', '/food/restaurant/applicant/documents', { headers: H, mp: multipart({ panNumber: 'ABCDE1234G', nameOnPan: 'Asha Verma' }, [{ name: 'panImage', buffer: JPG, filename: 'p.jpg', type: 'image/jpeg' }, { name: 'doc_trade', buffer: PNG }]) });
            assert.equal(ok.status, 200, ok.text);
            const r = await FoodRestaurant.findById(rest._id).lean();
            assert.equal(r.status, 'pending');
            assert.deepEqual(r.extraDocuments.map((d) => d.key).sort(), ['shop_licence', 'trade']);
        });

        test('an application with a turned-down added document cannot be approved as a whole', async () => {
            const rest = await signUp();
            const tok = await adminToken();
            await FoodRestaurant.updateOne({ _id: rest._id }, { $set: { 'extraDocuments.0.status': 'rejected', 'extraDocuments.0.rejectionReason': 'expired', status: 'pending' } });
            const yes = await app.call('PATCH', `/food/admin/restaurants/${rest._id}/approve`, { auth: tok, body: {} });
            const approve = yes.status === 404 ? await app.call('POST', `/food/admin/restaurants/${rest._id}/approve`, { auth: tok, body: {} }) : yes;
            assert.equal(approve.status, 409, approve.text);
            assert.match(approve.body.message, /Shop licence/);
        });

        test('a store: the turned-down document must be sent again; an accepted one cannot be swapped', async () => {
            await saveDocumentSettings('qc', { documents: [row('trade', 'Trade licence'), row('noc', 'NOC')] });
            const headers = { 'x-onboarding-token': onboardingTokenFor(PHONE, 'store') };
            const P = (body) => app.call('POST', '/qc/partner/application', { headers, body });
            const k = (c) => `private/qc/partners/documents/${c.repeat(32)}.webp`;
            const base = { termsAccepted: true, restaurantName: 'Fresh Mart', ownerName: 'Meena', accountNumber: '123456789012', ifscCode: 'hdfc0001234', latitude: 22.72, longitude: 75.86 };
            assert.equal((await P({ ...base, doc_trade: k('a'), doc_noc: k('b') })).status, 200);
            const s = await QCSeller.findOne({ ownerPhone: PHONE }).lean();
            const tok = await adminToken();
            assert.equal((await app.call('POST', `/qc/admin/restaurants/${s._id}/extra-documents/trade/approve`, { auth: tok, body: {} })).status, 200);
            const no = await app.call('POST', `/qc/admin/restaurants/${s._id}/extra-documents/noc/reject`, { auth: tok, body: { reason: 'Wrong paper' } });
            assert.equal(no.status, 200, no.text);
            const app1 = await app.call('GET', '/qc/partner/application', { headers });
            assert.deepEqual(app1.body.data.application.extrasToFix, ['noc']);
            const unchanged = await P({});
            assert.equal(unchanged.status, 400);
            assert.match(unchanged.body.message, /corrected NOC/);
            // a corrected number alone (the photo on file kept) is a correction too
            await saveDocumentSettings('qc', { documents: [row('trade', 'Trade licence'), row('noc', 'NOC', { askNumber: true })] });
            const numberOnly = await P({ doc_noc_number: 'N-2' });
            assert.equal(numberOnly.status, 200, numberOnly.text);
            assert.equal((await QCSeller.findById(s._id).lean()).extraDocuments.find((d) => d.key === 'noc').number, 'N-2');
            await QCSeller.updateOne({ _id: s._id }, { $set: { status: 'rejected', 'extraDocuments.$[n].status': 'rejected', 'extraDocuments.$[n].rejectionReason': 'again' } }, { arrayFilters: [{ 'n.key': 'noc' }] });
            const ok = await P({ doc_trade: k('c'), doc_noc: k('d') });
            assert.equal(ok.status, 200, ok.text);
            const after = await QCSeller.findById(s._id).lean();
            const by = Object.fromEntries(after.extraDocuments.map((d) => [d.key, d]));
            assert.equal(by.trade.file, k('a'), 'the accepted Trade licence was not swapped');
            assert.equal(by.trade.status, 'approved');
            assert.equal(by.noc.file, k('d'));
            assert.equal(by.noc.status, 'pending');
            assert.equal(after.status, 'pending');
        });
    });
});
