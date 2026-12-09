import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
    resolveCeiling, resolveOrderQuantityRules, resolveVariantQuantityLimits, formatOrderQuantityLimits, clampOrderQuantity,
    assertOrderQuantity, normalizeOrderQuantityInput, assertOrderQuantityRange, ABSOLUTE_MAX_ORDER_QUANTITY,
} from '../quantityRules.js';
import {
    isItemAvailableAt, isFoodAvailableNow, describeTodaysWindow, assertFoodAvailableNow, normalizeAvailabilityScheduleInput,
    normalizeDayName, normalizeTimeOfDay, normalizeWindowMode, getZonedDayAndMinutes, DAY_NAMES,
} from '../availability.js';
import {
    normalizeRequestedAddonIds, resolveAllowedAddonIds, resolveVariantAddonPriceOverrides, resolveLineAddons, MAX_ADDON_QUANTITY,
} from '../addons.js';

const A = '64b7f0f2a1b2c3d4e5f60701';
const B = '64b7f0f2a1b2c3d4e5f60702';
const C = '64b7f0f2a1b2c3d4e5f60703';
const VAR = '64b7f0f2a1b2c3d4e5f60799';
const bad = (fn, code, re) => assert.throws(fn, (e) => e.statusCode === 400 && (!code || e.code === code) && (!re || re.test(e.message)));

