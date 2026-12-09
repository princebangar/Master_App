import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startAdminApp } from './helpers/adminHarness.js';
import { makeRestaurant, makeItem, makeCategory } from './helpers/foodFactories.js';
import { signAccessToken } from '../src/core/auth/token.js';
import { FoodRestaurant } from '../src/verticals/food/domains/restaurants/restaurant.model.js';
import { FoodCategory } from '../src/verticals/food/domains/menu/category.model.js';
import { FoodItem } from '../src/verticals/food/domains/menu/food.model.js';
import { FoodAddon } from '../src/verticals/food/domains/menu/addon.model.js';
import { Notification } from '../src/core/notifications/inbox.js';

const OWNER = '9811111111';

describe('menu: edits to live dishes and categories wait for the admin; one dish for several outlets (real app, real replica set)', () => {
    let app; let sa; let a; let b; let other; let ta;
    before(async () => { app = await startAdminApp(); await Promise.all([FoodRestaurant.init(), FoodCategory.init(), FoodItem.init()]); }, { timeout: 180000 });
    after(async () => { await app?.stop(); });
    beforeEach(async () => {
        await app.db.clear();
        sa = await app.superAdmin();
        a = await makeRestaurant({ restaurantName: 'Spice Garden - Vijay Nagar', ownerPhone: OWNER, outletName: 'Vijay Nagar' });
        b = await makeRestaurant({ restaurantName: 'Spice Garden - Rau', ownerPhone: OWNER, outletName: 'Rau' });
        other = await makeRestaurant({ restaurantName: 'Somebody Else' });
        ta = signAccessToken({ userId: String(a._id), role: 'RESTAURANT' });
    });
    const mine = (method, path, body) => app.call(method, `/food/restaurant${path}`, { token: ta, body });
    const admin = (method, path, body) => app.call(method, `/food/admin${path}`, { token: sa.token, body });

    describe('dishes', () => {
        let dal;
        beforeEach(async () => { dal = await makeItem(a._id, { name: 'Dal', price: 100, basePrice: 100, approvalStatus: 'approved', foodType: 'Veg' }); });

        test('a live dish keeps selling as it is: the change waits, the owner sees it, the admin sees live next to new, approving puts it on file', async () => {
            const r = await mine('PATCH', `/foods/${dal._id}`, { name: 'Dal Makhani', basePrice: 130, description: 'Slow cooked' });
            assert.equal(r.status, 200, r.text);
            assert.equal(r.body.data.food.name, 'Dal Makhani', 'the owner sees what they sent');
            assert.deepEqual([r.body.data.food.review.status, r.body.data.food.review.fields.sort()], ['pending', ['basePrice', 'description', 'name', 'price']]);
            const live = await FoodItem.findById(dal._id).lean();
            assert.deepEqual([live.name, live.price, live.description, live.approvalStatus], ['Dal', 100, '', 'approved'], 'customers still get the old dish');

            const q = await admin('GET', '/foods/pending-approvals');
            assert.equal(q.status, 200, q.text);
            const row = q.body.data.requests.find((x) => x.id === String(dal._id));
            assert.ok(row?.isEdit && row.isActionable);
            const price = row.edits.find((x) => x.key === 'price');
            assert.deepEqual([price.before, price.after], ['₹100', '₹130']);
            assert.equal(row.edits.find((x) => x.key === 'name').before, 'Dal');

            const ok = await admin('PATCH', `/foods/${dal._id}/approve`, {});
            assert.equal(ok.status, 200, ok.text);
            const now = await FoodItem.findById(dal._id).lean();
            assert.deepEqual([now.name, now.price, now.basePrice, now.description, now.pendingEdit], ['Dal Makhani', 130, 130, 'Slow cooked', undefined]);
            assert.equal((await admin('PATCH', `/foods/${dal._id}/approve`, {})).body.data.changed, false, 'a second approve changes nothing');
            assert.equal((await admin('GET', '/foods/pending-approvals')).body.data.requests.length, 0);
        });

        test('rejecting needs a reason, keeps the live dish and shows the owner why; a new edit goes to the admin again', async () => {
            await mine('PATCH', `/foods/${dal._id}`, { basePrice: 500 });
            assert.equal((await admin('PATCH', `/foods/${dal._id}/reject`, {})).status, 400);
            const no = await admin('PATCH', `/foods/${dal._id}/reject`, { reason: 'Price too high for the zone' });
            assert.equal(no.status, 200, no.text);
            const live = await FoodItem.findById(dal._id).lean();
            assert.deepEqual([live.price, live.approvalStatus, live.pendingEdit.status], [100, 'approved', 'rejected']);
            const seen = (await mine('GET', '/menu')).body.data.sections.flatMap((s) => s.items).find((x) => x.id === String(dal._id));
            assert.deepEqual([seen.price, seen.review.status, seen.review.rejectionReason], [100, 'rejected', 'Price too high for the zone']);
            assert.equal((await admin('GET', '/foods/pending-approvals')).body.data.requests.length, 0, 'nothing left for the admin');
            const again = await mine('PATCH', `/foods/${dal._id}`, { basePrice: 120 });
            assert.equal(again.body.data.food.review.status, 'pending');
            assert.equal((await admin('GET', '/foods/pending-approvals')).body.data.requests.length, 1);
        });

        test('stock on / off and on / off the menu apply at once, and re-sending the same values makes no review', async () => {
            const s = await mine('PATCH', `/foods/${dal._id}`, { isAvailable: false, isRecommended: true, isActive: false });
            assert.equal(s.status, 200, s.text);
            assert.equal(s.body.data.food.review, null);
            const live = await FoodItem.findById(dal._id).lean();
            assert.deepEqual([live.isAvailable, live.isRecommended, live.isActive, live.pendingEdit], [false, true, false, undefined]);
            const same = await mine('PATCH', `/foods/${dal._id}`, { name: 'Dal', basePrice: 100, foodType: 'Veg', description: '' });
            assert.equal(same.status, 200, same.text);
            assert.equal(same.body.data.food.review, null, 'nothing changed, nothing to review');
        });

        test('putting a field back to what is live drops it from the waiting change; a delete is allowed and removes the dish', async () => {
            await mine('PATCH', `/foods/${dal._id}`, { name: 'Dal Makhani', basePrice: 130 });
            const back = await mine('PATCH', `/foods/${dal._id}`, { name: 'Dal' });
            assert.deepEqual(back.body.data.food.review.fields.sort(), ['basePrice', 'price']);
            assert.equal((await mine('DELETE', `/foods/${dal._id}`)).status, 200);
            assert.equal(await FoodItem.countDocuments({ _id: dal._id }), 0);
        });

        test('a new or rejected dish is not live, so it is edited in place and (if rejected) goes back to pending', async () => {
            const fresh = (await mine('POST', '/foods', { name: 'Raita', basePrice: 40, foodType: 'Veg' })).body.data.food;
            assert.equal(fresh.approvalStatus, 'pending');
            const e = await mine('PATCH', `/foods/${fresh.id}`, { name: 'Boondi Raita' });
            assert.deepEqual([e.body.data.food.name, e.body.data.food.review], ['Boondi Raita', null]);
            assert.equal((await FoodItem.findById(fresh.id).lean()).name, 'Boondi Raita');
            await FoodItem.updateOne({ _id: fresh.id }, { $set: { approvalStatus: 'rejected', rejectionReason: 'Blurry photo' } });
            const fix = await mine('PATCH', `/foods/${fresh.id}`, { description: 'Cool and fresh' });
            assert.equal(fix.body.data.food.approvalStatus, 'pending');
        });
    });

    describe('categories', () => {
        test('the owner sees the admin\'s categories (cannot edit or delete them) and their own; an edit of an approved own category waits', async () => {
            const global = await makeCategory({ name: 'Starters' });
            const made = (await mine('POST', '/categories', { name: 'Thalis' })).body.data.category;
            assert.equal(made.approvalStatus, 'pending');
            const list = (await mine('GET', '/categories?withCounts=true')).body.data.categories;
            const g = list.find((c) => c.id === String(global._id));
            assert.deepEqual([g.isGlobal, g.canEdit, g.canDelete], [true, false, false]);
            assert.equal((await mine('PATCH', `/categories/${global._id}`, { name: 'Hacked' })).status, 404);
            assert.equal((await mine('DELETE', `/categories/${global._id}`)).status, 404);

            assert.equal((await admin('PATCH', `/categories/${made.id}/approve`, {})).status, 200);
            const edit = await mine('PATCH', `/categories/${made.id}`, { name: 'Family Thalis', sortOrder: 4 });
            assert.equal(edit.status, 200, edit.text);
            assert.deepEqual([edit.body.data.category.name, edit.body.data.category.review.status], ['Family Thalis', 'pending']);
            const live = await FoodCategory.findById(made.id).lean();
            assert.deepEqual([live.name, live.sortOrder, live.approvalStatus], ['Thalis', 4, 'approved'], 'order applies at once, the name waits');

            const q = (await admin('GET', '/categories?approvalStatus=pending')).body.data.categories.find((c) => c.id === made.id);
            assert.ok(q.isEdit);
            assert.deepEqual([q.edits[0].label, q.edits[0].before, q.edits[0].after], ['Name', 'Thalis', 'Family Thalis']);
            assert.equal((await admin('PATCH', `/categories/${made.id}/approve`, {})).status, 200);
            assert.equal((await FoodCategory.findById(made.id).lean()).name, 'Family Thalis');
        });

        test('rejecting a category edit keeps the live name; deleting is allowed only when no dish is in it', async () => {
            const made = (await mine('POST', '/categories', { name: 'Thalis' })).body.data.category;
            await admin('PATCH', `/categories/${made.id}/approve`, {});
            await mine('PATCH', `/categories/${made.id}`, { name: 'Big Thalis' });
            const no = await admin('PATCH', `/categories/${made.id}/reject`, { reason: 'Keep the old name' });
            assert.equal(no.status, 200, no.text);
            const seen = (await mine('GET', '/categories')).body.data.categories.find((c) => c.id === made.id);
            assert.deepEqual([seen.name, seen.review.status, seen.review.rejectionReason], ['Thalis', 'rejected', 'Keep the old name']);
            await makeItem(a._id, { categoryId: made.id, approvalStatus: 'approved' });
            assert.equal((await mine('DELETE', `/categories/${made.id}`)).status, 409, 'dishes inside');
            await FoodItem.deleteMany({ restaurantId: a._id });
            assert.equal((await mine('DELETE', `/categories/${made.id}`)).status, 200);
        });
    });

    describe('one dish for several outlets', () => {
        test('the dish is created here and as a pending copy in each chosen outlet, with the category found or made there', async () => {
            const cat = (await mine('POST', '/categories', { name: 'Thalis' })).body.data.category;
            await admin('PATCH', `/categories/${cat.id}/approve`, {});
            const opts = (await mine('GET', '/menu/outlets')).body.data.outlets;
            assert.deepEqual(opts.map((o) => o.id), [String(b._id)], 'only the owner\'s other approved outlets');

            const r = await mine('POST', '/foods', { name: 'Veg Thali', basePrice: 180, foodType: 'Veg', categoryId: cat.id, outletIds: 'all' });
            assert.equal(r.status, 201, r.text);
            assert.deepEqual(r.body.data.copies.map((c) => [c.outletId, c.ok]), [[String(b._id), true]]);
            const here = await FoodItem.findOne({ restaurantId: a._id, name: 'Veg Thali' }).lean();
            const there = await FoodItem.findOne({ restaurantId: b._id, name: 'Veg Thali' }).lean();
            assert.deepEqual([here.approvalStatus, there.approvalStatus, there.price], ['pending', 'pending', 180]);
            const theirCat = await FoodCategory.findById(there.categoryId).lean();
            assert.deepEqual([String(theirCat.restaurantId), theirCat.name, theirCat.approvalStatus], [String(b._id), 'Thalis', 'pending']);
            const queue = (await admin('GET', '/foods/pending-approvals')).body.data.requests.filter((x) => x.name === 'Veg Thali');
            assert.equal(queue.length, 2, 'each outlet is approved on its own');

            const again = await mine('POST', '/foods', { name: 'Paneer Thali', basePrice: 220, foodType: 'Veg', categoryId: cat.id, outletIds: [String(b._id)] });
            assert.equal(again.status, 201, again.text);
            assert.equal((await FoodCategory.countDocuments({ restaurantId: b._id, name: 'Thalis' })), 1, 'the category made there is reused');
        });

        test('a category can be created for several outlets too; another owner outlet is refused and nothing is created', async () => {
            const r = await mine('POST', '/categories', { name: 'Combos', outletIds: 'all' });
            assert.equal(r.status, 201, r.text);
            assert.equal(await FoodCategory.countDocuments({ name: 'Combos' }), 2);
            const bad = await mine('POST', '/foods', { name: 'Sneaky', basePrice: 50, foodType: 'Veg', outletIds: [String(other._id)] });
            assert.equal(bad.status, 400);
            assert.equal(await FoodItem.countDocuments({ name: 'Sneaky' }), 0, 'checked before anything is created');
        });

        test('a copy that cannot be made (pure-veg outlet, non-veg dish) is reported and the others still go through', async () => {
            await FoodRestaurant.updateOne({ _id: b._id }, { $set: { pureVegRestaurant: true } });
            const r = await mine('POST', '/foods', { name: 'Chicken Curry', basePrice: 250, foodType: 'Non-Veg', outletIds: 'all' });
            assert.equal(r.status, 201, r.text);
            assert.equal(r.body.data.copies[0].ok, false);
            assert.match(r.body.data.copies[0].error, /pure-veg/);
            assert.equal(await FoodItem.countDocuments({ restaurantId: a._id, name: 'Chicken Curry' }), 1);
        });
    });

    describe('add-ons', () => {
        test('a new add-on waits; an edit of an approved one waits while it is still sold as approved; delete is allowed', async () => {
            const made = (await mine('POST', '/item-extras', { name: 'Extra raita', price: 30 })).body.data.addon;
            assert.equal(made.approvalStatus, 'pending');
            assert.equal((await admin('PATCH', `/item-extras/${made.id}/approve`, {})).status, 200);
            const e = await mine('PATCH', `/item-extras/${made.id}`, { price: 45, isAvailable: false });
            assert.equal(e.status, 200, e.text);
            assert.deepEqual([e.body.data.addon.price, e.body.data.addon.approvalStatus, e.body.data.addon.published.price], [45, 'pending', 30]);
            const row = await FoodAddon.findById(made.id).lean();
            assert.deepEqual([row.published.price, row.isAvailable], [30, false], 'sold at the approved price; on / off applies at once');
            const row2 = (await admin('GET', '/foods/pending-approvals')).body.data.requests.find((x) => x.id === made.id);
            assert.ok(row2?.isEdit, 'the admin sees it as a change to a live add-on');
            assert.deepEqual(row2.edits.map((x) => [x.key, x.before, x.after]), [['price', '₹30', '₹45']]);
            assert.equal((await mine('DELETE', `/item-extras/${made.id}`)).status, 200);
            assert.equal((await mine('GET', '/item-extras')).body.data.addons.length, 0);
        });

        test('an add-on can be created for several outlets too, each pending on its own; another owner outlet is refused', async () => {
            const r = await mine('POST', '/item-extras', { name: 'Papad', price: 10, outletIds: 'all' });
            assert.equal(r.status, 201, r.text);
            assert.deepEqual(r.body.data.copies.map((c) => c.ok), [true]);
            assert.equal(await FoodAddon.countDocuments({ restaurantId: b._id, approvalStatus: 'pending' }), 1);
            const bad = await mine('POST', '/item-extras', { name: 'Sneaky', price: 10, outletIds: [String(other._id)] });
            assert.equal(bad.status, 400);
            assert.equal(await FoodAddon.countDocuments({ 'draft.name': 'Sneaky' }), 0);
        });
    });

    describe('the owner is told what the admin decided', () => {
        const inbox = async (rid = a._id) => (await Notification.find({ recipientType: 'RESTAURANT', recipientId: rid }).sort({ createdAt: 1 }).lean()).map((n) => [n.title, n.message]);

        test('an item: approved and turned down, for a new one and for a change to a live one; other outlets hear nothing', async () => {
            const fresh = (await mine('POST', '/foods', { name: 'Raita', basePrice: 40, foodType: 'Veg' })).body.data.food;
            await admin('PATCH', `/foods/${fresh.id}/approve`, {});
            const live = await makeItem(a._id, { name: 'Dal', price: 100, basePrice: 100, approvalStatus: 'approved', foodType: 'Veg' });
            await mine('PATCH', `/foods/${live._id}`, { basePrice: 500 });
            await admin('PATCH', `/foods/${live._id}/reject`, { reason: 'Price too high' });
            assert.deepEqual(await inbox(), [
                ['Item approved', 'Raita is now live on your menu.'],
                ['Item changes not approved', 'Dal: Price too high'],
            ]);
            assert.deepEqual(await inbox(b._id), []);
        });

        test('a category, an add-on and an outlet change', async () => {
            const cat = (await mine('POST', '/categories', { name: 'Thalis' })).body.data.category;
            await admin('PATCH', `/categories/${cat.id}/reject`, { reason: 'Duplicate of Combos' });
            const addon = (await mine('POST', '/item-extras', { name: 'Papad', price: 10 })).body.data.addon;
            await admin('PATCH', `/item-extras/${addon.id}/approve`, {});
            assert.deepEqual(await inbox(), [['Category not approved', 'Thalis: Duplicate of Combos'], ['Add-on approved', 'Papad can now be added to your items.']]);
        });

        test('a restaurant or outlet the admin approves hears about it', async () => {
            const waiting = await makeRestaurant({ restaurantName: 'Spice Garden - Palasia', ownerPhone: OWNER, status: 'pending' });
            assert.equal((await admin('PATCH', `/restaurants/${waiting._id}/approve`, {})).status, 200);
            assert.deepEqual(await inbox(waiting._id), [['Approved as a Restaurant Partner', 'Hi Owner, Spice Garden - Palasia is approved as a Restaurant Partner. Open it from My outlets and start taking orders.']]);
        });
    });
});
