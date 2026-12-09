import { userLightPalette, userDarkPalette } from '../src/theme/ThemeContext';

const rgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255).map(c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
const lum = h => {
  const [r, g, b] = rgb(h);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};

describe('service colours meet 4.5:1', () => {
  for (const [mode, p] of [['light', userLightPalette], ['dark', userDarkPalette]]) {
    for (const [name, v] of Object.entries(p.verticals)) {
      test(`${mode} ${name}: text on the fill`, () => {
        expect(ratio(v.color, v.onColor)).toBeGreaterThanOrEqual(4.5);
      });
      test(`${mode} ${name}: ink on the page`, () => {
        expect(ratio(v.ink, p.bg)).toBeGreaterThanOrEqual(4.5);
        expect(ratio(v.ink, p.surface)).toBeGreaterThanOrEqual(4.5);
      });
    }
  }
  test('yellow carries dark text, never white', () => {
    expect(ratio(userLightPalette.verticals.taxi.color, '#FFFFFF')).toBeLessThan(4.5);
    expect(userLightPalette.verticals.taxi.onColor).toBe('#111827');
  });
});
