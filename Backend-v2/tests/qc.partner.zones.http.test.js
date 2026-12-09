import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startAdminApp } from './helpers/qcAdminHarness.js';
import { makeRestaurant } from './helpers/qcFactories.js';
import { signAccessToken } from '../src/core/auth/token.js';
import { QCSeller } from '../src/verticals/quickCommerce/domains/restaurants/restaurant.model.js';
import { QCZone } from '../src/verticals/quickCommerce/domains/admin/pricingConfig.models.js';
import { createPartnerZones } from '../src/verticals/quickCommerce/domains/partner/partnerZones.service.js';
import { createPartnerStore } from '../src/verticals/quickCommerce/domains/partner/partnerStore.service.js';
import { Notification } from '../src/core/notifications/inbox.js';

const ZONE = { name: 'Vijay Nagar', serviceLocation: 'Indore', latitude: 22.72, longitude: 75.86, radiusKm: 5 };
const PIN = { addressLine1: '5 Palasia Square', city: 'Indore', latitude: 22.72, longitude: 75.86 };
const rejectsWith = (p, status, code) => assert.rejects(p, (e) => (e.statusCode === status || e.status === status) && (!code || e.code === code || e.details?.code === code));

describe('QC seller: delivery zones with admin approval, service level (real replica set)', () => {
    let app; let sa; let a; let other; let zones; let store;
    before(async () => { app = await startAdminApp(); await Promise.all([QCSeller.init(), QCZone.init()]); }, { timeout: 180000 });
    after(async () => { await app?.stop(); });
    beforeEach(async () => {
        await app.db.clear();
        sa = await app.superAdmin();
        a = await makeRestaurant({ restaurantName: 'Fresh Basket' });
        other = await makeRestaurant({ restaurantName: 'Somebody Else' });
        zones = createPartnerZones();
        store = createPartnerStore();
    });
    const admin = (method, path, body) => app.call(method, `/qc/admin${path}`, { token: sa.token, body });
    const inbox = async () => (await Notification.find({ recipientType: 'RESTAURANT', recipientId: a._id }).sort({ createdAt: 1 }).lean()).map((n) => [n.title, n.message]);

    test('a new zone waits for the admin: switched off, the store cannot be placed in it, the admin approves it and the seller is told', async () => {
        const { zone: z } = await zones.create(a._id, ZONE);
        assert.deepEqual([z.approvalStatus, z.isActive, z.radiusKm, z.canDelete], ['pending', false, 5, true]);
        const row = await QCZone.findById(z.id).lean();
        assert.deepEqual([row.boundary_mode, row.isActive, row.circle_radius_meters, String(row.ownerRestaurantId)], ['circle', false, 5000, String(a._id)]);

        await assert.rejects(store.save(a._id, PIN), /No approved zone covers this location\. Add your zone under Zones and wait for the admin to approve it\./);

        assert.deepEqual((await admin('GET', '/zones?approvalStatus=pending')).body.data.zones.map((x) => x.id), [z.id]);
        assert.equal((await admin('PATCH', `/zones/${z.id}/approve`, {})).status, 200);
        const live = await QCZone.findById(z.id).lean();
        assert.deepEqual([live.isActive, live.approvalStatus], [true, 'approved']);
        const saved = await store.save(a._id, PIN);
        assert.equal(saved.store.zoneId, z.id);
        assert.deepEqual(await inbox(), [['Zone approved', 'Vijay Nagar is approved. Your store can serve from it now.']]);
        assert.equal((await admin('PATCH', `/zones/${z.id}/approve`, {})).body.data.changed, false, 'a second approve changes nothing');
        const listed = (await zones.list(a._id)).zones;
        assert.deepEqual(listed.map((x) => [x.id, x.outlets.length, x.canDelete]), [[z.id, 1, false]]);
    });

    test('rejecting needs a reason and keeps the zone off; fixing it sends it back; a zone that is not live is edited in place', async () => {
        const { zone: z } = await zones.create(a._id, ZONE);
        assert.equal((await admin('PATCH', `/zones/${z.id}/reject`, {})).status, 400);
        assert.equal((await admin('PATCH', `/zones/${z.id}/reject`, { reason: 'Overlaps our Palasia zone' })).status, 200);
        const seen = (await zones.list(a._id)).zones[0];
        assert.deepEqual([seen.approvalStatus, seen.rejectionReason, seen.isActive], ['rejected', 'Overlaps our Palasia zone', false]);
        const fix = await zones.update(a._id, z.id, { radiusKm: 3 });
        assert.deepEqual([fix.zone.approvalStatus, fix.zone.radiusKm, fix.zone.review], ['pending', 3, null]);
        assert.deepEqual(await inbox(), [['Zone not approved', 'Vijay Nagar: Overlaps our Palasia zone']]);
    });

    test('a change to a live zone waits: the live area keeps serving, the admin sees before and after, approving puts it on file', async () => {
        const { zone: z } = await zones.create(a._id, ZONE);
        await admin('PATCH', `/zones/${z.id}/approve`, {});
        const e = await zones.update(a._id, z.id, { radiusKm: 8, name: 'Vijay Nagar East' });
        assert.deepEqual([e.zone.radiusKm, e.zone.name, e.zone.review.status], [8, 'Vijay Nagar East', 'pending']);
        const live = await QCZone.findById(z.id).lean();
        assert.deepEqual([live.circle_radius_meters, live.name, live.isActive], [5000, 'Vijay Nagar', true]);
        const row = (await admin('GET', '/zones?approvalStatus=pending')).body.data.zones.find((x) => x.id === z.id);
        assert.ok(row.isEdit);
        assert.deepEqual(row.edits.find((x) => x.key === 'circle_radius_meters'), { key: 'circle_radius_meters', label: 'Radius', kind: 'text', before: '5 km', after: '8 km' });
        assert.equal((await admin('PATCH', `/zones/${z.id}/approve`, {})).status, 200);
        const now = await QCZone.findById(z.id).lean();
        assert.deepEqual([now.circle_radius_meters, now.name, now.pendingEdit], [8000, 'Vijay Nagar East', undefined]);
        await zones.update(a._id, z.id, { radiusKm: 12 });
        assert.equal((await zones.update(a._id, z.id, { radiusKm: 8 })).zone.review, null, 'putting a field back to what is live drops the waiting change');
        // a turned-down edit leaves the live zone alone
        await zones.update(a._id, z.id, { radiusKm: 2 });
        assert.equal((await admin('PATCH', `/zones/${z.id}/reject`, { reason: 'Too small' })).status, 200);
        assert.equal((await QCZone.findById(z.id).lean()).circle_radius_meters, 8000);
    });

    test('delete: only the seller own zone, and only when the store is not in it; admin zones and other sellers zones are untouchable', async () => {
        const adminZone = await QCZone.create({ name: 'City', coordinates: [{ latitude: 22.6, longitude: 75.7 }, { latitude: 22.6, longitude: 76 }, { latitude: 22.85, longitude: 76 }] });
        const { zone: z } = await zones.create(a._id, ZONE);
        const { zone: theirs } = await zones.create(other._id, { ...ZONE, name: 'Theirs' });
        await rejectsWith(zones.remove(a._id, adminZone._id), 404);
        await rejectsWith(zones.remove(a._id, theirs.id), 404);
        await rejectsWith(zones.update(a._id, theirs.id, { radiusKm: 2 }), 404);
        // the list shows own zones plus the zone the store is in, nothing else
        await QCSeller.updateOne({ _id: a._id }, { $set: { zoneId: adminZone._id } });
        assert.deepEqual((await zones.list(a._id)).zones.map((x) => x.id).sort(), [z.id, String(adminZone._id)].sort());
        await admin('PATCH', `/zones/${z.id}/approve`, {});
        await QCSeller.updateOne({ _id: a._id }, { $set: { zoneId: z.id } });
        await rejectsWith(zones.remove(a._id, z.id), 409, 'ZONE_IN_USE');
        await QCSeller.updateOne({ _id: a._id }, { $unset: { zoneId: 1 } });
        assert.equal((await zones.remove(a._id, z.id)).deleted, true);
        assert.equal(await QCZone.countDocuments({ _id: z.id }), 0);
    });

    test('refused: a missing name or centre, a radius outside 0.5 to 30 km, a duplicate name', async () => {
        for (const bad of [{ ...ZONE, name: '' }, { name: 'x1', radiusKm: 2 }, { ...ZONE, radiusKm: 0.1 }, { ...ZONE, radiusKm: 50 }, { ...ZONE, latitude: 120 }]) {
            await rejectsWith(zones.create(a._id, bad), 400);
        }
        await zones.create(a._id, ZONE);
        await rejectsWith(zones.create(a._id, ZONE), 409, 'ZONE_EXISTS');
        assert.equal(await QCZone.countDocuments({}), 1);
    });
});

