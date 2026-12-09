import { formatExact, formatMoney } from '../src/utils/money';

describe('formatMoney: whole rupees on cards', () => {
  test('a whole amount stays as it is', () => {
    expect(formatMoney(60)).toBe('60');
    expect(formatMoney(198.0)).toBe('198');
  });
  test('nothing after the point ever shows, and float noise is gone', () => {
    expect(formatMoney(57.4)).toBe('57');
    expect(formatMoney(93.5)).toBe('94');
    expect(formatMoney(70 - 57.4)).toBe('13');
    expect(formatMoney(12.600000000000001)).toBe('13');
    expect(formatMoney(228.8)).toBe('229');
  });
  test('nothing sensible in means 0', () => {
    expect(formatMoney(undefined)).toBe('0');
    expect(formatMoney('x')).toBe('0');
  });
});

describe('formatExact: what is actually charged', () => {
  test('whole amounts stay whole, others keep their paise', () => {
    expect(formatExact(599)).toBe('599');
    expect(formatExact(119.8)).toBe('119.80');
    expect(formatExact(12.600000000000001)).toBe('12.60');
  });
  test('nothing sensible in means 0', () => {
    expect(formatExact(undefined)).toBe('0');
    expect(formatExact('x')).toBe('0');
  });
});
