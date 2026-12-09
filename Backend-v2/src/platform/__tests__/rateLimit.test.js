import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import jwt from 'jsonwebtoken';
import { createRateLimiters, normaliseIp, identityKey, LazyRedisStore } from '../http/rateLimit.js';
import { rateLimitFrom } from '../config/env.js';

const SECRET = 'rate-limit-test-secret';
const quiet = { info() {}, warn() {}, error() {}, debug() {} };
const sign = (payload) => jwt.sign(payload, SECRET, { algorithm: 'HS256' });
const verifyToken = (t) => jwt.verify(t, SECRET, { algorithms: ['HS256'] });

const CONFIG = {
    isProd: true, nodeEnv: 'production', redis: { enabled: false },
    rateLimit: { enabled: true, windowMinutes: 1, max: 3, devMax: 5, authWindowMinutes: 1, authMax: 2 },
};

const servers = [];
after(() => Promise.all(servers.map((s) => new Promise((r) => s.close(r)))));

/** A tiny app with the limiters mounted the way the real one mounts them. */
const start = async (config = CONFIG, getRedis = () => null) => {
    const limiters = createRateLimiters({ config, getRedis, verifyToken, log: quiet });
    const app = express();
    app.set('trust proxy', 1);
    app.use(express.json());
    app.use('/api', limiters.apiRateLimiter);
    app.get('/api/ping', (_req, res) => res.json({ ok: true }));
    app.post('/api/v1/payments/webhook/razorpay', (_req, res) => res.json({ ok: true }));
    // "authenticated" routes: a fake guard that trusts x-test-user, as authenticate would after verifying
    const asUser = (req, _res, next) => { if (req.headers['x-test-user']) req.user = { userId: req.headers['x-test-user'] }; next(); };
    app.post('/sensitive', asUser, limiters.sensitiveActionRateLimiter, (_req, res) => res.json({ ok: true }));
    app.post('/auth/otp', limiters.authRateLimiter, (_req, res) => res.json({ ok: true }));
    app.get('/realtime', asUser, limiters.realtimeRateLimiter, (_req, res) => res.json({ ok: true }));
    const server = http.createServer(app);
    await new Promise((r) => server.listen(0, r));
    servers.push(server);
    return `http://127.0.0.1:${server.address().port}`;
};

const hit = async (base, path, { ip = '10.0.0.1', token, user, method = 'GET', body } = {}) => {
    const headers = { 'x-forwarded-for': ip };
    if (token) headers.authorization = `Bearer ${token}`;
    if (user) headers['x-test-user'] = user;
    if (body) headers['content-type'] = 'application/json';
    const res = await fetch(base + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, headers: res.headers, body: await res.json().catch(() => null) };
};
const many = async (n, fn) => { const out = []; for (let i = 0; i < n; i += 1) out.push(await fn(i)); return out; };
const statuses = (rs) => rs.map((r) => r.status);

describe('normaliseIp', () => {
    test('IPv4 as it is; the ::ffff: mapped form is IPv4; empty is "unknown"', () => {
        assert.equal(normaliseIp('203.0.113.9'), '203.0.113.9');
        assert.equal(normaliseIp('::ffff:203.0.113.9'), '203.0.113.9');
        for (const v of [undefined, null, '']) assert.equal(normaliseIp(v), 'unknown');
    });
    test('IPv6: a whole /64 is ONE bucket, so a host cannot reset its limit by cycling addresses', () => {
        const a = normaliseIp('2001:db8:abcd:12:1111:2222:3333:4444');
        const b = normaliseIp('2001:db8:abcd:12:ffff:eeee:dddd:cccc');
        assert.equal(a, b);
        assert.equal(a, '2001:db8:abcd:12::/64');
        assert.notEqual(a, normaliseIp('2001:db8:abcd:13:1111:2222:3333:4444'));
    });
    test('identityKey: the verified user, else the IP', () => {
        assert.equal(identityKey({ user: { userId: 'u1' }, ip: '1.1.1.1' }), 'u:u1');
        assert.equal(identityKey({ user: { id: 'u2' } }), 'u:u2');
        assert.equal(identityKey({ ip: '1.1.1.1' }), 'ip:1.1.1.1');
        assert.equal(identityKey({}), 'ip:unknown');
    });
});

