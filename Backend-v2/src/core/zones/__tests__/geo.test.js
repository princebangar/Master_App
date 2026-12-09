import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { haversineKm, extractCoords, isPointInPolygon, isPointInCircle, zoneSpan, mostSpecificFirst, zoneContains, detectZoneId } from '../geo.js';

const ring = (minLat, maxLat, minLng, maxLng) => [
    { latitude: minLat, longitude: minLng }, { latitude: minLat, longitude: maxLng },
    { latitude: maxLat, longitude: maxLng }, { latitude: maxLat, longitude: minLng },
];
// Indore city box, and a country-wide box that contains it
const INDORE = { _id: 'indore', isActive: true, coordinates: ring(22.6, 22.85, 75.7, 76.0) };
const INDIA = { _id: 'india', isActive: true, coordinates: ring(8, 37, 68, 97) };

describe('haversineKm', () => {
    test('known distances', () => {
        assert.ok(Math.abs(haversineKm(28.6139, 77.2090, 19.0760, 72.8777) - 1153) < 6, 'Delhi to Mumbai');
        assert.ok(Math.abs(haversineKm(22.7196, 75.8577, 23.2599, 77.4126) - 170) < 6, 'Indore to Bhopal');
    });
    test('zero for the same point, symmetric, never negative or NaN', () => {
        assert.equal(haversineKm(22.7, 75.8, 22.7, 75.8), 0);
        assert.equal(haversineKm(10, 20, 30, 40), haversineKm(30, 40, 10, 20));
        assert.ok(haversineKm(-90, 0, 90, 180) > 0);
    });
});

describe('extractCoords', () => {
    const at = (coordinates) => extractCoords({ location: { coordinates } });
    test('a valid [lng, lat] pair, strings that are numbers included', () => {
        assert.deepEqual(at([75.86, 22.72]), [75.86, 22.72]);
        assert.deepEqual(at(['75.86', '22.72']), [75.86, 22.72]);
    });
    test('anything that is not a usable pair is null: null and "" must not read as 0,0', () => {
        for (const bad of [undefined, null, [], [1], [1, 2, 3], [null, 22], [75, null], ['', 22], [NaN, 1], ['x', 1], [true, 1], [200, 10], [10, 95], 'str']) {
            assert.equal(at(bad), null, JSON.stringify(bad));
        }
        assert.equal(extractCoords(null), null);
        assert.equal(extractCoords({}), null);
    });
    test('the poles and the date line are valid', () => {
        assert.deepEqual(at([180, 90]), [180, 90]);
        assert.deepEqual(at([-180, -90]), [-180, -90]);
    });
});

describe('isPointInPolygon', () => {
    const square = ring(0, 10, 0, 10);
    test('inside, outside, and far outside', () => {
        assert.equal(isPointInPolygon(5, 5, square), true);
        assert.equal(isPointInPolygon(15, 5, square), false);
        assert.equal(isPointInPolygon(5, -3, square), false);
    });
    test('a ring of fewer than 3 points, or none, contains nothing', () => {
        assert.equal(isPointInPolygon(5, 5, []), false);
        assert.equal(isPointInPolygon(5, 5, square.slice(0, 2)), false);
        assert.equal(isPointInPolygon(5, 5, null), false);
        assert.equal(isPointInPolygon(5, 5, undefined), false);
    });
    test('a ring with a broken vertex contains nothing instead of a wrong answer', () => {
        assert.equal(isPointInPolygon(5, 5, [...square.slice(0, 3), { latitude: 'x', longitude: 5 }]), false);
    });
    test('a concave polygon: the notch is outside', () => {
        const L = [{ latitude: 0, longitude: 0 }, { latitude: 0, longitude: 10 }, { latitude: 4, longitude: 10 }, { latitude: 4, longitude: 4 }, { latitude: 10, longitude: 4 }, { latitude: 10, longitude: 0 }];
        assert.equal(isPointInPolygon(2, 2, L), true);
        assert.equal(isPointInPolygon(8, 2, L), true);
        assert.equal(isPointInPolygon(8, 8, L), false, 'the cut-out corner');
    });
});

describe('circles and zoneContains', () => {
    test('a circle of 5 km', () => {
        const centre = { lat: 22.72, lng: 75.86 };
        assert.equal(isPointInCircle(22.73, 75.86, centre, 5000), true);
        assert.equal(isPointInCircle(22.80, 75.86, centre, 5000), false);
        assert.equal(isPointInCircle(22.73, 75.86, centre, 0), false);
        assert.equal(isPointInCircle(22.73, 75.86, { lat: 'x' }, 5000), false);
    });
    test('zoneContains picks the right test for the zone', () => {
        assert.equal(zoneContains(INDORE, 22.7, 75.8), true);
        assert.equal(zoneContains({ boundary_mode: 'circle', circle_center: { lat: 22.7, lng: 75.8 }, circle_radius_meters: 1000 }, 22.701, 75.801), true);
        assert.equal(zoneContains({ boundary_mode: 'circle' }, 22.7, 75.8), false);
    });
});

describe('most specific zone wins when zones overlap', () => {
    test('a city zone is smaller than the country zone', () => {
        assert.ok(zoneSpan(INDORE) < zoneSpan(INDIA));
        assert.equal(zoneSpan({ coordinates: [] }), Infinity);
        assert.equal(zoneSpan(null), Infinity);
        assert.ok(Number.isFinite(zoneSpan({ boundary_mode: 'circle', circle_radius_meters: 5000 })));
        assert.equal(zoneSpan({ boundary_mode: 'circle' }), Infinity);
    });
    test('whatever order the database returns them, the city zone wins inside its boundary', () => {
        const point = [75.86, 22.72];
        for (const zones of [[INDIA, INDORE], [INDORE, INDIA]]) assert.equal(detectZoneId(zones, point), 'indore');
    });
    test('outside every city zone the country zone answers', () => {
        assert.equal(detectZoneId([INDIA, INDORE], [77.2, 28.6]), 'india');
    });
    test('no zone, an inactive zone, or no point is null', () => {
        assert.equal(detectZoneId([], [75.86, 22.72]), null);
        assert.equal(detectZoneId([{ ...INDORE, isActive: false }], [75.86, 22.72]), null);
        assert.equal(detectZoneId([INDORE], null), null);
        assert.equal(detectZoneId([INDORE], [10, 10]), null);
        assert.equal(detectZoneId(null, [75.86, 22.72]), null);
    });
    test('mostSpecificFirst copies, never mutates, and tolerates bad input', () => {
        const input = [INDIA, INDORE];
        assert.deepEqual(mostSpecificFirst(input).map((z) => z._id), ['indore', 'india']);
        assert.deepEqual(input.map((z) => z._id), ['india', 'indore']);
        assert.deepEqual(mostSpecificFirst(null), []);
    });
});
