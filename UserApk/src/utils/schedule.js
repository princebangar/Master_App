/**
 * Pickup times for a ride booked for later. The server accepts a pickup between 30 minutes and 7 days from now (taxi dispatch rules); the
 * choices here stay inside that, in 30-minute steps, so a tap never ends in "choose another time".
 */
const MIN_AHEAD_MS = 35 * 60_000; // the server's minimum is 30 minutes; a few minutes more so the choice is still valid when the ride is booked
const MAX_AHEAD_MS = 7 * 24 * 3600_000 - 60_000;
const STEP_MIN = 30;

const startOfDay = (offset, now) => {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + offset);
  return d;
};

/** The pickup times (ms) offered for the day `offset` days from today, earliest first. */
export const timeSlots = (offset, now = Date.now()) => {
  const base = startOfDay(offset, now).getTime();
  const out = [];
  for (let m = 0; m < 24 * 60; m += STEP_MIN) {
    const t = base + m * 60_000;
    if (t >= now + MIN_AHEAD_MS && t <= now + MAX_AHEAD_MS) out.push(t);
  }
  return out;
};

export const dayLabel = (offset, now = Date.now()) => {
  if (offset === 0) return 'Today';
  if (offset === 1) return 'Tomorrow';
  return startOfDay(offset, now).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });
};

/** "Today, 7:00 pm", "Tomorrow, 6:30 am", "Fri, 27 Nov, 9:00 am". */
export const whenLabel = (ms, now = Date.now()) => {
  const d = new Date(ms);
  const dayDiff = Math.round((startOfDay(0, ms).getTime() - startOfDay(0, now).getTime()) / 86_400_000);
  const time = d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true });
  const day = dayDiff === 0 ? 'Today' : dayDiff === 1 ? 'Tomorrow' : d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });
  return `${day}, ${time}`;
};

/** A booked arrival window: "Tomorrow, 1:00 pm - 3:00 pm"; just the start ("Tomorrow, 1:00 pm") when there is no end. */
export const windowLabel = (start, end, now = Date.now()) => {
  const s = new Date(start).getTime();
  if (!end) return whenLabel(s, now);
  return `${whenLabel(s, now)} - ${new Date(end).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true })}`;
};
