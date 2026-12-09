import React, { useEffect } from 'react';
import Animated, { interpolateColor, useAnimatedStyle, useSharedValue, withSequence, withSpring, withTiming } from 'react-native-reanimated';
import Press from './Pressable';

/**
 * A filter chip whose colour fades from idle to chosen (and back) and that pops a little when it gets chosen, so a tap is felt.
 * `style` is the chip's own layout (height, padding, radius ...); the four colours are the two states' background and border.
 */
export default function AnimatedChip({ on, onPress, style, idleBg, idleBorder, onBg, onBorder, children, ...rest }) {
  const k = useSharedValue(on ? 1 : 0);
  const pop = useSharedValue(1);
  useEffect(() => {
    k.value = withTiming(on ? 1 : 0, { duration: 220 });
    if (on) pop.value = withSequence(withTiming(0.92, { duration: 70 }), withSpring(1, { damping: 8, stiffness: 220 }));
  }, [on, k, pop]);
  const anim = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(k.value, [0, 1], [idleBg, onBg]),
    borderColor: interpolateColor(k.value, [0, 1], [idleBorder, onBorder]),
    transform: [{ scale: pop.value }],
  }));
  return (
    <Press onPress={onPress} {...rest}>
      <Animated.View style={[style, anim]}>{children}</Animated.View>
    </Press>
  );
}

/** Wraps anything (a category circle) so it grows with a soft spring the moment `active` turns on. */
export function Pop({ active, children, style }) {
  const sc = useSharedValue(1);
  useEffect(() => {
    if (active) sc.value = withSequence(withTiming(0.88, { duration: 80 }), withSpring(1.08, { damping: 6, stiffness: 200 }), withSpring(1, { damping: 10 }));
  }, [active, sc]);
  const anim = useAnimatedStyle(() => ({ transform: [{ scale: sc.value }] }));
  return <Animated.View style={[style, anim]}>{children}</Animated.View>;
}
