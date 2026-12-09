import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createRideRoute } from '../rideRoute.js';

const A = [75.8577, 22.7196];
const B = [75.8937, 22.7533];
const quiet = { warn() {}, info() {}, error() {} };
const okReply = { status: 'OK', routes: [{ overview_polyline: { points: 'abc123' }, legs: [{ distance: { value: 5200 }, duration: { value: 840 } }] }] };
const mk = ({ key = 'KEY', reply = okReply, now = () => 0 } = {}) => {
    const calls = [];
    const fetchImpl = async (url) => { calls.push(url); return { json: async () => (typeof reply === 'function' ? reply() : reply) }; };
    return { calls, route: createRideRoute({ fetchImpl, mapSettings: { getDistanceMatrixApiKey: async () => key }, now, log: quiet }) };
};

describe('taxi ride route (the road drawn on the booking map)', () => {
    test('returns the encoded road with distance and minutes, asking Google with the server key', async () => {
        const { calls, route } = mk();
        const r = await route.routeFor({ pickup: A, drop: B });
        assert.deepEqual(r, { polyline: 'abc123', distanceKm: 5.2, durationMinutes: 14 });
        assert.match(calls[0], /origin=22\.7196,75\.8577&destination=22\.7533,75\.8937&mode=driving&key=KEY/);
    });

    test('stops become waypoints in order, and distance and minutes cover every leg', async () => {
        const leg = (d, t) => ({ distance: { value: d }, duration: { value: t } });
        const { calls, route } = mk({ reply: { status: 'OK', routes: [{ overview_polyline: { points: 'via' }, legs: [leg(2000, 300), leg(3300, 480)] }] } });
        const r = await route.routeFor({ pickup: A, drop: B, stops: [{ lat: 22.72, lng: 75.86, address: 'x' }, 'unusable', [75.87, 22.73]] });
        assert.deepEqual(r, { polyline: 'via', distanceKm: 5.3, durationMinutes: 13 });
        assert.match(calls[0], /destination=22\.7533,75\.8937&waypoints=22\.72,75\.86%7C22\.73,75\.87&mode=driving/);
    });

    test('the same ends with and without a stop are two different roads', async () => {
        const { calls, route } = mk();
        await route.routeFor({ pickup: A, drop: B });
        await route.routeFor({ pickup: A, drop: B, stops: [[75.87, 22.73]] });
        await route.routeFor({ pickup: A, drop: B, stops: [[75.87, 22.73]] });
        assert.equal(calls.length, 2);
        assert.doesNotMatch(calls[0], /waypoints/);
    });

    test('the same trip is asked once in ten minutes, then again', async () => {
        let t = 0;
        const { calls, route } = mk({ now: () => t });
        await route.routeFor({ pickup: A, drop: B });
        await route.routeFor({ pickup: A, drop: B });
        assert.equal(calls.length, 1);
        t = 11 * 60_000;
        await route.routeFor({ pickup: A, drop: B });
        assert.equal(calls.length, 2);
    });

    test('no key, a Google refusal or a bad point give an empty road, never an error', async () => {
        const none = { polyline: '', distanceKm: null, durationMinutes: null };
        assert.deepEqual(await mk({ key: '' }).route.routeFor({ pickup: A, drop: B }), none);
        assert.deepEqual(await mk({ reply: { status: 'REQUEST_DENIED', error_message: 'no' } }).route.routeFor({ pickup: A, drop: B }), none);
        assert.deepEqual(await mk().route.routeFor({ pickup: A, drop: 'nowhere' }), none);
        const boom = createRideRoute({ fetchImpl: async () => { throw new Error('offline'); }, mapSettings: { getDistanceMatrixApiKey: async () => 'K' }, log: quiet });
        assert.deepEqual(await boom.routeFor({ pickup: A, drop: B }), none);
    });
});
