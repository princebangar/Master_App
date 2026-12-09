import { useSafeAreaInsets } from 'react-native-safe-area-context';

/** Height of the floating tab bar (RootNavigator). */
export const TAB_BAR_H = 64;

/** Gap between the floating tab bar and the system navigation area (gesture bar or buttons). */
export const TAB_BAR_GAP = 16;
/** Room kept for the system area even when it reports 0 (full-screen gestures on MIUI and others). */
const MIN_SYSTEM_INSET = 16;

/** Distance from the screen bottom to the bottom edge of the floating tab bar. */
export const tabBarBottom = bottomInset => Math.max(bottomInset, MIN_SYSTEM_INSET) + TAB_BAR_GAP;

/**
 * Bottom spacing that respects the system navigation bar (the app draws edge to edge).
 * - `inset`: the system bar height, for screens without the tab bar.
 * - `tabTop`: distance from the screen bottom to the top of the floating tab bar.
 */
export function useBottomSpace() {
  const { bottom } = useSafeAreaInsets();
  return { inset: bottom, tabTop: tabBarBottom(bottom) + TAB_BAR_H };
}
