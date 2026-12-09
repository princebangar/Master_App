import React, { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Phone } from 'lucide-react-native';
import AppText, { AppTextInput } from '../../components/AppText';
import { useTheme } from '../../theme';
import { RULES, ruleMessage } from '../../utils/inputRules';
import { fs, lh, fw } from '../../theme/typography';
import { REQUIRED_RED } from './ui';

/** The login screen's mobile number box: phone icon, then "Mobile number *"; "+91" appears once the user is in it. */
export default function PhoneField({ value, onChangeText, error, onSubmitEditing }) {
  const { colors } = useTheme();
  const [focused, setFocused] = useState(false);
  const [leftField, setLeftField] = useState(false);
  const shown = error || (leftField ? ruleMessage('phone', value) : '');
  const active = focused || !!value;
  const rule = RULES.phone;
  return (
    <View style={styles.wrap}>
      <View style={[styles.box, { backgroundColor: colors.surfaceLight, borderColor: shown ? colors.danger : focused ? colors.primary : colors.cardBorder }]}>
        <Phone color={focused ? colors.primary : colors.textSecondary} size={20} strokeWidth={2.2} />
        {active && <AppText style={[styles.code, { color: colors.text }]}>+91</AppText>}
        <View style={styles.inputWrap}>
          {!value && (
            <View pointerEvents="none" style={styles.hint}>
              <AppText style={[styles.hintText, { color: colors.textSecondary }]}>
                {focused ? '10-digit mobile number' : 'Mobile number'}
                {!focused && <AppText style={{ color: REQUIRED_RED }}> *</AppText>}
              </AppText>
            </View>
          )}
          <AppTextInput
            value={value}
            onChangeText={t => onChangeText(rule.sanitize(t))}
            keyboardType={rule.keyboardType}
            maxLength={rule.maxLength}
            returnKeyType="done"
            onSubmitEditing={onSubmitEditing}
            onFocus={() => setFocused(true)}
            onBlur={() => { setFocused(false); setLeftField(true); }}
            selectionColor={colors.primary}
            accessibilityLabel="Mobile number"
            style={[styles.input, { color: colors.text }]}
          />
        </View>
      </View>
      {!!shown && <AppText style={[styles.err, { color: colors.danger }]} accessibilityLiveRegion="polite">{shown}</AppText>}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { marginTop: 18 },
  box: { flexDirection: 'row', alignItems: 'center', borderWidth: 1.5, borderRadius: 18, paddingHorizontal: 18, minHeight: 52 },
  code: { marginLeft: 12, fontSize: fs.secondary, fontWeight: fw.semibold },
  inputWrap: { flex: 1, marginLeft: 10, justifyContent: 'center' },
  hint: { position: 'absolute', left: 0, right: 0 },
  hintText: { fontSize: fs.secondary },
  input: { padding: 0, minHeight: 36, fontSize: fs.secondary, fontWeight: fw.semibold },
  err: { marginTop: 6, marginLeft: 4, fontSize: fs.meta, lineHeight: lh.meta },
});
