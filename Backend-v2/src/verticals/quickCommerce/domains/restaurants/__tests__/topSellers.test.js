import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestDb } from '../../../../../../tests/helpers/testDb.js';
import { makeRestaurant, oid } from '../../../../../../tests/helpers/qcFactories.js';
import { QCOrder } from '../../orders/order.model.js';
import { createPublicRestaurants } from '../publicRestaurants.service.js';

describe('top sellers come from delivered orders (real MongoDB)', () => {
    let db; let svc; let store;
    before(async () => { db = await startTestDb(); }, { timeout: 180000 });
    after(async () => { await db?.stop(); });
    beforeEach(async () => {
        await db.clear();
        svc = createPublicRestaurants();
        store = await makeRestaurant(SERVABLE);
    });

    // customers see only a store with a zone and a map position (Q48)
    const SERVABLE = { zoneId: oid(), location: { type: 'Point', coordinates: [75.86, 22.72] } };

    const day = 86_400_000;
    // minimal rows are enough: the ranking reads only the store, the status, the date and the lines
    const order = (items, over = {}) => ({ _id: oid(), restaurantId: store._id, orderStatus: 'delivered', createdAt: new Date(), items: items.map(([itemId, quantity]) => ({ itemId, quantity })), ...over });
    const seed = (...rows) => QCOrder.collection.insertMany(rows);

    test('ranked by quantity sold, with how many orders it was in', async () => {
        await seed(order([['a', 1], ['b', 5]]), order([['a', 2]]), order([['c', 1]]));
        const r = await svc.topSellers(String(store._id));
        assert.deepEqual(r.items.map((x) => [x.itemId, x.sold, x.orders]), [['b', 5, 1], ['a', 3, 2], ['c', 1, 1]]);
        assert.equal(r.days, 30);
    });

    test('cancelled and still-open orders do not count', async () => {
        await seed(order([['a', 9]], { orderStatus: 'cancelled_by_user' }), order([['b', 9]], { orderStatus: 'preparing' }), order([['c', 1]]));
        assert.deepEqual((await svc.topSellers(String(store._id))).items.map((x) => x.itemId), ['c']);
    });

    test('only the last N days, and only this store', async () => {
        await seed(
            order([['old', 9]], { createdAt: new Date(Date.now() - 40 * day) }),
            order([['other', 9]], { restaurantId: oid() }),
            order([['mine', 1]]),
        );
        assert.deepEqual((await svc.topSellers(String(store._id))).items.map((x) => x.itemId), ['mine']);
        assert.deepEqual((await svc.topSellers(String(store._id), { days: 60 })).items.map((x) => x.itemId).sort(), ['mine', 'old']);
    });

    test('limit and days are bounded; a store with no sales gets an empty list; an unknown store is 404', async () => {
        await seed(...Array.from({ length: 5 }, (_, i) => order([[`i${i}`, i + 1]])));
        assert.equal((await svc.topSellers(String(store._id), { limit: 2 })).items.length, 2);
        assert.equal((await svc.topSellers(String(store._id), { days: 9999 })).days, 90);
        assert.equal((await svc.topSellers(String(store._id), { days: -3, limit: 'x' })).days, 1);
        await db.clear();
        store = await makeRestaurant(SERVABLE);
        assert.deepEqual((await svc.topSellers(String(store._id))).items, []);
        await assert.rejects(() => svc.topSellers(String(oid())), /not found/i);
    });

    test('Q48: an approved store with no zone or no map position is not shown to customers', async () => {
        const noZone = await makeRestaurant({ location: SERVABLE.location });
        const noPin = await makeRestaurant({ zoneId: SERVABLE.zoneId });
        await assert.rejects(() => svc.topSellers(String(noZone._id)), /not found/i);
        await assert.rejects(() => svc.topSellers(String(noPin._id)), /not found/i);
        assert.equal((await svc.topSellers(String(store._id))).days, 30);
    });
});
