import { unitPrice } from '../src/utils/pricing';

describe('unit price for packed products', () => {
  test('weight goes per 100 g, volume per 100 ml, count per piece', () => {
    expect(unitPrice(62, '500 g')).toBe('₹12.4 / 100 g');
    expect(unitPrice(262, '5 kg')).toBe('₹5.2 / 100 g');
    expect(unitPrice(148, '1 L')).toBe('₹14.8 / 100 ml');
    expect(unitPrice(28, '500 ml')).toBe('₹5.6 / 100 ml');
    expect(unitPrice(42, '6 pcs')).toBe('₹7 / pc');
  });
  test('no label, an unknown unit, or no price: nothing is shown', () => {
    expect(unitPrice(50, '')).toBe('');
    expect(unitPrice(50, 'pack of assorted')).toBe('');
    expect(unitPrice(0, '500 g')).toBe('');
    expect(unitPrice(50, '0 g')).toBe('');
  });
});
