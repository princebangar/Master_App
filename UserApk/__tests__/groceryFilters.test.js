import { applyGroceryFilters, NO_FILTERS, filtersOn } from '../src/components/GroceryFilters';

const P = (id, price, mrp = 0, variants = []) => ({ id, price, mrp, variants });
const list = [P('a', 40, 50), P('b', 99), P('c', 150, 160), P('d', 300), P('e', 60, 0, [{ price: 80 }])];

describe('grocery filters', () => {
  test('no chips on: the list is untouched, and filtersOn says so', () => {
    expect(applyGroceryFilters(list, NO_FILTERS)).toBe(list);
    expect(filtersOn(NO_FILTERS)).toBe(false);
  });
  test('price ranges use what the customer pays; a product with sizes counts at its first size', () => {
    const ids = band => applyGroceryFilters(list, { ...NO_FILTERS, band }).map(p => p.id);
    expect(ids('u50')).toEqual(['a']);
    expect(ids('u100')).toEqual(['b', 'e']); // e: first size is 80
    expect(ids('u250')).toEqual(['c']);
    expect(ids('o250')).toEqual(['d']);
  });
  test('a minimum discount keeps products priced that far below their list price', () => {
    expect(applyGroceryFilters(list, { ...NO_FILTERS, minOff: 1 }).map(p => p.id)).toEqual(['a', 'c']); // any discount
    expect(applyGroceryFilters(list, { ...NO_FILTERS, minOff: 10 }).map(p => p.id)).toEqual(['a']); // a is 20% off, c only about 6%
  });
  test('sorting low to high and high to low, without changing the original list', () => {
    const before = list.map(p => p.id).join();
    expect(applyGroceryFilters(list, { ...NO_FILTERS, sort: 'low' }).map(p => p.id)).toEqual(['a', 'e', 'b', 'c', 'd']);
    expect(applyGroceryFilters(list, { ...NO_FILTERS, sort: 'high' }).map(p => p.id)).toEqual(['d', 'c', 'b', 'e', 'a']);
    expect(list.map(p => p.id).join()).toBe(before);
  });
  test('chips combine: a discount in a range, sorted', () => {
    expect(applyGroceryFilters(list, { ...NO_FILTERS, sort: 'high', band: 'u250', minOff: 1 }).map(p => p.id)).toEqual(['c']);
  });
});
