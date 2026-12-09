export const OLD_AFTER_SECONDS = 90; // the same limit after which the server stops trusting a position
const LIVE_UNDER_SECONDS = 15;

/** The words under a live map about how fresh the position is. `old` = show it as a warning. '' when the time is not known. */
export function locationAge(at, now = Date.now()) {
  if (!Number.isFinite(at)) return { text: '', old: false };
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s > OLD_AFTER_SECONDS) {
    const m = Math.max(1, Math.round(s / 60));
    return { text: `Location not updated for ${m} min. Last known place shown.`, old: true };
  }
  return { text: s < LIVE_UNDER_SECONDS ? 'Live location' : `Location updated ${s} sec ago`, old: false };
}

/** The time a position was taken, from the age the server reports (the server's and the phone's clocks may differ). */
export const takenAt = (ageSeconds, now = Date.now()) => (ageSeconds === null || ageSeconds === undefined || !Number.isFinite(Number(ageSeconds)) ? null : now - Number(ageSeconds) * 1000);