describe('quantity rules', () => {
    test('the platform ceiling: a usable value, else 99', () => {
        assert.equal(resolveCeiling(50), 50);
        for (const v of [undefined, null, 0, -5, 'x', NaN, true, [], '']) assert.equal(resolveCeiling(v), ABSOLUTE_MAX_ORDER_QUANTITY, String(v));
    });
    test('an item with no limits: min 1, capped only by the platform', () => {
        assert.deepEqual(resolveOrderQuantityRules({}), { min: 1, max: 99, hasMin: false, hasCap: false, ceiling: 99 });
        assert.deepEqual(resolveOrderQuantityRules(null, 20), { min: 1, max: 20, hasMin: false, hasCap: false, ceiling: 20 });
    });
    test('the item\'s own limits, kept inside the platform ceiling, and max never below min', () => {
        assert.deepEqual(resolveOrderQuantityRules({ minOrderQuantity: 4, maxOrderQuantity: 10 }), { min: 4, max: 10, hasMin: true, hasCap: true, ceiling: 99 });
        assert.equal(resolveOrderQuantityRules({ maxOrderQuantity: 500 }, 50).max, 50);
        assert.equal(resolveOrderQuantityRules({ minOrderQuantity: 500 }, 50).min, 50);
        assert.equal(resolveOrderQuantityRules({ minOrderQuantity: 8, maxOrderQuantity: 3 }).max, 8, 'a max below the min is lifted to the min');
        for (const zero of [{ minOrderQuantity: 0, maxOrderQuantity: 0 }, { minOrderQuantity: null, maxOrderQuantity: '' }]) assert.equal(resolveOrderQuantityRules(zero).hasMin, false);
    });
    test('a size has its own limits, falling back to the dish INDEPENDENTLY per bound', () => {
        const dish = { minOrderQuantity: 2, maxOrderQuantity: 10, variants: [{ _id: VAR, maxOrderQuantity: 2 }, { _id: 'other', minOrderQuantity: 5 }] };
        assert.deepEqual(resolveVariantQuantityLimits(dish, VAR), { minOrderQuantity: 2, maxOrderQuantity: 2 });
        assert.deepEqual(resolveVariantQuantityLimits(dish, 'other'), { minOrderQuantity: 5, maxOrderQuantity: 10 });
        assert.deepEqual(resolveVariantQuantityLimits(dish, 'unknown-id'), { minOrderQuantity: 2, maxOrderQuantity: 10 });
        assert.deepEqual(resolveVariantQuantityLimits(dish, null), { minOrderQuantity: 2, maxOrderQuantity: 10 });
    });
    test('a dish with variants switched OFF ignores a stale variant id (a cart line from before the toggle)', () => {
        const dish = { variantsEnabled: false, minOrderQuantity: 1, maxOrderQuantity: 10, variants: [{ _id: VAR, maxOrderQuantity: 2 }] };
        assert.equal(resolveOrderQuantityRules(dish, 99, VAR).max, 10);
    });
    test('the stored shape shows 0 for "not set", not the effective figure (so 0 can be entered and stay)', () => {
        assert.deepEqual(formatOrderQuantityLimits({}), { minOrderQuantity: 0, maxOrderQuantity: 0 });
        assert.deepEqual(formatOrderQuantityLimits({ minOrderQuantity: 4, maxOrderQuantity: 9 }), { minOrderQuantity: 4, maxOrderQuantity: 9 });
    });
    test('clamp pulls a quantity into range and treats garbage as the minimum', () => {
        const rules = resolveOrderQuantityRules({ minOrderQuantity: 2, maxOrderQuantity: 5 });
        for (const [q, out] of [[1, 2], [3, 3], [9, 5], [2.9, 2], [-1, 2], ['4', 4]]) assert.equal(clampOrderQuantity(q, rules), out, String(q));
        for (const q of ['x', null, undefined, NaN, true, '']) assert.equal(clampOrderQuantity(q, rules), 2, String(q));
        assert.equal(clampOrderQuantity(500), 99);
    });
    test('the hard gate: a message the customer can act on, with a code', () => {
        const rules = resolveOrderQuantityRules({ minOrderQuantity: 4, maxOrderQuantity: 6 });
        assert.equal(assertOrderQuantity(5, rules, 'Rasgulla'), 5);
        assert.equal(assertOrderQuantity('5', rules, 'Rasgulla'), 5);
        bad(() => assertOrderQuantity(3, rules, 'Rasgulla'), 'MIN_ORDER_QUANTITY', /at least 4 of "Rasgulla"/);
        bad(() => assertOrderQuantity(7, rules, 'Rasgulla'), 'MAX_ORDER_QUANTITY', /at most 6 of "Rasgulla"/);
        for (const q of [0, -2, 'x', null, undefined, NaN, '', true, []]) bad(() => assertOrderQuantity(q, rules, 'Rasgulla'), null, /valid quantity/);
    });
    test('the platform cap also stops an item that sets no cap of its own', () => {
        const rules = resolveOrderQuantityRules({}, 10);
        assert.equal(assertOrderQuantity(10, rules), 10);
        bad(() => assertOrderQuantity(11, rules, 'Roti'), 'MAX_ORDER_QUANTITY', /at most 10 of "Roti" in a single order/);
    });
    test('form input: partial updates never reset a stored limit; blank resets to the default', () => {
        assert.equal(normalizeOrderQuantityInput({}), undefined);
        assert.deepEqual(normalizeOrderQuantityInput({ minOrderQuantity: 3 }), { minOrderQuantity: 3 });
        assert.deepEqual(normalizeOrderQuantityInput({ minOrderQuantity: '', maxOrderQuantity: null }), { minOrderQuantity: 1, maxOrderQuantity: 0 });
        assert.deepEqual(normalizeOrderQuantityInput({ minOrderQuantity: 0, maxOrderQuantity: 0 }), { minOrderQuantity: 0, maxOrderQuantity: 0 });
    });
    test('form input: negative, text, and over-ceiling values are refused with the limit named', () => {
        bad(() => normalizeOrderQuantityInput({ minOrderQuantity: -1 }), null, /cannot be negative/);
        bad(() => normalizeOrderQuantityInput({ minOrderQuantity: 'x' }), null, /cannot be negative/);
        bad(() => normalizeOrderQuantityInput({ maxOrderQuantity: -1 }), null, /0 or more/);
        bad(() => normalizeOrderQuantityInput({ maxOrderQuantity: 150 }), null, /at most 99/);
        bad(() => normalizeOrderQuantityInput({ minOrderQuantity: 150 }, { ceiling: 20 }), null, /more than 20/);
    });
    test('the range check sees the values that will actually be stored', () => {
        assert.doesNotThrow(() => assertOrderQuantityRange({ minOrderQuantity: 2, maxOrderQuantity: 0 }));
        assert.doesNotThrow(() => assertOrderQuantityRange({ minOrderQuantity: 2, maxOrderQuantity: 2 }));
        bad(() => assertOrderQuantityRange({ minOrderQuantity: 5, maxOrderQuantity: 3 }, { label: 'Pizza' }), null, /"Pizza" must be greater than or equal to the minimum \(5\)/);
    });
});

