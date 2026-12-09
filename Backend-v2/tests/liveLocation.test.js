import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import mongoose from 'mongoose';
import { startTestDb } from './helpers/testDb.js';
import { createApp } from '../apps/api/app.js';
import { modules } from '../src/registry.js';
import { issueLocationToken } from '../src/core/tracking/locationSharing.js';
import { createDispatchService } from '../src/verticals/food/domains/delivery/dispatch.service.js';
import { createDispatchService as createQcDispatch } from '../src/verticals/quickCommerce/domains/delivery/dispatch.service.js';
import { createDispatch as createJobDispatch } from '../src/verticals/serviceProvider/domains/booking/dispatch.service.js';
import { FoodDeliveryPartner } from '../src/verticals/food/domains/delivery/deliveryPartner.model.js';
import { QCDeliveryPartner } from '../src/verticals/quickCommerce/domains/delivery/deliveryPartner.model.js';
import { SVWorker } from '../src/verticals/serviceProvider/domains/worker/worker.model.js';
import { TaxiDriver } from '../src/verticals/taxi/domains/people/drivers/driver.model.js';
import { signAccessToken } from '../src/core/auth/token.js';
import { saveRiderPosition } from '../src/core/tracking/riderPosition.js';

/** Live location: the background token and endpoint, the age of a fix, and who is offered work. */
const at = (lng = 75.86, lat = 22.72) => ({ type: 'Point', coordinates: [lng, lat] });

