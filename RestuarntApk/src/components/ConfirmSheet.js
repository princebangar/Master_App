import React, { useMemo } from 'react';
import { Modal, Pressable, StyleSheet, TouchableOpacity, View } from 'react-native';
import AppText from './AppText';
import { Button } from '../screens/auth/ui';
import { Info, Trash2 } from 'lucide-react-native';
import { useTheme } from '../theme';
import { fs, lh, fw } from '../theme/typography';
import { ToastOverlay } from '../context/ToastContext';

/**
 * A rounded confirm card over a dimmed screen, used instead of the system alert.
 * `danger` gives the red look for removing things; leave `onConfirm` out for a plain "Got it" notice.
 */
export default function ConfirmSheet({ visible, title, message, confirmLabel = 'Confirm', cancelLabel = 'Cancel', danger = false, onConfirm, onClose }) {
  const { colors } = useTheme();
  const s = useMemo(() => createStyles(colors), [colors]);
  const tone = danger ? colors.danger : colors.primary;
  const Icon = danger ? Trash2 : Info;
  return (
    <Modal visible={visible} transparent animationType="fade" statusBarTranslucent onRequestClose={onClose}>
      <Pressable style={s.backdrop} onPress={onClose} accessibilityLabel="Close">
        <Pressable style={s.card} onPress={() => {}}>
          <View style={[s.icon, { backgroundColor: danger ? colors.dangerLight : colors.primaryLight }]}>
            <Icon color={tone} size={26} />
          </View>
          <AppText style={s.title}>{title}</AppText>
          {!!message && <AppText style={s.message}>{message}</AppText>}
          <View style={s.row}>
            {onConfirm ? (
              <>
                <Button mode="outlined" title={cancelLabel} onPress={onClose} style={s.btn} />
                <Button title={confirmLabel} color={tone} onPress={onConfirm} style={s.btn} />
              </>
            ) : (
              <Button title="Got it" color={tone} onPress={onClose} style={s.btn} />
            )}
          </View>
        </Pressable>
      </Pressable>
      <ToastOverlay />
    </Modal>
  );
}

const createStyles = colors =>
  StyleSheet.create({
    backdrop: { flex: 1, backgroundColor: 'rgba(6,20,14,0.55)', alignItems: 'center', justifyContent: 'center', padding: 24 },
    card: { width: '100%', maxWidth: 380, backgroundColor: colors.cardBg, borderRadius: 28, paddingHorizontal: 22, paddingTop: 26, paddingBottom: 20, alignItems: 'center', shadowColor: '#000', shadowOpacity: 0.25, shadowRadius: 24, shadowOffset: { width: 0, height: 10 }, elevation: 12 },
    icon: { width: 60, height: 60, borderRadius: 30, alignItems: 'center', justifyContent: 'center' },
    title: { color: colors.text, fontSize: fs.amount, fontWeight: fw.bold, marginTop: 16, textAlign: 'center' },
    message: { color: colors.textSecondary, fontSize: fs.body, lineHeight: lh.body, marginTop: 8, textAlign: 'center' },
    row: { flexDirection: 'row', gap: 10, marginTop: 22, alignSelf: 'stretch' },
    btn: { flex: 1, marginTop: 0, borderRadius: 16 },
    btnGhost: { backgroundColor: colors.surfaceLight, borderWidth: 1, borderColor: colors.cardBorder },
    ghostText: { color: colors.text, fontSize: fs.cardTitle, fontWeight: fw.semibold },
    solidText: { color: '#FFFFFF', fontSize: fs.cardTitle, fontWeight: fw.semibold },
  });
