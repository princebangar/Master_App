import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { startAdminApp } from './helpers/qcAdminHarness.js';
import { multipart } from './helpers/qcPartnerHarness.js';
import { makeRestaurant, makeItem, makeCategory } from './helpers/qcFactories.js';
import { signAccessToken } from '../src/core/auth/token.js';
import { QCSeller } from '../src/verticals/quickCommerce/domains/restaurants/restaurant.model.js';
import { QCItem } from '../src/verticals/quickCommerce/domains/menu/food.model.js';
import { QCCategory } from '../src/verticals/quickCommerce/domains/menu/category.model.js';
import { QCOrder } from '../src/verticals/quickCommerce/domains/orders/order.model.js';
import { QCZone, QCDeliveryCommissionRule } from '../src/verticals/quickCommerce/domains/admin/pricingConfig.models.js';
import { QCFeeSettings } from '../src/verticals/quickCommerce/domains/admin/feeSettings.model.js';
import { Customer } from '../src/core/customers/customer.model.js';
import { AuditLog } from '../src/core/audit/audit.js';
import { IdempotencyKey } from '../src/core/idempotency/idempotency.js';
import { settings } from '../src/core/settings/resolver.js';

const box = (a, b, c, d) => [{ latitude: a, longitude: c }, { latitude: a, longitude: d }, { latitude: b, longitude: d }, { latitude: b, longitude: c }];
const point = (lng, lat) => ({ type: 'Point', coordinates: [lng, lat] });

