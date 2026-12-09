import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { startTestDb } from '../../../../tests/helpers/testDb.js';
import { createPushService, createTokenRegistry, modelTokenSource, buildMessage, PushOutbox } from '../push.js';
import { startPushRules } from '../pushRules.js';
import { tellAccount, payoutWords } from '../accountNotice.js';
import { Notification } from '../inbox.js';
import { Customer } from '../../customers/customer.model.js';
import { FoodRestaurant } from '../../../verticals/food/domains/restaurants/restaurant.model.js';
import { FoodDeliveryPartner } from '../../../verticals/food/domains/delivery/deliveryPartner.model.js';
import { createEventBus, EVENTS } from '../../realtime/events.js';
import { classifyError, loadServiceAccount, createTransportFromEnv, createLogTransport, createFirebaseTransport } from '../fcm.js';

const quiet = { error() {}, warn() {}, info() {}, debug() {} };
let db;
before(async () => { db = await startTestDb(); await Promise.all([PushOutbox.init(), Notification.init(), Customer.init(), FoodRestaurant.init(), FoodDeliveryPartner.init()]); });
after(() => db.stop());
beforeEach(() => db.clear());

/** A scriptable FCM: `plan(token)` answers each token; every call is recorded. */
const fakeTransport = (plan = () => ({ ok: true })) => {
    const t = { configured: true, name: 'fake', calls: [], messages: [] };
    t.sendEach = async (messages) => { t.calls.push(messages.map((m) => m.token)); t.messages.push(...messages); return messages.map((m) => plan(m.token)); };
    return t;
};
const permanentlyDead = { ok: false, error: { code: 'messaging/registration-token-not-registered', message: 'gone' } };
const transient = { ok: false, error: { code: 'messaging/server-unavailable', message: 'try later' } };

const world = async () => {
    const customer = await Customer.create({ phone: '9400000401', name: 'Asha', fcmTokens: ['c-web'], fcmTokenMobile: ['c-mob'] });
    const restaurant = await FoodRestaurant.create({ restaurantName: 'R', ownerName: 'O', ownerPhone: '9800000401', status: 'approved', fcmTokens: ['r-web'], fcmTokenMobile: ['r-mob'] });
    const rider = await FoodDeliveryPartner.create({ phone: '9877000401', name: 'Imran', status: 'approved', fcmTokens: ['d-1', 'd-2'] });
    return { customer, restaurant, rider };
};
const registry = () => {
    const r = createTokenRegistry();
    r.register('USER', modelTokenSource(Customer));
    r.register('RESTAURANT', modelTokenSource(FoodRestaurant));
    r.register('DELIVERY_PARTNER', modelTokenSource(FoodDeliveryPartner, ['fcmTokens']));
    return r;
};
const service = (transport, extra = {}) => createPushService({ transport, registry: registry(), log: quiet, ...extra });

