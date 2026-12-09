import React, { useEffect, useRef } from 'react';
import { Animated, TextInput, View } from 'react-native';
import { radius, space, TOUCH, useTheme } from '../theme';
import { digitsOnly } from '../utils/inputRules';
import { useReducedMotion } from '../utils/motion';
import AppText from './AppText';
import Pressable from './Pressable';

/**
 * A one-time code as separate boxes (like the sign-in code), drawn over ONE hidden input so typing, paste and the number pad all work.
 * `error` turns the boxes red and shakes them once (not when the phone asks for less motion). `onComplete` fires when the last digit is typed.
 */
export default function CodeBoxes({ length = 4, value, onChange, error, editable = true, autoFocus = false, label = 'Enter the code', onComplete, style }) {
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const ref = useRef(null);
  const shake = useRef(new Animated.Value(0)).current;
  const digits = value.split('');
  const focusAt = Math.min(digits.length, length - 1);

  useEffect(() => {
    if (!error || reduced) return;
    shake.setValue(0);
    Animated.sequence([-8, 8, -6, 6, 0].map(to => Animated.timing(shake, { toValue: to, duration: 55, useNativeDriver: true }))).start();
  }, [error, reduced, shake]);

  const change = t => {
    const v = digitsOnly(t, length);
    onChange(v);
    if (v.length === length && v !== value) onComplete?.(v);
  };

  return (
    <Pressable onPress={() => ref.current?.focus()} accessibilityLabel={label} hitSlop={0} pressedOpacity={1} style={style}>
      <Animated.View style={{ flexDirection: 'row', justifyContent: 'center', transform: [{ translateX: shake }] }}>
        {Array.from({ length }).map((_, i) => {
          const filled = i < digits.length;
          const active = editable && i === focusAt && digits.length < length;
          return (
            <View
              key={i}
              style={{
                width: 56, minHeight: TOUCH + 12, marginHorizontal: space.xs + 2, borderRadius: radius.md, borderWidth: active ? 2 : 1.5,
                borderColor: error ? colors.danger : active ? colors.primary : filled ? colors.text : colors.border,
                backgroundColor: colors.cardBg, alignItems: 'center', justifyContent: 'center',
              }}
            >
              <AppText variant="display" style={{ fontSize: 24, lineHeight: 30 }}>{digits[i] || ''}</AppText>
            </View>
          );
        })}
      </Animated.View>
      <TextInput
        ref={ref}
        value={value}
        onChangeText={change}
        keyboardType="number-pad"
        maxLength={length}
        autoFocus={autoFocus}
        editable={editable}
        caretHidden
        textContentType="oneTimeCode"
        accessibilityLabel={label}
        selectionColor="transparent" cursorColor="transparent" style={{ position: 'absolute', top: 0, left: 0, width: 1, height: 1, opacity: 0.02, color: 'transparent', padding: 0 }}
      />
    </Pressable>
  );
}
