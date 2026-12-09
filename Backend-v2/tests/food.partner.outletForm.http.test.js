import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestDb } from './helpers/testDb.js';
import { startPartnerApp } from './helpers/partnerHarness.js';
import { signAccessToken } from '../src/core/auth/token.js';
import { FoodRestaurant } from '../src/verticals/food/domains/restaurants/restaurant.model.js';
import { FoodBrand } from '../src/verticals/food/domains/restaurants/brand.model.js';
import { FoodZone } from '../src/verticals/food/domains/admin/pricingConfig.models.js';
import { AuthSession } from '../src/core/auth/sessions.js';

const OWNER = '9811111111';
const box = (a, b, c, d) => [{ latitude: a, longitude: c }, { latitude: a, longitude: d }, { latitude: b, longitude: d }, { latitude: b, longitude: c }];
const FORM = {
    outletName: 'Palasia', addressLine1: '5 Palasia Square', city: 'Indore', pincode: '452001', latitude: 22.72, longitude: 75.86,
    ownerName: 'Ravi K', ownerEmail: 'manager@example.com', ownerPhone: OWNER, contactNumber: '9822222222',
    mainImage: 'https://cdn.example.com/m.webp', images: ['https://cdn.example.com/1.webp', 'https://cdn.example.com/2.webp'], isVeg: true,
    openingTime: '08:30', closingTime: '22:00', openDays: ['Monday', 'Friday'], deliveryRadiusKm: 5, estimatedDeliveryTimeMinutes: 30,
};

describe('restaurant partner: the outlet form (code, brand, owner, images, radius, inactive) (real app, real replica set)', () => {
    let db; let app; let a; let tokenA;
    before(async () => {
        db = await startTestDb();
        await Promise.all([FoodRestaurant.init(), FoodBrand.init(), AuthSession.init(), FoodZone.init()]);
        app = await startPartnerApp();
    }, { timeout: 180000 });
    after(async () => { await app?.close(); await db?.stop(); });
    beforeEach(async () => {
        await db.clear();
        await FoodZone.create({ name: 'Indore', coordinates: box(22.6, 22.85, 75.7, 76.0) });
        a = await FoodRestaurant.create({ restaurantName: 'Spice Garden', ownerName: 'Ravi', ownerPhone: OWNER, status: 'approved', panNumber: 'ABCDE1234F' });
        tokenA = signAccessToken({ userId: String(a._id), role: 'RESTAURANT' });
    });
    const R = (method, path, body, token = tokenA) => app.call(method, `/food/restaurant${path}`, { auth: token, body });

    test('the first extra outlet makes the restaurant a brand; both outlets get codes; the new one carries every form field and waits for approval', async () => {
        const r = await R('POST', '/outlets', FORM);
        assert.equal(r.status, 201, r.text);
        const brand = await FoodBrand.findOne({ name: 'Spice Garden' }).lean();
        assert.ok(brand, 'a brand was made from the restaurant');
        const first = await FoodRestaurant.findById(a._id).lean();
        const fresh = await FoodRestaurant.findById(r.body.data.created).lean();
        assert.deepEqual([first.outletCode, fresh.outletCode], ['OUT-001', 'OUT-002']);
        assert.equal(String(first.brandId), String(brand._id));
        assert.equal(String(fresh.brandId), String(brand._id));
        assert.equal(fresh.status, 'pending');
        assert.equal(fresh.isActive, true);
        assert.deepEqual([fresh.ownerName, fresh.ownerEmail, fresh.primaryContactNumber], ['Ravi K', 'manager@example.com', '9822222222']);
        assert.deepEqual([fresh.coverImage, fresh.galleryImages.length, fresh.pureVegRestaurant], ['https://cdn.example.com/m.webp', 2, true]);
        assert.deepEqual([fresh.openingTime, fresh.closingTime, fresh.openDays], ['08:30', '22:00', ['Monday', 'Friday']]);
        assert.deepEqual([fresh.serviceRadiusKm, fresh.estimatedDeliveryTimeMinutes, fresh.panNumber], [5, 30, 'ABCDE1234F']);
        const listed = r.body.data.outlets.find((o) => o.id === r.body.data.created);
        assert.deepEqual([listed.outletCode, listed.isActive], ['OUT-002', true]);
    });

    test('the owner phone is the login number: another number is refused and nothing is saved; the name and email may differ', async () => {
        const r = await R('POST', '/outlets', { ...FORM, ownerPhone: '9833333333' });
        assert.equal(r.status, 400);
        assert.equal(r.body.code ?? r.body.error?.code, 'OWNER_PHONE_LOCKED');
        assert.equal(await FoodRestaurant.countDocuments({ ownerPhone: OWNER }), 1);
        assert.equal(await FoodBrand.countDocuments({}), 0, 'a refused form leaves no brand behind');
    });

    test('a double-tap makes one outlet, one brand and distinct codes', async () => {
        const [x, y] = await Promise.all([R('POST', '/outlets', FORM), R('POST', '/outlets', FORM)]);
        assert.deepEqual([x.status, y.status].sort(), [201, 409]);
        assert.equal(await FoodRestaurant.countDocuments({ ownerPhone: OWNER, deletedAt: null }), 2);
        assert.equal(await FoodBrand.countDocuments({}), 1);
        const codes = (await FoodRestaurant.find({ ownerPhone: OWNER }).lean()).map((o) => o.outletCode);
        assert.equal(new Set(codes).size, codes.length);
    });

    test('a bad pincode or a radius of zero is refused (the app form itself requires the open days)', async () => {
        assert.equal((await R('POST', '/outlets', { ...FORM, pincode: 'abc' })).status, 400);
        assert.equal((await R('POST', '/outlets', { ...FORM, deliveryRadiusKm: 0 })).status, 400);
    });

    test('an outlet the admin made inactive cannot be put online by the owner, from the list or from its own screen', async () => {
        const live = await FoodRestaurant.create({ restaurantName: 'Spice Garden - Rau', outletName: 'Rau', ownerName: 'Ravi', ownerPhone: OWNER, status: 'approved', isActive: false, isAcceptingOrders: false });
        const fromList = await R('PATCH', `/outlets/${live._id}/accepting`, { isAcceptingOrders: true });
        assert.equal(fromList.status, 409);
        assert.equal(fromList.body.code ?? fromList.body.error?.code, 'OUTLET_INACTIVE');
        const sw = await R('POST', '/outlets/switch', { restaurantId: String(live._id) });
        const ownToken = sw.body.data.accessToken;
        const own = await R('PATCH', '/availability', { isAcceptingOrders: true }, ownToken);
        assert.equal(own.status, 409);
        assert.equal((await R('PATCH', '/availability', { isAcceptingOrders: false }, ownToken)).status, 200, 'going offline is always allowed');
    });
});
