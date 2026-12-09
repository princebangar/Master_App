import React from 'react';
import { View, Text } from 'react-native';
import { HelperText, TextInput as PaperInput } from 'react-native-paper';
import { useTheme } from '../theme';

/** The required star is always this red, whatever the accent colour is. */
export const REQUIRED_RED = '#DC2626';

const withStar = (text, required) => (required && text ? <Text>{text}<Text style={{ color: REQUIRED_RED }}> *</Text></Text> : text);

/**
 * The one text field every form in the app uses: Material outlined, with a floating label (the placeholder shows once it is focused),
 * a red message under it, and optional `left` / `right` affixes. `prefix` is a short text on the left such as "+91".
 * `placeholder` alone (no `label`) becomes the floating label, so every field looks the same.
 */
export default function Field({ label, placeholder, required, error, hint, prefix, left, right, style, containerStyle, multiline, editable, ...rest }) {
  const { colors } = useTheme();
  const text = label || placeholder;
  const hintText = label ? placeholder : undefined;
  return (
    <View style={[{ marginTop: 14 }, containerStyle]}>
      <PaperInput
        mode="outlined"
        label={withStar(text, required)}
        placeholder={hintText}
        placeholderTextColor={colors.muted}
        outlineColor={colors.muted}
        activeOutlineColor={colors.primary}
        textColor={colors.text}
        error={!!error}
        disabled={editable === false}
        multiline={multiline}
        left={left || (prefix ? <PaperInput.Affix text={prefix} textStyle={{ color: colors.text, fontWeight: '600' }} /> : undefined)}
        right={right}
        {...rest}
        allowFontScaling={false}
        accessibilityLabel={rest.accessibilityLabel || text}
        style={[{ backgroundColor: colors.cardBg || colors.surface, fontSize: 15 }, multiline && { minHeight: 96 }, style]}
      />
      {error ? (
        <HelperText type="error" visible padding="none" style={{ marginTop: 4 }} accessibilityLiveRegion="polite">
          {error}
        </HelperText>
      ) : hint ? (
        <HelperText type="info" visible padding="none" style={{ marginTop: 4 }}>
          {hint}
        </HelperText>
      ) : null}
    </View>
  );
}
