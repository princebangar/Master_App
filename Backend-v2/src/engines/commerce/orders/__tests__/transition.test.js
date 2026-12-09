import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { startTestDb } from '../../../../../tests/helpers/testDb.js';
import { oid } from '../../../../../tests/helpers/foodFactories.js';
import { FoodOrder, ORDER_ID_START } from '../order.model.js';
import { nextSequence, Counter } from '../../../../core/counters/counter.js';
import { transitionOrder } from '../transition.js';
import { ORDER_STATUS as S, ACTORS as A, canTransition, isTerminal } from '../orderStatus.js';

const newOrder = (over = {}) => FoodOrder.create({
    userId: oid(),
    restaurantId: oid(),
    items: [{ itemId: 'i1', name: 'Chicken Biryani', price: 280, quantity: 1 }],
    deliveryAddress: { street: '12 MG Road', city: 'Indore', state: 'MP' },
    pricing: { subtotal: 280, total: 280 },
    payment: { method: 'cash' },
    ...over,
});

const go = (order, to, role, extra = {}) => transitionOrder(FoodOrder, { orderId: String(order._id), to, actor: { role, id: String(oid()) }, ...extra });

describe('orders and transitions (real MongoDB replica set)', () => {
    let db;
    before(async () => { db = await startTestDb(); await FoodOrder.init(); }, { timeout: 180000 });
    after(async () => { await db?.stop(); });
    beforeEach(async () => { await db.clear(); });

    describe('order numbers', () => {
        test('are FOD- plus an eight digit counter, starting above every old seven-digit number', async () => {
            const a = await newOrder();
            assert.match(a.order_id, /^FOD-\d{8}$/);
            assert.equal(a.order_id, `FOD-${ORDER_ID_START}`);
            assert.equal(a.orderId, a.order_id, 'the compatibility alias is kept in step');
            assert.equal((await newOrder()).order_id, `FOD-${ORDER_ID_START + 1}`);
        });

        test('100 orders created at once get 100 different numbers and none fails', async () => {
            const made = await Promise.all(Array.from({ length: 100 }, () => newOrder()));
            assert.equal(new Set(made.map((o) => o.order_id)).size, 100);
        });

        test('an order that already has a number keeps it', async () => {
            const o = await newOrder({ order_id: 'FOD-1234567' });
            assert.equal(o.order_id, 'FOD-1234567');
            assert.equal(o.orderId, 'FOD-1234567');
        });

        test('a counter that cannot collide: nextSequence is unique and gap-free under 200 simultaneous calls', async () => {
            const nums = await Promise.all(Array.from({ length: 200 }, () => nextSequence('t:race', { start: 50 })));
            assert.equal(new Set(nums).size, 200);
            assert.equal(Math.min(...nums), 50);
            assert.equal(Math.max(...nums), 249);
        });

        test('counters are independent per key, and bad input is refused', async () => {
            assert.equal(await nextSequence('t:a', { start: 7 }), 7);
            assert.equal(await nextSequence('t:b', { start: 100 }), 100);
            assert.equal(await nextSequence('t:a', { start: 7 }), 8);
            await assert.rejects(nextSequence(''), /needs a key/);
            await assert.rejects(nextSequence('k', { start: 0 }), /positive integer/);
            await assert.rejects(nextSequence('k', { start: 1.5 }), /positive integer/);
            assert.equal(await Counter.countDocuments({ _id: 'k' }), 0, 'a refused call leaves nothing behind');
        });
    });

    describe('the order document', () => {
        test('a bad delivery point is dropped instead of breaking the 2dsphere index and the order', async () => {
            // The shapes a client really sends when it has no fix: an empty pair, or only one number.
            for (const coordinates of [[], [75.86]]) {
                const o = await newOrder({ deliveryAddress: { street: 's', city: 'c', state: 'st', location: { type: 'Point', coordinates } } });
                // What matters is what was STORED: no coordinates for the geo index to choke on.
                const stored = await FoodOrder.findById(o._id).lean();
                assert.equal(stored.deliveryAddress.location?.coordinates, undefined, JSON.stringify(coordinates));
            }
            // A value that is not a number at all is a validation error, as it always was.
            await assert.rejects(newOrder({ deliveryAddress: { street: 's', city: 'c', state: 'st', location: { type: 'Point', coordinates: ['x', 22] } } }), /Cast to/);
            const good = await newOrder({ deliveryAddress: { street: 's', city: 'c', state: 'st', location: { type: 'Point', coordinates: [75.86, 22.72] } } });
            assert.deepEqual([...good.deliveryAddress.location.coordinates], [75.86, 22.72]);
        });

        test('the handover OTP is not returned unless asked for', async () => {
            const o = await newOrder();
            await FoodOrder.updateOne({ _id: o._id }, { deliveryOtp: '4821' });
            assert.equal((await FoodOrder.findById(o._id).lean()).deliveryOtp, undefined);
            assert.equal((await FoodOrder.findById(o._id).select('+deliveryOtp').lean()).deliveryOtp, '4821');
        });

        test('an order with no items, or an unknown status, is refused', async () => {
            await assert.rejects(newOrder({ items: [] }), /items/);
            await assert.rejects(newOrder({ orderStatus: 'accepted' }), /not a valid enum value/);
        });

        test('a new order starts as `created` with empty history', async () => {
            const o = await newOrder();
            assert.equal(o.orderStatus, 'created');
            assert.deepEqual(o.statusHistory, []);
        });
    });

    describe('moving an order', () => {
        test('accept: the status moves and one history row records who, from and to', async () => {
            const o = await newOrder();
            const actorId = oid();
            const r = await transitionOrder(FoodOrder, { orderId: String(o._id), to: S.CONFIRMED, actor: { role: A.RESTAURANT, id: String(actorId) }, note: 'prep 20 min' });
            assert.equal(r.changed, true);
            assert.equal(r.from, 'created');
            assert.equal(r.order.orderStatus, 'confirmed');
            assert.equal(r.order.statusHistory.length, 1);
            const h = r.order.statusHistory[0];
            assert.deepEqual([h.byRole, String(h.byId), h.from, h.to, h.note], ['RESTAURANT', String(actorId), 'created', 'confirmed', 'prep 20 min']);
            assert.ok(h.at instanceof Date);
        });

        test('the whole journey, step by step, each by its own actor, ends delivered with 7 history rows', async () => {
            const o = await newOrder({ orderStatus: S.PENDING_PAYMENT });
            const steps = [[S.CREATED, A.SYSTEM], [S.CONFIRMED, A.RESTAURANT], [S.PREPARING, A.RESTAURANT], [S.READY_FOR_PICKUP, A.RESTAURANT],
                [S.REACHED_PICKUP, A.DELIVERY_PARTNER], [S.PICKED_UP, A.DELIVERY_PARTNER], [S.REACHED_DROP, A.DELIVERY_PARTNER], [S.DELIVERED, A.DELIVERY_PARTNER]];
            let last;
            for (const [to, role] of steps) last = await go(o, to, role);
            assert.equal(last.order.orderStatus, 'delivered');
            assert.equal(last.order.statusHistory.length, 8);
            assert.deepEqual(last.order.statusHistory.map((h) => h.to), steps.map(([to]) => to));
            assert.deepEqual(last.order.statusHistory.map((h) => h.from), ['pending_payment', ...steps.slice(0, -1).map(([to]) => to)]);
        });

        test('updatedAt moves forward', async () => {
            const o = await newOrder();
            const before = (await FoodOrder.findById(o._id).lean()).updatedAt;
            await new Promise((r) => setTimeout(r, 15));
            const { order } = await go(o, S.CONFIRMED, A.RESTAURANT);
            assert.ok(order.updatedAt > before);
        });

        test('an order saved before statusHistory existed can still be moved', async () => {
            const o = await newOrder();
            await FoodOrder.collection.updateOne({ _id: o._id }, { $unset: { statusHistory: '' } });
            const { order } = await go(o, S.CONFIRMED, A.RESTAURANT);
            assert.equal(order.statusHistory.length, 1);
        });
    });

    describe('idempotent: a double tap or a retry is success, once', () => {
        test('accepting twice: the second is changed:false and there is still ONE history row', async () => {
            const o = await newOrder();
            const first = await go(o, S.CONFIRMED, A.RESTAURANT);
            const second = await go(o, S.CONFIRMED, A.RESTAURANT);
            assert.equal(first.changed, true);
            assert.equal(second.changed, false);
            assert.equal(second.order.orderStatus, 'confirmed');
            assert.equal((await FoodOrder.findById(o._id).lean()).statusHistory.length, 1);
        });

        test('20 staff pressing Accept at the same instant: exactly one change, nineteen harmless repeats', async () => {
            const o = await newOrder();
            const results = await Promise.all(Array.from({ length: 20 }, () => go(o, S.CONFIRMED, A.RESTAURANT)));
            assert.equal(results.filter((r) => r.changed).length, 1);
            assert.equal(results.filter((r) => !r.changed).length, 19);
            assert.equal((await FoodOrder.findById(o._id).lean()).statusHistory.length, 1);
        });

        test('marking Ready twice does not dispatch twice: only the first reports changed', async () => {
            const o = await newOrder({ orderStatus: S.PREPARING });
            const rs = await Promise.all([go(o, S.READY_FOR_PICKUP, A.RESTAURANT), go(o, S.READY_FOR_PICKUP, A.RESTAURANT), go(o, S.READY_FOR_PICKUP, A.RESTAURANT)]);
            assert.equal(rs.filter((r) => r.changed).length, 1);
        });
    });

    describe('races between different actors never leave a contradiction', () => {
        // Every history row must be a legal move for the role that made it, each row must start
        // where the previous one ended, the last row must be the stored status, and nothing may
        // follow a terminal status.
        const assertConsistent = (order, label) => {
            const h = order.statusHistory;
            assert.ok(h.length >= 1, label);
            let prev = 'created';
            for (const row of h) {
                assert.equal(row.from, prev, `${label}: row from ${row.from} should follow ${prev}`);
                assert.ok(canTransition(row.byRole, row.from, row.to), `${label}: ${row.byRole} ${row.from}->${row.to} is not a legal move`);
                assert.ok(!isTerminal(prev), `${label}: moved after the terminal status ${prev}`);
                prev = row.to;
            }
            assert.equal(order.orderStatus, prev, `${label}: stored status must equal the last history row`);
            assert.equal(h.filter((r) => isTerminal(r.to)).length <= 1, true, `${label}: two terminal states`);
        };

        test('customer cancels as the restaurant rejects: exactly one cancellation wins, the other is told why', async () => {
            for (let i = 0; i < 25; i += 1) {
                const o = await newOrder();
                const rs = await Promise.allSettled([go(o, S.CANCELLED_BY_USER, A.USER), go(o, S.CANCELLED_BY_RESTAURANT, A.RESTAURANT)]);
                assert.equal(rs.filter((r) => r.status === 'fulfilled' && r.value.changed).length, 1, `round ${i}`);
                const loser = rs.find((r) => r.status === 'rejected');
                assert.ok(loser, `round ${i}: the loser must be rejected, not silently accepted`);
                assert.equal(loser.reason.statusCode, 409);
                assert.match(loser.reason.message, /already cancelled/);
                assertConsistent(await FoodOrder.findById(o._id).lean(), `round ${i}`);
            }
        });

        test('accept, reject, customer cancel and admin cancel all at once, 40 times: history is always a valid chain', async () => {
            for (let i = 0; i < 40; i += 1) {
                const o = await newOrder();
                await Promise.allSettled([
                    go(o, S.CONFIRMED, A.RESTAURANT),
                    go(o, S.CANCELLED_BY_RESTAURANT, A.RESTAURANT),
                    go(o, S.CANCELLED_BY_USER, A.USER),
                    go(o, S.CANCELLED_BY_ADMIN, A.ADMIN),
                ]);
                assertConsistent(await FoodOrder.findById(o._id).lean(), `race ${i}`);
            }
        });

        test('a timeout sweep racing a late accept: either accepted or timed out, never both as the final state', async () => {
            for (let i = 0; i < 25; i += 1) {
                const o = await newOrder();
                const rs = await Promise.allSettled([go(o, S.CONFIRMED, A.RESTAURANT), go(o, S.CANCELLED_BY_ADMIN, A.SYSTEM)]);
                const fresh = await FoodOrder.findById(o._id).lean();
                assertConsistent(fresh, `sweep ${i}`);
                assert.ok(rs.some((r) => r.status === 'fulfilled' && r.value.changed), `sweep ${i}: one of them must have won`);
            }
        });

        test('once cancelled, a late "accept" from a reconnecting restaurant is refused with the real status', async () => {
            const o = await newOrder();
            await go(o, S.CANCELLED_BY_USER, A.USER);
            await assert.rejects(go(o, S.CONFIRMED, A.RESTAURANT), (e) => e.statusCode === 409 && e.code === 'ILLEGAL_TRANSITION' && /already cancelled by user/.test(e.message));
            assert.equal((await FoodOrder.findById(o._id).lean()).orderStatus, 'cancelled_by_user');
        });

        test('two riders cannot both complete the same delivery (the second sees it already delivered)', async () => {
            const o = await newOrder({ orderStatus: S.REACHED_DROP });
            const rs = await Promise.all([go(o, S.DELIVERED, A.DELIVERY_PARTNER), go(o, S.DELIVERED, A.DELIVERY_PARTNER)]);
            assert.equal(rs.filter((r) => r.changed).length, 1);
        });
    });

    describe('who may and may not', () => {
        test('a restaurant cannot mark delivered or picked up: 403 and nothing changes', async () => {
            const o = await newOrder({ orderStatus: S.READY_FOR_PICKUP });
            await assert.rejects(go(o, S.DELIVERED, A.RESTAURANT), (e) => e.statusCode === 403);
            await assert.rejects(go(o, S.PICKED_UP, A.ADMIN), (e) => e.statusCode === 403);
            assert.equal((await FoodOrder.findById(o._id).lean()).orderStatus, 'ready_for_pickup');
        });

        test('skipping a step is a 409 that names both statuses, and changes nothing', async () => {
            const o = await newOrder();
            await assert.rejects(go(o, S.PREPARING, A.RESTAURANT), (e) => {
                assert.equal(e.statusCode, 409);
                assert.equal(e.code, 'ILLEGAL_TRANSITION');
                assert.deepEqual(e.details, { current: 'created', requested: 'preparing' });
                return true;
            });
            assert.equal((await FoodOrder.findById(o._id).lean()).orderStatus, 'created');
        });

        test('going backwards is refused', async () => {
            const o = await newOrder({ orderStatus: S.PREPARING });
            await assert.rejects(go(o, S.CONFIRMED, A.RESTAURANT), (e) => e.statusCode === 409);
        });

        test('nobody cancels once the rider has the food', async () => {
            const o = await newOrder({ orderStatus: S.PICKED_UP });
            for (const [to, role] of [[S.CANCELLED_BY_ADMIN, A.ADMIN], [S.CANCELLED_BY_USER, A.USER], [S.CANCELLED_BY_RESTAURANT, A.RESTAURANT], [S.CANCELLED_BY_ADMIN, A.SYSTEM]]) {
                await assert.rejects(go(o, to, role), (e) => e.statusCode === 409 || e.statusCode === 403, `${role} -> ${to}`);
            }
            assert.equal((await FoodOrder.findById(o._id).lean()).orderStatus, 'picked_up');
        });

        test('an unpaid order cannot be accepted by a restaurant, and a restaurant cannot even reject it', async () => {
            const o = await newOrder({ orderStatus: S.PENDING_PAYMENT });
            await assert.rejects(go(o, S.CONFIRMED, A.RESTAURANT), (e) => e.statusCode === 409);
            await assert.rejects(go(o, S.CANCELLED_BY_RESTAURANT, A.RESTAURANT), (e) => e.statusCode === 409);
            assert.equal((await go(o, S.CREATED, A.SYSTEM)).order.orderStatus, 'created');
        });

        test('scope: one restaurant cannot touch another restaurant\'s order, and cannot tell it exists (404)', async () => {
            const mine = oid();
            const o = await newOrder({ restaurantId: mine });
            await assert.rejects(go(o, S.CONFIRMED, A.RESTAURANT, { scope: { restaurantId: oid() } }), (e) => e.statusCode === 404);
            assert.equal((await go(o, S.CONFIRMED, A.RESTAURANT, { scope: { restaurantId: mine } })).changed, true);
        });

        test('scope: only the assigned rider can move a delivery', async () => {
            const riderA = oid();
            const o = await newOrder({ orderStatus: S.READY_FOR_PICKUP, dispatch: { status: 'accepted', deliveryPartnerId: riderA } });
            await assert.rejects(go(o, S.PICKED_UP, A.DELIVERY_PARTNER, { scope: { 'dispatch.deliveryPartnerId': oid() } }), (e) => e.statusCode === 404);
            assert.equal((await go(o, S.PICKED_UP, A.DELIVERY_PARTNER, { scope: { 'dispatch.deliveryPartnerId': riderA } })).order.orderStatus, 'picked_up');
        });

        test('scope: a customer can only cancel their own order', async () => {
            const me = oid();
            const o = await newOrder({ userId: me });
            await assert.rejects(go(o, S.CANCELLED_BY_USER, A.USER, { scope: { userId: oid() } }), (e) => e.statusCode === 404);
            assert.equal((await go(o, S.CANCELLED_BY_USER, A.USER, { scope: { userId: me } })).changed, true);
        });
    });

    describe('preconditions and extra fields travel with the move, atomically', () => {
        test('delivered needs the handover code verified: 409 until it is, then it goes through', async () => {
            const o = await newOrder({ orderStatus: S.REACHED_DROP, deliveryVerification: { dropOtp: { required: true, verified: false } } });
            const require = { 'deliveryVerification.dropOtp.verified': true };
            await assert.rejects(go(o, S.DELIVERED, A.DELIVERY_PARTNER, { require }), (e) => e.statusCode === 409 && e.code === 'PRECONDITION_FAILED');
            assert.equal((await FoodOrder.findById(o._id).lean()).orderStatus, 'reached_drop');
            await FoodOrder.updateOne({ _id: o._id }, { 'deliveryVerification.dropOtp.verified': true });
            assert.equal((await go(o, S.DELIVERED, A.DELIVERY_PARTNER, { require })).order.orderStatus, 'delivered');
        });

        test('extra fields are written in the same update as the status', async () => {
            const o = await newOrder({ orderStatus: S.READY_FOR_PICKUP });
            const when = new Date('2026-10-27T12:00:00Z');
            const { order } = await go(o, S.PICKED_UP, A.DELIVERY_PARTNER, { set: { 'deliveryState.currentPhase': 'en_route_to_delivery', 'deliveryState.pickedUpAt': when } });
            assert.equal(order.deliveryState.currentPhase, 'en_route_to_delivery');
            assert.deepEqual(order.deliveryState.pickedUpAt, when);
        });

        test('when the move is refused, the extra fields are NOT written', async () => {
            const o = await newOrder({ orderStatus: S.CONFIRMED });
            await assert.rejects(go(o, S.PICKED_UP, A.DELIVERY_PARTNER, { set: { 'deliveryState.currentPhase': 'at_drop' } }));
            assert.notEqual((await FoodOrder.findById(o._id).lean()).deliveryState?.currentPhase, 'at_drop');
        });
    });

    describe('hostile or malformed input', () => {
        test('a note starting with $ is stored as text, not run as an expression', async () => {
            const o = await newOrder();
            const { order } = await go(o, S.CONFIRMED, A.RESTAURANT, { note: '$orderStatus' });
            assert.equal(order.statusHistory[0].note, '$orderStatus');
            const { order: o2 } = await go(await newOrder(), S.CONFIRMED, A.RESTAURANT, { note: '$$ROOT' });
            assert.equal(o2.statusHistory[0].note, '$$ROOT');
        });

        test('a note is capped at 500 characters; a non-string note does not crash', async () => {
            const long = await go(await newOrder(), S.CONFIRMED, A.RESTAURANT, { note: 'x'.repeat(5000) });
            assert.equal(long.order.statusHistory[0].note.length, 500);
            const odd = await go(await newOrder(), S.CONFIRMED, A.RESTAURANT, { note: { $ne: 1 } });
            assert.equal(typeof odd.order.statusHistory[0].note, 'string');
        });

        test('a malformed order id is 400, an unknown one 404', async () => {
            await assert.rejects(transitionOrder(FoodOrder, { orderId: 'nope', to: S.CONFIRMED, actor: { role: A.RESTAURANT } }), (e) => e.statusCode === 400);
            await assert.rejects(transitionOrder(FoodOrder, { orderId: undefined, to: S.CONFIRMED, actor: { role: A.RESTAURANT } }), (e) => e.statusCode === 400);
            await assert.rejects(transitionOrder(FoodOrder, { orderId: String(oid()), to: S.CONFIRMED, actor: { role: A.RESTAURANT } }), (e) => e.statusCode === 404);
        });

        test('an unknown status or role is refused before touching the database', async () => {
            const o = await newOrder();
            await assert.rejects(go(o, 'accepted', A.RESTAURANT), (e) => e.statusCode === 400 && /Unknown order status/.test(e.message));
            await assert.rejects(go(o, S.CONFIRMED, 'HACKER'), (e) => e.statusCode === 403);
            await assert.rejects(transitionOrder(FoodOrder, { orderId: String(o._id), to: S.CONFIRMED }), (e) => e.statusCode === 403);
        });

        test('a malformed actor id is dropped from the history rather than failing the move', async () => {
            const o = await newOrder();
            const { order } = await transitionOrder(FoodOrder, { orderId: String(o._id), to: S.CONFIRMED, actor: { role: A.RESTAURANT, id: 'not-an-id' } });
            assert.equal(order.statusHistory[0].byId, undefined);
            assert.equal(order.orderStatus, 'confirmed');
        });

        test('the connection is the throwaway one', () => {
            assert.match(mongoose.connection.host, /127\.0\.0\.1|localhost/);
        });
    });
});
