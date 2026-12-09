import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { parseEnv } from '../config/env.js';
import { createOriginCheck } from '../http/cors.js';
import { createPathAliases } from '../http/pathAliases.js';
import { stripNullsDeep } from '../http/sanitize.js';
import { createLogger } from '../logger/logger.js';
import { createScheduler } from '../jobs/scheduler.js';
import { defineModule } from '../modules/defineModule.js';
import { buildRegistry } from '../modules/registry.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

describe('parseEnv', () => {
    test('applies defaults', () => {
        const c = parseEnv({});
        assert.equal(c.port, 5000);
        assert.equal(c.nodeEnv, 'development');
        assert.equal(c.http.jsonLimit, '25mb');
        assert.equal(c.redis.enabled, false);
    });

    test('production requires MONGODB_URI', () => {
        assert.throws(() => parseEnv({ NODE_ENV: 'production' }), /MONGODB_URI is required/);
    });

    test('production rejects a wildcard CORS origin (credentials are on)', () => {
        assert.throws(
            () => parseEnv({ NODE_ENV: 'production', MONGODB_URI: 'mongodb://x/y', CORS_ALLOWED_ORIGINS: '*' }),
            /must not contain \*/
        );
    });

    test('REDIS_ENABLED without a URL or host fails at boot', () => {
        assert.throws(() => parseEnv({ REDIS_ENABLED: 'true' }), /REDIS_URL or REDIS_HOST/);
    });

    test('builds the redis url from host, port and password', () => {
        const c = parseEnv({ REDIS_ENABLED: 'true', REDIS_HOST: 'h', REDIS_PORT: '6380', REDIS_PASSWORD: 'p@ss' });
        assert.equal(c.redis.url, 'redis://:p%40ss@h:6380');
    });

    test('reports every problem at once, with the variable name', () => {
        assert.throws(() => parseEnv({ PORT: 'abc', NODE_ENV: 'nope' }), (e) => /PORT/.test(e.message) && /NODE_ENV/.test(e.message));
    });

    test('flag parsing is case-insensitive and blank falls back', () => {
        assert.equal(parseEnv({ REDIS_ENABLED: 'FALSE' }).redis.enabled, false);
        assert.equal(parseEnv({ REDIS_ENABLED: '' }).redis.enabled, false);
    });
});

describe('createOriginCheck', () => {
    const check = createOriginCheck({
        origins: ['https://admin.example.com'],
        hostSuffixes: ['.example.com'],
        isProd: true,
    });

    test('no Origin header (mobile, curl) is allowed', () => assert.equal(check(undefined), true));
    test('exact origin is allowed', () => assert.equal(check('https://admin.example.com'), true));
    test('suffix matches subdomains and the bare domain', () => {
        assert.equal(check('https://shop.example.com'), true);
        assert.equal(check('https://example.com'), true);
    });
    test('suffix does not match a lookalike host', () => {
        assert.equal(check('https://evilexample.com'), false);
        assert.equal(check('https://example.com.evil.io'), false);
    });
    test('arbitrary *.vercel.app is NOT allowed', () => assert.equal(check('https://anything.vercel.app'), false));
    test('localhost is blocked in production, allowed in development', () => {
        assert.equal(check('http://localhost:5173'), false);
        assert.equal(createOriginCheck({ isProd: false })('http://localhost:5173'), true);
    });
    test('a malformed origin is rejected, not thrown', () => assert.equal(check('not a url'), false));
});

describe('createPathAliases', () => {
    const alias = createPathAliases([['/deals', '/offers'], ['/my-deals', '/my-offers'], ['/item-extras', '/addons']]);

    test('rewrites a whole path segment', () => {
        assert.equal(alias.rewritePath('/food/admin/deals/12'), '/food/admin/offers/12');
        assert.equal(alias.rewritePath('/food/admin/my-deals'), '/food/admin/my-offers');
    });
    test('does not rewrite part of a longer segment', () => {
        assert.equal(alias.rewritePath('/food/my-deals-history'), '/food/my-deals-history');
        assert.equal(alias.rewritePath('/food/ideals'), '/food/ideals');
    });
    test('never touches the query string', () => {
        const req = { url: '/admin/deals?q=deals' };
        alias(req, {}, () => {});
        assert.equal(req.url, '/admin/offers?q=deals');
    });
});

describe('stripNullsDeep', () => {
    test('removes nulls at every depth, keeps falsy non-nulls', () => {
        assert.deepEqual(
            stripNullsDeep({ a: null, b: 0, c: '', d: false, e: { f: null, g: [1, null, { h: null, i: 2 }] } }),
            { b: 0, c: '', d: false, e: { g: [1, null, { i: 2 }] } }
        );
    });
});

