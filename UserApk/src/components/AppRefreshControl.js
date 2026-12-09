import React, { useEffect, useRef } from 'react';
import { ActivityIndicator, Platform, RefreshControl, View } from 'react-native';
import Animated, { FadeIn, FadeOut } from 'react-native-reanimated';
import { useTheme, shadow } from '../theme';

// Far above the screen: the native Android spinner still handles the pull, but is never seen (TopRefreshSpinner shows instead).
const OFFSCREEN = -1000;
const DISC = 40;

/**
 * The pull-to-refresh of the whole app: one look everywhere. A neutral spinner (dark on a white disc, light on a dark one) that suits every
 * service, so it never clashes with Food red, Rides yellow or Dailyneeds green. Use this instead of a bare RefreshControl.
 *
 * A ScrollView clones its `refreshControl` and hands it the scroll content as `children` (and a `style`), so both must be passed on,
 * or the list would render empty.
 *
 * `hideSpinner`: for a list that sits under an overlay header (Home). The native spinner would come out from under the header, so it is
 * moved off screen and the screen shows a TopRefreshSpinner above its header instead, fed by `onRefreshingChange`.
 */
export default function AppRefreshControl({ refreshing, onRefresh, progressViewOffset, hideSpinner, onRefreshingChange, children, ...rest }) {
  const { colors } = useTheme();
  const notify = useRef(onRefreshingChange);
  notify.current = onRefreshingChange;
  useEffect(() => {
    notify.current?.(!!refreshing);
  }, [refreshing]);
  useEffect(() => () => notify.current?.(false), []);

  const hidden = hideSpinner && Platform.OS === 'android';
  return (
    <RefreshControl
      {...rest}
      refreshing={refreshing}
      onRefresh={onRefresh}
      colors={[colors.text]}
      tintColor={hideSpinner ? 'transparent' : colors.text}
      progressBackgroundColor={colors.surface}
      progressViewOffset={hidden ? OFFSCREEN : progressViewOffset}
    >
      {children}
    </RefreshControl>
  );
}

/** The same spinner disc, drawn by the screen above its header (see `hideSpinner`). `top` is the y of the disc. */
export function TopRefreshSpinner({ visible, top }) {
  const { colors } = useTheme();
  return (
    <View pointerEvents="none" style={{ position: 'absolute', top, left: 0, right: 0, alignItems: 'center', zIndex: 30, elevation: 30 }}>
      {visible ? <Animated.View
        entering={FadeIn.duration(150)}
        exiting={FadeOut.duration(150)}
        accessibilityRole="progressbar"
        accessibilityLabel="Refreshing"
        style={{ width: DISC, height: DISC, borderRadius: DISC / 2, backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center', ...shadow }}
      >
        <ActivityIndicator size="small" color={colors.text} />
      </Animated.View> : null}
    </View>
  );
}
