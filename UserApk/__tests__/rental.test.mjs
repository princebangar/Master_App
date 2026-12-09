import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { advanceFor, lowestPackage, packageLine, extrasLine, statusText, stepOf, canCancel, canEnd, sharesLocation, bookingProblem, finalLines, advanceDue } from '../src/utils/rental.js';
// The same rule the server charges the advance by: what is shown here must be what is taken.
import { advanceFor as serverAdvance } from '../../Backend-v2/src/verticals/taxi/domains/rental/rental.rules.js';

const NOW = Date.UTC(2026, 0, 5, 10, 0, 0);
const HOUR = 3600_000;

describe('user app rental: what is shown before booking', () => {
    test('the advance is the server\'s advance, for every mode and a grid of prices', () => {
        const modes = [undefined, { enabled: false, paymentMode: 'full' }, { enabled: true, paymentMode: 'full' }, { enabled: true, paymentMode: 'percentage', amount: 20 }, { enabled: true, paymentMode: 'percentage', amount: 12.5 },
            { enabled: true, paymentMode: 'percentage', amount: 250 }, { enabled: true, paymentMode: 'fixed', amount: 300 }, { enabled: true, paymentMode: 'fixed', amount: 99999 }];
        for (const m of modes) for (const price of [0, 1, 99, 799, 800, 1399.5, 25000]) assert.equal(advanceFor(m, price), serverAdvance(m, price), `${JSON.stringify(m)} on ${price}`);
    });
    test('the cheapest package, and none when there are none', () => {
        const v = { pricing: [{ id: 'a', price: 1400 }, { id: 'b', price: 800 }, { id: 'c', price: 2000 }] };
        assert.equal(lowestPackage(v).id, 'b');
        assert.equal(lowestPackage({ pricing: [] }), null);
        assert.equal(lowestPackage(undefined), null);
    });
    test('the package line and what extra costs', () => {
        assert.equal(packageLine({ durationHours: 4, includedKm: 40 }), '4 hours · 40 km included');
        assert.equal(packageLine({ durationHours: 1, includedKm: 0 }), '1 hour');
        assert.equal(extrasLine({ extraHourPrice: 150, extraKmPrice: 10, includedKm: 40 }), 'Beyond the package: ₹150 for every extra hour and ₹10 for every extra km.');
        assert.equal(extrasLine({ extraHourPrice: 150, extraKmPrice: 10, includedKm: 0 }), 'Beyond the package: ₹150 for every extra hour.', 'no km allowance: km are not charged');
        assert.equal(extrasLine({ extraHourPrice: 0, extraKmPrice: 0, includedKm: 40 }), '');
    });
});

describe('user app rental: the booking form', () => {
    const good = { pkg: { id: 'p4' }, store: { id: 's' }, pickupMs: NOW + 2 * HOUR, returnMs: NOW + 8 * HOUR, licenceKey: 'k1', aadhaarKey: 'k2', now: NOW };
    test('a complete form has no problem', () => assert.equal(bookingProblem(good), ''));
    test('each thing missing or wrong is named, in the order a customer fills it', () => {
        assert.match(bookingProblem({ ...good, pkg: null }), /package/);
        assert.match(bookingProblem({ ...good, store: null }), /collect/);
        assert.match(bookingProblem({ ...good, pickupMs: null }), /pick it up/);
        assert.match(bookingProblem({ ...good, pickupMs: NOW + 10 * 60_000 }), /30 minutes/);
        assert.match(bookingProblem({ ...good, returnMs: null }), /return it/);
        assert.match(bookingProblem({ ...good, returnMs: NOW + 2 * HOUR }), /after the pickup/);
        assert.match(bookingProblem({ ...good, returnMs: NOW + 2 * HOUR + 31 * 24 * HOUR }), /at most 30 days/);
        assert.match(bookingProblem({ ...good, licenceKey: '' }), /driving licence/);
        assert.match(bookingProblem({ ...good, aadhaarKey: '' }), /Aadhaar/);
    });
});

describe('user app rental: where a rental stands', () => {
    test('the text and the step of every status', () => {
        assert.deepEqual(['pending', 'confirmed', 'assigned', 'end_requested', 'completed', 'cancelled'].map(stepOf), [0, 1, 2, 2, 3, -1]);
        assert.equal(statusText('assigned'), 'The vehicle is with you');
        assert.equal(statusText('whatever'), 'Rental');
    });
    test('what the customer may do', () => {
        const at = status => ({ status });
        assert.deepEqual(['pending', 'confirmed', 'assigned', 'end_requested', 'completed', 'cancelled'].map(s => canCancel(at(s))), [true, true, false, false, false, false]);
        assert.deepEqual(['pending', 'confirmed', 'assigned', 'end_requested', 'completed', 'cancelled'].map(s => canEnd(at(s))), [false, false, true, false, false, false]);
        assert.deepEqual(['pending', 'confirmed', 'assigned', 'end_requested', 'completed', 'cancelled'].map(s => sharesLocation(at(s))), [false, false, true, true, false, false]);
        assert.equal(canCancel(null), false);
    });
    test('the final charge rows: only what exists', () => {
        assert.deepEqual(finalLines({ finalBreakdown: { base: 800, extraHours: 0, extraKm: 0 } }), [{ label: 'Package', amount: 800 }]);
        assert.deepEqual(finalLines({ finalBreakdown: { base: 800, extraHours: 3, extraHourCharge: 450, extraKm: 55, extraKmCharge: 550 } }), [
            { label: 'Package', amount: 800 }, { label: '3 extra hours', amount: 450 }, { label: '55 extra km', amount: 550 },
        ]);
        assert.deepEqual(finalLines({}), []);
    });
});

describe('user app rental: the online advance', () => {
    test('the pay button shows only for an online advance that is still unpaid on a booking that is still waiting', () => {
        const b = { paymentMethod: 'online', paymentStatus: 'pending', status: 'pending', payableNow: 160 };
        assert.equal(advanceDue(b), true);
        assert.equal(advanceDue({ ...b, paymentStatus: 'paid' }), false, 'paid');
        assert.equal(advanceDue({ ...b, paymentMethod: 'wallet' }), false, 'wallet');
        assert.equal(advanceDue({ ...b, paymentMethod: 'store' }), false, 'pay at the store');
        assert.equal(advanceDue({ ...b, status: 'cancelled' }), false, 'cancelled (it expired)');
        assert.equal(advanceDue({ ...b, status: 'confirmed' }), false);
        assert.equal(advanceDue({ ...b, payableNow: 0 }), false);
        assert.equal(advanceDue(null), false);
    });
});
