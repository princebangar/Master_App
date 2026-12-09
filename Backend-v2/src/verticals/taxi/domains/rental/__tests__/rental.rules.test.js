import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { resolvePackage, advanceFor, checkWindow, computeFinalCharge, cancellationRefund, canMove, zoneStatusOf, trackingStatusOf, distanceMeters, BOOKING_STATUS as S } from '../rental.rules.js';

const HOUR = 3600_000;
const NOW = Date.UTC(2026, 0, 5, 10, 0, 0);
const iso = (ms) => new Date(ms).toISOString();
const bad = (fn, re) => assert.throws(fn, (e) => e.statusCode === 400 && re.test(e.message));

describe('rental: the package and the advance', () => {
    const vehicle = { pricing: [{ id: 'p4', label: '4 hours', durationHours: 4, price: 800, active: true }, { id: 'old', label: 'gone', durationHours: 2, price: 1, active: false }] };
    test('an active package by its id; an unknown or switched-off one is refused', () => {
        assert.equal(resolvePackage(vehicle, 'p4').price, 800);
        bad(() => resolvePackage(vehicle, 'nope'), /Choose one of the packages/);
        bad(() => resolvePackage(vehicle, 'old'), /Choose one of the packages/);
        bad(() => resolvePackage({}, 'p4'), /Choose one of the packages/);
    });
    test('the advance: off, full, a percentage, a fixed amount, never above the price', () => {
        assert.equal(advanceFor(undefined, 800), 0);
        assert.equal(advanceFor({ enabled: false, paymentMode: 'full' }, 800), 0);
        assert.equal(advanceFor({ enabled: true, paymentMode: 'full' }, 800), 800);
        assert.equal(advanceFor({ enabled: true, paymentMode: 'percentage', amount: 20 }, 800), 160);
        assert.equal(advanceFor({ enabled: true, paymentMode: 'percentage', amount: 12.5 }, 799), 99.88);
        assert.equal(advanceFor({ enabled: true, paymentMode: 'percentage', amount: 250 }, 800), 800, 'a percentage over 100 is the whole price');
        assert.equal(advanceFor({ enabled: true, paymentMode: 'fixed', amount: 300 }, 800), 300);
        assert.equal(advanceFor({ enabled: true, paymentMode: 'fixed', amount: 5000 }, 800), 800, 'a fixed amount above the price is the price');
    });
});

describe('rental: pickup and return time', () => {
    test('a good window returns the dates and the hours', () => {
        const w = checkWindow({ pickup: iso(NOW + 2 * HOUR), returnAt: iso(NOW + 8 * HOUR + 30 * 60_000), now: NOW });
        assert.equal(w.requestedHours, 6.5);
        assert.equal(w.pickup.getTime(), NOW + 2 * HOUR);
    });
    test('what is refused', () => {
        const at = (p, r) => () => checkWindow({ pickup: p, returnAt: r, now: NOW });
        bad(at('soon', iso(NOW + 5 * HOUR)), /valid pickup/);
        bad(at(iso(NOW + 2 * HOUR), 'later'), /valid return/);
        bad(at(iso(NOW + 10 * 60_000), iso(NOW + 5 * HOUR)), /at least 30 minutes/);
        bad(at(iso(NOW + 91 * 24 * HOUR), iso(NOW + 92 * 24 * HOUR)), /90 days/);
        bad(at(iso(NOW + 2 * HOUR), iso(NOW + 2 * HOUR)), /after the pickup/);
        bad(at(iso(NOW + 2 * HOUR), iso(NOW + 1 * HOUR)), /after the pickup/);
        bad(at(iso(NOW + 2 * HOUR), iso(NOW + 2 * HOUR + 31 * 24 * HOUR)), /at most 30 days/);
    });
});

describe('rental: the final charge, worked out by hand', () => {
    const pkg = { price: 800, durationHours: 4, includedKm: 40, extraHourPrice: 150, extraKmPrice: 10 };
    const at = (h, extraMin = 0) => ({ handoverAt: iso(NOW), returnedAt: iso(NOW + h * HOUR + extraMin * 60_000) });

    test('inside the package: just the package price', () => {
        const f = computeFinalCharge({ pkg, ...at(3.5), meterStart: 1000, meterEnd: 1030 });
        assert.deepEqual([f.base, f.extraHours, f.extraKm, f.total, f.kmDriven, f.elapsedMinutes], [800, 0, 0, 800, 30, 210]);
    });
    test('late within the grace is not an extra hour; one minute past it is', () => {
        assert.equal(computeFinalCharge({ pkg, ...at(4, 15) }).extraHours, 0, 'exactly the grace');
        const f = computeFinalCharge({ pkg, ...at(4, 16) });
        assert.deepEqual([f.extraHours, f.extraHourCharge, f.total], [1, 150, 950]);
    });
    test('every started extra hour counts: 2 hours 5 minutes over is three hours', () => {
        const f = computeFinalCharge({ pkg, ...at(6, 5) });
        assert.deepEqual([f.extraHours, f.extraHourCharge, f.total], [3, 450, 1250]);
    });
    test('extra km from the meter readings: 40 included, 95 driven = 55 extra at 10', () => {
        const f = computeFinalCharge({ pkg, ...at(3), meterStart: 2000, meterEnd: 2095 });
        assert.deepEqual([f.kmDriven, f.extraKm, f.extraKmCharge, f.total], [95, 55, 550, 1350]);
    });
    test('hours and km add up', () => {
        const f = computeFinalCharge({ pkg, ...at(5, 30), meterStart: 100, meterEnd: 160.5 });
        // 5h30 = 330 min, 240 included: 90 over -> 2 hours = 300; 60.5 - 40 = 20.5 km x 10 = 205
        assert.deepEqual([f.extraHours, f.extraHourCharge, f.extraKm, f.extraKmCharge, f.total], [2, 300, 20.5, 205, 1305]);
    });
    test('a missing or odd meter never charges km; a package with no km allowance never charges km', () => {
        assert.equal(computeFinalCharge({ pkg, ...at(3), meterStart: 1000 }).extraKmCharge, 0);
        assert.equal(computeFinalCharge({ pkg, ...at(3), meterStart: 'x', meterEnd: 5 }).kmDriven, null);
        assert.equal(computeFinalCharge({ pkg: { ...pkg, includedKm: 0 }, ...at(3), meterStart: 0, meterEnd: 500 }).extraKmCharge, 0);
        assert.equal(computeFinalCharge({ pkg, ...at(3), meterStart: 500, meterEnd: 400 }).kmDriven, 0, 'a meter that went backwards is zero km, not negative');
    });
    test('nonsense dates and prices give zero, never NaN', () => {
        const f = computeFinalCharge({ pkg: { price: 'abc' }, handoverAt: 'x', returnedAt: 'y' });
        assert.deepEqual([f.base, f.total, f.elapsedMinutes], [0, 0, 0]);
    });
});

