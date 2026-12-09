import React, { useEffect, useState } from 'react';
import { View } from 'react-native';
import { radius, space, useTheme } from '../theme';
import AppText from './AppText';
import Button from './Button';
import Pressable from './Pressable';
import Sheet from './Sheet';

/**
 * "Why are you cancelling?" Lists the reasons the admin set (Taxi admin > Cancel Reasons). Pick one, then confirm: the sheet is
 * also the confirmation. `onPick(reason)` / `onClose()`.
 */
export default function CancelReasonSheet({ visible, reasons, noun = 'trip', busy, onPick, onClose }) {
  const { colors } = useTheme();
  const [chosen, setChosen] = useState('');
  useEffect(() => { if (visible) setChosen(''); }, [visible]);
  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      locked={busy}
      title={`Why cancel this ${noun}?`}
      subtitle="The customer is told. Too many cancellations can affect your account."
      footer={(
        <View style={{ gap: space.xs }}>
          <Button title={`Cancel ${noun}`} variant="danger" loading={busy} loadingTitle="Please wait…" disabled={!chosen} onPress={() => onPick(chosen)} />
          <Button title={`Keep ${noun}`} variant="ghost" disabled={busy} onPress={onClose} />
        </View>
      )}>
      {(reasons || []).map(r => {
        const on = chosen === r;
        return (
          <Pressable key={r} onPress={() => setChosen(r)} accessibilityRole="radio" accessibilityState={{ selected: on }}
            style={{ flexDirection: 'row', alignItems: 'center', minHeight: 48, padding: space.md, marginBottom: space.xs, borderRadius: radius.lg, borderWidth: 1.5, borderColor: on ? colors.primary : colors.border }}>
            <View style={{ width: 20, height: 20, borderRadius: 10, borderWidth: 2, borderColor: on ? colors.primary : colors.border, alignItems: 'center', justifyContent: 'center', marginRight: space.md }}>
              {on ? <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: colors.primary }} /> : null}
            </View>
            <AppText variant="body" style={{ flex: 1 }}>{r}</AppText>
          </Pressable>
        );
      })}
    </Sheet>
  );
}
