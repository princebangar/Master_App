import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestDb } from '../../../../../../tests/helpers/testDb.js';
import { makeRestaurant, makeItem, oid } from '../../../../../../tests/helpers/foodFactories.js';
import { Customer } from '../../../../../core/customers/customer.model.js';
import { FoodWishlist } from '../wishlist.model.js';
import {
    getFavorites, addFavoriteRestaurant, removeFavoriteRestaurant, addFavoriteFood, removeFavoriteFood, MAX_FAVORITES_PER_TYPE,
} from '../wishlist.service.js';

describe('wishlist (real MongoDB)', () => {
    let db; let uid; let other;
    before(async () => { db = await startTestDb(); await FoodWishlist.init(); }, { timeout: 180000 });
    after(async () => { await db?.stop(); });
    beforeEach(async () => {
        await db.clear();
        uid = String((await Customer.create({ phone: '9100000001' }))._id);
        other = String((await Customer.create({ phone: '9100000002' }))._id);
    });

    const count = (u = uid, entityType) => FoodWishlist.countDocuments({ userId: u, ...(entityType ? { entityType } : {}) });

    describe('add and remove', () => {
        test('adding returns favorited:true and stores one row', async () => {
            const r = await makeRestaurant();
            assert.deepEqual(await addFavoriteRestaurant(uid, String(r._id)), { favorited: true, entityType: 'restaurant', entityId: String(r._id) });
            assert.equal(await count(), 1);
        });

        test('a double-tapped heart: 10 simultaneous adds leave exactly one row and all succeed', async () => {
            const r = await makeRestaurant();
            const results = await Promise.all(Array.from({ length: 10 }, () => addFavoriteRestaurant(uid, String(r._id))));
            assert.ok(results.every((x) => x.favorited === true));
            assert.equal(await count(), 1);
        });

        test('removing is idempotent: removing twice, or something never added, is success', async () => {
            const r = await makeRestaurant();
            await addFavoriteRestaurant(uid, String(r._id));
            assert.equal((await removeFavoriteRestaurant(uid, String(r._id))).favorited, false);
            assert.equal((await removeFavoriteRestaurant(uid, String(r._id))).favorited, false);
            assert.equal((await removeFavoriteRestaurant(uid, String(oid()))).favorited, false);
            assert.equal(await count(), 0);
        });

        test('add then remove then add again works', async () => {
            const item = await makeItem((await makeRestaurant())._id);
            await addFavoriteFood(uid, String(item._id));
            await removeFavoriteFood(uid, String(item._id));
            await addFavoriteFood(uid, String(item._id));
            assert.equal(await count(uid, 'food'), 1);
        });

        test('restaurants and dishes with the same id do not clash (different entityType)', async () => {
            const r = await makeRestaurant();
            await addFavoriteRestaurant(uid, String(r._id));
            await FoodWishlist.create({ userId: uid, entityType: 'food', entityId: r._id });
            assert.equal(await count(), 2);
            await removeFavoriteRestaurant(uid, String(r._id));
            assert.equal(await count(uid, 'food'), 1, 'removing the restaurant leaves the dish');
        });

        test('a malformed id is 400; an id that does not exist is 404 (no junk rows)', async () => {
            await assert.rejects(addFavoriteRestaurant(uid, 'nope'), (e) => e.statusCode === 400 && /Invalid restaurant id/.test(e.message));
            await assert.rejects(addFavoriteFood(uid, ''), (e) => e.statusCode === 400 && /Invalid food id/.test(e.message));
            await assert.rejects(addFavoriteRestaurant('nope', String(oid())), (e) => e.statusCode === 400 && /Invalid user id/.test(e.message));
            await assert.rejects(addFavoriteRestaurant(uid, String(oid())), (e) => e.statusCode === 404 && e.message === 'Restaurant not found');
            await assert.rejects(addFavoriteFood(uid, String(oid())), (e) => e.statusCode === 404 && e.message === 'Dish not found');
            assert.equal(await count(), 0);
        });

        test('a pending restaurant can be favourited (it may be approved later)', async () => {
            const r = await makeRestaurant({ status: 'pending' });
            assert.equal((await addFavoriteRestaurant(uid, String(r._id))).favorited, true);
        });
    });

    describe('isolation between customers', () => {
        test('one customer\'s list never shows or affects another\'s', async () => {
            const r = await makeRestaurant();
            await addFavoriteRestaurant(uid, String(r._id));
            assert.deepEqual((await getFavorites(other)).restaurantIds, []);
            await removeFavoriteRestaurant(other, String(r._id));
            assert.equal(await count(uid), 1, 'another customer cannot remove it');
            await addFavoriteRestaurant(other, String(r._id));
            assert.equal(await count(), 1);
            assert.equal(await count(other), 1);
        });
    });

    describe('listing', () => {
        test('empty for a new customer', async () => {
            assert.deepEqual(await getFavorites(uid), { restaurantIds: [], foodIds: [], restaurants: [], foods: [] });
        });

        test('newest first, for ids and for the populated lists', async () => {
            const [a, b, c] = [await makeRestaurant(), await makeRestaurant(), await makeRestaurant()];
            for (const r of [a, b, c]) await addFavoriteRestaurant(uid, String(r._id));
            const got = await getFavorites(uid);
            assert.deepEqual(got.restaurantIds, [String(c._id), String(b._id), String(a._id)]);
            assert.deepEqual(got.restaurants.map((r) => String(r._id)), got.restaurantIds);
        });

        test('rows added in the same millisecond still have a stable newest-first order', async () => {
            const items = [];
            const r = await makeRestaurant();
            for (let i = 0; i < 5; i += 1) items.push(await makeItem(r._id));
            const stamp = new Date();
            await FoodWishlist.insertMany(items.map((it) => ({ userId: uid, entityType: 'food', entityId: it._id, createdAt: stamp })));
            const first = (await getFavorites(uid)).foodIds;
            const second = (await getFavorites(uid)).foodIds;
            assert.deepEqual(first, second);
            assert.equal(first.length, 5);
        });

        test('the heart ids stay even when the restaurant is deleted, unapproved or rejected; the populated list drops it', async () => {
            const live = await makeRestaurant();
            const deleted = await makeRestaurant();
            const rejected = await makeRestaurant();
            for (const r of [live, deleted, rejected]) await addFavoriteRestaurant(uid, String(r._id));
            await deleted.deleteOne();
            await rejected.updateOne({ status: 'rejected' });
            const got = await getFavorites(uid);
            assert.equal(got.restaurantIds.length, 3, 'ids keep the heart filled');
            assert.deepEqual(got.restaurants.map((r) => String(r._id)), [String(live._id)]);
        });

        test('a saved dish carries its store name, and what the app needs to decide if it must be chosen first', async () => {
            const r = await makeRestaurant();
            const item = await makeItem(r._id);
            await addFavoriteFood(uid, String(item._id));
            const [f] = (await getFavorites(uid)).foods;
            assert.equal(f.restaurantName, r.restaurantName);
            assert.ok('variantsEnabled' in f || 'variants' in f);
            assert.ok(Array.isArray(f.addonIds));
        });

        test('the same holds for dishes: only approved dishes are populated', async () => {
            const r = await makeRestaurant();
            const ok = await makeItem(r._id);
            const pending = await makeItem(r._id, { approvalStatus: 'pending' });
            for (const i of [ok, pending]) await addFavoriteFood(uid, String(i._id));
            const got = await getFavorites(uid);
            assert.equal(got.foodIds.length, 2);
            assert.deepEqual(got.foods.map((f) => String(f._id)), [String(ok._id)]);
        });

        test('only the listed fields are returned (no owner phone, bank details or password hash)', async () => {
            const r = await makeRestaurant({ ownerPhone: '9876500000', accountNumber: '111222333', portalPassword: 'hash' });
            await addFavoriteRestaurant(uid, String(r._id));
            const [got] = (await getFavorites(uid)).restaurants;
            for (const secret of ['ownerPhone', 'accountNumber', 'portalPassword', 'panNumber', 'fcmTokens', 'ownerEmail']) {
                assert.equal(secret in got, false, `${secret} must not be exposed to customers`);
            }
            assert.ok(got.restaurantName);
        });

        test('a malformed customer id is 400', async () => {
            await assert.rejects(getFavorites('nope'), (e) => e.statusCode === 400);
        });
    });

    describe('the cap', () => {
        test('a customer cannot save more than the cap, and the extra is refused cleanly', async () => {
            await FoodWishlist.insertMany(Array.from({ length: MAX_FAVORITES_PER_TYPE }, () => ({ userId: uid, entityType: 'restaurant', entityId: oid() })));
            const r = await makeRestaurant();
            await assert.rejects(addFavoriteRestaurant(uid, String(r._id)), (e) => e.statusCode === 400 && /up to 500/.test(e.message));
            assert.equal(await count(uid, 'restaurant'), MAX_FAVORITES_PER_TYPE, 'the refused row is not left behind');
        });

        test('the cap is per type: a full restaurant list does not block dishes', async () => {
            await FoodWishlist.insertMany(Array.from({ length: MAX_FAVORITES_PER_TYPE }, () => ({ userId: uid, entityType: 'restaurant', entityId: oid() })));
            const item = await makeItem((await makeRestaurant())._id);
            assert.equal((await addFavoriteFood(uid, String(item._id))).favorited, true);
        });

        test('simultaneous adds at the edge never push the total over the cap', async () => {
            await FoodWishlist.insertMany(Array.from({ length: MAX_FAVORITES_PER_TYPE - 2 }, () => ({ userId: uid, entityType: 'restaurant', entityId: oid() })));
            const rs = await Promise.all(Array.from({ length: 6 }, () => makeRestaurant()));
            await Promise.allSettled(rs.map((r) => addFavoriteRestaurant(uid, String(r._id))));
            const total = await count(uid, 'restaurant');
            assert.ok(total <= MAX_FAVORITES_PER_TYPE, `total ${total} must not exceed the cap`);
        });
    });
});