describe('live location (real app, real replica set)', () => {
    let db; let server; let root; let n = 0;
    before(async () => {
        db = await startTestDb();
        await Promise.all([FoodDeliveryPartner.init(), QCDeliveryPartner.init(), SVWorker.init()]);
        server = http.createServer(createApp({ modules, healthCheck: async () => ({ status: 'UP' }), rateLimit: false }));
        await new Promise((r) => server.listen(0, r));
        root = `http://127.0.0.1:${server.address().port}/api/v1`;
    }, { timeout: 180000 });
    after(async () => { await new Promise((r) => server?.close(r)); await db?.stop(); });
    beforeEach(async () => { await db.clear(); });

    const send = async (body) => {
        const res = await fetch(`${root}/location`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
        return { status: res.status, body: await res.json() };
    };
    const rider = (Model, over = {}) => Model.create({ phone: `95${String(++n).padStart(8, '0')}`, status: 'approved', isOnline: true, location: at(), ...over });
    const token = (kind, doc) => issueLocationToken(kind, doc._id).token;

    test('one fix updates every account the phone holds, with the time it was taken', async () => {
        const f = await rider(FoodDeliveryPartner); const q = await rider(QCDeliveryPartner);
        const r = await send({ tokens: [token('rider:food', f), token('rider:qc', q)], latitude: 22.75, longitude: 75.9, accuracy: 12, ageMs: 20_000 });
        assert.equal(r.status, 200, JSON.stringify(r.body));
        assert.equal(r.body.data.active, 2);
        for (const [Model, d] of [[FoodDeliveryPartner, f], [QCDeliveryPartner, q]]) {
            const p = await Model.findById(d._id).lean();
            assert.deepEqual(p.location.coordinates, [75.9, 22.75]);
            assert.equal(p.locationAccuracy, 12);
            const age = Date.now() - p.lastLocationAt.getTime();
            assert.ok(age >= 20_000 && age < 40_000, `age ${age}`);
        }
    });

    test('an older fix never replaces a newer one, and a very old one is ignored', async () => {
        const f = await rider(FoodDeliveryPartner); const t = [token('rider:food', f)];
        await send({ tokens: t, latitude: 22.75, longitude: 75.9 });
        await send({ tokens: t, latitude: 22.1, longitude: 75.1, ageMs: 30_000 });
        await send({ tokens: t, latitude: 22.2, longitude: 75.2, ageMs: 3_600_000 });
        assert.deepEqual((await FoodDeliveryPartner.findById(f._id).lean()).location.coordinates, [75.9, 22.75]);
    });

    test('an offline or unapproved account is not tracked, and the phone is told to stop', async () => {
        const off = await rider(FoodDeliveryPartner, { isOnline: false }); const bad = await rider(FoodDeliveryPartner, { status: 'rejected' });
        for (const d of [off, bad]) {
            const r = await send({ tokens: [token('rider:food', d)], latitude: 22.75, longitude: 75.9 });
            assert.equal(r.body.data.active, 0);
            assert.deepEqual((await FoodDeliveryPartner.findById(d._id).lean()).location.coordinates, [75.86, 22.72]);
        }
    });

    test('bad tokens and bad places are refused; a token of one kind does not work as another', async () => {
        const f = await rider(FoodDeliveryPartner);
        assert.equal((await send({ tokens: ['rider:food~nonsense.sig'], latitude: 1, longitude: 1 })).status, 401);
        assert.equal((await send({ tokens: [token('rider:food', f).replace('rider:food', 'rider:qc')], latitude: 1, longitude: 1 })).status, 401);
        assert.equal((await send({ tokens: [token('rider:food', f)], latitude: 0, longitude: 0 })).status, 400);
        assert.equal((await send({ tokens: [token('rider:food', f)], latitude: 200, longitude: 1 })).status, 400);
        assert.equal((await send({ latitude: 1, longitude: 1 })).status, 400);
    });

    test('each app can fetch its location token with its own sign-in, and that token works', async () => {
        const f = await rider(FoodDeliveryPartner); const q = await rider(QCDeliveryPartner);
        const w = await SVWorker.create({ name: 'w', phone: '9600009999', status: 'approved', city: 'Indore', address: 'x', serviceIds: [], isOnline: true, location: at() });
        const d = await TaxiDriver.collection.insertOne({ name: 'd', phone: '9700000001', approve: true, status: 'approved', isOnline: true, deletedAt: null, activeAssignments: [] });
        const asks = [['/food/delivery', f._id, 'DELIVERY_PARTNER'], ['/qc/delivery', q._id, 'DELIVERY_PARTNER'], ['/services/worker', w._id, 'WORKER'], ['/taxi/rides', d.insertedId, 'DRIVER']];
        const tokens = [];
        for (const [base, id, role] of asks) {
            const res = await fetch(`${root}${base}/location-token`, { headers: { authorization: `Bearer ${signAccessToken({ userId: String(id), role })}` } });
            const body = await res.json();
            assert.equal(res.status, 200, `${base}: ${JSON.stringify(body)}`);
            tokens.push(body.data.token);
        }
        const r = await send({ tokens, latitude: 22.75, longitude: 75.9, accuracy: 10 });
        assert.equal(r.body.data.active, 4, JSON.stringify(r.body));
        assert.ok((await SVWorker.findById(w._id).lean()).locationAt);
        assert.ok((await TaxiDriver.collection.findOne({ _id: d.insertedId })).lastLocationAt);
    });

    test('a held order gets the position and its time, and the customer map is told at once (not for a useless fix)', async () => {
        const f = await rider(FoodDeliveryPartner); const told = []; const wrote = [];
        const held = [{ _id: new mongoose.Types.ObjectId(), order_id: 'FOD-1', userId: new mongoose.Types.ObjectId(), restaurantId: new mongoose.Types.ObjectId() }];
        const Order = { find: () => ({ select: () => ({ lean: async () => held }) }), updateMany: async (_q, u) => { wrote.push(u.$set); } };
        const save = (accuracy) => saveRiderPosition({ Order, Partner: FoodDeliveryPartner, partnerId: f._id, statuses: ['picked_up'], latitude: 22.75, longitude: 75.9, accuracy, now: () => new Date(), bus: { publish: (type, p) => told.push({ type, p }) } });
        assert.equal(await save(15), true);
        assert.equal(told.length, 1); assert.equal(told[0].p.orderMongoId, String(held[0]._id)); assert.equal(told[0].p.lat, 22.75);
        assert.ok(wrote[0].lastRiderLocationAt instanceof Date);
        assert.equal(await save(2000), false);
        assert.equal(told.length, 1); assert.equal(wrote.length, 1);
    });

    for (const [name, make, Model, vertical] of [['food', createDispatchService, FoodDeliveryPartner, 'food'], ['grocery', createQcDispatch, QCDeliveryPartner, 'quickCommerce']]) {
        test(`${name}: only riders with a recent, usable position are offered an order`, async () => {
            const orderId = new mongoose.Types.ObjectId();
            const order = { _id: orderId, orderStatus: 'preparing', restaurantId: new mongoose.Types.ObjectId(), dispatch: { status: 'unassigned', offeredTo: [] } };
            const Order = { findById: () => ({ lean: async () => order }), distinct: async () => [], updateOne: async () => ({ modifiedCount: 1 }) };
            const Restaurant = { findById: () => ({ select: () => ({ lean: async () => ({ location: at(), restaurantName: 'R' }) }) }) };
            const ago = (ms) => new Date(Date.now() - ms);
            const good = await rider(Model, { vertical, lastLocationAt: ago(10_000), locationAccuracy: 20 });
            const vague = await rider(Model, { vertical, lastLocationAt: ago(10_000), locationAccuracy: 350 });
            await rider(Model, { vertical, lastLocationAt: ago(5 * 60_000), locationAccuracy: 10 }); // old
            await rider(Model, { vertical, lastLocationAt: ago(5_000), locationAccuracy: 900 }); // useless fix
            await rider(Model, { vertical, lastLocationAt: null }); // never reported
            const dispatch = make({ Order, Restaurant, Partner: Model, maxAgeOf: async () => 90_000 });
            const { offered } = await dispatch.dispatchOrder(String(orderId));
            assert.deepEqual([...offered].sort(), [String(good._id), String(vague._id)].sort());
        });
    }

    for (const [name, make, Model, vertical] of [['food', createDispatchService, FoodDeliveryPartner, 'food'], ['grocery', createQcDispatch, QCDeliveryPartner, 'quickCommerce']]) {
        test(`${name}: a cash order skips a rider at the cash limit; a prepaid order still reaches them`, async () => {
            const recent = { vertical, lastLocationAt: new Date(Date.now() - 5_000), locationAccuracy: 10 };
            const capped = await rider(Model, { ...recent, cashInHand: 500 });
            const free = await rider(Model, { ...recent, cashInHand: 100 });
            const run = async (method) => {
                const order = { _id: new mongoose.Types.ObjectId(), orderStatus: 'preparing', payment: { method }, restaurantId: new mongoose.Types.ObjectId(), dispatch: { status: 'unassigned', offeredTo: [] } };
                const Order = { findById: () => ({ lean: async () => order }), distinct: async () => [], updateOne: async () => ({ modifiedCount: 1 }) };
                const Restaurant = { findById: () => ({ select: () => ({ lean: async () => ({ location: at(), restaurantName: 'R' }) }) }) };
                const dispatch = make({ Order, Restaurant, Partner: Model, maxAgeOf: async () => 90_000, cashLimitOf: async () => 500 });
                return (await dispatch.dispatchOrder(String(order._id))).offered;
            };
            const cash = await run('cash');
            assert.ok(cash.includes(String(free._id)), 'a rider under the limit is asked');
            assert.ok(!cash.includes(String(capped._id)), 'the rider at the limit is not asked');
            assert.ok((await run('wallet')).includes(String(capped._id)), 'a prepaid order still reaches them');
        });
    }

    test('services: a worker is asked only with a recent, usable position, however recently the app was heard from', async () => {
        const serviceId = new mongoose.Types.ObjectId();
        const worker = (over) => SVWorker.create({ name: 'w', phone: `96${String(++n).padStart(8, '0')}`, status: 'approved', city: 'Indore', address: 'x', serviceIds: [serviceId], isOnline: true, location: at(), lastSeenAt: new Date(), ...over });
        const good = await worker({ locationAt: new Date(Date.now() - 30_000) });
        await worker({ locationAt: new Date(Date.now() - 8 * 60_000) });
        await worker({ locationAt: new Date(), locationAccuracy: 2000 });
        await worker({ locationAt: null });
        const dispatch = createJobDispatch({ maxAgeOf: async () => 180_000 });
        const list = await dispatch.candidates({ service: { id: serviceId }, address: { lat: 22.72, lng: 75.86 }, startsAt: new Date(), endsAt: new Date(Date.now() + 3_600_000) }, []);
        assert.deepEqual(list.map((w) => w.id), [String(good._id)]);
    });
});
