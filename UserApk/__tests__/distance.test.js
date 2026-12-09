import { formatDistance } from '../src/utils/distance';

describe('formatDistance: a distance people can read', () => {
  test('under a kilometre is metres, never "0 km"', () => {
    expect(formatDistance(0)).toBe('Under 50 m');
    expect(formatDistance(0.04)).toBe('Under 50 m');
    expect(formatDistance(0.3)).toBe('300 m');
    expect(formatDistance(0.35)).toBe('350 m');
    expect(formatDistance(0.987)).toBe('990 m');
  });
  test('a kilometre or more is km to one decimal', () => {
    expect(formatDistance(1)).toBe('1 km');
    expect(formatDistance(1.44)).toBe('1.4 km');
    expect(formatDistance(12.06)).toBe('12.1 km');
  });
  test('what cannot be measured shows nothing', () => {
    for (const v of [null, undefined, NaN, -1, 'abc']) expect(formatDistance(v)).toBe('');
  });
});