describe('rental: cancelling before the vehicle is handed over', () => {
    const policy = { freeBeforeHours: 24, feePercent: 20 };
    test('far enough ahead: the whole advance back', () => {
        assert.deepEqual(cancellationRefund({ advancePaid: 160, pickupAt: iso(NOW + 30 * HOUR), now: NOW, policy }), { refund: 160, fee: 0, reason: 'cancelled 24 hours or more before pickup' });
        assert.equal(cancellationRefund({ advancePaid: 160, pickupAt: iso(NOW + 24 * HOUR), now: NOW, policy }).refund, 160, 'exactly on the line');
    });
    test('too late: the advance less the fee', () => {
        const r = cancellationRefund({ advancePaid: 160, pickupAt: iso(NOW + 3 * HOUR), now: NOW, policy });
        assert.deepEqual([r.refund, r.fee], [128, 32]);
        assert.equal(cancellationRefund({ advancePaid: 160, pickupAt: iso(NOW + 3 * HOUR), now: NOW, policy: { freeBeforeHours: 24, feePercent: 100 } }).refund, 0);
    });
    test('defaults when the vehicle has no policy, and nothing paid means nothing to refund', () => {
        assert.equal(cancellationRefund({ advancePaid: 100, pickupAt: iso(NOW + 48 * HOUR), now: NOW }).refund, 100);
        assert.equal(cancellationRefund({ advancePaid: 100, pickupAt: iso(NOW + HOUR), now: NOW }).refund, 80);
        assert.deepEqual(cancellationRefund({ advancePaid: 0, pickupAt: iso(NOW + HOUR), now: NOW }), { refund: 0, fee: 0, reason: 'nothing was paid' });
    });
    test('the fee never exceeds the advance and refund + fee is the advance', () => {
        for (const percent of [0, 10, 33.3, 100, 150]) {
            const r = cancellationRefund({ advancePaid: 199.99, pickupAt: iso(NOW + HOUR), now: NOW, policy: { freeBeforeHours: 24, feePercent: percent } });
            assert.ok(r.refund >= 0 && r.fee >= 0);
            assert.equal(Math.round((r.refund + r.fee) * 100) / 100, 199.99);
        }
    });
});

describe('rental: the status of a booking', () => {
    test('what may follow what', () => {
        assert.ok(canMove(S.PENDING, S.CONFIRMED) && canMove(S.CONFIRMED, S.ASSIGNED) && canMove(S.ASSIGNED, S.END_REQUESTED) && canMove(S.END_REQUESTED, S.COMPLETED));
        assert.ok(canMove(S.PENDING, S.CANCELLED) && canMove(S.CONFIRMED, S.CANCELLED));
        assert.ok(!canMove(S.ASSIGNED, S.CANCELLED), 'once handed over it cannot be cancelled');
        assert.ok(!canMove(S.COMPLETED, S.PENDING) && !canMove(S.CANCELLED, S.CONFIRMED));
        assert.ok(!canMove(S.PENDING, S.COMPLETED), 'no skipping the handover');
    });
});

describe('rental: tracking', () => {
    const store = [75.86, 22.72];
    test('distance between two points', () => {
        assert.ok(Math.abs(distanceMeters([75.86, 22.72], [75.86, 22.73]) - 1112) < 10);
        assert.equal(distanceMeters(null, store), null);
        assert.equal(distanceMeters(['x', 1], store), null);
    });
    test('inside or outside the store radius, unknown without a position', () => {
        assert.equal(zoneStatusOf({ point: [75.86, 22.74], store, radiusMeters: 5000 }), 'inside');
        assert.equal(zoneStatusOf({ point: [76.5, 23.5], store, radiusMeters: 5000 }), 'outside');
        assert.equal(zoneStatusOf({ point: null, store, radiusMeters: 5000 }), 'unknown');
    });
    test('active with a fresh position, location_off when it went quiet, inactive when not out on a rental', () => {
        assert.equal(trackingStatusOf({ status: S.ASSIGNED, lastLocationAt: iso(NOW - 30_000), now: NOW }), 'active');
        assert.equal(trackingStatusOf({ status: S.ASSIGNED, lastLocationAt: iso(NOW - 3 * 60_000), now: NOW }), 'location_off');
        assert.equal(trackingStatusOf({ status: S.END_REQUESTED, lastLocationAt: null, now: NOW }), 'location_off');
        for (const status of [S.PENDING, S.CONFIRMED, S.COMPLETED, S.CANCELLED]) assert.equal(trackingStatusOf({ status, lastLocationAt: iso(NOW), now: NOW }), 'inactive');
    });
});