describe('the FCM message the apps read', () => {
    test('notification + flat string data with the keys firebaseMessaging.js and the service worker use', () => {
        const m = buildMessage('RESTAURANT', 'tok', { title: 'New order received', message: 'Order #1', link: '/restaurant/orders/abc', notificationId: 'n1', data: { orderId: 'FOD-1', orderMongoId: 'abc', type: 'new_order', n: 5 }, imageUrl: 'https://x/i.png' });
        assert.equal(m.token, 'tok');
        assert.deepEqual(m.notification, { title: 'New order received', body: 'Order #1', imageUrl: 'https://x/i.png' });
        for (const k of ['title', 'body', 'notificationId', 'orderId', 'orderMongoId', 'targetUrl', 'link', 'type']) assert.equal(typeof m.data[k], 'string', k);
        assert.equal(m.data.targetUrl, '/restaurant/orders/abc');
        assert.equal(m.data.n, '5');
        assert.equal(m.android.priority, 'high');
    });

    test('a data-only message (a restaurant new order) has no notification block, so the app itself handles it and rings', () => {
        const m = buildMessage('RESTAURANT', 'tok', { title: 'New order received', message: 'Order #1', dataOnly: true, data: { type: 'new_order', orderId: 'FOD-1', orderMongoId: 'abc', itemCount: 2, total: 396 } });
        assert.equal(m.notification, undefined);
        assert.equal(m.android.notification, undefined);
        assert.equal(m.android.priority, 'high');
        assert.equal(m.data.ring, '1');
        assert.equal(m.data.type, 'new_order');
        assert.equal(m.data.total, '396');
        assert.equal(m.data.title, 'New order received');
        for (const v of Object.values(m.data)) assert.equal(typeof v, 'string');
    });
    test('without dataOnly the message keeps its notification block and has no ring flag', () => {
        const m = buildMessage('RESTAURANT', 'tok', { title: 'x', message: 'y', data: { type: 'order_status' } });
        assert.ok(m.notification);
        assert.equal(m.data.ring, undefined);
    });

    test('each role falls back to its own app home, and linkByRole wins', () => {
        assert.equal(buildMessage('DELIVERY_PARTNER', 't', { title: 'x' }).data.targetUrl, '/delivery');
        assert.equal(buildMessage('RESTAURANT', 't', { title: 'x' }).data.targetUrl, '/restaurant');
        assert.equal(buildMessage('USER', 't', { title: 'x' }).data.targetUrl, '/');
        assert.equal(buildMessage('USER', 't', { title: 'x', link: '/a', linkByRole: { USER: '/b' } }).data.targetUrl, '/b');
    });

    test('a short-lived offer carries a short TTL', () => {
        const m = buildMessage('DELIVERY_PARTNER', 't', { title: 'x', ttlSeconds: 60 });
        assert.equal(m.android.ttl, 60_000);
        assert.equal(m.webpush.headers.TTL, '60');
    });
});

describe('sending', () => {
    test('one inbox row and one multi-token push to every device of the account', async () => {
        const { customer } = await world();
        const t = fakeTransport();
        const push = service(t);
        const r = await push.deliver({ type: 'USER', id: customer._id }, { title: 'Order confirmed', message: 'ok', link: '/orders/1', category: 'order', dedupeKey: 'k1' });
        await push.flush();
        assert.equal(r.inbox, true);
        assert.equal(await Notification.countDocuments({ recipientType: 'USER', recipientId: customer._id }), 1);
        assert.equal(t.calls.length, 1, 'one transport call');
        assert.deepEqual(t.calls[0].sort(), ['c-mob', 'c-web']);
        const row = await PushOutbox.findOne().lean();
        assert.equal(row.status, 'sent');
        assert.equal(row.sentCount, 2);
        assert.ok(t.messages[0].data.notificationId, 'the push carries the inbox row id');
    });

    test('the same event twice is one inbox row and one push', async () => {
        const { customer } = await world();
        const t = fakeTransport();
        const push = service(t);
        const spec = { title: 'Order confirmed', dedupeKey: 'order-status:o1:confirmed' };
        await push.deliver({ type: 'USER', id: customer._id }, spec);
        const again = await push.deliver({ type: 'USER', id: customer._id }, spec);
        await push.flush();
        assert.equal(again.push.reason, 'duplicate');
        assert.equal(t.calls.length, 1);
        assert.equal(await Notification.countDocuments({}), 1);
    });

    test('an account with no device still gets its inbox row and no push error', async () => {
        const c = await Customer.create({ phone: '9400000402', name: 'NoApp' });
        const t = fakeTransport();
        const push = service(t);
        await push.deliver({ type: 'USER', id: c._id }, { title: 'Hello' });
        await push.flush();
        assert.equal(t.calls.length, 0);
        assert.equal(await Notification.countDocuments({ recipientId: c._id }), 1);
        assert.equal((await PushOutbox.findOne().lean()).status, 'sent');
    });

    test('push not configured: log-only, nothing queued, the inbox row is still written', async () => {
        const { customer } = await world();
        const push = service(createLogTransport({ log: quiet }));
        const r = await push.deliver({ type: 'USER', id: customer._id }, { title: 'Hello' });
        assert.equal(r.inbox, true);
        assert.equal(r.push.queued, false);
        assert.equal(r.push.reason, 'push_disabled');
        assert.equal(await PushOutbox.countDocuments({}), 0);
        assert.equal(await Notification.countDocuments({}), 1);
    });

    test('a broadcast to many accounts is chunked into jobs and reaches every device once', async () => {
        const rows = await Customer.insertMany(Array.from({ length: 5 }, (_, i) => ({ phone: `94000005${i}0`, name: `C${i}`, fcmTokens: [`t${i}`] })));
        const t = fakeTransport();
        const push = service(t);
        const r = await push.deliverMany(rows.map((c) => ({ type: 'USER', id: c._id })), { title: 'Sale', message: 'Half price', category: 'broadcast' }, { dedupeKey: 'broadcast:b1' });
        await push.flush();
        assert.equal(r.jobs, 1);
        assert.deepEqual(t.calls.flat().sort(), ['t0', 't1', 't2', 't3', 't4']);
        const again = await push.deliverMany(rows.map((c) => ({ type: 'USER', id: c._id })), { title: 'Sale' }, { dedupeKey: 'broadcast:b1' });
        assert.equal(again.jobs, 0, 'a retried broadcast request does not push twice');
    });
});

