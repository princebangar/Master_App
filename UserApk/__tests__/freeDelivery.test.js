import { freeDeliveryProgress, cartSavings } from '../src/hooks/useFreeDelivery';

describe('free delivery progress (only from the admin rule)', () => {
  test('no rule = nothing to show', () => {
    expect(freeDeliveryProgress(null, 250)).toBeNull();
  });
  test('says how much is left, then that it is reached', () => {
    const rule = { minOrderAmount: 300 };
    expect(freeDeliveryProgress(rule, 250)).toMatchObject({ left: 50, reached: false });
    expect(freeDeliveryProgress(rule, 300)).toMatchObject({ left: 0, reached: true, pct: 1 });
    expect(freeDeliveryProgress(rule, 999).pct).toBe(1);
  });
});

describe('cart savings (real list price above the charged price only)', () => {
  test('counts plain lines with an mrp above the price', () => {
    expect(cartSavings([{ price: 68, mrp: 80, qty: 2 }, { price: 45, qty: 1 }])).toBe(24);
  });
  test('ignores lines with sizes or add-ons, and no mrp', () => {
    expect(cartSavings([{ price: 100, mrp: 150, qty: 1, variantId: 'v1' }, { price: 100, mrp: 150, qty: 1, addonIds: ['a'] }, { price: 50, mrp: 50, qty: 3 }])).toBe(0);
  });
});
