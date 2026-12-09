import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startAdminApp } from './helpers/qcAdminHarness.js';
import { makeRestaurant, makeItem } from './helpers/qcFactories.js';
import { signAccessToken } from '../src/core/auth/token.js';
import { QCSeller } from '../src/verticals/quickCommerce/domains/restaurants/restaurant.model.js';
import { QCItem } from '../src/verticals/quickCommerce/domains/menu/food.model.js';
import { QCCategory } from '../src/verticals/quickCommerce/domains/menu/category.model.js';
import { QCStockMovement } from '../src/verticals/quickCommerce/domains/stock/stockMovement.model.js';

describe('QC seller product form: units, stock, brand / pack size / barcode / SKU (real app, real replica set)', () => {
    let app; let sa; let a; let b; let ta; let tb;
    before(async () => { app = await startAdminApp(); await Promise.all([QCSeller.init(), QCCategory.init(), QCItem.init(), QCStockMovement.init()]); }, { timeout: 180000 });
    after(async () => { await app?.stop(); });
    beforeEach(async () => {
        await app.db.clear();
        sa = await app.superAdmin();
        a = await makeRestaurant({ restaurantName: 'Fresh Mart' });
        b = await makeRestaurant({ restaurantName: 'Somebody Else' });
        ta = signAccessToken({ userId: String(a._id), role: 'RESTAURANT' });
        tb = signAccessToken({ userId: String(b._id), role: 'RESTAURANT' });
    });
    const mine = (method, path, body) => app.call(method, `/qc/restaurant${path}`, { token: ta, body });
    const theirs = (method, path, body) => app.call(method, `/qc/restaurant${path}`, { token: tb, body });
    const admin = (method, path, body) => app.call(method, `/qc/admin${path}`, { token: sa.token, body });
    const moves = (itemId) => QCStockMovement.find({ itemId }).sort({ createdAt: 1 }).lean();
    const sized = { name: 'Basmati Rice', variantsEnabled: true, variants: [
        { name: '1 kg', basePrice: 100, stockQty: 10, lowStockThreshold: 3, sku: 'RICE-1' },
        { name: '5 kg', basePrice: 450, stockQty: 4, sku: 'RICE-5' },
    ] };

    test('a new product with units and stock: ids come back, stock is on the units, each count has an audited movement', async () => {
        const r = await mine('POST', '/foods', { ...sized, brand: 'India Gate', unitLabel: '1 kg', barcode: '8901234', sku: 'RICE' });
        assert.equal(r.status, 201, r.text);
        const f = r.body.data.food;
        assert.ok(f.id && f._id, 'the saved id is returned');
        assert.deepEqual([f.brand, f.unitLabel, f.barcode, f.sku], ['India Gate', '1 kg', '8901234', 'RICE']);
        assert.deepEqual(f.variants.map((v) => [v.name, v.stockQty, v.lowStockThreshold, v.sku, Boolean(v.id)]), [['1 kg', 10, 3, 'RICE-1', true], ['5 kg', 4, null, 'RICE-5', true]]);
        const log = await moves(f.id);
        assert.deepEqual(log.map((m) => [m.variantName, m.delta, m.after, m.reason]), [['1 kg', 10, 10, 'manual'], ['5 kg', 4, 4, 'manual']]);
        assert.equal(log[0].note, 'Product form');
        assert.equal(log[0].actor.role, 'store');
        const menu = await mine('GET', '/menu');
        assert.equal(menu.status, 200, menu.text);
        const row = menu.body.data.menu.sections.flatMap((s) => s.items)[0];
        assert.equal(row.variants[0].stockQty, 10, 'the owner menu carries the stock fields');
        assert.equal(row.brand, 'India Gate');
    });

    test('a product without sizes keeps its own stock and low-stock level, through the audited path', async () => {
        const r = await mine('POST', '/foods', { name: 'Sugar', basePrice: 50, variantsEnabled: false, stockQty: 20, lowStockThreshold: 5 });
        assert.equal(r.status, 201, r.text);
        assert.deepEqual([r.body.data.food.stockQty, r.body.data.food.lowStockThreshold], [20, 5]);
        const log = await moves(r.body.data.food.id);
        assert.deepEqual(log.map((m) => [m.variantId, m.delta, m.after]), [['', 20, 20]]);
    });

    test('editing units keeps their stock, low-stock level and SKU, even when the form leaves those fields out', async () => {
        const made = (await mine('POST', '/foods', sized)).body.data.food;
        const u = made.variants;
        const r = await mine('PATCH', `/foods/${made.id}`, { variants: [{ _id: u[0].id, name: '1 kg pack', basePrice: 105 }, { _id: u[1].id, name: '5 kg', basePrice: 450 }, { name: '10 kg', basePrice: 880 }] });
        assert.equal(r.status, 200, r.text);
        assert.equal(r.body.data.food.approvalStatus, 'pending', 'a not yet approved product is edited in place');
        const doc = await QCItem.findById(made.id).lean();
        assert.deepEqual(doc.variants.map((v) => [v.name, v.stockQty, v.lowStockThreshold, v.sku]), [['1 kg pack', 10, 3, 'RICE-1'], ['5 kg', 4, null, 'RICE-5'], ['10 kg', null, null, '']]);
        assert.deepEqual(doc.variants.slice(0, 2).map((v) => String(v._id)), [u[0].id, u[1].id], 'ids are kept');
        assert.equal((await moves(made.id)).length, 2, 'no stock movement for a unit edit');
    });

    test('re-sending the same values makes no stock movement and no review (live product)', async () => {
        const live = await makeItem(a._id, { name: 'Atta', price: 200, basePrice: 200, approvalStatus: 'approved', variantsEnabled: true, brand: 'Aashirvaad', unitLabel: '5 kg',
            variants: [{ name: '5 kg', price: 200, basePrice: 200, stockQty: 8, lowStockThreshold: 2, sku: 'A5' }] });
        const v = live.variants[0];
        const body = { name: 'Atta', brand: 'Aashirvaad', unitLabel: '5 kg', variantsEnabled: true, variants: [{ _id: String(v._id), name: '5 kg', basePrice: 200, stockQty: 8, lowStockThreshold: 2, sku: 'A5' }] };
        const r = await mine('PATCH', `/foods/${live._id}`, body);
        assert.equal(r.status, 200, r.text);
        assert.equal(r.body.data.food.review, null);
        assert.equal((await moves(live._id)).length, 0);
        const doc = await QCItem.findById(live._id).lean();
        assert.equal(doc.pendingEdit, undefined);
        assert.equal(doc.variants[0].stockQty, 8);
    });

    test('on a live product brand, pack size, barcode, SKU wait for review, while stock and low-stock level apply at once', async () => {
        const live = await makeItem(a._id, { name: 'Atta', price: 200, basePrice: 200, approvalStatus: 'approved', variantsEnabled: true, variants: [{ name: '5 kg', price: 200, basePrice: 200, stockQty: 8, lowStockThreshold: 2 }] });
        const vid = String(live.variants[0]._id);
        const r = await mine('PATCH', `/foods/${live._id}`, { brand: 'Aashirvaad', unitLabel: '5 kg', barcode: '123', sku: 'ATTA',
            variantsEnabled: true, variants: [{ _id: vid, name: '5 kg', basePrice: 200, stockQty: 15, lowStockThreshold: 4 }] });
        assert.equal(r.status, 200, r.text);
        assert.deepEqual(r.body.data.food.review.fields.sort(), ['barcode', 'brand', 'sku', 'unitLabel']);
        const doc = await QCItem.findById(live._id).lean();
        assert.deepEqual([doc.brand, doc.unitLabel, doc.barcode, doc.sku], ['', '', '', ''], 'customers still see the old values');
        assert.deepEqual([doc.variants[0].stockQty, doc.variants[0].lowStockThreshold], [15, 4], 'stock is instant');
        assert.deepEqual((await moves(live._id)).map((m) => [m.delta, m.after]), [[7, 15]]);
        assert.deepEqual([r.body.data.food.brand, r.body.data.food.variants[0].stockQty], ['Aashirvaad', 15], 'the seller sees both');

        // the admin approves: brand goes live, and the stock stays where it is now
        await mine('PATCH', `/foods/${live._id}`, { variantsEnabled: true, variants: [{ _id: vid, name: '5 kg', basePrice: 210 }] });
        await QCItem.updateOne({ _id: live._id, 'variants._id': vid }, { $set: { 'variants.$.stockQty': 11 } }); // a sale lands while the change waits
        const ok = await admin('PATCH', `/foods/${live._id}/approve`, {});
        assert.equal(ok.status, 200, ok.text);
        const after = await QCItem.findById(live._id).lean();
        assert.deepEqual([after.brand, after.barcode, after.variants[0].price, after.variants[0].stockQty], ['Aashirvaad', '123', 210, 11]);
    });

    test('a stock-only edit of a live product creates no review', async () => {
        const live = await makeItem(a._id, { name: 'Salt', price: 20, basePrice: 20, approvalStatus: 'approved' });
        const r = await mine('PATCH', `/foods/${live._id}`, { stockQty: 12, lowStockThreshold: 3 });
        assert.equal(r.status, 200, r.text);
        assert.equal(r.body.data.food.review, null);
        const doc = await QCItem.findById(live._id).lean();
        assert.deepEqual([doc.stockQty, doc.lowStockThreshold, doc.pendingEdit], [12, 3, undefined]);
        assert.equal((await moves(live._id)).length, 1);
        const again = await mine('PATCH', `/foods/${live._id}`, { name: 'Salt', stockQty: 12, lowStockThreshold: 3 });
        assert.equal(again.status, 200, again.text);
        assert.equal((await moves(live._id)).length, 1, 'same count: no second movement');
        const stop = await mine('PATCH', `/foods/${live._id}`, { stockQty: '' });
        assert.equal(stop.status, 200, stop.text);
        assert.equal((await QCItem.findById(live._id).lean()).stockQty, null, 'blank = stop tracking');
    });

    test('stock reaching zero hides the product, as the stock screen does', async () => {
        const live = await makeItem(a._id, { name: 'Salt', price: 20, basePrice: 20, approvalStatus: 'approved', stockQty: 5 });
        const r = await mine('PATCH', `/foods/${live._id}`, { stockQty: 0 });
        assert.equal(r.status, 200, r.text);
        assert.equal((await QCItem.findById(live._id).lean()).isAvailable, false);
    });

    test('validation: negative, fractional, text and absurd counts are refused and nothing is saved', async () => {
        const live = await makeItem(a._id, { name: 'Salt', price: 20, basePrice: 20, approvalStatus: 'approved', stockQty: 5 });
        for (const bad of [-1, 2.5, 'abc', 1e9]) {
            const r = await mine('PATCH', `/foods/${live._id}`, { stockQty: bad });
            assert.equal(r.status, 400, `${bad}: ${r.text}`);
        }
        assert.equal((await mine('PATCH', `/foods/${live._id}`, { lowStockThreshold: -2 })).status, 400);
        const unit = await mine('POST', '/foods', { name: 'Oil', variantsEnabled: true, variants: [{ name: '1 L', basePrice: 150, stockQty: -4 }] });
        assert.equal(unit.status, 400, unit.text);
        assert.equal(await QCItem.countDocuments({ name: 'Oil' }), 0);
        assert.equal((await QCItem.findById(live._id).lean()).stockQty, 5);
        assert.equal((await moves(live._id)).length, 0);
    });

    test("another store's product is a 404 and its stock is not touched", async () => {
        const theirsItem = await makeItem(b._id, { name: 'Tea', price: 80, basePrice: 80, approvalStatus: 'approved', stockQty: 9 });
        const r = await mine('PATCH', `/foods/${theirsItem._id}`, { stockQty: 100, brand: 'X' });
        assert.equal(r.status, 404, r.text);
        const own = await theirs('PATCH', `/foods/${theirsItem._id}`, { stockQty: 10 });
        assert.equal(own.status, 200, own.text);
        assert.equal((await QCItem.findById(theirsItem._id).lean()).stockQty, 10);
    });

    test('whole-menu save takes the same product fields', async () => {
        const live = await makeItem(a._id, { name: 'Salt', price: 20, basePrice: 20, approvalStatus: 'approved' });
        const r = await mine('PATCH', '/menu', { items: [{ id: String(live._id), stockQty: 7, brand: 'Tata' }] });
        assert.equal(r.status, 200, r.text);
        const doc = await QCItem.findById(live._id).lean();
        assert.deepEqual([doc.stockQty, doc.brand, doc.pendingEdit.changes.brand], [7, '', 'Tata']);
        assert.equal((await moves(live._id)).length, 1);
    });
});
