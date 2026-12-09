import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startAdminApp } from './helpers/adminHarness.js';
import { makeRestaurant } from './helpers/foodFactories.js';
import { signAccessToken } from '../src/core/auth/token.js';
import { FoodRestaurant } from '../src/verticals/food/domains/restaurants/restaurant.model.js';
import { FoodZone } from '../src/verticals/food/domains/admin/pricingConfig.models.js';
import { Notification } from '../src/core/notifications/inbox.js';

const OWNER = '9811111111';
const ZONE = { name: 'Vijay Nagar', serviceLocation: 'Indore', latitude: 22.72, longitude: 75.86, radiusKm: 5 };

describe('restaurant partner: delivery zones with admin approval (real app, real replica set)', () => {
    let app; let sa; let a; let other; let ta;
    before(async () => { app = await startAdminApp(); await Promise.all([FoodRestaurant.init(), FoodZone.init()]); }, { timeout: 180000 });
    after(async () => { await app?.stop(); });
    beforeEach(async () => {
        await app.db.clear();
        sa = await app.superAdmin();
        a = await makeRestaurant({ restaurantName: 'Spice Garden', ownerPhone: OWNER });
        other = await makeRestaurant({ restaurantName: 'Somebody Else' });
        ta = signAccessToken({ userId: String(a._id), role: 'RESTAURANT' });
    });
    const mine = (method, path, body, token = ta) => app.call(method, `/food/restaurant${path}`, { token, body });
    const admin = (method, path, body) => app.call(method, `/food/admin${path}`, { token: sa.token, body });
    const inbox = async () => (await Notification.find({ recipientType: 'RESTAURANT', recipientId: a._id }).sort({ createdAt: 1 }).lean()).map((n) => [n.title, n.message]);

    test('a new zone is a circle that waits for the admin: switched off, no outlet can use it, the admin approves it and the owner is told', async () => {
        const r = await mine('POST', '/zones', ZONE);
        assert.equal(r.status, 201, r.text);
        const z = r.body.data.zone;
        assert.deepEqual([z.approvalStatus, z.isActive, z.radiusKm, z.canDelete], ['pending', false, 5, true]);
        const row = await FoodZone.findById(z.id).lean();
        assert.deepEqual([row.boundary_mode, row.isActive, row.circle_radius_meters, String(row.ownerRestaurantId)], ['circle', false, 5000, String(a._id)]);

        // no live zone covers the pin yet
        const early = await mine('POST', '/outlets', { outletName: 'Palasia', addressLine1: '5 Palasia Square', city: 'Indore', latitude: 22.72, longitude: 75.86 });
        assert.equal(early.status, 400); assert.equal(early.body.code, 'OUT_OF_SERVICE'); assert.match(early.body.message, /Add your zone/);

        const q = (await admin('GET', '/zones?approvalStatus=pending')).body.data.zones;
        assert.deepEqual(q.map((x) => x.id), [z.id]);
        assert.equal((await admin('PATCH', `/zones/${z.id}/approve`, {})).status, 200);
        assert.deepEqual([(await FoodZone.findById(z.id).lean()).isActive, (await FoodZone.findById(z.id).lean()).approvalStatus], [true, 'approved']);
        const ok = await mine('POST', '/outlets', { outletName: 'Palasia', addressLine1: '5 Palasia Square', city: 'Indore', latitude: 22.72, longitude: 75.86 });
        assert.equal(ok.status, 201, ok.text);
        assert.deepEqual(await inbox(), [['Zone approved', 'Vijay Nagar is approved. You can place outlets in it now.']]);
        assert.equal((await admin('PATCH', `/zones/${z.id}/approve`, {})).body.data.changed, false, 'a second approve changes nothing');
    });

    test('rejecting needs a reason and keeps the zone off; fixing it sends it back; a zone that is not live is edited in place', async () => {
        const z = (await mine('POST', '/zones', ZONE)).body.data.zone;
        assert.equal((await admin('PATCH', `/zones/${z.id}/reject`, {})).status, 400);
        assert.equal((await admin('PATCH', `/zones/${z.id}/reject`, { reason: 'Overlaps our Palasia zone' })).status, 200);
        const seen = (await mine('GET', '/zones')).body.data.zones[0];
        assert.deepEqual([seen.approvalStatus, seen.rejectionReason, seen.isActive], ['rejected', 'Overlaps our Palasia zone', false]);
        const fix = await mine('PATCH', `/zones/${z.id}`, { radiusKm: 3 });
        assert.deepEqual([fix.body.data.zone.approvalStatus, fix.body.data.zone.radiusKm, fix.body.data.zone.review], ['pending', 3, null]);
        assert.deepEqual(await inbox(), [['Zone not approved', 'Vijay Nagar: Overlaps our Palasia zone']]);
    });

    test('a change to a live zone waits: the live area keeps serving, the admin sees before and after, approving puts it on file', async () => {
        const z = (await mine('POST', '/zones', ZONE)).body.data.zone;
        await admin('PATCH', `/zones/${z.id}/approve`, {});
        const e = await mine('PATCH', `/zones/${z.id}`, { radiusKm: 8, name: 'Vijay Nagar East' });
        assert.equal(e.status, 200, e.text);
        assert.deepEqual([e.body.data.zone.radiusKm, e.body.data.zone.name, e.body.data.zone.review.status], [8, 'Vijay Nagar East', 'pending']);
        const live = await FoodZone.findById(z.id).lean();
        assert.deepEqual([live.circle_radius_meters, live.name, live.isActive], [5000, 'Vijay Nagar', true], 'outlets are still served from the live area');
        const row = (await admin('GET', '/zones?approvalStatus=pending')).body.data.zones.find((x) => x.id === z.id);
        assert.ok(row.isEdit);
        assert.deepEqual(row.edits.find((x) => x.key === 'circle_radius_meters'), { key: 'circle_radius_meters', label: 'Radius', kind: 'text', before: '5 km', after: '8 km' });
        assert.equal((await admin('PATCH', `/zones/${z.id}/approve`, {})).status, 200);
        const now = await FoodZone.findById(z.id).lean();
        assert.deepEqual([now.circle_radius_meters, now.name, now.pendingEdit], [8000, 'Vijay Nagar East', undefined]);
        // putting a field back to what is live drops it from the waiting change
        await mine('PATCH', `/zones/${z.id}`, { radiusKm: 12 });
        const back = await mine('PATCH', `/zones/${z.id}`, { radiusKm: 8 });
        assert.equal(back.body.data.zone.review, null);
    });

    test('delete: only the owner\'s own zone, and only when none of their outlets is in it; the admin\'s zones and other owners\' are untouchable', async () => {
        const adminZone = await FoodZone.create({ name: 'City', coordinates: [{ latitude: 22.6, longitude: 75.7 }, { latitude: 22.6, longitude: 76 }, { latitude: 22.85, longitude: 76 }] });
        const z = (await mine('POST', '/zones', ZONE)).body.data.zone;
        const theirs = (await mine('POST', '/zones', { ...ZONE, name: 'Theirs' }, signAccessToken({ userId: String(other._id), role: 'RESTAURANT' }))).body.data.zone;
        assert.equal((await mine('DELETE', `/zones/${adminZone._id}`)).status, 404, 'a zone the admin made is not the owner\'s');
        assert.equal((await mine('DELETE', `/zones/${theirs.id}`)).status, 404, 'another owner\'s zone');
        assert.equal((await mine('PATCH', `/zones/${theirs.id}`, { radiusKm: 2 })).status, 404);
        await admin('PATCH', `/zones/${z.id}/approve`, {});
        await FoodRestaurant.updateOne({ _id: a._id }, { $set: { zoneId: z.id } });
        const busy = await mine('DELETE', `/zones/${z.id}`);
        assert.equal(busy.status, 409); assert.equal(busy.body.code, 'ZONE_IN_USE');
        await FoodRestaurant.updateOne({ _id: a._id }, { $unset: { zoneId: 1 } });
        assert.equal((await mine('DELETE', `/zones/${z.id}`)).status, 200);
        assert.equal(await FoodZone.countDocuments({ _id: z.id }), 0);
    });

    test('refused: a missing name or centre, a radius outside 0.5 to 30 km, a duplicate name, and no sign-in', async () => {
        for (const bad of [{ ...ZONE, name: '' }, { name: 'x1', radiusKm: 2 }, { ...ZONE, radiusKm: 0.1 }, { ...ZONE, radiusKm: 50 }, { ...ZONE, latitude: 120 }]) {
            assert.equal((await mine('POST', '/zones', bad)).status, 400, JSON.stringify(bad));
        }
        assert.equal((await mine('POST', '/zones', ZONE)).status, 201);
        assert.equal((await mine('POST', '/zones', ZONE)).status, 409);
        assert.equal((await app.call('POST', '/food/restaurant/zones', { body: ZONE })).status, 401);
        assert.equal(await FoodZone.countDocuments({}), 1);
    });
});
