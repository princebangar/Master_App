import React, { useRef } from 'react';
import { haptic } from '../utils/haptics';
import { Pressable as RNPressable } from 'react-native';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withTiming,
  withSequence,
  withSpring,
} from 'react-native-reanimated';
const AP = Animated.createAnimatedComponent(RNPressable);
/** Pressable with a subtle scale-down feedback. */
/**
 * `feel`: a light haptic on press and a short lock against a double tap (for cards that open a screen or add something).
 */
export default function Press({ style, children, bounce, feel, ...rest }) {
  const s = useSharedValue(1);
  const last = useRef(0);
  const a = useAnimatedStyle(() => ({ transform: [{ scale: s.value }] }));
  return (
    <AP
      {...rest}
      onPressIn={e => {
        s.value = withTiming(0.96, { duration: 90 });
        rest.onPressIn?.(e);
      }}
      onPressOut={e => {
        s.value = withTiming(1, { duration: 120 });
        rest.onPressOut?.(e);
      }}
      onPress={e => {
        if (feel) {
          const now = Date.now();
          if (now - last.current < 500) return; // a second tap on the same card is the same tap
          last.current = now;
          haptic('light');
        }
        // squash, then spring back with an overshoot
        if (bounce) s.value = withSequence(withTiming(0.78, { duration: 70 }), withSpring(1, { damping: 5, stiffness: 320 }));
        rest.onPress?.(e);
      }}
      style={[style, a]}
    >
      {children}
    </AP>
  );
}
