import { locationAge, takenAt } from '../src/utils/locationAge';

describe('location age', () => {
  const now = 1_000_000_000;
  it('says live, then how long ago, then warns', () => {
    expect(locationAge(now - 5_000, now)).toEqual({ text: 'Live location', old: false });
    expect(locationAge(now - 40_000, now)).toEqual({ text: 'Location updated 40 sec ago', old: false });
    expect(locationAge(now - 240_000, now)).toEqual({ text: 'Location not updated for 4 min. Last known place shown.', old: true });
  });
  it('says nothing when the time is unknown', () => {
    expect(locationAge(null, now).text).toBe('');
    expect(takenAt(null, now)).toBeNull();
    expect(takenAt(undefined, now)).toBeNull();
    expect(takenAt(30, now)).toBe(now - 30_000);
  });
});