describe('availability windows (kitchen clock, not the server\'s)', () => {
    // 2026-10-26 is a Monday. IST is UTC+5:30.
    const ist = (day, hhmm) => new Date(`2026-10-${day}T${hhmm}:00+05:30`);
    const days = (over = {}) => DAY_NAMES.map((day) => ({ day, isAvailable: true, startTime: '08:00', endTime: '11:30', mode: 'available', ...over }));
    const sched = (over = {}, dayOver = {}) => ({ isEnabled: true, timezone: 'Asia/Kolkata', days: days(dayOver), ...over });

    test('no schedule, a disabled one, or one with no days is always available', () => {
        for (const s of [undefined, null, { isEnabled: false, days: days() }, { isEnabled: true, days: [] }, { isEnabled: 'true', days: days() }]) {
            assert.equal(isItemAvailableAt(s, ist(26, '03:00')), true, JSON.stringify(s)?.slice(0, 40));
        }
    });
    test('a daytime window, inclusive start and EXCLUSIVE end', () => {
        const s = sched();
        assert.equal(isItemAvailableAt(s, ist(26, '07:59')), false);
        assert.equal(isItemAvailableAt(s, ist(26, '08:00')), true);
        assert.equal(isItemAvailableAt(s, ist(26, '11:29')), true);
        assert.equal(isItemAvailableAt(s, ist(26, '11:30')), false);
    });
    test('THE TIME ZONE IS THE KITCHEN\'S: 09:30 in India is 04:00 UTC, still inside a 08:00-11:30 window', () => {
        assert.equal(isItemAvailableAt(sched(), new Date('2026-10-26T04:00:00Z')), true);
        assert.equal(isItemAvailableAt(sched(), new Date('2026-10-26T09:00:00Z')), false, '14:30 in India');
    });
    test('an overnight window (22:00-02:00) covers both sides of midnight', () => {
        const s = sched({}, { startTime: '22:00', endTime: '02:00' });
        assert.equal(isItemAvailableAt(s, ist(26, '23:00')), true);
        assert.equal(isItemAvailableAt(s, ist(27, '01:30')), true, 'the tail after midnight belongs to yesterday\'s window');
        assert.equal(isItemAvailableAt(s, ist(27, '02:00')), false);
        assert.equal(isItemAvailableAt(s, ist(26, '12:00')), false);
    });
    test('a kitchen BREAK (mode unavailable): off inside the window, on outside it', () => {
        const s = sched({}, { startTime: '12:00', endTime: '15:00', mode: 'unavailable' });
        assert.equal(isItemAvailableAt(s, ist(26, '11:59')), true);
        assert.equal(isItemAvailableAt(s, ist(26, '12:00')), false);
        assert.equal(isItemAvailableAt(s, ist(26, '14:59')), false);
        assert.equal(isItemAvailableAt(s, ist(26, '15:00')), true);
    });
    test('a break beats an overnight available window that is still running', () => {
        const s = sched({}, {});
        s.days.find((d) => d.day === 'Monday').startTime = '22:00';
        s.days.find((d) => d.day === 'Monday').endTime = '02:00';
        const tuesday = s.days.find((d) => d.day === 'Tuesday');
        Object.assign(tuesday, { startTime: '00:30', endTime: '01:00', mode: 'unavailable' });
        assert.equal(isItemAvailableAt(s, ist(27, '00:45')), false);
        assert.equal(isItemAvailableAt(s, ist(27, '01:30')), true);
    });
    test('a day marked unavailable is off all day, whatever its mode', () => {
        const s = sched({}, {});
        s.days.find((d) => d.day === 'Monday').isAvailable = false;
        assert.equal(isItemAvailableAt(s, ist(26, '09:00')), false);
        assert.equal(isItemAvailableAt(s, ist(27, '09:00')), true);
    });
    test('start == end is treated as all day; a day missing from the list is not available', () => {
        assert.equal(isItemAvailableAt(sched({}, { startTime: '10:00', endTime: '10:00' }), ist(26, '03:00')), true);
        assert.equal(isItemAvailableAt({ isEnabled: true, days: [{ day: 'Tuesday', isAvailable: true, startTime: '08:00', endTime: '20:00' }] }, ist(26, '10:00')), false);
    });
    test('an unknown time zone falls back to India instead of throwing', () => {
        assert.equal(isItemAvailableAt(sched({ timezone: 'Mars/Olympus' }), new Date('2026-10-26T04:00:00Z')), true);
        assert.equal(getZonedDayAndMinutes(new Date('2026-10-26T04:00:00Z'), 'Nope/Nope').day, 'Monday');
    });
    test('the refusal message says when the dish IS available', () => {
        const dish = { name: 'Poha', availabilitySchedule: sched() };
        assert.equal(describeTodaysWindow(dish.availabilitySchedule, ist(26, '12:00')), 'available 08:00-11:30 on Monday');
        assert.throws(() => assertFoodAvailableNow(dish, ist(26, '12:00')), (e) => e.statusCode === 400 && e.message === 'Poha is available 08:00-11:30 on Monday');
        assert.doesNotThrow(() => assertFoodAvailableNow(dish, ist(26, '09:00')));
        assert.equal(describeTodaysWindow({ isEnabled: true, days: days({ mode: 'unavailable', startTime: '12:00', endTime: '15:00' }) }, ist(26, '13:00')), 'not available 12:00-15:00 on Monday');
        assert.equal(describeTodaysWindow(null), '');
    });
    test('no dish is unavailable; a missing dish is', () => {
        assert.equal(isFoodAvailableNow(null), false);
        assert.equal(isFoodAvailableNow({ name: 'x' }), true);
        assert.throws(() => assertFoodAvailableNow(null), /not available right now/);
    });
    test('normalizers', () => {
        assert.equal(normalizeDayName('mon'), 'Monday');
        assert.equal(normalizeDayName(' SATURDAY '), 'Saturday');
        for (const v of ['', null, undefined, 'xyz', 5]) assert.equal(normalizeDayName(v), null, String(v));
        assert.equal(normalizeTimeOfDay('9:05'), '09:05');
        for (const v of ['24:00', '9:60', '9', 'abc', '', null, '09:5']) assert.equal(normalizeTimeOfDay(v, 'fb'), 'fb', String(v));
        assert.equal(normalizeWindowMode('BREAK'), 'unavailable');
        assert.equal(normalizeWindowMode('off'), 'unavailable');
        for (const v of ['available', 'x', null, undefined, 5]) assert.equal(normalizeWindowMode(v), 'available', String(v));
    });
    test('form input: untouched when absent, off when false, keyed or listed days accepted, all days filled in', () => {
        assert.equal(normalizeAvailabilityScheduleInput(undefined), undefined);
        assert.deepEqual(normalizeAvailabilityScheduleInput(null), { isEnabled: false, timezone: 'Asia/Kolkata', days: [] });
        assert.deepEqual(normalizeAvailabilityScheduleInput(false), { isEnabled: false, timezone: 'Asia/Kolkata', days: [] });
        const keyed = normalizeAvailabilityScheduleInput({ isEnabled: true, days: { Monday: { startTime: '7:00', endTime: '10:00', mode: 'break' } } });
        assert.equal(keyed.days.length, 7);
        assert.deepEqual(keyed.days[0], { day: 'Monday', isAvailable: true, startTime: '07:00', endTime: '10:00', mode: 'unavailable' });
        assert.deepEqual([keyed.days[1].startTime, keyed.days[1].endTime], ['09:00', '22:00'], 'defaults fill the rest');
        assert.equal(normalizeAvailabilityScheduleInput({ isEnabled: true, days: [{ day: 'tue', isAvailable: false }] }).days[1].isAvailable, false);
    });
    test('form input: a schedule with every day off, a non-object, or an array is refused', () => {
        assert.throws(() => normalizeAvailabilityScheduleInput({ isEnabled: true, days: DAY_NAMES.map((day) => ({ day, isAvailable: false })) }), /Enable at least one day/);
        assert.doesNotThrow(() => normalizeAvailabilityScheduleInput({ isEnabled: false, days: DAY_NAMES.map((day) => ({ day, isAvailable: false })) }));
        for (const v of ['x', 5, [], true]) assert.throws(() => normalizeAvailabilityScheduleInput(v), /must be an object/, String(v));
        assert.equal(normalizeAvailabilityScheduleInput({ isEnabled: true, timezone: 'Nope/Zone' }).timezone, 'Asia/Kolkata');
    });
});

