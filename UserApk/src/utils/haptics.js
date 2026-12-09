import { Vibration } from 'react-native';

/**
 * Haptics through the built-in Vibration API (DESIGN.md §9).
 * light: add to cart, stepper, toggles, pull-to-refresh. success: order or ride placed.
 * error: payment failed. tab: the bottom bar and the four Home modules (Food / Rides / Dailyneeds / Services), a firm tick the customer
 * can clearly feel (the owner asked for it on 28 Nov; 12 ms was too faint on the test phone). Otherwise not on ordinary taps.
 */
const PATTERNS = { light: 12, tab: 50, success: [0, 18, 70, 28], error: [0, 40, 60, 40] };

export function haptic(kind = 'light') {
  try {
    Vibration.vibrate(PATTERNS[kind] ?? PATTERNS.light);
  } catch (_) {}
}
