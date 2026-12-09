import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { createApp } from '../apps/api/app.js';
import { parseEnv } from '../src/platform/config/env.js';
import { defineModule } from '../src/platform/modules/defineModule.js';
import { ApiError } from '../src/platform/errors/ApiError.js';
import { asyncHandler } from '../src/platform/http/asyncHandler.js';
import { systemModule } from '../src/core/system/system.module.js';

const echo = express.Router();
echo.post('/body', (req, res) => res.json({ body: req.body, raw: req.rawBody ? req.rawBody.toString() : null }));
echo.get('/query', (req, res) => res.json({ query: req.query }));
echo.get('/offers', (_req, res) => res.json({ hit: 'offers' }));
echo.get('/forbidden', (_req, _res, next) => next(ApiError.forbidden('Not yours')));
echo.get('/boom', () => { throw new Error('secret connection string mongodb://user:pw@host'); });
echo.get('/async-boom', asyncHandler(async () => { throw new Error('async secret'); }));
echo.get('/exposed', (_req, _res, next) => next(ApiError.unavailable('Payments are paused')));
echo.get('/cast', (_req, _res, next) => next(Object.assign(new Error('Cast to ObjectId failed'), { name: 'CastError', path: '_id' })));
echo.get('/dup', (_req, _res, next) => next(Object.assign(new Error('E11000'), { code: 11000, keyPattern: { email: 1 } })));
echo.post('/html', (req, res) => res.json({ body: req.body }));
echo.post('/webhook/razorpay', (req, res) => res.json({ raw: req.rawBody ? req.rawBody.toString() : null }));

const testModule = defineModule({
    name: 'test',
    mounts: [{ path: '/v1/t', handlers: [echo] }],
    pathAliases: [['/deals', '/offers']],
    http: { stripNullPrefixes: ['/api/v1/t'], xssExempt: [/\/html$/], rawBodyPaths: ['/webhook/razorpay'] },
});

const startWith = async (cfg, extra = {}) => {
    const app = createApp({ modules: [systemModule, testModule], config: cfg, ...extra });
    const server = http.createServer(app);
    await new Promise((r) => server.listen(0, r));
    const base = `http://127.0.0.1:${server.address().port}`;
    return { server, base };
};

const json = (base, path, init = {}) =>
    fetch(base + path, { ...init, headers: { 'content-type': 'application/json', ...init.headers } });

