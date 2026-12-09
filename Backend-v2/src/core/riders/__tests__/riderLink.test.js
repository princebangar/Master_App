import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestDb } from '../../../../tests/helpers/testDb.js';
import { createRiderLink, mirrorRegistration } from '../riderLink.js';
import { FoodDeliveryPartner } from '../../../verticals/food/domains/delivery/deliveryPartner.model.js';
import { QCDeliveryPartner } from '../../../verticals/quickCommerce/domains/delivery/deliveryPartner.model.js';
import { TaxiDriver } from '../../../verticals/taxi/domains/people/drivers/driver.model.js';
import { AuthSession } from '../../auth/sessions.js';
import { verifyAccessToken } from '../../auth/token.js';

describe('riderLink: one phone, two rider accounts', () => {
    let db; let link;
    before(async () => { db = await startTestDb(); await Promise.all([FoodDeliveryPartner.init(), QCDeliveryPartner.init(), AuthSession.init(), TaxiDriver.init()]); link = createRiderLink(); }, { timeout: 180000 });
    after(async () => { await db?.stop(); });
    beforeEach(async () => { await db.clear(); });

    test('a food rider gets the QC session of the same phone when approved there', async () => {
        const f = await FoodDeliveryPartner.create({ phone: '9800000001', name: 'A', status: 'approved' });
        const q = await QCDeliveryPartner.create({ phone: '9800000001', name: 'A', status: 'approved' });
        const r = await link.linkTo('qc', f._id);
        assert.equal(r.linked, true);
        assert.equal(verifyAccessToken(r.accessToken).userId, String(q._id));
        assert.ok(r.refreshToken);
    });

    test('works the other way round, and for the vertical the caller already belongs to', async () => {
        const f = await FoodDeliveryPartner.create({ phone: '9800000002', name: 'B', status: 'approved' });
        const q = await QCDeliveryPartner.create({ phone: '9800000002', name: 'B', status: 'approved' });
        assert.equal(verifyAccessToken((await link.linkTo('food', q._id)).accessToken).userId, String(f._id));
        assert.equal(verifyAccessToken((await link.linkTo('food', f._id)).accessToken).userId, String(f._id));
    });

    test('no sibling account, or one not approved, is a plain "not linked", never tokens', async () => {
        const f = await FoodDeliveryPartner.create({ phone: '9800000003', name: 'C', status: 'approved' });
        assert.deepEqual(await link.linkTo('qc', f._id), { linked: false, reason: 'not_registered' });
        await QCDeliveryPartner.create({ phone: '9800000003', name: 'C', status: 'pending' });
        assert.deepEqual(await link.linkTo('qc', f._id), { linked: false, reason: 'pending' });
    });

    test('the delivery app gets the taxi / parcel driver session of the same phone, only when approved there', async () => {
        const f = await FoodDeliveryPartner.create({ phone: '9800000020', name: 'T', status: 'approved' });
        assert.deepEqual(await link.linkToTaxi(f._id), { linked: false, reason: 'not_registered' });
        const d = await TaxiDriver.create({ phone: '9800000020', name: 'T', status: 'pending', approve: false, serviceCapabilities: ['parcel'] });
        assert.deepEqual(await link.linkToTaxi(f._id), { linked: false, reason: 'pending' });
        await TaxiDriver.updateOne({ _id: d._id }, { $set: { status: 'approved', approve: true } });
        const r = await link.linkToTaxi(f._id);
        assert.equal(r.linked, true);
        const claims = verifyAccessToken(r.accessToken);
        assert.equal(claims.userId, String(d._id));
        assert.equal(claims.role, 'DRIVER');
        assert.ok(r.refreshToken);
        // a QC rider links the same way
        const q = await QCDeliveryPartner.create({ phone: '9800000020', name: 'T', status: 'approved' });
        assert.equal((await link.linkToTaxi(q._id)).linked, true);
        // a deleted driver and an unknown caller get nothing
        await TaxiDriver.updateOne({ _id: d._id }, { $set: { deletedAt: new Date() } });
        assert.equal((await link.linkToTaxi(f._id)).reason, 'not_registered');
        await assert.rejects(link.linkToTaxi('64b000000000000000000001'), /Forbidden/);
    });

    test('a deleted sibling is treated as not registered; an unknown caller is refused', async () => {
        const f = await FoodDeliveryPartner.create({ phone: '9800000004', name: 'D', status: 'approved' });
        await QCDeliveryPartner.create({ phone: '9800000004', name: 'D', status: 'approved', deletedAt: new Date() });
        assert.equal((await link.linkTo('qc', f._id)).reason, 'not_registered');
        await assert.rejects(link.linkTo('qc', '64b000000000000000000001'), /Forbidden/);
    });

    describe('mirrorRegistration', () => {
        const app = (over = {}) => ({ name: 'E', phone: '9800000005', status: 'pending', vehicleType: 'bike', vehicleNumber: 'MP09AB1234', profilePhoto: 'k1', aadharPhoto: 'k2', ...over });
        test('a pending two-wheeler application opens a pending one on the other business, once', async () => {
            const f = await FoodDeliveryPartner.create(app());
            assert.equal(await mirrorRegistration('food', f), true);
            const q = await QCDeliveryPartner.findOne({ phone: '9800000005' }).lean();
            assert.equal(q.status, 'pending'); assert.equal(q.vehicleNumber, 'MP09AB1234'); assert.equal(q.aadharPhoto, 'k2');
            assert.equal(await mirrorRegistration('food', f), false);
            assert.equal(await QCDeliveryPartner.countDocuments({ phone: '9800000005' }), 1);
        });
        test('the mirrored application carries the SAME referral code, so a rider has one code for both businesses', async () => {
            const f = await FoodDeliveryPartner.create(app({ phone: '9800000008', referralCode: 'DPSAME12345' }));
            assert.equal(await mirrorRegistration('food', f, { makeCode: () => 'DPOTHER' }), true);
            assert.equal((await QCDeliveryPartner.findOne({ phone: '9800000008' }).lean()).referralCode, 'DPSAME12345');
        });
        test('vehicle type does not matter: an auto / cab driver who wants both businesses is mirrored too', async () => {
            for (const [i, vehicleType] of ['auto', 'auto_lite', 'three_wheeler', 'cab', 'bike_lite'].entries()) {
                const phone = `98000001${i}0`;
                const f = await FoodDeliveryPartner.create(app({ phone, vehicleType, deliveryType: 'both' }));
                assert.equal(await mirrorRegistration('food', f), true, vehicleType);
                assert.equal(await QCDeliveryPartner.countDocuments({ phone }), 1);
            }
        });
        test('a rider who asked for the business they signed up on only gets no second application; a failure never throws', async () => {
            const f = await FoodDeliveryPartner.create(app({ phone: '9800000006', deliveryType: 'food' }));
            assert.equal(await mirrorRegistration('food', f), false);
            assert.equal(await QCDeliveryPartner.countDocuments({ phone: '9800000006' }), 0);
            const q = await QCDeliveryPartner.create(app({ phone: '9800000007', deliveryType: 'qc' }));
            assert.equal(await mirrorRegistration('qc', q), false);
            assert.equal(await FoodDeliveryPartner.countDocuments({ phone: '9800000007' }), 0);
            const logs = [];
            assert.equal(await mirrorRegistration('food', app({ phone: 'x' }), { models: { QCDeliveryPartner: { exists: async () => { throw new Error('boom'); } } }, log: (m) => logs.push(m) }), false);
            assert.match(logs[0], /boom/);
        });
    });
});
