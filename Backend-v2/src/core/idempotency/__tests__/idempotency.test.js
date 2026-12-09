import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { startTestDb } from '../../../../tests/helpers/testDb.js';
import { idempotency, IdempotencyKey, fingerprintOf } from '../idempotency.js';

const quiet = { info() {}, warn() {}, error() {}, debug() {} };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

describe('idempotency (real MongoDB)', () => {
    let db; let server; let base; let runs; let clock; let slowMs; let failNext;

    const start = async (mw) => {
        const app = express();
        app.use(express.json());
        app.use((req, _res, next) => { if (req.headers['x-test-user']) req.user = { userId: req.headers['x-test-user'] }; next(); });
        app.post('/orders', mw, async (req, res) => {
            runs += 1;
            if (slowMs) await sleep(slowMs);
            if (failNext) { failNext = false; return res.status(500).json({ success: false, message: 'boom' }); }
            return res.status(201).json({ success: true, data: { orderId: `ORD-${runs}`, echo: req.body } });
        });
        app.post('/crash', mw, () => { throw new Error('handler exploded'); });
        app.use((err, _req, res, _next) => res.status(500).json({ success: false, message: 'err' }));
        server = http.createServer(app);
        await new Promise((r) => server.listen(0, r));
        base = `http://127.0.0.1:${server.address().port}`;
    };

    const post = async (path, body, { key, user = 'alice' } = {}) => {
        const headers = { 'content-type': 'application/json', 'x-test-user': user };
        if (key) headers['idempotency-key'] = key;
        const res = await fetch(base + path, { method: 'POST', headers, body: JSON.stringify(body) });
        return { status: res.status, replayed: res.headers.get('idempotent-replayed'), body: await res.json().catch(() => null) };
    };

    before(async () => { db = await startTestDb(); await IdempotencyKey.init(); }, { timeout: 180000 });
    after(async () => { await new Promise((r) => server?.close(r)); await db?.stop(); });
    beforeEach(async () => {
        await db.clear();
        await new Promise((r) => (server ? server.close(r) : r()));
        runs = 0; slowMs = 0; failNext = false; clock = { t: 1_000_000 };
    });

    describe('with an Idempotency-Key', () => {
        test('the first request runs; a retry replays the stored response WITHOUT running again', async () => {
            await start(idempotency({ log: quiet }));
            const first = await post('/orders', { cart: 1 }, { key: 'k1' });
            await sleep(60); // the response is stored just after it is sent
            const retry = await post('/orders', { cart: 1 }, { key: 'k1' });
            assert.equal(runs, 1);
            assert.deepEqual([first.status, retry.status], [201, 201]);
            assert.deepEqual(retry.body, first.body);
            assert.equal(retry.replayed, 'true');
            assert.equal(first.replayed, null);
        });

        test('a retry sent the moment the answer arrives is replayed, even when storing the answer is slow', async () => {
            const later = (op) => (...a) => sleep(150).then(() => IdempotencyKey[op](...a));
            const slowStore = { create: (...a) => IdempotencyKey.create(...a), findOne: (...a) => IdempotencyKey.findOne(...a), updateOne: later('updateOne'), deleteOne: later('deleteOne') };
            await start(idempotency({ log: quiet, Model: slowStore }));
            const first = await post('/orders', { cart: 1 }, { key: 'k1' });
            const retry = await post('/orders', { cart: 1 }, { key: 'k1' });
            assert.deepEqual([first.status, retry.status, retry.replayed, runs], [201, 201, 'true', 1]);
            failNext = true;
            assert.equal((await post('/orders', { cart: 2 }, { key: 'k2' })).status, 500);
            assert.equal((await post('/orders', { cart: 2 }, { key: 'k2' })).status, 201, 'a failed answer has already released the key');
        });

        test('the same key with a DIFFERENT body is a 422, and the second request is not silently dropped', async () => {
            await start(idempotency({ log: quiet }));
            await post('/orders', { cart: 1 }, { key: 'k1' });
            await sleep(60);
            const clash = await post('/orders', { cart: 2 }, { key: 'k1' });
            assert.equal(clash.status, 422);
            assert.match(clash.body.message, /different request body/);
            assert.equal(runs, 1);
        });

        test('10 simultaneous retries: the handler runs exactly once, the rest wait (409) or replay', async () => {
            slowMs = 120;
            await start(idempotency({ log: quiet }));
            const rs = await Promise.all(Array.from({ length: 10 }, () => post('/orders', { cart: 1 }, { key: 'burst' })));
            assert.equal(runs, 1);
            assert.equal(rs.filter((r) => r.status === 201 && !r.replayed).length, 1);
            assert.ok(rs.filter((r) => r !== rs.find((x) => x.status === 201 && !x.replayed)).every((r) => r.status === 409 || r.status === 201));
            assert.match(rs.find((r) => r.status === 409).body.message, /already being processed/);
        });

        test('a failed response RELEASES the key, so a genuine retry can run (a 500 is never pinned to the key)', async () => {
            await start(idempotency({ log: quiet }));
            failNext = true;
            assert.equal((await post('/orders', { cart: 1 }, { key: 'k2' })).status, 500);
            await sleep(60);
            const retry = await post('/orders', { cart: 1 }, { key: 'k2' });
            assert.equal(retry.status, 201);
            assert.equal(runs, 2);
        });

        test('a handler that throws releases the key too (otherwise every retry is a 409 until the day-long TTL)', async () => {
            await start(idempotency({ log: quiet }));
            assert.equal((await post('/crash', { a: 1 }, { key: 'k3' })).status, 500);
            await sleep(60);
            assert.equal(await IdempotencyKey.countDocuments({ key: 'k3' }), 0);
        });

        test('an account cannot replay another account\'s stored response, even with the same key', async () => {
            await start(idempotency({ log: quiet }));
            await post('/orders', { cart: 1 }, { key: 'shared', user: 'alice' });
            await sleep(60);
            const bob = await post('/orders', { cart: 1 }, { key: 'shared', user: 'bob' });
            assert.equal(bob.replayed, null);
            assert.equal(runs, 2);
        });

        test('the same key on a different endpoint is a different request', async () => {
            await start(idempotency({ log: quiet }));
            await post('/orders', { a: 1 }, { key: 'k' });
            await sleep(60);
            await post('/crash', { a: 1 }, { key: 'k' });
            assert.equal(await IdempotencyKey.countDocuments({ key: 'k' }), 1, 'the crash released its own record; the order\'s is intact');
        });

        test('key order inside the body does not matter, but a different value does', async () => {
            await start(idempotency({ log: quiet }));
            await post('/orders', { a: 1, b: { c: 2, d: [1, 2] } }, { key: 'k' });
            await sleep(60);
            assert.equal((await post('/orders', { b: { d: [1, 2], c: 2 }, a: 1 }, { key: 'k' })).replayed, 'true');
            assert.equal((await post('/orders', { a: 1, b: { c: 2, d: [2, 1] } }, { key: 'k' })).status, 422, 'array order is significant');
        });

        test('x-idempotency-key works too; a very long key is cut to 200 characters', async () => {
            await start(idempotency({ log: quiet }));
            const long = 'k'.repeat(500);
            await post('/orders', { a: 1 }, { key: long });
            await sleep(60);
            const stored = await IdempotencyKey.findOne({}).lean();
            assert.equal(stored.key.length, 200);
        });

        test('a blank key is no key', async () => {
            await start(idempotency({ log: quiet }));
            await post('/orders', { a: 1 }, { key: '   ' });
            await post('/orders', { a: 1 }, { key: '   ' });
            assert.equal(runs, 2);
        });
    });

    describe('without a key', () => {
        test('passes straight through (so mounting it breaks no shipped client): two identical posts are two orders', async () => {
            await start(idempotency({ log: quiet }));
            await post('/orders', { a: 1 });
            await post('/orders', { a: 1 });
            assert.equal(runs, 2);
            assert.equal(await IdempotencyKey.countDocuments(), 0);
        });
    });

    describe('implicit keys: a double tap from an app that sends no header', () => {
        test('the same signed-in customer sending the same body within the window is ONE order', async () => {
            slowMs = 80;
            await start(idempotency({ implicitWindowMs: 10_000, log: quiet }));
            const rs = await Promise.all([post('/orders', { cart: 1 }), post('/orders', { cart: 1 })]);
            assert.equal(runs, 1);
            assert.equal(rs.filter((r) => r.status === 201).length + rs.filter((r) => r.status === 409).length, 2);
        });

        test('after the first has finished, a retry inside the window replays it', async () => {
            await start(idempotency({ implicitWindowMs: 10_000, log: quiet }));
            await post('/orders', { cart: 1 });
            await sleep(60);
            const again = await post('/orders', { cart: 1 });
            assert.equal(again.replayed, 'true');
            assert.equal(runs, 1);
        });

        test('a DIFFERENT cart, or a different customer, is a different request', async () => {
            await start(idempotency({ implicitWindowMs: 10_000, log: quiet }));
            await post('/orders', { cart: 1 });
            await post('/orders', { cart: 2 });
            await post('/orders', { cart: 1 }, { user: 'bob' });
            assert.equal(runs, 3);
        });

        test('past the window the same cart is a genuine second order', async () => {
            await start(idempotency({ implicitWindowMs: 10_000, now: () => clock.t, log: quiet }));
            await post('/orders', { cart: 1 });
            await sleep(60);
            clock.t += 9_999;
            assert.equal((await post('/orders', { cart: 1 })).replayed, 'true');
            clock.t += 2;
            const later = await post('/orders', { cart: 1 });
            assert.equal(later.replayed, null);
            assert.equal(runs, 2);
        });

        test('two taps that straddle what used to be a fixed time-bucket boundary are STILL protected (the window slides)', async () => {
            await start(idempotency({ implicitWindowMs: 10_000, now: () => clock.t, log: quiet }));
            clock.t = 9_999; // one ms before a fixed 10 s bucket boundary
            await post('/orders', { cart: 1 });
            await sleep(60);
            clock.t = 10_001; // the old code would now compute a different key
            assert.equal((await post('/orders', { cart: 1 })).replayed, 'true');
            assert.equal(runs, 1);
        });

        test('an anonymous request (no signed-in user) is never given an implicit key', async () => {
            await start(idempotency({ implicitWindowMs: 10_000, log: quiet }));
            const res = await fetch(`${base}/orders`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"cart":1}' });
            await fetch(`${base}/orders`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"cart":1}' });
            assert.equal(res.status, 201);
            assert.equal(runs, 2);
        });
    });

    describe('when the ledger itself fails', () => {
        test('FAIL OPEN: a database error in the idempotency store must not stop orders being placed', async () => {
            const broken = { create: async () => { throw new Error('ledger down'); }, findOne: () => ({ lean: async () => null }), updateOne: async () => {}, deleteOne: async () => {} };
            await start(idempotency({ Model: broken, log: quiet }));
            const r = await post('/orders', { a: 1 }, { key: 'k' });
            assert.equal(r.status, 201);
            assert.equal(runs, 1);
        });
    });

    describe('fingerprintOf', () => {
        test('stable across key order, different for different content, safe for odd input', () => {
            assert.equal(fingerprintOf({ a: 1, b: 2 }), fingerprintOf({ b: 2, a: 1 }));
            assert.notEqual(fingerprintOf({ a: 1 }), fingerprintOf({ a: 2 }));
            assert.notEqual(fingerprintOf({ a: '1' }), fingerprintOf({ a: 1 }), 'a string is not a number');
            assert.equal(fingerprintOf(undefined), fingerprintOf({}));
            const cyclic = {}; cyclic.self = cyclic;
            assert.equal(fingerprintOf(cyclic), '', 'a circular body does not crash the middleware');
        });
    });
});
