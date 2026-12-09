import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { parseLocation, createLocationThrottle } from '../riderLocation.js';

describe('parseLocation', () => {
    const now = () => 1_000_000_000;
    test('accepts lat/lng, latitude/longitude and GeoJSON coordinates', () => {
        assert.equal(parseLocation({ lat: 22.7, lng: 75.8 }, { now }).lat, 22.7);
        assert.equal(parseLocation({ latitude: '22.7', longitude: '75.8' }, { now }).lng, 75.8);
        const g = parseLocation({ coordinates: [75.8, 22.7] }, { now });
        assert.deepEqual([g.lat, g.lng], [22.7, 75.8]);
    });

    test('rejects junk, out-of-range and the 0,0 "no fix" value', () => {
        for (const bad of [null, 'x', [], {}, { lat: 'a', lng: 1 }, { lat: 91, lng: 0.5 }, { lat: 10, lng: 181 }, { lat: 0, lng: 0 }, { lat: null, lng: 5 }, { lat: '', lng: 5 }]) {
            assert.ok(parseLocation(bad, { now }).error, JSON.stringify(bad));
        }
    });

    test('cleans heading, speed and the timestamp', () => {
        const r = parseLocation({ lat: 1, lng: 1, heading: -90, speed: 9999, timestamp: 5 }, { now });
        assert.equal(r.heading, 270);
        assert.equal(r.speed, 70);
        assert.equal(r.timestamp, now(), 'a phone clock far from ours is not trusted');
        assert.equal(parseLocation({ lat: 1, lng: 1, timestamp: now() - 1000 }, { now }).timestamp, now() - 1000);
        assert.equal(parseLocation({ lat: 1, lng: 1, speed: -3 }, { now }).speed, 0);
    });
});

describe('location throttle', () => {
    test('one update per interval per rider; riders do not share a budget', () => {
        let t = 0;
        const th = createLocationThrottle({ minIntervalMs: 2000, minMoveMeters: 0, now: () => t });
        assert.equal(th.check('a', { lat: 22, lng: 75 }).ok, true);
        t = 1000;
        assert.deepEqual(th.check('a', { lat: 22.01, lng: 75 }), { ok: false, reason: 'throttled' });
        assert.equal(th.check('b', { lat: 22, lng: 75 }).ok, true);
        t = 2000;
        assert.equal(th.check('a', { lat: 22.01, lng: 75 }).ok, true);
    });

    test('a parked rider is quiet until the keep-alive, then reports once', () => {
        let t = 0;
        const th = createLocationThrottle({ minIntervalMs: 2000, minMoveMeters: 5, keepAliveMs: 15_000, now: () => t });
        assert.equal(th.check('a', { lat: 22, lng: 75 }).ok, true);
        t = 3000;
        assert.deepEqual(th.check('a', { lat: 22.000001, lng: 75 }), { ok: false, reason: 'unchanged' });
        t = 16_000;
        assert.equal(th.check('a', { lat: 22.000001, lng: 75 }).ok, true);
        t = 19_000; // moved ~110 m
        assert.equal(th.check('a', { lat: 22.001, lng: 75 }).ok, true);
    });

    test('memory is bounded', () => {
        let t = 0;
        const th = createLocationThrottle({ minIntervalMs: 1, now: () => (t += 10), maxKeys: 8 });
        for (let i = 0; i < 100; i += 1) th.check(`r${i}`, { lat: 1, lng: 1 });
        assert.ok(th.size <= 8);
    });
});
