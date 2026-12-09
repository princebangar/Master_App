import { ApiError } from '../../../../../platform/errors/ApiError.js';

/**
 * Dates for the Taxi dashboard and reports. Everything an admin sees is in INDIA time (Asia/Kolkata, UTC+05:30, no daylight
 * saving), so a "day" runs from 00:00 to 24:00 IST and a ride requested at 23:50 IST on the 5th belongs to the 5th even
 * though it is already the 6th in UTC. Ranges are half-open instants [from, to): `to` is the START of the day after the
 * last day asked for, so "5th to 5th" is exactly one day and nothing is counted twice.
 *
 * Mongo buckets use `$dateToString` with `timezone: 'Asia/Kolkata'`, so the pipeline and this file agree on the day.
 */
export const TIMEZONE = 'Asia/Kolkata';
export const IST_MS = 330 * 60_000;
export const DAY_MS = 86_400_000;
export const MAX_RANGE_DAYS = 366;
/** Past this many days a chart is drawn per month: 366 daily bars are unreadable and a month is what an owner compares. */
export const MONTH_BUCKET_ABOVE_DAYS = 62;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Start (UTC ms) of the IST day that contains `ms`. */
export const istDayStartMs = (ms) => Math.floor((ms + IST_MS) / DAY_MS) * DAY_MS - IST_MS;
/** "2026-10-05" for the IST day that contains `ms`. */
export const istDateKey = (ms) => new Date(ms + IST_MS).toISOString().slice(0, 10);

/** "2026-10-05" as the UTC ms of 00:00 IST that day; null when it is not a real calendar date (no "2026-02-30"). */
export const parseIstDate = (s) => {
    if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
    const ms = Date.parse(`${s}T00:00:00+05:30`);
    return Number.isFinite(ms) && istDateKey(ms) === s ? ms : null;
};

const dayLabel = (key) => `${Number(key.slice(8, 10))} ${MONTHS[Number(key.slice(5, 7)) - 1]}`;
const monthLabel = (key) => `${MONTHS[Number(key.slice(5, 7)) - 1]} ${key.slice(2, 4)}`;

/** The bucket keys of a range, in order, each with the label a chart shows. Zero-filled series are built from this. */
export const bucketsOf = (range) => {
    const out = [];
    if (range.bucket === 'month') {
        let y = Number(range.fromKey.slice(0, 4)); let m = Number(range.fromKey.slice(5, 7));
        const endY = Number(range.toKey.slice(0, 4)); const endM = Number(range.toKey.slice(5, 7));
        while (y < endY || (y === endY && m <= endM)) {
            const key = `${y}-${String(m).padStart(2, '0')}`;
            out.push({ key, label: monthLabel(key) });
            m += 1; if (m > 12) { m = 1; y += 1; }
        }
        return out;
    }
    for (let ms = range.fromMs; ms < range.toMs; ms += DAY_MS) {
        const key = istDateKey(ms);
        out.push({ key, label: dayLabel(key) });
    }
    return out;
};

/** The `$dateToString` format of a range's buckets. */
export const bucketFormat = (range) => (range.bucket === 'month' ? '%Y-%m' : '%Y-%m-%d');

const buildRange = (fromMs, lastDayMs) => {
    const days = Math.round((lastDayMs - fromMs) / DAY_MS) + 1;
    return {
        from: new Date(fromMs), to: new Date(lastDayMs + DAY_MS), fromMs, toMs: lastDayMs + DAY_MS,
        fromKey: istDateKey(fromMs), toKey: istDateKey(lastDayMs), days, bucket: days > MONTH_BUCKET_ABOVE_DAYS ? 'month' : 'day', timezone: TIMEZONE,
    };
};

/**
 * The dashboard's range from its query: `from` / `to` (IST dates, both inclusive), or `days` (the last N days ending today).
 * Default is the last 7 days, today included. Longer than a year, or from after to, is a 400, so a request can never ask the
 * database to scan unbounded history.
 */
export const resolveRange = ({ from, to, days } = {}, nowMs = Date.now()) => {
    const today = istDayStartMs(nowMs);
    let first; let last;
    if (from || to) {
        const f = from ? parseIstDate(from) : null; const t = to ? parseIstDate(to) : null;
        if ((from && f === null) || (to && t === null)) throw ApiError.badRequest('Dates must be real days written as YYYY-MM-DD.');
        last = t ?? today;
        first = f ?? last - 6 * DAY_MS;
    } else {
        const given = days !== undefined && days !== null && days !== '';
        const n = given ? Number(days) : 7; // 0 is an answer (a 400), not "not given"
        if (!Number.isInteger(n) || n < 1 || n > MAX_RANGE_DAYS) throw ApiError.badRequest(`days must be between 1 and ${MAX_RANGE_DAYS}.`);
        last = today; first = today - (n - 1) * DAY_MS;
    }
    if (first > last) throw ApiError.badRequest('The start date is after the end date.');
    if (Math.round((last - first) / DAY_MS) + 1 > MAX_RANGE_DAYS) throw ApiError.badRequest(`A range can be at most ${MAX_RANGE_DAYS} days.`);
    return buildRange(first, last);
};

/** Today in India: [00:00, 24:00) IST. */
export const todayRange = (nowMs = Date.now()) => buildRange(istDayStartMs(nowMs), istDayStartMs(nowMs));

/**
 * The reports' `date_option` words (the panel's selects): today, yesterday, this_week (Monday to now), this_month, this_year,
 * or range with `from_date` / `to_date`. No option means "no date limit" (the row cap still protects the server): returns null.
 */
export const reportRange = ({ date_option: option, from_date: fromDate, to_date: toDate } = {}, nowMs = Date.now()) => {
    if (!option) return null;
    const today = istDayStartMs(nowMs);
    const d = new Date(today + IST_MS); // fields read as UTC are IST fields
    const y = d.getUTCFullYear(); const m = d.getUTCMonth();
    const istMidnight = (yy, mm, dd) => Date.UTC(yy, mm, dd) - IST_MS;
    switch (option) {
        case 'today': return buildRange(today, today);
        case 'yesterday': return buildRange(today - DAY_MS, today - DAY_MS);
        case 'this_week': { const back = (d.getUTCDay() + 6) % 7; return buildRange(today - back * DAY_MS, today); }
        case 'this_month': return buildRange(istMidnight(y, m, 1), today);
        case 'this_year': return buildRange(istMidnight(y, 0, 1), today);
        case 'range':
            if (!fromDate || !toDate) throw ApiError.badRequest('Pick both a From date and a To date.');
            return resolveRange({ from: fromDate, to: toDate }, nowMs);
        default: throw ApiError.badRequest('date_option must be today, yesterday, this_week, this_month, this_year or range.');
    }
};

/** `{ $gte, $lt }` for a Mongo date field, or {} when there is no range. */
export const mongoRange = (range) => (range ? { $gte: range.from, $lt: range.to } : {});
