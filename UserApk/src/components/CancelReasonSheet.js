import React, { useEffect, useState } from 'react';
import { Text, TouchableOpacity, View } from 'react-native';
import { BottomSheet, Btn } from './Kit';
import { useTheme } from '../theme';

/**
 * "Why are you cancelling?" Lists the reasons the admin set (Taxi admin > Cancel Reasons). Pick one, then confirm: the sheet
 * is also the confirmation, so a ride is never cancelled by one stray tap. `onPick(reason)` / `onClose()`.
 */
export default function CancelReasonSheet({ visible, reasons, noun = 'ride', onPick, onClose }) {
  const { colors } = useTheme();
  const [chosen, setChosen] = useState('');
  useEffect(() => { if (visible) setChosen(''); }, [visible]);
  return (
    <BottomSheet
      visible={visible}
      onClose={onClose}
      title={`Why cancel this ${noun}?`}
      footer={
        <View style={{ gap: 8, paddingVertical: 12 }}>
          <Btn title={`Cancel ${noun}`} disabled={!chosen} onPress={() => onPick(chosen)} />
          <Btn title={`Keep ${noun}`} outline onPress={onClose} />
        </View>
      }
    >
      {(reasons || []).map(r => {
        const on = chosen === r;
        return (
          <TouchableOpacity
            key={r}
            onPress={() => setChosen(r)}
            activeOpacity={0.8}
            accessibilityRole="radio"
            accessibilityState={{ selected: on }}
            style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 14, paddingHorizontal: 16, marginBottom: 8, borderRadius: 14, borderWidth: 1.5, borderColor: on ? colors.primary : colors.border }}
          >
            <View style={{ width: 20, height: 20, borderRadius: 10, borderWidth: 2, borderColor: on ? colors.primary : colors.border, alignItems: 'center', justifyContent: 'center', marginRight: 12 }}>
              {on ? <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: colors.primary }} /> : null}
            </View>
            <Text style={{ flex: 1, fontSize: 15, color: colors.text }}>{r}</Text>
          </TouchableOpacity>
        );
      })}
    </BottomSheet>
  );
}
