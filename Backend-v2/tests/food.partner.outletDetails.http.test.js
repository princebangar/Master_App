import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestDb } from './helpers/testDb.js';
import { startPartnerApp } from './helpers/partnerHarness.js';
import { makeRestaurant } from './helpers/foodFactories.js';
import { signAccessToken } from '../src/core/auth/token.js';
import { FoodRestaurant } from '../src/verticals/food/domains/restaurants/restaurant.model.js';
import { FoodOutlet } from '../src/verticals/food/domains/restaurants/outlet.model.js';
import { FoodZone } from '../src/verticals/food/domains/admin/pricingConfig.models.js';
import { AuthSession } from '../src/core/auth/sessions.js';

const box = (a, b, c, d) => [{ latitude: a, longitude: c }, { latitude: a, longitude: d }, { latitude: b, longitude: d }, { latitude: b, longitude: c }];

describe('restaurant partner: the outlet (own address, zone, hours, food type, delivery) (real app, real replica set)', () => {
    let db; let app; let r; let other; let token; let otherToken; let zone;
    before(async () => {
        db = await startTestDb();
        await Promise.all([FoodRestaurant.init(), FoodOutlet.init(), AuthSession.init(), FoodZone.init()]);
        app = await startPartnerApp();
    }, { timeout: 180000 });
    after(async () => { await app?.close(); await db?.stop(); });
    beforeEach(async () => {
        await db.clear();
        zone = await FoodZone.create({ name: 'Indore', coordinates: box(22.6, 22.85, 75.7, 76.0) });
        r = await makeRestaurant({ restaurantName: 'Spice Garden' });
        other = await makeRestaurant({ restaurantName: 'Somebody Else' });
        token = signAccessToken({ userId: String(r._id), role: 'RESTAURANT' });
        otherToken = signAccessToken({ userId: String(other._id), role: 'RESTAURANT' });
    });
    const O = (t, method, body) => app.call(method, '/food/restaurant/outlet', { auth: t, body });

    const FULL = {
        name: 'Spice Garden Vijay Nagar', description: 'Our flagship kitchen', openingTime: '09:00', closingTime: '23:00',
        openDays: 'Monday,Tuesday,Wednesday,Thursday,Friday,Saturday,Sunday', addressLine1: '12 MG Road', area: 'Vijay Nagar', city: 'Indore', state: 'MP', pincode: '452010',
        latitude: 22.72, longitude: 75.86, isVeg: false, cuisines: 'North Indian,Chinese', estimatedDeliveryTimeMinutes: 35, preparationTimeMinutes: 20,
        deliveryRadiusKm: 6, contactNumber: '9811112222', email: 'Outlet@Example.com', fulfilment: { delivery: true, pickup: true },
    };

    test('a new restaurant has no saved outlet yet: the form opens with its name and the checklist says what is missing', async () => {
        const g = await O(token, 'GET');
        assert.equal(g.status, 200, g.text);
        assert.equal(g.body.data.saved, false);
        assert.equal(g.body.data.outlet.name, 'Spice Garden');
        assert.equal(g.body.data.outlet.isVeg, null, 'veg or non-veg is not decided for a brand-new restaurant');
        assert.equal(await FoodOutlet.countDocuments({ restaurantId: r._id }), 0, 'reading does not create it');
        assert.equal(g.body.data.complete, false);
        assert.ok(g.body.data.missing.includes('Location on the map') && g.body.data.missing.includes('Open days'));
    });

    test('saving the whole outlet finds the zone from the pin, is complete, and projects onto the restaurant record the rest of the platform reads', async () => {
        const s = await O(token, 'PUT', FULL);
        assert.equal(s.status, 200, s.text);
        const o = s.body.data.outlet;
        assert.equal(s.body.data.complete, true, JSON.stringify(s.body.data.missing));
        assert.equal(o.zoneId, String(zone._id)); assert.equal(o.zoneName, 'Indore');
        assert.deepEqual([o.latitude, o.longitude], [22.72, 75.86]);
        assert.equal(o.email, 'outlet@example.com');
        assert.deepEqual(o.fulfilment, { delivery: true, pickup: true });
        assert.deepEqual(o.openDays.length, 7);

        const row = await FoodRestaurant.findById(r._id).lean();
        assert.equal(String(row.zoneId), String(zone._id));
        assert.deepEqual(row.location.coordinates, [75.86, 22.72]);
        assert.equal(row.city, 'Indore'); assert.equal(row.pincode, '452010'); assert.equal(row.addressLine1, '12 MG Road');
        assert.deepEqual(row.cuisines, ['North Indian', 'Chinese']);
        assert.equal(row.openingTime, '09:00'); assert.equal(row.closingTime, '23:00'); assert.equal(row.openDays.length, 7);
        assert.equal(row.pureVegRestaurant, false);
        assert.equal(row.estimatedDeliveryTime, '35 mins');
        assert.equal(row.serviceRadiusKm, 6);
        assert.equal(row.restaurantName, 'Spice Garden', 'the business name is not the outlet name');
        assert.equal(await FoodOutlet.countDocuments({ restaurantId: r._id }), 1);

        const g = await O(token, 'GET');
        assert.equal(g.body.data.outlet.name, 'Spice Garden Vijay Nagar');
    });

    test('a restaurant that already works (address, pin, zone, hours on its own record) is shown as a complete outlet without being told to set one up', async () => {
        await FoodRestaurant.updateOne({ _id: r._id }, { $set: {
            addressLine1: '5 Palasia', city: 'Indore', zoneId: zone._id, location: { type: 'Point', coordinates: [75.88, 22.72] }, openingTime: '10:00', closingTime: '22:00',
            openDays: ['Monday', 'Tuesday'], cuisines: ['Pizza'], pureVegRestaurant: true, estimatedDeliveryTime: '30 mins', primaryContactNumber: '9877777777', serviceRadiusKm: 5,
        } });
        const g = await O(token, 'GET');
        assert.equal(g.body.data.saved, false);
        assert.equal(g.body.data.complete, true, JSON.stringify(g.body.data.missing));
        assert.deepEqual([g.body.data.outlet.isVeg, g.body.data.outlet.estimatedDeliveryTimeMinutes, g.body.data.outlet.deliveryRadiusKm], [true, 30, 5]);
        await FoodRestaurant.updateOne({ _id: r._id }, { $set: { profileImage: 'https://old.example/logo.png', menuImages: ['https://old.example/menu1.jpg'] } });
        const s = await O(token, 'PUT', { description: 'First save', logo: 'https://old.example/logo.png', menuImages: ['https://old.example/menu1.jpg'] });
        assert.equal(s.status, 200, s.text);
        assert.equal(s.body.data.outlet.logo, 'https://old.example/logo.png', 'an older outside link already on record is kept, not refused');
        assert.equal(s.body.data.outlet.city, 'Indore', 'the first save keeps what the restaurant already had');
    });

    test('saves are partial: only what is sent changes, and sending again edits the same single outlet (a live outlet edit waits for the admin)', async () => {
        await O(token, 'PUT', FULL);
        const s = await O(token, 'PUT', { description: 'Now with a patio', isVeg: true });
        assert.equal(s.status, 200, s.text);
        assert.equal(s.body.data.outlet.description, 'Now with a patio', 'the owner sees what they sent');
        assert.equal(s.body.data.outlet.name, 'Spice Garden Vijay Nagar');
        assert.equal(s.body.data.review.status, 'pending');
        assert.deepEqual(s.body.data.review.fields.sort(), ['description', 'isVeg']);
        assert.equal((await FoodRestaurant.findById(r._id).lean()).pureVegRestaurant, false, 'the live restaurant is untouched until the admin approves');
        assert.equal((await FoodOutlet.findOne({ restaurantId: r._id }).lean()).description, 'Our flagship kitchen');
        assert.equal(await FoodOutlet.countDocuments({ restaurantId: r._id }), 1);
        // two taps at once still leave one outlet
        const [a, b] = await Promise.all([O(token, 'PUT', { preparationTimeMinutes: 25 }), O(token, 'PUT', { preparationTimeMinutes: 30 })]);
        assert.ok([a.status, b.status].every((x) => x === 200 || x === 409));
        assert.equal(await FoodOutlet.countDocuments({ restaurantId: r._id }), 1);
    });

    test('the delivery time is part of the checklist: without it the outlet is not complete, and customers would see no time', async () => {
        const { estimatedDeliveryTimeMinutes, ...noTime } = FULL;
        const a = await O(token, 'PUT', noTime);
        assert.equal(a.status, 200, a.text);
        assert.equal(a.body.data.complete, false);
        assert.deepEqual(a.body.data.missing, ['Delivery time']);
        const b = await O(token, 'PUT', { estimatedDeliveryTimeMinutes: 40 });
        assert.equal(b.body.data.complete, true, b.text);
        const live = await FoodRestaurant.findById(r._id).lean();
        assert.equal(live.estimatedDeliveryTime, '40 mins');
        assert.equal(live.estimatedDeliveryTimeMinutes, 40, 'the number customers sort and filter by is kept in step');
    });

    test('a live outlet edit waits for the admin showing ONLY what changed: fields sent back unchanged are not listed', async () => {
        await O(token, 'PUT', FULL);
        // The app sends the whole form back; only the description really differs.
        const s = await O(token, 'PUT', { ...FULL, description: 'Now with a patio', email: 'outlet@example.com', openDays: 'Sunday,Monday,Tuesday,Wednesday,Thursday,Friday,Saturday' });
        assert.equal(s.status, 200, s.text);
        assert.deepEqual(s.body.data.review.fields, ['description']);
        // Nothing really changed at all: no review is opened.
        await FoodRestaurant.updateOne({ _id: r._id }, { $unset: { outletReview: 1 } });
        const none = await O(token, 'PUT', { ...FULL });
        assert.equal(none.status, 200, none.text);
        assert.equal(none.body.data.review, null);
        assert.equal((await FoodRestaurant.findById(r._id).lean()).outletReview, undefined);
    });

    test('a pin outside every zone, a wrong zone for the pin, bad times, radius and contact are refused', async () => {
        assert.equal((await O(token, 'PUT', { ...FULL, latitude: 28.6, longitude: 77.2 })).status, 400, 'outside every zone');
        const far = await FoodZone.create({ name: 'Bhopal', coordinates: box(23.1, 23.3, 77.3, 77.5) });
        assert.equal((await O(token, 'PUT', { ...FULL, zoneId: String(far._id) })).status, 400, 'the pin is not in that zone');
        assert.equal((await O(token, 'PUT', { ...FULL, zoneId: String(zone._id) })).status, 200, 'the zone that contains it is fine');
        for (const bad of [{ openingTime: '9am' }, { openingTime: '10:00', closingTime: '10:00' }, { deliveryRadiusKm: 500 }, { contactNumber: '123' }, { email: 'nope' },
            { latitude: 22.7 }, { name: 'x' }, { estimatedDeliveryTimeMinutes: 0 }, { fulfilment: { delivery: false, pickup: false } }, { openDays: 'Funday' }, {}]) {
            const x = await O(token, 'PUT', bad);
            assert.equal(x.status, 400, JSON.stringify(bad));
        }
    });

    test('images must be ours: an outside link is refused; none of the saves above left a partial outlet', async () => {
        const x = await O(token, 'PUT', { ...FULL, menuImages: ['https://evil.example/x.png'] });
        assert.equal(x.status, 400, x.text);
        assert.equal(await FoodOutlet.countDocuments({ restaurantId: r._id }), 0, 'a refused save writes nothing');
    });

    test('an owner only ever sees and changes their own outlet', async () => {
        await O(token, 'PUT', FULL);
        const theirs = await O(otherToken, 'GET');
        assert.equal(theirs.body.data.saved, false);
        assert.equal(theirs.body.data.outlet.name, 'Somebody Else');
        await O(otherToken, 'PUT', { name: 'Somebody Else Outlet' });
        assert.equal((await O(token, 'GET')).body.data.outlet.name, 'Spice Garden Vijay Nagar');
        assert.equal((await O(otherToken, 'GET')).body.data.outlet.name, 'Somebody Else Outlet');
        assert.equal((await app.call('GET', '/food/restaurant/outlet')).status, 401, 'signed-in only');
    });
});