describe('logger', () => {
    test('writes one JSON line with bindings and respects the level', () => {
        const lines = [];
        const log = createLogger({ level: 'warn', json: true, write: (_l, line) => lines.push(line) }).child({ requestId: 'r1' });
        log.info('hidden');
        log.warn('shown', { ms: 5 });
        assert.equal(lines.length, 1);
        const e = JSON.parse(lines[0]);
        assert.deepEqual([e.level, e.msg, e.requestId, e.ms], ['warn', 'shown', 'r1', 5]);
    });
    test('an Error as meta keeps message and stack', () => {
        const lines = [];
        createLogger({ json: true, write: (_l, line) => lines.push(line) }).error('boom', new Error('bad'));
        const e = JSON.parse(lines[0]);
        assert.equal(e.err, 'bad');
        assert.ok(e.stack);
    });
});

describe('scheduler', () => {
    const quiet = { info() {}, warn() {}, error() {}, debug() {} };

    test('never overlaps runs of the same job', async () => {
        const s = createScheduler({ log: quiet });
        let active = 0, maxActive = 0, runs = 0;
        s.start([{ name: 'slow', everyMs: 5, runOnStart: true, run: async () => {
            active++; maxActive = Math.max(maxActive, active); runs++;
            await sleep(30);
            active--;
        } }]);
        await sleep(150);
        await s.stop();
        assert.equal(maxActive, 1);
        assert.ok(runs >= 2);
    });

    test('a throwing job is logged and keeps running', async () => {
        const errors = [];
        const s = createScheduler({ log: { ...quiet, error: (m) => errors.push(m) } });
        let runs = 0;
        s.start([{ name: 'flaky', everyMs: 5, runOnStart: true, run: async () => { runs++; throw new Error('nope'); } }]);
        await sleep(60);
        await s.stop();
        assert.ok(runs >= 2);
        assert.match(errors[0], /job flaky failed: nope/);
    });

    test('stop() waits for a run already in flight', async () => {
        const s = createScheduler({ log: quiet });
        let finished = false;
        s.start([{ name: 'inflight', everyMs: 1000, runOnStart: true, run: async () => { await sleep(40); finished = true; } }]);
        await sleep(10);
        await s.stop();
        assert.equal(finished, true);
        assert.deepEqual(s.activeJobs, []);
    });

    test('rejects an invalid job definition', () => {
        assert.throws(() => createScheduler({ log: quiet }).start([{ name: 'x', everyMs: 0, run() {} }]), /Invalid job/);
    });
});

describe('module registry', () => {
    const h = [(_q, _s, n) => n()];

    test('combines manifests and namespaces job names', () => {
        const a = defineModule({ name: 'a', mounts: [{ path: '/v1/a', handlers: h }], jobs: [{ name: 'expire', everyMs: 1, run() {} }], http: { stripNullPrefixes: ['/api/v1/a'] } });
        const b = defineModule({ name: 'b', mounts: [{ path: '/v1/b', handlers: h }], jobs: [{ name: 'expire', everyMs: 1, run() {} }] });
        const reg = buildRegistry([a, b]);
        assert.deepEqual(reg.jobs.map((j) => j.name), ['a:expire', 'b:expire']);
        assert.deepEqual(reg.stripNullPrefixes, ['/api/v1/a']);
        assert.equal(reg.mounts.length, 2);
    });

    test('refuses duplicate module names', () => {
        const m = defineModule({ name: 'a' });
        assert.throws(() => buildRegistry([m, m]), /Duplicate module name: a/);
    });

    test('refuses two modules mounting the same path (trailing slash ignored)', () => {
        const a = defineModule({ name: 'a', mounts: [{ path: '/v1/x', handlers: h }] });
        const b = defineModule({ name: 'b', mounts: [{ path: '/v1/x/', handlers: h }] });
        assert.throws(() => buildRegistry([a, b]), /claimed by both "a" and "b"/);
    });

    test('defineModule validates its manifest', () => {
        assert.throws(() => defineModule({}), /string `name`/);
        assert.throws(() => defineModule({ name: 'a', mounts: [{ path: 'no-slash', handlers: h }] }), /must start with "\/"/);
        assert.throws(() => defineModule({ name: 'a', mounts: [{ path: '/x', handlers: [] }] }), /no handlers/);
        assert.throws(() => defineModule({ name: 'a', jobs: [{ name: 'j', everyMs: 0, run() {} }] }), /invalid job/);
    });
});
