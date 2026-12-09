import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { startTestDb } from './helpers/testDb.js';
import { makeRestaurant, makeItem, oid } from './helpers/foodFactories.js';
import { createApp } from '../apps/api/app.js';
import { modules } from '../src/registry.js';
import { signAccessToken } from '../src/core/auth/token.js';
import { Customer } from '../src/core/customers/customer.model.js';
import { FoodFeeSettings } from '../src/verticals/food/domains/admin/feeSettings.model.js';
import { FoodZone, FoodDeliveryCommissionRule } from '../src/verticals/food/domains/admin/pricingConfig.models.js';
import { FoodAddon } from '../src/verticals/food/domains/menu/addon.model.js';
import { ThirdPartySetting } from '../src/core/settings/thirdParty.model.js';
import { mapSettings } from '../src/core/settings/mapSettings.js';

const box = (a, b, c, d) => [{ latitude: a, longitude: c }, { latitude: a, longitude: d }, { latitude: b, longitude: d }, { latitude: b, longitude: c }];
const point = (lng, lat) => ({ type: 'Point', coordinates: [lng, lat] });

describe('POST /api/v1/food/orders/calculate (real app, real tokens, real rate limiter)', () => {
    let db; let server; let base; let token; let uid; let restaurant; let biryani; let raita;

    before(async () => {
        db = await startTestDb();
        await Customer.init();
        server = http.createServer(createApp({ modules, healthCheck: async () => ({ status: 'UP' }) }));
        await new Promise((r) => server.listen(0, r));
        base = `http://127.0.0.1:${server.address().port}/api/v1/food`;
    }, { timeout: 180000 });
    after(async () => { await new Promise((r) => server?.close(r)); await db?.stop(); });

    beforeEach(async () => {
        await db.clear();
        mapSettings.invalidateCache();
        uid = String((await Customer.create({ phone: '9400000001' }))._id);
        token = signAccessToken({ userId: uid, role: 'USER' });
        const zone = await FoodZone.create({ name: 'Indore', coordinates: box(22.6, 22.85, 75.7, 76.0) });
        restaurant = await makeRestaurant({ location: point(75.86, 22.72), zoneId: zone._id });
        biryani = await makeItem(restaurant._id, { name: 'Chicken Biryani', price: 280 });
        raita = await FoodAddon.create({ restaurantId: restaurant._id, draft: { name: 'Raita', price: 30 }, published: { name: 'Raita', price: 30 }, approvalStatus: 'approved', requestedAt: new Date() });
        await biryani.constructor.updateOne({ _id: biryani._id }, { addonIds: [raita._id] });
        await FoodFeeSettings.create({ platformFee: 10, gstRate: 5, platformFeeGstRate: 18 });
        await FoodDeliveryCommissionRule.create({ name: 'All', minDistance: 0, maxDistance: null, userDeliveryFee: 20, commissionPerKm: 0, basePayout: 15 });
    });

    const calc = async (body, { auth = token, user } = {}) => {
        const headers = { 'content-type': 'application/json' };
        const t = user ? signAccessToken({ userId: user, role: 'USER' }) : auth;
        if (t) headers.authorization = `Bearer ${t}`;
        const res = await fetch(`${base}/orders/calculate`, { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) });
        return { status: res.status, body: await res.json().catch(() => null) };
    };
    const cart = (over = {}) => ({
        restaurantId: String(restaurant._id),
        items: [{ itemId: String(biryani._id), quantity: 1, addonIds: [String(raita._id)] }],
        address: { street: '12 MG Road', city: 'Indore', state: 'MP', location: point(75.9, 22.75) },
        ...over,
    });

    test('a priced cart, in the envelope the apps read', async () => {
        const r = await calc(cart());
        assert.equal(r.status, 200);
        assert.equal(r.body.success, true);
        assert.equal(r.body.message, 'Pricing calculated');
        const { items, pricing } = r.body.data;
        assert.equal(items[0].name, 'Chicken Biryani');
        assert.equal(pricing.subtotal, 310);
        assert.equal(pricing.tax, 15.5);
        assert.equal(pricing.platformFee, 10);
        assert.equal(pricing.deliveryFee, 20);
        assert.equal(pricing.total, 357);
        assert.equal(pricing.serviceability.deliverable, true);
    });

    test('with no Google key configured the distance is an ESTIMATE, recorded as one, and the quote still works', async () => {
        const { pricing } = (await calc(cart())).body.data;
        assert.equal(pricing.deliveryFeeBreakdown.distanceSource, 'straight_line_estimated');
    });

    test('the Google key saved in the admin panel (database) is what is used for the server lookup', async () => {
        await ThirdPartySetting.create({ scope: 'default', map_apis: { google_map_key_for_distance_matrix: 'SERVER-KEY', google_map_key_for_web_apps: 'WEB-KEY' } });
        assert.equal(await mapSettings.getDistanceMatrixApiKey(), 'SERVER-KEY', 'the server key is preferred');
        assert.equal(await mapSettings.getGoogleMapsApiKey(), 'WEB-KEY');
    });

    test('an old client sending name, price, isVeg and add-ons as plain id strings still works, and its numbers are ignored', async () => {
        const r = await calc({
            restaurantId: String(restaurant._id),
            items: [{ itemId: String(biryani._id), name: 'Anything', price: 1, quantity: 1, isVeg: false, addons: [String(raita._id)] }],
            totalAmount: 1,
            address: cart().address,
        });
        assert.equal(r.status, 200);
        assert.equal(r.body.data.pricing.subtotal, 310);
    });

    test('the app sends a saved address id instead of an address', async () => {
        const c = await Customer.create({ phone: '9400000002', addresses: [{ label: 'Home', street: 'Home st', city: 'Indore', state: 'MP', location: point(75.9, 22.75), isDefault: true }] });
        const addrId = String(c.addresses[0]._id);
        const t = signAccessToken({ userId: String(c._id), role: 'USER' });
        const r = await calc({ restaurantId: String(restaurant._id), items: cart().items, deliveryAddressId: addrId }, { auth: t });
        assert.equal(r.status, 200);
        assert.equal(r.body.data.pricing.serviceability.deliverable, true);
        assert.ok(r.body.data.pricing.distanceKm > 0);
    });

    test('a restaurant that is switched off or paused is refused at the price check, so the cart can say so before "Place order"', async () => {
        await restaurant.constructor.updateOne({ _id: restaurant._id }, { isAcceptingOrders: false });
        const off = await calc(cart());
        assert.equal(off.status, 400);
        assert.match(off.body.message, /not accepting orders/i);
        assert.equal(off.body.code, 'RESTAURANT_CLOSED');
        // and switching it back on prices normally again
        await restaurant.constructor.updateOne({ _id: restaurant._id }, { isAcceptingOrders: true });
        assert.equal((await calc(cart())).status, 200);
    });

    describe('who may call', () => {
        test('no token is 401; a non-customer token is 403', async () => {
            assert.equal((await calc(cart(), { auth: null })).status, 401);
            assert.equal((await calc(cart(), { auth: signAccessToken({ userId: 'a1', role: 'ADMIN' }) })).status, 403);
        });
    });

    describe('bad input is a 400 that says what is wrong', () => {
        const bad = async (body, re) => {
            const r = await calc(body);
            assert.equal(r.status, 400, JSON.stringify(body).slice(0, 80));
            assert.match(r.body.message, re);
        };
        test('missing or empty items, no restaurant', async () => {
            await bad({ restaurantId: String(restaurant._id) }, /items/i);
            await bad(cart({ items: [] }), /At least one item/);
            await bad(cart({ items: 'x' }), /items must be a list/);
            await bad({ items: cart().items }, /Restaurant id required/);
        });
        test('a bad quantity: zero, negative, fractional, text', async () => {
            for (const quantity of [0, -1, 1.5, 'x', null]) await bad(cart({ items: [{ itemId: String(biryani._id), quantity }] }), /Quantity|quantity/);
        });
        test('an item with no id', async () => {
            await bad(cart({ items: [{ quantity: 1 }] }), /Item id required/);
        });
        test('too many lines', async () => {
            await bad(cart({ items: Array.from({ length: 51 }, () => ({ itemId: String(biryani._id), quantity: 1 })) }), /at most 50/);
        });
        test('hostile values: an object as the coupon, a text tip, a non-boolean claim', async () => {
            await bad(cart({ couponCode: { $ne: 'x' } }), /couponCode/);
            await bad(cart({ tip: '10' }), /tip/);
            await bad(cart({ claimFreebie: 'yes' }), /claimFreebie/);
        });
        test('malformed JSON, and a body that is not an object', async () => {
            const r = await calc('{"items": ');
            assert.equal(r.status, 400);
            // The strict JSON parser refuses a top-level string; an array gets as far as the validator.
            await bad('"just a string"', /not valid JSON/);
            await bad('[1,2]', /Expected object/);
        });
        test('a restaurant that does not exist, and a dish that is not on its menu, are 400 with the reason', async () => {
            await bad(cart({ restaurantId: String(oid()) }), /Restaurant not found/);
            await bad(cart({ items: [{ itemId: String(oid()), quantity: 1 }] }), /not available at this restaurant/);
        });
    });

    describe('the coupon oracle is rate limited, per customer', () => {
        test('30 pricing calls in 5 minutes are fine; the 31st is a 429, and another customer is unaffected', async () => {
            const rs = [];
            for (let i = 0; i < 31; i += 1) rs.push(await calc({ restaurantId: String(restaurant._id), items: [] }));
            assert.equal(rs.filter((r) => r.status === 400).length, 30, 'the first 30 reached the validator');
            assert.equal(rs[30].status, 429);
            assert.match(rs[30].body.message, /slow down/);
            const other = String((await Customer.create({ phone: '9400000009' }))._id);
            assert.equal((await calc(cart(), { user: other })).status, 200);
        });
    });
});
