import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestDb } from './helpers/testDb.js';
import { startPartnerApp, multipart, PNG, JPG, PDF } from './helpers/partnerHarness.js';
import { FoodRestaurant } from '../src/verticals/food/domains/restaurants/restaurant.model.js';
import { FoodZone } from '../src/verticals/food/domains/admin/pricingConfig.models.js';
import { OtpChallenge, PhoneProof } from '../src/core/otp/otp.js';
import { AuthSession } from '../src/core/auth/sessions.js';
import { hashPassword } from '../src/core/identity/password.js';
import { signAccessToken } from '../src/core/auth/token.js';
import { Customer } from '../src/core/customers/customer.model.js';

const box = [{ latitude: 22.6, longitude: 75.7 }, { latitude: 22.6, longitude: 76.0 }, { latitude: 22.85, longitude: 76.0 }, { latitude: 22.85, longitude: 75.7 }];
const PHONE = '9811111111';

describe('restaurant partner: sign-in and sign-up (real app, real replica set)', () => {
    let db; let app; let zone;
    before(async () => {
        db = await startTestDb();
        await Promise.all([FoodRestaurant.init(), OtpChallenge.init(), PhoneProof.init(), AuthSession.init()]);
        app = await startPartnerApp();
    }, { timeout: 180000 });
    after(async () => { await app?.close(); await db?.stop(); });
    beforeEach(async () => {
        await db.clear();
        app.sent.length = 0;
        zone = await FoodZone.create({ name: 'Indore', coordinates: box });
    });

    const login = async (phone = PHONE) => {
        await app.call('POST', '/food/auth/restaurant/request-otp', { body: { phone } });
        return app.call('POST', '/food/auth/restaurant/verify-otp', { body: { phone, otp: app.lastCode() } });
    };

    const form = (over = {}) => ({
        restaurantName: 'Spice Garden', pureVegRestaurant: 'false', ownerName: 'Ravi Kumar', ownerEmail: 'Ravi@Example.com', ownerPhone: PHONE,
        primaryContactNumber: PHONE, zoneId: '', addressLine1: '12 MG Road', area: 'Vijay Nagar', city: 'Indore', state: 'MP', pincode: '452010',
        latitude: '22.72', longitude: '75.86', cuisines: 'North Indian,Chinese', estimatedDeliveryTime: '30-35 mins', openingTime: '09:00', closingTime: '23:00',
        openDays: 'Monday,Tuesday,Wednesday', panNumber: 'abcde1234f', nameOnPan: 'Ravi Kumar', gstRegistered: 'false',
        fssaiNumber: '12345678901234', fssaiExpiry: '2031-01-01', accountNumber: '123456789012', ifscCode: 'hdfc0001234', accountHolderName: 'Ravi Kumar', accountType: 'current',
        ...over,
    });
    const docs = [{ name: 'panImage', buffer: PNG }, { name: 'fssaiImage', buffer: JPG }];
    const register = (fields = form(), files = docs) => app.call('POST', '/food/restaurant/register', { mp: multipart(fields, files) });
    const verifyPhoneForSignup = async () => { const r = await login(); assert.equal(r.body.data.needsRegistration, true); return r; };
    const approve = (extra = {}) => FoodRestaurant.updateOne({ ownerPhoneLast10: PHONE }, { $set: { status: 'approved', ...extra } });

    describe('one-time code', () => {
        test('asking for a code never reveals whether the number has an account', async () => {
            const unknown = await app.call('POST', '/food/auth/restaurant/request-otp', { body: { phone: '9000000000' } });
            await verifyPhoneForSignup();
            await register();
            const known = await app.call('POST', '/food/auth/restaurant/request-otp', { body: { phone: PHONE } });
            assert.equal(unknown.status, 200);
            assert.deepEqual(Object.keys(unknown.body.data).sort(), Object.keys(known.body.data).sort());
        });

        test('garbage phone numbers and codes are 400s', async () => {
            for (const phone of ['', 'abc', '123', null, { $ne: 1 }, ['9811111111']]) {
                const r = await app.call('POST', '/food/auth/restaurant/request-otp', { body: { phone } });
                assert.equal(r.status, 400, JSON.stringify(phone));
            }
            await app.call('POST', '/food/auth/restaurant/request-otp', { body: { phone: PHONE } });
            for (const otp of ['', 'abcd', null, { $gt: '' }, '1']) {
                const r = await app.call('POST', '/food/auth/restaurant/verify-otp', { body: { phone: PHONE, otp } });
                assert.equal(r.status, 400, JSON.stringify(otp));
            }
        });

        test('a wrong code is refused and five wrong codes lock the challenge', async () => {
            await app.call('POST', '/food/auth/restaurant/request-otp', { body: { phone: PHONE } });
            const right = app.lastCode(); const wrong = right === '0000' ? '1111' : '0000';
            for (let i = 0; i < 5; i += 1) assert.equal((await app.call('POST', '/food/auth/restaurant/verify-otp', { body: { phone: PHONE, otp: wrong } })).status, 400);
            assert.equal((await app.call('POST', '/food/auth/restaurant/verify-otp', { body: { phone: PHONE, otp: right } })).status, 429);
        });
    });

    describe('sign-up', () => {
        test('the whole flow: unknown number -> sign-up -> waiting for review -> approved -> signed in', async () => {
            await verifyPhoneForSignup();
            const r = await register();
            assert.equal(r.status, 201, r.text);
            assert.equal(r.body.data.status, 'pending');

            const doc = await FoodRestaurant.findOne({ ownerPhoneLast10: PHONE }).lean();
            assert.equal(doc.status, 'pending');
            assert.equal(doc.ownerEmail, 'ravi@example.com');
            assert.equal(doc.panNumber, 'ABCDE1234F');
            assert.equal(doc.ifscCode, 'HDFC0001234');
            assert.deepEqual(doc.cuisines, ['North Indian', 'Chinese']);
            assert.equal(String(doc.zoneId), String(zone._id), 'zone found from the pin');
            assert.deepEqual(doc.location.coordinates, [75.86, 22.72]);
            assert.match(doc.panImage, /^private\//, 'identity papers are stored privately');
            assert.match(doc.fssaiImage, /^private\//);
            assert.ok(doc.bankUpdatedAt);

            // pending: a code proves the phone but gives no tokens
            const pending = await login();
            assert.equal(pending.body.data.pendingApproval, true);
            assert.equal(pending.body.data.isRejected, false);
            assert.equal(pending.body.data.accessToken, undefined);

            await approve();
            const ok = await login();
            const d = ok.body.data;
            assert.ok(d.accessToken && d.refreshToken);
            assert.equal(d.user.name, 'Spice Garden');
            assert.equal(d.user.restaurantName, 'Spice Garden');
            assert.equal(d.restaurant.status, 'approved');
            assert.equal(d.user.portalPassword, undefined);
            assert.equal(d.user.fcmTokens, undefined);

            const cur = await app.call('GET', '/food/restaurant/current', { auth: d.accessToken });
            assert.equal(cur.status, 200);
            assert.equal(cur.body.data.restaurant.ownerEmail, 'ravi@example.com');
            assert.match(cur.body.data.restaurant.panImage.url, /\/api\/v1\/files\/private\?key=/, 'documents are shown only as signed links');
        });

        test('the push address of the phone is kept with the application, so the decision reaches this phone', async () => {
            await verifyPhoneForSignup();
            const r = await register(form({ fcmToken: 'restaurant-phone-1' }));
            assert.equal(r.status, 201, r.text);
            const doc = await FoodRestaurant.findOne({ ownerPhoneLast10: PHONE }).lean();
            assert.deepEqual(doc.fcmTokenMobile, ['restaurant-phone-1']);
        });

        test('without a phone proof nobody can register for a number', async () => {
            const r = await register();
            assert.equal(r.status, 403);
            assert.equal(r.body.code ?? r.body.error?.code ?? 'PHONE_NOT_VERIFIED', 'PHONE_NOT_VERIFIED');
            assert.equal(await FoodRestaurant.countDocuments(), 0);
        });

        test('the proof is for ONE number and works once', async () => {
            await verifyPhoneForSignup();
            const other = await register(form({ ownerPhone: '9822222222', primaryContactNumber: '9822222222' }));
            assert.equal(other.status, 403, 'a proof for 9811111111 does not cover 9822222222');
            assert.equal((await register()).status, 201);
            const again = await register(form({ restaurantName: 'Another Place' }));
            assert.equal(again.status, 403, 'used up');
        });

        test('a refused form gives the proof back, so the person can fix it and send again', async () => {
            await verifyPhoneForSignup();
            const bad = await register(form({ panNumber: 'nope' }));
            assert.equal(bad.status, 400);
            const noDocs = await register(form(), []);
            assert.equal(noDocs.status, 400);
            assert.equal((await register()).status, 201);
        });

        test('validation: bad email, ifsc, gst, expired licence, a pin outside every zone, half a pin', async () => {
            await verifyPhoneForSignup();
            for (const over of [{ ownerEmail: 'nope' }, { ifscCode: 'ABC' }, { accountNumber: '12' }, { fssaiNumber: '123' }, { fssaiExpiry: '2001-01-01' },
                { latitude: '95' }, { latitude: '40.0', longitude: '10.0' }, { longitude: '' , latitude: '22.7' }, { upiId: 'nope' }, { restaurantName: 'x' }, { gstRegistered: 'true' }, { ownerPhone: '12345' }]) {
                const r = await register(form(over));
                assert.equal(r.status, 400, JSON.stringify(over));
            }
            assert.equal(await FoodRestaurant.countDocuments(), 0);
            assert.equal((await register()).status, 201, 'proof survived every refusal');
        });

        test('a restaurant signs up without address, map pin, zone or cuisines: those are filled in later for the outlet', async () => {
            await verifyPhoneForSignup();
            const minimal = form({
                description: 'Family restaurant since 1998', bankName: 'HDFC Bank', upiId: 'ravi@hdfc', accountType: 'savings',
                zoneId: '', addressLine1: '', area: '', city: '', state: '', pincode: '', latitude: '', longitude: '', cuisines: '',
                estimatedDeliveryTime: '', openDays: '', accountHolderName: '',
            });
            delete minimal.openingTime; delete minimal.closingTime;
            const r = await register(minimal);
            assert.equal(r.status, 201, r.text);
            const row = await FoodRestaurant.findOne({ ownerPhoneLast10: PHONE }).lean();
            assert.equal(row.description, 'Family restaurant since 1998');
            assert.equal(row.bankName, 'HDFC Bank');
            assert.equal(row.upiId, 'ravi@hdfc');
            assert.equal(row.accountHolderName, 'Ravi Kumar', 'defaults to the owner name');
            assert.equal(row.location, undefined);
            assert.equal(row.zoneId, undefined);
            assert.equal(row.status, 'pending');
        });

        test('an image that is not one of ours (outside link, script, someone else\'s document) is refused', async () => {
            await verifyPhoneForSignup();
            const evil = (over) => register(form(over), docs.filter((d) => !(d.name in over)));
            for (const over of [{ profileImage: 'https://evil.example/x.png' }, { menuImages: 'javascript:alert(1)' }, { profileImage: 'private/restaurant-docs/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.pdf' }]) {
                const r = await evil({ ...over, panImage: '' });
                assert.equal(r.status, 400, JSON.stringify(over));
            }
            const script = await register(form(), [{ name: 'panImage', buffer: Buffer.from('<script>alert(1)</script>'.repeat(5)), type: 'image/png', filename: 'a.png' }, docs[1]]);
            assert.equal(script.status, 400, 'a script renamed .png');
        });

        test('uploaded-ahead documents (upload-attachment) are accepted back as links; public photos too', async () => {
            await verifyPhoneForSignup();
            const pan = await app.call('POST', '/food/restaurant/upload-attachment', { mp: multipart({ folder: 'pan' }, [{ name: 'file', buffer: PNG }]) });
            assert.equal(pan.status, 201);
            assert.match(pan.body.data.url, /files\/private\?key=private/, 'identity papers come back as a signed link');
            const profile = await app.call('POST', '/food/restaurant/upload-attachment', { mp: multipart({ folder: 'profile' }, [{ name: 'file', buffer: PNG }]) });
            assert.match(profile.body.data.url, /\/api\/v1\/files\/public\//);
            const publicFile = await app.call('GET', new URL(profile.body.data.url, 'http://x').pathname.replace('/api/v1', ''));
            assert.equal(publicFile.status, 200);
            assert.equal(publicFile.headers.get('x-content-type-options'), 'nosniff');

            const r = await register(form({ panImage: pan.body.data.url, profileImage: profile.body.data.url }), [docs[1]]);
            assert.equal(r.status, 201, r.text);
            const doc = await FoodRestaurant.findOne({ ownerPhoneLast10: PHONE }).lean();
            assert.match(doc.panImage, /^private\//);
            assert.match(doc.profileImage, /\/api\/v1\/files\/public\//);
        });

        test('upload-attachment refuses non-images and has no way to write outside the upload folder', async () => {
            const html = await app.call('POST', '/food/restaurant/upload-attachment', { mp: multipart({ folder: 'profile' }, [{ name: 'file', buffer: Buffer.from('<html><script>1</script></html>'), type: 'text/html', filename: 'a.html' }]) });
            assert.equal(html.status, 400);
            const pdfPublic = await app.call('POST', '/food/restaurant/upload-attachment', { mp: multipart({ folder: 'profile' }, [{ name: 'file', buffer: PDF, type: 'application/pdf' }]) });
            assert.equal(pdfPublic.status, 400, 'a public photo slot takes images only');
            const traversal = await app.call('POST', '/food/restaurant/upload-attachment', { mp: multipart({ folder: '../../../etc' }, [{ name: 'file', buffer: PNG }]) });
            assert.equal(traversal.status, 201);
            assert.match(traversal.body.data.publicId, /^public\/onboarding\/etc\/[a-f0-9]{32}\.webp$/);
            assert.equal((await app.call('POST', '/food/restaurant/upload-attachment', {})).status, 400);
        });

        test('registering twice: pending -> 409; the same shop under another phone is a different shop', async () => {
            await verifyPhoneForSignup();
            assert.equal((await register()).status, 201);
            await verifyPhoneForSignup().catch(() => {}); // pending numbers get no proof
            const again = await register();
            assert.ok([403, 409].includes(again.status));
            assert.equal(await FoodRestaurant.countDocuments(), 1);
        });

        test('two sign-ups racing on one proof: exactly one gets in', async () => {
            await verifyPhoneForSignup();
            const rs = await Promise.all([register(), register(), register()]);
            assert.equal(rs.filter((r) => r.status === 201).length, 1);
            assert.equal(await FoodRestaurant.countDocuments(), 1);
        });

        test('a store the admin turned away signs in to its reason, and can apply again', async () => {
            await verifyPhoneForSignup();
            await register();
            await FoodRestaurant.updateOne({ ownerPhoneLast10: PHONE }, { $set: { status: 'rejected', rejectionReason: 'FSSAI photo blurry' } });
            const r = await login();
            assert.equal(r.body.data.pendingApproval, true);
            assert.equal(r.body.data.isRejected, true);
            assert.equal(r.body.data.rejectionReason, 'FSSAI photo blurry');
            assert.equal(r.body.data.accessToken, undefined);
            const again = await register(form({ cuisines: 'Pizza' }));
            assert.equal(again.status, 201, again.text);
            const doc = await FoodRestaurant.findOne({ ownerPhoneLast10: PHONE }).lean();
            assert.equal(doc.status, 'pending');
            assert.equal(doc.rejectionReason, '');
            assert.deepEqual(doc.cuisines, ['Pizza']);
            assert.equal(await FoodRestaurant.countDocuments(), 1);
        });

        test('applying again under a corrected name reopens the same application instead of starting a second one', async () => {
            await verifyPhoneForSignup();
            await register();
            await FoodRestaurant.updateOne({ ownerPhoneLast10: PHONE }, { $set: { status: 'rejected', rejectionReason: 'Name does not match the licence' } });
            const r = await login();
            assert.equal(r.body.data.isRejected, true);
            assert.equal(r.body.data.restaurant.restaurantName, 'Spice Garden');
            assert.ok('description' in r.body.data.restaurant && 'primaryContactNumber' in r.body.data.restaurant, 'what is needed to fill the form again');
            const again = await register(form({ restaurantName: 'Spice Garden Foods' }));
            assert.equal(again.status, 201, again.text);
            assert.equal(await FoodRestaurant.countDocuments(), 1, 'one application, not two');
            const doc = await FoodRestaurant.findOne({ ownerPhoneLast10: PHONE }).lean();
            assert.deepEqual([doc.restaurantName, doc.status, doc.rejectionReason], ['Spice Garden Foods', 'pending', '']);
        });
    });

    describe('an applicant the admin turned down: see why and send the documents again, with no sign-in', () => {
        const rejected = async (reason = 'PAN photo is blurry') => {
            await verifyPhoneForSignup();
            assert.equal((await register()).status, 201);
            await FoodRestaurant.updateOne({ ownerPhoneLast10: PHONE }, { $set: { status: 'rejected', rejectionReason: reason } });
            const r = await login();
            assert.equal(r.body.data.isRejected, true);
            return r.body.data.onboardingToken;
        };
        const H = (t) => ({ 'x-onboarding-token': t });
        const resend = (t, fields = {}, files = []) => app.call('PUT', '/food/restaurant/applicant/documents', { headers: H(t), mp: multipart(fields, files) });

        test('only a turned-down applicant gets the token; a waiting one and a signed-in one do not', async () => {
            await verifyPhoneForSignup();
            await register();
            assert.equal((await login()).body.data.onboardingToken, undefined, 'waiting for review');
            await FoodRestaurant.updateOne({ ownerPhoneLast10: PHONE }, { $set: { status: 'rejected' } });
            assert.ok((await login()).body.data.onboardingToken, 'turned down');
            await approve();
            const signed = (await login()).body.data;
            assert.ok(signed.accessToken); assert.equal(signed.onboardingToken, undefined);
        });

        test('a waiting or turned-down applicant\'s phone is kept at the code step, so the admin\'s decision can be pushed to it; once, never twice', async () => {
            await verifyPhoneForSignup();
            await register();
            const code = async (fcmToken) => {
                await app.call('POST', '/food/auth/restaurant/request-otp', { body: { phone: PHONE } });
                return app.call('POST', '/food/auth/restaurant/verify-otp', { body: { phone: PHONE, otp: app.lastCode(), platform: 'mobile', fcmToken } });
            };
            assert.equal((await code('tok-pending-1')).body.data.pendingApproval, true);
            await FoodRestaurant.updateOne({ ownerPhoneLast10: PHONE }, { $set: { status: 'rejected' } });
            await code('tok-pending-1');
            await code('tok-rejected-2');
            const row = await FoodRestaurant.findOne({ ownerPhoneLast10: PHONE }).select('+fcmTokenMobile').lean();
            assert.deepEqual([...row.fcmTokenMobile].sort(), ['tok-pending-1', 'tok-rejected-2']);
        });

        test('the applicant sees the reason and what was sent; the photos come back as signed private links', async () => {
            const t = await rejected('PAN photo is blurry');
            const g = await app.call('GET', '/food/restaurant/applicant/documents', { headers: H(t) });
            assert.equal(g.status, 200, g.text);
            const d = g.body.data;
            assert.deepEqual([d.restaurantName, d.status, d.rejectionReason], ['Spice Garden', 'rejected', 'PAN photo is blurry']);
            assert.equal(d.values.panNumber, 'ABCDE1234F');
            assert.equal(d.values.fssaiNumber, '12345678901234');
            assert.match(d.values.panImage, /files\/private\?key=/);
            assert.equal(d.values.accountNumber, undefined, 'only documents, never bank details');
        });

        test('corrected documents go back to review: the application is pending again, the reason is gone, the photos on file are kept unless replaced', async () => {
            const t = await rejected();
            const before = await FoodRestaurant.findOne({ ownerPhoneLast10: PHONE }).lean();
            const r = await resend(t, { panNumber: 'ZZZZZ9999Z', nameOnPan: 'Ravi Kumar', fssaiNumber: '99999999999999', fssaiExpiry: '2032-05-05' }, [{ name: 'panImage', buffer: JPG }]);
            assert.equal(r.status, 200, r.text);
            assert.equal(r.body.data.status, 'pending');
            const doc = await FoodRestaurant.findOne({ ownerPhoneLast10: PHONE }).lean();
            assert.deepEqual([doc.status, doc.rejectionReason, doc.panNumber, doc.fssaiNumber], ['pending', '', 'ZZZZZ9999Z', '99999999999999']);
            assert.notEqual(doc.panImage, before.panImage, 'the new PAN photo replaced the old');
            assert.equal(doc.fssaiImage, before.fssaiImage, 'the FSSAI photo was not sent, so it stays');
            assert.equal(await FoodRestaurant.countDocuments(), 1);
            // it is now waiting, so there is nothing turned-down left to fix
            assert.equal((await app.call('GET', '/food/restaurant/applicant/documents', { headers: H(t) })).status, 409);
        });

        test('what is wrong is refused with a reason and nothing is saved; the application stays turned down', async () => {
            const t = await rejected();
            for (const fields of [{ panNumber: 'bad' }, { fssaiNumber: '12' }, { fssaiExpiry: '2001-01-01' }, { gstRegistered: 'true' }, { gstRegistered: 'true', gstNumber: '22AAAAA0000A1Z5' }]) {
                assert.equal((await resend(t, fields)).status, 400, JSON.stringify(fields));
            }
            const doc = await FoodRestaurant.findOne({ ownerPhoneLast10: PHONE }).lean();
            assert.deepEqual([doc.status, doc.panNumber], ['rejected', 'ABCDE1234F']);
            assert.equal((await resend(t, { gstRegistered: 'true', gstNumber: '22AAAAA0000A1Z5' }, [{ name: 'gstImage', buffer: PNG }])).status, 200, 'with its photo, GST is fine');
        });

        test('only the documents the admin turned down open up: an accepted one cannot be changed, a named one must really be corrected, the others stay accepted', async () => {
            const t = await rejected();
            await FoodRestaurant.updateOne({ ownerPhoneLast10: PHONE }, { $set: {
                documentChecks: { pan: { status: 'rejected', reason: 'PAN photo is blurry' }, gst: { status: 'approved' }, fssai: { status: 'approved' } }, rejectionReason: 'PAN card: PAN photo is blurry',
            } });
            const g = (await app.call('GET', '/food/restaurant/applicant/documents', { headers: H(t) })).body.data;
            assert.deepEqual(g.toFix, ['pan']);
            assert.equal(g.explicit, true);
            assert.deepEqual([g.groups.pan.status, g.groups.pan.reason, g.groups.fssai.status], ['rejected', 'PAN photo is blurry', 'approved']);
            // sending only an accepted document is not a correction of the PAN card
            const noFix = await resend(t, { fssaiNumber: '99999999999999' });
            assert.equal(noFix.status, 400, noFix.text);
            assert.equal(noFix.body.error?.code ?? noFix.body.code, 'DOCUMENT_NOT_FIXED');
            assert.match(noFix.body.message, /corrected PAN card/);
            assert.equal((await FoodRestaurant.findOne({ ownerPhoneLast10: PHONE }).lean()).status, 'rejected');
            // the corrected PAN card goes; the attempt to change the accepted FSSAI number is ignored
            const ok = await resend(t, { panNumber: 'ZZZZZ9999Z', fssaiNumber: '99999999999999', fssaiExpiry: '2035-01-01' }, [{ name: 'panImage', buffer: JPG }]);
            assert.equal(ok.status, 200, ok.text);
            const doc = await FoodRestaurant.findOne({ ownerPhoneLast10: PHONE }).lean();
            assert.deepEqual([doc.status, doc.panNumber, doc.fssaiNumber], ['pending', 'ZZZZZ9999Z', '12345678901234']);
            assert.deepEqual([doc.documentChecks.pan.status, doc.documentChecks.gst.status, doc.documentChecks.fssai.status], ['pending', 'approved', 'approved'], 'only what was sent again waits for the admin');
        });

        test('the token is not a session, a bad one is refused, and it only reaches the application of its own number', async () => {
            const t = await rejected();
            assert.equal((await app.call('GET', '/food/restaurant/current', { auth: t })).status, 401, 'cannot be used where a restaurant session is needed');
            for (const bad of ['', 'garbage', `${t}x`]) {
                assert.equal((await app.call('GET', '/food/restaurant/applicant/documents', { headers: H(bad) })).status, 401, bad);
                assert.equal((await resend(bad, { panNumber: 'ZZZZZ9999Z' })).status, 401, bad);
            }
            assert.equal((await app.call('GET', '/food/restaurant/applicant/documents')).status, 401, 'no token');
            // a token for a number with no turned-down application
            const { signApplicantToken } = await import('../src/verticals/food/domains/partner/applicantToken.js');
            assert.equal((await app.call('GET', '/food/restaurant/applicant/documents', { headers: H(signApplicantToken('9000000000')) })).status, 409);
        });
    });

    describe('tokens', () => {
        const signedIn = async () => {
            await verifyPhoneForSignup(); await register(); await approve();
            return (await login()).body.data;
        };

        test('refresh gives a new access token and keeps the refresh token; logout ends the session', async () => {
            const d = await signedIn();
            const r = await app.call('POST', '/food/auth/refresh-token', { body: { refreshToken: d.refreshToken } });
            assert.equal(r.status, 200);
            assert.ok(r.body.data.accessToken);
            assert.equal(r.body.data.refreshToken, d.refreshToken);
            assert.equal((await app.call('GET', '/food/restaurant/current', { auth: r.body.data.accessToken })).status, 200);
            assert.equal((await app.call('POST', '/food/auth/logout', { body: { refreshToken: d.refreshToken } })).status, 200);
            assert.equal((await app.call('POST', '/food/auth/refresh-token', { body: { refreshToken: d.refreshToken } })).status, 401);
        });

        test('sign-out drops this phone\'s push token (so it stops ringing there); other phones keep theirs; a dead session drops nothing', async () => {
            const d = await signedIn();
            const auth = d.accessToken;
            for (const token of ['phone-a', 'phone-b']) assert.equal((await app.call('POST', '/fcm-tokens/mobile/save', { auth, body: { token } })).status, 200);
            const tokens = async () => [...(await FoodRestaurant.findOne({ ownerPhoneLast10: PHONE }).select('+fcmTokenMobile').lean()).fcmTokenMobile].sort();
            assert.deepEqual(await tokens(), ['phone-a', 'phone-b']);
            assert.equal((await app.call('POST', '/food/auth/logout', { body: { refreshToken: d.refreshToken, fcmToken: 'phone-a' } })).status, 200);
            assert.deepEqual(await tokens(), ['phone-b']);
            await app.call('POST', '/food/auth/logout', { body: { refreshToken: d.refreshToken, fcmToken: 'phone-b' } });
            assert.deepEqual(await tokens(), ['phone-b'], 'a replayed (already ended) session cannot remove another phone');
        });

        test('refresh refuses garbage, an access token, and an account that was rejected since', async () => {
            const d = await signedIn();
            for (const refreshToken of ['x.y.z', d.accessToken, '', null]) assert.ok([400, 401].includes((await app.call('POST', '/food/auth/refresh-token', { body: { refreshToken } })).status));
            await FoodRestaurant.updateOne({ ownerPhoneLast10: PHONE }, { $set: { status: 'rejected' } });
            assert.equal((await app.call('POST', '/food/auth/refresh-token', { body: { refreshToken: d.refreshToken } })).status, 401);
            assert.equal((await app.call('GET', '/food/restaurant/current', { auth: d.accessToken })).status, 403, 'and the access token stops at once');
        });

        test('an approved restaurant moved back to pending loses its session at once, and a fresh code gives no tokens', async () => {
            const d = await signedIn();
            await FoodRestaurant.updateOne({ ownerPhoneLast10: PHONE }, { $set: { status: 'pending' } });
            assert.equal((await app.call('GET', '/food/restaurant/current', { auth: d.accessToken })).status, 403, 'access token');
            assert.equal((await app.call('POST', '/food/auth/refresh-token', { body: { refreshToken: d.refreshToken } })).status, 401, 'refresh token');
            assert.equal((await login()).body.data.accessToken, undefined, 'new sign-in');
        });

        test('/food/auth/me answers a restaurant with both user and restaurant', async () => {
            const d = await signedIn();
            const me = await app.call('GET', '/food/auth/me', { auth: d.accessToken });
            assert.equal(me.status, 200);
            assert.equal(me.body.data.user.restaurantName, 'Spice Garden');
            assert.equal((await app.call('GET', '/food/auth/me', {})).status, 401);
        });

        test('a customer token cannot use partner routes', async () => {
            const customer = await Customer.create({ phone: '9400000009', name: 'Asha' });
            const t = signAccessToken({ userId: String(customer._id), role: 'USER' });
            assert.equal((await app.call('GET', '/food/restaurant/current', { auth: t })).status, 403);
            assert.equal((await app.call('GET', '/food/restaurant/finance', { auth: t })).status, 403);
            assert.equal((await app.call('GET', '/food/restaurant/current', {})).status, 401);
        });

        test('push tokens: saved per device kind, capped, removable; garbage refused', async () => {
            const d = await signedIn();
            const auth = d.accessToken;
            assert.equal((await app.call('POST', '/fcm-tokens/save', { auth, body: { token: 'web-1', platform: 'web' } })).status, 200);
            assert.equal((await app.call('POST', '/fcm-tokens/mobile/save', { auth, body: { token: 'mob-1' } })).status, 200);
            let doc = await FoodRestaurant.findOne({ ownerPhoneLast10: PHONE }).lean();
            assert.deepEqual([doc.fcmTokens, doc.fcmTokenMobile], [['web-1'], ['mob-1']]);
            for (let i = 0; i < 15; i += 1) await app.call('POST', '/fcm-tokens/save', { auth, body: { token: `t${i}` } });
            doc = await FoodRestaurant.findOne({ ownerPhoneLast10: PHONE }).lean();
            assert.equal(doc.fcmTokens.length, 10);
            assert.equal((await app.call('DELETE', '/fcm-tokens/remove/mob-1', { auth, body: { platform: 'mobile' } })).status, 200);
            assert.equal((await FoodRestaurant.findOne({ ownerPhoneLast10: PHONE }).lean()).fcmTokenMobile.length, 0);
            assert.equal((await app.call('POST', '/fcm-tokens/save', { auth, body: { token: { $ne: 1 } } })).status, 400);
            assert.equal((await app.call('POST', '/fcm-tokens/save', { body: { token: 'x' } })).status, 401);
        });
    });

    describe('web login: email + password, then a code', () => {
        const owner = async () => {
            await verifyPhoneForSignup(); await register(); await approve();
            await FoodRestaurant.updateOne({ ownerPhoneLast10: PHONE }, { $set: { portalPassword: await hashPassword('Correct-Horse-9'), portalPasswordSetAt: new Date() } });
        };
        const step1 = (password = 'Correct-Horse-9', email = 'ravi@example.com') => app.call('POST', '/food/auth/restaurant/web-login/request-otp', { body: { email, password } });

        test('the full path, with the email in any case', async () => {
            await owner();
            app.sent.length = 0;
            const s1 = await step1('Correct-Horse-9', 'RAVI@example.COM');
            assert.equal(s1.status, 200, s1.text);
            assert.ok(s1.body.data.ticket);
            assert.equal(s1.body.data.phoneHint, '******1111');
            assert.equal(app.sent.at(-1).phone, PHONE, 'the code goes to the phone ON FILE');
            const s2 = await app.call('POST', '/food/auth/restaurant/web-login/verify-otp', { body: { ticket: s1.body.data.ticket, email: 'ravi@example.com', otp: app.lastCode() } });
            assert.equal(s2.status, 200, s2.text);
            assert.ok(s2.body.data.accessToken);
            const again = await app.call('POST', '/food/auth/restaurant/web-login/resend-otp', { body: { ticket: s1.body.data.ticket, email: 'ravi@example.com' } });
            assert.equal(again.status, 200);
        });

        test('wrong password, unknown email and a restaurant without a password all look the same', async () => {
            await owner();
            app.sent.length = 0;
            const msgs = [];
            for (const [email, password] of [['ravi@example.com', 'wrong-password'], ['nobody@example.com', 'whatever-1'], ['ravi@example.com', ''], ['ravi@example.com', { $ne: 1 }], [{ $gt: '' }, 'x']]) {
                const r = await step1(password, email);
                assert.equal(r.status, 401, JSON.stringify([email, password]));
                msgs.push(r.body.message);
            }
            assert.equal(new Set(msgs).size, 1);
            assert.equal(app.sent.length, 0, 'no code is sent for a wrong password');
        });

        test('five wrong passwords lock the password step; the right one is refused while locked', async () => {
            await owner();
            for (let i = 0; i < 5; i += 1) assert.equal((await step1('bad-password-1')).status, 401);
            const locked = await step1('Correct-Horse-9');
            assert.equal(locked.status, 429);
            await FoodRestaurant.updateOne({ ownerPhoneLast10: PHONE }, { $set: { portalLockedUntil: new Date(Date.now() - 1000) } });
            assert.equal((await step1('Correct-Horse-9')).status, 200);
        });

        test('a tampered, borrowed or wrong-email ticket is refused', async () => {
            await owner();
            const s1 = await step1();
            const code = app.lastCode();
            const { ticket } = s1.body.data;
            const forged = `${Buffer.from(JSON.stringify({ r: '64b000000000000000000001', exp: Date.now() + 1e6, n: 'x' })).toString('base64url')}.${ticket.split('.')[1]}`;
            for (const t of [forged, 'junk', '', `${ticket}x`, ticket.split('.')[0]]) {
                assert.equal((await app.call('POST', '/food/auth/restaurant/web-login/verify-otp', { body: { ticket: t, email: 'ravi@example.com', otp: code } })).status, 401);
            }
            assert.equal((await app.call('POST', '/food/auth/restaurant/web-login/verify-otp', { body: { ticket, email: 'someone@else.com', otp: code } })).status, 401);
            assert.equal((await app.call('POST', '/food/auth/restaurant/web-login/verify-otp', { body: { ticket, email: 'ravi@example.com', otp: code } })).status, 200);
        });
    });

    describe('two restaurants on one phone', () => {
        test('sign-in picks the approved one; a closed account is never picked', async () => {
            await verifyPhoneForSignup(); await register(); await approve();
            await FoodRestaurant.create({ restaurantName: 'Second Place', ownerName: 'Ravi', ownerPhone: PHONE, status: 'pending' });
            const d = (await login()).body.data;
            assert.equal(d.user.restaurantName, 'Spice Garden');
            await FoodRestaurant.updateOne({ restaurantName: 'Spice Garden' }, { $set: { deletedAt: new Date() } });
            const next = await login();
            assert.equal(next.body.data.pendingApproval, true, 'the remaining one is still waiting');
            assert.equal((await app.call('GET', '/food/restaurant/current', { auth: d.accessToken })).status, 401, 'a closed account loses its token');
        });
    });
});
