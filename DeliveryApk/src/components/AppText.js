import React from 'react';
import { Text } from 'react-native';
import { useTheme, type } from '../theme';

/** Themed text. `variant` is a key of the type scale; `color` is a palette key ('text' | 'textSecondary' | 'textMuted' | 'primary' | ...) or a raw colour. */
export default function AppText({ variant = 'body', color = 'text', style, children, ...rest }) {
  const { colors } = useTheme();
  return (
    <Text {...rest} allowFontScaling={false} maxFontSizeMultiplier={1} style={[type[variant], { color: colors[color] || color }, style]}>
      {children}
    </Text>
  );
}
