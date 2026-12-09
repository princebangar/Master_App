import { ApiError } from '../../../../platform/errors/ApiError.js';

/**
 * Per-menu-item availability windows, in both directions:
 *
 *   "this dish is only orderable 08:00-11:30"   (mode 'available')
 *   "this dish is off 12:00-15:00"              (mode 'unavailable': the kitchen break)
 *
 * The second could not be said at all for a long time: a restaurant wanting a dish off from noon
 * to three had only a window meaning "available then", so typing 12:00-15:00 produced the exact
 * opposite. Hence `mode`, per day.
 *
 * Distinct from outlet timings (when the whole restaurant trades). An item window narrows that
 * further; it never widens it. Overnight windows (22:00-02:00) work too.
 *
 * Disabled by default: every existing item stays permanently available.
 *
 * Windows are wall-clock in the restaurant's city but the server runs UTC, so every comparison
 * goes through the item's time zone (evaluating "09:00-22:00" on a UTC clock would put breakfast
 * on the menu from 14:30 to 03:30 local).
 *
 * Enforced server-side at cart add and order creation. Pure.
 */

export const DAY_NAMES = Object.freeze(['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']);
export const DEFAULT_ITEM_TIMEZONE = 'Asia/Kolkata';

const DEFAULT_START = '09:00';
const DEFAULT_END = '22:00';

export const WINDOW_MODES = Object.freeze({ AVAILABLE: 'available', UNAVAILABLE: 'unavailable' });
export const DEFAULT_WINDOW_MODE = WINDOW_MODES.AVAILABLE;

/** Anything unrecognised reads as 'available', which is what every schedule saved before modes existed means. */
export const normalizeWindowMode = (value) => {
    const raw = String(value ?? '').trim().toLowerCase();
    return raw === WINDOW_MODES.UNAVAILABLE || raw === 'off' || raw === 'break' ? WINDOW_MODES.UNAVAILABLE : WINDOW_MODES.AVAILABLE;
};

const isBreak = (entry) => normalizeWindowMode(entry?.mode) === WINDOW_MODES.UNAVAILABLE;

export const normalizeDayName = (value) => {
    const raw = String(value || '').trim();
    if (!raw) return null;
    const exact = DAY_NAMES.find((d) => d.toLowerCase() === raw.toLowerCase());
    if (exact) return exact;
    const abbr = raw.slice(0, 3).toLowerCase();
    return DAY_NAMES.find((d) => d.toLowerCase().startsWith(abbr)) || null;
};

/** "H:mm" or "HH:mm" -> "HH:mm". `fallback` for anything else. */
export const normalizeTimeOfDay = (value, fallback = null) => {
    const m = String(value ?? '').trim().match(/^(\d{1,2}):(\d{2})$/);
    if (!m) return fallback;
    const h = Number(m[1]);
    const min = Number(m[2]);
    if (h < 0 || h > 23 || min < 0 || min > 59) return fallback;
    return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
};

const toMinutes = (hhmm) => {
    const [h, m] = String(hhmm).split(':').map(Number);
    return h * 60 + m;
};

const isSupportedTimeZone = (tz) => {
    try {
        new Intl.DateTimeFormat('en-US', { timeZone: tz });
        return true;
    } catch {
        return false;
    }
};

/**
 * Weekday and minutes since midnight for `date` as observed in `timeZone`. Intl, not a fixed
 * +05:30, so it stays right for a zone with DST should the platform ever trade outside India.
 */
export const getZonedDayAndMinutes = (date, timeZone = DEFAULT_ITEM_TIMEZONE) => {
    const zone = isSupportedTimeZone(timeZone) ? timeZone : DEFAULT_ITEM_TIMEZONE;
    const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: zone, weekday: 'long', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(date);
    const get = (type) => parts.find((p) => p.type === type)?.value;
    return { day: normalizeDayName(get('weekday')), minutes: Number(get('hour')) * 60 + Number(get('minute')) };
};

const previousDay = (day) => DAY_NAMES[(DAY_NAMES.indexOf(day) + 6) % 7];

/**
 * Does `minutes` fall inside one day-entry's window? A window whose end is at or before its
 * start (22:00-02:00) spans midnight: on its own day it covers everything from the start on, and
 * on the next day everything before the end. `sameDay=false` asks only about that tail.
 */
const windowCovers = (entry, minutes, sameDay) => {
    if (!entry || entry.isAvailable === false) return false;
    const start = toMinutes(entry.startTime);
    const end = toMinutes(entry.endTime);
    if (start === end) return sameDay; // degenerate: treated as all day
    if (start < end) return sameDay && minutes >= start && minutes < end;
    return sameDay ? minutes >= start : minutes < end;
};

const findDay = (schedule, day) =>
    (Array.isArray(schedule?.days) ? schedule.days : []).find((d) => normalizeDayName(d?.day) === day) || null;

