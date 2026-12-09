import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
    MEAL_TIMES, MEAL_TIME_KEYS, normalizeMealTimeKey, normalizeAvailableDaysInput, normalizeMealTimesInput,
    isServedAt, isFoodAvailableNow, describeServing, assertFoodAvailableNow,
} from '../availability.js';

// 2026-11-02 is a Monday. Every time below is the kitchen's clock (IST), not the server's.
const at = (day, hhmm) => new Date(`2026-11-0${day}T${hhmm}:00+05:30`); // 2 = Monday ... 8 = Sunday (use 02..08)
const MON = 2; const TUE = 3; const WED = 4;
const bad = (fn, re) => assert.throws(fn, (e) => e.statusCode === 400 && (!re || re.test(e.message)));

describe('the days a dish is served on', () => {
    test('nothing sent leaves it alone; null / empty mean every day', () => {
        assert.equal(normalizeAvailableDaysInput(undefined), undefined);
        assert.deepEqual(normalizeAvailableDaysInput(null), []);
        assert.deepEqual(normalizeAvailableDaysInput([]), []);
    });
    test('names and short names are accepted, ordered Monday first, without repeats', () => {
        assert.deepEqual(normalizeAvailableDaysInput(['tue', 'Monday', 'MON']), ['Monday', 'Tuesday']);
    });
    test('all seven days is the same as every day, so it is stored empty', () => {
        assert.deepEqual(normalizeAvailableDaysInput(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']), []);
    });
    test('something that is not a weekday, or not a list, is refused', () => {
        bad(() => normalizeAvailableDaysInput(['Funday']), /not a weekday/);
        bad(() => normalizeAvailableDaysInput('Monday'), /list of weekdays/);
    });
});

describe('the meal times a dish is served in', () => {
    test('there are five, each with its part of the day', () => {
        assert.deepEqual(MEAL_TIME_KEYS, ['breakfast', 'lunch', 'snacks', 'dinner', 'late_night']);
        assert.equal(MEAL_TIMES.lunch.part, 'Afternoon');
    });
    test('the key, the label and the part of day all mean the same meal', () => {
        assert.equal(normalizeMealTimeKey('late_night'), 'late_night');
        assert.equal(normalizeMealTimeKey('Late night'), 'late_night');
        assert.equal(normalizeMealTimeKey('Morning'), 'breakfast');
        assert.equal(normalizeMealTimeKey('afternoon'), 'lunch');
        assert.equal(normalizeMealTimeKey('Evening'), 'snacks');
        assert.equal(normalizeMealTimeKey('Night'), 'dinner');
        assert.equal(normalizeMealTimeKey('brunch'), null);
    });
    test('several can be chosen; they are stored in day order, once each; all five means all day', () => {
        assert.deepEqual(normalizeMealTimesInput(['Night', 'morning', 'dinner']), ['breakfast', 'dinner']);
        assert.deepEqual(normalizeMealTimesInput(['breakfast', 'lunch', 'snacks', 'dinner', 'late_night']), []);
        assert.equal(normalizeMealTimesInput(undefined), undefined);
        assert.deepEqual(normalizeMealTimesInput(null), []);
    });
    test('an unknown meal or a non-list is refused', () => {
        bad(() => normalizeMealTimesInput(['brunch']), /not a meal time/);
        bad(() => normalizeMealTimesInput('lunch'), /must be a list/);
    });
});

describe('is a dish served right now', () => {
    test('a dish with no days and no meal times is always served', () => {
        assert.equal(isServedAt({}, at(MON, '03:00')), true);
        assert.equal(isServedAt({ availableDays: [], mealTimes: [] }, at(TUE, '23:59')), true);
    });
    test('days only: served all day on those days, not on the others', () => {
        const dish = { availableDays: ['Monday', 'Tuesday'] };
        assert.equal(isServedAt(dish, at(MON, '09:00')), true);
        assert.equal(isServedAt(dish, at(TUE, '23:00')), true);
        assert.equal(isServedAt(dish, at(WED, '09:00')), false);
    });
    test('meal times only: served at those hours every day', () => {
        const dish = { mealTimes: ['lunch'] }; // 11:00-16:00
        assert.equal(isServedAt(dish, at(MON, '10:59')), false);
        assert.equal(isServedAt(dish, at(MON, '11:00')), true);
        assert.equal(isServedAt(dish, at(WED, '15:59')), true);
        assert.equal(isServedAt(dish, at(WED, '16:00')), false);
    });
    test('several meal times: served in any of them', () => {
        const dish = { mealTimes: ['breakfast', 'dinner'] };
        assert.equal(isServedAt(dish, at(MON, '08:00')), true);
        assert.equal(isServedAt(dish, at(MON, '13:00')), false);
        assert.equal(isServedAt(dish, at(MON, '21:00')), true);
    });
    test('days and meal times together: both must hold', () => {
        const dish = { availableDays: ['Monday'], mealTimes: ['dinner'] };
        assert.equal(isServedAt(dish, at(MON, '20:00')), true);
        assert.equal(isServedAt(dish, at(MON, '12:00')), false);
        assert.equal(isServedAt(dish, at(TUE, '20:00')), false);
    });
    test('late night runs past midnight and its small hours belong to the day it started on', () => {
        const dish = { availableDays: ['Monday'], mealTimes: ['late_night'] };
        assert.equal(isServedAt(dish, at(MON, '23:30')), true);
        assert.equal(isServedAt(dish, at(TUE, '01:00')), true);  // Monday's late night, still running
        assert.equal(isServedAt(dish, at(TUE, '05:00')), false); // it has ended
        assert.equal(isServedAt(dish, at(MON, '01:00')), false); // that was Sunday's late night
    });
    test('it joins the older serving hours: a dish must pass both', () => {
        const schedule = { isEnabled: true, timezone: 'Asia/Kolkata', days: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map((day) => ({ day, isAvailable: true, startTime: '12:00', endTime: '14:00', mode: 'available' })) };
        const dish = { availabilitySchedule: schedule, mealTimes: ['lunch'] };
        assert.equal(isFoodAvailableNow(dish, at(MON, '12:30')), true);
        assert.equal(isFoodAvailableNow(dish, at(MON, '15:00')), false); // lunch, but outside 12:00-14:00
        assert.equal(isFoodAvailableNow({ mealTimes: ['lunch'] }, at(MON, '15:00')), true);
    });
});

describe('what is shown and said', () => {
    test('a readable line, empty when it is served always', () => {
        assert.equal(describeServing({}), '');
        assert.equal(describeServing({ availableDays: ['Monday', 'Tuesday'] }), 'served on Monday, Tuesday');
        assert.equal(describeServing({ mealTimes: ['lunch', 'dinner'] }), 'served at Lunch, Dinner');
        assert.equal(describeServing({ availableDays: ['Friday'], mealTimes: ['late_night'] }), 'served on Friday at Late night');
    });
    test('an order for a dish outside its days / meals is refused with that line', () => {
        const dish = { name: 'Dal Bafla', availableDays: ['Sunday'] };
        bad(() => assertFoodAvailableNow(dish, at(MON, '13:00')), /Dal Bafla is served on Sunday/);
        assert.doesNotThrow(() => assertFoodAvailableNow({ name: 'Tea' }, at(MON, '13:00')));
    });
});
