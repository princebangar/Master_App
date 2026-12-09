import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { openingStatus, closedMessage } from '../openingHours.js';

// 2026-11-02 is a Monday. IST = UTC+5:30, so 09:00 IST = 03:30Z.
const ist = (day, hhmm) => new Date(`2026-11-${String(day).padStart(2, '0')}T${hhmm}:00+05:30`);
const week = (over = {}) => Object.fromEntries(['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map((d) => [d, over[d] || { isOpen: true, openingTime: '09:00', closingTime: '23:00' }]));

describe('openingStatus', () => {
    test('no hours at all means always open (never turn anyone away because hours were not entered)', () => {
        assert.deepEqual(openingStatus({}, ist(2, '03:00')), { open: true, configured: false });
        assert.equal(openingStatus({ openingTime: '', closingTime: '', openDays: [] }, ist(2, '03:00')).open, true);
    });

    test('the single window: open inside, closed before opening and at/after closing; closing minute is closed', () => {
        const r = { openingTime: '09:00', closingTime: '23:00', openDays: [] };
        assert.equal(openingStatus(r, ist(2, '08:59')).open, false);
        assert.equal(openingStatus(r, ist(2, '09:00')).open, true);
        assert.equal(openingStatus(r, ist(2, '22:59')).open, true);
        assert.equal(openingStatus(r, ist(2, '23:00')).open, false);
        assert.equal(openingStatus(r, ist(2, '08:00')).opensAt, '09:00');
        assert.equal(openingStatus(r, ist(2, '23:30')).opensAt, 'tomorrow 09:00');
    });

    test('open days: a day that is not listed is closed all day, and the next opening names the day', () => {
        const r = { openingTime: '09:00', closingTime: '23:00', openDays: ['Monday', 'Wednesday'] };
        assert.equal(openingStatus(r, ist(3, '12:00')).open, false, 'Tuesday');
        assert.equal(openingStatus(r, ist(3, '12:00')).opensAt, 'tomorrow 09:00');
        assert.equal(openingStatus(r, ist(4, '12:00')).open, true, 'Wednesday');
        assert.equal(openingStatus(r, ist(5, '12:00')).opensAt, 'Monday 09:00', 'Thursday: next is Monday');
    });

    test('open days saved as short names ("Mon") count the same as full names', () => {
        const r = { openingTime: '09:00', closingTime: '23:00', openDays: ['Mon', 'Wed'] };
        assert.equal(openingStatus(r, ist(4, '12:00')).open, true, 'Wednesday');
        assert.equal(openingStatus(r, ist(3, '12:00')).open, false, 'Tuesday is not listed');
        assert.equal(openingStatus({ ...r, openDays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] }, ist(4, '12:00')).open, true, 'a seeded restaurant open every day');
    });

    test('weekly timings win over the single window; a closed day is closed; each day has its own hours', () => {
        const r = { openingTime: '09:00', closingTime: '23:00', outletTimings: week({ Tuesday: { isOpen: false, openingTime: '', closingTime: '' }, Wednesday: { isOpen: true, openingTime: '12:00', closingTime: '15:00' } }) };
        assert.equal(openingStatus(r, ist(2, '10:00')).open, true);
        assert.equal(openingStatus(r, ist(3, '10:00')).open, false, 'Tuesday is off');
        assert.equal(openingStatus(r, ist(4, '11:00')).open, false);
        assert.equal(openingStatus(r, ist(4, '11:00')).opensAt, '12:00');
        assert.equal(openingStatus(r, ist(4, '13:00')).open, true);
        assert.equal(openingStatus(r, ist(4, '15:00')).open, false);
    });

    test('a window past midnight: open late at night and early the next morning, closed after it ends', () => {
        const r = { outletTimings: week({ Friday: { isOpen: true, openingTime: '22:00', closingTime: '02:00' } }) };
        assert.equal(openingStatus(r, ist(6, '23:30')).open, true, 'Friday 23:30');
        assert.equal(openingStatus(r, ist(7, '01:30')).open, true, 'Saturday 01:30 is still Friday\'s window');
        assert.equal(openingStatus(r, ist(7, '02:00')).open, false);
        assert.equal(openingStatus(r, ist(6, '21:00')).open, false);
    });

    test('uses the restaurant\'s own clock, not the server\'s: 23:00 IST on Monday is 17:30Z the same day', () => {
        const r = { openingTime: '09:00', closingTime: '23:30', openDays: [] };
        assert.equal(openingStatus(r, new Date('2026-11-02T17:30:00Z')).open, true);
        assert.equal(openingStatus(r, new Date('2026-11-02T18:30:00Z')).open, false, '00:00 IST');
    });

    test('garbage times never throw and never lock a restaurant out by accident (an unreadable window counts as no hours)', () => {
        assert.deepEqual(openingStatus({ openingTime: 'abc', closingTime: '??' }, ist(2, '12:00')), { open: true, configured: false });
        assert.equal(openingStatus({ outletTimings: week({ Monday: { isOpen: true, openingTime: 'x', closingTime: 'y' } }) }, ist(2, '12:00')).open, true, 'one bad day is ignored while the rest of the week still counts');
        assert.match(closedMessage({ opensAt: '09:00' }), /opens 09:00/);
        assert.match(closedMessage({}, 'store'), /store is closed/);
    });
});

describe('openingStatus: several slots, holidays and the restaurant\'s own time zone', () => {
    const lunchDinner = { outletTimings: week({ Monday: { isOpen: true, slots: [{ openingTime: '09:00', closingTime: '14:00' }, { openingTime: '18:00', closingTime: '23:00' }] } }) };

    test('two slots in a day: open in each, closed in the gap, and the next opening is the next slot', () => {
        assert.equal(openingStatus(lunchDinner, ist(2, '10:00')).open, true);
        assert.equal(openingStatus(lunchDinner, ist(2, '15:00')).open, false, 'between the slots');
        assert.equal(openingStatus(lunchDinner, ist(2, '15:00')).opensAt, '18:00');
        assert.equal(openingStatus(lunchDinner, ist(2, '19:00')).open, true);
        assert.equal(openingStatus(lunchDinner, ist(2, '23:30')).open, false);
        assert.equal(openingStatus(lunchDinner, ist(2, '08:00')).opensAt, '09:00');
    });

    test('a holiday with no hours closes that date only; the next day is normal', () => {
        const r = { openingTime: '09:00', closingTime: '23:00', openDays: [], holidays: [{ date: '2026-11-02', reason: 'Diwali' }] };
        assert.equal(openingStatus(r, ist(2, '12:00')).open, false);
        assert.equal(openingStatus(r, ist(2, '12:00')).opensAt, 'tomorrow 09:00');
        assert.equal(openingStatus(r, ist(3, '12:00')).open, true);
    });

    test('a holiday with its own hours replaces the usual hours on that date', () => {
        const r = { openingTime: '09:00', closingTime: '23:00', openDays: [], holidays: [{ date: '2026-11-02', openingTime: '16:00', closingTime: '20:00' }] };
        assert.equal(openingStatus(r, ist(2, '12:00')).open, false);
        assert.equal(openingStatus(r, ist(2, '12:00')).opensAt, '16:00');
        assert.equal(openingStatus(r, ist(2, '17:00')).open, true);
        assert.equal(openingStatus(r, ist(2, '21:00')).open, false);
    });

    test('a restaurant with its own time zone is judged on that clock, not the platform\'s', () => {
        // 09:00-23:00 in Dubai (UTC+4). At 12:00 IST it is 10:30 in Dubai (open); at 02:00 IST it is 00:30 in Dubai (closed).
        const r = { openingTime: '09:00', closingTime: '23:00', openDays: [], timezone: 'Asia/Dubai' };
        assert.equal(openingStatus(r, ist(2, '12:00')).open, true);
        assert.equal(openingStatus(r, ist(2, '02:00')).open, false);
        // an unknown zone name falls back to the platform's clock instead of throwing
        assert.equal(openingStatus({ ...r, timezone: 'Not/AZone' }, ist(2, '12:00')).open, true);
    });
});
