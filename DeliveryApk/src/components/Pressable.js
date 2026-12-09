import React from 'react';
import { Pressable as RNPressable } from 'react-native';

/** Every tappable thing: pressed feedback and a generous hit area. `disabled` dims it. */
export default function Pressable({ style, disabled, children, hitSlop = 6, pressedOpacity = 0.72, ...rest }) {
  return (
    <RNPressable
      accessibilityRole="button"
      disabled={disabled}
      hitSlop={hitSlop}
      {...rest}
      style={({ pressed }) => [typeof style === 'function' ? style({ pressed }) : style, pressed && { opacity: pressedOpacity }, disabled && { opacity: 0.45 }]}
    >
      {children}
    </RNPressable>
  );
}
