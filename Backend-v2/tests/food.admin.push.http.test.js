import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startAdminApp } from './helpers/adminHarness.js';
import { makeRestaurant, makeItem } from './helpers/foodFactories.js';
import { signAccessToken } from '../src/core/auth/token.js';
import { AdminAccount } from '../src/core/identity/admin.model.js';
import { Notification } from '../src/core/notifications/inbox.js';
import { FoodItem } from '../src/verticals/food/domains/menu/food.model.js';
import { FoodZone } from '../src/verticals/food/domains/admin/pricingConfig.models.js';
import { tellAdmins } from '../src/verticals/food/domains/admin/lib/adminNotice.js';

const box = (a, b, c, d) => [{ latitude: a, longitude: c }, { latitude: a, longitude: d }, { latitude: b, longitude: d }, { latitude: b, longitude: c }];

describe('admin phone push: devices, who is told, and what starts it (real app, real replica set)', () => {
    let app; let sa; let owner; let ta; let zone;
    before(async () => { app = await startAdminApp(); await AdminAccount.init(); }, { timeout: 180000 });
    after(async () => { await app?.stop(); });
    beforeEach(async () => {
        await app.db.clear();
        sa = await app.superAdmin();
        zone = await FoodZone.create({ name: 'Indore', coordinates: box(22.6, 22.85, 75.7, 76.0) });
        owner = await makeRestaurant({ restaurantName: 'Spice Garden', ownerPhone: '9811111111', zoneId: zone._id, status: 'approved' });
        ta = signAccessToken({ userId: String(owner._id), role: 'RESTAURANT' });
    });
    const admin = (method, path, body, token = sa.token) => app.call(method, `/food/admin${path}`, { token, body });
    const mine = (method, path, body) => app.call(method, `/food/restaurant${path}`, { token: ta, body });
    const inboxOf = async (a) => (await Notification.find({ recipientType: 'ADMIN', recipientId: a._id }).sort({ createdAt: 1 }).lean()).map((n) => [n.title, n.link]);

    test('the panel registers and removes a device; the same token is kept once; only the last 20 devices are kept; garbage is refused', async () => {
        assert.equal((await admin('POST', '/fcm-tokens/save', { token: 'tok-1' })).status, 200);
        assert.equal((await admin('POST', '/fcm-tokens/save', { token: 'tok-1' })).status, 200);
        assert.deepEqual((await AdminAccount.findById(sa.admin._id).lean()).fcmTokens, ['tok-1']);
        for (let i = 2; i <= 25; i += 1) await admin('POST', '/fcm-tokens/save', { token: `tok-${i}` });
        const kept = (await AdminAccount.findById(sa.admin._id).lean()).fcmTokens;
        assert.deepEqual([kept.length, kept[0], kept.at(-1)], [20, 'tok-6', 'tok-25']);
        assert.equal((await admin('DELETE', '/fcm-tokens/remove/tok-25')).status, 200);
        assert.equal((await admin('DELETE', '/fcm-tokens/remove', { token: 'tok-24' })).status, 200);
        assert.ok(!(await AdminAccount.findById(sa.admin._id).lean()).fcmTokens.some((t) => ['tok-25', 'tok-24'].includes(t)));
        for (const bad of [{}, { token: '' }, { token: 'x'.repeat(5000) }, { token: 5 }]) assert.equal((await admin('POST', '/fcm-tokens/save', bad)).status, 400, JSON.stringify(bad));
        assert.equal((await app.call('POST', '/food/admin/fcm-tokens/save', { body: { token: 't' } })).status, 401);
        assert.equal((await app.call('POST', '/food/admin/fcm-tokens/save', { token: ta, body: { token: 't' } })).status, 403, 'a restaurant cannot register as an admin');
    });

    test('who is told: super admins and sub-admins holding the permission, not the others, not admins with no device, and a zone-limited sub-admin only for their zone', async () => {
        const dev = { fcmTokens: ['device'] };
        const holder = await app.makeAdmin({ permissions: ['restaurants'], ...dev });
        const wrongPerm = await app.makeAdmin({ permissions: ['customers'], ...dev });
        const noDevice = await app.makeAdmin({ permissions: ['restaurants'] });
        const otherZone = await app.makeAdmin({ permissions: ['restaurants'], foodZoneIds: [zone._id], ...dev });
        const farZone = await app.makeAdmin({ permissions: ['restaurants'], foodZoneIds: [(await FoodZone.create({ name: 'Bhopal', coordinates: box(23.1, 23.3, 77.3, 77.5) }))._id], ...dev });
        const inactive = await app.makeAdmin({ permissions: ['restaurants'], isActive: false, ...dev });
        await AdminAccount.updateOne({ _id: sa.admin._id }, { $set: { fcmTokens: ['super'] } });
        await tellAdmins('outlet', { name: 'Spice Garden - Rau', zoneId: zone._id, entityId: 'x' });
        assert.deepEqual(await inboxOf(sa.admin), [['New outlet request', '/admin/food/restaurants/joining-request']]);
        assert.equal((await inboxOf(holder.admin)).length, 1);
        assert.equal((await inboxOf(otherZone.admin)).length, 1, 'their own zone');
        for (const a of [wrongPerm, noDevice, farZone, inactive]) assert.equal((await inboxOf(a.admin)).length, 0);
        // a failure in the push layer never breaks the caller
        await tellAdmins('outlet', { name: 'X' }, { push: () => { throw new Error('boom'); } });
        await tellAdmins('nonsense', { name: 'X' });
    });

    describe('what starts it', () => {
        beforeEach(async () => { await AdminAccount.updateOne({ _id: sa.admin._id }, { $set: { fcmTokens: ['super'] } }); });

        test('a new outlet, a change to a live outlet and new hours for it: the first of each wait is announced, further edits of the same waiting change are not', async () => {
            const sib = await mine('POST', '/outlets', { outletName: 'Rau', addressLine1: '5 Rau Road', city: 'Indore', latitude: 22.72, longitude: 75.86 });
            assert.equal(sib.status, 201, sib.text);
            assert.deepEqual((await inboxOf(sa.admin)).map((x) => x[0]), ['New outlet request']);
            const LIVE = { name: 'Spice Garden', openingTime: '09:00', closingTime: '23:00', openDays: 'Monday,Tuesday,Wednesday,Thursday,Friday,Saturday,Sunday', addressLine1: '12 MG Road', city: 'Indore', latitude: 22.72, longitude: 75.86, isVeg: false, cuisines: 'North Indian', contactNumber: '9811112222', estimatedDeliveryTimeMinutes: 30 };
            await mine('PUT', '/outlet', LIVE);
            await mine('PUT', '/outlet', { closingTime: '23:30' });
            await mine('PUT', '/outlet', { description: 'Patio now open' });
            assert.deepEqual((await inboxOf(sa.admin)).map((x) => x[0]), ['New outlet request', 'Outlet changes to review']);
        });

        test('a dish, a category, a zone and a combo waiting for review; an edit of something already waiting says nothing more', async () => {
            const d = await mine('POST', '/foods', { name: 'Raita', basePrice: 40, foodType: 'Veg' });
            assert.equal(d.status, 201, d.text);
            await mine('PATCH', `/foods/${d.body.data.food.id}`, { description: 'Cool' });
            assert.equal((await mine('POST', '/categories', { name: 'Thalis' })).status, 201);
            assert.equal((await mine('POST', '/zones', { name: 'Vijay Nagar', serviceLocation: 'Indore', latitude: 22.72, longitude: 75.86, radiusKm: 5 })).status, 201);
            const a = await makeItem(owner._id, { name: 'Dal', price: 120, approvalStatus: 'approved' });
            const b = await makeItem(owner._id, { name: 'Naan', price: 60, approvalStatus: 'approved' });
            assert.equal((await mine('POST', '/combos', { name: 'Dal + Naan', comboPrice: 150, components: [{ itemId: String(a._id), quantity: 1 }, { itemId: String(b._id), quantity: 1 }] })).status, 201);
            assert.deepEqual((await inboxOf(sa.admin)).map((x) => x[0]), ['Food approval pending', 'Category approval pending', 'Zone approval pending', 'Combo approval pending']);
        });

        test('new documents from the owner are announced once; more changes to the same waiting request say nothing more', async () => {
            assert.equal((await mine('PUT', '/documents', { panNumber: 'ABCDE1234F' })).status, 200);
            assert.equal((await mine('PUT', '/documents', { nameOnPan: 'Ravi Kumar' })).status, 200);
            assert.deepEqual(await inboxOf(sa.admin), [['Document changes to review', '/admin/food/restaurants/document-reviews']]);
        });

        test('what the admin does is unaffected when there are no devices at all', async () => {
            await AdminAccount.updateMany({}, { $set: { fcmTokens: [] } });
            assert.equal((await mine('POST', '/categories', { name: 'Combos' })).status, 201);
            assert.equal(await Notification.countDocuments({ recipientType: 'ADMIN' }), 0);
        });
    });
});
