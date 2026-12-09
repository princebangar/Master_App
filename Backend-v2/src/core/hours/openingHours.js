const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const DEFAULT_ITEM_TIMEZONE = 'Asia/Kolkata';

/** Weekday, minutes since midnight and calendar date (YYYY-MM-DD) for `date` as observed in `timeZone` (Intl, so it is right whatever the server's own zone is). */
const getZoned = (date, timeZone) => {
    const fmt = (tz) => new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'long', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(date);
    let parts;
    try {
        parts = fmt(timeZone);
    } catch {
        parts = fmt(DEFAULT_ITEM_TIMEZONE);
    }
    const get = (type) => parts.find((p) => p.type === type)?.value;
    return { day: get('weekday'), minutes: Number(get('hour')) * 60 + Number(get('minute')), ymd: `${get('year')}-${get('month')}-${get('day')}` };
};

/** The restaurant's own time zone when it has one (an IANA name), else the platform's. */
const zoneOf = (restaurant, fallback) => {
    const tz = typeof restaurant?.timezone === 'string' ? restaurant.timezone.trim() : '';
    if (!tz) return fallback;
    try {
        new Intl.DateTimeFormat('en-US', { timeZone: tz });
        return tz;
    } catch {
        return fallback;
    }
};

/**
 * Is a restaurant / store inside its opening hours right now?
 *
 * The owner sets hours in the app in two shapes, and both are read here:
 *   - `outletTimings`: the week, { Monday: { isOpen, openingTime, closingTime, slots? }, ... } (what the Timings screen saves);
 *   - the single window `openingTime` + `closingTime` + `openDays` (what the outlet form and older records have).
 * A day may have SEVERAL windows (`slots: [{ openingTime, closingTime }, ...]`, e.g. 09:00-14:00 and 18:00-23:00); a day
 * with no `slots` has its one window. A closing time at or before the opening time means the window runs past midnight
 * (22:00-02:00), so late on the NEXT morning is still "yesterday's" window.
 * `holidays: [{ date: 'YYYY-MM-DD', openingTime?, closingTime?, slots?, reason? }]` override one calendar date: with no hours
 * the restaurant is closed all day, with hours (or slots) those are the special hours for that date.
 * `timezone` (an IANA name such as 'Asia/Kolkata') is the restaurant's own clock; without it the platform's is used.
 * A record with no hours at all is treated as always open: nobody is turned away because hours were never entered.
 *
 * Wall-clock times are the restaurant's own, not the server's UTC. Pure: pass `now` to test.
 */
const toMin = (hhmm) => {
    const m = String(hhmm ?? '').trim().match(/^(\d{1,2}):(\d{2})$/);
    if (!m) return null;
    const h = Number(m[1]); const min = Number(m[2]);
    return h > 23 || min > 59 ? null : h * 60 + min;
};

const win = (w) => (toMin(w?.openingTime) !== null && toMin(w?.closingTime) !== null ? { openingTime: w.openingTime, closingTime: w.closingTime } : null);
const slotsOf = (t) => (Array.isArray(t?.slots) ? t.slots.map(win).filter(Boolean) : []);
const holidayFor = (r, ymd) => (ymd && Array.isArray(r?.holidays) ? r.holidays.find((h) => h && String(h.date || '').slice(0, 10) === ymd) || null : null);

/**
 * The windows of a day: an array of { openingTime, closingTime }, `false` when the day is closed, `null` when no hours are
 * configured (or cannot be read). `ymd` lets a holiday on that calendar date override the week.
 */
const windowsFor = (r, day, ymd) => {
    const holiday = holidayFor(r, ymd);
    if (holiday) {
        const slots = slotsOf(holiday);
        if (slots.length) return slots;
        const own = win(holiday);
        return own ? [own] : false; // a holiday without hours is a day off
    }
    const week = r?.outletTimings;
    if (week && typeof week === 'object' && DAY_NAMES.some((d) => week[d])) {
        const t = week[day];
        if (!t || !t.isOpen) return false;
        const slots = slotsOf(t);
        if (slots.length) return slots;
        const own = win(t);
        return own ? [own] : null;
    }
    if (toMin(r?.openingTime) !== null && toMin(r?.closingTime) !== null) {
        const days = Array.isArray(r.openDays) ? r.openDays : [];
        // Days are saved as full names ("Monday") by the partner app and as short names ("Mon") by older records and the seeds: both count.
        const sameDay = (d) => String(d || '').trim().slice(0, 3).toLowerCase() === day.slice(0, 3).toLowerCase();
        if (days.length && !days.some(sameDay)) return false;
        return [{ openingTime: r.openingTime, closingTime: r.closingTime }];
    }
    return null;
};

