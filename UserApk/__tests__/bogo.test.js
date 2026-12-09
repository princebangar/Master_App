import { bogoSummary, bogoLineNotes } from '../src/utils/bogo';

const paid = { itemId: 'a', quantity: 1, price: 48 };
const free = { itemId: 'a', quantity: 1, price: 0, isBogoFree: true, bogo: { buyQty: 1, getQty: 1 } };

test('names the free unit on the cart line and carries the saving', () => {
  const o = bogoSummary([paid, free], { savings: 48 });
  expect(o.savings).toBe(48);
  expect(bogoLineNotes([{ id: 'x', itemId: 'a', variantId: '' }], o.notes)).toEqual({ x: '1 free (Buy 1 Get 1)' });
});

test('says nothing without an offer', () => {
  expect(bogoSummary([paid], undefined)).toEqual({ savings: 0, notes: {} });
});

test('keeps sizes apart and notes a dish with other add-ons once', () => {
  const o = bogoSummary([{ ...free, variantId: 'large' }], { savings: 90 });
  const items = [
    { id: 'small', itemId: 'a', variantId: 'small' },
    { id: 'l1', itemId: 'a', variantId: 'large' },
    { id: 'l2', itemId: 'a', variantId: 'large' },
  ];
  expect(Object.keys(bogoLineNotes(items, o.notes))).toEqual(['l1']);
});
