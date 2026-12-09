/**
 * Which commission rate applies to one order, judged at the moment the order was PLACED (so a festive rate that ends before
 * the order is delivered still applies, and one that starts after it was placed does not).
 *
 * The platform charges the restaurant a share of the FOOD BILL (`commissionableAmount`, the food net of GST). Delivery is
 * passed through, so it is never part of the base.
 *
 * Most specific wins:
 *   1. a schedule for THIS restaurant covering that instant
 *   2. a platform-wide schedule covering that instant
 *   3. the restaurant's standing default (`commissionPercent`)
 *   4. nothing configured: no commission
 * Where two schedules of the same specificity overlap, the one that started most recently wins (a newer intent beats
 * whichever the database returned first). A schedule covers [startsAt, endsAt): the end is exclusive, so back-to-back
 * schedules never both match at the boundary.
 *
 * Pure (no database), so settlement, the admin preview and the tests all get the same answer.
 */
export const COMMISSION_SOURCES = Object.freeze({
    SCHEDULE_RESTAURANT: 'schedule_restaurant',
    SCHEDULE_PLATFORM: 'schedule_platform',
    RESTAURANT_DEFAULT: 'restaurant_default',
    /** No per-order commission because the platform bills a recurring plan instead. */
    PLAN_MODE: 'plan_mode',
    NONE: 'none',
});

const toTime = (v) => { const t = new Date(v).getTime(); return Number.isFinite(t) ? t : NaN; };

export const scheduleCoversInstant = (schedule, at) => {
    if (!schedule || schedule.status === false) return false;
    const start = toTime(schedule.startsAt);
    const end = toTime(schedule.endsAt);
    const now = toTime(at);
    return Number.isFinite(start) && Number.isFinite(end) && Number.isFinite(now) && now >= start && now < end;
};

const latest = (list) => list.reduce((best, s) => (!best || toTime(s.startsAt) > toTime(best.startsAt) ? s : best), null);

/**
 * @param {{ defaultPercent?: number|null, schedules?: object[], restaurantId: string, at?: Date, mode?: string }} p
 * @returns {{ type: 'percentage'|'amount', value: number, source: string, scheduleId: string|null, label: string }}
 */
export const resolveCommissionRate = ({ defaultPercent = null, schedules = [], restaurantId, at = new Date(), mode } = {}) => {
    if (mode === 'plan') return { type: 'percentage', value: 0, source: COMMISSION_SOURCES.PLAN_MODE, scheduleId: null, label: '' };
    const active = (Array.isArray(schedules) ? schedules : []).filter((s) => scheduleCoversInstant(s, at));
    const mine = active.filter((s) => s.restaurantId && String(s.restaurantId) === String(restaurantId));
    const platform = active.filter((s) => !s.restaurantId);
    const winner = latest(mine) || latest(platform);
    if (winner) {
        return {
            type: winner.commission?.type === 'amount' ? 'amount' : 'percentage',
            value: Math.max(0, Number(winner.commission?.value) || 0),
            source: mine.includes(winner) ? COMMISSION_SOURCES.SCHEDULE_RESTAURANT : COMMISSION_SOURCES.SCHEDULE_PLATFORM,
            scheduleId: winner._id ? String(winner._id) : null,
            label: winner.label || '',
        };
    }
    if (defaultPercent !== null && defaultPercent !== undefined && Number.isFinite(Number(defaultPercent))) {
        return { type: 'percentage', value: Math.max(0, Number(defaultPercent)), source: COMMISSION_SOURCES.RESTAURANT_DEFAULT, scheduleId: null, label: '' };
    }
    return { type: 'percentage', value: 0, source: COMMISSION_SOURCES.NONE, scheduleId: null, label: '' };
};

const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

/** Money owed on one order from a resolved rate, in rupees. A flat amount is clamped to the base so it can never exceed the bill. */
export const computeCommissionAmount = (baseAmount, rate) => {
    const base = Math.max(0, Number(baseAmount) || 0);
    const value = Math.max(0, Number(rate?.value) || 0);
    const raw = (rate?.type || 'percentage') === 'percentage' ? base * (Math.min(100, value) / 100) : value;
    return Math.max(0, Math.min(round2(raw || 0), round2(base)));
};
