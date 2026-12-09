import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startAdminApp } from './helpers/qcAdminHarness.js';
import { makeRestaurant, makeItem } from './helpers/qcFactories.js';
import { signAccessToken } from '../src/core/auth/token.js';
import { QCSeller } from '../src/verticals/quickCommerce/domains/restaurants/restaurant.model.js';
import { QCItem } from '../src/verticals/quickCommerce/domains/menu/food.model.js';
import { QCCategory } from '../src/verticals/quickCommerce/domains/menu/category.model.js';
import { QCStockMovement } from '../src/verticals/quickCommerce/domains/stock/stockMovement.model.js';
import { settings } from '../src/core/settings/resolver.js';

describe('QC bulk slabs on a size: saving, keeping, clearing, review (real app, real replica set)', () => {
    let app; let sa; let store; let ts;
    before(async () => { app = await startAdminApp(); await Promise.all([QCSeller.init(), QCCategory.init(), QCItem.init(), QCStockMovement.init()]); }, { timeout: 180000 });
    after(async () => { await app?.stop(); });
    beforeEach(async () => {
        await app.db.clear();
        sa = await app.superAdmin();
        store = await makeRestaurant({ restaurantName: 'Ramesh Kirana' });
        ts = signAccessToken({ userId: String(store._id), role: 'RESTAURANT' });
    });
    const mine = (method, path, body) => app.call(method, `/qc/restaurant${path}`, { token: ts, body });
    const admin = (method, path, body) => app.call(method, `/qc/admin${path}`, { token: sa.token, body });
    const slabsOf = async (id) => (await QCItem.findById(id).lean()).variants[0].bulkSlabs.map((s) => [s.minQty, s.unitPrice]);
    const atta = (slabs) => ({ name: 'Atta', variantsEnabled: true, variants: [{ name: '5 kg', basePrice: 250, ...(slabs === undefined ? {} : { bulkSlabs: slabs }) }] });

    test('a seller saves slabs with a new product, and they come back sorted', async () => {
        const r = await mine('POST', '/foods', atta([{ minQty: 12, unitPrice: 230 }, { minQty: 6, unitPrice: 240 }]));
        assert.equal(r.status, 201, r.text);
        assert.deepEqual(await slabsOf(r.body.data.food.id), [[6, 240], [12, 230]]);
        assert.deepEqual(r.body.data.food.variants[0].bulkSlabs.map((s) => [s.minQty, s.unitPrice]), [[6, 240], [12, 230]]);
    });

    test('a discount deeper than the admin limit (default 15%) is refused with a message, and nothing is saved', async () => {
        const r = await mine('POST', '/foods', atta([{ minQty: 6, unitPrice: 200 }]));
        assert.equal(r.status, 400, r.text);
        assert.match(r.body.message, /more than the allowed 15%/);
        assert.equal(await QCItem.countDocuments({ restaurantId: store._id }), 0);
        const ok = await mine('POST', '/foods', atta([{ minQty: 6, unitPrice: 212.5 }]));
        assert.equal(ok.status, 201, ok.text);
    });

    test('the limit follows the admin setting (the same resolver the app uses)', async () => {
        await settings.set('orders.bulk', { level: 'global', value: { enabled: true, minAmount: 1000, maxDiscountPercent: 30 } });
        try {
            const deep = await mine('POST', '/foods', atta([{ minQty: 6, unitPrice: 180 }])); // 28% off 250
            assert.equal(deep.status, 201, deep.text);
            const tooDeep = await mine('POST', '/foods', atta([{ minQty: 6, unitPrice: 170 }])); // 32% off
            assert.equal(tooDeep.status, 400, tooDeep.text);
            assert.match(tooDeep.body.message, /more than the allowed 30%/);
        } finally {
            await settings.set('orders.bulk', { level: 'global', value: null });
        }
    });

    test('a price that is not lower than the normal price, or a bad quantity, is refused', async () => {
        assert.equal((await mine('POST', '/foods', atta([{ minQty: 6, unitPrice: 250 }]))).status, 400);
        assert.equal((await mine('POST', '/foods', atta([{ minQty: 1, unitPrice: 200 }]))).status, 400);
    });

    test('editing a size with a form that does not send slabs KEEPS them; null clears them', async () => {
        const made = (await mine('POST', '/foods', atta([{ minQty: 6, unitPrice: 240 }]))).body.data.food;
        const vid = made.variants[0].id;
        const keep = await mine('PATCH', `/foods/${made.id}`, { variantsEnabled: true, variants: [{ _id: vid, name: '5 kg pack', basePrice: 250 }] });
        assert.equal(keep.status, 200, keep.text);
        assert.deepEqual(await slabsOf(made.id), [[6, 240]], 'an older form cannot wipe a seller\'s slabs');
        const clear = await mine('PATCH', `/foods/${made.id}`, { variantsEnabled: true, variants: [{ _id: vid, name: '5 kg pack', basePrice: 250, bulkSlabs: null }] });
        assert.equal(clear.status, 200, clear.text);
        assert.deepEqual(await slabsOf(made.id), []);
    });

    test('on a live product a slab change waits for review, and the live slabs stay until it is approved', async () => {
        const live = await makeItem(store._id, { name: 'Atta', price: 250, basePrice: 250, approvalStatus: 'approved', variantsEnabled: true, variants: [{ name: '5 kg', price: 250, basePrice: 250, stockQty: 8 }] });
        const vid = String(live.variants[0]._id);
        const r = await mine('PATCH', `/foods/${live._id}`, { variantsEnabled: true, variants: [{ _id: vid, name: '5 kg', basePrice: 250, bulkSlabs: [{ minQty: 6, unitPrice: 240 }] }] });
        assert.equal(r.status, 200, r.text);
        assert.ok(r.body.data.food.review, 'a review was filed');
        assert.deepEqual(await slabsOf(live._id), [], 'customers still see no bulk price');
        const ok = await admin('PATCH', `/foods/${live._id}/approve`, {});
        assert.equal(ok.status, 200, ok.text);
        assert.deepEqual(await slabsOf(live._id), [[6, 240]]);
    });

    test('re-sending the same slabs on a live product files no review', async () => {
        const live = await makeItem(store._id, { name: 'Atta', price: 250, basePrice: 250, approvalStatus: 'approved', variantsEnabled: true, variants: [{ name: '5 kg', price: 250, basePrice: 250, stockQty: 8, bulkSlabs: [{ minQty: 6, unitPrice: 240 }] }] });
        const vid = String(live.variants[0]._id);
        const r = await mine('PATCH', `/foods/${live._id}`, { variantsEnabled: true, variants: [{ _id: vid, name: '5 kg', basePrice: 250, bulkSlabs: [{ minQty: 6, unitPrice: 240 }] }] });
        assert.equal(r.status, 200, r.text);
        assert.equal(r.body.data.food.review, null);
    });

    test('the admin form keeps slabs when it does not send them, checks them when it does', async () => {
        const live = await makeItem(store._id, { name: 'Atta', price: 250, basePrice: 250, approvalStatus: 'approved', variantsEnabled: true, variants: [{ name: '5 kg', price: 250, basePrice: 250, stockQty: 8, bulkSlabs: [{ minQty: 6, unitPrice: 240 }] }] });
        const vid = String(live.variants[0]._id);
        const keep = await admin('PATCH', `/foods/${live._id}`, { variantsEnabled: true, variants: [{ _id: vid, name: '5 kg', price: 250, basePrice: 250 }] });
        assert.equal(keep.status, 200, keep.text);
        assert.deepEqual(await slabsOf(live._id), [[6, 240]]);
        const bad = await admin('PATCH', `/foods/${live._id}`, { variantsEnabled: true, variants: [{ _id: vid, name: '5 kg', price: 250, basePrice: 250, bulkSlabs: [{ minQty: 6, unitPrice: 260 }] }] });
        assert.equal(bad.status, 400, bad.text);
        assert.deepEqual(await slabsOf(live._id), [[6, 240]], 'a refused save changes nothing');
    });

    describe('a product sold without sizes (the usual one: "Salt, 20 rupees")', () => {
        const plain = (slabs, extra = {}) => ({ name: 'Salt', variantsEnabled: false, basePrice: 20, ...(slabs === undefined ? {} : { bulkSlabs: slabs }), ...extra });
        const productSlabs = async (id) => ((await QCItem.findById(id).lean()).bulkSlabs || []).map((x) => [x.minQty, x.unitPrice]);

        test('a seller saves slabs on the product itself, sorted, and they come back', async () => {
            const r = await mine('POST', '/foods', plain([{ minQty: 24, unitPrice: 17 }, { minQty: 12, unitPrice: 18 }]));
            assert.equal(r.status, 201, r.text);
            assert.deepEqual(await productSlabs(r.body.data.food.id), [[12, 18], [24, 17]]);
            assert.deepEqual(r.body.data.food.bulkSlabs.map((x) => [x.minQty, x.unitPrice]), [[12, 18], [24, 17]]);
        });

        test('checked against the price the customer pays: a discount over the limit, or not lower than the price, is refused', async () => {
            assert.equal((await mine('POST', '/foods', plain([{ minQty: 12, unitPrice: 20 }]))).status, 400);
            const deep = await mine('POST', '/foods', plain([{ minQty: 12, unitPrice: 15 }])); // 25% off 20
            assert.equal(deep.status, 400, deep.text);
            assert.match(deep.body.message, /more than the allowed 15%/);
            assert.equal((await mine('POST', '/foods', plain([{ minQty: 12, unitPrice: 17 }]))).status, 201, '15% off is the edge');
        });

        test('the price after a discount is the one the slab is checked against', async () => {
            // MRP 25, selling 20 (20% off): a slab must be under 20, and no more than 15% under it
            const r = await mine('POST', '/foods', { name: 'Sugar', variantsEnabled: false, basePrice: 25, discountPercent: 20, bulkSlabs: [{ minQty: 6, unitPrice: 17 }] });
            assert.equal(r.status, 201, r.text);
            assert.equal((await mine('POST', '/foods', { name: 'Sugar 2', variantsEnabled: false, basePrice: 25, discountPercent: 20, bulkSlabs: [{ minQty: 6, unitPrice: 21 }] })).status, 400);
        });

        test('a form that does not send slabs keeps them; null clears them', async () => {
            const made = (await mine('POST', '/foods', plain([{ minQty: 12, unitPrice: 18 }]))).body.data.food;
            const keep = await mine('PATCH', `/foods/${made.id}`, { name: 'Salt 1kg' });
            assert.equal(keep.status, 200, keep.text);
            assert.deepEqual(await productSlabs(made.id), [[12, 18]]);
            const clear = await mine('PATCH', `/foods/${made.id}`, { bulkSlabs: null });
            assert.equal(clear.status, 200, clear.text);
            assert.deepEqual(await productSlabs(made.id), []);
        });

        test('making the product sold-by-size clears the slabs on the product (they live on the sizes then)', async () => {
            const made = (await mine('POST', '/foods', plain([{ minQty: 12, unitPrice: 18 }]))).body.data.food;
            const r = await mine('PATCH', `/foods/${made.id}`, { variantsEnabled: true, variants: [{ name: '1 kg', basePrice: 20 }, { name: '5 kg', basePrice: 90 }] });
            assert.equal(r.status, 200, r.text);
            assert.deepEqual(await productSlabs(made.id), []);
        });

        test('on a live product a slab change waits for review and shows as "Bulk prices"; the live price stays until approved', async () => {
            const live = await makeItem(store._id, { name: 'Salt', price: 20, basePrice: 20, approvalStatus: 'approved', variantsEnabled: false });
            const r = await mine('PATCH', `/foods/${live._id}`, { bulkSlabs: [{ minQty: 12, unitPrice: 18 }] });
            assert.equal(r.status, 200, r.text);
            assert.ok(r.body.data.food.review.fields.includes('bulkSlabs'), JSON.stringify(r.body.data.food.review));
            assert.deepEqual((await QCItem.findById(live._id).lean()).bulkSlabs, [], 'customers see no bulk price yet');
            assert.equal((await admin('PATCH', `/foods/${live._id}/approve`, {})).status, 200);
            assert.deepEqual(await productSlabs(live._id), [[12, 18]]);
        });

        test('the admin form checks and keeps them too', async () => {
            const made = await makeItem(store._id, { name: 'Salt', price: 20, basePrice: 20, approvalStatus: 'approved', variantsEnabled: false, bulkSlabs: [{ minQty: 12, unitPrice: 18 }] });
            const keep = await admin('PATCH', `/foods/${made._id}`, { name: 'Salt 1kg' });
            assert.equal(keep.status, 200, keep.text);
            assert.deepEqual(await productSlabs(made._id), [[12, 18]]);
            const bad = await admin('PATCH', `/foods/${made._id}`, { bulkSlabs: [{ minQty: 12, unitPrice: 25 }] });
            assert.equal(bad.status, 400, bad.text);
            assert.deepEqual(await productSlabs(made._id), [[12, 18]]);
        });
    });

    describe('what the owner menu tells the app about bulk', () => {
        test('it says whether bulk is on for this store and the discount ceiling', async () => {
            let menu = (await mine('GET', '/menu')).body.data;
            assert.deepEqual(menu.bulk, { enabled: false, maxDiscountPercent: 15 }, 'off by default');
            await settings.set('orders.bulk', { level: 'vertical', scopeId: 'quickCommerce', value: { enabled: true, minAmount: 3000, maxDiscountPercent: 25 } });
            try {
                menu = (await mine('GET', '/menu')).body.data;
                assert.deepEqual(menu.bulk, { enabled: true, maxDiscountPercent: 25 });
            } finally { await settings.set('orders.bulk', { level: 'vertical', scopeId: 'quickCommerce', value: null }); }
        });
    });
});
