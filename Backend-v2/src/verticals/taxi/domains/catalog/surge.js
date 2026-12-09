/**
 * Time-slot surge rules, as pure functions (no database), so booking, quotes and the admin checks can agree.
 *
 * A slot's times are wall-clock "HH:MM" in SURGE_TIMEZONE. An end at or before the start runs past midnight:
 * Mon 22:00-02:00 covers Mon 22:00 to Tue 02:00.
 */
export const SURGE_TIMEZONE = 'Asia/Kolkata';
export const MAX_SURGE_PERCENT = 300;

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const WEEK = 7 * 1440;

/** Minutes from midnight, or null for anything that is not HH:MM. */
export const parseTime = (value) => {
    const m = TIME_RE.exec(String(value || '').trim());
    return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

/**
 * The stretches of the week a slot covers, as [start, end) minutes from Sunday 00:00. An overnight slot is one
 * stretch crossing midnight; a Saturday one wraps into Sunday and is split in two.
 */
export const slotRanges = (slot) => {
    const start = parseTime(slot.start_time);
    const end = parseTime(slot.end_time);
    if (start === null || end === null) return [];
    const length = end > start ? end - start : end + 1440 - start;
    const ranges = [];
    for (const day of new Set(slot.days || [])) {
        const from = day * 1440 + start;
        const to = from + length;
        if (to <= WEEK) ranges.push([from, to]);
        else ranges.push([from, WEEK], [0, to - WEEK]);
    }
    return ranges;
};

const shares = (a = [], b = []) => {
    if (a.length === 0 || b.length === 0) return true; // empty = every vehicle
    const set = new Set(a.map(String));
    return b.some((id) => set.has(String(id)));
};

/** An existing active slot that would clash with `slot`: same zone, an overlapping vehicle set and overlapping time. */
export const findOverlappingSlot = (slot, others = []) => {
    if (slot.active === false) return null;
    const mine = slotRanges(slot);
    return others.find((other) => {
        if (other.active === false) return false;
        const zonesClash = (slot.zone_ids || []).some((z) => (other.zone_ids || []).map(String).includes(String(z)));
        if (!zonesClash || !shares(slot.vehicle_type_ids, other.vehicle_type_ids)) return false;
        return slotRanges(other).some(([f2, t2]) => mine.some(([f1, t1]) => f1 < t2 && f2 < t1));
    }) || null;
};
