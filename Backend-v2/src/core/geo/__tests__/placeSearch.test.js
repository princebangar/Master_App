import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createPlaceSearch } from '../placeSearch.js';

const quiet = { warn() {}, info() {}, error() {} };
const reply = { status: 'OK', results: [{ place_id: 'p1', name: 'Treasure Island Mall', formatted_address: 'MG Road, Indore', geometry: { location: { lat: 22.72, lng: 75.87 } } }, { name: 'no id', geometry: { location: { lat: 1, lng: 2 } } }] };
const mk = ({ key = 'K', body = reply, now = () => 0 } = {}) => {
    const calls = [];
    const fetchImpl = async (url) => { calls.push(url); return { json: async () => body }; };
    return { calls, svc: createPlaceSearch({ fetchImpl, mapSettings: { getDistanceMatrixApiKey: async () => key }, now, log: quiet }) };
};

describe('place search (the drop box of a ride)', () => {
    test('asks Google with the server key, biased to the customer, and returns clean places', async () => {
        const { calls, svc } = mk();
        const r = await svc.search({ q: 'treasure', lat: 22.72, lng: 75.86 });
        assert.deepEqual(r, { ok: true, results: [{ id: 'p1', title: 'Treasure Island Mall', text: 'Treasure Island Mall, MG Road, Indore', lat: 22.72, lng: 75.87 }] });
        assert.match(calls[0], /query=treasure/);
        assert.match(calls[0], /location=22\.72,75\.86&radius=30000/);
        assert.match(calls[0], /key=K/);
    });
    test('the same text near the same place is asked once an hour', async () => {
        let t = 0;
        const { calls, svc } = mk({ now: () => t });
        await svc.search({ q: 'Palasia', lat: 22.7, lng: 75.8 });
        await svc.search({ q: 'palasia', lat: 22.7, lng: 75.8 });
        assert.equal(calls.length, 1);
        t = 61 * 60_000;
        await svc.search({ q: 'Palasia', lat: 22.7, lng: 75.8 });
        assert.equal(calls.length, 2);
    });
    test('short text, no key, a Google refusal: no results, never an error; ZERO_RESULTS is a real empty answer', async () => {
        assert.deepEqual(await mk().svc.search({ q: 'a' }), { ok: true, results: [] });
        assert.deepEqual(await mk({ key: '' }).svc.search({ q: 'palasia' }), { ok: false, results: [] });
        assert.deepEqual(await mk({ body: { status: 'REQUEST_DENIED', error_message: 'Places API not enabled' } }).svc.search({ q: 'palasia' }), { ok: false, results: [] });
        assert.deepEqual(await mk({ body: { status: 'ZERO_RESULTS' } }).svc.search({ q: 'zzzz' }), { ok: true, results: [] });
    });
});
