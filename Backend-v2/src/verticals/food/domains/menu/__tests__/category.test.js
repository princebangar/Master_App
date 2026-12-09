import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestDb } from '../../../../../../tests/helpers/testDb.js';
import { makeRestaurant, makeCategory, makeItem, insertLegacyCategory, oid } from '../../../../../../tests/helpers/foodFactories.js';
import { listPublicCategories } from '../category.service.js';

describe('customer category tree (real MongoDB)', () => {
    let db;
    before(async () => { db = await startTestDb(); }, { timeout: 180000 });
    after(async () => { await db?.stop(); });
    beforeEach(async () => { await db.clear(); });

    const names = (res) => res.categories.map((c) => c.name);
    const stock = async (category, restaurant, over = {}) => makeItem(restaurant._id, { categoryId: category._id, ...over });

    describe('which categories are listed', () => {
        test('only categories with something orderable; an empty shelf is hidden', async () => {
            const r = await makeRestaurant();
            const pizza = await makeCategory({ name: 'Pizza' });
            await makeCategory({ name: 'Empty' });
            await stock(pizza, r);
            assert.deepEqual(names(await listPublicCategories()), ['Pizza']);
        });

        test('nothing when there are no approved restaurants, or no stocked dishes at all', async () => {
            assert.deepEqual((await listPublicCategories()).categories, []);
            await makeCategory({ name: 'Lonely' });
            assert.equal((await listPublicCategories()).total, 0);
        });

        test('a dish that is not orderable does not stock its category', async () => {
            const r = await makeRestaurant();
            for (const [name, over] of [
                ['inactive', { isActive: false }],
                ['unavailable', { isAvailable: false }],
                ['pending approval', { approvalStatus: 'pending' }],
                ['rejected', { approvalStatus: 'rejected' }],
            ]) {
                const c = await makeCategory({ name });
                await stock(c, r, over);
            }
            assert.deepEqual(names(await listPublicCategories()), []);
        });

        test('a dish with no isActive / isAvailable field (older rows) counts as orderable', async () => {
            const r = await makeRestaurant();
            const c = await makeCategory({ name: 'Old' });
            const item = await stock(c, r);
            await item.collection.updateOne({ _id: item._id }, { $unset: { isActive: '', isAvailable: '' } });
            assert.deepEqual(names(await listPublicCategories()), ['Old']);
        });

        test('dishes of a restaurant that is pending or rejected do not count', async () => {
            const pending = await makeRestaurant({ status: 'pending' });
            const rejected = await makeRestaurant({ status: 'rejected' });
            const c = await makeCategory({ name: 'Hidden' });
            await stock(c, pending);
            await stock(c, rejected);
            assert.deepEqual(names(await listPublicCategories()), []);
            await stock(c, await makeRestaurant());
            assert.deepEqual(names(await listPublicCategories()), ['Hidden']);
        });

        test('a category that is inactive, pending, rejected, or a restaurant\'s private one is not shown', async () => {
            const r = await makeRestaurant();
            const cases = [
                ['inactive', { isActive: false }],
                ['pending', { approvalStatus: 'pending', isApproved: false }],
                ['rejected', { approvalStatus: 'rejected', isApproved: false }],
                ['private', { restaurantId: r._id }],
            ];
            for (const [name, over] of cases) await stock(await makeCategory({ name, ...over }), r);
            assert.deepEqual(names(await listPublicCategories()), []);
        });

        test('a category stored by the old backend with no approval fields is shown (treated as approved)', async () => {
            const r = await makeRestaurant();
            const legacy = await insertLegacyCategory({ name: 'Legacy rice' });
            await stock(legacy, r);
            assert.deepEqual(names(await listPublicCategories()), ['Legacy rice']);
        });

        test('a legacy category explicitly flagged isApproved:false is not shown', async () => {
            const r = await makeRestaurant();
            const legacy = await insertLegacyCategory({ name: 'Legacy hidden', isApproved: false });
            await stock(legacy, r);
            assert.deepEqual(names(await listPublicCategories()), []);
        });
    });

    describe('zones', () => {
        test('with a zone: that zone\'s restaurants, and global or same-zone categories only', async () => {
            const zoneA = oid();
            const zoneB = oid();
            const rA = await makeRestaurant({ zoneId: zoneA });
            const rB = await makeRestaurant({ zoneId: zoneB });
            const global = await makeCategory({ name: 'Global' });
            const onlyA = await makeCategory({ name: 'OnlyA', zoneId: zoneA });
            const onlyB = await makeCategory({ name: 'OnlyB', zoneId: zoneB });
            await stock(global, rA);
            await stock(onlyA, rA);
            await stock(onlyB, rB);
            assert.deepEqual(names(await listPublicCategories({ zoneId: String(zoneA) })).sort(), ['Global', 'OnlyA']);
            assert.deepEqual(names(await listPublicCategories({ zoneId: String(zoneB) })).sort(), ['OnlyB']);
        });

        test('a category stocked only by another zone\'s restaurant is not shown here', async () => {
            const zoneA = oid();
            const rB = await makeRestaurant({ zoneId: oid() });
            await stock(await makeCategory({ name: 'Elsewhere' }), rB);
            assert.deepEqual(names(await listPublicCategories({ zoneId: String(zoneA) })), []);
        });

        test('no zone, a blank zone or a malformed zone: only zone-less categories, all restaurants', async () => {
            const r = await makeRestaurant({ zoneId: oid() });
            const global = await makeCategory({ name: 'Global' });
            const zoned = await makeCategory({ name: 'Zoned', zoneId: oid() });
            await stock(global, r);
            await stock(zoned, r);
            for (const zoneId of [undefined, '', 'not-an-id', 42, null]) {
                assert.deepEqual(names(await listPublicCategories({ zoneId })), ['Global'], String(zoneId));
            }
        });
    });

    describe('sub-categories', () => {
        test('children are nested under their parent, and only top level is in `categories`', async () => {
            const r = await makeRestaurant();
            const rice = await makeCategory({ name: 'Rice', sortOrder: 1 });
            const biryani = await makeCategory({ name: 'Biryani', parentId: rice._id, sortOrder: 1 });
            const pulao = await makeCategory({ name: 'Pulao', parentId: rice._id, sortOrder: 2 });
            await stock(biryani, r);
            await stock(pulao, r);
            const res = await listPublicCategories();
            assert.deepEqual(names(res), ['Rice'], 'children are not listed as top level');
            assert.equal(res.total, 1);
            assert.deepEqual(res.categories[0].subCategories.map((c) => c.name), ['Biryani', 'Pulao'], 'sorted by sortOrder');
            assert.equal(String(res.categories[0].subCategories[0].parentId), String(rice._id));
        });

        test('a parent with no dishes of its own is listed because a child has some', async () => {
            const r = await makeRestaurant();
            const parent = await makeCategory({ name: 'Parent' });
            await stock(await makeCategory({ name: 'Child', parentId: parent._id }), r);
            assert.deepEqual(names(await listPublicCategories()), ['Parent']);
        });

        test('a parent with dishes and no stocked children is listed with an empty subCategories', async () => {
            const r = await makeRestaurant();
            const parent = await makeCategory({ name: 'Parent' });
            await makeCategory({ name: 'Empty child', parentId: parent._id });
            await stock(parent, r);
            const res = await listPublicCategories();
            assert.deepEqual(res.categories[0].subCategories, []);
        });

        test('a child with no dishes is not shown under a stocked parent', async () => {
            const r = await makeRestaurant();
            const parent = await makeCategory({ name: 'Parent' });
            await makeCategory({ name: 'Empty child', parentId: parent._id });
            await stock(await makeCategory({ name: 'Full child', parentId: parent._id }), r);
            assert.deepEqual((await listPublicCategories()).categories[0].subCategories.map((c) => c.name), ['Full child']);
        });

        test('a child whose parent is hidden (inactive, unapproved, deleted) is promoted to top level, not lost', async () => {
            const r = await makeRestaurant();
            const inactive = await makeCategory({ name: 'Inactive parent', isActive: false });
            const unapproved = await makeCategory({ name: 'Unapproved parent', approvalStatus: 'pending', isApproved: false });
            await stock(await makeCategory({ name: 'Orphan A', parentId: inactive._id }), r);
            await stock(await makeCategory({ name: 'Orphan B', parentId: unapproved._id }), r);
            await stock(await makeCategory({ name: 'Orphan C', parentId: oid() }), r);
            assert.deepEqual(names(await listPublicCategories()).sort(), ['Orphan A', 'Orphan B', 'Orphan C']);
        });

        test('a category that is its own parent is top level (no infinite nesting)', async () => {
            const r = await makeRestaurant();
            const c = await makeCategory({ name: 'Self' });
            await c.constructor.updateOne({ _id: c._id }, { parentId: c._id });
            await stock(c, r);
            assert.deepEqual(names(await listPublicCategories()), ['Self']);
        });

        test('two categories that are each other\'s parent do not loop or vanish', async () => {
            const r = await makeRestaurant();
            const a = await makeCategory({ name: 'A' });
            const b = await makeCategory({ name: 'B' });
            await a.constructor.updateOne({ _id: a._id }, { parentId: b._id });
            await a.constructor.updateOne({ _id: b._id }, { parentId: a._id });
            await stock(a, r);
            await stock(b, r);
            const res = await listPublicCategories();
            const all = [...res.categories, ...res.categories.flatMap((c) => c.subCategories)].map((c) => c.name).sort();
            assert.deepEqual(all, ['A', 'B']);
        });

        test('a third level is flattened to top level: only two levels are supported', async () => {
            const r = await makeRestaurant();
            const top = await makeCategory({ name: 'Top' });
            const mid = await makeCategory({ name: 'Mid', parentId: top._id });
            const leaf = await makeCategory({ name: 'Leaf', parentId: mid._id });
            await stock(mid, r);
            await stock(leaf, r);
            const res = await listPublicCategories();
            assert.deepEqual(names(res).sort(), ['Leaf', 'Top']);
            assert.deepEqual(res.categories.find((c) => c.name === 'Top').subCategories.map((c) => c.name), ['Mid']);
        });

        test('a parent in another zone does not swallow its child', async () => {
            const zone = oid();
            const r = await makeRestaurant({ zoneId: zone });
            const farParent = await makeCategory({ name: 'Far parent', zoneId: oid() });
            await stock(await makeCategory({ name: 'Near child', parentId: farParent._id }), r);
            assert.deepEqual(names(await listPublicCategories({ zoneId: String(zone) })), ['Near child']);
        });
    });

    describe('search', () => {
        let r; let rice;
        beforeEach(async () => {
            r = await makeRestaurant();
            rice = await makeCategory({ name: 'Rice' });
            await stock(await makeCategory({ name: 'Biryani', parentId: rice._id }), r);
            await stock(await makeCategory({ name: 'Pulao', parentId: rice._id }), r);
            await stock(await makeCategory({ name: 'Pizza' }), r);
        });

        test('a matching parent keeps all its children', async () => {
            const res = await listPublicCategories({ search: 'rice' });
            assert.deepEqual(names(res), ['Rice']);
            assert.equal(res.categories[0].subCategories.length, 2);
        });

        test('a matching child lists its parent with only the matching children', async () => {
            const res = await listPublicCategories({ search: 'biry' });
            assert.deepEqual(names(res), ['Rice']);
            assert.deepEqual(res.categories[0].subCategories.map((c) => c.name), ['Biryani']);
        });

        test('no match is empty; case does not matter', async () => {
            assert.deepEqual(names(await listPublicCategories({ search: 'sushi' })), []);
            assert.deepEqual(names(await listPublicCategories({ search: 'PIZZA' })), ['Pizza']);
        });

        test('regex metacharacters in the search are literal, never an error or an injection', async () => {
            for (const search of ['(', '[a-', '.*', 'a{99999}', '\\', '$where', '^']) {
                const res = await listPublicCategories({ search });
                assert.ok(Array.isArray(res.categories), search);
            }
            assert.deepEqual(names(await listPublicCategories({ search: '.*' })), [], '.* must not match everything');
        });

        test('a non-string search is ignored', async () => {
            assert.equal((await listPublicCategories({ search: { $ne: 'x' } })).total, 2);
        });
    });

    describe('ordering and paging', () => {
        beforeEach(async () => {
            const r = await makeRestaurant();
            for (const [name, sortOrder] of [['C', 3], ['A', 1], ['B', 2], ['D', 4], ['E', 5]]) {
                await stock(await makeCategory({ name, sortOrder }), r);
            }
        });

        test('sorted by sortOrder ascending', async () => {
            assert.deepEqual(names(await listPublicCategories()), ['A', 'B', 'C', 'D', 'E']);
        });

        test('pages, with the total of the whole list', async () => {
            const p1 = await listPublicCategories({ limit: '2', page: '1' });
            const p2 = await listPublicCategories({ limit: '2', page: '2' });
            const p3 = await listPublicCategories({ limit: '2', page: '3' });
            assert.deepEqual([names(p1), names(p2), names(p3)], [['A', 'B'], ['C', 'D'], ['E']]);
            assert.equal(p1.total, 5);
            assert.deepEqual((await listPublicCategories({ limit: '2', page: '9' })).categories, []);
        });

        test('nonsense limit and page are clamped, never an error', async () => {
            assert.equal((await listPublicCategories({ limit: '0' })).limit, 1000, '0 is not a usable limit: default');
            assert.equal((await listPublicCategories({ limit: '-5' })).limit, 1);
            assert.equal((await listPublicCategories({ limit: 'abc' })).limit, 1000);
            assert.equal((await listPublicCategories({ limit: '999999' })).limit, 1000);
            assert.equal((await listPublicCategories({ page: '-3' })).page, 1);
            assert.equal((await listPublicCategories({ page: 'x' })).page, 1);
        });
    });

    test('the response keeps the old shape: id, _id, name, image, foodTypeScope, zoneId, sortOrder', async () => {
        const r = await makeRestaurant();
        const c = await makeCategory({ name: 'Shape', image: 'x.png', foodTypeScope: 'Veg', sortOrder: 7 });
        await stock(c, r);
        const [got] = (await listPublicCategories()).categories;
        assert.equal(String(got.id), String(c._id));
        assert.equal(String(got._id), String(c._id));
        assert.equal(got.image, 'x.png');
        assert.equal(got.foodTypeScope, 'Veg');
        assert.equal(got.sortOrder, 7);
        assert.equal(got.zoneId, null);
        assert.equal(got.parentId, null);
    });
});