describe('the general limiter', () => {
    test('anonymous traffic is counted per IP; past the limit is a JSON 429 with the standard headers', async () => {
        const base = await start();
        const rs = await many(5, () => hit(base, '/api/ping'));
        assert.deepEqual(statuses(rs), [200, 200, 200, 429, 429]);
        assert.deepEqual(rs[3].body, { success: false, message: 'Too many requests, please try again later.' });
        assert.equal(rs[0].headers.get('ratelimit-limit'), '3');
        assert.equal(rs[2].headers.get('ratelimit-remaining'), '0');
        assert.ok(rs[3].headers.get('retry-after'));
        assert.equal(rs[0].headers.get('x-ratelimit-limit'), null, 'legacy headers are off');
    });

    test('another IP has its own bucket', async () => {
        const base = await start();
        await many(4, () => hit(base, '/api/ping', { ip: '10.0.0.1' }));
        assert.equal((await hit(base, '/api/ping', { ip: '10.0.0.2' })).status, 200);
    });

    test('a signed-in user or admin has their OWN bucket: one household on one Wi-Fi does not lock each other out', async () => {
        const base = await start();
        for (const claims of [{ userId: 'alice', role: 'USER' }, { userId: 'bob', role: 'USER' }, { userId: 'a1', role: 'ADMIN' }]) {
            assert.deepEqual(statuses(await many(4, () => hit(base, '/api/ping', { token: sign(claims) }))), [200, 200, 200, 429], claims.userId);
        }
        assert.equal((await hit(base, '/api/ping')).status, 200, 'and so is the anonymous bucket on that IP');
    });

    test('a FORGED or expired token is never better than no token: it falls into the IP bucket', async () => {
        const base = await start();
        const forged = jwt.sign({ userId: 'x', role: 'ADMIN' }, 'not-the-secret');
        const rs = await many(5, () => hit(base, '/api/ping', { token: forged }));
        assert.deepEqual(statuses(rs), [200, 200, 200, 429, 429], 'no own bucket for a forged token');
        const expired = jwt.sign({ userId: 'x', role: 'ADMIN' }, SECRET, { expiresIn: -10 });
        assert.equal((await many(4, () => hit(base, '/api/ping', { ip: '10.0.0.9', token: expired }))).at(-1).status, 429);
    });

    test('inventing a fresh token per request does not get a fresh bucket', async () => {
        const base = await start();
        const rs = await many(5, (i) => hit(base, '/api/ping', { token: jwt.sign({ userId: `u${i}` }, 'wrong') }));
        assert.equal(rs.at(-1).status, 429);
    });

    test('garbage Authorization headers are harmless', async () => {
        const base = await start();
        for (const h of ['Bearer ', 'Bearer not.a.jwt', 'Basic abc']) {
            const res = await fetch(`${base}/api/ping`, { headers: { authorization: h, 'x-forwarded-for': '10.7.7.7' } });
            assert.equal(res.status, 200, h);
        }
    });

    test('payment webhooks are NEVER throttled by it (a provider retrying aggressively must not be told to go away)', async () => {
        const base = await start();
        const rs = await many(10, () => hit(base, '/api/v1/payments/webhook/razorpay', { method: 'POST', body: { e: 1 } }));
        assert.ok(rs.every((r) => r.status === 200));
    });
});

describe('the specific limiters', () => {
    test('sensitive actions: per signed-in user (30 per 5 min in production), not per IP', async () => {
        const base = await start();
        const a = await many(31, () => hit(base, '/sensitive', { method: 'POST', user: 'alice', ip: '10.1.1.1' }));
        assert.equal(a.filter((r) => r.status === 200).length, 30);
        assert.equal(a.at(-1).status, 429);
        assert.match(a.at(-1).body.message, /slow down/);
        assert.equal((await hit(base, '/sensitive', { method: 'POST', user: 'bob', ip: '10.1.1.1' })).status, 200, 'bob shares alice\'s IP but not her budget');
    });

    test('the auth limiter keys on IP AND the identifier: one NAT\'d IP cannot lock out every user behind it', async () => {
        const base = await start();
        const send = (phone, ip = '10.2.2.2') => hit(base, '/auth/otp', { method: 'POST', ip, body: { phone } });
        const attacker = await many(3, () => send('9000000001'));
        assert.deepEqual(statuses(attacker), [200, 200, 429]);
        assert.equal((await send('9000000002')).status, 200, 'a different phone on the same IP is a different bucket');
        assert.equal((await send('9000000001', '10.3.3.3')).status, 200, 'the same phone from another IP is too');
        assert.equal((await send(' 9000000001 ')).status, 429, 'whitespace and case cannot dodge the bucket');
    });

    test('the realtime limiter (120 per minute) is per user', async () => {
        const base = await start();
        const rs = await many(121, () => hit(base, '/realtime', { user: 'rider1' }));
        assert.equal(rs.filter((r) => r.status === 200).length, 120);
        assert.equal((await hit(base, '/realtime', { user: 'rider2' })).status, 200);
    });
});

