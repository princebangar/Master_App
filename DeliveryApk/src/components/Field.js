import React, { useState } from 'react';
import { Text, View } from 'react-native';
import { HelperText, TextInput as PaperInput } from 'react-native-paper';
import { space, useTheme } from '../theme';
import { RULES, ruleMessage } from '../utils/fieldRules';

/** The red required-star. Always this red (light, dark, any accent): it is a warning mark, not part of the theme. */
export const REQUIRED_RED = '#E53935';

const starLabel = (label, required) => (required ? <>{label}<Text style={{ color: REQUIRED_RED }}> *</Text></> : label);

/** `left` / `right` can be a small element (an icon, a spinner); Paper wants an icon source, so it is wrapped. */
const asIcon = (node, Slot) => (node ? <Slot icon={() => node} /> : undefined);

/**
 * Material (outlined) text field with a floating label and a red message under it, the same form field as the partner app.
 * `kind` ('phone' | 'pin' | 'aadhaar' | 'pan' | 'licence' | 'vehicle' | 'account' | 'ifsc' | 'upi' | 'name' | 'email' | 'otp' | 'otp4'
 * | 'int' | 'amount', see utils/fieldRules) sets the keyboard and the length, strips anything else while typing or pasting, and shows
 * why the value is wrong once the rider leaves the field. A form-level `error` always wins. Without `kind`, pass a sanitizer as `format`.
 * `prefix` is fixed text inside the box before the value ("+91", "₹"); `required` adds the red star to the label.
 */
export default function Field({
  label, required, value, onChangeText, format, kind, error, hint, left, right, prefix, multiline, editable = true,
  style, inputStyle, placeholder, onBlur, maxLength, ...rest
}) {
  const { colors } = useTheme();
  const rule = kind ? RULES[kind] : null;
  const [left_, setLeft] = useState(false); // has the rider been in the field and left it?
  const max = maxLength ?? rule?.maxLength;
  const change = t => {
    let v = rule ? rule.sanitize(t) : format ? format(t) : t;
    if (maxLength) v = String(v).slice(0, maxLength);
    onChangeText?.(v);
  };
  const own = rule && left_ && !error ? ruleMessage(kind, value) : '';
  const shown = error || own;
  const extra = rule ? { keyboardType: rest.keyboardType || rule.keyboardType, autoCapitalize: rest.autoCapitalize || rule.autoCapitalize || 'none', autoCorrect: false } : null;
  const text = label || placeholder;
  const hasLabel = Boolean(label);
  return (
    <View style={[{ marginBottom: space.md }, style]}>
      <PaperInput
        mode="outlined"
        label={text ? starLabel(text, required) : undefined}
        placeholder={hasLabel ? placeholder : undefined}
        placeholderTextColor={colors.textMuted}
        outlineColor={colors.border}
        activeOutlineColor={colors.primary}
        textColor={colors.text}
        error={Boolean(shown)}
        disabled={editable === false}
        multiline={multiline}
        numberOfLines={multiline ? 3 : 1}
        left={prefix ? <PaperInput.Affix text={prefix} /> : asIcon(left, PaperInput.Icon)}
        right={asIcon(right, PaperInput.Icon)}
        {...extra}
        {...rest}
        maxLength={max}
        value={value}
        allowFontScaling={false}
        onChangeText={change}
        onBlur={e => { setLeft(true); onBlur?.(e); }}
        accessibilityLabel={rest.accessibilityLabel || (typeof text === 'string' ? text : undefined)}
        style={[{ backgroundColor: colors.cardBg, fontSize: 14 }, inputStyle]}
      />
      {shown ? (
        <HelperText type="error" visible padding="none" style={{ marginTop: space.xs }} accessibilityLiveRegion="polite">{shown}</HelperText>
      ) : hint ? (
        <HelperText type="info" visible padding="none" style={{ marginTop: space.xs, color: colors.textMuted }}>{hint}</HelperText>
      ) : null}
    </View>
  );
}
