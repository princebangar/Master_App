import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { boostStepsFor, maxBoostOf, originalFareOf, BOOST_STEPS } from '../boost.js';

const ride = (over = {}) => ({ status: 'searching', liveStatus: 'searching', driverId: null, fare: 100, fareBoost: 0, ...over });

describe('raising the fare while a ride is searching', () => {
    test('a fresh ₹100 ride may be raised in every step up to half of the fare', () => {
        assert.deepEqual(boostStepsFor(ride()), BOOST_STEPS.filter((s) => s <= 50));
        assert.equal(maxBoostOf(ride()), 50);
    });
    test('the limit counts what was already added: the original fare is the fare less the raises', () => {
        const r = ride({ fare: 130, fareBoost: 30 });
        assert.equal(originalFareOf(r), 100);
        assert.equal(maxBoostOf(r), 50);
        assert.deepEqual(boostStepsFor(r), [10, 20]); // 30 + 20 = 50 is allowed, 30 + 30 is not
    });
    test('a small fare allows only small steps, and none once the room is used', () => {
        assert.deepEqual(boostStepsFor(ride({ fare: 22 })), [10]); // half of 22 is 11
        assert.deepEqual(boostStepsFor(ride({ fare: 32, fareBoost: 10 })), []); // original 22, limit 11, used 10
    });
    test('nothing can be added once a driver has the ride, or it is not searching', () => {
        assert.deepEqual(boostStepsFor(ride({ driverId: 'd1' })), []);
        assert.deepEqual(boostStepsFor(ride({ liveStatus: 'accepted', status: 'accepted' })), []);
        assert.deepEqual(boostStepsFor(ride({ liveStatus: 'cancelled', status: 'cancelled' })), []);
        assert.deepEqual(boostStepsFor(null), []);
    });
});