describe('dead tokens are pruned', () => {
    test('an unregistered token is removed from the account that owned it; the good ones stay', async () => {
        const { restaurant } = await world();
        const t = fakeTransport((tok) => (tok === 'r-web' ? permanentlyDead : { ok: true }));
        const push = service(t);
        await push.deliver({ type: 'RESTAURANT', id: restaurant._id }, { title: 'New order received' });
        await push.flush();
        const after = await FoodRestaurant.findById(restaurant._id).lean();
        assert.deepEqual(after.fcmTokens, []);
        assert.deepEqual(after.fcmTokenMobile, ['r-mob']);
        const row = await PushOutbox.findOne().lean();
        assert.equal(row.prunedCount, 1);
        assert.equal(row.sentCount, 1);
        assert.equal(row.status, 'sent', 'a dead token is not retried');
    });

    test('pruning only touches the right account, even for a shared token string', async () => {
        const { rider } = await world();
        const other = await FoodDeliveryPartner.create({ phone: '9877000402', name: 'Other', status: 'approved', fcmTokens: ['d-1'] });
        const t = fakeTransport((tok) => (tok === 'd-1' ? permanentlyDead : { ok: true }));
        const push = service(t);
        await push.deliver({ type: 'DELIVERY_PARTNER', id: rider._id }, { title: 'New delivery request' });
        await push.flush();
        assert.deepEqual((await FoodDeliveryPartner.findById(rider._id).lean()).fcmTokens, ['d-2']);
        assert.deepEqual((await FoodDeliveryPartner.findById(other._id).lean()).fcmTokens, ['d-1']);
    });

    test('an invalid-argument that blames the payload does not delete tokens', () => {
        assert.equal(classifyError({ code: 'messaging/invalid-argument', message: 'Invalid JSON payload received' }), 'permanent');
        assert.equal(classifyError({ code: 'messaging/invalid-argument', message: 'The registration token is not a valid FCM registration token' }), 'invalid_token');
        assert.equal(classifyError({ code: 'messaging/registration-token-not-registered' }), 'invalid_token');
        assert.equal(classifyError({ code: 'messaging/server-unavailable' }), 'transient');
        assert.equal(classifyError({ code: 'weird' }), 'permanent');
    });
});