describe('add-ons on an order line (the client is trusted for none of it)', () => {
    const published = (id, name, price) => [id, { _id: id, name, price }];

    test('requested ids: repeats mean quantity, objects work, each capped, order of first ask kept', () => {
        assert.deepEqual(normalizeRequestedAddonIds({ addonIds: [A, B, A] }), [A, A, B]);
        assert.deepEqual(normalizeRequestedAddonIds({ addons: [{ addonId: A, quantity: 2 }, { id: B }] }), [A, A, B]);
        assert.equal(normalizeRequestedAddonIds({ addonIds: [{ addonId: A, quantity: 999 }] }).length, MAX_ADDON_QUANTITY);
        assert.equal(normalizeRequestedAddonIds({ addonIds: Array(50).fill(A) }).length, MAX_ADDON_QUANTITY);
        assert.deepEqual(normalizeRequestedAddonIds({ addonIds: [{ addonId: A, quantity: 0 }, { addonId: B, quantity: -3 }] }), []);
        assert.deepEqual(normalizeRequestedAddonIds({}), []);
        assert.deepEqual(normalizeRequestedAddonIds({ addonIds: A }), [A], 'a single id is a list of one');
        assert.deepEqual(normalizeRequestedAddonIds({ addonIds: ['', null, undefined] }), []);
    });
    test('a malformed add-on id is refused', () => {
        bad(() => normalizeRequestedAddonIds({ addonIds: ['nope'] }), null, /not valid/);
        bad(() => normalizeRequestedAddonIds({ addonIds: [{ addonId: { $ne: 1 } }] }), null, /not valid|\[object Object\]/);
    });
    test('the dish\'s own list applies to every size; a size adds its own; with NO size chosen only the dish\'s apply', () => {
        const dish = { addonIds: [A], variants: [{ _id: VAR, addonIds: [B] }] };
        assert.deepEqual([...resolveAllowedAddonIds(dish)], [A]);
        assert.deepEqual([...resolveAllowedAddonIds(dish, VAR)].sort(), [A, B].sort());
        assert.deepEqual([...resolveAllowedAddonIds(dish, 'other-size')], [A]);
        assert.deepEqual([...resolveAllowedAddonIds(null)], []);
    });
    test('a pairing price for the CHOSEN size overrides the add-on\'s own; null or negative does not', () => {
        const dish = { variants: [{ _id: VAR, addons: [{ addonId: A, price: 40.456 }, { addonId: B, price: null }, { addonId: C, price: -5 }, { addonId: 'x', price: 'y' }] }] };
        assert.deepEqual([...resolveVariantAddonPriceOverrides(dish, VAR)], [[A, 40.46]]);
        assert.equal(resolveVariantAddonPriceOverrides(dish).size, 0);
        assert.equal(resolveVariantAddonPriceOverrides(dish, 'other').size, 0);
    });
    test('priced from the PUBLISHED record, snapshotted, with a per-unit total', () => {
        const dish = { name: 'Biryani', addonIds: [A, B] };
        const r = resolveLineAddons(dish, [A, B, B], new Map([published(A, 'Raita', 30), published(B, 'Papad', 10.5)]));
        assert.deepEqual(r.addons, [{ addonId: A, name: 'Raita', price: 30, quantity: 1 }, { addonId: B, name: 'Papad', price: 10.5, quantity: 2 }]);
        assert.equal(r.addonsTotal, 51);
        assert.deepEqual(resolveLineAddons(dish, [], new Map()), { addons: [], addonsTotal: 0 });
    });
    test('an add-on the dish does not offer is refused, even if it exists', () => {
        bad(() => resolveLineAddons({ name: 'Biryani', addonIds: [A] }, [B], new Map([published(B, 'Papad', 10)])), null, /"Papad" cannot be added to "Biryani"/);
    });
    test('unknown, another restaurant\'s and withdrawn add-ons all read the same: "no longer available"', () => {
        bad(() => resolveLineAddons({ name: 'Biryani', addonIds: [A] }, [A], new Map()), null, /no longer available for "Biryani"/);
    });
    test('a variant-only add-on cannot be ordered by leaving the variant out', () => {
        const dish = { name: 'Burger', addonIds: [], variants: [{ _id: VAR, addonIds: [A] }] };
        const map = new Map([published(A, 'Extra cheese', 25)]);
        assert.equal(resolveLineAddons(dish, [A], map, VAR).addonsTotal, 25);
        bad(() => resolveLineAddons(dish, [A], map), null, /cannot be added/);
    });
    test('a crafted price of 0 from the client changes nothing: the price is the stored one', () => {
        const dish = { name: 'Burger', addonIds: [A] };
        assert.equal(resolveLineAddons(dish, [A], new Map([published(A, 'Extra cheese', 25)])).addons[0].price, 25);
    });
    test('the total is rounded to paise', () => {
        const dish = { name: 'x', addonIds: [A] };
        assert.equal(resolveLineAddons(dish, [A, A, A], new Map([published(A, 'a', 0.1)])).addonsTotal, 0.3);
    });
});