describe('settings as in Hungryman', () => {
    const withMoney = async (config, live) => {
        const limiters = createRateLimiters({ config, getRedis: () => null, verifyToken, log: quiet, live });
        const app = express();
        app.use(express.json());
        app.use('/api', limiters.apiRateLimiter);
        app.get('/api/ping', (_req, res) => res.json({ ok: true }));
        app.post('/auth/otp', limiters.authRateLimiter, (_req, res) => res.json({ ok: true }));
        app.post('/money', limiters.moneyRateLimiter, (_req, res) => res.json({ ok: true }));
        const server = http.createServer(app);
        await new Promise((r) => server.listen(0, r));
        servers.push(server);
        return `http://127.0.0.1:${server.address().port}`;
    };
    const ok = (rs) => rs.filter((r) => r.status === 200).length;

    test('RATE_LIMIT_ENABLED off stops the api and auth limits, not the money limit (20 per 10 min)', async () => {
        const base = await withMoney({ ...CONFIG, rateLimit: { ...CONFIG.rateLimit, enabled: false } });
        assert.equal(ok(await many(6, () => hit(base, '/api/ping'))), 6);
        assert.equal(ok(await many(5, () => hit(base, '/auth/otp', { method: 'POST', body: { phone: '9' } }))), 5);
        assert.equal(ok(await many(21, () => hit(base, '/money', { method: 'POST' }))), 20);
    });

    test('in development the development count applies', async () => {
        const base = await withMoney({ ...CONFIG, nodeEnv: 'development' });
        assert.equal(ok(await many(7, () => hit(base, '/api/ping'))), 5);
    });

    test('a saved change applies without a restart', async () => {
        let saved = { ...CONFIG.rateLimit, max: 2 };
        const base = await withMoney(CONFIG, () => saved);
        assert.equal(ok(await many(3, () => hit(base, '/api/ping'))), 2);
        saved = { ...saved, max: 10 };
        assert.equal((await hit(base, '/api/ping')).status, 200);
    });

    test('defaults and the environment names', () => {
        assert.deepEqual(rateLimitFrom({}), { enabled: true, windowMinutes: 15, max: 3500, devMax: 2000, authWindowMinutes: 15, authMax: 30 });
        assert.equal(rateLimitFrom({ RATE_LIMIT_ENABLED: 'false', RATE_LIMIT_MAX: '9' }).enabled, false);
        assert.equal(rateLimitFrom({ RATE_LIMIT_MAX: 'abc' }), null);
    });
});

describe('the store', () => {
    test('with Redis off it counts in memory', async () => {
        const store = new LazyRedisStore({ prefix: 'x:', getRedis: () => null, log: quiet, redisEnabled: false });
        store.init({ windowMs: 60_000 });
        assert.equal((await store.increment('k')).totalHits, 1);
        assert.equal((await store.increment('k')).totalHits, 2);
        assert.equal(store.active(), store.memoryStore);
    });

    test('Redis configured but not connected yet: stays on memory, and never constructs a RedisStore (which would fire an unhandled SCRIPT LOAD)', async () => {
        const store = new LazyRedisStore({ prefix: 'x:', getRedis: () => ({ isReady: false }), log: quiet, redisEnabled: true });
        store.init({ windowMs: 60_000 });
        assert.equal(store.active(), store.memoryStore);
        assert.equal(store.redisStore, null);
    });

    test('a Redis that errors on use FAILS OPEN to memory: the limiter keeps limiting and no request is a 500', async () => {
        const broken = { isReady: true, sendCommand: async () => { throw new Error('connection reset'); } };
        const base = await start({ ...CONFIG, redis: { enabled: true } }, () => broken);
        const rs = await many(5, () => hit(base, '/api/ping', { ip: '10.4.4.4' }));
        assert.ok(rs.every((r) => r.status === 200 || r.status === 429), statuses(rs).join());
        assert.equal(rs.at(-1).status, 429, 'still limiting, from memory');
    });

    test('a store that fails every time lets traffic through rather than 500ing it (passOnStoreError)', async () => {
        const limiters = createRateLimiters({ config: CONFIG, getRedis: () => null, verifyToken, log: quiet });
        const app = express();
        app.use((req, _res, next) => { req.rateLimitWho = null; next(); });
        const broken = (await import('express-rate-limit')).default({
            windowMs: 60_000, limit: 1, passOnStoreError: true, validate: false,
            store: { init() {}, increment: async () => { throw new Error('store down'); }, decrement() {}, resetKey() {} },
        });
        app.use(broken);
        app.get('/x', (_req, res) => res.json({ ok: true }));
        const server = http.createServer(app);
        await new Promise((r) => server.listen(0, r));
        servers.push(server);
        const rs = await many(3, () => fetch(`http://127.0.0.1:${server.address().port}/x`));
        assert.deepEqual(rs.map((r) => r.status), [200, 200, 200]);
        assert.ok(limiters);
    });
});
