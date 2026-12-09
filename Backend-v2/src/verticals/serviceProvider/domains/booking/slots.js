import { DEFAULT_TIME_WINDOWS } from '../settings/settings.model.js';

/**
 * The days and arrival windows a customer can schedule a home service in ("Tue, 1 Dec" -> "1:00 pm - 3:00 pm"). Both come from the
 * admin's settings (`bookingDaysAhead`, `timeWindows`); the windows are India time (no daylight saving, so a fixed +5:30 is exact),
 * whatever the server's own clock zone is.
 *
 * A window is offered while its START is at least `minLeadMs` away: the professional is asked to arrive inside it.
 */
const IST_OFFSET_MS = 330 * 60_000;
const DAY_MS = 86_400_000;
export const DEFAULT_DAYS_AHEAD = 10;

const minutesOf = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const clock = (min) => {
    const h = Math.floor(min / 60) % 24;
    const m = min % 60;
    return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
};

/** Settings saved before these fields existed are read with the defaults. */
export const scheduleRules = (settings = {}) => ({
    daysAhead: Number(settings.bookingDaysAhead) || DEFAULT_DAYS_AHEAD,
    windows: (Array.isArray(settings.timeWindows) ? settings.timeWindows : DEFAULT_TIME_WINDOWS)
        .filter((w) => w && w.active !== false && minutesOf(w.end) > minutesOf(w.start))
        .map((w) => ({ startMin: minutesOf(w.start), endMin: minutesOf(w.end) }))
        .sort((a, b) => a.startMin - b.startMin),
});

/** India midnight (as a UTC instant, ms) of the day `offset` days after the India day that holds `now`. */
const istMidnight = (now, offset) => Math.floor((now + IST_OFFSET_MS) / DAY_MS) * DAY_MS - IST_OFFSET_MS + offset * DAY_MS;

/** The last instant a booking may be scheduled for: the end of the last offered India day. */
export const lastBookableMs = (settings, now) => istMidnight(now, scheduleRules(settings).daysAhead) - 1;

const dayLabel = (offset, ms) => {
    if (offset === 0) return 'Today';
    if (offset === 1) return 'Tomorrow';
    return new Date(ms).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });
};

/**
 * Days that still have a window, each with its windows: { date: 'YYYY-MM-DD', label, windows: [{ start, end (ISO), label }] }.
 */
export const bookingSlots = (settings, now = Date.now(), minLeadMs = 0) => {
    const { daysAhead, windows } = scheduleRules(settings);
    const days = [];
    for (let i = 0; i < daysAhead; i += 1) {
        const base = istMidnight(now, i);
        const list = windows
            .map((w) => ({ startMs: base + w.startMin * 60_000, endMs: base + w.endMin * 60_000, w }))
            .filter((x) => x.startMs >= now + minLeadMs)
            .map((x) => ({ start: new Date(x.startMs).toISOString(), end: new Date(x.endMs).toISOString(), label: `${clock(x.w.startMin)} - ${clock(x.w.endMin)}` }));
        if (list.length) days.push({ date: new Date(base + IST_OFFSET_MS).toISOString().slice(0, 10), label: dayLabel(i, base), windows: list });
    }
    return days;
};

/** The admin window that STARTS at `date` (India time), or null: its end (Date) is kept on the booking as `scheduledUntil`. */
export const windowEndFor = (settings, date) => {
    const ms = date.getTime();
    const base = istMidnight(ms, 0);
    const startMin = (ms - base) / 60_000;
    const w = scheduleRules(settings).windows.find((x) => x.startMin === startMin);
    return w ? new Date(base + w.endMin * 60_000) : null;
};
