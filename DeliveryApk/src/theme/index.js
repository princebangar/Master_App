import { useMemo } from 'react';
import { StyleSheet } from 'react-native';
import { useTheme } from '../context/ThemeContext';

export * from '../context/ThemeContext';

/** 4/8 grid. Use these, never raw numbers, in screens. */
export const space = { xxs: 2, xs: 4, sm: 8, md: 12, lg: 16, xl: 20, xxl: 24, x3: 32, x4: 40, x5: 56 };
export const radius = { xs: 6, sm: 10, md: 14, lg: 20, xl: 28, pill: 999 };
/** One type scale (size / line height). Weights are strings RN understands. */
// Same sizes as the partner app (RestuarntApk theme/typography.ts): 20 title, 18 amount, 16 section, 14 card title, 13 body, 12 secondary,
// 11 label, 10 meta. Weights stop at 700, as there. Font scaling from the phone's settings is locked (see AppText), so these are what the rider sees.
export const type = {
  display: { fontSize: 30, lineHeight: 36, fontWeight: '700', letterSpacing: -0.3 }, // the big number (today's earnings)
  h1: { fontSize: 20, lineHeight: 26, fontWeight: '600', letterSpacing: -0.2 }, // screen title
  h2: { fontSize: 18, lineHeight: 24, fontWeight: '600' }, // header title, amounts
  h3: { fontSize: 16, lineHeight: 22, fontWeight: '600' }, // section heading
  body: { fontSize: 13, lineHeight: 18, fontWeight: '400' },
  bodyStrong: { fontSize: 14, lineHeight: 20, fontWeight: '600' }, // card / row title
  small: { fontSize: 12, lineHeight: 17, fontWeight: '400' },
  smallStrong: { fontSize: 12, lineHeight: 17, fontWeight: '600' },
  caption: { fontSize: 11, lineHeight: 15, fontWeight: '600', letterSpacing: 0.3 },
};
export const shadows = {
  card: { shadowColor: '#0B1220', shadowOpacity: 0.06, shadowRadius: 12, shadowOffset: { width: 0, height: 4 }, elevation: 3 },
  float: { shadowColor: '#0B1220', shadowOpacity: 0.16, shadowRadius: 20, shadowOffset: { width: 0, height: 10 }, elevation: 10 },
};
export const TOUCH = 48; // minimum tap target

/** Colour of a business: both follow the admin brand colour (see ThemeContext); the badge label tells them apart. */
export const verticalColor = (colors, v) => (v === 'qc' ? { fg: colors.qc, bg: colors.qcLight } : v === 'taxi' || v === 'parcel' ? { fg: colors.info, bg: colors.infoLight } : { fg: colors.food, bg: colors.foodLight });

/** Styles that follow the light/dark palette: `const styles = useThemedStyles(make)` where `make = (colors, isDark) => ({ ... })`. */
export const useThemedStyles = make => {
  const { colors, isDark } = useTheme();
  return useMemo(() => StyleSheet.create(make(colors, isDark)), [colors, isDark]); // eslint-disable-line react-hooks/exhaustive-deps
};
