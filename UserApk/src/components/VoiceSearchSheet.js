import React, { useEffect, useRef } from 'react';
import { View, Text, Modal, Animated, Easing, Linking, StyleSheet, TouchableOpacity } from 'react-native';
import { Mic, MicOff, Keyboard } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme, useThemedStyles, radius } from '../theme';
import { useVoiceSearch } from '../hooks/useVoiceSearch';
import { LOCALES } from '../utils/speech';
import { ToastOverlay } from './Kit';

/**
 * "Speak your search": a sheet that listens, shows the words as they come, and hands the final text to the search box.
 * Every way it can go wrong has its own message and a next step: try again, allow the microphone, open Settings, or type instead.
 */
export default function VoiceSearchSheet({ visible, onClose, onText }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const insetB = useSafeAreaInsets().bottom;
  const v = useVoiceSearch({
    onText: t => {
      onText?.(t);
      onClose?.();
    },
  });
  const pulse = useRef(new Animated.Value(0)).current;

  // listen as soon as the sheet opens; stop and drop everything as soon as it closes
  const started = useRef(false);
  useEffect(() => {
    if (visible && !started.current) {
      started.current = true;
      v.start();
    }
    if (!visible && started.current) {
      started.current = false;
      v.cancel();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  // the circle breathes with the voice level (about -2 dB silence ... 10 dB loud)
  useEffect(() => {
    const target = v.status === 'listening' ? Math.max(0, Math.min(1, (v.level + 2) / 12)) : 0;
    Animated.timing(pulse, { toValue: target, duration: 120, easing: Easing.out(Easing.quad), useNativeDriver: true }).start();
  }, [v.level, v.status, pulse]);

  const err = v.error;
  const listening = v.status === 'listening';
  const busy = v.status === 'starting' || v.status === 'processing';
  const primer = err?.kind === 'primer';
  const headline = err
    ? primer
      ? 'Search with your voice'
      : err.kind === 'permission' || err.kind === 'blocked'
      ? 'Microphone is off'
      : err.kind === 'unsupported'
      ? 'Voice search is not available'
      : 'Could not hear that'
    : listening
    ? 'Listening…'
    : v.status === 'processing'
    ? 'Searching…'
    : 'Getting ready…';
  const canRetry = err && !['permission', 'blocked', 'unsupported', 'primer'].includes(err.kind);

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={s.backdrop}>
        <TouchableOpacity style={s.dismiss} activeOpacity={1} onPress={onClose} accessibilityLabel="Close voice search" />
        <View style={[s.sheet, { paddingBottom: insetB + 16 }]} accessibilityViewIsModal>
          <View style={s.grab} />
          <View style={s.langRow}>
            {LOCALES.map(l => (
              <TouchableOpacity
                key={l.id}
                onPress={() => v.setLocale(l.id)}
                style={[s.lang, v.locale === l.id && s.langOn]}
                accessibilityRole="button"
                accessibilityState={{ selected: v.locale === l.id }}
              >
                <Text style={[s.langText, v.locale === l.id && { color: colors.onPrimary }]}>{l.label}</Text>
              </TouchableOpacity>
            ))}
          </View>

          <View style={s.micWrap}>
            <Animated.View
              style={[
                s.halo,
                { backgroundColor: colors.primaryLight, opacity: pulse.interpolate({ inputRange: [0, 1], outputRange: [0, 0.9] }), transform: [{ scale: pulse.interpolate({ inputRange: [0, 1], outputRange: [1, 1.5] }) }] },
              ]}
            />
            <TouchableOpacity
              onPress={listening ? v.stop : () => v.start()}
              disabled={busy}
              style={[s.mic, err && !primer && { backgroundColor: colors.dangerLight }]}
              accessibilityRole="button"
              accessibilityLabel={listening ? 'Stop listening' : 'Start listening'}
            >
              {err && !primer ? <MicOff size={34} color={colors.danger} /> : <Mic size={34} color={colors.onPrimary} />}
            </TouchableOpacity>
          </View>

          <Text style={s.headline} accessibilityLiveRegion="polite">
            {headline}
          </Text>
          {err ? (
            <Text style={s.body}>{err.message}</Text>
          ) : v.partial ? (
            <Text style={s.heard} accessibilityLiveRegion="polite">
              “{v.partial}”
            </Text>
          ) : (
            <Text style={s.body}>{listening ? 'Say a dish or a restaurant, like “paneer tikka” or “biryani”.' : ' '}</Text>
          )}

          <View style={s.actions}>
            {canRetry ? (
              <TouchableOpacity style={s.primary} onPress={() => v.start()} accessibilityRole="button">
                <Text style={s.primaryText}>Try again</Text>
              </TouchableOpacity>
            ) : null}
            {err?.kind === 'permission' || primer ? (
              <TouchableOpacity style={s.primary} onPress={() => v.start(undefined, true)} accessibilityRole="button">
                <Text style={s.primaryText}>Allow microphone</Text>
              </TouchableOpacity>
            ) : null}
            {err?.kind === 'blocked' ? (
              <TouchableOpacity style={s.primary} onPress={() => Linking.openSettings()} accessibilityRole="button">
                <Text style={s.primaryText}>Open Settings</Text>
              </TouchableOpacity>
            ) : null}
            {listening ? (
              <TouchableOpacity style={s.primary} onPress={v.stop} accessibilityRole="button">
                <Text style={s.primaryText}>Done</Text>
              </TouchableOpacity>
            ) : null}
            <TouchableOpacity style={s.ghost} onPress={onClose} accessibilityRole="button">
              <Keyboard size={16} color={colors.primary} />
              <Text style={s.ghostText}>Type instead</Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
      <ToastOverlay />
    </Modal>
  );
}

const makeStyles = colors =>
  StyleSheet.create({
    backdrop: { flex: 1, backgroundColor: colors.overlay, justifyContent: 'flex-end' },
    dismiss: { flex: 1 },
    sheet: { backgroundColor: colors.surface, borderTopLeftRadius: 28, borderTopRightRadius: 28, paddingHorizontal: 24, paddingTop: 10, alignItems: 'center' },
    grab: { width: 40, height: 4, borderRadius: 2, backgroundColor: colors.border, marginBottom: 14 },
    langRow: { flexDirection: 'row', gap: 8, backgroundColor: colors.chipBg, borderRadius: radius.pill, padding: 4 },
    lang: { paddingHorizontal: 18, paddingVertical: 7, borderRadius: radius.pill },
    langOn: { backgroundColor: colors.primary },
    langText: { fontSize: 13, fontWeight: '600', color: colors.textSecondary },
    micWrap: { width: 140, height: 140, alignItems: 'center', justifyContent: 'center', marginTop: 18 },
    halo: { position: 'absolute', width: 96, height: 96, borderRadius: 48 },
    mic: { width: 84, height: 84, borderRadius: 42, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
    headline: { fontSize: 20, fontWeight: '600', color: colors.text, marginTop: 6 },
    body: { fontSize: 14, color: colors.textSecondary, textAlign: 'center', marginTop: 8, lineHeight: 20, minHeight: 20 },
    heard: { fontSize: 18, fontWeight: '500', color: colors.text, textAlign: 'center', marginTop: 10, minHeight: 24 },
    actions: { alignSelf: 'stretch', gap: 10, marginTop: 20 },
    primary: { minHeight: 48, borderRadius: radius.pill, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
    primaryText: { color: colors.onPrimary, fontSize: 15, fontWeight: '600' },
    ghost: { minHeight: 44, flexDirection: 'row', gap: 8, alignItems: 'center', justifyContent: 'center' },
    ghostText: { color: colors.primary, fontSize: 14, fontWeight: '600' },
  });
