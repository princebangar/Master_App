import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createArrivalEta } from '../arrivalEta.js';

const quiet = { warn() {}, error() {}, info() {} };
const DEST = { lat: 22.72, lng: 75.86 };
const O = (n) => ({ lat: 22.72 + n * 0.001, lng: 75.86 });
const matrix = (secs) => ({ status: 'OK', rows: secs.map((s) => ({ elements: [s === null ? { status: 'NOT_FOUND' } : { status: 'OK', duration: { value: s } }] })) });
const reply = (body) => async () => ({ json: async () => body });

describe('road arrival times for a few drivers', () => {
    test('one request answers all the drivers: they are the origins, the pickup is the one destination', async () => {
        let seen; let calls = 0;
        const eta = createArrivalEta({ getApiKey: async () => 'KEY-1', log: quiet, fetchImpl: async (u) => { calls += 1; seen = new URL(u); return { json: async () => matrix([600, 120, 300]) }; } });
        const out = await eta.etaSeconds([O(1), O(2), O(3)], DEST);
        assert.deepEqual(out, [600, 120, 300]);
        assert.equal(calls, 1);
        assert.equal(seen.searchParams.get('origins').split('|').length, 3);
        assert.equal(seen.searchParams.get('destinations'), '22.72,75.86');
        assert.equal(seen.searchParams.get('mode'), 'driving');
        assert.equal(seen.searchParams.get('key'), 'KEY-1');
    });
    test('answers are kept for a minute, per driver position and pickup: the second round of a search asks Google nothing', async () => {
        let calls = 0; let t = 1_000_000;
        const eta = createArrivalEta({ getApiKey: async () => 'K', log: quiet, now: () => t, fetchImpl: async () => { calls += 1; return { json: async () => matrix([100, 200]) }; } });
        await eta.etaSeconds([O(1), O(2)], DEST);
        assert.deepEqual(await eta.etaSeconds([O(1), O(2)], DEST), [100, 200]);
        assert.equal(calls, 1);
        t += 61_000;
        await eta.etaSeconds([O(1), O(2)], DEST);
        assert.equal(calls, 2, 'after a minute it asks again');
        // a driver who moved 50 m (same ~100 m cell) shares the answer; a new driver is asked for alone
        t += 1;
        let asked = null;
        const e2 = createArrivalEta({ getApiKey: async () => 'K', log: quiet, fetchImpl: async (u) => { asked = new URL(u).searchParams.get('origins').split('|').length; return { json: async () => matrix([77]) }; } });
        await e2.etaSeconds([O(1)], DEST);
        const out = await e2.etaSeconds([O(1), O(5)], DEST);
        assert.equal(asked, 1, 'only the driver not asked before goes to Google');
        assert.deepEqual(out, [77, 77]);
    });
    test('no key set up: nothing is asked and nothing is known', async () => {
        let calls = 0;
        const eta = createArrivalEta({ getApiKey: async () => null, log: quiet, fetchImpl: async () => { calls += 1; return { json: async () => ({}) }; } });
        assert.deepEqual(await eta.etaSeconds([O(1), O(2)], DEST), [null, null]);
        assert.equal(calls, 0);
        assert.deepEqual(await createArrivalEta({ getApiKey: async () => { throw new Error('db down'); }, log: quiet }).etaSeconds([O(1)], DEST), [null]);
    });
    test('a refusal, "no route" for one driver, a network failure and a timeout all leave those drivers unknown instead of throwing', async () => {
        const mk = (fetchImpl, extra = {}) => createArrivalEta({ getApiKey: async () => 'K', log: quiet, fetchImpl, ...extra });
        assert.deepEqual(await mk(reply({ status: 'REQUEST_DENIED', error_message: 'bad key' })).etaSeconds([O(1)], DEST), [null]);
        assert.deepEqual(await mk(reply(matrix([90, null, 400]))).etaSeconds([O(1), O(2), O(3)], DEST), [90, null, 400]);
        assert.deepEqual(await mk(async () => { throw new Error('ECONNRESET'); }).etaSeconds([O(1)], DEST), [null]);
        const slow = (u, { signal }) => new Promise((_, rej) => signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
        assert.deepEqual(await mk(slow, { timeoutMs: 20 }).etaSeconds([O(1)], DEST), [null]);
    });
    test('bad points are skipped, at most ten drivers are asked, and the key is never logged', async () => {
        const logs = []; let n = 0;
        const eta = createArrivalEta({ getApiKey: async () => 'SECRET-KEY-9', log: { warn: (m) => logs.push(m), error: (m) => logs.push(m), info: (m) => logs.push(m) }, fetchImpl: async (u) => { n = new URL(u).searchParams.get('origins').split('|').length; return { json: async () => ({ status: 'OVER_QUERY_LIMIT' }) }; } });
        const many = Array.from({ length: 14 }, (_, i) => O(i + 1));
        const out = await eta.etaSeconds([{ lat: 'x', lng: 1 }, ...many], DEST);
        assert.equal(out.length, 15);
        assert.equal(n, 9, 'the bad point is skipped; the first ten entries are asked about');
        assert.ok(!logs.join(' ').includes('SECRET-KEY-9'));
        assert.deepEqual(await eta.etaSeconds([O(1)], { lat: 'no', lng: 'no' }), [null]);
    });
});
