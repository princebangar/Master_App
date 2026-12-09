import { repriceItems } from '../src/navigation/CartContext';

const line = (o = {}) => ({ id: 'a|', itemId: 'a', variantId: '', qty: 2, price: 60, ...o });

describe('repriceItems: the cart shows what the server charges now', () => {
  test('a changed price replaces the old one', () => {
    const out = repriceItems([line()], [{ itemId: 'a', price: 48, addonsTotal: 0 }]);
    expect(out[0].price).toBe(48);
    expect(out[0].qty).toBe(2);
  });
  test('add-ons are part of the unit price', () => {
    expect(repriceItems([line({ price: 60 })], [{ itemId: 'a', price: 48, addonsTotal: 10 }])[0].price).toBe(58);
  });
  test('the same array comes back when nothing changed (no needless re-render)', () => {
    const items = [line({ price: 48 })];
    expect(repriceItems(items, [{ itemId: 'a', price: 48, addonsTotal: 0 }])).toBe(items);
    expect(repriceItems(items, [])).toBe(items);
    expect(repriceItems(items, undefined)).toBe(items);
  });
  test('sizes match on the variant; a freebie or an unknown line is ignored', () => {
    const items = [line({ variantId: 'm', price: 100 }), line({ id: 'b|', itemId: 'b', price: 5 })];
    const out = repriceItems(items, [
      { itemId: 'a', variantId: 'm', price: 90, addonsTotal: 0 },
      { itemId: 'a', variantId: 'l', price: 1, addonsTotal: 0 },
      { itemId: 'b', price: 0, addonsTotal: 0, isFreebie: true },
    ]);
    expect(out[0].price).toBe(90);
    expect(out[1].price).toBe(5);
  });
});
