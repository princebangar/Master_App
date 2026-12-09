import { greetingFor, mealFor, msUntilNextChange } from '../src/utils/greeting';

// local times: the greeting follows the phone's clock, so the dates are built in local time
const at = (h, m = 0) => new Date(2026, 10, 4, h, m, 0);

describe('greeting by local time', () => {
  test.each([
    [5, 0, 'Good Morning'],
    [11, 59, 'Good Morning'],
    [12, 0, 'Good Afternoon'],
    [16, 59, 'Good Afternoon'],
    [17, 0, 'Good Evening'],
    [20, 59, 'Good Evening'],
    [21, 0, 'Good Night'],
    [23, 30, 'Good Night'],
    [0, 0, 'Good Night'],
    [4, 59, 'Good Night'],
  ])('%i:%i is %s', (h, m, want) => {
    expect(greetingFor(at(h, m))).toBe(want);
  });

  test('the meal follows the hour', () => {
    expect(mealFor(at(8))).toBe('breakfast');
    expect(mealFor(at(13))).toBe('lunch');
    expect(mealFor(at(17))).toBe('snacks');
    expect(mealFor(at(20))).toBe('dinner');
    expect(mealFor(at(2))).toBe('late night');
  });

  test('the next change is the next boundary hour, wrapping past midnight', () => {
    expect(msUntilNextChange(at(11, 30))).toBe(30 * 60 * 1000); // to 12:00
    expect(msUntilNextChange(at(23, 30))).toBe((5 * 60 + 30) * 60 * 1000); // to 05:00 tomorrow
    expect(msUntilNextChange(at(3, 0))).toBe(2 * 60 * 60 * 1000); // to 05:00
  });
});
