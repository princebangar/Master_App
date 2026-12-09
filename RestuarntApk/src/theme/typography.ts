/**
 * Single source of truth for text in the Restaurant Partner app.
 * Screens take sizes, weights and line heights from here; no ad-hoc numbers.
 * Font scaling from Android system settings is ignored (see AppText), so these
 * values are exactly what the user sees on every device.
 */
import { Platform, TextStyle } from 'react-native';

/** System font (Roboto on Android), fixed for the whole app. No external font download. */
export const fontFamily = Platform.select({ android: 'sans-serif', default: undefined });

/** Font sizes in sp/dp (scaling is locked, so they are equal). */
export const fs = {
  title: 20, // screen title
  amount: 18, // important amounts
  section: 16, // section heading
  cardTitle: 14, // card heading
  body: 13, // normal body and button text
  secondary: 12, // secondary text
  label: 11, // labels, bottom navigation
  meta: 10, // small metadata
} as const;

export const fw = {
  regular: '400',
  medium: '500',
  semibold: '600',
  bold: '700',
} as const;

/** Line heights matched to each size so text never clips or collides. */
export const lh = {
  title: 26,
  amount: 24,
  section: 22,
  cardTitle: 20,
  body: 18,
  secondary: 17,
  label: 15,
  meta: 14,
} as const;

export const ls = {
  none: 0,
  tight: -0.2, // large headings
  label: 0.3, // short uppercase labels only
} as const;

type Variant = Pick<TextStyle, 'fontSize' | 'lineHeight' | 'fontWeight' | 'letterSpacing'>;

const v = (
  size: keyof typeof fs,
  weight: keyof typeof fw,
  spacing: number = ls.none,
): Variant => ({
  fontSize: fs[size],
  lineHeight: lh[size],
  fontWeight: fw[weight],
  letterSpacing: spacing,
});

/** Text variants used by `<AppText variant="...">`. */
export const typography = {
  // headings
  screenTitle: v('title', 'semibold', ls.tight),
  sectionHeading: v('section', 'semibold'),
  cardHeading: v('cardTitle', 'semibold'),
  // body
  body: v('body', 'regular'),
  bodyMedium: v('body', 'medium'),
  // caption
  secondary: v('secondary', 'regular'),
  caption: v('secondary', 'medium'),
  // labels
  label: v('label', 'medium'),
  labelCaps: v('label', 'semibold', ls.label),
  meta: v('meta', 'regular'),
  // button / navigation
  button: v('body', 'semibold'),
  nav: v('label', 'medium'),
  // numbers
  amount: v('amount', 'bold'),
} as const;

export type TextVariant = keyof typeof typography;

/**
 * Follows the phone's "Font size" setting (people who need bigger text get it), but caps it at 1.3x so cards, chips and
 * buttons keep their shape. Was a full lock (1x) until 30 Nov.
 */
export const MAX_FONT_SCALE = 1.3;
export const textLock = {
  allowFontScaling: true,
  maxFontSizeMultiplier: MAX_FONT_SCALE,
} as const;
