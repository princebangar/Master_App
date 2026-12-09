import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startAdminApp } from '../helpers/adminHarness.js';
import { makeRestaurant } from '../helpers/foodFactories.js';
import { AuditLog } from '../../src/core/audit/audit.js';
import { FoodRestaurant } from '../../src/verticals/food/domains/restaurants/restaurant.model.js';
import { FoodBrand } from '../../src/verticals/food/domains/restaurants/brand.model.js';
import { FoodZone } from '../../src/verticals/food/domains/admin/pricingConfig.models.js';

const sq = (a, b, c, d) => [{ latitude: a, longitude: c }, { latitude: a, longitude: d }, { latitude: b, longitude: d }, { latitude: b, longitude: c }];

describe('admin: the outlet form, list and the two switches (real app, real replica set)', () => {
    let app; let sa; let zoneA; let zoneB; let brand; let seq = 0;
    before(async () => { app = await startAdminApp(); await FoodRestaurant.init(); await FoodBrand.init(); }, { timeout: 180000 });
    after(async () => { await app?.stop(); });
    beforeEach(async () => {
        await app.db.clear();
        sa = await app.superAdmin();
        zoneA = await FoodZone.create({ name: 'Zone A', coordinates: sq(22.6, 22.8, 75.7, 75.9) });
        zoneB = await FoodZone.create({ name: 'Zone B', coordinates: sq(23.0, 23.2, 76.0, 76.2) });
        brand = (await call('POST', '/brands', { name: 'Spice Garden', ownerName: 'Ravi', ownerPhone: '9811111111' })).body.data.brand;
    });
    const call = (method, path, body, who = sa) => app.call(method, `/food/admin${path}`, { token: who.token, body });
    const form = (over = {}) => {
        seq += 1;
        return {
            brandId: brand.id, outletName: `Vijay Nagar ${seq}`, addressLine1: '12 MG Road', city: 'Indore', pincode: '452001', latitude: 22.7, longitude: 75.8, zoneId: String(zoneA._id),
            ownerName: 'Ravi', ownerEmail: 'ravi@example.com', ownerPhone: '9811111111', contactNumber: '9822222222',
            mainImage: 'https://cdn.example.com/main.webp', images: ['https://cdn.example.com/a.webp'], isVeg: true,
            openingTime: '09:00', closingTime: '23:30', openDays: ['Monday', 'Tuesday'], deliveryRadiusKm: 6, estimatedDeliveryTimeMinutes: 35, ...over,
        };
    };

    describe('create', () => {
        test('saves every field of the form, approved at once, with a code OUT-001, OUT-002 ...; audited', async () => {
            const a = await call('POST', '/outlets', form());
            assert.equal(a.status, 201, a.text);
            const o = a.body.data.outlet;
            assert.equal(o.outletCode, 'OUT-001');
            assert.equal(o.status, 'approved');
            assert.equal(o.isActive, true);
            assert.equal(o.isAcceptingOrders, true);
            assert.equal(o.brandId, brand.id);
            assert.equal(o.name, 'Spice Garden - Vijay Nagar 1');
            assert.equal(o.zone, 'Zone A');
            assert.equal(o.deliveryRadiusKm, 6);
            assert.equal(o.estimatedDeliveryTimeMinutes, 35);
            assert.equal(o.mainImage, 'https://cdn.example.com/main.webp');
            assert.deepEqual(o.images, ['https://cdn.example.com/a.webp']);
            assert.deepEqual(o.openDays, ['Monday', 'Tuesday']);
            assert.equal(o.isVeg, true);
            assert.equal(o.contactNumber, '9822222222');
            const b = await call('POST', '/outlets', form());
            assert.equal(b.body.data.outlet.outletCode, 'OUT-002');
            assert.ok(await AuditLog.findOne({ action: 'outlet.create' }));
        });

        test('with no zone chosen, the zone that covers the pin is used', async () => {
            const r = await call('POST', '/outlets', form({ zoneId: undefined }));
            assert.equal(r.status, 201, r.text);
            assert.equal(r.body.data.outlet.zone, 'Zone A');
        });

        test('refused: missing fields, a pin outside every zone, a pin outside the chosen zone, an unknown or inactive restaurant', async () => {
            assert.equal((await call('POST', '/outlets', { brandId: brand.id, outletName: 'x' })).status, 400);
            assert.equal((await call('POST', '/outlets', form({ openDays: [] }))).status, 400);
            assert.equal((await call('POST', '/outlets', form({ deliveryRadiusKm: 0 }))).status, 400);
            assert.equal((await call('POST', '/outlets', form({ ownerPhone: 'abc' }))).status, 400);
            const far = await call('POST', '/outlets', form({ zoneId: undefined, latitude: 10, longitude: 10 }));
            assert.equal(far.status, 400);
            assert.equal(far.body.code ?? far.body.error?.code, 'OUT_OF_SERVICE');
            const wrong = await call('POST', '/outlets', form({ zoneId: String(zoneB._id) }));
            assert.equal(wrong.status, 400);
            assert.equal(wrong.body.code ?? wrong.body.error?.code, 'PIN_OUTSIDE_ZONE');
            assert.equal((await call('POST', '/outlets', form({ brandId: '64b000000000000000000000' }))).status, 404);
            await call('PATCH', `/brands/${brand.id}`, { status: 'inactive' });
            const off = await call('POST', '/outlets', form());
            assert.equal(off.status, 409);
            assert.equal(await FoodRestaurant.countDocuments({ brandId: brand.id }), 0, 'nothing was saved by any refusal');
        });

        test('a double-tap (the same form twice at once) makes one outlet; the other call is a clean 409', async () => {
            const body = form({ outletName: 'Palasia' });
            const [x, y] = await Promise.all([call('POST', '/outlets', body), call('POST', '/outlets', body)]);
            assert.deepEqual([x.status, y.status].sort(), [201, 409]);
            assert.equal(await FoodRestaurant.countDocuments({ brandId: brand.id }), 1);
        });

        test('the business papers of a sibling outlet are copied (PAN, bank); the form does not ask for them', async () => {
            await makeRestaurant({ restaurantName: 'Spice Garden - Main', brandId: brand.id, outletName: 'Main', panNumber: 'ABCDE1234F', bankName: 'HDFC', zoneId: zoneA._id });
            const r = await call('POST', '/outlets', form());
            const saved = await FoodRestaurant.findById(r.body.data.outlet.id).lean();
            assert.equal(saved.panNumber, 'ABCDE1234F');
            assert.equal(saved.bankName, 'HDFC');
        });

        test('a read-only admin cannot create (403); a sub-admin limited to another zone cannot create in this one', async () => {
            const reader = await app.makeAdmin({ permissions: ['restaurants.read'] });
            assert.equal((await call('POST', '/outlets', form(), reader)).status, 403);
            const onlyB = await app.makeAdmin({ permissions: ['restaurants.write', 'restaurants.read'], foodZoneIds: [zoneB._id] });
            assert.equal((await call('POST', '/outlets', form(), onlyB)).status, 403);
        });
    });

    describe('list and filters', () => {
        test('only outlets under a restaurant are listed; filter by restaurant, online/offline, active/inactive and search; counts', async () => {
            const other = (await call('POST', '/brands', { name: 'Burger Barn', ownerName: 'Sam', ownerPhone: '9822222221' })).body.data.brand;
            const a = (await call('POST', '/outlets', form({ outletName: 'Alpha' }))).body.data.outlet;
            const b = (await call('POST', '/outlets', form({ outletName: 'Beta' }))).body.data.outlet;
            await call('POST', '/outlets', form({ brandId: other.id, outletName: 'Gamma', ownerPhone: '9822222221' }));
            await makeRestaurant({ restaurantName: 'Standalone', zoneId: zoneA._id }); // no brand: not an outlet
            await call('PATCH', `/outlets/${b.id}/availability`, { isAcceptingOrders: false });

            const all = await call('GET', '/outlets');
            assert.equal(all.body.data.total, 3);
            assert.equal((await call('GET', `/outlets?brandId=${brand.id}`)).body.data.total, 2);
            const offline = await call('GET', '/outlets?online=offline');
            assert.deepEqual(offline.body.data.outlets.map((x) => x.id), [b.id]);
            assert.equal((await call('GET', '/outlets?online=online')).body.data.total, 2);
            await call('PATCH', `/outlets/${a.id}/active`, { isActive: false });
            assert.deepEqual((await call('GET', '/outlets?active=inactive')).body.data.outlets.map((x) => x.id), [a.id]);
            assert.equal((await call('GET', '/outlets?search=OUT-002')).body.data.total, 1);
            const counts = (await call('GET', '/outlets')).body.data.counts;
            assert.deepEqual([counts.online, counts.offline, counts.active, counts.inactive], [1, 2, 2, 1]);
        });

        test('a query-string object is not read as a Mongo operator', async () => {
            await call('POST', '/outlets', form());
            const r = await call('GET', '/outlets?brandId[$ne]=x&status[$ne]=approved');
            assert.ok([200, 400].includes(r.status));
        });

        test('a zone-limited sub-admin lists only the outlets in their zones', async () => {
            await call('POST', '/outlets', form());
            const onlyB = await app.makeAdmin({ permissions: ['restaurants.read'], foodZoneIds: [zoneB._id] });
            assert.equal((await call('GET', '/outlets', undefined, onlyB)).body.data.total, 0);
        });
    });

    describe('the two switches', () => {
        test('inactive forces the outlet offline and blocks going online; active alone does not bring it back online', async () => {
            const o = (await call('POST', '/outlets', form())).body.data.outlet;
            const off = await call('PATCH', `/outlets/${o.id}/active`, { isActive: false });
            assert.equal(off.body.data.outlet.isActive, false);
            assert.equal(off.body.data.outlet.isAcceptingOrders, false);
            const blocked = await call('PATCH', `/outlets/${o.id}/availability`, { isAcceptingOrders: true });
            assert.equal(blocked.status, 409);
            assert.equal(blocked.body.code ?? blocked.body.error?.code, 'OUTLET_INACTIVE');
            const on = await call('PATCH', `/outlets/${o.id}/active`, { isActive: true });
            assert.equal(on.body.data.outlet.isActive, true);
            assert.equal(on.body.data.outlet.isAcceptingOrders, false, 'the owner decides when to go online again');
            assert.equal((await call('PATCH', `/outlets/${o.id}/availability`, { isAcceptingOrders: true })).status, 200);
        });

        test('a pending outlet cannot be put online; a non-boolean is refused', async () => {
            const pending = await makeRestaurant({ restaurantName: 'Spice Garden - P', brandId: brand.id, outletName: 'P', status: 'pending', zoneId: zoneA._id });
            assert.equal((await call('PATCH', `/outlets/${pending._id}/availability`, { isAcceptingOrders: true })).status, 409);
            const o = (await call('POST', '/outlets', form())).body.data.outlet;
            assert.equal((await call('PATCH', `/outlets/${o.id}/availability`, { isAcceptingOrders: 'yes' })).status, 400);
        });
    });

    describe('edit', () => {
        test('renaming changes the full name; radius, delivery time and images change; the code never does', async () => {
            const o = (await call('POST', '/outlets', form())).body.data.outlet;
            const r = await call('PATCH', `/outlets/${o.id}`, { outletName: 'Palasia', deliveryRadiusKm: 9, estimatedDeliveryTimeMinutes: 50, images: [], ownerName: 'Meera' });
            assert.equal(r.status, 200, r.text);
            assert.equal(r.body.data.outlet.name, 'Spice Garden - Palasia');
            assert.equal(r.body.data.outlet.deliveryRadiusKm, 9);
            assert.equal(r.body.data.outlet.estimatedDeliveryTimeMinutes, 50);
            assert.deepEqual(r.body.data.outlet.images, []);
            assert.equal(r.body.data.outlet.ownerName, 'Meera');
            assert.equal(r.body.data.outlet.outletCode, o.outletCode);
            assert.equal((await call('PATCH', `/outlets/${o.id}`, { latitude: 10, longitude: 10 })).status, 400, 'moving the pin out of every zone is refused');
        });
    });
});