describe('retries with backoff', () => {
    test('a transient failure is retried only for the devices that missed it, with growing delays, then stops', async () => {
        const { customer } = await world();
        let clock = new Date('2026-01-01T00:00:00Z');
        const now = () => new Date(clock);
        let failTill = 99;
        const t = fakeTransport((tok) => (tok === 'c-mob' && failTill-- > 0 ? transient : { ok: true }));
        const push = service(t, { now, backoffBaseMs: 30_000, maxAttempts: 4 });
        await push.deliver({ type: 'USER', id: customer._id }, { title: 'Out for delivery' });
        await push.flush();

        let row = await PushOutbox.findOne().lean();
        assert.equal(row.status, 'pending');
        assert.equal(row.attempts, 1);
        assert.deepEqual(row.tokens.map((x) => x.token), ['c-mob'], 'only the failed device is owed');
        assert.equal(row.nextAttemptAt.getTime() - clock.getTime(), 30_000);

        assert.equal(await push.drain(), 0, 'not due yet');
        clock = new Date(clock.getTime() + 30_000);
        assert.equal(await push.drain(), 1);
        assert.deepEqual(t.calls.at(-1), ['c-mob'], 'the retry does not resend to c-web');
        row = await PushOutbox.findOne().lean();
        assert.equal(row.attempts, 2);
        assert.equal(row.nextAttemptAt.getTime() - clock.getTime(), 60_000, 'delay doubles');

        clock = new Date(clock.getTime() + 60_000); await push.drain();
        clock = new Date(clock.getTime() + 120_000); await push.drain();
        row = await PushOutbox.findOne().lean();
        assert.equal(row.status, 'dead');
        assert.equal(row.attempts, 4);
        assert.ok(row.finishedAt);
        clock = new Date(clock.getTime() + 3_600_000);
        assert.equal(await push.drain(), 0, 'a dead job is never retried');
    });

    test('a retry that succeeds finishes the job', async () => {
        const { customer } = await world();
        let clock = new Date('2026-01-01T00:00:00Z');
        let ok = false;
        const t = fakeTransport(() => (ok ? { ok: true } : transient));
        const push = service(t, { now: () => new Date(clock) });
        await push.deliver({ type: 'USER', id: customer._id }, { title: 'x' });
        await push.flush();
        ok = true; clock = new Date(clock.getTime() + 31_000);
        await push.drain();
        const row = await PushOutbox.findOne().lean();
        assert.equal(row.status, 'sent');
        assert.deepEqual(row.tokens, []);
    });

    test('a transport that throws is a retry, not a crash; a worker that died mid-send is picked up after its lease', async () => {
        const { customer } = await world();
        let clock = new Date('2026-01-01T00:00:00Z');
        const t = { configured: true, sendEach: async () => { throw new Error('socket hang up'); } };
        const push = service(t, { now: () => new Date(clock) });
        await push.deliver({ type: 'USER', id: customer._id }, { title: 'x' });
        await push.flush();
        assert.equal((await PushOutbox.findOne().lean()).status, 'pending');

        await PushOutbox.updateOne({}, { $set: { status: 'sending', leaseUntil: new Date(clock.getTime() + 60_000) } });
        assert.equal(await push.drain(), 0, 'someone else holds the lease');
        clock = new Date(clock.getTime() + 61_000);
        t.sendEach = async (m) => m.map(() => ({ ok: true }));
        assert.equal(await push.drain(), 1);
        assert.equal((await PushOutbox.findOne().lean()).status, 'sent');
    });

    test('two sweeps racing for one job send it once', async () => {
        const { customer } = await world();
        const clock = new Date('2026-01-01T00:00:00Z');
        const t = fakeTransport(() => transient);
        const push = service(t, { now: () => new Date(clock) });
        await push.deliver({ type: 'USER', id: customer._id }, { title: 'x' });
        await push.flush();
        const before = t.calls.length;
        await PushOutbox.updateOne({}, { $set: { nextAttemptAt: clock } });
        const [a, b] = await Promise.all([push.attempt((await PushOutbox.findOne())._id), push.attempt((await PushOutbox.findOne())._id)]);
        assert.equal([a, b].filter(Boolean).length, 1);
        assert.equal(t.calls.length, before + 1);
    });
});

