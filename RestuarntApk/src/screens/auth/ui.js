import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Animated, View, TouchableOpacity, StyleSheet, Text as RNText } from 'react-native';
import { Check } from 'lucide-react-native';
import { Button as PaperButton, Chip as PaperChip, HelperText, TextInput as PaperInput } from 'react-native-paper';
import AppText, { AppTextInput } from '../../components/AppText';
import LoadingDots, { busyBase } from '../../components/LoadingDots';
import { radius, useTheme } from '../../theme';
import { RULES, ruleMessage } from '../../utils/inputRules';
import { fs, lh, fw, MAX_FONT_SCALE } from '../../theme/typography';
import { sameProps } from '../../utils/sameProps';

export const useAuthStyles = () => {
  const { colors } = useTheme();
  return useMemo(
    () =>
      StyleSheet.create({
        screen: { flex: 1, backgroundColor: colors.surface },
        pad: { paddingHorizontal: 24 },
        title: { fontSize: fs.title, fontWeight: fw.bold, color: colors.text },
        sub: { fontSize: fs.meta, color: colors.textSecondary, marginTop: 6, lineHeight: lh.meta },
        card: {
          marginHorizontal: 20,
          backgroundColor: colors.cardBg,
          borderRadius: radius.xl,
          borderWidth: 1,
          borderColor: colors.cardBorder,
          padding: 22,
          shadowColor: '#000',
          shadowOpacity: 0.08,
          shadowRadius: 16,
          shadowOffset: { width: 0, height: 6 },
          elevation: 4,
        },
        cardTitle: { fontSize: fs.section, fontWeight: fw.semibold, color: colors.text },
        cardSub: { fontSize: fs.meta, color: colors.textSecondary, marginTop: 6, lineHeight: lh.meta },
        phoneRow: {
          flexDirection: 'row',
          alignItems: 'center',
          borderWidth: 1.5,
          borderColor: colors.cardBorder,
          backgroundColor: colors.surface,
          borderRadius: radius.md,
          overflow: 'hidden',
        },
        phoneRowOn: { borderColor: colors.primary },
        prefix: {
          paddingHorizontal: 14,
          paddingVertical: 15,
          borderRightWidth: 1,
          borderRightColor: colors.cardBorder,
          backgroundColor: colors.primaryLight,
        },
        prefixText: { fontSize: fs.secondary, fontWeight: fw.semibold, color: colors.primary },
        phoneInput: {
          flex: 1,
          paddingHorizontal: 14,
          paddingVertical: 13,
          fontSize: fs.cardTitle,
          fontWeight: fw.semibold,
          letterSpacing: 0.5,
          color: colors.text,
        },
        trust: {
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'center',
          marginTop: 18,
          paddingHorizontal: 6,
        },
        trustText: { flex: 1, marginLeft: 8, fontSize: fs.meta, lineHeight: lh.meta, color: colors.textSecondary },
        timerPill: { backgroundColor: colors.primaryLight, borderRadius: radius.pill, paddingHorizontal: 14, paddingVertical: 8 },
        timerText: { color: colors.primary, fontWeight: fw.semibold, fontSize: fs.meta },
        back: {
          position: 'absolute',
          left: 16,
          top: 44,
          width: 38,
          height: 38,
          borderRadius: 19,
          backgroundColor: 'rgba(255,255,255,0.22)',
          alignItems: 'center',
          justifyContent: 'center',
        },
        footer: {
          textAlign: 'center',
          fontSize: fs.meta,
          color: colors.textSecondary,
          marginTop: 'auto',
          paddingTop: 24,
          paddingBottom: 24,
          paddingHorizontal: 32,
          lineHeight: lh.meta,
        },
        section: { fontSize: fs.meta, fontWeight: fw.semibold, color: colors.primary, marginTop: 26, letterSpacing: 0.6 },
        label: { fontSize: fs.meta, fontWeight: fw.semibold, color: colors.textSecondary, marginTop: 16, marginBottom: 6 },
        input: {
          borderWidth: 1,
          borderColor: colors.cardBorder,
          backgroundColor: colors.cardBg,
          borderRadius: radius.md,
          paddingHorizontal: 14,
          paddingVertical: 13,
          fontSize: fs.secondary,
          color: colors.text,
        },
        inputErr: { borderColor: colors.danger },
        err: { color: colors.danger, fontSize: fs.secondary, marginTop: 6 },
        inlineErrBadge: {
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: colors.dangerLight || '#FEE2E2',
          borderColor: colors.danger,
          borderWidth: 1,
          paddingHorizontal: 14,
          paddingVertical: 7,
          borderRadius: radius.pill,
          marginTop: 14,
          alignSelf: 'center',
        },
        inlineErrText: {
          color: colors.danger,
          fontSize: fs.meta,
          fontWeight: fw.semibold,
          marginLeft: 6,
        },
        btn: { backgroundColor: colors.primary, borderRadius: radius.md, paddingVertical: 15, alignItems: 'center', marginTop: 22 },
        btnOff: { opacity: 0.55 },
        btnLoading: { opacity: 0.8 },
        btnText: { color: '#fff', fontSize: fs.secondary, fontWeight: fw.semibold },
        ghost: { alignItems: 'center', paddingVertical: 14, marginTop: 6 },
        ghostText: { color: colors.primary, fontWeight: fw.semibold, fontSize: fs.label },
        banner: {
          backgroundColor: colors.cardBg,
          borderColor: colors.cardBorder,
          borderWidth: 1,
          borderRadius: radius.md,
          padding: 14,
          marginTop: 20,
        },
        bannerText: { color: colors.text, fontSize: fs.meta, lineHeight: lh.meta },
        chip: {
          paddingHorizontal: 12,
          paddingVertical: 8,
          borderRadius: radius.pill,
          borderWidth: 1,
          borderColor: colors.cardBorder,
          backgroundColor: colors.cardBg,
          marginRight: 8,
          marginBottom: 8,
        },
        chipOn: { backgroundColor: colors.primary, borderColor: colors.primary },
        chipText: { color: colors.text, fontSize: fs.meta, fontWeight: fw.semibold },
        chipTextOn: { color: '#fff' },
        otpBox: {
          flex: 1,
          maxWidth: 52,
          height: 54,
          borderRadius: radius.md,
          borderWidth: 1.5,
          borderColor: colors.cardBorder,
          backgroundColor: colors.cardBg,
          textAlign: 'center',
          textAlignVertical: 'center',
          lineHeight: lh.amount,
          fontSize: fs.amount,
          fontWeight: fw.bold,
          color: colors.text,
          overflow: 'hidden',
        },
        otpBoxOn: { borderColor: colors.primary, backgroundColor: colors.primaryLight || colors.cardBg },
        otpBoxFilled: { borderColor: colors.primary },
        photo: {
          borderWidth: 1,
          borderStyle: 'dashed',
          borderColor: colors.cardBorder,
          backgroundColor: colors.cardBg,
          borderRadius: radius.md,
          paddingVertical: 14,
          alignItems: 'center',
        },
        photoOk: { borderStyle: 'solid', borderColor: colors.primary },
      }),
    [colors],
  );
};

