import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startAdminApp } from '../helpers/adminHarness.js';
import { createOtpService } from '../../src/core/otp/otp.js';
import { driverDeps } from '../../src/verticals/taxi/domains/people/drivers/drivers.mounts.js';
import { TaxiDriver, TaxiDriverNeededDocument } from '../../src/verticals/taxi/domains/people/drivers/driver.model.js';
import { TaxiServiceLocation } from '../../src/verticals/taxi/domains/catalog/models/geo.models.js';
import { TaxiVehicle } from '../../src/verticals/taxi/domains/catalog/models/vehicle.models.js';
import { AuditLog } from '../../src/core/audit/audit.js';
import { Notification } from '../../src/core/notifications/inbox.js';
import { Customer } from '../../src/core/customers/customer.model.js';

// A tiny but real JPEG header: core/files decides the type from the bytes, not from what the client says.
const JPG = `data:image/jpeg;base64,/9j/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAAIAAgDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAT/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAB//EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/ALwBMX3/2Q==`;
const LICENCE = { dataUrl: JPG, identifyNumber: 'DL-0420110012345', expiryDate: '2099-01-01', fileName: 'licence.jpg' };

describe('taxi drivers: sign-up, review, admin management (real app, real replica set)', () => {
    let app; let sa; let loc; let veh; const sent = {}; const clock = { t: Date.now() };
    const at = (token) => (method, path, body) => app.call(method, path, { token, body });

    before(async () => {
        // The OTP service is the real one (hashing, attempts, expiry); only the SMS sender and the clock are ours.
        driverDeps.otp = createOtpService({ sender: { send: async ({ phone, code, purpose }) => { sent[`${purpose}:${phone}`] = code; } }, now: () => clock.t, cooldownMs: 0, maxPerHour: 100 });
        app = await startAdminApp();
        await TaxiDriver.init();
    }, { timeout: 180000 });
    after(async () => { delete driverDeps.otp; await app?.stop(); });

    beforeEach(async () => {
        await app.db.clear();
        clock.t = Date.now();
        for (const k of Object.keys(sent)) delete sent[k];
        sa = await app.makeAdmin({ adminLevel: 'taxi_superadmin', role: 'Taxi Superadmin' });
        loc = await TaxiServiceLocation.create({ name: 'Indore', service_location_name: 'Indore', latitude: 22.7196, longitude: 75.8577, location: { type: 'Point', coordinates: [75.8577, 22.7196] }, status: 'active', active: true });
        veh = await TaxiVehicle.create({ name: 'Sedan', transport_type: 'taxi', icon_types: 'car', status: 1, active: true });
        await TaxiDriverNeededDocument.create({ template_type: 'document', name: 'Driving Licence', slug: 'driving-licence', image_type: 'image', key: 'drivingLicence', is_required: true, has_expiry_date: true, has_identify_number: true, active: true });
    });

    const code = (purpose, phone) => sent[`${purpose}:${phone}`];

    /** The whole driver sign-up through the public API. Resolves with the pending driver's token and record. */
    const signUp = async (phone = '9876543210', { number = 'MP09AB1234', docs = { drivingLicence: LICENCE }, services } = {}) => {
        const start = await app.call('POST', '/taxi/drivers/onboarding/send-otp', { body: { phone } });
        assert.equal(start.status, 201, start.text);
        const registrationId = start.body.data.session.registrationId;
        const v = await app.call('POST', '/taxi/drivers/onboarding/verify-otp', { body: { registrationId, phone, otp: code('taxi_driver_signup', phone) } });
        assert.equal(v.status, 200, v.text);
        const p = await app.call('PATCH', '/taxi/drivers/onboarding/personal', { body: { registrationId, fullName: 'Ravi Kumar', email: 'ravi@example.com', gender: 'Male' } });
        assert.equal(p.status, 200, p.text);
        const ve = await app.call('PATCH', '/taxi/drivers/onboarding/vehicle', { body: { registrationId, locationId: String(loc._id), vehicleTypeId: String(veh._id), make: 'Maruti', model: 'Dzire', year: '2021', number, color: 'White', ...(services ? { services } : {}) } });
        assert.equal(ve.status, 200, ve.text);
        const d = await app.call('PATCH', '/taxi/drivers/onboarding/documents', { body: { registrationId, documents: docs } });
        assert.equal(d.status, 200, d.text);
        const done = await app.call('POST', '/taxi/drivers/onboarding/complete', { body: { registrationId } });
        assert.equal(done.status, 201, done.text);
        return { token: done.body.data.token, refreshToken: done.body.data.refreshToken, driver: done.body.data.driver, registrationId };
    };
    const approve = async (id) => { const r = await app.call('POST', `/taxi/admin/drivers/${id}/approve`, { token: sa.token, body: {} }); assert.equal(r.status, 200, r.text); return r; };
    const online = (token) => app.call('PATCH', '/taxi/drivers/online', { token, body: { location: [75.86, 22.72] } });

    // ------------------------------------------------------------------------------------------------ sign-up
    describe('sign-up and sign-in', () => {
        test('the services chosen at sign-up (Rides, Parcel) become the capabilities of the driver; nothing chosen means Rides, as before', async () => {
            await signUp('9876543211');
            assert.deepEqual([...(await TaxiDriver.findOne({ phone: '9876543211' }).lean()).serviceCapabilities], ['taxi']);
            await signUp('9876543212', { number: 'MP09AB2222', services: ['rides', 'parcel', 'food', 'junk'] });
            assert.deepEqual([...(await TaxiDriver.findOne({ phone: '9876543212' }).lean()).serviceCapabilities].sort(), ['parcel', 'taxi']);
            await signUp('9876543213', { number: 'MP09AB3333', services: ['parcel'] });
            assert.deepEqual([...(await TaxiDriver.findOne({ phone: '9876543213' }).lean()).serviceCapabilities], ['parcel']);
        });
        test('the full onboarding ends in a PENDING driver with tokens; nothing is approved by the app', async () => {
            const r = await signUp();
            assert.equal(r.driver.status, 'pending');
            assert.equal(r.driver.approve, false);
            assert.ok(r.token && r.refreshToken);
            const row = await TaxiDriver.findOne({ phone: '9876543210' }).select('+password').lean();
            assert.equal(row.status, 'pending');
            assert.equal(row.approve, false);
            assert.equal(row.statusHistory[0].status, 'pending');
            assert.ok(row.password.startsWith('scrypt$'), 'the password is stored hashed');
            assert.ok(row.documents.drivingLicence.fileKey.startsWith('private/'), 'documents are stored in the private area');
        });

        test('a wrong OTP is refused, five wrong guesses kill the code, and an expired code is refused', async () => {
            const start = await app.call('POST', '/taxi/drivers/onboarding/send-otp', { body: { phone: '9811111111' } });
            const registrationId = start.body.data.session.registrationId;
            const real = code('taxi_driver_signup', '9811111111');
            const wrong = real === '1234' ? '4321' : '1234';
            for (let i = 0; i < 5; i += 1) {
                const r = await app.call('POST', '/taxi/drivers/onboarding/verify-otp', { body: { registrationId, phone: '9811111111', otp: wrong } });
                assert.equal(r.status, 400, r.text);
            }
            const dead = await app.call('POST', '/taxi/drivers/onboarding/verify-otp', { body: { registrationId, phone: '9811111111', otp: real } });
            assert.equal(dead.status, 429, 'the correct code no longer works after too many wrong guesses');

            const again = await app.call('POST', '/taxi/drivers/onboarding/send-otp', { body: { phone: '9822222222' } });
            clock.t += 6 * 60_000;
            const late = await app.call('POST', '/taxi/drivers/onboarding/verify-otp', { body: { registrationId: again.body.data.session.registrationId, phone: '9822222222', otp: code('taxi_driver_signup', '9822222222') } });
            assert.equal(late.status, 400);
            assert.match(late.body.message, /expired/i);
        });

        test('later sign-up steps need the OTP first and the registrationId, not just a phone number', async () => {
            const start = await app.call('POST', '/taxi/drivers/onboarding/send-otp', { body: { phone: '9833333333' } });
            const registrationId = start.body.data.session.registrationId;
            const early = await app.call('PATCH', '/taxi/drivers/onboarding/personal', { body: { registrationId, fullName: 'Ravi Kumar', email: 'r@example.com', gender: 'Male' } });
            assert.equal(early.status, 400);
            const noId = await app.call('PATCH', '/taxi/drivers/onboarding/personal', { body: { phone: '9833333333', fullName: 'Ravi Kumar', email: 'r@example.com', gender: 'Male' } });
            assert.equal(noId.status, 400);
            const stranger = await app.call('GET', `/taxi/drivers/onboarding/session/${registrationId}?phone=9800000000`);
            assert.equal(stranger.status, 400, 'a registration cannot be read with another number');
        });

        test('a number that is already a driver cannot sign up again, and cannot reuse a vehicle number', async () => {
            await signUp('9876543210');
            const dup = await app.call('POST', '/taxi/drivers/onboarding/send-otp', { body: { phone: '9876543210' } });
            assert.equal(dup.status, 409);
            await assert.rejects(signUp('9876500000', { number: 'MP09AB1234' }), /409|already registered/i);
        });

        test('completing without the required document is refused, and bad vehicle numbers / documents are 400', async () => {
            const start = await app.call('POST', '/taxi/drivers/onboarding/send-otp', { body: { phone: '9844444444' } });
            const registrationId = start.body.data.session.registrationId;
            await app.call('POST', '/taxi/drivers/onboarding/verify-otp', { body: { registrationId, phone: '9844444444', otp: code('taxi_driver_signup', '9844444444') } });
            await app.call('PATCH', '/taxi/drivers/onboarding/personal', { body: { registrationId, fullName: 'Asha Rao', email: 'asha@example.com', gender: 'Female' } });
            const badNo = await app.call('PATCH', '/taxi/drivers/onboarding/vehicle', { body: { registrationId, locationId: String(loc._id), vehicleTypeId: String(veh._id), number: '12' } });
            assert.equal(badNo.status, 400);
            await app.call('PATCH', '/taxi/drivers/onboarding/vehicle', { body: { registrationId, locationId: String(loc._id), vehicleTypeId: String(veh._id), number: 'MP09XY9999' } });
            const missing = await app.call('POST', '/taxi/drivers/onboarding/complete', { body: { registrationId } });
            assert.equal(missing.status, 400);
            assert.match(missing.body.message, /Driving Licence/);
            const notImage = await app.call('PATCH', '/taxi/drivers/onboarding/documents', { body: { registrationId, documents: { drivingLicence: { dataUrl: `data:text/html;base64,${Buffer.from('<script>alert(1)</script>').toString('base64')}` } } } });
            assert.equal(notImage.status, 400, 'a file is accepted by its bytes, not its claimed type');
            const outside = await app.call('PATCH', '/taxi/drivers/onboarding/documents', { body: { registrationId, documents: { drivingLicence: { secureUrl: 'https://evil.example/x.jpg' } } } });
            assert.equal(outside.status, 400, 'a file cannot be attached by an outside address');
            const unknown = await app.call('PATCH', '/taxi/drivers/onboarding/documents', { body: { registrationId, documents: { somethingElse: LICENCE } } });
            assert.equal(unknown.status, 400);
        });

        test('login: unknown number is 404; OTP login returns the token and a pending driver may sign in; refresh and logout work', async () => {
            assert.equal((await app.call('POST', '/taxi/drivers/auth/send-otp', { body: { phone: '9000000000' } })).status, 404);
            await signUp();
            const s = await app.call('POST', '/taxi/drivers/auth/send-otp', { body: { phone: '9876543210' } });
            assert.equal(s.status, 200, s.text);
            const bad = await app.call('POST', '/taxi/drivers/auth/verify-otp', { body: { phone: '9876543210', otp: '0000' === code('taxi_driver_login', '9876543210') ? '1111' : '0000' } });
            assert.equal(bad.status, 400);
            const v = await app.call('POST', '/taxi/drivers/auth/verify-otp', { body: { phone: '9876543210', otp: code('taxi_driver_login', '9876543210') } });
            assert.equal(v.status, 200, v.text);
            assert.ok(v.body.data.token);
            assert.equal(v.body.data.driver.status, 'pending');
            const me = await app.call('GET', '/taxi/drivers/me', { token: v.body.data.token });
            assert.equal(me.status, 200);
            const rf = await app.call('POST', '/taxi/drivers/auth/refresh-token', { body: { refreshToken: v.body.data.refreshToken } });
            assert.equal(rf.status, 200, rf.text);
            assert.equal((await app.call('GET', '/taxi/drivers/me', { token: rf.body.data.accessToken })).status, 200);
            await app.call('POST', '/taxi/drivers/auth/logout', { body: { refreshToken: v.body.data.refreshToken } });
            assert.equal((await app.call('POST', '/taxi/drivers/auth/refresh-token', { body: { refreshToken: v.body.data.refreshToken } })).status, 401);
        });
    });

    // ------------------------------------------------------------------------------------------------ privacy
    describe('document privacy', () => {
        test('the owner gets a short-lived private link; the file has no public address; the admin list shows no links and masks numbers', async () => {
            const { token, driver } = await signUp();
            const me = await app.call('GET', '/taxi/drivers/me', { token });
            const doc = me.body.data.documents.drivingLicence;
            assert.match(doc.previewUrl, /\/api\/v1\/files\/private\?key=private%2F/);
            assert.equal(doc.identifyNumber, 'DL-0420110012345', 'the owner sees their own number');
            const row = await TaxiDriver.findById(driver.id).lean();
            const direct = await fetch(`${app.origin}/api/v1/files/${row.documents.drivingLicence.fileKey}`);
            assert.notEqual(direct.status, 200, 'the stored key alone opens nothing');
            const signed = await fetch(`${app.origin}${doc.previewUrl}`);
            assert.equal(signed.status, 200, 'the signed link opens the file');
            assert.equal((await fetch(`${app.origin}${doc.previewUrl}`.replace(/sig=[a-f0-9]+/, 'sig=00'))).status, 403, 'a tampered link is refused');

            const list = await app.call('GET', '/taxi/admin/drivers', { token: sa.token });
            const item = list.body.data.results[0];
            assert.equal(item.documents, undefined);
            assert.doesNotMatch(JSON.stringify(item), /private%2F|fileKey|DL-0420110012345/);
            assert.deepEqual(item.documents_summary, { total: 1, approved: 0, rejected: 0, pending: 1 });

            const detail = await app.call('GET', `/taxi/admin/drivers/${driver.id}`, { token: sa.token });
            assert.equal(detail.body.data.documents.drivingLicence.identifyNumber, 'DL-0420110012345');
            assert.equal(await AuditLog.countDocuments({ action: 'taxi.driver.documents_view' }), 1, 'looking at documents is audited');
        });
    });

    // ------------------------------------------------------------------------------------------------ review
    describe('admin review and the driver\'s access', () => {
        test('a pending driver cannot go online; after approval they can; the admin action is audited and the driver is told', async () => {
            const { token, driver } = await signUp();
            const early = await online(token);
            assert.equal(early.status, 403);
            assert.match(early.body.message, /not approved/i);
            await approve(driver.id);
            const on = await online(token);
            assert.equal(on.status, 200, on.text);
            assert.equal(on.body.data.isOnline, true);
            const row = await TaxiDriver.findById(driver.id).lean();
            assert.equal(row.approve, true);
            assert.deepEqual(row.statusHistory.map((h) => h.status), ['pending', 'approved']);
            assert.equal(await AuditLog.countDocuments({ action: 'taxi.driver.approved' }), 1);
            assert.equal(await Notification.countDocuments({ recipientType: 'DRIVER', recipientId: driver.id }), 1);
            const inbox = await app.call('GET', '/taxi/drivers/notifications', { token });
            assert.equal(inbox.body.data.results.length, 1);
        });

        test('rejecting or suspending needs a reason; the panel\'s old PATCH body works once a reason is given', async () => {
            const { driver } = await signUp();
            const noReason = await app.call('PATCH', `/taxi/admin/drivers/${driver.id}`, { token: sa.token, body: { approve: false, status: 'disapproved', active: false } });
            assert.equal(noReason.status, 400);
            assert.match(noReason.body.message, /reason/i);
            const viaPost = await app.call('POST', `/taxi/admin/drivers/${driver.id}/reject`, { token: sa.token, body: {} });
            assert.equal(viaPost.status, 400);
            const ok = await app.call('PATCH', `/taxi/admin/drivers/${driver.id}`, { token: sa.token, body: { approve: false, status: 'disapproved', reason: 'Licence photo is blurred' } });
            assert.equal(ok.status, 200, ok.text);
            assert.equal(ok.body.data.status, 'rejected');
            assert.equal(ok.body.data.rejectionReason, 'Licence photo is blurred');
            const back = await app.call('PATCH', `/taxi/admin/drivers/${driver.id}`, { token: sa.token, body: { approve: true, status: 'approved' } });
            assert.equal(back.body.data.status, 'approved');
            assert.equal(back.body.data.rejectionReason, '');
            const badMove = await app.call('POST', `/taxi/admin/drivers/${driver.id}/approve`, { token: sa.token, body: {} });
            assert.equal(badMove.status, 200, 'approving an approved driver changes nothing');
        });

        test('suspending signs the driver out at once; reactivating brings them back', async () => {
            const { token, refreshToken, driver } = await signUp();
            await approve(driver.id);
            assert.equal((await online(token)).status, 200);
            assert.equal((await app.call('GET', '/taxi/drivers/me', { token })).status, 200);
            const s = await app.call('POST', `/taxi/admin/drivers/${driver.id}/suspend`, { token: sa.token, body: { reason: 'Customer complaint under review' } });
            assert.equal(s.status, 200, s.text);
            const blocked = await app.call('GET', '/taxi/drivers/me', { token });
            assert.equal(blocked.status, 403, 'the very next request is refused');
            assert.equal((await app.call('POST', '/taxi/drivers/auth/refresh-token', { body: { refreshToken } })).status, 401, 'the refresh session is revoked');
            assert.equal((await TaxiDriver.findById(driver.id).lean()).isOnline, false, 'a suspended driver is taken offline');
            const list = await app.call('GET', '/taxi/admin/drivers?status=suspended', { token: sa.token });
            assert.equal(list.body.data.results.length, 1);
            const r = await app.call('POST', `/taxi/admin/drivers/${driver.id}/reactivate`, { token: sa.token, body: {} });
            assert.equal(r.status, 200);
            assert.equal((await app.call('GET', '/taxi/drivers/me', { token })).status, 200);
        });

        test('document review: rejecting needs a reason, a rejected or expired document blocks going online, approval clears it', async () => {
            const { token, driver } = await signUp();
            await approve(driver.id);
            const noWhy = await app.call('PATCH', `/taxi/admin/drivers/${driver.id}`, { token: sa.token, body: { documents: { drivingLicence: { status: 'rejected' } } } });
            assert.equal(noWhy.status, 400);
            const rej = await app.call('PATCH', `/taxi/admin/drivers/${driver.id}`, { token: sa.token, body: { documents: { drivingLicence: { status: 'rejected', reason: 'Not readable' } } } });
            assert.equal(rej.status, 200, rej.text);
            assert.equal(rej.body.data.documents.drivingLicence.status, 'rejected');
            assert.equal(rej.body.data.documents.drivingLicence.comment, 'Not readable');
            const blocked = await online(token);
            assert.equal(blocked.status, 403);
            assert.match(blocked.body.message, /rejected/i);
            await app.call('PATCH', `/taxi/admin/drivers/${driver.id}`, { token: sa.token, body: { documents: { drivingLicence: { status: 'approved', expiry_date: '2020-01-01' } } } });
            const expired = await online(token);
            assert.equal(expired.status, 403);
            assert.match(expired.body.message, /expired/i);
            await app.call('PATCH', `/taxi/admin/drivers/${driver.id}`, { token: sa.token, body: { documents: { drivingLicence: { status: 'approved', expiry_date: '2099-12-31' } } } });
            assert.equal((await online(token)).status, 200);
        });

        test('re-uploading a document sends it back to review; the admin body cannot change files, wallet or rating', async () => {
            const { token, driver } = await signUp();
            await app.call('PATCH', `/taxi/admin/drivers/${driver.id}`, { token: sa.token, body: { documents: { drivingLicence: { status: 'approved' } } } });
            const before = await TaxiDriver.findById(driver.id).lean();
            assert.equal(before.documents.drivingLicence.status, 'approved');
            const up = await app.call('PATCH', '/taxi/drivers/documents/drivingLicence', { token, body: { document: { dataUrl: JPG, identifyNumber: 'DL-0420110012345', expiryDate: '2098-01-01' } } });
            assert.equal(up.status, 200, up.text);
            const after = await TaxiDriver.findById(driver.id).lean();
            assert.equal(after.documents.drivingLicence.status, 'pending', 'a new file must be reviewed again');
            assert.notEqual(after.documents.drivingLicence.fileKey, before.documents.drivingLicence.fileKey);
            assert.equal((await app.call('PATCH', '/taxi/drivers/documents/passportPhoto', { token, body: { document: { dataUrl: JPG } } })).status, 400, 'only documents we ask for');

            await app.call('PATCH', `/taxi/admin/drivers/${driver.id}`, { token: sa.token, body: { wallet: { balance: 99999 }, rating: 5, ratingCount: 99, deletedAt: null, documents: { drivingLicence: { fileKey: 'private/x/y.jpg', status: 'approved' } } } });
            const row = await TaxiDriver.findById(driver.id).lean();
            assert.equal(row.wallet.balance, 0);
            assert.equal(row.rating, 0);
            assert.equal(row.documents.drivingLicence.fileKey, after.documents.drivingLicence.fileKey);
        });
    });

    // ------------------------------------------------------------------------------------------------ ownership + permissions
    describe('who may touch what', () => {
        test('a driver only ever reaches their own record: contacts are per driver, and a driver token is no admin', async () => {
            const a = await signUp('9876543210', { number: 'MP09AB1111' });
            const b = await signUp('9876543211', { number: 'MP09AB2222' });
            const added = await app.call('POST', '/taxi/drivers/emergency-contacts', { token: a.token, body: { name: 'Mom', phone: '9999988888' } });
            assert.equal(added.status, 201, added.text);
            const contactId = added.body.data.results[0].id;
            assert.equal((await app.call('GET', '/taxi/drivers/emergency-contacts', { token: b.token })).body.data.results.length, 0);
            assert.equal((await app.call('DELETE', `/taxi/drivers/emergency-contacts/${contactId}`, { token: b.token })).status, 404, 'driver B cannot remove the other driver contact');
            assert.equal((await app.call('GET', '/taxi/drivers/emergency-contacts', { token: a.token })).body.data.results.length, 1, 'and it is still there');
            assert.equal((await app.call('POST', '/taxi/drivers/emergency-contacts', { token: a.token, body: { name: 'Mom again', phone: '+91 99999 88888' } })).status, 409, 'the same number twice');
            assert.equal((await app.call('DELETE', `/taxi/drivers/emergency-contacts/${contactId}`, { token: a.token })).status, 200);
            assert.equal((await app.call('GET', `/taxi/admin/drivers/${a.driver.id}`, { token: b.token })).status, 403, 'a driver token cannot call admin routes');
            assert.equal((await app.call('GET', '/taxi/drivers/me')).status, 401);
        });

        test('a customer or food rider token cannot use the driver app', async () => {
            const { sessions } = await import('../../src/core/auth/sessions.js');
            const customer = await Customer.create({ name: 'Cust Omer', phone: '9123456780' });
            const user = await sessions.issue({ userId: String(customer._id), role: 'USER' });
            assert.equal((await app.call('GET', '/taxi/drivers/me', { token: user.accessToken })).status, 403, 'a real customer');
            assert.equal((await app.call('PATCH', '/taxi/drivers/online', { token: user.accessToken, body: { location: [75.86, 22.72] } })).status, 403);
            const ghost = await sessions.issue({ userId: '665f1f77bcf86cd799439012', role: 'DELIVERY_PARTNER' });
            assert.ok([401, 403].includes((await app.call('GET', '/taxi/drivers/me', { token: ghost.accessToken })).status), 'a food rider (not on file here)');
        });

        test('admin permission matrix: no token 401, food admin 403, read-only taxi sub-admin reads but cannot write, writer can', async () => {
            const { driver } = await signUp();
            const food = await app.makeAdmin({ adminLevel: 'food_superadmin' });
            const reader = await app.makeAdmin({ permissions: ['taxi_drivers.read'] });
            const writer = await app.makeAdmin({ permissions: ['taxi_drivers.write'] });
            const none = await app.makeAdmin({ permissions: ['taxi_pricing.write'] });
            assert.equal((await app.call('GET', '/taxi/admin/drivers')).status, 401);
            for (const t of [food.token, none.token]) assert.equal((await app.call('GET', '/taxi/admin/drivers', { token: t })).status, 403);
            assert.equal((await app.call('POST', `/taxi/admin/drivers/${driver.id}/approve`, { token: food.token, body: {} })).status, 403);
            assert.equal((await app.call('GET', '/taxi/admin/drivers', { token: reader.token })).status, 200);
            assert.equal((await app.call('GET', `/taxi/admin/drivers/${driver.id}`, { token: reader.token })).status, 200);
            for (const [m, p, b] of [['POST', `/taxi/admin/drivers/${driver.id}/approve`, {}], ['PATCH', `/taxi/admin/drivers/${driver.id}`, { name: 'X Y' }], ['DELETE', `/taxi/admin/drivers/${driver.id}`], ['POST', '/taxi/admin/drivers/bulk-import', { drivers: [] }], ['PATCH', `/taxi/admin/drivers/update-password/${driver.id}`, { password: 'Passw0rd!x' }]]) {
                assert.equal((await app.call(m, p, { token: reader.token, body: b })).status, 403, `${m} ${p}`);
            }
            assert.equal((await app.call('POST', `/taxi/admin/drivers/${driver.id}/approve`, { token: writer.token, body: {} })).status, 200);
        });
    });

    // ------------------------------------------------------------------------------------------------ admin CRUD, list, import
    describe('admin lists, create, edit, delete, import', () => {
        test('list: status tabs, search, vehicle number, bounded page size and a paginator', async () => {
            const a = await signUp('9876543210', { number: 'MP09AB1111' });
            await signUp('9876543211', { number: 'MP09AB2222' });
            await approve(a.driver.id);
            const L = (q) => app.call('GET', `/taxi/admin/drivers${q}`, { token: sa.token });
            assert.equal((await L('')).body.data.paginator.total, 2);
            assert.equal((await L('?approve=true')).body.data.results.length, 1);
            assert.equal((await L('?approve=false')).body.data.results.length, 1);
            assert.equal((await L('?status=pending')).body.data.results.length, 1);
            assert.equal((await L('?status=approved')).body.data.results[0].phone, '9876543210');
            assert.equal((await L('?search=ab2222')).body.data.results.length, 1);
            assert.equal((await L('?search=9876543211')).body.data.results.length, 1);
            assert.equal((await L('?search=%5Cd%2B')).body.data.results.length, 0, 'the search is text, not a pattern');
            assert.equal((await L(`?vehicle_type_id=${veh._id}`)).body.data.results.length, 2);
            const big = await L('?limit=100000&page=1');
            assert.equal(big.body.data.paginator.per_page, 100);
            assert.equal((await L('?isOnline=true')).body.data.results.length, 0);
            assert.equal((await L('?vehicle_type_id=nope')).status, 400);
            assert.equal((await L('')).body.data.results[0].service_location_name, 'Indore');
        });

        test('create: validation, duplicates, an approved driver can go online (documents given as the panel sends them)', async () => {
            const body = { name: 'Suresh Patel', mobile: '9898989898', email: 'suresh@example.com', gender: 'male', service_location_id: String(loc._id), vehicle_type_id: String(veh._id), vehicle_make: 'Tata', vehicle_model: 'Tigor', vehicle_color: 'Blue', vehicle_number: 'mp 09 cd 4321', approve: true, status: 'approved', documents: { drivingLicence: { previewUrl: JPG, secureUrl: JPG, uploaded: true, identifyNumber: 'DL-1', expiryDate: '2099-05-05' } } };
            const C = (over) => app.call('POST', '/taxi/admin/drivers', { token: sa.token, body: { ...body, ...over } });
            assert.equal((await C({ name: '' })).status, 400);
            assert.equal((await C({ mobile: '12345' })).status, 400);
            assert.equal((await C({ vehicle_number: '!!' })).status, 400);
            assert.equal((await C({ vehicle_type_id: '665f1f77bcf86cd799439011' })).status, 400);
            assert.equal((await C({ password: 'short', password_confirmation: 'short' })).status, 400);
            const made = await C({});
            assert.equal(made.status, 201, made.text);
            assert.equal(made.body.data.status, 'approved');
            assert.equal(made.body.data.vehicle_number, 'MP09CD4321');
            assert.equal((await C({})).status, 409, 'same phone');
            assert.equal((await C({ mobile: '9898989899' })).status, 409, 'same vehicle number');
            const row = await TaxiDriver.findOne({ phone: '9898989898' }).lean();
            assert.ok(row.documents.drivingLicence.fileKey.startsWith('private/'), 'the panel\'s data URL is stored privately');
            assert.equal(row.documents.drivingLicence.secureUrl, undefined);
            const login = await app.call('POST', '/taxi/drivers/auth/send-otp', { body: { phone: '9898989898' } });
            assert.equal(login.status, 200);
            const v = await app.call('POST', '/taxi/drivers/auth/verify-otp', { body: { phone: '9898989898', otp: code('taxi_driver_login', '9898989898') } });
            assert.equal((await online(v.body.data.token)).status, 200);
        });

        test('edit with the panel\'s snake_case body, and a duplicate vehicle number is refused', async () => {
            const a = await signUp('9876543210', { number: 'MP09AB1111' });
            await signUp('9876543211', { number: 'MP09AB2222' });
            const ok = await app.call('PATCH', `/taxi/admin/drivers/${a.driver.id}`, { token: sa.token, body: { name: 'Ravi K', car_make: 'Honda', car_model: 'Amaze', car_color: 'Grey', car_number: 'MP09ZZ0001', car_year: '2022', gender: 'MALE', onboarding: { role: 'owner' } } });
            assert.equal(ok.status, 200, ok.text);
            assert.equal(ok.body.data.vehicle_make, 'Honda');
            assert.equal(ok.body.data.vehicle_number, 'MP09ZZ0001');
            assert.equal((await TaxiDriver.findById(a.driver.id).lean()).onboarding.role, 'driver', 'onboarding is not editable from outside');
            assert.equal((await app.call('PATCH', `/taxi/admin/drivers/${a.driver.id}`, { token: sa.token, body: { car_number: 'MP09AB2222' } })).status, 409);
            assert.equal((await app.call('PATCH', `/taxi/admin/drivers/${a.driver.id}`, { token: sa.token, body: { name: 'A' } })).status, 400);
            assert.equal((await app.call('GET', '/taxi/admin/drivers/not-an-id', { token: sa.token })).status, 404);
        });

        test('admin delete: the driver is gone, signed out, and the phone can register again; a driver on a ride cannot be deleted', async () => {
            const { token, driver } = await signUp();
            await approve(driver.id);
            await TaxiDriver.updateOne({ _id: driver.id }, { $set: { isOnRide: true } });
            assert.equal((await app.call('DELETE', `/taxi/admin/drivers/${driver.id}`, { token: sa.token })).status, 409);
            await TaxiDriver.updateOne({ _id: driver.id }, { $set: { isOnRide: false } });
            assert.equal((await app.call('DELETE', `/taxi/admin/drivers/${driver.id}`, { token: sa.token })).status, 200);
            assert.equal((await app.call('GET', '/taxi/drivers/me', { token })).status, 401);
            assert.equal((await app.call('GET', `/taxi/admin/drivers/${driver.id}`, { token: sa.token })).status, 404);
            assert.equal((await TaxiDriver.findById(driver.id).lean()).deletedPhone, '9876543210');
            assert.equal((await app.call('POST', '/taxi/drivers/onboarding/send-otp', { body: { phone: '9876543210' } })).status, 201);
        });

        test('deletion request: the driver asks, the admin rejects once, then approves', async () => {
            const { token, driver } = await signUp();
            assert.equal((await app.call('POST', '/taxi/drivers/me/delete-request', { token, body: { reason: 'Moving cities' } })).status, 201);
            assert.equal((await app.call('POST', '/taxi/drivers/me/delete-request', { token, body: { reason: 'again' } })).status, 201, 'asking twice is harmless');
            let list = await app.call('GET', '/taxi/admin/drivers/delete-requests', { token: sa.token });
            assert.equal(list.body.data.results.length, 1);
            assert.equal(list.body.data.results[0].deletion_reason, 'Moving cities');
            const rej = await app.call('PATCH', `/taxi/admin/drivers/delete-requests/${driver.id}/reject`, { token: sa.token, body: { adminNote: 'Please clear your dues first' } });
            assert.equal(rej.status, 200, rej.text);
            list = await app.call('GET', '/taxi/admin/drivers/delete-requests', { token: sa.token });
            assert.equal(list.body.data.results.length, 0);
            assert.equal((await app.call('PATCH', `/taxi/admin/drivers/delete-requests/${driver.id}/approve`, { token: sa.token })).status, 409, 'nothing pending to approve');
            await app.call('POST', '/taxi/drivers/me/delete-request', { token, body: { reason: 'Still leaving' } });
            assert.equal((await app.call('PATCH', `/taxi/admin/drivers/delete-requests/${driver.id}/approve`, { token: sa.token })).status, 200);
            assert.equal((await app.call('GET', '/taxi/drivers/me', { token })).status, 401);
        });

        test('bulk import: good rows go in, bad rows are reported by line, repeating the file changes nothing', async () => {
            const row = (over) => ({ service_location: 'Indore', name: 'Imported One', email: 'one@example.com', mobile: '9700000001', gender: 'Male', country: 'India', vehicle_type: 'Sedan', transport_type: 'taxi', vehicle_make: 'Maruti', vehicle_model: 'Dzire', vehicle_color: 'White', vehicle_number: 'MP09IM0001', ...over });
            const drivers = [row({}), row({ mobile: '9700000002', vehicle_number: 'MP09IM0002', name: 'Two Two' }), row({ mobile: 'abc' }), row({ mobile: '9700000003', service_location: 'Atlantis', vehicle_number: 'MP09IM0003' }), row({ mobile: '9700000004', vehicle_type: 'Rocket', vehicle_number: 'MP09IM0004' }), row({ mobile: '9700000001', vehicle_number: 'MP09IM0009' }), row({ mobile: '9700000005', vehicle_number: 'MP09IM0001' })];
            const first = await app.call('POST', '/taxi/admin/drivers/bulk-import', { token: sa.token, body: { drivers } });
            assert.equal(first.status, 200, first.text);
            assert.equal(first.body.data.created_count, 2);
            assert.equal(first.body.data.skipped_count, 1);
            assert.equal(first.body.data.error_count, 4);
            assert.deepEqual(first.body.data.errors.map((e) => e.line).sort((a, b) => a - b), [4, 5, 6, 8]);
            const second = await app.call('POST', '/taxi/admin/drivers/bulk-import', { token: sa.token, body: { drivers } });
            assert.equal(second.body.data.created_count, 0);
            assert.equal(await TaxiDriver.countDocuments(), 2);
            const made = await TaxiDriver.findOne({ phone: '9700000001' }).lean();
            assert.equal(made.status, 'pending', 'imported drivers still owe documents, so they start pending');
            assert.equal((await app.call('POST', '/taxi/admin/drivers/bulk-import', { token: sa.token, body: { drivers: [] } })).status, 400);
            assert.equal((await app.call('POST', '/taxi/admin/drivers/bulk-import', { token: sa.token, body: { drivers: Array.from({ length: 501 }, () => row({})) } })).status, 400);
        });
    });

    // ------------------------------------------------------------------------------------------------ driver profile + vehicle
    describe('the driver\'s own profile and vehicle', () => {
        test('profile edits are validated; a photo can only be one we stored; vehicle changes need offline and a free number', async () => {
            const a = await signUp('9876543210', { number: 'MP09AB1111' });
            await signUp('9876543211', { number: 'MP09AB2222' });
            assert.equal((await app.call('PATCH', '/taxi/drivers/me', { token: a.token, body: { name: 'R2D2!!' } })).status, 400);
            assert.equal((await app.call('PATCH', '/taxi/drivers/me', { token: a.token, body: { profile_picture: 'https://evil.example/p.png' } })).status, 400);
            const ok = await app.call('PATCH', '/taxi/drivers/me', { token: a.token, body: { name: 'Ravi Verma', email: 'rv@example.com', status: 'approved', approve: true, wallet: { balance: 5000 } } });
            assert.equal(ok.status, 200);
            assert.equal(ok.body.data.name, 'Ravi Verma');
            assert.equal(ok.body.data.status, 'pending', 'a driver cannot approve themselves');
            assert.equal((await TaxiDriver.findById(a.driver.id).lean()).wallet.balance, 0);
            assert.equal((await app.call('PATCH', '/taxi/drivers/vehicle', { token: a.token, body: { number: 'MP09AB2222' } })).status, 409);
            assert.equal((await app.call('PATCH', '/taxi/drivers/vehicle', { token: a.token, body: { number: 'MP09AB3333', color: 'Red' } })).status, 200);
            await approve(a.driver.id);
            await online(a.token);
            assert.equal((await app.call('PATCH', '/taxi/drivers/vehicle', { token: a.token, body: { color: 'Black' } })).status, 409, 'not while online');
            const off = await app.call('PATCH', '/taxi/drivers/offline', { token: a.token });
            assert.equal(off.body.data.isOnline, false);
            const gone = await app.call('DELETE', `/taxi/drivers/vehicle/${a.driver.id}`, { token: a.token });
            assert.equal(gone.status, 200, gone.text);
            const noVehicle = await online(a.token);
            assert.equal(noVehicle.status, 403);
            assert.match(noVehicle.body.message, /vehicle/i);
        });

        test('going online needs a real location; work mode only accepts what the driver is set up for; offline is refused mid-ride', async () => {
            const { token, driver } = await signUp();
            await approve(driver.id);
            assert.equal((await app.call('PATCH', '/taxi/drivers/online', { token, body: { location: [0, 0] } })).status, 400);
            assert.equal((await app.call('PATCH', '/taxi/drivers/online', { token, body: {} })).status, 400);
            assert.equal((await app.call('PATCH', '/taxi/drivers/online', { token, body: { location: ['x', 'y'] } })).status, 400);
            const on = await app.call('PATCH', '/taxi/drivers/online', { token, body: { location: { lat: 22.72, lng: 75.86 } } });
            assert.equal(on.status, 200, on.text);
            const row = await TaxiDriver.findById(driver.id).lean();
            assert.deepEqual(row.location.coordinates, [75.86, 22.72]);
            assert.ok(row.lastLocationAt);
            assert.equal((await app.call('PATCH', '/taxi/drivers/work-mode', { token, body: { workMode: 'delivery' } })).status, 400);
            assert.equal((await app.call('PATCH', '/taxi/drivers/work-mode', { token, body: { workMode: 'taxi' } })).status, 200);
            await TaxiDriver.updateOne({ _id: driver.id }, { $set: { isOnRide: true } });
            assert.equal((await app.call('PATCH', '/taxi/drivers/offline', { token })).status, 409);
        });
    });

    // ------------------------------------------------------------------------------------------------ catalogue of documents
    describe('the documents catalogue (what drivers must upload)', () => {
        test('the app reads the active templates with their upload fields; the admin can create, edit, switch off and delete them', async () => {
            const tpl = await app.call('GET', '/taxi/drivers/document-templates?role=driver');
            assert.equal(tpl.status, 200);
            assert.equal(tpl.body.data.results[0].fields[0].key, 'drivingLicence');
            const make = (over) => app.call('POST', '/taxi/admin/owner-management/driver-needed-document', { token: sa.token, body: { template_type: 'document', name: 'Vehicle RC', image_type: 'front_back', is_required: true, has_expiry_date: true, ...over } });
            const created = await make({});
            assert.equal(created.status, 201, created.text);
            const id = created.body.data.id;
            const row = await TaxiDriverNeededDocument.findById(id).lean();
            assert.equal(row.front_key, 'vehicleRcFront');
            assert.equal(row.back_key, 'vehicleRcBack');
            assert.equal((await make({})).status, 409);
            assert.equal((await make({ name: 'X' })).status, 400);
            assert.equal((await make({ image_type: 'sideways' })).status, 400);
            const list = await app.call('GET', '/taxi/admin/owner-management/driver-needed-document?template_type=document', { token: sa.token });
            assert.equal(list.body.data.results.length, 2);
            assert.equal((await app.call('PATCH', `/taxi/admin/owner-management/driver-needed-document/${id}`, { token: sa.token, body: { active: false } })).status, 200);
            const appList = await app.call('GET', '/taxi/drivers/document-templates');
            assert.equal(appList.body.data.results.length, 1, 'a switched-off document is not asked for');
            const fields = await app.call('GET', '/taxi/drivers/vehicle-field-templates');
            assert.ok(fields.body.data.results.some((f) => f.field_key === 'number'), 'the built-in vehicle fields are there');
            assert.equal((await app.call('DELETE', `/taxi/admin/owner-management/driver-needed-document/${id}`, { token: sa.token })).status, 200);
            assert.equal((await app.call('GET', `/taxi/admin/owner-management/driver-needed-document/${id}`, { token: sa.token })).status, 404);
            const reader = await app.makeAdmin({ permissions: ['taxi_drivers.read'] });
            assert.equal((await app.call('POST', '/taxi/admin/owner-management/driver-needed-document', { token: reader.token, body: { template_type: 'document', name: 'Insurance' } })).status, 403);
        });

        test('signup options, ratings and password: the panel helpers answer and respect permissions', async () => {
            const { driver } = await signUp();
            const opts = await app.call('GET', '/taxi/admin/drivers/signup-options', { token: sa.token });
            assert.deepEqual(opts.body.data.classes.map((c) => c.key), ['two_wheeler', 'passenger_taxi', 'parcel_vehicle']);
            assert.ok(opts.body.data.classes[1].intents.some((i) => i.key === 'four_wheeler'));
            const ratings = await app.call('GET', '/taxi/admin/driver-ratings', { token: sa.token });
            assert.equal(ratings.status, 200);
            assert.equal(ratings.body.data.results.length, 0);
            await TaxiDriver.updateOne({ _id: driver.id }, { $set: { rating: 4.5, ratingCount: 2 } });
            assert.equal((await app.call('GET', '/taxi/admin/driver-ratings', { token: sa.token })).body.data.results[0].rating, 4.5);
            assert.equal((await app.call('GET', `/taxi/admin/driver-ratings/${driver.id}`, { token: sa.token })).body.data.driver.name, 'Ravi Kumar');
            assert.equal((await app.call('PATCH', `/taxi/admin/drivers/update-password/${driver.id}`, { token: sa.token, body: { password: 'weak' } })).status, 400);
            assert.equal((await app.call('PATCH', `/taxi/admin/drivers/update-password/${driver.id}`, { token: sa.token, body: { password: 'Passw0rd!x' } })).status, 200);
            const prof = await app.call('GET', `/taxi/admin/drivers/${driver.id}/profile`, { token: sa.token });
            assert.equal(prof.status, 200);
            assert.equal(prof.body.data.stats.total_trips, 0);
            assert.ok(!JSON.stringify(prof.body.data).includes('scrypt$'), 'no password hash in any response');
        });
    });
});
