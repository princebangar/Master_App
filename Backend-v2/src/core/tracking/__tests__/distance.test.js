import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createDistanceResolver } from '../distance.js';
import { haversineKm } from '../../zones/geo.js';

const quiet = { info() {}, warn() {}, error() {}, debug() {} };
const A = { lat: 22.72, lng: 75.86 };
const B = { lat: 22.76, lng: 75.9 };

const okResponse = (metres) => ({ json: async () => ({ status: 'OK', rows: [{ elements: [{ status: 'OK', distance: { value: metres } }] }] }) });

const make = (over = {}) => {
    const calls = [];
    const clock = { t: 1_000_000 };
    const resolver = createDistanceResolver({
        getApiKey: async () => 'KEY',
        fetchImpl: async (url, init) => { calls.push({ url: String(url), init }); return okResponse(5400); },
        log: quiet,
        now: () => clock.t,
        ...over,
    });
    return { ...resolver, calls, clock };
};

describe('delivery distance', () => {
    test('uses the road distance from Google, rounded to 2 places', async () => {
        const d = make({ fetchImpl: async () => okResponse(5437) });
        assert.deepEqual(await d.resolveDeliveryDistanceKm(A, B), { km: 5.44, source: 'road' });
    });

    test('the request names both points, driving mode, the key from settings, and can be aborted', async () => {
        const d = make();
        await d.resolveDeliveryDistanceKm(A, B);
        const url = new URL(d.calls[0].url);
        assert.equal(url.searchParams.get('origins'), '22.72,75.86');
        assert.equal(url.searchParams.get('destinations'), '22.76,75.9');
        assert.equal(url.searchParams.get('mode'), 'driving');
        assert.equal(url.searchParams.get('key'), 'KEY');
        assert.ok(d.calls[0].init.signal);
    });

    test('a repeat is served from the cache (cart views must not bill Google each time)', async () => {
        const d = make();
        await d.resolveDeliveryDistanceKm(A, B);
        await d.resolveDeliveryDistanceKm(A, B);
        await d.resolveDeliveryDistanceKm({ lat: 22.72001, lng: 75.86001 }, B); // within ~1 m: same entry
        assert.equal(d.calls.length, 1);
    });

    test('a road answer is cached for 24 h, then looked up again', async () => {
        const d = make();
        await d.resolveDeliveryDistanceKm(A, B);
        d.clock.t += 24 * 3600_000 - 1;
        await d.resolveDeliveryDistanceKm(A, B);
        assert.equal(d.calls.length, 1);
        d.clock.t += 2;
        await d.resolveDeliveryDistanceKm(A, B);
        assert.equal(d.calls.length, 2);
    });

    test('no Google key: a scaled straight line (never bare straight line), marked as an estimate', async () => {
        const d = make({ getApiKey: async () => null });
        const r = await d.resolveDeliveryDistanceKm(A, B);
        const straight = haversineKm(A.lat, A.lng, B.lat, B.lng);
        assert.equal(r.source, 'straight_line_estimated');
        assert.equal(r.km, Math.round(straight * 1.4 * 100) / 100);
        assert.ok(r.km > straight, 'an estimate that is roughly right beats one that is reliably 40% low');
        assert.equal(d.calls.length, 0);
    });

    test('the road factor is configurable (hill roads run higher)', async () => {
        const d = make({ getApiKey: async () => null, roadFactor: 2 });
        const r = await d.resolveDeliveryDistanceKm(A, B);
        assert.equal(r.km, Math.round(haversineKm(A.lat, A.lng, B.lat, B.lng) * 2 * 100) / 100);
    });

    test('a degraded estimate is cached for ONE MINUTE only, so a recovered Google is used again', async () => {
        let up = false;
        const d = make({ fetchImpl: async () => { if (!up) throw new Error('network down'); return okResponse(7000); } });
        assert.equal((await d.resolveDeliveryDistanceKm(A, B)).source, 'straight_line_estimated');
        d.clock.t += 59_000;
        assert.equal((await d.resolveDeliveryDistanceKm(A, B)).source, 'straight_line_estimated', 'still within the minute');
        up = true;
        d.clock.t += 2_000;
        assert.deepEqual(await d.resolveDeliveryDistanceKm(A, B), { km: 7, source: 'road' });
    });

    test('every failure mode falls back instead of throwing', async () => {
        const cases = {
            'fetch throws': async () => { throw new Error('boom'); },
            'invalid JSON': async () => ({ json: async () => { throw new SyntaxError('bad'); } }),
            'REQUEST_DENIED': async () => ({ json: async () => ({ status: 'REQUEST_DENIED', error_message: 'bad key' }) }),
            'ZERO_RESULTS': async () => ({ json: async () => ({ status: 'OK', rows: [{ elements: [{ status: 'ZERO_RESULTS' }] }] }) }),
            'no rows': async () => ({ json: async () => ({ status: 'OK', rows: [] }) }),
            'negative distance': async () => okResponse(-5),
            'non-numeric distance': async () => okResponse('far'),
            'null body': async () => ({ json: async () => null }),
        };
        for (const [name, fetchImpl] of Object.entries(cases)) {
            const r = await make({ fetchImpl }).resolveDeliveryDistanceKm(A, B);
            assert.equal(r.source, 'straight_line_estimated', name);
            assert.ok(Number.isFinite(r.km) && r.km > 0, name);
        }
    });

    test('a hung request is aborted after the timeout and falls back', async () => {
        const d = make({
            timeoutMs: 30,
            fetchImpl: (_url, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')))),
        });
        const started = Date.now();
        const r = await d.resolveDeliveryDistanceKm(A, B);
        assert.ok(Date.now() - started < 1500);
        assert.equal(r.source, 'straight_line_estimated');
    });

    test('a key lookup that throws falls back too', async () => {
        const d = make({ getApiKey: async () => { throw new Error('settings down'); } });
        assert.equal((await d.resolveDeliveryDistanceKm(A, B)).source, 'straight_line_estimated');
    });

    test('a missing, partial or out-of-range point is "unknown" (0 km), never a crash and never a lookup', async () => {
        const d = make();
        for (const bad of [null, undefined, {}, { lat: 22 }, { lat: 'x', lng: 75 }, { lat: null, lng: null }, { lat: '', lng: '' }, { lat: 95, lng: 75 }, { lat: 22, lng: 200 }]) {
            assert.deepEqual(await d.resolveDeliveryDistanceKm(bad, B), { km: 0, source: 'unknown' }, JSON.stringify(bad));
            assert.deepEqual(await d.resolveDeliveryDistanceKm(A, bad), { km: 0, source: 'unknown' }, JSON.stringify(bad));
        }
        assert.equal(d.calls.length, 0);
    });

    test('numeric strings are accepted as coordinates', async () => {
        const d = make();
        assert.equal((await d.resolveDeliveryDistanceKm({ lat: '22.72', lng: '75.86' }, B)).source, 'road');
    });

    test("source 'straight' prices on the straight line again, without calling Google", async () => {
        const d = make({ source: 'straight' });
        const r = await d.resolveDeliveryDistanceKm(A, B);
        assert.equal(r.source, 'straight_line');
        assert.equal(r.km, Math.round(haversineKm(A.lat, A.lng, B.lat, B.lng) * 100) / 100);
        assert.equal(d.calls.length, 0);
    });

    test('the cache is bounded: the oldest entry is evicted', async () => {
        const d = make({ maxEntries: 3 });
        for (let i = 0; i < 10; i += 1) await d.resolveDeliveryDistanceKm({ lat: 22 + i * 0.01, lng: 75 }, B);
        assert.equal(d.size(), 3);
        d.clear();
        assert.equal(d.size(), 0);
    });

    test('the same trip in the opposite direction is its own entry (one-way roads)', async () => {
        const d = make();
        await d.resolveDeliveryDistanceKm(A, B);
        await d.resolveDeliveryDistanceKm(B, A);
        assert.equal(d.calls.length, 2);
    });
});