describe('app (development config)', () => {
    let s;
    before(async () => { s = await startWith(parseEnv({ NODE_ENV: 'development' }), {
        healthCheck: async () => ({ status: 'UP', mongo: 'connected', redis: 'disabled' }),
    }); });
    after(() => new Promise((r) => s.server.close(r)));

    test('/health reports status, /ready is 200, /api/v1/health still answers', async () => {
        assert.equal((await fetch(s.base + '/health')).status, 200);
        assert.equal((await fetch(s.base + '/ready')).status, 200);
        const r = await fetch(s.base + '/api/v1/health');
        assert.deepEqual(await r.json(), { status: 'UP', message: 'Server is healthy' });
    });

    test('every response carries a request id; a safe incoming one is kept', async () => {
        const r1 = await fetch(s.base + '/api/v1/health');
        assert.match(r1.headers.get('x-request-id'), /^[0-9a-f-]{36}$/);
        const r2 = await fetch(s.base + '/api/v1/health', { headers: { 'x-request-id': 'trace-123' } });
        assert.equal(r2.headers.get('x-request-id'), 'trace-123');
    });

    test('an unsafe incoming request id is replaced (log injection)', async () => {
        const r = await fetch(s.base + '/api/v1/health', { headers: { 'x-request-id': 'a b"; {"forged":1}' } });
        assert.match(r.headers.get('x-request-id'), /^[0-9a-f-]{36}$/);
    });

    test('unknown route is a JSON 404 with requestId', async () => {
        const r = await fetch(s.base + '/api/v1/nope');
        const b = await r.json();
        assert.equal(r.status, 404);
        assert.equal(b.success, false);
        assert.ok(b.requestId);
    });

    test('malformed JSON is a 400, not a 500', async () => {
        const r = await json(s.base, '/api/v1/t/body', { method: 'POST', body: '{"a":' });
        const b = await r.json();
        assert.equal(r.status, 400);
        assert.match(b.message, /not valid JSON/);
    });

    test('ApiError status and message pass through, with message === error', async () => {
        const r = await fetch(s.base + '/api/v1/t/forbidden');
        const b = await r.json();
        assert.equal(r.status, 403);
        assert.equal(b.message, 'Not yours');
        assert.equal(b.error, b.message);
    });

    test('async handler rejections reach the error handler', async () => {
        const r = await fetch(s.base + '/api/v1/t/async-boom');
        assert.equal(r.status, 500);
    });

    test('CastError becomes 400; duplicate key becomes 409', async () => {
        assert.equal((await fetch(s.base + '/api/v1/t/cast')).status, 400);
        const r = await fetch(s.base + '/api/v1/t/dup');
        assert.equal(r.status, 409);
        assert.match((await r.json()).message, /email is already in use/);
    });

    test('operators in a query string are stripped (NoSQL injection)', async () => {
        const r = await fetch(s.base + '/api/v1/t/query?email[$ne]=x&name=ok');
        const b = await r.json();
        assert.equal(JSON.stringify(b.query).includes('$ne'), false);
        assert.equal(b.query.name, 'ok');
    });

    test('operators in a JSON body are stripped', async () => {
        const r = await json(s.base, '/api/v1/t/body', { method: 'POST', body: JSON.stringify({ user: { $gt: '' }, ok: 1 }) });
        const b = await r.json();
        assert.equal(JSON.stringify(b.body).includes('$gt'), false);
        assert.equal(b.body.ok, 1);
    });

    test('nulls are stripped only under the prefix the module declared', async () => {
        const r = await json(s.base, '/api/v1/t/body', { method: 'POST', body: JSON.stringify({ a: null, b: 1 }) });
        assert.deepEqual((await r.json()).body, { b: 1 });
    });

    test('HTML in a body is escaped, except on a path the module exempted', async () => {
        const body = JSON.stringify({ content: '<b>x</b>' });
        const escaped = await (await json(s.base, '/api/v1/t/body', { method: 'POST', body })).json();
        assert.equal(escaped.body.content.includes('<b>'), false);
        const kept = await (await json(s.base, '/api/v1/t/html', { method: 'POST', body })).json();
        assert.equal(kept.body.content, '<b>x</b>');
    });

    test('a module path alias is rewritten, query untouched', async () => {
        const r = await fetch(s.base + '/api/v1/t/deals');
        assert.deepEqual(await r.json(), { hit: 'offers' });
    });

    test('raw body is kept only for the declared webhook path', async () => {
        const body = '{"event":"payment.captured"}';
        const hook = await (await json(s.base, '/api/v1/t/webhook/razorpay', { method: 'POST', body })).json();
        assert.equal(hook.raw, body);
        const other = await (await json(s.base, '/api/v1/t/body', { method: 'POST', body })).json();
        assert.equal(other.raw, null);
    });

    test('a CORS preflight from an unlisted origin gets no allow header', async () => {
        const r = await fetch(s.base + '/api/v1/health', {
            method: 'OPTIONS',
            headers: { origin: 'https://evil.example', 'access-control-request-method': 'GET' },
        });
        assert.equal(r.headers.get('access-control-allow-origin'), null);
    });
});

describe('app (production config)', () => {
    let s;
    before(async () => {
        const secrets = { JWT_ACCESS_SECRET: 'a'.repeat(40), JWT_REFRESH_SECRET: 'b'.repeat(40) };
        s = await startWith(parseEnv({ NODE_ENV: 'production', MONGODB_URI: 'mongodb://x/y', ...secrets }), {
            healthCheck: async () => ({ status: 'DOWN' }),
        });
    });
    after(() => new Promise((r) => s.server.close(r)));

    test('an unexpected 5xx is masked, so no connection string leaks', async () => {
        const r = await fetch(s.base + '/api/v1/t/boom');
        const b = await r.json();
        assert.equal(r.status, 500);
        assert.equal(b.message, 'Internal server error');
        assert.equal(JSON.stringify(b).includes('mongodb://'), false);
    });

    test('a 5xx marked `expose` keeps its text', async () => {
        const r = await fetch(s.base + '/api/v1/t/exposed');
        assert.equal(r.status, 503);
        assert.equal((await r.json()).message, 'Payments are paused');
    });

    test('/health is 503 when the database is DOWN', async () => {
        assert.equal((await fetch(s.base + '/health')).status, 503);
    });
});

describe('app wiring', () => {
    test('a throwing health check is a 503, not a crash', async () => {
        const s = await startWith(parseEnv({}), { healthCheck: async () => { throw new Error('x'); } });
        const r = await fetch(s.base + '/health');
        assert.equal(r.status, 503);
        await new Promise((res) => s.server.close(res));
    });

    test('apiGuards run before module routes (a rate limiter would sit here)', async () => {
        const s = await startWith(parseEnv({}), {
            healthCheck: async () => ({ status: 'UP' }),
            apiGuards: [(_q, res) => res.status(429).json({ success: false, message: 'slow down' })],
        });
        assert.equal((await fetch(s.base + '/api/v1/health')).status, 429);
        assert.equal((await fetch(s.base + '/health')).status, 200); // probes bypass guards
        await new Promise((res) => s.server.close(res));
    });

    test('createApp refuses to build with conflicting modules', () => {
        const dup = defineModule({ name: 'test2', mounts: [{ path: '/v1/t', handlers: [echo] }] });
        assert.throws(() => createApp({ modules: [testModule, dup], config: parseEnv({}) }), /claimed by both/);
    });
});
