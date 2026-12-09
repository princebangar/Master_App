/**
 * Outstation: a trip to another city, one way or there and back over several days. Pure helpers (no React), so they can be tested alone.
 * The server decides the price and counts the days; the app only lets the customer choose the times and shows what the server says.
 */
const HOUR = 3600_000;
const DAY = 24 * HOUR;
const STEP_MIN = 30;
/** A round trip must come back at least an hour after it leaves (the server's rule); a few minutes more so the choice is still valid when booked. */
export const MIN_STAY_MS = HOUR + 5 * 60_000;
/** And at most 30 days (the server's rule), with a margin. */
export const MAX_STAY_MS = 30 * DAY - 5 * 60_000;
export const MAX_PASSENGERS = 12;

export const TRIP_TYPES = [
  { key: 'one_way', label: 'One way' },
  { key: 'round_trip', label: 'Round trip' },
];

const startOfDay = (offset, now) => {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + offset);
  return d;
};

/** The times (ms) the customer may come back at on the day `offset` days from today, 30 minutes apart, earliest first. `leaveMs` is when the trip starts. */
export const returnTimes = (offset, leaveMs, now = Date.now()) => {
  const base = startOfDay(offset, now).getTime();
  const out = [];
  for (let m = 0; m < 24 * 60; m += STEP_MIN) {
    const t = base + m * 60_000;
    if (t >= leaveMs + MIN_STAY_MS && t <= leaveMs + MAX_STAY_MS) out.push(t);
  }
  return out;
};

/** The days (offsets from today) that have at least one time to come back at: from the day the trip leaves, up to 30 days on. */
export const returnDays = (leaveMs, now = Date.now()) => {
  const first = Math.max(0, Math.round((startOfDay(0, leaveMs).getTime() - startOfDay(0, now).getTime()) / DAY));
  const out = [];
  for (let d = first; d <= first + 30; d += 1) if (returnTimes(d, leaveMs, now).length) out.push(d);
  return out;
};

/** How many days the trip is away: every started day counts, at least one (the server counts the same way). */
export const daysAway = (leaveMs, returnMs) => Math.max(1, Math.ceil((returnMs - leaveMs) / DAY));

/** The first thing wrong with the trip as described, or '' when it can be priced. `leaveMs` is the pickup time (now = Date.now()). */
export const tripProblem = ({ pickup, drop, tripType, leaveMs, returnMs, passengers }) => {
  if (!pickup) return 'Choose where the trip starts.';
  if (!drop) return 'Choose the city or place you are going to.';
  if (!Number.isInteger(passengers) || passengers < 1 || passengers > MAX_PASSENGERS) return `Passengers must be from 1 to ${MAX_PASSENGERS}.`;
  if (tripType === 'round_trip') {
    if (!returnMs) return 'Choose when you want to come back.';
    if (returnMs - leaveMs < HOUR) return 'Come back at least an hour after the trip starts.';
    if (returnMs - leaveMs > 30 * DAY) return 'A round trip can be at most 30 days.';
  }
  return '';
};

/** "2 days", "1 day". */
export const daysLabel = n => `${n} ${n === 1 ? 'day' : 'days'}`;

/**
 * The price lines of one quoted vehicle for the summary, from the server's fare: only the lines that exist. The server's total is the price;
 * these are for reading, never added up here.
 */
export const fareLines = fare => {
  if (!fare) return [];
  const rows = [];
  const add = (label, v) => { if (Number(v) > 0) rows.push({ label, amount: Number(v) }); };
  add('Trip fare', Number(fare.baseFare || 0) + Number(fare.distanceFare || 0) + Number(fare.timeFare || 0));
  add('Tax', fare.serviceTax);
  add('Platform fee', fare.platformFee);
  add('Driver allowance', fare.driverAllowance);
  return rows;
};
