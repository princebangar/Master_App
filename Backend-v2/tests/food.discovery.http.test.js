import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { startTestDb } from './helpers/testDb.js';
import { makeRestaurant, makeItem } from './helpers/foodFactories.js';
import { createApp } from '../apps/api/app.js';
import { modules } from '../src/registry.js';
import { FoodZone } from '../src/verticals/food/domains/admin/pricingConfig.models.js';
import { createPublicRestaurants } from '../src/verticals/food/domains/restaurants/publicRestaurants.service.js';

const box = (a, b, c, d) => [{ latitude: a, longitude: c }, { latitude: a, longitude: d }, { latitude: b, longitude: d }, { latitude: b, longitude: c }];
const point = (lng, lat) => ({ type: 'Point', coordinates: [lng, lat] });
// 2026-11-02 is a Monday. India is UTC+5:30.
const ist = (hhmm, day = 2) => new Date(`2026-11-${String(day).padStart(2, '0')}T${hhmm}:00+05:30`);
const IN_A = { lat: 22.72, lng: 75.86 }; // a customer in zone A (Indore)
const IN_B = { lat: 28.6, lng: 77.2 }; //   a customer in zone B (Delhi)
const NOWHERE = { lat: 12.9, lng: 77.6 }; // inside no zone

describe('food discovery: zones, hours, dish windows, veg and search (real database, real rules)', () => {
    let db; let zoneA; let zoneB; let clock = ist('13:00');
    const svc = () => createPublicRestaurants({ now: () => clock });

    before(async () => { db = await startTestDb(); }, { timeout: 180000 });
    after(async () => { await db?.stop(); });

    beforeEach(async () => {
        await db.clear();
        clock = ist('13:00');
        zoneA = await FoodZone.create({ name: 'Indore', coordinates: box(22.5, 22.95, 75.6, 76.1) });
        zoneB = await FoodZone.create({ name: 'Delhi', coordinates: box(28.4, 28.9, 76.9, 77.5) });
    });

    const rest = (over = {}) => makeRestaurant({ zoneId: zoneA._id, location: point(75.86, 22.72), ...over });
    const names = (r) => r.restaurants.map((x) => x.name);

    describe('zone and delivery coverage', () => {
        test('a customer in zone A sees only zone A; after changing the address to zone B they see only zone B', async () => {
            await rest({ restaurantName: 'Indore Kitchen' });
            await rest({ restaurantName: 'Delhi Kitchen', zoneId: zoneB._id, location: point(77.2, 28.6) });
            assert.deepEqual(names(await svc().list(IN_A)), ['Indore Kitchen']);
            assert.deepEqual(names(await svc().list(IN_B)), ['Delhi Kitchen']);
        });

        test('a point outside every zone gets an empty list and a clear message, never "all restaurants"', async () => {
            await rest({ restaurantName: 'Indore Kitchen' });
            const r = await svc().list(NOWHERE);
            assert.equal(r.serviceable, false);
            assert.deepEqual(r.restaurants, []);
            assert.match(r.message, /don't deliver/i);
        });

        test('no point yet (a guest): nothing is filtered; no zones drawn at all: nothing is filtered either', async () => {
            await rest({ restaurantName: 'Indore Kitchen' });
            await rest({ restaurantName: 'Delhi Kitchen', zoneId: zoneB._id, location: point(77.2, 28.6) });
            assert.equal((await svc().list({})).restaurants.length, 2);
            await FoodZone.deleteMany({});
            assert.equal((await svc().list(IN_A)).restaurants.length, 2);
        });

        test("a restaurant's own delivery radius excludes a customer who is farther than it", async () => {
            await rest({ restaurantName: 'Near', location: point(75.86, 22.73) });
            await rest({ restaurantName: 'Small radius far away', location: point(75.95, 22.8), serviceRadiusKm: 2 });
            await rest({ restaurantName: 'Big radius far away', location: point(75.95, 22.8), serviceRadiusKm: 20 });
            assert.deepEqual(names(await svc().list(IN_A)).sort(), ['Big radius far away', 'Near']);
        });

        test('nearest first among open restaurants, with the distance', async () => {
            await rest({ restaurantName: 'Far', location: point(75.95, 22.8) });
            await rest({ restaurantName: 'Close', location: point(75.861, 22.721) });
            await rest({ restaurantName: 'Middle', location: point(75.9, 22.75) });
            const r = await svc().list(IN_A);
            assert.deepEqual(names(r), ['Close', 'Middle', 'Far']);
            assert.ok(r.restaurants[0].distanceKm < r.restaurants[1].distanceKm);
        });
    });

    describe('restaurant list pages', () => {
        test('pages of 15 do not repeat, say whether more is coming, and the cuisines cover every page', async () => {
            for (let i = 0; i < 17; i += 1) {
                await rest({ restaurantName: `R${String(i).padStart(2, '0')}`, location: point(75.86 + i * 0.001, 22.72), cuisines: [i === 16 ? 'Zebra' : 'Pizza'] });
            }
            const p1 = await svc().list({ ...IN_A, page: 1, limit: 15 });
            const p2 = await svc().list({ ...IN_A, page: 2, limit: 15 });
            assert.equal(p1.restaurants.length, 15);
            assert.equal(p2.restaurants.length, 2);
            assert.equal(p1.pagination.pages, 2);
            assert.equal(new Set([...names(p1), ...names(p2)]).size, 17);
            assert.deepEqual(p1.cuisines.map((c) => c.name), ['Pizza', 'Zebra']); // Zebra is only on page 2 but is in page 1's cuisines
        });
    });

    describe('opening hours and temporary closures', () => {
        test('closed ones are flagged closed and listed after the open ones; ?open=true leaves them out', async () => {
            await rest({ restaurantName: 'Closed by hours', openingTime: '18:00', closingTime: '23:00', openDays: [] });
            await rest({ restaurantName: 'Open now', openingTime: '09:00', closingTime: '23:00', openDays: [] });
            const all = await svc().list(IN_A);
            assert.deepEqual(names(all), ['Open now', 'Closed by hours']);
            assert.equal(all.restaurants[1].isOpen, false);
            assert.equal(all.restaurants[1].closedForHours, true);
            assert.deepEqual(names(await svc().list({ ...IN_A, open: 'true' })), ['Open now']);
        });

        test('two slots: open at lunch and at dinner, closed in the gap between them', async () => {
            const slots = { outletTimings: Object.fromEntries(['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map((d) => [d, { isOpen: true, slots: [{ openingTime: '09:00', closingTime: '14:00' }, { openingTime: '18:00', closingTime: '23:00' }] }])) };
            await rest({ restaurantName: 'Split shift', ...slots });
            clock = ist('13:00'); assert.equal((await svc().list(IN_A)).restaurants[0].isOpen, true);
            clock = ist('16:00'); assert.equal((await svc().list(IN_A)).restaurants[0].isOpen, false);
            clock = ist('19:30'); assert.equal((await svc().list(IN_A)).restaurants[0].isOpen, true);
        });

        test('a holiday closes one date; a manual switch-off and a timed pause also close it', async () => {
            await rest({ restaurantName: 'Holiday', holidays: [{ date: '2026-11-02', reason: 'Diwali' }] });
            await rest({ restaurantName: 'Switched off', isAcceptingOrders: false });
            await rest({ restaurantName: 'On a break', pausedUntil: new Date(clock.getTime() + 30 * 60000) });
            await rest({ restaurantName: 'Fine' });
            const r = await svc().list(IN_A);
            assert.deepEqual(r.restaurants.filter((x) => x.isOpen).map((x) => x.name), ['Fine']);
            assert.equal(r.restaurants.find((x) => x.name === 'On a break').isPaused, true);
            clock = ist('13:00', 3); // the next day the holiday is over
            assert.equal((await svc().list(IN_A)).restaurants.find((x) => x.name === 'Holiday').isOpen, true);
        });

        test("overnight hours: open at 01:00 on the night that started yesterday; and the restaurant's own time zone is used", async () => {
            await rest({ restaurantName: 'Late night', openingTime: '22:00', closingTime: '02:00', openDays: [] });
            clock = ist('01:00'); assert.equal((await svc().list(IN_A)).restaurants[0].isOpen, true);
            clock = ist('03:00'); assert.equal((await svc().list(IN_A)).restaurants[0].isOpen, false);
            await db.clear();
            zoneA = await FoodZone.create({ name: 'Indore', coordinates: box(22.5, 22.95, 75.6, 76.1) });
            await rest({ restaurantName: 'Dubai clock', openingTime: '09:00', closingTime: '23:00', openDays: [], timezone: 'Asia/Dubai' });
            clock = ist('02:00'); // 00:30 in Dubai: closed there, even though 02:00 IST is also before 09:00 here
            assert.equal((await svc().list({})).restaurants[0].isOpen, false);
            clock = ist('12:00'); // 10:30 in Dubai
            assert.equal((await svc().list({})).restaurants[0].isOpen, true);
        });
    });

    describe('dish availability: windows, stock, diet', () => {
        let r;
        beforeEach(async () => {
            r = await rest({ restaurantName: 'Kitchen' });
            await makeItem(r._id, { name: 'Poha', foodType: 'Veg', categoryName: 'Breakfast', mealTimes: ['breakfast'] });
            await makeItem(r._id, { name: 'Thali', foodType: 'Veg', categoryName: 'Lunch', mealTimes: ['lunch'] });
            await makeItem(r._id, { name: 'Butter Chicken', foodType: 'Non-Veg', categoryName: 'Dinner', mealTimes: ['dinner'] });
            await makeItem(r._id, { name: 'Chicken Biryani', foodType: 'Non-Veg', categoryName: 'Rice' });
            await makeItem(r._id, { name: 'Sold Out Paneer', foodType: 'Veg', categoryName: 'Mains', isAvailable: false });
        });
        const feed = async (extra = {}) => (await svc().publicFoods({ ...IN_A, activeOnly: 'true', ...extra })).foods.map((f) => f.name).sort();

        test('at 1 PM only lunch and all-day dishes are shown; breakfast and dinner dishes and sold-out ones are not', async () => {
            assert.deepEqual(await feed(), ['Chicken Biryani', 'Thali']);
        });
        test('breakfast items appear in the morning and are gone by the afternoon; dinner items appear at night', async () => {
            clock = ist('08:00'); assert.deepEqual(await feed(), ['Chicken Biryani', 'Poha']);
            clock = ist('12:30'); assert.ok(!(await feed()).includes('Poha'));
            clock = ist('20:00'); assert.deepEqual(await feed(), ['Butter Chicken', 'Chicken Biryani']);
        });
        test('the full feed still SENDS unavailable dishes, flagged, so a menu can grey them out', async () => {
            const all = (await svc().publicFoods(IN_A)).foods;
            assert.equal(all.find((f) => f.name === 'Poha').isAvailableNow, false);
            assert.equal(all.find((f) => f.name === 'Sold Out Paneer').isAvailable, false);
        });
        test('Veg shows only Veg dishes, Non-Veg only Non-Veg, All both: and every dish keeps its own classification', async () => {
            assert.deepEqual(await feed({ diet: 'veg' }), ['Thali']);
            assert.deepEqual(await feed({ diet: 'nonveg' }), ['Chicken Biryani']);
            assert.deepEqual(await feed({ diet: 'Non-Veg' }), ['Chicken Biryani']);
            const all = (await svc().publicFoods({ ...IN_A, activeOnly: 'true' })).foods;
            assert.equal(all.find((f) => f.name === 'Thali').foodType, 'Veg');
            assert.equal(all.find((f) => f.name === 'Chicken Biryani').foodType, 'Non-Veg');
        });
        test('the dishes of a closed restaurant are not in the live feed (hours, not just the shop switch)', async () => {
            await r.constructor.updateOne({ _id: r._id }, { openingTime: '18:00', closingTime: '23:00', openDays: [] });
            assert.deepEqual(await feed(), []);
            assert.ok((await svc().publicFoods(IN_A)).foods.every((f) => f.restaurantIsOpen === false));
        });
        test("the dishes of a restaurant in another zone are not in the feed", async () => {
            await rest({ restaurantName: 'Delhi Kitchen', zoneId: zoneB._id, location: point(77.2, 28.6) }).then((d) => makeItem(d._id, { name: 'Delhi Only', foodType: 'Veg' }));
            assert.ok(!(await feed()).includes('Delhi Only'));
            assert.deepEqual((await svc().publicFoods({ ...IN_B, activeOnly: 'true' })).foods.map((f) => f.name), ['Delhi Only']);
        });
    });

    describe('search', () => {
        beforeEach(async () => {
            const a = await rest({ restaurantName: 'Spice Route Kitchen', cuisines: ['North Indian'] });
            const b = await rest({ restaurantName: 'Biryani Blues', cuisines: ['Biryani', 'Mughlai'], location: point(75.9, 22.75) });
            const far = await rest({ restaurantName: 'Delhi Biryani', zoneId: zoneB._id, location: point(77.2, 28.6) });
            await makeItem(a._id, { name: 'Paneer Tikka', foodType: 'Veg', categoryName: 'Starters' });
            await makeItem(a._id, { name: 'Chicken Tikka', foodType: 'Non-Veg', categoryName: 'Starters' });
            await makeItem(b._id, { name: 'Chicken Dum Biryani', foodType: 'Non-Veg', categoryName: 'Biryani' });
            await makeItem(b._id, { name: 'Veg Biryani', foodType: 'Veg', categoryName: 'Biryani' });
            await makeItem(b._id, { name: 'Breakfast Biryani', foodType: 'Non-Veg', categoryName: 'Biryani', mealTimes: ['breakfast'] });
            await makeItem(far._id, { name: 'Delhi Chicken Biryani', foodType: 'Non-Veg' });
        });
        const dishes = (r) => r.restaurants.filter((x) => x.matchType === 'food').map((x) => x.dishName).sort();
        const places = (r) => r.restaurants.filter((x) => x.matchType === 'restaurant').map((x) => x.name).sort();

        test('finds dishes, restaurants and categories, with partial words, any case, any word order', async () => {
            assert.deepEqual(dishes(await svc().search({ ...IN_A, q: 'tikka' })), ['Chicken Tikka', 'Paneer Tikka']);
            assert.deepEqual(dishes(await svc().search({ ...IN_A, q: 'PANE' })), ['Paneer Tikka']);
            assert.deepEqual(dishes(await svc().search({ ...IN_A, q: 'biryani chicken' })), ['Chicken Dum Biryani']);
            assert.deepEqual(places(await svc().search({ ...IN_A, q: 'spice route' })), ['Spice Route Kitchen']);
            assert.deepEqual(places(await svc().search({ ...IN_A, q: 'mughlai' })), ['Biryani Blues'], 'by cuisine');
            assert.deepEqual(dishes(await svc().search({ ...IN_A, q: 'starters' })), ['Chicken Tikka', 'Paneer Tikka'], 'by dish category');
        });
        test('empty or blank text is an empty result, not everything', async () => {
            assert.deepEqual((await svc().search({ ...IN_A, q: '   ' })).restaurants, []);
            assert.deepEqual((await svc().search({ ...IN_A })).restaurants, []);
        });
        test('respects the zone: a Delhi dish is not found from Indore, and is found from Delhi', async () => {
            assert.ok(!dishes(await svc().search({ ...IN_A, q: 'delhi' })).length);
            assert.deepEqual(dishes(await svc().search({ ...IN_B, q: 'chicken' })), ['Delhi Chicken Biryani']);
            assert.equal((await svc().search({ ...NOWHERE, q: 'biryani' })).serviceable, false);
        });
        test('respects the diet filter', async () => {
            assert.deepEqual(dishes(await svc().search({ ...IN_A, q: 'biryani', diet: 'veg' })), ['Veg Biryani']);
            assert.deepEqual(dishes(await svc().search({ ...IN_A, q: 'tikka', diet: 'nonveg' })), ['Chicken Tikka']);
        });
        test('respects dish timings and restaurant hours: a breakfast dish is not found at 1 PM, a closed restaurant has no dishes', async () => {
            assert.ok(!dishes(await svc().search({ ...IN_A, q: 'biryani' })).includes('Breakfast Biryani'));
            clock = ist('08:00');
            assert.ok(dishes(await svc().search({ ...IN_A, q: 'biryani' })).includes('Breakfast Biryani'));
            const { FoodRestaurant } = await import('../src/verticals/food/domains/restaurants/restaurant.model.js');
            await FoodRestaurant.updateOne({ restaurantName: 'Biryani Blues' }, { openingTime: '18:00', closingTime: '23:00', openDays: [] });
            const closed = await svc().search({ ...IN_A, q: 'biryani' });
            assert.deepEqual(dishes(closed), []);
            assert.equal(closed.restaurants.find((x) => x.name === 'Biryani Blues').isOpen, false, 'the closed restaurant is still listed, flagged closed');
        });
        test('pages: hasMore says whether to load more, and pages do not repeat', async () => {
            const p1 = await svc().search({ ...IN_A, q: 'i', limit: 3, page: 1 });
            const p2 = await svc().search({ ...IN_A, q: 'i', limit: 3, page: 2 });
            assert.equal(p1.restaurants.length, 3);
            assert.equal(p1.pagination.hasMore, true);
            const key = (x) => `${x.matchType}:${x.dishId || x.id}`;
            assert.equal(new Set([...p1.restaurants, ...p2.restaurants].map(key)).size, p1.restaurants.length + p2.restaurants.length);
            const last = await svc().search({ ...IN_A, q: 'i', limit: 50 });
            assert.equal(last.pagination.hasMore, false);
        });
    });

    describe('the public API keeps its envelope', () => {
        test('GET /food/restaurant/restaurants and /food/search/unified answer {success, message, data}', async () => {
            await rest({ restaurantName: 'Indore Kitchen' });
            const server = http.createServer(createApp({ modules, healthCheck: async () => ({ status: 'UP' }) }));
            await new Promise((res) => server.listen(0, res));
            const base = `http://127.0.0.1:${server.address().port}/api/v1/food`;
            try {
                const a = await (await fetch(`${base}/restaurant/restaurants?lat=${IN_A.lat}&lng=${IN_A.lng}`)).json();
                assert.equal(a.success, true);
                assert.equal(a.data.restaurants[0].name, 'Indore Kitchen');
                assert.equal(a.data.serviceable, true);
                const b = await (await fetch(`${base}/search/unified?q=indore&lat=${IN_A.lat}&lng=${IN_A.lng}`)).json();
                assert.equal(b.success, true);
                assert.equal(b.data.restaurants[0].matchType, 'restaurant');
                const c = await (await fetch(`${base}/restaurant/restaurants?lat=${NOWHERE.lat}&lng=${NOWHERE.lng}`)).json();
                assert.equal(c.data.serviceable, false);
            } finally {
                await new Promise((res) => server.close(res));
            }
        });
    });
});
