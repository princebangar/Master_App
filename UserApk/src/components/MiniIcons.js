import React from 'react';
import { View, Text } from 'react-native';

/**
 * The small icons on the Food / Dailyneeds cards, drawn with plain Views and Text instead of react-native-svg. A Home page holds 200+ of
 * these, and every SVG icon costs several milliseconds to draw on the main thread (the cause of the ~250 ms stall when a tab opens).
 * Same props as the lucide icons they stand in for: { size, color, fill, strokeWidth, style }.
 */
const box = (size, style) => [{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }, style];

export function Plus({ size = 16, color = '#000', strokeWidth = 2, style }) {
  const t = Math.max(1.5, Math.min(strokeWidth, size / 4));
  const len = Math.round(size * 0.78);
  return (
    <View style={box(size, style)}>
      <View style={{ position: 'absolute', width: len, height: t, borderRadius: t / 2, backgroundColor: color }} />
      <View style={{ position: 'absolute', width: t, height: len, borderRadius: t / 2, backgroundColor: color }} />
    </View>
  );
}

export function Minus({ size = 16, color = '#000', strokeWidth = 2, style }) {
  const t = Math.max(1.5, Math.min(strokeWidth, size / 4));
  return (
    <View style={box(size, style)}>
      <View style={{ width: Math.round(size * 0.78), height: t, borderRadius: t / 2, backgroundColor: color }} />
    </View>
  );
}

export function Star({ size = 12, color = '#000', style }) {
  return (
    <View style={box(size, style)}>
      <Text allowFontScaling={false} style={{ color, fontSize: size * 1.15, lineHeight: size * 1.2, includeFontPadding: false }}>{'★'}</Text>
    </View>
  );
}

export function Clock({ size = 12, color = '#000', style }) {
  const t = Math.max(1.2, size / 10);
  return (
    <View style={[{ width: size, height: size, borderRadius: size / 2, borderWidth: t, borderColor: color, alignItems: 'center' }, style]}>
      <View style={{ position: 'absolute', top: size * 0.14, width: t, height: size * 0.32, backgroundColor: color }} />
      <View style={{ position: 'absolute', top: size * 0.4, left: size * 0.4, width: size * 0.26, height: t, backgroundColor: color }} />
    </View>
  );
}

/** A location mark: a ring with a dot. */
export function Pin({ size = 12, color = '#000', style }) {
  const t = Math.max(1.5, size / 8);
  return (
    <View style={[{ width: size, height: size, borderRadius: size / 2, borderWidth: t, borderColor: color, alignItems: 'center', justifyContent: 'center' }, style]}>
      <View style={{ width: size * 0.28, height: size * 0.28, borderRadius: size * 0.14, backgroundColor: color }} />
    </View>
  );
}

/** A shop front: a small awning over a body. */
export function Store({ size = 12, color = '#000', style }) {
  const t = Math.max(1.3, size / 9);
  return (
    <View style={[{ width: size, height: size, justifyContent: 'flex-end', alignItems: 'center' }, style]}>
      <View style={{ width: size * 0.92, height: size * 0.3, borderTopLeftRadius: size * 0.18, borderTopRightRadius: size * 0.18, backgroundColor: color, marginBottom: t }} />
      <View style={{ width: size * 0.78, height: size * 0.5, borderWidth: t, borderTopWidth: 0, borderColor: color }} />
    </View>
  );
}