const hasHours = (r) => DAY_NAMES.some((d) => windowsFor(r, d, null) !== null);

const dayAfter = (date, steps, tz) => getZoned(new Date(date.getTime() + steps * 86400000), tz);

/** @returns {{ open: boolean, configured: boolean, opensAt?: string, closesAt?: string }} opensAt is "HH:mm" today, or "Tuesday 09:00" for a later day. */
export const openingStatus = (restaurant, now = new Date(), timeZone = DEFAULT_ITEM_TIMEZONE) => {
    const tz = zoneOf(restaurant, timeZone);
    const hasHoliday = Array.isArray(restaurant?.holidays) && restaurant.holidays.length > 0;
    if (!hasHours(restaurant) && !hasHoliday) return { open: true, configured: false };
    const { day, minutes, ymd } = getZoned(now, tz);
    const i = DAY_NAMES.indexOf(day);

    const today = windowsFor(restaurant, day, ymd);
    // Today's hours exist but cannot be read: never lock the shop out because of a bad value.
    if (today === null) return { open: true, configured: false };
    for (const w of today || []) {
        const a = toMin(w.openingTime); const b = toMin(w.closingTime);
        const overnight = b <= a;
        if ((!overnight && minutes >= a && minutes < b) || (overnight && minutes >= a)) return { open: true, configured: true, closesAt: w.closingTime };
    }
    // Still inside yesterday's window that ran past midnight.
    const prev = dayAfter(now, -1, tz);
    for (const w of windowsFor(restaurant, DAY_NAMES[(i + 6) % 7], prev.ymd) || []) {
        const a = toMin(w.openingTime); const b = toMin(w.closingTime);
        if (b <= a && minutes < b) return { open: true, configured: true, closesAt: w.closingTime };
    }

    // Closed: when does it open next? The earliest window still to come today, else the first window of a later day.
    const later = (today || []).map((w) => ({ w, a: toMin(w.openingTime) })).filter((x) => x.a > minutes).sort((x, y) => x.a - y.a)[0];
    if (later) return { open: false, configured: true, opensAt: later.w.openingTime };
    for (let step = 1; step <= 7; step += 1) {
        const d = DAY_NAMES[(i + step) % 7];
        const ws = windowsFor(restaurant, d, dayAfter(now, step, tz).ymd);
        const first = (ws || []).map((w) => ({ w, a: toMin(w.openingTime) })).filter((x) => x.a !== null).sort((x, y) => x.a - y.a)[0];
        if (first) return { open: false, configured: true, opensAt: `${step === 1 ? 'tomorrow' : d} ${first.w.openingTime}` };
    }
    return { open: false, configured: true };
};

/** The sentence a customer is shown when they try to order while closed. */
export const closedMessage = (status, noun = 'restaurant') => (status.opensAt
    ? `This ${noun} is closed right now. It opens ${status.opensAt}.`
    : `This ${noun} is closed right now.`);

/**
 * A short break the owner started (pause for 30 minutes). It ends by itself when the time passes: nothing has to switch it back on.
 * @returns {{ paused: boolean, until?: Date, backAt?: string }} backAt is "HH:mm" on the restaurant's own clock.
 */
export const pauseStatus = (restaurant, now = new Date(), timeZone = DEFAULT_ITEM_TIMEZONE) => {
    const until = restaurant?.pausedUntil ? new Date(restaurant.pausedUntil) : null;
    if (!until || Number.isNaN(until.getTime()) || until.getTime() <= now.getTime()) return { paused: false };
    const t = new Intl.DateTimeFormat('en-GB', { timeZone: zoneOf(restaurant, timeZone), hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(until);
    return { paused: true, until, backAt: t };
};

export const pausedMessage = (status, noun = 'restaurant') => `This ${noun} is taking a short break. It will be back at ${status.backAt}.`;