describe('push rules: domain event -> inbox + push per role', () => {
    const setup = async () => {
        const w = await world();
        const bus = createEventBus({ log: quiet });
        const t = fakeTransport();
        const push = service(t);
        startPushRules({ bus, push, log: quiet });
        const settle = async () => { await bus.idle(); await push.flush(); };
        return { ...w, bus, t, push, settle };
    };
    const order = (w) => ({ orderMongoId: 'm1', orderId: 'FOD-1', userId: String(w.customer._id), restaurantId: String(w.restaurant._id), riderId: String(w.rider._id) });

    test('new order -> the restaurant only, with the restaurant order link', async () => {
        const w = await setup();
        w.bus.publish(EVENTS.ORDER_PLACED, { ...order(w), total: 320, itemCount: 2 });
        await w.settle();
        assert.deepEqual(w.t.calls.flat().sort(), ['r-mob', 'r-web']);
        const m = w.t.messages[0];
        // data-only on purpose: the restaurant app's own service rings and opens full screen, even when the app is closed
        assert.equal(m.notification, undefined);
        assert.equal(m.data.title, 'New order received');
        assert.equal(m.data.ring, '1');
        assert.equal(m.data.itemCount, '2');
        assert.equal(m.data.total, '320');
        assert.equal(m.data.targetUrl, '/restaurant/orders/m1');
        assert.equal(m.data.type, 'new_order');
        assert.equal(await Notification.countDocuments({ recipientType: 'RESTAURANT' }), 1);
        assert.equal(await Notification.countDocuments({ recipientType: 'USER' }), 0);
    });

    test('status changes -> the customer; a customer cancel also tells the restaurant and the rider', async () => {
        const w = await setup();
        w.bus.publish(EVENTS.ORDER_STATUS_CHANGED, { ...order(w), from: 'confirmed', to: 'preparing' });
        await w.settle();
        assert.deepEqual(w.t.calls.flat().sort(), ['c-mob', 'c-web']);
        assert.match(w.t.messages[0].notification.title, /Preparing your order/);

        w.t.calls.length = 0;
        w.bus.publish(EVENTS.ORDER_STATUS_CHANGED, { ...order(w), from: 'preparing', to: 'cancelled_by_user' });
        await w.settle();
        const sent = w.t.calls.flat();
        for (const tok of ['c-web', 'r-web', 'd-1']) assert.ok(sent.includes(tok), tok);
    });

    test('the quiet "payment verified" step and an unknown status push nothing', async () => {
        const w = await setup();
        w.bus.publish(EVENTS.ORDER_STATUS_CHANGED, { ...order(w), from: 'pending_payment', to: 'created' });
        w.bus.publish(EVENTS.ORDER_STATUS_CHANGED, { ...order(w), from: 'created', to: 'created' });
        await w.settle();
        assert.equal(w.t.calls.length, 0);
    });

    test('a rider offer -> each offered rider, with a short TTL; payment and refund -> the customer', async () => {
        const w = await setup();
        w.bus.publish(EVENTS.RIDER_OFFER, { ...order(w), riderIds: [String(w.rider._id)], restaurantName: 'R', total: 300 });
        w.bus.publish(EVENTS.PAYMENT_CONFIRMED, { ...order(w), amount: 300 });
        w.bus.publish(EVENTS.REFUND_PROCESSED, { ...order(w), amount: 120 });
        await w.settle();
        const offer = w.t.messages.find((m) => m.data?.type === 'new_order_available');
        assert.ok(offer);
        assert.equal(offer.android.ttl, 60_000);
        assert.equal(offer.data.targetUrl, '/delivery');
        // Data-only: no `notification` block, so a closed app's OWN service rings and opens full screen (Android would show a plain banner otherwise).
        assert.equal(offer.notification, undefined);
        assert.equal(offer.data.ring, '1');
        assert.equal(offer.data.title, 'New delivery request');
        assert.match(offer.data.body, /order #/);
        const titles = w.t.messages.map((m) => m.notification?.title);
        assert.ok(titles.includes('Payment received') && titles.includes('Refund processed'));
    });

    test('a rider taking the order -> the customer only, once even if announced twice', async () => {
        const w = await setup();
        const ev = { ...order(w), orderStatus: 'confirmed' };
        w.bus.publish(EVENTS.ORDER_RIDER_ASSIGNED, ev);
        w.bus.publish(EVENTS.ORDER_RIDER_ASSIGNED, ev);
        await w.settle();
        assert.deepEqual(w.t.calls.flat().sort(), ['c-mob', 'c-web']);
        assert.match(w.t.messages[0].notification.title, /Rider assigned/);
        assert.equal(await Notification.countDocuments({ recipientType: 'USER' }), 1);
    });

    test('an admin decision on a rider account -> that rider only (tellAccount)', async () => {
        const w = await setup();
        await tellAccount('DELIVERY_PARTNER', String(w.rider._id), { title: 'You are approved', message: 'Go online.', kind: 'rider_approved', key: 'approved' }, { push: () => w.push });
        await w.settle();
        assert.deepEqual(w.t.calls.flat().sort(), ['d-1', 'd-2']);
        assert.equal(w.t.messages[0].notification.title, 'You are approved');
        assert.equal(await Notification.countDocuments({ recipientType: 'DELIVERY_PARTNER' }), 1);
        // a broken push service never throws into the admin action
        assert.equal(await tellAccount('DELIVERY_PARTNER', 'x', { title: 't', message: 'm' }, { push: () => { throw new Error('down'); } }), null);
    });

    test('withdrawal words: approved, paid and rejected say the amount; an unknown action says nothing', () => {
        assert.match(payoutWords('approve', { amountPaise: 50000 })[1], /Rs 500 was approved/);
        assert.match(payoutWords('process', { amountPaise: 50000, reference: 'UTR1' })[1], /UTR1/);
        assert.match(payoutWords('reject', { amountPaise: 50000, reason: 'bad bank' })[1], /bad bank/);
        assert.equal(payoutWords('nope'), null);
    });

    test('a support reply -> whoever raised the ticket', async () => {
        const w = await setup();
        w.bus.publish(EVENTS.SUPPORT_REPLY, { ticketMongoId: 't1', ticketId: 'TKT-000001', ownerType: 'DELIVERY_PARTNER', ownerId: String(w.rider._id), message: 'We fixed it', at: 1 });
        await w.settle();
        assert.deepEqual(w.t.calls.flat().sort(), ['d-1', 'd-2']);
        assert.equal(w.t.messages[0].notification.body, 'We fixed it');
    });
});

describe('credentials from the environment only', () => {
    const sa = { project_id: 'p', client_email: 'x@p.iam.gserviceaccount.com', private_key: '-----BEGIN PRIVATE KEY-----\nSECRET-KEY-MATERIAL\n-----END PRIVATE KEY-----\n' };

    test('JSON, base64 JSON, or a file path; nothing set means not configured', () => {
        assert.equal(loadServiceAccount({}), null);
        assert.equal(loadServiceAccount({ FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify(sa) }).project_id, 'p');
        assert.equal(loadServiceAccount({ FIREBASE_SERVICE_ACCOUNT_JSON: Buffer.from(JSON.stringify(sa)).toString('base64') }).client_email, sa.client_email);
        assert.equal(loadServiceAccount({ FIREBASE_SERVICE_ACCOUNT_PATH: '/secret/sa.json' }, { readFile: () => JSON.stringify(sa) }).project_id, 'p');
        assert.equal(loadServiceAccount({ GOOGLE_APPLICATION_CREDENTIALS: '/secret/sa.json' }, { readFile: () => JSON.stringify(sa) }).project_id, 'p');
    });

    test('a broken value fails closed, and its text never reaches the error or the log', () => {
        let err;
        try { loadServiceAccount({ FIREBASE_SERVICE_ACCOUNT_JSON: '{ "private_key": "SECRET-KEY-MATERIAL" ' }); } catch (e) { err = e; }
        assert.ok(err);
        assert.ok(!err.message.includes('SECRET'));
        const logged = [];
        const log = { error: (m) => logged.push(m), info: (m) => logged.push(m), warn: (m) => logged.push(m), debug: (m) => logged.push(m) };
        const tr = createTransportFromEnv({ env: { FIREBASE_SERVICE_ACCOUNT_JSON: '{ "private_key": "SECRET-KEY-MATERIAL" ', NODE_ENV: 'production' }, log });
        assert.equal(tr.configured, false);
        assert.ok(logged.length && logged.every((m) => !m.includes('SECRET')));
        assert.throws(() => loadServiceAccount({ FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify({ project_id: 'p' }) }), /missing/);
    });

    test('push can be switched off, and a test run never reaches real FCM', () => {
        const env = { FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify(sa) };
        assert.equal(createTransportFromEnv({ env: { ...env, PUSH_ENABLED: 'false' }, log: quiet }).configured, false);
        assert.equal(createTransportFromEnv({ env: { ...env, NODE_ENV: 'test' }, log: quiet }).configured, false);
        assert.equal(createTransportFromEnv({ env: { ...env, NODE_ENV: 'production' }, log: quiet }).configured, true);
    });

    test('the firebase transport maps sendEach results, chunking at 500, and survives an SDK failure', async () => {
        const sent = [];
        const fakeAdmin = async () => ({
            app: { getApps: () => [], cert: (x) => x, initializeApp: () => ({}) },
            messaging: { getMessaging: () => ({ sendEach: async (msgs) => { sent.push(msgs.length); return { responses: msgs.map((m, i) => (m.token === 'bad' ? { success: false, error: { code: 'messaging/registration-token-not-registered', message: 'x' } } : { success: true, messageId: `id${i}` })) }; } }) },
        });
        const tr = createFirebaseTransport({ serviceAccount: sa, loadAdmin: fakeAdmin, log: quiet });
        const msgs = Array.from({ length: 501 }, (_, i) => ({ token: i === 3 ? 'bad' : `t${i}` }));
        const res = await tr.sendEach(msgs);
        assert.deepEqual(sent, [500, 1]);
        assert.equal(res.length, 501);
        assert.equal(res[3].ok, false);
        assert.equal(res[3].error.code, 'messaging/registration-token-not-registered');

        const broken = createFirebaseTransport({ serviceAccount: sa, loadAdmin: async () => { throw new Error('no sdk'); }, log: quiet });
        const down = await broken.sendEach([{ token: 'a' }]);
        assert.equal(down[0].ok, false);
        assert.equal(classifyError(down[0].error), 'transient');
    });
});

describe('model token source', () => {
    test('merges web and mobile tokens, de-duplicated, and prunes both fields', async () => {
        const c = await Customer.create({ phone: '9400000499', name: 'X', fcmTokens: ['a', 'b'], fcmTokenMobile: ['b', 'c'] });
        const src = modelTokenSource(Customer);
        const m = await src.get([c._id]);
        assert.deepEqual(m.get(String(c._id)).sort(), ['a', 'b', 'c']);
        await src.prune(c._id, ['b']);
        const after = await Customer.findById(c._id).lean();
        assert.deepEqual([after.fcmTokens, after.fcmTokenMobile], [['a'], ['c']]);
        assert.ok(mongoose.Types.ObjectId.isValid(String(c._id)));
    });
});
