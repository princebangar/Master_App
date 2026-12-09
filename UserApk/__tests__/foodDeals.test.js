import { bestDeals, budgetPicks, percentOff } from '../src/components/FoodDeals';

const dish = (id, price, mrp, extra = {}) => ({ id, name: id, price, mrp, available: true, ...extra });

describe('Best deals', () => {
  test('percent off is rounded, and 0 when there is no discount', () => {
    expect(percentOff(dish('a', 48, 60))).toBe(20);
    expect(percentOff(dish('b', 50, 0))).toBe(0);
    expect(percentOff(dish('c', 60, 60))).toBe(0);
  });

  test('biggest discount first; ties go to the cheaper dish; undiscounted ones are left out', () => {
    const out = bestDeals([dish('low', 90, 100), dish('big', 50, 100), dish('none', 40, 0), dish('tie2', 80, 100), dish('tie1', 40, 50)]);
    expect(out.map(d => d.id)).toEqual(['big', 'tie1', 'tie2', 'low']);
  });

  test('a dish that cannot be ordered now (unavailable, or its restaurant closed) is never a deal', () => {
    const out = bestDeals([dish('off', 10, 100, { available: false }), dish('closed', 10, 100, { storeOpen: false }), dish('ok', 50, 100)]);
    expect(out.map(d => d.id)).toEqual(['ok']);
  });

  test('at most `limit` deals; empty or missing input is an empty list', () => {
    const many = Array.from({ length: 20 }, (_, i) => dish(`d${i}`, 50 + i, 100));
    expect(bestDeals(many, 5)).toHaveLength(5);
    expect(bestDeals([])).toEqual([]);
    expect(bestDeals(undefined)).toEqual([]);
  });
});

describe('Pocket friendly', () => {
  test('dishes up to the budget, cheapest first; the budget itself is included', () => {
    const out = budgetPicks([dish('a', 120, 0), dish('b', 99, 0), dish('c', 150, 0), dish('d', 60, 0)], 120);
    expect(out.map(d => d.id)).toEqual(['d', 'b', 'a']);
  });

  test('a dish with sizes counts at its first size, not its base price', () => {
    const sized = dish('sized', 300, 0, { variants: [{ id: 'v1', name: 'Small', price: 90 }, { id: 'v2', name: 'Large', price: 200 }] });
    expect(budgetPicks([sized], 99).map(d => d.id)).toEqual(['sized']);
    expect(budgetPicks([dish('x', 90, 0, { variants: [{ id: 'v', name: 'L', price: 250 }] })], 99)).toEqual([]);
  });

  test('not orderable and free (price 0) dishes are left out; nothing cheap is an empty list', () => {
    expect(budgetPicks([dish('n', 50, 0, { available: false }), dish('z', 0, 0), dish('c', 500, 0)], 199)).toEqual([]);
  });
});
