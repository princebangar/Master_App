import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startAdminApp } from '../helpers/qcAdminHarness.js';
import { makeRestaurant, makeItem } from '../helpers/qcFactories.js';
import { signAccessToken } from '../../src/core/auth/token.js';
import { QCItem } from '../../src/verticals/quickCommerce/domains/menu/food.model.js';
import { QCSeller } from '../../src/verticals/quickCommerce/domains/restaurants/restaurant.model.js';
import { QCStockMovement } from '../../src/verticals/quickCommerce/domains/stock/stockMovement.model.js';
import { AuditLog } from '../../src/core/audit/audit.js';


describe('quick commerce admin: stock screen and store types (real app, real replica set)', () => {
    let app; let sa; let grocery; let kirana; let rice; let dal; let atta;
    before(async () => { app = await startAdminApp(); await QCStockMovement.init(); }, { timeout: 180000 });
    after(async () => { await app?.stop(); });
    beforeEach(async () => {
        await app.db.clear();
        sa = await app.superAdmin();
        grocery = await makeRestaurant({ storeType: 'grocery' });
        kirana = await makeRestaurant({ storeType: 'kirana' });
        rice = await makeItem(grocery._id, { name: 'Basmati Rice', price: 120, stockQty: 10, lowStockThreshold: 3 });
        dal = await makeItem(grocery._id, { name: 'Toor Dal', price: 90, variantsEnabled: true, variants: [{ name: '500 g', price: 90, stockQty: 5, sku: 'DAL-500' }, { name: '1 kg', price: 170, stockQty: null }] });
        atta = await makeItem(kirana._id, { name: 'Atta 10 kg', price: 410, stockQty: 40 });
    });
    const adm = (method, path, body, over = {}) => app.call(method, `/qc/admin${path}`, { token: (over.as || sa).token, body });
    const storeCall = (store, method, path, body) => app.call(method, `/qc/restaurant${path}`, { token: signAccessToken({ userId: String(store._id), role: 'RESTAURANT' }), body });

    describe('the stock list', () => {
        test('one row per size, with status, summary and the stores that have products', async () => {
            const r = await adm('GET', '/stock');
            assert.equal(r.status, 200, r.text);
            const d = r.body.data;
            assert.equal(d.rows.length, 4, 'rice, dal 500 g, dal 1 kg, atta');
            const by = (name, size = '') => d.rows.find((x) => x.itemName === name && x.variantName === size);
            assert.equal(by('Basmati Rice').status, 'in');
            assert.equal(by('Toor Dal', '1 kg').status, 'untracked');
            assert.equal(by('Toor Dal', '500 g').sku, 'DAL-500');
            assert.equal(d.summary.units, 55);
            assert.equal(d.stores.length, 2);
        });

        test('filters: status, search by name and by SKU, one store; a bad store id is 400', async () => {
            await QCItem.updateOne({ _id: rice._id }, { $set: { stockQty: 2 } });
            assert.deepEqual((await adm('GET', '/stock?status=low')).body.data.rows.map((x) => x.itemName), ['Basmati Rice']);
            assert.equal((await adm('GET', '/stock?q=DAL-500')).body.data.rows.length, 1);
            assert.equal((await adm('GET', '/stock?q=atta')).body.data.rows.length, 1);
            assert.equal((await adm('GET', `/stock?restaurantId=${kirana._id}`)).body.data.rows.length, 1);
            assert.equal((await adm('GET', '/stock?restaurantId=nope')).status, 400);
        });

        test('storeType narrows the list: quick (what the panel sends) is every store, a type is only that type, and an unknown type (pharmacy included) is refused', async () => {
            const names = async (t) => (await adm('GET', `/stock?storeType=${t}`)).body.data.rows.map((x) => x.itemName);
            const quick = await names('quick');
            assert.ok(quick.includes('Basmati Rice') && quick.includes('Atta 10 kg'), 'quick is every store');
            assert.deepEqual(await names('kirana'), ['Atta 10 kg']);
            assert.equal((await adm('GET', '/stock?storeType=spaceship')).status, 400, 'an unknown type is refused, never read as "everything"');
            assert.equal((await adm('GET', '/stock?storeType=pharmacy')).status, 400, 'there is no medical store type in Quick Commerce');
        });

        test('a sub-admin without product access cannot read or change stock', async () => {
            const noAccess = await app.makeAdmin({ permissions: ['orders.read'] });
            assert.equal((await adm('GET', '/stock', undefined, { as: noAccess })).status, 403);
            assert.equal((await adm('PATCH', '/stock', { itemId: String(rice._id), mode: 'set', value: 1 }, { as: noAccess })).status, 403);
            const reader = await app.makeAdmin({ permissions: ['foods.read'] });
            assert.equal((await adm('GET', '/stock', undefined, { as: reader })).status, 200, 'a product reader can look');
            assert.equal((await adm('PATCH', '/stock', { itemId: String(rice._id), mode: 'set', value: 1 }, { as: reader })).status, 403, 'but not change');
            assert.equal((await QCItem.findById(rice._id).lean()).stockQty, 10);
        });
    });

    describe('changing a count', () => {
        test('set: the count becomes the number, a record and an audit entry are written', async () => {
            const r = await adm('PATCH', '/stock', { itemId: String(rice._id), mode: 'set', value: 25 });
            assert.equal(r.status, 200, r.text);
            assert.equal(r.body.data.stockQty, 25);
            assert.equal((await QCItem.findById(rice._id).lean()).stockQty, 25);
            const m = await QCStockMovement.findOne({ itemId: rice._id }).lean();
            assert.deepEqual([m.delta, m.after, m.reason, m.actor.role], [15, 25, 'manual', 'admin']);
            assert.ok(await AuditLog.findOne({ action: 'stock.adjust' }));
        });

        test('add / remove is relative and never takes the shelf below zero', async () => {
            assert.equal((await adm('PATCH', '/stock', { itemId: String(rice._id), mode: 'add', value: 5 })).body.data.stockQty, 15);
            assert.equal((await adm('PATCH', '/stock', { itemId: String(rice._id), mode: 'add', value: -100 })).body.data.stockQty, 0);
            assert.equal((await adm('PATCH', '/stock', { itemId: String(rice._id), mode: 'add', value: 0 })).status, 400);
            assert.equal((await QCItem.findById(rice._id).lean()).isAvailable, false, 'zero hides the product');
            assert.equal((await adm('PATCH', '/stock', { itemId: String(rice._id), mode: 'set', value: 4 })).status, 200);
            assert.equal((await QCItem.findById(rice._id).lean()).isAvailable, true, 'restocking brings it back');
        });

        test('many parallel +1 never lose a count', async () => {
            await Promise.all(Array.from({ length: 12 }, () => adm('PATCH', '/stock', { itemId: String(rice._id), mode: 'add', value: 1 })));
            assert.equal((await QCItem.findById(rice._id).lean()).stockQty, 22);
        });

        test('a size has its own count; the other size is untouched; null stops tracking; bad numbers are 400', async () => {
            const half = dal.variants.find((v) => v.name === '500 g');
            const kilo = dal.variants.find((v) => v.name === '1 kg');
            assert.equal((await adm('PATCH', '/stock', { itemId: String(dal._id), variantId: String(half._id), mode: 'set', value: 9 })).body.data.stockQty, 9);
            assert.equal((await adm('PATCH', '/stock', { itemId: String(dal._id), variantId: String(kilo._id), mode: 'add', value: -1 })).status, 400, 'cannot remove from an untracked size');
            assert.equal((await adm('PATCH', '/stock', { itemId: String(dal._id), variantId: String(kilo._id), mode: 'add', value: 6 })).body.data.stockQty, 6, 'adding starts tracking');
            assert.equal((await adm('PATCH', '/stock', { itemId: String(dal._id), variantId: String(half._id), mode: 'set', value: null })).body.data.stockQty, null);
            for (const value of [-1, 'abc', 1e9, 1.5]) {
                const r = await adm('PATCH', '/stock', { itemId: String(rice._id), mode: 'set', value });
                if (value === 1.5) assert.equal(r.body.data.stockQty, 1, 'a fraction is floored'); else assert.equal(r.status, 400, `value ${value}`);
            }
            assert.equal((await adm('PATCH', '/stock', { itemId: 'nope', mode: 'set', value: 1 })).status, 400);
            assert.equal((await adm('PATCH', '/stock', { itemId: String(rice._id), variantId: '64b000000000000000000000', mode: 'set', value: 1 })).status, 400);
            assert.equal((await adm('PATCH', '/stock', { itemId: '64b000000000000000000000', mode: 'set', value: 1 })).status, 404);
        });

        test('the low-stock level can be changed on its own', async () => {
            const r = await adm('PATCH', '/stock', { itemId: String(rice._id), lowStockThreshold: 12 });
            assert.equal(r.status, 200, r.text);
            assert.equal(r.body.data.lowStockThreshold, 12);
            assert.equal(r.body.data.status, 'low');
        });

        test('bulk: every row is reported, a bad row does not stop the others, SKU works, more than 2000 rows is refused', async () => {
            const r = await adm('POST', '/stock/bulk', { source: 'sheet', rows: [
                { itemId: String(rice._id), mode: 'set', value: 7 },
                { sku: 'DAL-500', mode: 'add', value: 5 },
                { sku: 'NO-SUCH-SKU', mode: 'set', value: 1 },
                { itemId: String(rice._id), mode: 'set', value: -3 },
            ] });
            assert.equal(r.status, 200, r.text);
            assert.deepEqual([r.body.data.updated, r.body.data.failed], [2, 2]);
            assert.match(r.body.data.results[2].error, /No product with SKU/);
            assert.equal((await QCItem.findById(rice._id).lean()).stockQty, 7);
            assert.equal((await QCItem.findById(dal._id).lean()).variants[0].stockQty, 10);
            assert.equal((await QCStockMovement.findOne({ itemId: rice._id }).lean()).reason, 'import');
            assert.equal((await adm('POST', '/stock/bulk', { rows: [] })).status, 400);
            assert.equal((await adm('POST', '/stock/bulk', { rows: Array.from({ length: 2001 }, () => ({ itemId: String(rice._id), value: 1 })) })).status, 400);
        });

        test('history shows each change, newest first, with who and why', async () => {
            await adm('PATCH', '/stock', { itemId: String(rice._id), mode: 'add', value: 2 });
            await adm('PATCH', '/stock', { itemId: String(rice._id), mode: 'add', value: -1 });
            const h = (await adm('GET', `/stock/history?itemId=${rice._id}`)).body.data;
            assert.deepEqual(h.map((x) => x.delta), [-1, 2]);
            assert.equal(h[0].reason, 'manual');
            assert.equal((await adm('GET', '/stock/history?itemId=nope')).status, 400);
        });
    });

    describe('a store managing its own stock', () => {
        test('sees only its own products and can change them', async () => {
            const r = await storeCall(grocery, 'GET', '/stock');
            assert.equal(r.status, 200, r.text);
            assert.ok(r.body.data.rows.every((x) => x.restaurantId === String(grocery._id)));
            const s = await storeCall(grocery, 'PATCH', '/stock', { itemId: String(rice._id), mode: 'set', value: 33 });
            assert.equal(s.status, 200, s.text);
            assert.equal((await QCStockMovement.findOne({ itemId: rice._id }).lean()).actor.role, 'store');
        });

        test('cannot read, change or bulk-change another store; an attempt to pick another store through the query changes nothing', async () => {
            const other = await storeCall(grocery, 'PATCH', '/stock', { itemId: String(atta._id), mode: 'set', value: 1 });
            assert.equal(other.status, 403, other.text);
            assert.equal((await QCItem.findById(atta._id).lean()).stockQty, 40);
            const peek = await storeCall(grocery, 'GET', `/stock?restaurantId=${kirana._id}`);
            assert.ok(peek.body.data.rows.every((x) => x.restaurantId === String(grocery._id)), 'the signed-in store is the scope, whatever the query says');
            const bulk = await storeCall(grocery, 'POST', '/stock/bulk', { restaurantId: String(kirana._id), rows: [{ itemId: String(atta._id), mode: 'set', value: 1 }] });
            assert.equal(bulk.body.data.failed, 1);
            assert.equal((await QCItem.findById(atta._id).lean()).stockQty, 40);
            assert.equal((await storeCall(grocery, 'GET', `/stock/history?itemId=${atta._id}`)).body.data.length, 0);
        });

        test('needs a store sign-in: no token and an admin token are refused', async () => {
            assert.equal((await app.call('GET', '/qc/restaurant/stock', {})).status, 401);
            assert.equal((await app.call('GET', '/qc/restaurant/stock', { token: sa.token })).status, 403);
        });
    });

    describe('editing a product never overwrites live stock', () => {
        test('saving a product with an old stock number keeps the live count of an existing size; a new size takes its opening count', async () => {
            const half = dal.variants.find((v) => v.name === '500 g');
            await adm('PATCH', '/stock', { itemId: String(dal._id), variantId: String(half._id), mode: 'set', value: 2 }); // live count is now 2
            const r = await adm('PATCH', `/foods/${dal._id}`, { variantsEnabled: true, variants: [
                { id: String(half._id), _id: String(half._id), name: '500 g', price: 95, basePrice: 95, stockQty: 999 },
                { name: '2 kg', price: 300, basePrice: 300, stockQty: 12 },
            ] });
            assert.equal(r.status, 200, r.text);
            const v = (await QCItem.findById(dal._id).lean()).variants;
            assert.equal(v.find((x) => x.name === '500 g').stockQty, 2, 'the edit form did not overwrite the live count');
            assert.equal(v.find((x) => x.name === '2 kg').stockQty, 12, 'a new size starts at its opening count');
            const plain = await adm('PATCH', `/foods/${rice._id}`, { name: 'Basmati Rice 5 kg', stockQty: 9999 });
            assert.equal(plain.status, 200, plain.text);
            assert.equal((await QCItem.findById(rice._id).lean()).stockQty, 10, 'item-level count is not changed by an edit either');
        });

        test('creating a product can set its opening stock and product facts', async () => {
            const r = await adm('POST', '/foods', { restaurantId: String(grocery._id), name: 'Sugar', price: 45, stockQty: 50, lowStockThreshold: 5, sku: 'SUG-1', brand: 'Madhur', unitLabel: '1 kg', prescriptionRequired: false });
            assert.equal(r.status, 201, r.text);
            const doc = await QCItem.findById(r.body.data.food.id).lean();
            assert.deepEqual([doc.stockQty, doc.lowStockThreshold, doc.sku, doc.brand, doc.unitLabel], [50, 5, 'SUG-1', 'Madhur', '1 kg']);
        });
    });

    describe('the dashboard follows the store type', () => {
        test('the panel (storeType=quick) counts every store, a type counts only its stores, sidebar badges and search agree, unknown types are refused', async () => {
            await makeRestaurant({ storeType: 'grocery', status: 'pending', restaurantName: 'Waiting Grocer' });
            await makeRestaurant({ storeType: 'kirana', status: 'pending', restaurantName: 'Waiting Kirana' });
            const stats = async (t) => (await adm('GET', `/dashboard-stats?storeType=${t}`)).body.data;
            const quick = await stats('quick'); const one = await stats('kirana');
            assert.deepEqual([quick.restaurants.total, quick.restaurants.pendingRequests, quick.foods.total], [2, 2, 3], 'quick: two approved stores, two waiting, rice + dal + atta');
            assert.deepEqual([one.restaurants.total, one.restaurants.pendingRequests, one.foods.total], [1, 1, 1], 'kirana: its store, its waiting store, its atta');
            const all = (await adm('GET', '/dashboard-stats')).body.data;
            assert.equal(all.restaurants.total, 2, 'no storeType: everything, as before');
            assert.equal((await adm('GET', '/dashboard-stats?storeType=spaceship')).status, 400);
            const badge = async (t) => (await adm('GET', `/sidebar-badges?storeType=${t}`)).body.counts.restaurants;
            assert.deepEqual([await badge('quick'), await badge('kirana')], [2, 1]);
            const hits = async (t) => (await adm('GET', `/global-search?query=Atta&storeType=${t}`)).body.data.map((x) => x.title);
            assert.deepEqual(await hits('kirana'), ['Atta 10 kg']);
            assert.deepEqual(await hits('grocery'), []);
        });
    });

    describe('store types', () => {
        const base = (over = {}) => ({ restaurantName: `Shop ${Math.random().toString(36).slice(2, 7)}`, ownerName: 'Owner', ownerPhone: `9${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`, ...over });

        test('a store defaults to grocery, takes any listed type, and an unknown type (pharmacy included) is refused on create and edit', async () => {
            const g = await adm('POST', '/restaurants', base());
            assert.equal(g.status, 201, g.text);
            assert.equal((await QCSeller.findById(g.body.data.restaurant.id || g.body.data.restaurant._id).lean()).storeType, 'grocery');
            for (const type of ['kirana', 'supermarket', 'pet', 'electronics', 'stationery', 'general']) {
                const r = await adm('POST', '/restaurants', base({ storeType: type }));
                assert.equal(r.status, 201, `${type}: ${r.text}`);
            }
            for (const type of ['pharmacy', 'medical', 'spaceship']) {
                const r = await adm('POST', '/restaurants', base({ storeType: type }));
                assert.equal(r.status, 400, `${type} is not a Quick Commerce store type`);
            }
            assert.equal((await adm('PATCH', `/restaurants/${grocery._id}`, { storeType: 'pharmacy' })).status, 400);
            assert.equal((await QCSeller.findById(grocery._id).lean()).storeType, 'grocery');
            assert.equal((await adm('PATCH', `/restaurants/${grocery._id}`, { storeType: 'supermarket' })).status, 200);
            assert.equal((await QCSeller.findById(grocery._id).lean()).storeType, 'supermarket');
        });

        test('an unrelated edit and an approval need nothing beyond the usual', async () => {
            assert.equal((await adm('PATCH', `/restaurants/${kirana._id}`, { ownerName: 'New Owner' })).status, 200);
            const waiting = await QCSeller.create({ restaurantName: 'Waiting Mart', ownerName: 'O', ownerPhone: '9811111111', status: 'pending', storeType: 'grocery' });
            assert.equal((await adm('PATCH', `/restaurants/${waiting._id}/approve`)).status, 200);
            assert.equal((await QCSeller.findById(waiting._id).lean()).status, 'approved');
        });

        test('store, product and order lists follow storeType: a type shows only its stores, quick shows all, an unknown type is refused', async () => {
            const names = (r) => r.body.data.restaurants.map((x) => x.restaurantName);
            assert.deepEqual(names(await adm('GET', '/restaurants?storeType=kirana')), [kirana.restaurantName]);
            assert.equal(names(await adm('GET', '/restaurants?storeType=quick')).length, 2, 'quick is every store');
            assert.equal((await adm('GET', '/restaurants?storeType=quick')).body.data.counts.all, 2, 'the counts follow the type too');
            const foods = async (t) => (await adm('GET', `/foods?storeType=${t}`)).body.data.foods.map((x) => x.name);
            assert.deepEqual(await foods('kirana'), ['Atta 10 kg']);
            assert.ok((await foods('quick')).includes('Atta 10 kg') && (await foods('quick')).includes('Basmati Rice'));
            assert.equal((await adm('GET', '/restaurants?storeType=spaceship')).status, 400);
            assert.equal((await adm('GET', '/orders?storeType=kirana')).status, 200);
            assert.equal((await adm('GET', '/orders?storeType=spaceship')).status, 400);
        });
    });
});
