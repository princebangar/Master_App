import React from 'react';
import { View } from 'react-native';
import { radius, shadows, space, useTheme } from '../theme';

/** A raised surface. `flat` drops the shadow for a bordered card; `tone` tints it ('success' | 'warning' | 'danger' | 'info'). */
export default function Card({ children, style, flat, tone, padded = true }) {
  const { colors } = useTheme();
  const toned = tone ? { backgroundColor: colors[`${tone}Light`], borderColor: 'transparent' } : null;
  return (
    <View style={[{ backgroundColor: colors.cardBg, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.cardBorder, padding: padded ? space.lg : 0 }, !flat && shadows.card, toned, style]}>
      {children}
    </View>
  );
}
