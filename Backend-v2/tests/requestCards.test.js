import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { startTestDb } from './helpers/testDb.js';
import { createEventBus, EVENTS } from '../src/core/realtime/events.js';
import { startPushRules } from '../src/core/notifications/pushRules.js';
import { signPass, readPass } from '../src/core/notifications/offerPass.js';
import { closeRequest } from '../src/core/notifications/requestClosed.js';
import { announceTransition } from '../src/engines/commerce/orders/orderEvents.js';
import { announceOffer } from '../src/verticals/food/domains/delivery/dispatchEvents.js';
import { announceOffer as announceQcOffer } from '../src/verticals/quickCommerce/domains/delivery/dispatchEvents.js';

/** What the floating request cards of the partner and rider apps are sent: the offer's details, the refuse pass and the "request closed" push. */
const quiet = { error() {}, warn() {}, info() {} };
const recorder = () => {
    const sent = []; const closed = [];
    return { sent, closed, deliver: async (to, spec) => { sent.push({ to, spec }); }, enqueue: async (targets, spec) => { closed.push({ targets, spec }); return { queued: true }; }, deliverMany: async () => ({}) };
};

describe('offer pass', () => {
    const soon = () => new Date(Date.now() + 60_000);
    test('reads back only for its own scope', () => {
        const p = signPass({ scope: 'order:food', id: 'o1', who: 'r1', expiresAt: soon() });
        assert.deepEqual(readPass('order:food', p), { id: 'o1', who: 'r1' });
        assert.equal(readPass('order:qc', p), null);
        assert.equal(readPass('sv', p), null);
    });
    test('an expired, altered or garbage pass is refused', () => {
        assert.equal(readPass('sv', signPass({ scope: 'sv', id: 'b', who: 'w', expiresAt: new Date(Date.now() - 60_000) })), null);
        const [body, sig] = signPass({ scope: 'sv', id: 'b', who: 'w', expiresAt: soon() }).split('.');
        const forged = Buffer.from(JSON.stringify({ s: 'sv', i: 'b', w: 'someone-else', e: Date.now() + 60_000 })).toString('base64url');
        assert.equal(readPass('sv', `${forged}.${sig}`), null);
        for (const bad of ['', null, undefined, 'a.b', `${body}.`, {}]) assert.equal(readPass('sv', bad), null);
    });
});

describe('request closed push', () => {
    test('silent, data only, one target per account, nothing without a target', async () => {
        const push = recorder();
        await closeRequest(push, 'DELIVERY_PARTNER', ['a', 'a', 'b', null], { kind: 'order', key: 'o1' });
        await closeRequest(push, 'DELIVERY_PARTNER', [], { kind: 'order', key: 'o1' });
        assert.equal(push.closed.length, 1);
        assert.deepEqual(push.closed[0].targets.map((t) => t.id), ['a', 'b']);
        assert.equal(push.closed[0].spec.dataOnly, true);
        assert.deepEqual(push.closed[0].spec.data, { type: 'request_closed', kind: 'order', key: 'o1' });
    });
    test('a push service that fails never breaks the caller', async () => {
        await closeRequest({ enqueue: async () => { throw new Error('down'); } }, 'WORKER', ['w'], { kind: 'job', key: 'b' });
    });
});

describe('orders: what the cards are told', () => {
    let db;
    before(async () => { db = await startTestDb(); }, { timeout: 180000 });
    after(async () => { await db?.stop(); });
    beforeEach(async () => { await db.clear(); });

    const run = async (publish) => {
        const bus = createEventBus({ log: quiet }); const push = recorder();
        startPushRules({ bus, push, log: quiet });
        publish(bus);
        await bus.idle();
        return push;
    };
    const order = () => ({
        _id: new mongoose.Types.ObjectId(), order_id: 'FOD-9', userId: new mongoose.Types.ObjectId(), restaurantId: new mongoose.Types.ObjectId(), riderEarning: 42,
        pricing: { total: 396 }, payment: { method: 'cash' }, deliveryAddress: { street: '12 MG Road', city: 'Indore', location: { type: 'Point', coordinates: [75.87, 22.73] } },
    });
    const restaurant = { restaurantName: 'Spice Hub', location: { type: 'Point', coordinates: [75.86, 22.72], area: 'Vijay Nagar', city: 'Indore' } };

    for (const [vertical, announce] of [['food', announceOffer], ['qc', announceQcOffer]]) {
        test(`${vertical}: a rider offer carries the card details and a pass for that rider only`, async () => {
            const o = order(); const rider = String(new mongoose.Types.ObjectId());
            const push = await run((bus) => announce(o, [rider], { restaurant, offerTtlMs: 60_000, bus }));
            const { spec } = push.sent[0];
            assert.equal(spec.dataOnly, true);
            const d = spec.data;
            assert.equal(d.type, 'new_order_available');
            assert.equal(d.vertical, vertical);
            assert.equal(d.pickup, 'Vijay Nagar, Indore');
            assert.equal(d.drop, '12 MG Road, Indore');
            assert.equal(d.earning, 42);
            assert.equal(d.pay, 'cash');
            assert.ok(d.km > 1 && d.km < 2, `km ${d.km}`);
            assert.ok(d.expiresInSeconds > 50 && d.expiresInSeconds <= 60);
            assert.deepEqual(readPass(`order:${vertical}`, d.pass), { id: String(o._id), who: rider });
        });
    }

    test('someone else took it: the other riders are told to close the card', async () => {
        const push = await run((bus) => bus.publish(EVENTS.RIDER_OFFER_TAKEN, { orderMongoId: 'o1', otherRiderIds: ['r2', 'r3'] }));
        assert.deepEqual(push.closed[0].targets.map((t) => `${t.type}:${t.id}`), ['DELIVERY_PARTNER:r2', 'DELIVERY_PARTNER:r3']);
    });

    test('an order that stops waiting closes the restaurant card; a cancel closes the asked riders too', async () => {
        const o = { ...order(), dispatch: { status: 'unassigned', offeredTo: [{ partnerId: 'r1', action: 'offered' }, { partnerId: 'r2', action: 'rejected' }] } };
        const push = await run((bus) => announceTransition(o, { from: 'created', to: 'cancelled_by_user', actor: { role: 'USER' }, bus }));
        const got = push.closed.map((c) => c.targets.map((t) => `${t.type}:${t.id}`).join());
        assert.deepEqual(got, [`RESTAURANT:${o.restaurantId}`, 'DELIVERY_PARTNER:r1']);
    });

    test('a later status step closes nothing', async () => {
        const push = await run((bus) => announceTransition(order(), { from: 'confirmed', to: 'preparing', actor: { role: 'RESTAURANT' }, bus }));
        assert.equal(push.closed.length, 0);
    });
});
