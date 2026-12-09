import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { returnTimes, returnDays, daysAway, tripProblem, daysLabel, fareLines, MIN_STAY_MS, MAX_STAY_MS } from '../src/utils/outstation.js';

const NOW = new Date(2026, 0, 5, 10, 0, 0).getTime(); // a Monday, 10:00 local time
const HOUR = 3600_000;
const DAY = 24 * HOUR;
const P = { lat: 22.7, lng: 75.8, text: 'Indore' };
const D = { lat: 23.2, lng: 77.4, text: 'Bhopal' };

describe('outstation: the days away, the same way the server counts', () => {
    test('every started day counts, and at least one', () => {
        assert.equal(daysAway(NOW, NOW + 2 * HOUR), 1);
        assert.equal(daysAway(NOW, NOW + DAY), 1, 'exactly one day');
        assert.equal(daysAway(NOW, NOW + DAY + 60_000), 2);
        assert.equal(daysAway(NOW, NOW + 49 * HOUR), 3);
        assert.equal(daysAway(NOW, NOW + 30 * DAY), 30);
        assert.equal(daysAway(NOW, NOW - HOUR), 1, 'never below one');
    });
    test('the label', () => { assert.equal(daysLabel(1), '1 day'); assert.equal(daysLabel(3), '3 days'); });
});

describe('outstation: the times to come back at', () => {
    test('none before an hour after leaving, none past 30 days, all in 30-minute steps', () => {
        const leave = NOW + 2 * HOUR; // 12:00
        const today = returnTimes(0, leave, NOW);
        assert.ok(today.length > 0);
        assert.ok(today.every((t) => t >= leave + MIN_STAY_MS), 'at least an hour after leaving');
        assert.equal(Math.min(...today), new Date(2026, 0, 5, 13, 30).getTime(), '12:00 + 1h05 rounds up to the next half hour');
        assert.ok(today.every((t) => new Date(t).getMinutes() % 30 === 0));
        const far = returnTimes(31, leave, NOW);
        assert.deepEqual(far, [], 'beyond 30 days there is nothing');
        const last = returnTimes(30, leave, NOW);
        assert.ok(last.every((t) => t <= leave + MAX_STAY_MS));
    });
    test('the days offered start on the day of leaving and stop at 30 days on', () => {
        const leave = NOW + 3 * DAY; // Thursday
        const days = returnDays(leave, NOW);
        assert.equal(days[0], 3);
        assert.ok(days.includes(4) && days.includes(33));
        assert.ok(!days.includes(34), 'more than 30 days after leaving is not offered');
        assert.ok(!days.includes(2), 'nothing before the day of leaving');
    });
    test('leaving late in the evening: the same evening has no slot, the next day does', () => {
        const leave = new Date(2026, 0, 5, 23, 0).getTime();
        assert.deepEqual(returnTimes(0, leave, NOW), []);
        assert.ok(returnTimes(1, leave, NOW).length > 0);
        assert.equal(returnDays(leave, NOW)[0], 1);
    });
});

describe('outstation: what is wrong with a trip, in words', () => {
    const ok = { pickup: P, drop: D, tripType: 'one_way', leaveMs: NOW, returnMs: null, passengers: 2 };
    test('a good trip has no problem', () => {
        assert.equal(tripProblem(ok), '');
        assert.equal(tripProblem({ ...ok, tripType: 'round_trip', returnMs: NOW + 2 * DAY }), '');
    });
    test('missing places and silly passenger counts', () => {
        assert.match(tripProblem({ ...ok, pickup: null }), /where the trip starts/);
        assert.match(tripProblem({ ...ok, drop: null }), /going to/);
        for (const p of [0, 13, 1.5, NaN]) assert.match(tripProblem({ ...ok, passengers: p }), /Passengers/);
    });
    test('a round trip needs a return time, an hour or more after leaving, within 30 days', () => {
        const rt = { ...ok, tripType: 'round_trip' };
        assert.match(tripProblem({ ...rt, returnMs: null }), /come back/);
        assert.match(tripProblem({ ...rt, returnMs: NOW + 30 * 60_000 }), /at least an hour/);
        assert.match(tripProblem({ ...rt, returnMs: NOW + 31 * DAY }), /at most 30 days/);
        assert.equal(tripProblem({ ...ok, returnMs: NOW - DAY }), '', 'a one way trip ignores a return time');
    });
});

describe('outstation: the price lines shown from the server fare', () => {
    test('only the lines that exist, with the driver allowance for a round trip', () => {
        assert.deepEqual(fareLines({ baseFare: 2000, distanceFare: 600, timeFare: 0, serviceTax: 130, platformFee: 0, driverAllowance: 1000 }), [
            { label: 'Trip fare', amount: 2600 }, { label: 'Tax', amount: 130 }, { label: 'Driver allowance', amount: 1000 },
        ]);
        assert.deepEqual(fareLines(null), []);
        assert.deepEqual(fareLines({ baseFare: 100, serviceTax: 0 }), [{ label: 'Trip fare', amount: 100 }]);
    });
});