/** The required-field star. Always this red, in light and dark and with any accent colour: it is a warning mark, not part of the theme. */
export const REQUIRED_RED = '#E53935';

/** A Material label with the red star after it (an element, so the star keeps its own colour while the label text follows the field). */
export const starLabel = (label, required) =>
  required ? (
    <>
      {label}
      <RNText style={{ color: REQUIRED_RED }}> *</RNText>
    </>
  ) : (
    label
  );

/** A form label; `required` adds a red star after it. */
export function FieldLabel({ label, required }) {
  const s = useAuthStyles();
  const { colors } = useTheme();
  return (
    <AppText style={s.label}>
      {label}
      {!!required && <AppText style={{ color: REQUIRED_RED, fontWeight: fw.bold }}> *</AppText>}
    </AppText>
  );
}

/**
 * Material (outlined) text field with a floating label and a red message under it. `kind` ('phone' | 'pin' | 'pan' | 'gst' | 'ifsc' | 'account' | 'fssai'
 * | 'aadhaar' | 'int' | 'decimal', see utils/inputRules) sets keyboard + maxLength, strips anything else while typing
 * or pasting, and shows why the value is wrong once the user leaves the field. A form-level `error` always wins.
 * `left` / `right` are optional Material affixes (an icon or a "+91" prefix).
 */
