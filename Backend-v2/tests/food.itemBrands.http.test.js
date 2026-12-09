import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startAdminApp } from './helpers/adminHarness.js';
import { makeRestaurant, makeItem } from './helpers/foodFactories.js';
import { signAccessToken } from '../src/core/auth/token.js';
import { FoodRestaurant } from '../src/verticals/food/domains/restaurants/restaurant.model.js';
import { FoodItem } from '../src/verticals/food/domains/menu/food.model.js';
import { FoodItemBrand } from '../src/verticals/food/domains/menu/itemBrand.model.js';
import { FoodZone } from '../src/verticals/food/domains/admin/pricingConfig.models.js';
import { AuditLog } from '../src/core/audit/audit.js';

const box = (a, b, c, d) => [{ latitude: a, longitude: c }, { latitude: a, longitude: d }, { latitude: b, longitude: d }, { latitude: b, longitude: c }];
const point = (lng, lat) => ({ type: 'Point', coordinates: [lng, lat] });
const INDORE = { lat: 22.72, lng: 75.86 };
const DELHI = { lat: 28.6, lng: 77.2 };

describe('item brands: admin CRUD, the Brand dropdown on the dish form (admin + partner), "Shop by brand" for the customer (real app, real replica set)', () => {
    let app; let sa; let zone; let rest; let tok; let n = 0;
    before(async () => {
        app = await startAdminApp();
        await Promise.all([FoodRestaurant.init(), FoodItem.init(), FoodItemBrand.init(), AuditLog.init()]);
    }, { timeout: 180000 });
    after(async () => { await app?.stop(); });

    beforeEach(async () => {
        await app.db.clear();
        sa = await app.superAdmin();
        zone = await FoodZone.create({ name: 'Indore', coordinates: box(22.6, 22.85, 75.7, 76.0) });
        rest = await makeRestaurant({ restaurantName: 'Spice Garden', location: point(INDORE.lng, INDORE.lat), zoneId: zone._id });
        tok = signAccessToken({ userId: String(rest._id), role: 'RESTAURANT' });
    });

    const ADM = (method, path, body, who = sa) => app.call(method, `/food/admin${path}`, { token: who.token, body });
    const PAR = (method, path, body) => app.call(method, `/food/restaurant${path}`, { token: tok, body });
    const brand = async (name, over = {}) => { const r = await ADM('POST', '/item-brands', { name, ...over }); assert.equal(r.status, 201, r.text); return r.body.data.brand; };
    // the public reads are kept for a few seconds in the process: every call here has its own query, so none is a stale answer
    const publicGet = (path, q = {}) => app.call('GET', `/food/restaurant/public${path}?${new URLSearchParams({ ...q, _t: String((n += 1)) })}`);
    const here = INDORE;

    // ============================================================================================== admin CRUD
    describe('admin CRUD', () => {
        test('create, read, rename, switch off, remove; a removed brand frees its name', async () => {
            const b = await brand('Amul', { description: 'Dairy', logo: '/uploads/amul.webp', sortOrder: 2 });
            assert.equal(b.name, 'Amul'); assert.equal(b.status, 'active'); assert.equal(b.dishCount, 0);
            const got = await ADM('GET', `/item-brands/${b.id}`);
            assert.equal(got.status, 200, got.text); assert.equal(got.body.data.brand.logo, '/uploads/amul.webp');
            const ren = await ADM('PATCH', `/item-brands/${b.id}`, { name: 'Amul Dairy', status: 'inactive' });
            assert.equal(ren.status, 200, ren.text);
            assert.equal(ren.body.data.brand.name, 'Amul Dairy'); assert.equal(ren.body.data.brand.status, 'inactive');
            const del = await ADM('DELETE', `/item-brands/${b.id}`);
            assert.equal(del.status, 200, del.text);
            assert.equal((await ADM('GET', `/item-brands/${b.id}`)).status, 404);
            await brand('Amul Dairy'); // the name is free again
        });
        test('two live brands cannot share a name (case and spaces do not matter); a rename onto a taken name is refused too', async () => {
            await brand('Coca Cola');
            const dupe = await ADM('POST', '/item-brands', { name: '  coca   COLA ' });
            assert.equal(dupe.status, 409, dupe.text); assert.match(dupe.body.message, /already exists/i);
            const other = await brand("Lay's");
            const clash = await ADM('PATCH', `/item-brands/${other.id}`, { name: 'COCA COLA' });
            assert.equal(clash.status, 409, clash.text);
            assert.equal((await ADM('PATCH', `/item-brands/${other.id}`, { name: "Lay's Classic" })).status, 200, 'a real rename works');
            assert.equal((await ADM('PATCH', `/item-brands/${other.id}`, { name: "lay's classic" })).status, 200, 'the same name in another case, on itself, is fine');
        });
        test('validation: name length, unknown status, empty patch, a bad id', async () => {
            assert.equal((await ADM('POST', '/item-brands', { name: 'A' })).status, 400);
            assert.equal((await ADM('POST', '/item-brands', { name: 'Fine Name', status: 'banana' })).status, 400);
            const b = await brand('Kurkure');
            assert.equal((await ADM('PATCH', `/item-brands/${b.id}`, {})).status, 400);
            assert.equal((await ADM('GET', '/item-brands/not-an-id')).status, 400);
        });
        test('the list: ordered by sort order then name, searchable, filterable, with how many dishes use each', async () => {
            const z = await brand('Zydus', { sortOrder: 1 });
            const a = await brand('Amul', { sortOrder: 5 });
            await brand('Britannia', { sortOrder: 5, status: 'inactive' });
            await makeItem(rest._id, { name: 'Lassi', itemBrandId: a.id });
            await makeItem(rest._id, { name: 'Paneer', itemBrandId: a.id });
            const all = (await ADM('GET', '/item-brands')).body.data;
            assert.deepEqual(all.brands.map((x) => x.name), ['Zydus', 'Amul', 'Britannia']);
            assert.equal(all.total, 3);
            assert.equal(all.brands.find((x) => x.name === 'Amul').dishCount, 2);
            assert.equal(all.brands.find((x) => x.name === 'Zydus').dishCount, 0);
            assert.deepEqual((await ADM('GET', '/item-brands?search=bri')).body.data.brands.map((x) => x.name), ['Britannia']);
            assert.deepEqual((await ADM('GET', '/item-brands?status=active')).body.data.brands.map((x) => x.name), ['Zydus', 'Amul']);
            assert.ok(z.id);
        });
        test('a brand that dishes still use cannot be removed: the answer says how many and suggests switching it off', async () => {
            const b = await brand('Amul');
            await makeItem(rest._id, { name: 'Lassi', itemBrandId: b.id });
            const del = await ADM('DELETE', `/item-brands/${b.id}`);
            assert.equal(del.status, 409, del.text);
            assert.match(del.body.message, /1 dish use this brand/i);
            assert.equal((await FoodItemBrand.findById(b.id).lean()).deletedAt, null, 'nothing was removed');
            await FoodItem.deleteMany({ itemBrandId: b.id });
            assert.equal((await ADM('DELETE', `/item-brands/${b.id}`)).status, 200);
        });
        test('who may: no token 401; foods.read can list but not change; foods.write can change', async () => {
            const reader = await app.makeAdmin({ adminLevel: 'subadmin', permissions: ['foods.read'] });
            const writer = await app.makeAdmin({ adminLevel: 'subadmin', permissions: ['foods.read', 'foods.write'] });
            const nobody = await app.makeAdmin({ adminLevel: 'subadmin', permissions: ['coupons.read'] });
            assert.equal((await app.call('GET', '/food/admin/item-brands', {})).status, 401);
            assert.equal((await ADM('GET', '/item-brands', undefined, reader)).status, 200);
            assert.equal((await ADM('POST', '/item-brands', { name: 'Nope' }, reader)).status, 403);
            assert.equal((await ADM('GET', '/item-brands', undefined, nobody)).status, 403);
            assert.equal((await ADM('POST', '/item-brands', { name: 'Yes Brand' }, writer)).status, 201);
        });
        test('every change is in the audit log', async () => {
            const b = await brand('Amul');
            await ADM('PATCH', `/item-brands/${b.id}`, { sortOrder: 9 });
            await ADM('DELETE', `/item-brands/${b.id}`);
            const acts = (await AuditLog.find({ entity: 'itemBrand' }).lean()).map((x) => x.action).sort();
            assert.deepEqual(acts, ['itemBrand.create', 'itemBrand.delete', 'itemBrand.update']);
        });
    });

    // ================================================================================== admin dish form
    describe('the Brand dropdown on the admin dish form', () => {
        const dish = (over = {}) => ({ restaurantId: String(rest._id), name: 'Cold Coffee', price: 120, foodType: 'Veg', ...over });
        test('a dish is created with a brand and the list names it; a filter by brand finds it', async () => {
            const b = await brand('Nescafe');
            const r = await ADM('POST', '/foods', dish({ itemBrandId: b.id }));
            assert.equal(r.status, 201, r.text);
            assert.equal(String(r.body.data.food.itemBrandId), b.id);
            await ADM('POST', '/foods', dish({ name: 'Plain Tea' }));
            const list = (await ADM('GET', `/foods?restaurantId=${rest._id}`)).body.data.foods;
            const coffee = list.find((f) => f.name === 'Cold Coffee');
            assert.equal(coffee.itemBrandId, b.id); assert.equal(coffee.itemBrandName, 'Nescafe');
            assert.equal(list.find((f) => f.name === 'Plain Tea').itemBrandName, '');
            const only = (await ADM('GET', `/foods?restaurantId=${rest._id}&itemBrandId=${b.id}`)).body.data.foods;
            assert.deepEqual(only.map((f) => f.name), ['Cold Coffee']);
        });
        test('an unknown, removed or switched-off brand is refused; changing and clearing the brand on a dish work', async () => {
            const live = await brand('Nescafe'); const off = await brand('Bru', { status: 'inactive' });
            const gone = await brand('Tata'); await ADM('DELETE', `/item-brands/${gone.id}`);
            for (const bad of ['665f1f77bcf86cd799439099', off.id, gone.id, 'xyz']) {
                const r = await ADM('POST', '/foods', dish({ name: `D ${bad.slice(-4)}`, itemBrandId: bad }));
                assert.equal(r.status, 400, `${bad} -> ${r.text}`);
            }
            const made = (await ADM('POST', '/foods', dish({ itemBrandId: live.id }))).body.data.food;
            const other = await brand('Starbucks');
            const moved = await ADM('PATCH', `/foods/${made._id}`, { itemBrandId: other.id });
            assert.equal(moved.status, 200, moved.text); assert.equal(String(moved.body.data.food.itemBrandId), other.id);
            const cleared = await ADM('PATCH', `/foods/${made._id}`, { itemBrandId: null });
            assert.equal(cleared.status, 200, cleared.text);
            assert.equal((await FoodItem.findById(made._id).lean()).itemBrandId, null);
        });
        test('a dish whose brand was switched off later can still be edited with that brand left as it is', async () => {
            const b = await brand('Nescafe');
            const made = (await ADM('POST', '/foods', dish({ itemBrandId: b.id }))).body.data.food;
            await ADM('PATCH', `/item-brands/${b.id}`, { status: 'inactive' });
            const edit = await ADM('PATCH', `/foods/${made._id}`, { itemBrandId: b.id, price: 130 });
            assert.equal(edit.status, 200, edit.text);
            assert.equal(String((await FoodItem.findById(made._id).lean()).itemBrandId), b.id);
        });
    });

    // ============================================================================== the partner app dropdown
    describe('the Brand dropdown in the partner app', () => {
        test('the list is every ACTIVE brand, in order; a switched-off or removed brand is not offered', async () => {
            await brand('Zydus', { sortOrder: 1 }); await brand('Amul', { sortOrder: 5 });
            await brand('Hidden', { status: 'inactive' });
            const gone = await brand('Gone'); await ADM('DELETE', `/item-brands/${gone.id}`);
            const r = await PAR('GET', '/item-brands');
            assert.equal(r.status, 200, r.text);
            assert.deepEqual(r.body.data.brands.map((x) => x.name), ['Zydus', 'Amul']);
            assert.deepEqual(Object.keys(r.body.data.brands[0]).sort(), ['description', 'id', 'logo', 'name', 'sortOrder']);
            assert.equal((await app.call('GET', '/food/restaurant/item-brands', {})).status, 401, 'needs the restaurant token');
        });
        test('a new dish is created with the chosen brand (it waits for approval as before); a bad brand is refused; "" means none', async () => {
            const b = await brand('Nescafe'); const off = await brand('Bru', { status: 'inactive' });
            const r = await PAR('POST', '/foods', { name: 'Cold Coffee', price: 120, foodType: 'Veg', itemBrandId: b.id });
            assert.equal(r.status, 201, r.text);
            assert.equal(r.body.data.food.approvalStatus, 'pending');
            assert.equal(String((await FoodItem.findById(r.body.data.food.id).lean()).itemBrandId), b.id);
            assert.equal((await PAR('POST', '/foods', { name: 'Hot Coffee', price: 100, foodType: 'Veg', itemBrandId: off.id })).status, 400);
            assert.equal((await PAR('POST', '/foods', { name: 'Hot Tea', price: 80, foodType: 'Veg', itemBrandId: 'nope' })).status, 400);
            const none = await PAR('POST', '/foods', { name: 'Plain Water', price: 20, foodType: 'Veg', itemBrandId: '' });
            assert.equal(none.status, 201, none.text);
            assert.equal((await FoodItem.findById(none.body.data.food.id).lean()).itemBrandId, null);
        });
        test('changing the brand of a LIVE dish waits for the admin like other changes; once approved it applies', async () => {
            const b = await brand('Nescafe');
            const live = await makeItem(rest._id, { name: 'Cold Coffee', price: 120, foodType: 'Veg', approvalStatus: 'approved' });
            const r = await PAR('PATCH', `/foods/${live._id}`, { itemBrandId: b.id });
            assert.equal(r.status, 200, r.text);
            const mid = await FoodItem.findById(live._id).lean();
            assert.equal(mid.itemBrandId, null, 'the live dish keeps selling as it is');
            assert.equal(String(mid.pendingEdit?.changes?.itemBrandId), b.id, 'the change is waiting');
            const approve = await ADM('PATCH', `/foods/${live._id}/approve`);
            assert.equal(approve.status, 200, approve.text);
            assert.equal(String((await FoodItem.findById(live._id).lean()).itemBrandId), b.id);
        });
        test('the dish the partner reads back carries the brand id', async () => {
            const b = await brand('Nescafe');
            const made = await PAR('POST', '/foods', { name: 'Cold Coffee', price: 120, foodType: 'Veg', itemBrandId: b.id });
            const menu = (await PAR('GET', '/menu')).body.data.sections.flatMap((s) => s.items);
            assert.equal(String(menu.find((x) => x.id === made.body.data.food.id).itemBrandId), b.id);
        });
    });

    // ============================================================================== the customer app
    describe('"Shop by brand" for the customer', () => {
        test('brands with a live dish where the customer is; each with its dish count; not empty, switched-off or removed ones; not unapproved dishes', async () => {
            const amul = await brand('Amul', { sortOrder: 1, logo: '/uploads/amul.webp' });
            const coke = await brand('Coca Cola', { sortOrder: 2 });
            await brand('Unused'); const off = await brand('Bru', { status: 'inactive' });
            const pend = await brand('Pending Only');
            await makeItem(rest._id, { name: 'Lassi', itemBrandId: amul.id, approvalStatus: 'approved' });
            await makeItem(rest._id, { name: 'Paneer', itemBrandId: amul.id, approvalStatus: 'approved' });
            await makeItem(rest._id, { name: 'Coke', itemBrandId: coke.id, approvalStatus: 'approved' });
            await makeItem(rest._id, { name: 'Coffee', itemBrandId: off.id, approvalStatus: 'approved' });
            await makeItem(rest._id, { name: 'Waiting', itemBrandId: pend.id, approvalStatus: 'pending' });
            await makeItem(rest._id, { name: 'Switched off', itemBrandId: coke.id, approvalStatus: 'approved', isActive: false });
            const r = await publicGet('/item-brands', here);
            assert.equal(r.status, 200, r.text);
            assert.equal(r.body.data.serviceable, true);
            assert.deepEqual(r.body.data.brands.map((x) => [x.name, x.dishes]), [['Amul', 2], ['Coca Cola', 1]]);
            assert.equal(r.body.data.brands[0].logo, '/uploads/amul.webp');
            assert.equal(r.body.data.brands[0].id, amul.id);
        });
        test('a brand only appears where it can be ordered: another restaurant outside the customer area adds nothing; outside every zone is "not serviceable"', async () => {
            const far = await makeRestaurant({ restaurantName: 'Far Away', location: point(77.3, 23.2), zoneId: (await FoodZone.create({ name: 'Bhopal', coordinates: box(23.1, 23.3, 77.3, 77.5) }))._id });
            const b = await brand('Amul');
            await makeItem(far._id, { name: 'Lassi', itemBrandId: b.id, approvalStatus: 'approved' });
            const inIndore = await publicGet('/item-brands', here);
            assert.deepEqual(inIndore.body.data.brands, [], 'the only branded dish is in Bhopal');
            const outside = await publicGet('/item-brands', DELHI);
            assert.equal(outside.body.data.serviceable, false);
        });
        test('the dish feed filters by brand, names the brand, and gives no label for a switched-off brand', async () => {
            const amul = await brand('Amul'); const off = await brand('Bru');
            await makeItem(rest._id, { name: 'Lassi', itemBrandId: amul.id, approvalStatus: 'approved' });
            await makeItem(rest._id, { name: 'Coffee', itemBrandId: off.id, approvalStatus: 'approved' });
            await makeItem(rest._id, { name: 'Roti', approvalStatus: 'approved' });
            const all = (await publicGet('/foods', here)).body.data.foods;
            assert.equal(all.length, 3);
            assert.equal(all.find((f) => f.name === 'Lassi').brandName, 'Amul');
            assert.equal(all.find((f) => f.name === 'Roti').brandId, null);
            await ADM('PATCH', `/item-brands/${off.id}`, { status: 'inactive' });
            const after = (await publicGet('/foods', here)).body.data.foods;
            assert.equal(after.find((f) => f.name === 'Coffee').brandName, '', 'a switched-off brand shows no label');
            const only = (await publicGet('/foods', { ...here, brandId: amul.id })).body.data.foods;
            assert.deepEqual(only.map((f) => f.name), ['Lassi']);
            assert.deepEqual((await publicGet('/foods', { ...here, brandId: 'garbage' })).body.data.foods.length, 3, 'a bad brand id is ignored, not an error');
        });
    });
});
