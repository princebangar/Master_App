import { get as getSetting } from '../settings/resolver.js';

/**
 * How much a partner's last position may be trusted when work is handed out.
 *
 *   age       a position older than the admin's limit says nothing about where the partner is (a bike covers kilometres in minutes), so that
 *             partner is not offered work. Settings `tracking.riderMaxAgeSeconds` (food and grocery riders, 90) and
 *             `tracking.workerMaxAgeSeconds` (home-services workers, 180). 0 switches the limit off, for the time when old app builds that do
 *             not report from the background are still in use. Taxi keeps its own fixed 90 seconds.
 *   accuracy  up to GOOD_ACCURACY_M is asked first; up to MAX_ACCURACY_M only fills places nobody better can; vaguer than that is never used.
 *
 * The environment variable LOCATION_FRESHNESS=off turns the age limit off for a whole process (the test setup does, so that older tests need
 * not report positions; the tracking tests pass their own limit).
 */
export const GOOD_ACCURACY_M = 200;
export const MAX_ACCURACY_M = 500;
/** A fix claimed to be older than this is not a position any more: it is refused. */
export const MAX_FIX_AGE_MS = 10 * 60_000;

const maxAge = async (key, fallbackSeconds, context) => {
    if (process.env.LOCATION_FRESHNESS === 'off') return 0;
    let seconds = fallbackSeconds;
    try {
        const v = (await getSetting(key, context)).value;
        if (v !== null && v !== undefined) seconds = Number(v);
    } catch { /* the settings cannot be read: keep the safe default */ }
    return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 0;
};
export const riderMaxAgeMs = (vertical) => maxAge('tracking.riderMaxAgeSeconds', 90, { vertical });
export const workerMaxAgeMs = () => maxAge('tracking.workerMaxAgeSeconds', 180, {});

/** When the fix was really taken: the phone says how old it is (its clock is not trusted). Throws nothing; a silly value counts as "now". */
export const fixTime = (now, ageMs) => {
    const age = Number(ageMs);
    return new Date(now.getTime() - (Number.isFinite(age) && age > 0 ? age : 0));
};
export const tooOld = (ageMs) => Number(ageMs) > MAX_FIX_AGE_MS;
export const accuracyOf = (a) => (a === null || a === undefined || a === '' || !Number.isFinite(Number(a)) || Number(a) < 0 ? null : Math.round(Number(a)));
