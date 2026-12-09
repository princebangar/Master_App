import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { startAdminApp } from './helpers/qcAdminHarness.js';
import { makeRestaurant, makeItem, oid } from './helpers/qcFactories.js';
import { signAccessToken } from '../src/core/auth/token.js';
import { QCSeller as FoodRestaurant } from '../src/verticals/quickCommerce/domains/restaurants/restaurant.model.js';
import { QCItem as ItemModel } from '../src/verticals/quickCommerce/domains/menu/food.model.js';
import { fileStorage } from '../src/core/files/storage.js';

const OWNER = '9811111111';
const V = 'qc';
const photo = async (n) => {
    const buffer = await sharp({ create: { width: 40 + n, height: 40, channels: 3, background: { r: 10 * n, g: 80, b: 120 } } }).png().toBuffer();
    return (await fileStorage.put({ buffer, folder: 'dishes', visibility: 'public' })).url;
};

describe('QC menu: several photos per item (real app, real replica set)', () => {
    let app; let sa; let a; let ta; let item; let urls;
    before(async () => { app = await startAdminApp(); await Promise.all([FoodRestaurant.init(), ItemModel.init()]); }, { timeout: 180000 });
    after(async () => { await app?.stop(); });
    beforeEach(async () => {
        await app.db.clear();
        sa = await app.superAdmin();
        // customers see only a store with a zone and a map position (Q48)
        a = await makeRestaurant({ restaurantName: 'Photo Mart', ownerPhone: OWNER, zoneId: oid(), location: { type: 'Point', coordinates: [75.86, 22.72] } });
        ta = signAccessToken({ userId: String(a._id), role: 'RESTAURANT' });
        item = await makeItem(a._id, { name: 'Dal', price: 100, basePrice: 100, approvalStatus: 'approved', foodType: 'Veg', image: 'old-cover.webp' });
        urls = [await photo(1), await photo(2), await photo(3)];
    });
    const mine = (method, path, body) => app.call(method, `/${V}/restaurant${path}`, { token: ta, body });
    const admin = (method, path, body) => app.call(method, `/${V}/admin${path}`, { token: sa.token, body });
    const customerRow = async () => {
        const r = await app.call('GET', `/${V}/restaurant/restaurants/${a._id}/menu`, {});
        assert.equal(r.status, 200, r.text);
        const menu = r.body.data.menu ?? r.body.data;
        const rows = (menu.sections ?? []).flatMap((s) => s.items ?? []).concat(menu.dishes ?? [], menu.items ?? []);
        return rows.find((x) => String(x.id ?? x._id) === String(item._id));
    };

    test('an old item that holds only `image` is shown to customers as a list of one', async () => {
        const row = await customerRow();
        assert.ok(row, 'the item is on the customer menu');
        assert.equal(row.images.length, 1);
        assert.equal(row.images[0], row.image);
    });

    test('the partner sends `images`: it waits for review, the review shows ONE Photos line, approving makes images[0] the cover', async () => {
        const r = await mine('PATCH', `/foods/${item._id}`, { images: urls });
        assert.equal(r.status, 200, r.text);
        assert.deepEqual(r.body.data.food.images, urls, 'the partner sees what they sent, in order');
        assert.equal(r.body.data.food.image, urls[0], 'the cover is the first photo');
        assert.deepEqual(r.body.data.food.review.fields.sort(), ['image', 'images']);
        const live = await ItemModel.findById(item._id).lean();
        assert.deepEqual([live.image, live.images], ['old-cover.webp', []], 'customers still get the old photo');
        const row = (await admin('GET', '/foods/pending-approvals')).body.data.requests.find((x) => x.id === String(item._id));
        const lines = row.edits.filter((e) => e.kind === 'images');
        assert.deepEqual(lines.map((e) => e.key), ['images'], 'one photos line, not two');
        assert.deepEqual(lines[0].after, urls);
        assert.equal((await admin('PATCH', `/foods/${item._id}/approve`, {})).status, 200);
        const now = await ItemModel.findById(item._id).lean();
        assert.deepEqual([now.image, now.images], [urls[0], urls]);
        assert.deepEqual((await customerRow()).images, urls, 'customers now get all of them, in order');
    });

    test('sending the same photos again is not a new review; more than 6, or a link this server did not issue, is a 400', async () => {
        await ItemModel.updateOne({ _id: item._id }, { $set: { images: urls, image: urls[0] } });
        const same = await mine('PATCH', `/foods/${item._id}`, { images: urls });
        assert.ok([200, 400].includes(same.status), same.text); // an unchanged form is "Nothing to update" (400) or a no-op; never a review
        assert.ok(!(await ItemModel.findById(item._id).lean()).pendingEdit, 'nothing changed, nothing to review');
        const more = await Promise.all([4, 5, 6, 7].map(photo));
        assert.equal((await mine('PATCH', `/foods/${item._id}`, { images: [...urls, ...more] })).status, 400);
        assert.equal((await mine('PATCH', `/foods/${item._id}`, { images: ['https://evil.example.com/x.png'] })).status, 400);
    });

    test('a lone `image` (an older app) changes only the cover and keeps the other photos', async () => {
        await ItemModel.updateOne({ _id: item._id }, { $set: { images: urls, image: urls[0] } });
        const cover = await photo(9);
        assert.equal((await mine('PATCH', `/foods/${item._id}`, { image: cover })).status, 200);
        assert.equal((await admin('PATCH', `/foods/${item._id}/approve`, {})).status, 200);
        const now = await ItemModel.findById(item._id).lean();
        assert.deepEqual([now.image, now.images], [cover, [cover, urls[1], urls[2]]]);
    });

    test('the admin form: `images` on create and on patch, the cover follows the list', async () => {
        const c = await admin('POST', '/foods', { restaurantId: String(a._id), name: 'Admin Made', price: 50, basePrice: 50, foodType: 'Veg', images: urls });
        assert.equal(c.status, 201, c.text);
        assert.deepEqual([c.body.data.food.image, c.body.data.food.images], [urls[0], urls]);
        const p = await admin('PATCH', `/foods/${c.body.data.food.id}`, { images: [urls[2], urls[0]] });
        assert.equal(p.status, 200, p.text);
        assert.deepEqual([p.body.data.food.image, p.body.data.food.images], [urls[2], [urls[2], urls[0]]]);
        const cleared = await admin('PATCH', `/foods/${c.body.data.food.id}`, { images: [] });
        assert.deepEqual([cleared.body.data.food.image, cleared.body.data.food.images], ['', []]);
    });
});