export function Field({ label, required, error, style, kind, onChangeText, onBlur, left, right, ...props }) {
  const { colors } = useTheme();
  const rule = kind ? RULES[kind] : null;
  const [leftField, setLeftField] = useState(false);
  const max = props.maxLength ?? rule?.maxLength;
  const change = rule
    ? t => {
        let v = rule.sanitize(t);
        if (props.maxLength) v = v.slice(0, props.maxLength);
        onChangeText?.(v);
      }
    : onChangeText;
  const own = rule && leftField && !error ? ruleMessage(kind, props.value) : '';
  const shown = error || own;
  const extra = rule
    ? { keyboardType: props.keyboardType || rule.keyboardType, autoCapitalize: props.autoCapitalize || rule.autoCapitalize || 'none', autoCorrect: false, maxLength: max }
    : null;
  // A field given only a placeholder still gets a Material floating label (the placeholder text), so every field looks the same.
  const { placeholder: given, editable, ...rest } = props;
  const text = label || given;
  const placeholder = label ? given : undefined;
  return (
    <View style={{ marginTop: 14 }}>
      <PaperInput
        mode="outlined"
        label={text ? starLabel(text, required) : undefined}
        placeholder={placeholder}
        placeholderTextColor={colors.textMuted}
        outlineColor={colors.cardBorder}
        activeOutlineColor={colors.primary}
        textColor={colors.text}
        error={!!shown}
        disabled={editable === false}
        left={left}
        right={right}
        {...extra}
        {...rest}
        maxFontSizeMultiplier={MAX_FONT_SCALE}
        onChangeText={change}
        onBlur={e => {
          setLeftField(true);
          onBlur?.(e);
        }}
        accessibilityLabel={props.accessibilityLabel || text}
        style={[{ backgroundColor: colors.cardBg, fontSize: fs.secondary }, style]}
      />
      {!!shown && (
        <HelperText type="error" visible padding="none" style={{ marginTop: 4, fontSize: fs.meta }} accessibilityLiveRegion="polite">
          {shown}
        </HelperText>
      )}
    </View>
  );
}

/** Field for the long sign-up forms: redrawn only when something it shows changes, so typing in one box does not redraw the other 12 to 22. */
export const FastField = React.memo(Field, sameProps);

/** The main Material button (filled). While `loading` it shows the busy text with moving dots (no spinner) and ignores taps, so a double tap sends once. */
export function Button({ title, loadingTitle, onPress, loading, noSpinner, disabled, style, mode = 'contained', icon, color, error }) {
  const label = loading
    ? loadingTitle ||
      (title?.toLowerCase().includes('otp')
        ? 'Sending...'
        : title?.toLowerCase().includes('verify')
        ? 'Verifying...'
        : title)
    : title;
  return (
    <PaperButton
      mode={mode}
      icon={icon}
      buttonColor={mode === 'contained' ? color : undefined}
      textColor={mode === 'contained' ? undefined : error ? REQUIRED_RED : color}
      loading={false}
      disabled={!!disabled}
      onPress={loading ? undefined : onPress}
      style={[{ marginTop: 22, borderRadius: radius.md }, mode === 'outlined' && { borderColor: error ? REQUIRED_RED : undefined }, style]}
      contentStyle={{ paddingVertical: 6 }}
      labelStyle={{ fontSize: fs.secondary, fontWeight: fw.semibold }}
      accessibilityState={{ busy: !!loading, disabled: !!disabled }}
    >
      {loading ? <>{busyBase(label)}<LoadingDots /></> : label}
    </PaperButton>
  );
}

