import React, { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, {
  Easing,
  cancelAnimation,
  interpolate,
  makeMutable,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import LinearGradient from 'react-native-linear-gradient';
import { radius as R, useTheme } from '../theme';

/**
 * Loading placeholders: grey shapes in the size of the real card, text line or avatar, with a soft light sweeping across.
 * Every shape on screen shares one clock (one animation, run on the UI thread), so the sweep moves together and
 * stops by itself when the last placeholder leaves the screen.
 */
const progress = makeMutable(0);
let users = 0;
const retain = () => {
  if (users++ === 0) {
    progress.value = 0;
    progress.value = withRepeat(withTiming(1, { duration: 1300, easing: Easing.inOut(Easing.ease) }), -1, false);
  }
};
const release = () => {
  if (--users === 0) cancelAnimation(progress);
};

/** One grey shape. `width` / `height` / `radius` follow the real element it stands in for. */
export function Skeleton({ width = '100%', height = 14, radius = 8, style }) {
  const { isDark } = useTheme();
  const w = useSharedValue(0);
  useEffect(() => {
    retain();
    return release;
  }, []);
  const sweep = useAnimatedStyle(() => ({
    transform: [{ translateX: interpolate(progress.value, [0, 1], [-w.value, w.value]) }],
  }));
  const base = isDark ? 'rgba(255,255,255,0.07)' : 'rgba(15,23,42,0.07)';
  const light = isDark ? 'rgba(255,255,255,0.11)' : 'rgba(255,255,255,0.8)';
  return (
    <View
      onLayout={e => { w.value = e.nativeEvent.layout.width; }}
      style={[{ width, height, borderRadius: radius, backgroundColor: base, overflow: 'hidden' }, style]}
    >
      <Animated.View style={[StyleSheet.absoluteFill, sweep]}>
        <LinearGradient colors={['transparent', light, 'transparent']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={StyleSheet.absoluteFill} />
      </Animated.View>
    </View>
  );
}

export const SkeletonCircle = ({ size = 40, style }) => <Skeleton width={size} height={size} radius={size / 2} style={style} />;

/** `lines` text lines, the last one shorter, like a paragraph that ends mid-line. */
export function SkeletonLines({ lines = 2, height = 12, gap = 8, lastWidth = '60%', style }) {
  return (
    <View style={[{ gap }, style]}>
      {Array.from({ length: lines }).map((_, i) => (
        <Skeleton key={i} height={height} width={i === lines - 1 && lines > 1 ? lastWidth : '100%'} />
      ))}
    </View>
  );
}

/** The same white (or dark) card the screens use, so the page keeps its shape while it loads. */
export function SkeletonCard({ children, style, padding = 16 }) {
  const { colors } = useTheme();
  return (
    <View style={[{ backgroundColor: colors.cardBg, borderColor: colors.cardBorder, borderWidth: 1, borderRadius: R.lg, padding }, style]}>
      {children}
    </View>
  );
}

/** Wraps a whole placeholder screen: one "loading" announcement for screen readers instead of a dozen empty shapes. */
export function SkeletonScreen({ children, style, label = 'Loading' }) {
  return (
    <View style={style} accessible accessibilityRole="progressbar" accessibilityLabel={label} importantForAccessibility="yes">
      {children}
    </View>
  );
}
