import { applyRestaurantFilters, minutesOf } from '../src/components/RestaurantFilters';

const R = (id, o) => ({ id, rating: '4.2', time: '30-40 mins', veg: false, offer: '', open: true, distanceKm: 1, ...o });
const list = [
  R('a', { rating: '4.6', time: '25-35 mins', distanceKm: 2.5 }),
  R('b', { rating: '3.8', time: '20-30 mins', veg: true, offer: '20% OFF', distanceKm: 0.5 }),
  R('c', { rating: null, time: '', open: false, distanceKm: null }),
  R('d', { rating: '4.0', time: '45 mins', offer: 'Free dish', distanceKm: 1.2 }),
];
const ids = f => applyRestaurantFilters(list, new Set(f)).map(r => r.id);

describe('restaurant filters', () => {
  test('no chip on: the list is untouched', () => {
    expect(applyRestaurantFilters(list, new Set())).toBe(list);
    expect(applyRestaurantFilters(list, undefined)).toBe(list);
  });
  test('delivery minutes are the first number of the time; none is NaN', () => {
    expect(minutesOf('30-40 mins')).toBe(30);
    expect(minutesOf('25 mins')).toBe(25);
    expect(minutesOf('')).toBeNaN();
  });
  test('each chip narrows the list', () => {
    expect(ids(['rating'])).toEqual(['a', 'd']);          // 4.0 and above; unrated is out
    expect(ids(['fast'])).toEqual(['a', 'b']);            // first number <= 30; no time is out
    expect(ids(['veg'])).toEqual(['b']);
    expect(ids(['offer'])).toEqual(['b', 'd']);
    expect(ids(['open'])).toEqual(['a', 'b', 'd']);
  });
  test('chips combine (all must hold)', () => {
    expect(ids(['rating', 'offer'])).toEqual(['d']);
    expect(ids(['veg', 'rating'])).toEqual([]);
  });
  test('Nearest sorts by distance, unknown distance last, and still respects the other chips', () => {
    expect(ids(['near'])).toEqual(['b', 'd', 'a', 'c']);
    expect(ids(['near', 'open'])).toEqual(['b', 'd', 'a']);
  });
});
