import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert as NativeAlert, Modal, Pressable, StyleSheet, View } from 'react-native';
import { AlertTriangle, Info } from 'lucide-react-native';
import { useTheme } from '../theme';
import AppText from './AppText';

/**
 * The app's own dialog, used instead of the plain system one. It is a drop-in for `Alert.alert(title, message, buttons, options)`:
 *   import { Alert } from '<path>/components/AppAlert';   (same call, same buttons: { text, style: 'cancel' | 'destructive' | 'default', onPress })
 * `<AlertHost />` is mounted once at the root. A dialog opened from a button's onPress (a second confirmation) waits for the first to close.
 * If the host is not mounted yet, the system dialog is used so a message is never lost.
 */
let listener = null;
let closer = null;

const normalize = buttons => {
  const list = Array.isArray(buttons) && buttons.length ? buttons : [{ text: 'OK' }];
  return list.map(b => ({ text: String((b && b.text) || 'OK'), style: (b && b.style) || 'default', onPress: b && b.onPress }));
};

export const Alert = {
  alert(title, message, buttons, options) {
    if (!listener) { NativeAlert.alert(title, message, buttons, options); return; }
    listener({ title: String(title == null ? '' : title), message: message ? String(message) : '', buttons: normalize(buttons), cancelable: Boolean(options && options.cancelable) });
  },
  /** Closes the open dialog and drops the waiting ones, pressing nothing. Sign-out uses it: those dialogs belonged to screens that are gone. */
  dismissAll() { try { closer?.(); } catch { /* no host */ } },
};

export function AlertHost() {
  const { colors } = useTheme();
  const [cur, setCur] = useState(null);
  const curRef = useRef(null);
  const queue = useRef([]);

  const show = useCallback(item => { curRef.current = item; setCur(item); }, []);
  useEffect(() => {
    listener = item => { if (curRef.current) queue.current.push(item); else show(item); };
    closer = () => { queue.current = []; curRef.current = null; setCur(null); };
    return () => { listener = null; closer = null; };
  }, [show]);

  const close = useCallback((item, btn) => {
    if (curRef.current !== item) return; // a second tap on the same dialog
    curRef.current = null; setCur(null);
    try { if (btn && btn.onPress) btn.onPress(); } finally {
      if (!curRef.current && queue.current.length) show(queue.current.shift());
    }
  }, [show]);

  if (!cur) return null;
  const cancelBtn = cur.buttons.find(b => b.style === 'cancel');
  const dismissable = Boolean(cancelBtn) || cur.cancelable || cur.buttons.length <= 1;
  const onDismiss = () => { if (dismissable) close(cur, cancelBtn); };
  const danger = cur.buttons.some(b => b.style === 'destructive');
  const tone = danger ? colors.danger : colors.primary;
  const Icon = danger ? AlertTriangle : Info;
  // Three or more buttons, or a long label, go one under the other (cancel last) so no label is cut short.
  const stacked = cur.buttons.length > 2 || cur.buttons.some(b => b.text.length > 12);
  const ordered = stacked ? [...cur.buttons.filter(b => b.style !== 'cancel'), ...cur.buttons.filter(b => b.style === 'cancel')] : cur.buttons;

  return (
    <Modal visible transparent animationType="fade" statusBarTranslucent onRequestClose={onDismiss}>
      <Pressable style={s.backdrop} onPress={onDismiss} accessibilityLabel="Close">
        <Pressable style={[s.card, { backgroundColor: colors.cardBg }]} onPress={() => {}} accessibilityViewIsModal>
          <View style={[s.icon, { backgroundColor: danger ? colors.dangerLight : colors.primaryLight }]}>
            <Icon color={tone} size={26} />
          </View>
          {cur.title ? <AppText style={[s.title, { color: colors.text }]}>{cur.title}</AppText> : null}
          {cur.message ? <AppText style={[s.message, { color: colors.textSecondary }]}>{cur.message}</AppText> : null}
          <View style={[s.row, stacked && { flexDirection: 'column' }]}>
            {ordered.map((b, i) => {
              const isCancel = b.style === 'cancel';
              const isDanger = b.style === 'destructive';
              const bg = isCancel ? 'transparent' : isDanger ? colors.danger : colors.primary;
              return (
                <Pressable
                  key={`${i}:${b.text}`} onPress={() => close(cur, b)} accessibilityRole="button" accessibilityLabel={b.text}
                  style={({ pressed }) => [s.btn, stacked ? { marginBottom: i === ordered.length - 1 ? 0 : 8 } : { flex: 1 }, { backgroundColor: bg, borderColor: isCancel ? colors.cardBorder : bg, opacity: pressed ? 0.85 : 1 }]}
                >
                  <AppText style={[s.btnText, { color: isCancel ? colors.text : '#FFFFFF' }]} numberOfLines={1}>{b.text}</AppText>
                </Pressable>
              );
            })}
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const s = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(6,14,12,0.55)', alignItems: 'center', justifyContent: 'center', padding: 24 },
  card: { width: '100%', maxWidth: 380, borderRadius: 28, paddingHorizontal: 22, paddingTop: 26, paddingBottom: 20, alignItems: 'center', shadowColor: '#000', shadowOpacity: 0.25, shadowRadius: 24, shadowOffset: { width: 0, height: 10 }, elevation: 12 },
  icon: { width: 60, height: 60, borderRadius: 30, alignItems: 'center', justifyContent: 'center' },
  title: { fontSize: 19, fontWeight: '700', marginTop: 16, textAlign: 'center' },
  message: { fontSize: 14.5, lineHeight: 21, marginTop: 8, textAlign: 'center' },
  row: { flexDirection: 'row', marginTop: 22, alignSelf: 'stretch', gap: 10 },
  btn: { minHeight: 48, borderRadius: 16, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 14 },
  btnText: { fontSize: 15, fontWeight: '700' },
});
