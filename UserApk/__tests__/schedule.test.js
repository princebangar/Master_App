import { timeSlots, dayLabel, whenLabel } from '../src/utils/schedule';

// Monday 5 Jan 2026, 10:00 local time
const NOW = new Date(2026, 0, 5, 10, 0, 0).getTime();
const MIN = 60_000;

describe('scheduled ride times stay inside what the server accepts', () => {
  test('today: the first time is at least 35 minutes away, in 30-minute steps', () => {
    const slots = timeSlots(0, NOW);
    expect(slots[0]).toBe(new Date(2026, 0, 5, 10, 30).getTime() + 30 * MIN); // 10:35 is the earliest, so 11:00
    expect(slots.every(t => t >= NOW + 35 * MIN)).toBe(true);
    expect(slots.every((t, i) => i === 0 || t - slots[i - 1] === 30 * MIN)).toBe(true);
  });
  test('late in the evening today has no times left; tomorrow has all of them', () => {
    const late = new Date(2026, 0, 5, 23, 40).getTime();
    expect(timeSlots(0, late)).toEqual([]);
    expect(timeSlots(1, late)).toHaveLength(48 - 1); // 00:00 is under 35 minutes after 23:40
  });
  test('nothing is offered 7 days or more ahead', () => {
    expect(timeSlots(8, NOW)).toEqual([]);
    const last = timeSlots(7, NOW).pop(); // the 7th day is only partly open: up to this time of day
    expect(last - NOW).toBeLessThan(7 * 24 * 60 * MIN);
  });
  test('labels read as people say them', () => {
    expect(dayLabel(0, NOW)).toBe('Today');
    expect(dayLabel(1, NOW)).toBe('Tomorrow');
    expect(whenLabel(new Date(2026, 0, 5, 19, 0).getTime(), NOW)).toMatch(/^Today, 7:00\s?pm$/i);
    expect(whenLabel(new Date(2026, 0, 6, 6, 30).getTime(), NOW)).toMatch(/^Tomorrow, 6:30\s?am$/i);
  });
});