/** True when the item may be ordered at `date`. An absent or disabled schedule means always available. */
export function isItemAvailableAt(schedule, date = new Date()) {
    if (!schedule || schedule.isEnabled !== true) return true;
    const days = Array.isArray(schedule.days) ? schedule.days : [];
    if (days.length === 0) return true;

    const { day, minutes } = getZonedDayAndMinutes(date, schedule.timezone);
    if (!day) return true;

    const today = findDay(schedule, day);
    const yesterday = findDay(schedule, previousDay(day));

    // A break wins over everything, including an overnight "available" window opened yesterday
    // that is still running: someone who typed a closure meant it, and the safe direction of a
    // disagreement is to refuse the order rather than sell what the kitchen is not making.
    if (isBreak(today) && windowCovers(today, minutes, true)) return false;
    if (isBreak(yesterday) && windowCovers(yesterday, minutes, false)) return false;

    if (!isBreak(today) && windowCovers(today, minutes, true)) return true;
    if (!isBreak(yesterday) && windowCovers(yesterday, minutes, false)) return true;

    // A break day has no positive window: outside the break the item is simply on.
    // `isAvailable === false` still means the whole day is off, and beats the mode.
    if (today && today.isAvailable !== false && isBreak(today)) return true;

    return false;
}

/**
 * The simple "when is this dish served" the owner picks when adding a dish:
 *   availableDays  the weekdays it is served on          (empty = every day)
 *   mealTimes      the parts of the day it is served in  (empty = all day)
 * Both can hold several choices. They sit beside the older per-day hours (availabilitySchedule): a dish must pass both.
 * A meal that runs past midnight (late night) keeps its after-midnight hours with the day it started on.
 */
export const MEAL_TIMES = Object.freeze({
    breakfast: { label: 'Breakfast', part: 'Morning', start: '05:00', end: '11:00' },
    lunch: { label: 'Lunch', part: 'Afternoon', start: '11:00', end: '16:00' },
    snacks: { label: 'Snacks', part: 'Evening', start: '16:00', end: '19:00' },
    dinner: { label: 'Dinner', part: 'Night', start: '19:00', end: '23:00' },
    late_night: { label: 'Late night', part: 'After 11 PM', start: '23:00', end: '05:00' },
});
export const MEAL_TIME_KEYS = Object.freeze(Object.keys(MEAL_TIMES));