describe('restaurant menu tools: combos, bulk upload, analytics, whole-menu save (restaurant + admin, real replica set)', () => {
    let app; let sa; let zone; let otherZone; let a; let b; let ta; let tb; let burger; let fries; let coke; let pizza;
    before(async () => {
        app = await startAdminApp();
        await Promise.all([QCSeller.init(), QCItem.init(), QCCategory.init(), QCOrder.init(), Customer.init(), AuditLog.init(), IdempotencyKey.init()]);
    }, { timeout: 180000 });
    after(async () => { await app?.stop(); });

    beforeEach(async () => {
        await app.db.clear();
        settings.invalidateCache();
        sa = await app.superAdmin();
        zone = await QCZone.create({ name: 'Indore', coordinates: box(22.6, 22.85, 75.7, 76.0) });
        otherZone = await QCZone.create({ name: 'Bhopal', coordinates: box(23.1, 23.3, 77.3, 77.5) });
        a = await makeRestaurant({ restaurantName: 'Spice Garden', location: point(75.86, 22.72), zoneId: zone._id, commissionPercent: 10 });
        b = await makeRestaurant({ restaurantName: 'Other Place', location: point(75.87, 22.73), zoneId: zone._id });
        ta = signAccessToken({ userId: String(a._id), role: 'RESTAURANT' });
        tb = signAccessToken({ userId: String(b._id), role: 'RESTAURANT' });
        burger = await makeItem(a._id, { name: 'Burger', price: 100, foodType: 'Non-Veg', image: 'https://cdn.example.com/burger.jpg' });
        fries = await makeItem(a._id, { name: 'Fries', price: 60, foodType: 'Veg' });
        coke = await makeItem(a._id, { name: 'Coke', price: 40, foodType: 'Veg' });
        pizza = await makeItem(a._id, { name: 'Pizza', price: 300, variantsEnabled: true, variants: [{ name: 'Small', price: 200 }, { name: 'Large', price: 300 }] });
    });

    const R = (tok) => (method, path, { body, mp } = {}) => {
        if (mp) return app.call(method, `/qc/restaurant${path}`, { token: tok, raw: mp.body, headers: { 'content-type': mp.contentType } });
        return app.call(method, `/qc/restaurant${path}`, { token: tok, body });
    };
    const A = (...x) => R(ta)(...x);
    const B = (...x) => R(tb)(...x);
    const ADM = (method, path, body, who = sa) => app.call(method, `/qc/admin${path}`, { token: who.token, body });
    const code = (r) => r.body?.code ?? r.body?.error?.code;
    const combo = (over = {}) => ({ name: 'Burger Meal', description: 'Burger, fries and a coke', comboPrice: 170, components: [{ itemId: String(burger._id) }, { itemId: String(fries._id) }, { itemId: String(coke._id) }], ...over });
    const publicMenuItems = async (rid = a._id) => {
        const r = await app.call('GET', `/qc/restaurant/restaurants/${rid}/menu`);
        assert.equal(r.status, 200, r.text);
        return r.body.data.menu.sections.flatMap((s) => [...s.items, ...s.subsections.flatMap((x) => x.items)]);
    };

    // ====================================================================================================== combos
    describe('combos (restaurant)', () => {
        test('create: stored as a pending dish with snapshots, a pro-rata split that sums to the price, and the saving', async () => {
            const r = await A('POST', '/combos', { body: combo() });
            assert.equal(r.status, 201, r.text);
            const c = r.body.data.combo;
            assert.equal(c.isCombo, true);
            assert.equal(c.approvalStatus, 'pending');
            assert.equal(c.price, 170);
            assert.equal(c.formulationStrikePrice, 200);
            assert.equal(c.foodType, 'Non-Veg', 'any non-veg part makes the combo non-veg');
            assert.equal(c.image, 'https://cdn.example.com/burger.jpg', 'defaults to the first part\'s photo');
            assert.deepEqual(c.comboComponents.map((x) => x.nameSnapshot), ['Burger', 'Fries', 'Coke']);
            const parts = r.body.data.allocation;
            assert.equal(Math.round(parts.reduce((s, x) => s + x.comboLineTotal, 0) * 100), 17000);
            assert.deepEqual(r.body.data.saving, { componentTotal: 200, comboPrice: 170, amount: 30, percent: 15 });
            const doc = await QCItem.findById(c._id).lean();
            assert.equal(String(doc.restaurantId), String(a._id));
        });

        test('sizes are priced by the chosen size; the same dish twice is two of it', async () => {
            const small = pizza.variants.find((v) => v.name === 'Small');
            const r = await A('POST', '/combos', { body: combo({ comboPrice: 230, components: [{ itemId: String(pizza._id), variantId: String(small._id) }, { itemId: String(coke._id) }, { itemId: String(coke._id) }] }) });
            assert.equal(r.status, 201, r.text);
            assert.equal(r.body.data.combo.formulationStrikePrice, 280);
            const parts = r.body.data.combo.comboComponents;
            assert.equal(parts.find((p) => p.nameSnapshot === 'Coke').quantity, 2);
            assert.equal(parts.find((p) => p.nameSnapshot === 'Pizza').variantNameSnapshot, 'Small');
        });

        test('price rules: above zero, strictly cheaper than the parts', async () => {
            for (const comboPrice of [0, -5, 'abc', 200, 250]) {
                const r = await A('POST', '/combos', { body: combo({ comboPrice }) });
                assert.equal(r.status, 400, `price ${comboPrice}`);
            }
            assert.equal(code(await A('POST', '/combos', { body: combo({ comboPrice: 200 }) })), 'COMBO_PRICE');
            assert.equal(await QCItem.countDocuments({ isCombo: true }), 0);
        });

        test('parts: two different dishes, only this restaurant\'s, on the menu, not a combo, a size that exists', async () => {
            const theirs = await makeItem(b._id, { name: 'Their Dish', price: 90 });
            const delisted = await makeItem(a._id, { name: 'Delisted', price: 90, isActive: false });
            const cases = [
                [{ itemId: String(burger._id) }, { itemId: String(burger._id) }],
                [{ itemId: String(burger._id) }, { itemId: String(theirs._id) }],
                [{ itemId: String(burger._id) }, { itemId: String(delisted._id) }],
                [{ itemId: String(burger._id) }, { itemId: 'not-an-id' }],
                [{ itemId: String(burger._id) }, { itemId: String(pizza._id), variantId: String(burger._id) }],
                [{ itemId: String(burger._id), quantity: 15 }, { itemId: String(fries._id), quantity: 6 }],
            ];
            for (const components of cases) assert.equal((await A('POST', '/combos', { body: combo({ components, comboPrice: 50 }) })).status, 400, JSON.stringify(components));
            const first = await A('POST', '/combos', { body: combo() });
            const nested = await A('POST', '/combos', { body: combo({ name: 'Mega', comboPrice: 200, components: [{ itemId: String(first.body.data.combo._id) }, { itemId: String(coke._id) }] }) });
            assert.equal(nested.status, 400);
            assert.match(nested.body.message, /itself a combo/);
            assert.equal(await QCItem.countDocuments({ isCombo: true }), 1);
        });

        test('a manual giveaway part is allowed (old behaviour) and counts at its typed price', async () => {
            const r = await A('POST', '/combos', { body: combo({ comboPrice: 150, components: [{ itemId: String(burger._id) }, { manualName: 'Free Toy', manualPrice: 70 }] }) });
            assert.equal(r.status, 201, r.text);
            assert.equal(r.body.data.combo.formulationStrikePrice, 170);
            assert.equal(r.body.data.combo.comboComponents[1].itemId, null);
        });

        test('list, edit (waits for the admin, the live combo keeps selling), delete; another restaurant gets 404 for all of it', async () => {
            const id = (await A('POST', '/combos', { body: combo() })).body.data.combo._id;
            await QCItem.updateOne({ _id: id }, { $set: { approvalStatus: 'approved' } });
            const list = await A('GET', '/combos');
            assert.equal(list.status, 200);
            assert.equal(list.body.data.combos.length, 1);
            assert.equal(list.body.data.combos[0].saving.amount, 30);
            assert.equal(list.body.data.combos[0].comboState.available, true);
            assert.equal((await B('GET', '/combos')).body.data.combos.length, 0);
            assert.equal((await B('PUT', `/combos/${id}`, { body: combo() })).status, 404);
            assert.equal((await B('DELETE', `/combos/${id}`)).status, 404);
            const ed = await A('PUT', `/combos/${id}`, { body: combo({ name: 'Burger Meal XL', comboPrice: 180 }) });
            assert.equal(ed.status, 200, ed.text);
            // An edit of a LIVE combo no longer takes it off sale: it waits as pendingEdit and the seller sees the new values on top.
            assert.equal(ed.body.data.combo.approvalStatus, 'approved', 'the live combo stays approved');
            assert.equal(ed.body.data.combo.review.status, 'pending');
            assert.equal(ed.body.data.combo.price, 180, 'the seller sees what they sent');
            const liveCombo = await QCItem.findById(id).lean();
            assert.deepEqual([liveCombo.name, liveCombo.price, liveCombo.pendingEdit.status], ['Burger Meal', 170, 'pending'], 'customers still get the old combo');
            assert.equal((await A('PUT', `/combos/${burger._id}`, { body: combo() })).status, 404, 'a plain dish is not a combo');
            assert.equal((await A('DELETE', `/combos/${id}`)).status, 200);
            assert.equal(await QCItem.countDocuments({ isCombo: true }), 0);
            assert.equal((await A('DELETE', `/combos/${id}`)).status, 404);
        });

        test('at most 25 combos per restaurant', async () => {
            const docs = Array.from({ length: 25 }, (_, i) => ({ restaurantId: a._id, name: `C${i}`, price: 10, isCombo: true, comboComponents: [] }));
            await QCItem.insertMany(docs);
            const r = await A('POST', '/combos', { body: combo() });
            assert.equal(r.status, 409);
            assert.equal(code(r), 'COMBO_LIMIT');
        });
    });

    describe('combos (what the customer sees and can order)', () => {
        let comboId; let uid; let utok;
        beforeEach(async () => {
            comboId = (await A('POST', '/combos', { body: combo() })).body.data.combo._id;
            uid = String((await Customer.create({ phone: '9400000001', name: 'Asha' }))._id);
            utok = signAccessToken({ userId: uid, role: 'USER' });
            await QCFeeSettings.create({ platformFee: 10, gstRate: 5, platformFeeGstRate: 18 });
            await QCDeliveryCommissionRule.create({ name: 'All', minDistance: 0, maxDistance: null, userDeliveryFee: 20, commissionPerKm: 0, basePayout: 15 });
        });
        const quote = (itemId = comboId) => app.call('POST', '/qc/orders/calculate', { token: utok, body: { restaurantId: String(a._id), items: [{ itemId: String(itemId), quantity: 1 }], address: { street: '12 MG Road', city: 'Indore', state: 'MP', location: point(75.9, 22.75) } } });

        test('a pending combo is not on the menu; once approved it is, with its parts in the old shape', async () => {
            assert.ok(!(await publicMenuItems()).some((i) => i.isCombo));
            await QCItem.updateOne({ _id: comboId }, { $set: { approvalStatus: 'approved' } });
            const c = (await publicMenuItems()).find((i) => i.isCombo);
            assert.ok(c);
            assert.equal(c.isAvailable, true);
            assert.deepEqual(c.comboComponents.map((x) => x.name), ['Burger', 'Fries', 'Coke']);
            assert.equal(c.comboSaving, 30);
            const feed = await app.call('GET', '/qc/restaurant/public/foods');
            assert.ok(feed.body.data.foods.some((f) => f.isCombo && f.comboComponents.length === 3));
            const q = await quote();
            assert.equal(q.status, 200, q.text);
        });

        test('a part out of stock: the combo is shown greyed out and cannot be ordered', async () => {
            await QCItem.updateOne({ _id: comboId }, { $set: { approvalStatus: 'approved' } });
            await QCItem.updateOne({ _id: fries._id }, { $set: { isAvailable: false } });
            const c = (await publicMenuItems()).find((i) => i.isCombo);
            assert.equal(c.isAvailable, false);
            const q = await quote();
            assert.equal(q.status, 400);
            assert.match(q.body.message, /Burger Meal/);
            const own = (await A('GET', '/combos')).body.data.combos[0].comboState;
            assert.equal(own.available, false);
            assert.equal(own.blockedBy[0].name, 'Fries');
        });

        test('a part delisted, deleted or sent back to review: the combo disappears from menu, feed and search, and checkout refuses it', async () => {
            await QCItem.updateOne({ _id: comboId }, { $set: { approvalStatus: 'approved' } });
            for (const breakIt of [
                () => QCItem.updateOne({ _id: fries._id }, { $set: { isActive: false } }),
                () => QCItem.updateOne({ _id: fries._id }, { $set: { isActive: true, approvalStatus: 'pending' } }),
                () => QCItem.deleteOne({ _id: fries._id }),
            ]) {
                await breakIt();
                assert.ok(!(await publicMenuItems()).some((i) => i.isCombo), 'hidden from the menu');
                assert.ok(!(await app.call('GET', '/qc/restaurant/public/foods')).body.data.foods.some((f) => f.isCombo), 'hidden from the feed');
                assert.ok(!(await app.call('GET', '/qc/search/unified?q=Burger Meal')).body.data.restaurants.some((x) => x.dishName === 'Burger Meal'), 'hidden from search');
                assert.equal((await quote()).status, 400, 'checkout refuses it');
            }
        });
    });

    describe('combos (admin)', () => {
        test('an admin\'s combo is approved at once and audited; list, edit, delete', async () => {
            const r = await ADM('POST', `/restaurants/${a._id}/combos`, combo());
            assert.equal(r.status, 201, r.text);
            assert.equal(r.body.data.combo.approvalStatus, 'approved');
            const id = r.body.data.combo._id;
            assert.equal((await ADM('GET', `/restaurants/${a._id}/combos`)).body.data.combos.length, 1);
            const ed = await ADM('PUT', `/restaurants/${a._id}/combos/${id}`, combo({ comboPrice: 160 }));
            assert.equal(ed.status, 200, ed.text);
            assert.equal(ed.body.data.combo.approvalStatus, 'approved');
            assert.equal((await ADM('PUT', `/restaurants/${b._id}/combos/${id}`, combo())).status, 404, 'the combo belongs to restaurant A');
            assert.equal((await ADM('DELETE', `/restaurants/${a._id}/combos/${id}`)).status, 200);
            assert.equal(await AuditLog.countDocuments({ action: { $in: ['food.combo_create', 'food.combo_update', 'food.combo_delete'] } }), 3);
        });

        test('permissions and zones: read-only cannot write, another zone\'s admin sees nothing', async () => {
            const reader = await app.makeAdmin({ permissions: ['foods.read'] });
            assert.equal((await ADM('GET', `/restaurants/${a._id}/combos`, undefined, reader)).status, 200);
            assert.equal((await ADM('POST', `/restaurants/${a._id}/combos`, combo(), reader)).status, 403);
            const far = await app.makeAdmin({ permissions: ['foods.write', 'restaurants.read'], foodZoneIds: [otherZone._id] });
            assert.equal((await ADM('GET', `/restaurants/${a._id}/combos`, undefined, far)).status, 404);
            assert.equal((await ADM('POST', `/restaurants/${a._id}/combos`, combo(), far)).status, 404);
            assert.equal((await ADM('GET', `/restaurants/${a._id}/analytics`, undefined, far)).status, 404);
            assert.equal((await ADM('GET', `/restaurants/${a._id}/menu`, undefined, far)).status, 404);
            assert.equal(await QCItem.countDocuments({ isCombo: true }), 0);
        });
    });

    // ====================================================================================================== bulk upload
    describe('bulk menu upload', () => {
        const HEADER = 'Category*,Item Name*,Description,Base Price*,Food Type (Veg/Non-Veg)*,Recommended (Yes/No),Preparation Time*,Image URL,Variant 1 Name,Variant 1 Price,Variant 2 Name,Variant 2 Price,Variant 3 Name,Variant 3 Price,Discount %,MRP,Available (Yes/No),Min Order Qty,Max Order Qty,Packaging Charge';
        const csv = (...lines) => multipart({}, [{ name: 'file', filename: 'menu.csv', type: 'text/csv', buffer: Buffer.from([HEADER, ...lines].join('\n')) }]);

        test('template: .xlsx by default (with the restaurant\'s dishes), CSV on request', async () => {
            const t = await app.call('GET', '/qc/restaurant/bulk-upload/template', { token: ta });
            assert.equal(t.status, 200);
            assert.match(t.headers.get('content-type'), /spreadsheetml/);
            const res = await fetch(`${app.origin}/api/v1/qc/restaurant/bulk-upload/template`, { headers: { authorization: `Bearer ${ta}` } });
            const wb = new ExcelJS.Workbook();
            await wb.xlsx.load(Buffer.from(await res.arrayBuffer()));
            const sheet = wb.worksheets[0];
            assert.equal(sheet.getRow(1).getCell(1).value, 'Category*');
            const names = []; sheet.eachRow((row, n) => { if (n > 1) names.push(row.getCell(2).value); });
            assert.deepEqual(names.sort(), ['Burger', 'Coke', 'Fries', 'Pizza']);
            const c = await app.call('GET', '/qc/restaurant/bulk-upload/template?format=csv', { token: ta });
            assert.match(c.headers.get('content-type'), /text\/csv/);
            assert.ok(c.text.includes('Item Name*') && c.text.includes('Burger'));
        });

        test('template link for the phone browser: signed, works without a token, refuses a changed, expired or missing signature', async () => {
            assert.equal((await app.call('GET', '/qc/restaurant/bulk-upload/template-link')).status, 401, 'making a link needs sign-in');
            const l = await app.call('GET', '/qc/restaurant/bulk-upload/template-link?format=csv', { token: ta });
            assert.equal(l.status, 200, l.text);
            const { path: link, expiresAt, format } = l.body.data;
            assert.equal(format, 'csv');
            assert.ok(link.startsWith('/qc/restaurant/bulk-upload/template-file?'));
            assert.ok(new Date(expiresAt).getTime() > Date.now());
            const get = (p) => fetch(`${app.origin}/api/v1${p}`); // no token, like the browser
            const ok = await get(link);
            assert.equal(ok.status, 200);
            assert.match(ok.headers.get('content-type'), /text\/csv/);
            assert.match(ok.headers.get('content-disposition'), /attachment/);
            assert.ok((await ok.text()).includes('Item Name*'));
            const q = new URLSearchParams(link.split('?')[1]);
            const swap = (k, val) => { const x = new URLSearchParams(q); x.set(k, val); return `${link.split('?')[0]}?${x}`; };
            assert.equal((await get(swap('sig', 'f'.repeat(64)))).status, 403, 'a forged signature');
            assert.equal((await get(swap('r', '0'.repeat(24)))).status, 403, 'another store with this signature');
            assert.equal((await get(swap('f', 'xlsx'))).status, 403, 'the format is signed too');
            assert.equal((await get(swap('exp', String(Number(q.get('exp')) + 60_000)))).status, 403, 'a longer expiry is not signed');
            assert.equal((await get(swap('exp', '1'))).status, 403, 'an expired link');
            assert.equal((await get(link.split('&sig=')[0])).status, 403, 'no signature');
            const x = await app.call('GET', '/qc/restaurant/bulk-upload/template-link', { token: ta });
            const xl = await get(x.body.data.path);
            assert.equal(xl.status, 200);
            assert.match(xl.headers.get('content-type'), /spreadsheetml/);
        });

        test('a valid CSV: new dishes go to the approval queue with the derived price, a known name updates that dish, a new category is the restaurant\'s own (pending)', async () => {
            const global = await makeCategory({ name: 'Starters' });
            const r = await A('POST', '/bulk-upload', { mp: csv(
                'Starters,Paneer Tikka,Smoky,200,Veg,Yes,20-25 mins,,,,,,,,10,,Yes,,,',
                'Desserts,Gulab Jamun,,80,veg,No,,,,,,,,,,,,,,5',
                'Mains,"Thali, Special",,,Non-Veg,,,,Half,150,Full,250,,,,,,,,',
                'Mains,Burger,New bun,120,Non-Veg,,,,,,,,,,,,No,,,',
            ) });
            assert.equal(r.status, 200, r.text);
            const d = r.body.data;
            assert.equal(d.applied, true, JSON.stringify(d.errors));
            assert.equal(d.success, 4); assert.equal(d.failed, 0); assert.equal(d.created, 3); assert.equal(d.updated, 1); assert.equal(d.categoriesCreated, 2);
            const tikka = await QCItem.findOne({ restaurantId: a._id, name: 'Paneer Tikka' }).lean();
            assert.equal(tikka.approvalStatus, 'pending');
            assert.equal(tikka.basePrice, 200);
            assert.equal(tikka.price, 180, 'charged price derived from the base and the 10% discount');
            assert.equal(String(tikka.categoryId), String(global._id), 'an existing global category is used');
            const thali = await QCItem.findOne({ name: 'Thali, Special' }).lean();
            assert.equal(thali.variants.length, 2);
            assert.equal(thali.price, 150);
            const jamun = await QCItem.findOne({ name: 'Gulab Jamun' }).lean();
            assert.equal(jamun.foodType, 'Veg');
            assert.equal(jamun.packagingCharge.amount, 5);
            const desserts = await QCCategory.findOne({ name: 'Desserts' }).lean();
            assert.equal(String(desserts.restaurantId), String(a._id));
            assert.equal(desserts.approvalStatus, 'pending');
            // Burger is live, so its description, price and new category wait for the admin as pendingEdit; only the on / off switch applies now.
            const b2 = await QCItem.findById(burger._id).lean();
            assert.equal(b2.description || '', '');
            assert.equal(b2.price, 100);
            assert.equal(b2.isAvailable, false);
            assert.equal(b2.approvalStatus, 'approved');
            assert.equal(b2.pendingEdit.status, 'pending');
            assert.equal(b2.pendingEdit.changes.description, 'New bun');
            assert.equal(b2.pendingEdit.changes.price, 120);
            assert.equal(b2.pendingEdit.changes.categoryName, 'Mains', 'moving the dish to a new category waits for review');
            assert.equal(await QCItem.countDocuments({ restaurantId: b._id }), 0, 'nothing leaks to another restaurant');
        });

        test('all or nothing: one bad row and nothing is written, every bad row is reported with its row number', async () => {
            const before = await QCItem.countDocuments();
            const catsBefore = await QCCategory.countDocuments();
            const r = await A('POST', '/bulk-upload', { mp: csv(
                'Starters,Good Dish,,100,Veg,,,,,,,,,,,,,,,',
                'Starters,Zero Price,,0,Veg,,,,,,,,,,,,,,,',
                'Starters,Odd Type,,100,Vegan,,,,,,,,,,,,,,,',
                'Starters,Good Dish,,110,Veg,,,,,,,,,,,,,,,',
                ',No Category,,100,Veg,,,,,,,,,,,,,,,',
                'New Cat,Bad Size,,,Veg,,,,Half,0,,,,,,,,,,',
                'Starters,Big Discount,,100,Veg,,,,,,,,,,150,,,,,',
            ) });
            assert.equal(r.status, 200, r.text);
            const d = r.body.data;
            assert.equal(d.applied, false);
            assert.equal(d.success, 0);
            assert.deepEqual(d.errors.map((e) => e.row), [3, 4, 5, 6, 7, 8]);
            assert.match(d.errors.find((e) => e.row === 5).error, /twice/);
            assert.equal(await QCItem.countDocuments(), before);
            assert.equal(await QCCategory.countDocuments(), catsBefore);
        });

        test('pure veg rule, outside image links ignored with a warning, an .xlsx file works the same', async () => {
            await QCSeller.updateOne({ _id: a._id }, { $set: { pureVegRestaurant: true } });
            const bad = await A('POST', '/bulk-upload', { mp: csv('Mains,Chicken Curry,,250,Non-Veg,,,,,,,,,,,,,,,') });
            assert.equal(bad.body.data.applied, false);
            assert.match(bad.body.data.errors[0].error, /pure-veg/);
            const wb = new ExcelJS.Workbook();
            const sh = wb.addWorksheet('Menu Template');
            sh.addRow(HEADER.split(','));
            sh.addRow(['Mains', 'Dal Makhani', 'Creamy', 220, 'Veg', 'Yes', '20-25 mins', 'https://evil.example.com/x.jpg']);
            const buf = Buffer.from(await wb.xlsx.writeBuffer());
            const r = await A('POST', '/bulk-upload', { mp: multipart({}, [{ name: 'file', filename: 'menu.xlsx', type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: buf }]) });
            assert.equal(r.status, 200, r.text);
            assert.equal(r.body.data.applied, true, JSON.stringify(r.body.data.errors));
            assert.equal(r.body.data.warnings.length, 1);
            const dal = await QCItem.findOne({ name: 'Dal Makhani' }).lean();
            assert.equal(dal.image, '', 'the outside link was not stored');
            assert.equal(dal.price, 220);
        });

        test('no file, an empty file, an old .xls or binary junk is a clear 400; customers and riders cannot upload', async () => {
            assert.equal((await A('POST', '/bulk-upload', { mp: multipart({ x: '1' }) })).status, 400);
            assert.equal((await A('POST', '/bulk-upload', { mp: multipart({}, [{ name: 'file', filename: 'a.csv', type: 'text/csv', buffer: Buffer.from(HEADER) }]) })).status, 400);
            const xls = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(64)]);
            const old = await A('POST', '/bulk-upload', { mp: multipart({}, [{ name: 'file', filename: 'a.xls', type: 'application/vnd.ms-excel', buffer: xls }]) });
            assert.equal(old.status, 400);
            assert.match(old.body.message, /old-format/);
            assert.equal((await A('POST', '/bulk-upload', { mp: multipart({}, [{ name: 'file', filename: 'a.xlsx', type: 'application/octet-stream', buffer: Buffer.from('PK\u0003\u0004 not really a zip') }]) })).status, 400);
            const cust = signAccessToken({ userId: String((await Customer.create({ phone: '9400000002' }))._id), role: 'USER' });
            assert.equal((await R(cust)('POST', '/bulk-upload', { mp: csv('Mains,X,,100,Veg') })).status, 403);
        });

        test('re-uploading the downloaded sheet unchanged changes nothing: rounded prices, sizes keep their ids, a 4th size stays', async () => {
            const drinks = await makeCategory({ name: 'Drinks' });
            const common = { categoryId: drinks._id, categoryName: 'Drinks', foodType: 'Veg', discountPercent: 0 };
            // stored prices rounded to a rupee, as older data has them (60 less 18% is 49.2)
            const lassi = await makeItem(a._id, { ...common, name: 'Lassi', discountPercent: 18, basePrice: 60, price: 49 });
            const size = (name, basePrice, price) => ({ name, basePrice, price });
            const dosa = await makeItem(a._id, {
                ...common, name: 'Dosa', discountPercent: 0, variantsEnabled: true, basePrice: 100, price: 100,
                variants: [size('S', 100, 100), size('M', 155, 155), size('L', 200, 200), size('XL', 250, 250)],
            });
            const load = async () => Promise.all([lassi, dosa].map((d) => QCItem.findById(d._id).lean()));
            const before = await load();
            const res = await fetch(`${app.origin}/api/v1/qc/restaurant/bulk-upload/template?format=csv`, { headers: { authorization: `Bearer ${ta}` } });
            const lines = (await res.text()).trim().split('\n');
            const mine = lines.filter((x) => x.startsWith('Drinks,'));
            assert.equal(mine.length, 2);
            const upload = (rows) => A('POST', '/bulk-upload', { mp: multipart({}, [{ name: 'file', filename: 'menu.csv', type: 'text/csv', buffer: Buffer.from([lines[0].replace(/^﻿/, ''), ...rows].join('\n')) }]) });

            const r = await upload(mine);
            assert.equal(r.body.data.applied, true, r.text);
            const after = await load();
            for (const [i, d] of after.entries()) {
                assert.equal(d.pendingEdit, undefined, `${d.name}: ${JSON.stringify(d.pendingEdit?.changes)}`);
                assert.equal(d.price, before[i].price);
                assert.deepEqual(d.variants, before[i].variants);
            }

            // a real change in the sheet still waits for the admin, on the same size ids
            const r2 = await upload(mine.map((x) => (x.includes(',Lassi,') ? x.replace(',60,', ',70,') : x.replace(',M,155,', ',M,165,'))));
            assert.equal(r2.body.data.applied, true, r2.text);
            const [l2, d2] = await load();
            assert.equal(l2.price, 49, 'the live price is untouched');
            assert.equal(l2.pendingEdit.changes.price, 57.4);
            assert.deepEqual(d2.pendingEdit.changes.variants.map((v) => String(v._id)), before[1].variants.map((v) => String(v._id)));
            assert.deepEqual(d2.pendingEdit.changes.variants.map((v) => v.basePrice), [100, 165, 200, 250]);
        });

        test('more than 500 rows is refused before anything is checked', async () => {
            const lines = Array.from({ length: 501 }, (_, i) => `Mains,Dish ${i},,100,Veg`);
            const r = await A('POST', '/bulk-upload', { mp: csv(...lines) });
            assert.equal(r.status, 400);
            assert.equal(code(r), 'TOO_MANY_ROWS');
        });
    });

    // ====================================================================================================== analytics
    describe('analytics', () => {
        let uid1; let uid2;
        const order = (rid, orderStatus, over = {}) => ({
            restaurantId: rid, userId: uid1, orderStatus, order_id: `O${Math.random().toString(16).slice(2, 10)}`,
            pricing: { subtotal: 200, tax: 10, packagingFee: 0, deliveryFee: 20, platformFee: 10, discount: 0, total: 250 },
            payment: { method: 'cash', status: orderStatus === 'delivered' ? 'paid' : 'cod_pending' },
            deliveryState: orderStatus === 'delivered' ? { deliveredAt: new Date() } : {}, createdAt: new Date(), ...over,
        });
        beforeEach(async () => {
            uid1 = (await Customer.create({ phone: '9400000011' }))._id;
            uid2 = (await Customer.create({ phone: '9400000012' }))._id;
            await QCOrder.collection.insertMany([
                order(a._id, 'delivered'), order(a._id, 'delivered', { userId: uid2 }), order(a._id, 'preparing'), order(a._id, 'picked_up'),
                order(a._id, 'cancelled_by_user'), order(a._id, 'cancelled_by_restaurant'), order(a._id, 'created'), order(a._id, 'pending_payment'),
                order(b._id, 'delivered'), order(a._id, 'delivered', { createdAt: new Date('2020-01-01'), deliveryState: { deliveredAt: new Date('2020-01-01') } }),
            ]);
        });

        test('restaurant: the buckets the Analytics page draws, the old totals, and the restaurant\'s real share', async () => {
            const r = await A('GET', '/analytics');
            assert.equal(r.status, 200, r.text);
            const d = r.body.data;
            assert.deepEqual(d.statusBreakdown, { total: 8, pending: 1, preparing: 1, outForDelivery: 1, delivered: 3, cancelled: 1, rejected: 1 });
            assert.equal(d.analytics.totalOrders, 8, 'pending_payment and the other restaurant\'s orders are not counted');
            assert.equal(d.analytics.completedOrders, 3);
            assert.equal(d.analytics.cancelledOrders, 2);
            assert.equal(d.analytics.totalCustomers, 2);
            assert.equal(d.analytics.repeatCustomers, 1);
            // 200 food + 10 GST - 10% commission (20) = 190 per delivered order
            assert.equal(d.analytics.restaurantEarning, 570);
            assert.equal(d.analytics.totalCommission, 60);
            assert.equal(d.analytics.monthlyProfit, 380, 'the 2020 order is not this month');
            assert.equal(d.analytics.commissionPercentage, 10);
            assert.equal(d.paymentSummary.subtotal, 600);
            assert.equal(d.analytics.completionRate, 37.5);
            assert.ok(Array.isArray(d.daily) && d.daily.length >= 2);
        });

        test('a date window narrows everything; a bad window is 400', async () => {
            const from = new Date('2019-12-01').toISOString(); const to = new Date('2020-02-01').toISOString();
            const r = await A('GET', `/analytics?startDate=${from}&endDate=${to}`);
            assert.equal(r.status, 200, r.text);
            assert.equal(r.body.data.analytics.totalOrders, 1);
            assert.equal((await A('GET', `/analytics?startDate=${to}&endDate=${from}`)).status, 400);
            assert.equal((await A('GET', '/analytics?startDate=2019-01-01&endDate=2021-01-01')).status, 400);
            assert.equal((await A('GET', '/analytics?startDate=garbage')).status, 400);
        });

        test('admin: the same numbers for that restaurant (old admin shape)', async () => {
            const r = await ADM('GET', `/restaurants/${a._id}/analytics`);
            assert.equal(r.status, 200, r.text);
            assert.equal(r.body.data.restaurant.restaurantName, 'Spice Garden');
            assert.equal(r.body.data.analytics.restaurantEarning, 570);
            assert.equal(r.body.data.paymentSummary.currency, 'INR');
            assert.equal((await ADM('GET', `/restaurants/${'a'.repeat(24)}/analytics`)).status, 404);
            const noPerm = await app.makeAdmin({ permissions: ['foods.read'] });
            assert.equal((await ADM('GET', `/restaurants/${a._id}/analytics`, undefined, noPerm)).status, 403);
        });

        test('the orders list now also answers with `orders` (what the restaurant panel pages read)', async () => {
            const r = await A('GET', '/orders');
            assert.equal(r.status, 200, r.text);
            assert.equal(r.body.data.orders.length, 8);
            assert.deepEqual(r.body.data.orders.map((o) => o.id), r.body.data.data.map((o) => o.id));
            assert.equal(r.body.data.pagination.total, 8);
        });
    });

    // ====================================================================================================== whole-menu save
    describe('PATCH /menu (whole-menu save)', () => {
        const approve = (...ids) => QCItem.updateMany({ _id: { $in: ids } }, { $set: { approvalStatus: 'approved' } });

        test('many edits at once through the dish rules: price derived, stock toggled, a rename waits for review, approval cannot be sent', async () => {
            await QCItem.updateOne({ _id: fries._id }, { $set: { discountPercent: 20 } });
            const r = await A('PATCH', '/menu', { body: { sections: [
                { name: 'Anything', items: [{ id: String(fries._id), basePrice: 100, price: 1 }, { _id: String(coke._id), isAvailable: false, approvalStatus: 'approved' }] },
                { subsections: [{ items: [{ id: String(burger._id), name: 'Big Burger' }] }] },
            ] } });
            assert.equal(r.status, 200, r.text);
            assert.equal(r.body.data.updated, 3);
            assert.ok(Array.isArray(r.body.data.sections));
            // Live products: the price change waits (pendingEdit) with the charged price derived, never the 1 that was sent; the on / off switch is instant.
            const f = await QCItem.findById(fries._id).lean();
            assert.equal(f.price, 60, 'the live price is untouched until approved');
            assert.equal(f.pendingEdit.changes.basePrice, 100); assert.equal(f.pendingEdit.changes.price, 80, 'the charged price is derived (20% off), never the 1 that was sent');
            assert.equal((await QCItem.findById(coke._id).lean()).isAvailable, false);
            const bg = await QCItem.findById(burger._id).lean();
            assert.equal(bg.name, 'Burger');
            assert.equal(bg.pendingEdit.changes.name, 'Big Burger', 'a rename of a live product waits for the admin');
            assert.equal(bg.approvalStatus, 'approved');
        });

        test('all or nothing: one bad item (someone else\'s dish, a zero price, a combo) and nothing changes', async () => {
            const theirs = await makeItem(b._id, { name: 'Theirs', price: 50 });
            const cmb = (await A('POST', '/combos', { body: combo() })).body.data.combo._id;
            for (const bad of [{ id: String(theirs._id), isAvailable: false }, { id: String(coke._id), basePrice: 0 }, { id: String(cmb), isAvailable: false }, { id: 'nope', isAvailable: false }]) {
                const r = await A('PATCH', '/menu', { body: { items: [{ id: String(fries._id), basePrice: 99 }, bad] } });
                assert.equal(r.status, 400, JSON.stringify(bad));
                assert.equal(code(r), 'MENU_INVALID');
                assert.equal(r.body.details.errors.length, 1);
                assert.equal((await QCItem.findById(fries._id).lean()).price, 60, 'the good item was not saved either');
            }
            assert.equal((await QCItem.findById(theirs._id).lean()).isAvailable, true);
            assert.equal((await A('PATCH', '/menu', { body: { items: [{ id: String(fries._id) }, { id: String(fries._id), isAvailable: false }] } })).status, 400, 'the same dish twice');
        });

        test('admin GET/PATCH /restaurants/:id/menu: same rules (no approval bypass), audited', async () => {
            await approve(burger._id);
            const g = await ADM('GET', `/restaurants/${a._id}/menu`);
            assert.equal(g.status, 200, g.text);
            assert.ok(g.body.data.sections.length >= 1);
            const p = await ADM('PATCH', `/restaurants/${a._id}/menu`, { items: [{ id: String(burger._id), name: 'Admin Burger', basePrice: 110 }] });
            assert.equal(p.status, 200, p.text);
            const bg = await QCItem.findById(burger._id).lean();
            assert.equal(bg.name, 'Burger');
            assert.deepEqual([bg.pendingEdit.changes.name, bg.pendingEdit.changes.price], ['Admin Burger', 110]);
            assert.equal(bg.approvalStatus, 'approved', 'a rename through this save still waits for the approval queue, the live product keeps selling');
            assert.equal(await AuditLog.countDocuments({ action: 'food.menu_bulk_update' }), 1);
            assert.equal((await ADM('PATCH', `/restaurants/${b._id}/menu`, { items: [{ id: String(burger._id), isAvailable: false }] })).status, 400, 'a dish of another restaurant');
        });
    });
});
