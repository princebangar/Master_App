import React from 'react';
import { Text as RNText, TextInput as RNTextInput, StyleSheet } from 'react-native';
import { typography, textLock, fontFamily } from '../theme/typography';

/**
 * Variant defaults, then the caller's style on top. If the caller sets its own
 * fontSize without a lineHeight, the variant's lineHeight is dropped so a bigger
 * font is never clipped by a smaller inherited line height.
 */
function withDefaults(base, style, keepLineHeight) {
  const own = StyleSheet.flatten(style) || {};
  const def = { fontFamily, ...base };
  // Android picks a face by weight and some phones have no 500 / 600: they fall back to a thin regular. The medium face is always there.
  const w = String(own.fontWeight || def.fontWeight || '');
  if (fontFamily && (w === '500' || w === '600') && !own.fontFamily) { def.fontFamily = 'sans-serif-medium'; def.fontWeight = 'normal'; delete own.fontWeight; }
  if (!keepLineHeight || (own.fontSize != null && own.lineHeight == null)) delete def.lineHeight;
  return [def, own];
}

/**
 * App-wide Text. Fixed font family, font scaling locked, variant-driven defaults.
 * Any style passed in still wins, so existing screens keep their colours/margins.
 */
const AppText = React.forwardRef(function AppText(
  { variant = 'body', style, allowFontScaling, maxFontSizeMultiplier, ...rest },
  ref,
) {
  return <RNText ref={ref} {...rest} {...textLock} style={withDefaults(typography[variant], style, true)} />;
});

/** Same lock for inputs (typed text and placeholder). No default line height: it misaligns inputs. */
export const AppTextInput = React.forwardRef(function AppTextInput(
  { style, allowFontScaling, maxFontSizeMultiplier, ...rest },
  ref,
) {
  return (
    <RNTextInput ref={ref} {...rest} {...textLock} style={withDefaults(typography.body, style, false)} />
  );
});

export default AppText;
