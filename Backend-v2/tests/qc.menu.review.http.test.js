import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startAdminApp } from './helpers/qcAdminHarness.js';
import { makeRestaurant, makeItem, makeCategory } from './helpers/qcFactories.js';
import { signAccessToken } from '../src/core/auth/token.js';
import { AdminAccount } from '../src/core/identity/admin.model.js';
import { QCSeller } from '../src/verticals/quickCommerce/domains/restaurants/restaurant.model.js';
import { QCCategory } from '../src/verticals/quickCommerce/domains/menu/category.model.js';
import { QCItem } from '../src/verticals/quickCommerce/domains/menu/food.model.js';
import { Notification } from '../src/core/notifications/inbox.js';

const OWNER = '9811111111';

describe('QC menu: an edit of a live product or category waits for the admin while the live one keeps selling (real app, real replica set)', () => {
    let app; let sa; let a; let b; let ta;
    before(async () => { app = await startAdminApp(); await Promise.all([QCSeller.init(), QCCategory.init(), QCItem.init()]); }, { timeout: 180000 });
    after(async () => { await app?.stop(); });
    beforeEach(async () => {
        await app.db.clear();
        sa = await app.superAdmin();
        a = await makeRestaurant({ restaurantName: 'Fresh Mart', ownerPhone: OWNER });
        b = await makeRestaurant({ restaurantName: 'Somebody Else' });
        ta = signAccessToken({ userId: String(a._id), role: 'RESTAURANT' });
    });
    const mine = (method, path, body) => app.call(method, `/qc/restaurant${path}`, { token: ta, body });
    const admin = (method, path, body) => app.call(method, `/qc/admin${path}`, { token: sa.token, body });
    const sections = (r) => (r.body.data.menu?.sections ?? r.body.data.sections);

    describe('products', () => {
        let rice;
        beforeEach(async () => { rice = await makeItem(a._id, { name: 'Basmati Rice', price: 100, basePrice: 100, approvalStatus: 'approved', foodType: 'Veg' }); });

        test('a live product keeps selling as it is: the change waits, the seller sees it, the admin sees live next to new, approving puts it on file', async () => {
            const r = await mine('PATCH', `/foods/${rice._id}`, { name: 'Basmati Rice 5kg', basePrice: 130, description: 'Aged grain' });
            assert.equal(r.status, 200, r.text);
            assert.equal(r.body.data.food.name, 'Basmati Rice 5kg', 'the seller sees what they sent');
            assert.deepEqual([r.body.data.food.review.status, r.body.data.food.review.fields.sort()], ['pending', ['basePrice', 'description', 'name', 'price']]);
            const live = await QCItem.findById(rice._id).lean();
            assert.deepEqual([live.name, live.price, live.description, live.approvalStatus], ['Basmati Rice', 100, '', 'approved'], 'customers still get the old product');

            const q = await admin('GET', '/foods/pending-approvals');
            assert.equal(q.status, 200, q.text);
            const row = q.body.data.requests.find((x) => x.id === String(rice._id));
            assert.ok(row?.isEdit && row.isActionable);
            const price = row.edits.find((x) => x.key === 'price');
            assert.deepEqual([price.before, price.after], ['₹100', '₹130']);
            assert.equal(row.edits.find((x) => x.key === 'name').before, 'Basmati Rice');

            const ok = await admin('PATCH', `/foods/${rice._id}/approve`, {});
            assert.equal(ok.status, 200, ok.text);
            const now = await QCItem.findById(rice._id).lean();
            assert.deepEqual([now.name, now.price, now.basePrice, now.description, now.pendingEdit], ['Basmati Rice 5kg', 130, 130, 'Aged grain', undefined]);
            assert.equal((await admin('PATCH', `/foods/${rice._id}/approve`, {})).body.data.changed, false, 'a second approve changes nothing');
            assert.equal((await admin('GET', '/foods/pending-approvals')).body.data.requests.length, 0);
        });

        test('rejecting needs a reason, keeps the live product and shows the seller why; a new edit goes to the admin again', async () => {
            await mine('PATCH', `/foods/${rice._id}`, { basePrice: 500 });
            assert.equal((await admin('PATCH', `/foods/${rice._id}/reject`, {})).status, 400);
            const no = await admin('PATCH', `/foods/${rice._id}/reject`, { reason: 'Price too high for the zone' });
            assert.equal(no.status, 200, no.text);
            const live = await QCItem.findById(rice._id).lean();
            assert.deepEqual([live.price, live.approvalStatus, live.pendingEdit.status], [100, 'approved', 'rejected']);
            const seen = sections(await mine('GET', '/menu')).flatMap((s) => s.items).find((x) => x.id === String(rice._id));
            assert.deepEqual([seen.price, seen.review.status, seen.review.rejectionReason], [100, 'rejected', 'Price too high for the zone']);
            assert.equal((await admin('GET', '/foods/pending-approvals')).body.data.requests.length, 0, 'nothing left for the admin');
            const again = await mine('PATCH', `/foods/${rice._id}`, { basePrice: 120 });
            assert.equal(again.body.data.food.review.status, 'pending');
            assert.equal((await admin('GET', '/foods/pending-approvals')).body.data.requests.length, 1);
        });

        test('stock on / off and on / off the shelf apply at once, and re-sending the same values makes no review', async () => {
            const s = await mine('PATCH', `/foods/${rice._id}`, { isAvailable: false, isRecommended: true, isActive: false });
            assert.equal(s.status, 200, s.text);
            assert.equal(s.body.data.food.review, null);
            const live = await QCItem.findById(rice._id).lean();
            assert.deepEqual([live.isAvailable, live.isRecommended, live.isActive, live.pendingEdit], [false, true, false, undefined]);
            const same = await mine('PATCH', `/foods/${rice._id}`, { name: 'Basmati Rice', basePrice: 100, foodType: 'Veg', description: '' });
            assert.equal(same.status, 200, same.text);
            assert.equal(same.body.data.food.review, null, 'nothing changed, nothing to review');
        });

        test('putting a field back to what is live drops it from the waiting change; a delete is allowed and removes the product', async () => {
            await mine('PATCH', `/foods/${rice._id}`, { name: 'Basmati Rice 5kg', basePrice: 130 });
            const back = await mine('PATCH', `/foods/${rice._id}`, { name: 'Basmati Rice' });
            assert.deepEqual(back.body.data.food.review.fields.sort(), ['basePrice', 'price']);
            assert.equal((await mine('DELETE', `/foods/${rice._id}`)).status, 200);
            assert.equal(await QCItem.countDocuments({ _id: rice._id }), 0);
        });

        test('a new or rejected product is not live, so it is edited in place and (if rejected) goes back to pending', async () => {
            const fresh = (await mine('POST', '/foods', { name: 'Sugar', basePrice: 40, foodType: 'Veg' })).body.data.food;
            assert.equal(fresh.approvalStatus, 'pending');
            const e = await mine('PATCH', `/foods/${fresh.id}`, { name: 'Sugar 1kg' });
            assert.deepEqual([e.body.data.food.name, e.body.data.food.review], ['Sugar 1kg', null]);
            assert.equal((await QCItem.findById(fresh.id).lean()).name, 'Sugar 1kg');
            await QCItem.updateOne({ _id: fresh.id }, { $set: { approvalStatus: 'rejected', rejectionReason: 'Blurry photo' } });
            const fix = await mine('PATCH', `/foods/${fresh.id}`, { description: 'Fine grain' });
            assert.equal(fix.body.data.food.approvalStatus, 'pending');
        });

        test('bulk approve puts every waiting edit and every new product on file, and tells the seller once', async () => {
            await mine('PATCH', `/foods/${rice._id}`, { basePrice: 150 });
            await mine('POST', '/foods', { name: 'Salt', basePrice: 20, foodType: 'Veg' });
            const r = await admin('POST', '/foods/bulk-approve', {});
            assert.equal(r.status, 200, r.text);
            assert.equal(r.body.data.approved, 2);
            assert.equal((await QCItem.findById(rice._id).lean()).price, 150);
            assert.equal((await QCItem.findOne({ name: 'Salt' }).lean()).approvalStatus, 'approved');
            const inbox = (await Notification.find({ recipientType: 'RESTAURANT', recipientId: a._id }).lean()).map((n) => [n.title, n.message]);
            assert.deepEqual(inbox, [['Product approved', '2 items is now live in your store.']]);
        });

        test('a combo built from live products: an edit waits, the live combo keeps selling', async () => {
            const oil = await makeItem(a._id, { name: 'Oil', price: 80, basePrice: 80, approvalStatus: 'approved', foodType: 'Veg' });
            const body = (over = {}) => ({ name: 'Kitchen Pack', comboPrice: 150, components: [{ itemId: String(rice._id) }, { itemId: String(oil._id) }], ...over });
            const made = await mine('POST', '/combos', body());
            assert.equal(made.status, 201, made.text);
            const id = made.body.data.combo._id;
            await QCItem.updateOne({ _id: id }, { $set: { approvalStatus: 'approved' } });
            const ed = await mine('PUT', `/combos/${id}`, body({ name: 'Big Kitchen Pack', comboPrice: 160 }));
            assert.equal(ed.status, 200, ed.text);
            assert.deepEqual([ed.body.data.combo.name, ed.body.data.combo.review.status], ['Big Kitchen Pack', 'pending']);
            const live = await QCItem.findById(id).lean();
            assert.deepEqual([live.name, live.price, live.approvalStatus], ['Kitchen Pack', 150, 'approved']);
            const row = (await admin('GET', '/foods/pending-approvals')).body.data.requests.find((x) => x.id === String(id));
            assert.ok(row?.isEdit);
            assert.equal((await admin('PATCH', `/foods/${id}/approve`, {})).status, 200);
            assert.deepEqual([(await QCItem.findById(id).lean()).name, (await QCItem.findById(id).lean()).price], ['Big Kitchen Pack', 160]);
        });
    });

    describe('categories', () => {
        test('the seller sees the admin\'s categories (cannot edit or delete them) and their own; an edit of an approved own category waits', async () => {
            const global = await makeCategory({ name: 'Staples' });
            const made = (await mine('POST', '/categories', { name: 'Snacks' })).body.data.category;
            assert.equal(made.approvalStatus, 'pending');
            const list = (await mine('GET', '/categories?withCounts=true')).body.data.categories;
            const g = list.find((c) => c.id === String(global._id));
            assert.deepEqual([g.isGlobal, g.canEdit, g.canDelete], [true, false, false]);
            assert.equal((await mine('PATCH', `/categories/${global._id}`, { name: 'Hacked' })).status, 404);
            assert.equal((await mine('DELETE', `/categories/${global._id}`)).status, 404);

            assert.equal((await admin('PATCH', `/categories/${made.id}/approve`, {})).status, 200);
            const edit = await mine('PATCH', `/categories/${made.id}`, { name: 'Tasty Snacks', sortOrder: 4 });
            assert.equal(edit.status, 200, edit.text);
            assert.deepEqual([edit.body.data.category.name, edit.body.data.category.review.status], ['Tasty Snacks', 'pending']);
            const live = await QCCategory.findById(made.id).lean();
            assert.deepEqual([live.name, live.sortOrder, live.approvalStatus], ['Snacks', 4, 'approved'], 'order applies at once, the name waits');

            const q = (await admin('GET', '/categories?approvalStatus=pending')).body.data.categories.find((c) => c.id === made.id);
            assert.ok(q.isEdit);
            assert.deepEqual([q.edits[0].label, q.edits[0].before, q.edits[0].after], ['Name', 'Snacks', 'Tasty Snacks']);
            assert.equal((await admin('PATCH', `/categories/${made.id}/approve`, {})).status, 200);
            assert.equal((await QCCategory.findById(made.id).lean()).name, 'Tasty Snacks');
        });

        test('rejecting a category edit keeps the live name; deleting is allowed only when no product is in it', async () => {
            const made = (await mine('POST', '/categories', { name: 'Snacks' })).body.data.category;
            await admin('PATCH', `/categories/${made.id}/approve`, {});
            await mine('PATCH', `/categories/${made.id}`, { name: 'Big Snacks' });
            const no = await admin('PATCH', `/categories/${made.id}/reject`, { reason: 'Keep the old name' });
            assert.equal(no.status, 200, no.text);
            const seen = (await mine('GET', '/categories')).body.data.categories.find((c) => c.id === made.id);
            assert.deepEqual([seen.name, seen.review.status, seen.review.rejectionReason], ['Snacks', 'rejected', 'Keep the old name']);
            await makeItem(a._id, { categoryId: made.id, approvalStatus: 'approved' });
            assert.equal((await mine('DELETE', `/categories/${made.id}`)).status, 409, 'products inside');
            await QCItem.deleteMany({ restaurantId: a._id });
            assert.equal((await mine('DELETE', `/categories/${made.id}`)).status, 200);
        });
    });

    describe('the seller is told what the admin decided', () => {
        const inbox = async (rid = a._id) => (await Notification.find({ recipientType: 'RESTAURANT', recipientId: rid }).sort({ createdAt: 1 }).lean()).map((n) => [n.title, n.message]);

        test('a product: approved and turned down, for a new one and for a change to a live one; another store hears nothing', async () => {
            const fresh = (await mine('POST', '/foods', { name: 'Sugar', basePrice: 40, foodType: 'Veg' })).body.data.food;
            await admin('PATCH', `/foods/${fresh.id}/approve`, {});
            const live = await makeItem(a._id, { name: 'Rice', price: 100, basePrice: 100, approvalStatus: 'approved', foodType: 'Veg' });
            await mine('PATCH', `/foods/${live._id}`, { basePrice: 500 });
            await admin('PATCH', `/foods/${live._id}/reject`, { reason: 'Price too high' });
            assert.deepEqual(await inbox(), [
                ['Product approved', 'Sugar is now live in your store.'],
                ['Product changes not approved', 'Rice: Price too high'],
            ]);
            assert.deepEqual(await inbox(b._id), []);
        });

        test('a category: turned down, and a change to a live one approved', async () => {
            const cat = (await mine('POST', '/categories', { name: 'Snacks' })).body.data.category;
            await admin('PATCH', `/categories/${cat.id}/reject`, { reason: 'Duplicate of Staples' });
            const live = await makeCategory({ name: 'Dairy', restaurantId: a._id, createdByRestaurantId: a._id });
            await mine('PATCH', `/categories/${live._id}`, { name: 'Dairy and Eggs' });
            await admin('PATCH', `/categories/${live._id}/approve`, {});
            assert.deepEqual(await inbox(), [['Category not approved', 'Snacks: Duplicate of Staples'], ['Category changes approved', 'Dairy and Eggs is updated in your store.']]);
        });
    });

    describe('the admins are told when something starts waiting', () => {
        const inboxOf = async (adm) => (await Notification.find({ recipientType: 'ADMIN', recipientId: adm._id }).sort({ createdAt: 1 }).lean()).map((n) => n.title);
        beforeEach(async () => { await AdminAccount.updateOne({ _id: sa.admin._id }, { $set: { fcmTokens: ['super'] } }); });

        test('a new product, a new category, a sent-again one and the first edit of a live one are announced; further edits of the same waiting one are not', async () => {
            const p = await mine('POST', '/foods', { name: 'Sugar', basePrice: 40, foodType: 'Veg' });
            assert.equal(p.status, 201, p.text);
            await mine('PATCH', `/foods/${p.body.data.food.id}`, { description: 'Fine' }); // still waiting: nothing more
            assert.equal((await mine('POST', '/categories', { name: 'Snacks' })).status, 201);
            assert.deepEqual(await inboxOf(sa.admin), ['Product approval pending', 'Category approval pending']);

            await QCItem.updateOne({ _id: p.body.data.food.id }, { $set: { approvalStatus: 'rejected' } });
            await mine('PATCH', `/foods/${p.body.data.food.id}`, { description: 'Finer' }); // a rejected one sent again
            const live = await makeItem(a._id, { name: 'Rice', price: 100, basePrice: 100, approvalStatus: 'approved', foodType: 'Veg' });
            await mine('PATCH', `/foods/${live._id}`, { basePrice: 120 }); // first edit of a live one
            await mine('PATCH', `/foods/${live._id}`, { basePrice: 125 }); // a further edit: nothing
            await mine('PATCH', `/foods/${live._id}`, { isAvailable: false }); // instant: nothing
            assert.deepEqual(await inboxOf(sa.admin), ['Product approval pending', 'Category approval pending', 'Product approval pending', 'Product approval pending']);
        });

        test('only admins with a device and the permission are told; a sub-admin without it and one with no device are not', async () => {
            const holder = await app.makeAdmin({ permissions: ['foods'], fcmTokens: ['d1'] });
            const wrong = await app.makeAdmin({ permissions: ['customers'], fcmTokens: ['d2'] });
            const noDevice = await app.makeAdmin({ permissions: ['foods'] });
            await mine('POST', '/foods', { name: 'Sugar', basePrice: 40, foodType: 'Veg' });
            assert.equal((await inboxOf(holder.admin)).length, 1);
            assert.equal((await inboxOf(wrong.admin)).length, 0);
            assert.equal((await inboxOf(noDevice.admin)).length, 0);
        });
    });
});
