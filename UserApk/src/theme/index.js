export * from './ThemeContext';
import { userLightPalette, USER_ACCENT_PRESETS } from './ThemeContext';

export const colors = {
  ...userLightPalette,
  primary: USER_ACCENT_PRESETS[0].color,
  primaryDark: USER_ACCENT_PRESETS[0].dark,
  primaryLight: USER_ACCENT_PRESETS[0].light,
  primaryGradient: USER_ACCENT_PRESETS[0].gradient,
  primaryGlow: 'rgba(255, 107, 0, 0.25)',
  orange: USER_ACCENT_PRESETS[0].color,
};

/** The shadow for cards; dark mode keeps it (it is only visible on light surfaces). */

export const radius = {
  xs: 6,
  sm: 10,
  md: 16,
  lg: 22,
  xl: 28,
  pill: 999,
};

export const shadow = {
  shadowColor: '#111827',
  shadowOpacity: 0.06,
  shadowRadius: 10,
  shadowOffset: { width: 0, height: 4 },
  elevation: 3,
};

export const shadowPrimary = {
  shadowColor: '#FF6B00',
  shadowOpacity: 0.35,
  shadowRadius: 12,
  shadowOffset: { width: 0, height: 6 },
  elevation: 5,
};