// The same flows over HTTP. Un-skip once partner.routes.js serves GET/POST /zones and PATCH/DELETE /zones/:id.
describe('QC seller: zones over HTTP', () => {
    let app; let sa; let a; let ta;
    before(async () => { app = await startAdminApp(); await Promise.all([QCSeller.init(), QCZone.init()]); }, { timeout: 180000 });
    after(async () => { await app?.stop(); });
    beforeEach(async () => {
        await app.db.clear();
        sa = await app.superAdmin();
        a = await makeRestaurant({ restaurantName: 'Fresh Basket' });
        ta = signAccessToken({ userId: String(a._id), role: 'RESTAURANT' });
    });
    const mine = (method, path, body, token = ta) => app.call(method, `/qc/restaurant${path}`, { token, body });
    const admin = (method, path, body) => app.call(method, `/qc/admin${path}`, { token: sa.token, body });

    test('create, approve, edit, delete over the real routes', async () => {
        const r = await mine('POST', '/zones', ZONE);
        assert.equal(r.status, 201, r.text);
        const z = r.body.data.zone;
        assert.deepEqual([z.approvalStatus, z.isActive], ['pending', false]);
        assert.equal((await admin('PATCH', `/zones/${z.id}/approve`, {})).status, 200);
        assert.equal((await mine('PATCH', `/zones/${z.id}`, { radiusKm: 8 })).body.data.zone.review.status, 'pending');
        assert.equal((await mine('GET', '/zones')).body.data.zones.length, 1);
        assert.equal((await mine('DELETE', `/zones/${z.id}`)).status, 200);
        assert.equal((await app.call('POST', '/qc/restaurant/zones', { body: ZONE })).status, 401);
    });
});