export function GhostButton({ title, onPress, disabled }) {
  return (
    <PaperButton mode="text" onPress={onPress} disabled={disabled} style={{ marginTop: 6 }} contentStyle={{ paddingVertical: 4 }} labelStyle={{ fontSize: fs.label, fontWeight: fw.semibold }}>
      {title}
    </PaperButton>
  );
}

/** A Material choice chip: one tap selects it (a checkmark shows). Use several side by side for a single choice. */
/** `check={false}`: no tick on the picked chip, so a row of chips does not move when the choice changes. */
export function Chip({ label, on, onPress, check = true }) {
  const { colors } = useTheme();
  return (
    <PaperChip
      mode="outlined"
      selected={!!on}
      showSelectedCheck={false}
      icon={on && check ? ({ color, size }) => <Check color={color} size={size} /> : undefined}
      onPress={onPress}
      style={{ marginRight: 8, marginBottom: 8, backgroundColor: on ? colors.primaryLight : colors.cardBg, borderColor: on ? colors.primary : colors.cardBorder }}
      textStyle={{ color: on ? colors.primary : colors.text, fontSize: fs.meta, fontWeight: fw.semibold }}
      selectedColor={colors.primary}
      accessibilityRole="radio"
      accessibilityState={{ selected: !!on }}
    >
      {label}
    </PaperChip>
  );
}

/** N separate digit boxes over one hidden input, with smooth shake animation on error. */
export function OtpBoxes({ value, onChange, length = 6, error = false }) {
  const s = useAuthStyles();
  const { colors } = useTheme();
  const ref = useRef(null);
  const shakeAnim = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (error) {
      Animated.sequence([
        Animated.timing(shakeAnim, { toValue: -8, duration: 55, useNativeDriver: true }),
        Animated.timing(shakeAnim, { toValue: 8, duration: 55, useNativeDriver: true }),
        Animated.timing(shakeAnim, { toValue: -6, duration: 45, useNativeDriver: true }),
        Animated.timing(shakeAnim, { toValue: 6, duration: 45, useNativeDriver: true }),
        Animated.timing(shakeAnim, { toValue: -3, duration: 35, useNativeDriver: true }),
        Animated.timing(shakeAnim, { toValue: 0, duration: 35, useNativeDriver: true }),
      ]).start();
    }
  }, [error, shakeAnim]);

  useEffect(() => {
    const t = setTimeout(() => ref.current?.focus(), 250);
    return () => clearTimeout(t);
  }, []);

  return (
    <Animated.View style={{ transform: [{ translateX: shakeAnim }] }}>
      <View>
        <View style={{ flexDirection: 'row', justifyContent: 'center', gap: 8 }}>
          {Array.from({ length }).map((_, i) => (
            <AppText
              key={i}
              style={[
                s.otpBox,
                !!value[i] && s.otpBoxFilled,
                i === Math.min(value.length, length - 1) && s.otpBoxOn,
                error && { borderColor: colors.danger, backgroundColor: colors.dangerLight },
              ]}
            >
              {value[i] || ''}
            </AppText>
          ))}
        </View>
        <AppTextInput
          ref={ref}
          value={value}
          onChangeText={t => onChange(t.replace(/\D/g, '').slice(0, length))}
          keyboardType="number-pad"
          maxLength={length}
          textContentType="oneTimeCode"
          autoComplete="sms-otp"
          // Covers the boxes so a tap lands on the real input (a 1px / opacity-0 input never opens the Android keyboard).
          caretHidden
          selectionColor="transparent"
          contextMenuHidden
          showSoftInputOnFocus
          style={{
            position: 'absolute',
            top: 0, left: 0, right: 0, bottom: 0,
            color: 'transparent',
            backgroundColor: 'transparent',
            fontSize: 1, // some Android keyboards draw the typed text despite the transparent colour: too small to be seen behind the boxes
            opacity: 0.02,
          }}
        />
      </View>
    </Animated.View>
  );
}
