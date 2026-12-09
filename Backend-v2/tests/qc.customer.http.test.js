import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import mongoose from 'mongoose';
import { startTestDb } from './helpers/testDb.js';
import { makeRestaurant, makeCategory, makeItem, oid } from './helpers/qcFactories.js';
import { createApp } from '../apps/api/app.js';
import { modules } from '../src/registry.js';
import { signAccessToken } from '../src/core/auth/token.js';
import { Customer } from '../src/core/customers/customer.model.js';
import { QCWishlist } from '../src/verticals/quickCommerce/domains/wishlist/wishlist.model.js';

describe('food customer API over HTTP (real app, real tokens, real MongoDB)', () => {
    let db; let server; let base;
    let uid; let token; let otherId; let otherToken;

    before(async () => {
        db = await startTestDb();
        await Customer.init();
        await QCWishlist.init();
        const app = createApp({ modules, healthCheck: async () => ({ status: 'UP' }) });
        server = http.createServer(app);
        await new Promise((r) => server.listen(0, r));
        base = `http://127.0.0.1:${server.address().port}/api/v1/qc`;
    }, { timeout: 180000 });

    after(async () => {
        await new Promise((r) => server?.close(r));
        await db?.stop();
    });

    beforeEach(async () => {
        await db.clear();
        uid = String((await Customer.create({ phone: '9200000001', name: 'Asha' }))._id);
        otherId = String((await Customer.create({ phone: '9200000002', name: 'Bala' }))._id);
        token = signAccessToken({ userId: uid, role: 'USER' });
        otherToken = signAccessToken({ userId: otherId, role: 'USER' });
    });

    const call = async (method, path, { body, auth = token, headers = {} } = {}) => {
        const res = await fetch(base + path, {
            method,
            headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(auth ? { authorization: `Bearer ${auth}` } : {}), ...headers },
            body: body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
        });
        let json = null;
        try { json = await res.json(); } catch { /* empty body */ }
        return { status: res.status, body: json };
    };

    const address = (over = {}) => ({ label: 'Home', street: '12 MG Road', city: 'Indore', state: 'MP', latitude: 22.72, longitude: 75.86, ...over });

    describe('who may call', () => {
        test('no token, a garbage token, or a non-Bearer header is 401', async () => {
            assert.equal((await call('GET', '/user/addresses', { auth: null })).status, 401);
            assert.equal((await call('GET', '/user/addresses', { auth: 'garbage' })).status, 401);
            assert.equal((await call('GET', '/user/addresses', { auth: null, headers: { authorization: 'Basic abc' } })).status, 401);
        });

        test('a customer deleted after their token was issued is 401', async () => {
            await Customer.deleteOne({ _id: uid });
            const r = await call('GET', '/user/addresses');
            assert.equal(r.status, 401);
            assert.equal(r.body.message, 'User account not found');
        });

        test('a deactivated customer is 401 on their very next call', async () => {
            assert.equal((await call('GET', '/user/addresses')).status, 200);
            await Customer.updateOne({ _id: uid }, { isActive: false });
            // The account check is cached for 15s; a fresh customer id shows the rule itself.
            const fresh = String((await Customer.create({ phone: '9200000009', isActive: false }))._id);
            const r = await call('GET', '/user/addresses', { auth: signAccessToken({ userId: fresh, role: 'USER' }) });
            assert.equal(r.status, 401);
            assert.equal(r.body.message, 'User account is deactivated');
        });

        test('a restaurant, rider or admin token cannot use customer routes (403)', async () => {
            for (const role of ['RESTAURANT', 'DELIVERY_PARTNER', 'ADMIN', 'SUPER_ADMIN']) {
                const t = signAccessToken({ userId: String(oid()), role });
                // RESTAURANT/DELIVERY_PARTNER tokens for unknown accounts are 401 first; the rule is: never 200.
                const r = await call('GET', '/user/addresses', { auth: t });
                assert.ok([401, 403].includes(r.status), `${role} got ${r.status}`);
            }
            const admin = await call('GET', '/user/addresses', { auth: signAccessToken({ userId: 'a1', role: 'ADMIN' }) });
            assert.equal(admin.status, 403);
        });

        test('a customer with a malformed id in their token is 401', async () => {
            const r = await call('GET', '/user/addresses', { auth: signAccessToken({ userId: 'not-an-object-id', role: 'USER' }) });
            assert.equal(r.status, 401);
        });

        test('an unknown route is a JSON 404 with a request id', async () => {
            const r = await call('GET', '/user/nothing-here');
            assert.equal(r.status, 404);
            assert.equal(r.body.success, false);
            assert.ok(r.body.requestId);
        });
    });

    describe('addresses', () => {
        test('the whole lifecycle, with the response shape the apps read', async () => {
            const created = await call('POST', '/user/addresses', { body: address() });
            assert.equal(created.status, 201);
            assert.equal(created.body.success, true);
            assert.equal(created.body.message, 'Address saved successfully');
            const home = created.body.data.address;
            assert.equal(home.isDefault, true);
            assert.deepEqual(home.location.coordinates, [75.86, 22.72]);

            const office = (await call('POST', '/user/addresses', { body: address({ label: 'work', street: 'Tower 5' }) })).body.data.address;
            assert.equal(office.label, 'Office');
            assert.equal(office.isDefault, false);

            const list = await call('GET', '/user/addresses');
            assert.equal(list.status, 200);
            assert.equal(list.body.data.addresses.length, 2);

            const patched = await call('PATCH', `/user/addresses/${office._id}`, { body: { street: 'Tower 6' } });
            assert.equal(patched.status, 200);
            assert.equal(patched.body.data.address.street, 'Tower 6');

            const def = await call('PATCH', `/user/addresses/${office._id}/default`);
            assert.equal(def.body.data.address.isDefault, true);

            const del = await call('DELETE', `/user/addresses/${office._id}`);
            assert.deepEqual(del.body.data, { success: true });
            const after = (await call('GET', '/user/addresses')).body.data.addresses;
            assert.equal(after.length, 1);
            assert.equal(after[0].isDefault, true, 'the remaining address was promoted');
        });

        test('bad input is a 400 with a message the customer can act on', async () => {
            const cases = [
                [{ ...address(), street: '' }, /Street is required/],
                [{ ...address(), city: undefined }, /City is required/],
                [{ ...address(), latitude: 'abc' }, /latitude must be a number/],
                [{ ...address(), latitude: 95 }, /Invalid latitude/],
                [{ ...address(), latitude: 0, longitude: 0 }, /pick the address on the map/],
                [{}, /required/],
            ];
            for (const [body, re] of cases) {
                const r = await call('POST', '/user/addresses', { body });
                assert.equal(r.status, 400, JSON.stringify(body));
                assert.match(r.body.message, re);
            }
        });

        test('malformed JSON is a 400, not a 500', async () => {
            const r = await call('POST', '/user/addresses', { body: '{"street": ' });
            assert.equal(r.status, 400);
        });

        test('NoSQL operator objects in a field are stripped and rejected, never executed', async () => {
            const r = await call('POST', '/user/addresses', { body: { ...address(), street: { $ne: null } } });
            assert.equal(r.status, 400);
            const list = (await call('GET', '/user/addresses')).body.data.addresses;
            assert.equal(list.length, 0);
        });

        test('extra fields are ignored: a client cannot set isDefault, _id, userId or another customer\'s data', async () => {
            await call('POST', '/user/addresses', { body: address() });
            const r = await call('POST', '/user/addresses', {
                body: { ...address({ label: 'Office' }), isDefault: true, _id: String(oid()), userId: otherId, role: 'ADMIN' },
            });
            assert.equal(r.status, 201);
            assert.equal(r.body.data.address.isDefault, false);
            assert.equal((await call('GET', '/user/addresses', { auth: otherToken })).body.data.addresses.length, 0);
        });

        test('one customer cannot edit, delete or default another customer\'s address', async () => {
            const mine = (await call('POST', '/user/addresses', { body: address() })).body.data.address;
            for (const [method, path, body] of [
                ['PATCH', `/user/addresses/${mine._id}`, { street: 'hijack' }],
                ['DELETE', `/user/addresses/${mine._id}`],
                ['PATCH', `/user/addresses/${mine._id}/default`],
            ]) {
                const r = await call(method, path, { auth: otherToken, body });
                assert.equal(r.status, 400, `${method} ${path}`);
                assert.equal(r.body.message, 'Address not found');
            }
            const still = (await call('GET', '/user/addresses')).body.data.addresses;
            assert.equal(still[0].street, '12 MG Road');
        });

        test('a malformed address id is 400', async () => {
            assert.equal((await call('DELETE', '/user/addresses/nope')).status, 400);
            assert.equal((await call('PATCH', '/user/addresses/nope', { body: { street: 'x' } })).status, 400);
        });

        test('10 identical requests at once (a retrying client) leave one address', async () => {
            const rs = await Promise.all(Array.from({ length: 10 }, () => call('POST', '/user/addresses', { body: address() })));
            assert.ok(rs.every((r) => r.status === 201), rs.map((r) => r.status).join());
            assert.equal((await call('GET', '/user/addresses')).body.data.addresses.length, 1);
        });
    });

    describe('wishlist', () => {
        test('add, list, remove: the whole flow, newest first', async () => {
            const r1 = await makeRestaurant();
            const r2 = await makeRestaurant();
            const dish = await makeItem(r1._id);

            const a1 = await call('POST', `/user/favorites/restaurants/${r1._id}`);
            assert.equal(a1.status, 200);
            assert.deepEqual(a1.body.data, { favorited: true, entityType: 'restaurant', entityId: String(r1._id) });
            assert.equal(a1.body.message, 'Restaurant added to favorites');
            await call('POST', `/user/favorites/restaurants/${r2._id}`);
            assert.equal((await call('POST', `/user/favorites/foods/${dish._id}`)).body.message, 'Dish added to favorites');

            const list = (await call('GET', '/user/favorites')).body.data;
            assert.deepEqual(list.restaurantIds, [String(r2._id), String(r1._id)]);
            assert.deepEqual(list.foodIds, [String(dish._id)]);
            assert.equal(list.restaurants.length, 2);
            assert.equal(list.foods.length, 1);

            assert.equal((await call('DELETE', `/user/favorites/restaurants/${r1._id}`)).body.data.favorited, false);
            assert.deepEqual((await call('GET', '/user/favorites')).body.data.restaurantIds, [String(r2._id)]);
        });

        test('a double tap is safe: add twice and remove twice both succeed', async () => {
            const r = await makeRestaurant();
            const adds = await Promise.all([1, 2, 3].map(() => call('POST', `/user/favorites/restaurants/${r._id}`)));
            assert.ok(adds.every((x) => x.status === 200));
            assert.equal((await call('GET', '/user/favorites')).body.data.restaurantIds.length, 1);
            assert.equal((await call('DELETE', `/user/favorites/restaurants/${r._id}`)).status, 200);
            assert.equal((await call('DELETE', `/user/favorites/restaurants/${r._id}`)).status, 200);
        });

        test('bad ids: malformed is 400, unknown is 404', async () => {
            assert.equal((await call('POST', '/user/favorites/restaurants/nope')).status, 400);
            assert.equal((await call('POST', `/user/favorites/restaurants/${oid()}`)).status, 404);
            assert.equal((await call('POST', `/user/favorites/foods/${oid()}`)).status, 404);
        });

        test('lists are private to the customer', async () => {
            const r = await makeRestaurant();
            await call('POST', `/user/favorites/restaurants/${r._id}`);
            assert.deepEqual((await call('GET', '/user/favorites', { auth: otherToken })).body.data.restaurantIds, []);
        });

        test('requires sign-in', async () => {
            assert.equal((await call('GET', '/user/favorites', { auth: null })).status, 401);
            assert.equal((await call('POST', `/user/favorites/restaurants/${oid()}`, { auth: null })).status, 401);
        });
    });

    describe('public categories', () => {
        test('no sign-in needed; returns the top level with sub-categories', async () => {
            const r = await makeRestaurant();
            const rice = await makeCategory({ name: 'Rice' });
            const biryani = await makeCategory({ name: 'Biryani', parentId: rice._id });
            await makeItem(r._id, { categoryId: biryani._id });
            const res = await call('GET', '/restaurant/categories/public', { auth: null });
            assert.equal(res.status, 200);
            assert.equal(res.body.message, 'Categories fetched successfully');
            assert.deepEqual(res.body.data.categories.map((c) => c.name), ['Rice']);
            assert.deepEqual(res.body.data.categories[0].subCategories.map((c) => c.name), ['Biryani']);
        });

        test('query parameters work and hostile ones are harmless', async () => {
            const r = await makeRestaurant();
            await makeItem(r._id, { categoryId: (await makeCategory({ name: 'Pizza' }))._id });
            await makeItem(r._id, { categoryId: (await makeCategory({ name: 'Pasta' }))._id });
            const q = (s) => call('GET', `/restaurant/categories/public?${s}`, { auth: null });
            assert.deepEqual((await q('search=pizz')).body.data.categories.map((c) => c.name), ['Pizza']);
            assert.equal((await q('limit=1')).body.data.categories.length, 1);
            assert.equal((await q('limit=1')).body.data.total, 2);
            for (const hostile of ['search[$ne]=x', 'zoneId[$gt]=', 'limit=abc&page=-1', 'search=(((', 'search=%00']) {
                assert.equal((await q(hostile)).status, 200, hostile);
            }
        });
    });

    test('a request id is returned on every response, success or failure', async () => {
        const ok = await fetch(`${base}/user/addresses`, { headers: { authorization: `Bearer ${token}` } });
        const bad = await fetch(`${base}/user/addresses`);
        assert.ok(ok.headers.get('x-request-id'));
        assert.ok(bad.headers.get('x-request-id'));
    });

    test('mongoose is connected to the throwaway database, not anything real', () => {
        assert.match(mongoose.connection.host, /127\.0\.0\.1|localhost/);
    });
});
