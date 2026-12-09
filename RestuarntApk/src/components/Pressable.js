import React from 'react';
import { Pressable as RNPressable } from 'react-native';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withTiming,
} from 'react-native-reanimated';
const AP = Animated.createAnimatedComponent(RNPressable);
/**
 * Pressable with scale-down feedback. Defaults to the "button" role and
 * reports its disabled state to screen readers.
 */
export default function Press({
  style,
  children,
  disabled,
  accessibilityRole = 'button',
  ...rest
}) {
  const s = useSharedValue(1);
  const a = useAnimatedStyle(() => ({ transform: [{ scale: s.value }] }));
  return (
    <AP
      accessibilityRole={accessibilityRole}
      accessibilityState={{ disabled: !!disabled }}
      {...rest}
      disabled={disabled}
      onPressIn={e => {
        s.value = withTiming(0.96, { duration: 90 });
        rest.onPressIn?.(e);
      }}
      onPressOut={e => {
        s.value = withTiming(1, { duration: 120 });
        rest.onPressOut?.(e);
      }}
      style={[style, a]}
    >
      {children}
    </AP>
  );
}