/** Accepts the key ("late_night"), the label ("Late night") or the part of day ("Morning", "Night"). */
export const normalizeMealTimeKey = (value) => {
    const raw = String(value ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
    if (!raw) return null;
    if (MEAL_TIMES[raw]) return raw;
    const byWords = MEAL_TIME_KEYS.find((k) => MEAL_TIMES[k].label.toLowerCase().replace(/\s+/g, '_') === raw || MEAL_TIMES[k].part.toLowerCase().replace(/\s+/g, '_') === raw);
    if (byWords) return byWords;
    if (raw === 'morning') return 'breakfast';
    if (raw === 'afternoon') return 'lunch';
    if (raw === 'evening') return 'snacks';
    if (raw === 'night') return 'dinner';
    return null;
};

/**
 * Days a dish is served on, as the schema stores them. undefined when nothing was sent (a partial update leaves it alone),
 * [] for "every day". Choosing all seven is the same as choosing none, so it is stored as [].
 */
export function normalizeAvailableDaysInput(input) {
    if (input === undefined) return undefined;
    if (input === null || input === '' || input === false) return [];
    if (!Array.isArray(input)) throw ApiError.badRequest('availableDays must be a list of weekdays');
    const days = [];
    for (const v of input) {
        const day = normalizeDayName(v);
        if (!day) throw ApiError.badRequest(`"${v}" is not a weekday`);
        if (!days.includes(day)) days.push(day);
    }
    if (days.length === 7) return [];
    return DAY_NAMES.filter((d) => days.includes(d));
}

/** Meal times a dish is served in. undefined when not sent, [] for "all day" (all five chosen is the same thing). */
export function normalizeMealTimesInput(input) {
    if (input === undefined) return undefined;
    if (input === null || input === '' || input === false) return [];
    if (!Array.isArray(input)) throw ApiError.badRequest('mealTimes must be a list');
    const keys = [];
    for (const v of input) {
        const key = normalizeMealTimeKey(v);
        if (!key) throw ApiError.badRequest(`"${v}" is not a meal time. Use: ${MEAL_TIME_KEYS.join(', ')}`);
        if (!keys.includes(key)) keys.push(key);
    }
    if (keys.length === MEAL_TIME_KEYS.length) return [];
    return MEAL_TIME_KEYS.filter((k) => keys.includes(k));
}

/** True when `date` falls on one of the dish's days and inside one of its meal times. A dish with neither set is always served. */
export function isServedAt(foodDoc, date = new Date()) {
    const days = Array.isArray(foodDoc?.availableDays) ? foodDoc.availableDays : [];
    const meals = Array.isArray(foodDoc?.mealTimes) ? foodDoc.mealTimes : [];
    if (!days.length && !meals.length) return true;
    const { day, minutes } = getZonedDayAndMinutes(date, foodDoc?.availabilitySchedule?.timezone);
    if (!day) return true;
    const dayOk = (d) => !days.length || days.includes(d);
    if (!meals.length) return dayOk(day);
    return meals.some((key) => {
        const m = MEAL_TIMES[key];
        if (!m) return false;
        const start = toMinutes(m.start);
        const end = toMinutes(m.end);
        if (start < end) return minutes >= start && minutes < end && dayOk(day);
        if (minutes >= start) return dayOk(day);
        return minutes < end && dayOk(previousDay(day));
    });
}

/** "served on Monday, Tuesday at Lunch, Dinner": for the message shown when an order is refused, and for the menu card. */
export function describeServing(foodDoc) {
    const days = Array.isArray(foodDoc?.availableDays) ? foodDoc.availableDays : [];
    const meals = (Array.isArray(foodDoc?.mealTimes) ? foodDoc.mealTimes : []).filter((k) => MEAL_TIMES[k]);
    const parts = [];
    if (days.length) parts.push(`on ${days.join(', ')}`);
    if (meals.length) parts.push(`at ${meals.map((k) => MEAL_TIMES[k].label).join(', ')}`);
    return parts.length ? `served ${parts.join(' ')}` : '';
}

export function isFoodAvailableNow(foodDoc, date = new Date()) {
    if (!foodDoc) return false;
    return isItemAvailableAt(foodDoc.availabilitySchedule, date) && isServedAt(foodDoc, date);
}

/** "available 08:00-11:30 on Monday": for the message shown when an order is refused. */
export function describeTodaysWindow(schedule, date = new Date()) {
    if (!schedule || schedule.isEnabled !== true) return '';
    const { day } = getZonedDayAndMinutes(date, schedule.timezone);
    const entry = findDay(schedule, day);
    if (!entry || entry.isAvailable === false) return `not available on ${day}`;
    if (isBreak(entry)) return `not available ${entry.startTime}-${entry.endTime} on ${day}`;
    return `available ${entry.startTime}-${entry.endTime} on ${day}`;
}

/** Refuse an order line for an item outside its window. */
export function assertFoodAvailableNow(foodDoc, date = new Date()) {
    if (isFoodAvailableNow(foodDoc, date)) return;
    const name = foodDoc?.name || 'This item';
    const when = describeTodaysWindow(foodDoc?.availabilitySchedule, date) || describeServing(foodDoc);
    throw ApiError.badRequest(when ? `${name} is ${when}` : `${name} is not available right now`, { code: 'ITEM_UNAVAILABLE', details: { itemId: String(foodDoc?._id || '') } });
}

/**
 * Normalize what a panel submitted into what the schema stores. undefined when nothing was sent,
 * so a partial update that never mentions the schedule leaves the stored one untouched.
 */
export function normalizeAvailabilityScheduleInput(input) {
    if (input === undefined) return undefined;
    if (input === null || input === false) return { isEnabled: false, timezone: DEFAULT_ITEM_TIMEZONE, days: [] };
    if (typeof input !== 'object' || Array.isArray(input)) throw ApiError.badRequest('availabilitySchedule must be an object');

    const isEnabled = input.isEnabled === true || input.isEnabled === 'true';
    const timezone = typeof input.timezone === 'string' && isSupportedTimeZone(input.timezone.trim())
        ? input.timezone.trim()
        : DEFAULT_ITEM_TIMEZONE;

    // Accept an array of entries or an object keyed by day name (the outlet-timings screen speaks the keyed form).
    let raw = [];
    if (Array.isArray(input.days)) raw = input.days;
    else if (input.days && typeof input.days === 'object') raw = Object.entries(input.days).map(([day, v]) => ({ ...(v || {}), day }));

    const days = DAY_NAMES.map((day) => {
        const src = raw.find((d) => normalizeDayName(d?.day) === day) || {};
        return {
            day,
            isAvailable: src.isAvailable !== false,
            startTime: normalizeTimeOfDay(src.startTime, DEFAULT_START),
            endTime: normalizeTimeOfDay(src.endTime, DEFAULT_END),
            mode: normalizeWindowMode(src.mode),
        };
    });

    // An enabled schedule with every day off would hide the item forever: a mistake, not an intent.
    if (isEnabled && days.every((d) => d.isAvailable === false)) throw ApiError.badRequest('Enable at least one day, or turn the schedule off');

    return { isEnabled, timezone, days };
}
