import React, { createContext, useContext, useRef } from 'react';
import { useWindowDimensions } from 'react-native';
import Animated, { useAnimatedStyle } from 'react-native-reanimated';
import { DeferredTheme } from '../theme';

const PageActive = createContext(true);
/** Is the page this component sits in the open one? (always true outside a KeepAlive.) Animations that run on a timer should stop when it is false. */
export const usePageActive = () => useContext(PageActive);

/**
 * One tab's page on the Home screen. Once it has been drawn it STAYS mounted: leaving the tab only hides it (display none), coming back
 * only shows it, so switching tabs does not rebuild the page. While it is hidden and its data is in (`ready`), it is frozen (the same
 * element is handed back to React), so typing or scrolling in another tab does not re-render a hidden page.
 *  active   this tab is the open one
 *  mounted  draw it (the open tab, or a tab warmed up in the background)
 *  ready    its data has arrived: it may be frozen while hidden
 *  style    wrapper layout (e.g. StyleSheet.absoluteFill for independent per-tab scroll containers)
 *  slotKey  this page's key, and keySV the shared value holding the open page's key: the page is moved in and out of view on the UI
 *           thread from the shared value, in the same frame as the tap, with no React commit and no zIndex / transform prop change
 *           (those made Android re-record every view in the page: 50-100 ms per switch on the test phone).
 */
export default function KeepAlive({ active, mounted, ready, style, children, slotKey, keySV }) {
  const last = useRef(null);
  const seen = useRef(false);
  const { width } = useWindowDimensions();
  const slide = useAnimatedStyle(
    () => ({ transform: [{ translateX: !keySV || keySV.value === slotKey ? 0 : width * 3 }] }),
    [keySV, slotKey, width],
  );
  if (active) seen.current = true;
  if (!active && !mounted && !seen.current) return null;
  if (active || !ready || last.current === null) last.current = children;
  return (
    <PageActive.Provider value={!!active}>
      <Animated.View
        style={[style, slide]}
        pointerEvents={active ? 'box-none' : 'none'}
        accessibilityElementsHidden={!active}
        importantForAccessibility={active ? 'auto' : 'no-hide-descendants'}
      >
        <DeferredTheme active={!!active}>{last.current}</DeferredTheme>
      </Animated.View>
    </PageActive.Provider>
  );
}
