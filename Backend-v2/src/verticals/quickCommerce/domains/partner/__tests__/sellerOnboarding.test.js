import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestDb } from '../../../../../../tests/helpers/testDb.js';
import { QCSeller } from '../../restaurants/restaurant.model.js';
import { QCZone } from '../../admin/pricingConfig.models.js';
import { createPartnerOnboarding } from '../onboarding.service.js';
import { resetGroups } from '../../../../../core/partners/documentChecks.js';

const PHONE = '9876543210';
const config = { auth: { accessSecret: 'test-secret' } };
const foodAuth = { restaurantRequestOtp: async () => ({ resendAfterSeconds: 30 }), restaurantVerifyOtp: async () => ({}) };

const body = (over = {}) => ({
    storeType: 'grocery', restaurantName: 'Sharma Kirana', ownerName: 'Ravi Sharma', ownerEmail: 'ravi@example.com', primaryContactNumber: PHONE,
    description: 'Daily needs', addressLine1: '12 Main Road', city: 'Indore', state: 'MP', pincode: '452001', latitude: 22.72, longitude: 75.86,
    panNumber: 'ABCDE1234F', nameOnPan: 'Ravi Sharma', panImage: 'private/qc/partners/pan/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.webp',
    fssaiNumber: '12345678901234', fssaiExpiry: '2099-01-01', fssaiImage: 'private/qc/partners/fssai/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.webp',
    bankName: 'SBI', accountHolderName: 'Ravi Sharma', accountNumber: '123456789012', ifscCode: 'SBIN0001234', accountType: 'savings',
    openingTime: '09:00', closingTime: '22:00', estimatedDeliveryTime: '30 mins', pureVegRestaurant: true,
    ownerImage: 'qc/partners/owner/o.webp', coverImage: 'qc/partners/store/c.webp', galleryImages: ['qc/partners/store/g1.webp'], termsAccepted: true,
    ...over,
});

describe('QC seller sign-up: register, document rejected, resubmit', () => {
    let db; let svc;
    before(async () => {
        db = await startTestDb();
        await Promise.all([QCSeller.init(), QCZone.init()]);
        svc = createPartnerOnboarding({ foodAuth, config });
    }, { timeout: 180000 });
    after(async () => { await db?.stop(); });
    beforeEach(async () => {
        await db.clear();
        await QCZone.create({ name: 'Indore', boundary_mode: 'circle', circle_center: { lat: 22.72, lng: 75.86 }, circle_radius_meters: 20000, isActive: true });
    });

    const token = async () => (await svc.verifyOtp({ phone: PHONE, otp: '123456', type: 'store' })).onboardingToken;

    test('a new number is "new", and the application saves every field of the form', async () => {
        const v = await svc.verifyOtp({ phone: PHONE, otp: '123456', type: 'store' });
        assert.equal(v.state, 'new');
        const out = await svc.submitApplication(v.onboardingToken, body());
        assert.equal(out.state, 'pending');
        const a = out.application;
        assert.deepEqual([a.openingTime, a.closingTime, a.estimatedDeliveryTime, a.pureVegRestaurant], ['09:00', '22:00', '30 mins', true]);
        assert.equal(a.ownerImage, 'qc/partners/owner/o.webp');
        assert.deepEqual(a.galleryImages, ['qc/partners/store/g1.webp']);
        const row = await QCSeller.findOne({ ownerPhoneLast10: PHONE }).lean();
        assert.ok(row.termsAcceptedAt);
        assert.ok(row.zoneId);
    });

    test('registering without accepting the terms is refused', async () => {
        await assert.rejects(svc.submitApplication(await token(), body({ termsAccepted: false })), /Terms/);
        assert.equal(await QCSeller.countDocuments({}), 0);
    });

    test('bad opening hours are refused', async () => {
        await assert.rejects(svc.submitApplication(await token(), body({ openingTime: '9am' })), /24-hour/);
        await assert.rejects(svc.submitApplication(await token(), body({ closingTime: '09:00' })), /same as opening/);
    });

    test('a pin outside every zone is refused', async () => {
        await assert.rejects(svc.submitApplication(await token(), body({ latitude: 10, longitude: 10 })), /zone|service/i);
    });

    test('an admin-rejected PAN comes back as the only thing to fix, and must really change', async () => {
        await svc.submitApplication(await token(), body());
        const row = await QCSeller.findOne({ ownerPhoneLast10: PHONE });
        // what the admin route does for "reject PAN"
        await QCSeller.updateOne({ _id: row._id }, { $set: { status: 'rejected', rejectionReason: 'PAN card: blurry', documentChecks: { pan: { status: 'rejected', reason: 'blurry' }, gst: { status: 'approved' }, fssai: { status: 'approved' } } } });

        const again = await svc.verifyOtp({ phone: PHONE, otp: '123456', type: 'store' });
        assert.equal(again.state, 'rejected');
        assert.deepEqual(again.application.toFix, ['pan']);
        assert.equal(again.application.explicit, true);
        assert.equal(again.application.documentChecks.pan.reason, 'blurry');

        // sending the same PAN again changes nothing, so it is refused
        await assert.rejects(svc.submitApplication(again.onboardingToken, { panNumber: 'ABCDE1234F', nameOnPan: 'Ravi Sharma', panImage: 'private/qc/partners/pan/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.webp' }), /corrected PAN/);

        // a new photo is accepted; the PAN waits for the admin again, the accepted ones stay accepted
        const sent = await svc.submitApplication(again.onboardingToken, { panNumber: 'ABCDE1234F', nameOnPan: 'Ravi Sharma', panImage: 'private/qc/partners/pan/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.webp' });
        assert.equal(sent.state, 'pending');
        const after = await QCSeller.findOne({ ownerPhoneLast10: PHONE }).lean();
        assert.equal(after.status, 'pending');
        assert.equal(after.rejectionReason, undefined);
        assert.deepEqual([after.documentChecks.pan.status, after.documentChecks.gst.status, after.documentChecks.fssai.status], ['pending', 'approved', 'approved']);
    });

    test('a document the admin accepted cannot be swapped during a resubmit', async () => {
        await svc.submitApplication(await token(), body());
        const row = await QCSeller.findOne({ ownerPhoneLast10: PHONE });
        await QCSeller.updateOne({ _id: row._id }, { $set: { status: 'rejected', documentChecks: { pan: { status: 'rejected', reason: 'x' }, fssai: { status: 'approved' } } } });
        const t = await token();
        await svc.submitApplication(t, { panImage: 'private/qc/partners/pan/cccccccccccccccccccccccccccccccc.webp', fssaiNumber: '99999999999999' });
        const after = await QCSeller.findOne({ ownerPhoneLast10: PHONE }).lean();
        assert.equal(after.fssaiNumber, '12345678901234');
    });

    test('a double submit of the same new application does not create two stores', async () => {
        const t = await token();
        const results = await Promise.allSettled([svc.submitApplication(t, body()), svc.submitApplication(t, body())]);
        assert.ok(results.some((r) => r.status === 'fulfilled'));
        assert.equal(await QCSeller.countDocuments({ ownerPhoneLast10: PHONE }), 1);
    });

    test('resetGroups keeps what the admin accepted', () => {
        const r = resetGroups({ pan: { status: 'rejected' }, gst: { status: 'approved' } }, ['pan']);
        assert.deepEqual([r.pan.status, r.gst.status], ['pending', 'approved']);
    });
});
