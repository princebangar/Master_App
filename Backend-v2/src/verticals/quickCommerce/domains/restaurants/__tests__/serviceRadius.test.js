import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
    SERVICE_RADIUS_LIMITS as L, normalizeServiceRadiusSettings, validateServiceRadiusSettings, validateServiceRadius,
    resolveEffectiveServiceRadius, judgeServiceRadius,
} from '../serviceRadius.js';

describe('platform ceiling', () => {
    test('defaults to 20 km when never set or unusable', () => {
        for (const raw of [null, undefined, {}, { maxRadiusKm: 'x' }, { maxRadiusKm: 0 }, { maxRadiusKm: 500 }, { maxRadiusKm: true }, { maxRadiusKm: '' }]) {
            assert.equal(normalizeServiceRadiusSettings(raw).maxRadiusKm, L.DEFAULT_MAX_KM, JSON.stringify(raw));
        }
    });
    test('a valid ceiling is kept, rounded to 2 places; the bounds are inclusive', () => {
        assert.equal(normalizeServiceRadiusSettings({ maxRadiusKm: 12.345 }).maxRadiusKm, 12.35);
        assert.equal(normalizeServiceRadiusSettings({ maxRadiusKm: L.MIN_KM }).maxRadiusKm, 1);
        assert.equal(normalizeServiceRadiusSettings({ maxRadiusKm: L.ABSOLUTE_MAX_KM }).maxRadiusKm, 100);
    });
    test('validation gives a reason an admin can act on', () => {
        assert.match(validateServiceRadiusSettings({}).reason, /Enter the largest/);
        assert.match(validateServiceRadiusSettings({ maxRadiusKm: 'x' }).reason, /Enter the largest/);
        assert.match(validateServiceRadiusSettings({ maxRadiusKm: 0.5 }).reason, /at least 1 km/);
        assert.match(validateServiceRadiusSettings({ maxRadiusKm: 101 }).reason, /more than 100 km/);
        assert.deepEqual(validateServiceRadiusSettings({ maxRadiusKm: '15' }), { ok: true, reason: '', settings: { maxRadiusKm: 15 } });
        assert.equal(validateServiceRadiusSettings({ maxRadiusKm: true }).ok, false);
    });
});

describe('a restaurant\'s own radius', () => {
    test('blank clears it', () => {
        for (const v of [null, undefined, '']) assert.deepEqual(validateServiceRadius(v), { ok: true, reason: '', radiusKm: null });
    });
    test('bounded by 1 km and the platform ceiling, same for the restaurant and the admin', () => {
        assert.match(validateServiceRadius(0.1).reason, /at least 1 km/);
        assert.match(validateServiceRadius(21).reason, /more than 20 km/);
        assert.match(validateServiceRadius(21, { maxRadiusKm: 15 }).reason, /more than 15 km/);
        assert.equal(validateServiceRadius(20).radiusKm, 20);
        assert.equal(validateServiceRadius('7.555').radiusKm, 7.56);
        for (const bad of ['abc', NaN, true, {}, [5]]) assert.equal(validateServiceRadius(bad).ok, false, String(bad));
    });
});

describe('the radius actually enforced', () => {
    test('a restaurant with none gets the platform\'s, and says so', () => {
        assert.deepEqual(resolveEffectiveServiceRadius({ settings: { maxRadiusKm: 15 } }), { radiusKm: 15, savedRadiusKm: null, maxRadiusKm: 15, capped: false, isDefault: true });
        for (const v of [null, '', 0, -3, 'x', true]) assert.equal(resolveEffectiveServiceRadius({ restaurantRadiusKm: v }).isDefault, true, String(v));
    });
    test('its own radius can only NARROW the platform one', () => {
        assert.equal(resolveEffectiveServiceRadius({ restaurantRadiusKm: 6, settings: { maxRadiusKm: 15 } }).radiusKm, 6);
        const capped = resolveEffectiveServiceRadius({ restaurantRadiusKm: 12, settings: { maxRadiusKm: 8 } });
        assert.deepEqual([capped.radiusKm, capped.savedRadiusKm, capped.capped], [8, 12, true]);
    });
    test('raising the ceiling again restores what the restaurant saved', () => {
        assert.equal(resolveEffectiveServiceRadius({ restaurantRadiusKm: 12, settings: { maxRadiusKm: 8 } }).radiusKm, 8);
        assert.equal(resolveEffectiveServiceRadius({ restaurantRadiusKm: 12, settings: { maxRadiusKm: 20 } }).radiusKm, 12);
    });
});

describe('judgeServiceRadius', () => {
    test('no radius means it does not apply and never refuses', () => {
        for (const radiusKm of [null, undefined, '', 0, -1, 'x', true]) {
            const r = judgeServiceRadius({ radiusKm, distanceKm: 500 });
            assert.deepEqual([r.applies, r.deliverable], [false, true], String(radiusKm));
        }
    });
    test('inside, exactly on the edge (inclusive), and outside', () => {
        assert.equal(judgeServiceRadius({ radiusKm: 10, distanceKm: 8.4 }).deliverable, true);
        assert.equal(judgeServiceRadius({ radiusKm: 10, distanceKm: 10 }).deliverable, true);
        const out = judgeServiceRadius({ radiusKm: 10, distanceKm: 10.01 });
        assert.deepEqual([out.deliverable, out.code], [false, 'OUTSIDE_SERVICE_RADIUS']);
        assert.match(out.reason, /within 10 km.*10.01 km away/);
    });
    test('an UNMEASURED distance does not pass (unknown is not zero km)', () => {
        for (const distanceKm of [null, undefined, '', true, NaN, 'abc', -5]) {
            const r = judgeServiceRadius({ radiusKm: 10, distanceKm });
            assert.deepEqual([r.deliverable, r.code], [false, 'DISTANCE_UNKNOWN'], String(distanceKm));
        }
        assert.equal(judgeServiceRadius({ radiusKm: 10, distanceKm: 3, measured: false }).deliverable, false);
    });
    test('0 km is a real distance and passes', () => {
        assert.equal(judgeServiceRadius({ radiusKm: 10, distanceKm: 0 }).deliverable, true);
    });
    test('called with nothing is "does not apply"', () => {
        assert.equal(judgeServiceRadius().applies, false);
    });
});
