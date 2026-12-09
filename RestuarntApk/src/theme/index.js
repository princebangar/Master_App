export * from '../context/ThemeContext';
import { darkPalette, ACCENT_PRESETS } from '../context/ThemeContext';

export const colors = {
  ...darkPalette,
  primary: ACCENT_PRESETS[0].color,
  primaryDark: ACCENT_PRESETS[0].dark,
  primaryLight: ACCENT_PRESETS[0].light,
  primaryGlow: 'rgba(255, 107, 0, 0.25)',
};

export const radius = {
  xs: 6,
  sm: 10,
  md: 14,
  lg: 20,
  xl: 28,
  pill: 999,
};

export const shadow = {
  shadowColor: '#000000',
  shadowOpacity: 0.35,
  shadowRadius: 10,
  shadowOffset: { width: 0, height: 4 },
  elevation: 5,
};
