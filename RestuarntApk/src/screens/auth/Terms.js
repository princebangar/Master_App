import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Modal, ScrollView, TouchableOpacity, View } from 'react-native';
import AppText from '../../components/AppText';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Check, X } from 'lucide-react-native';
import { useTheme } from '../../theme';
import { fetchLegal } from '../../api/appConfig';
import { fs, lh, fw } from '../../theme/typography';
import { ToastOverlay } from '../../context/ToastContext';

const TITLES = { terms: 'Terms & Conditions', privacy: 'Privacy Policy' };

/** The admin's Terms or Privacy text, fetched when opened, in a full-screen sheet. */
function LegalSheet({ kind, onClose }) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const [state, setState] = useState({ loading: true, text: '', failed: false });

  useEffect(() => {
    if (!kind) return undefined;
    let live = true;
    setState({ loading: true, text: '', failed: false });
    fetchLegal(kind)
      .then(d => live && setState({ loading: false, text: d?.text || '', failed: false }))
      .catch(() => live && setState({ loading: false, text: '', failed: true }));
    return () => { live = false; };
  }, [kind]);

  return (
    <Modal visible={!!kind} animationType="slide" onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: colors.surface, paddingTop: insets.top }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', padding: 16 }}>
          <AppText style={{ flex: 1, color: colors.text, fontSize: fs.cardTitle, fontWeight: fw.semibold }}>{TITLES[kind]}</AppText>
          <TouchableOpacity onPress={onClose} hitSlop={12} accessibilityLabel="Close">
            <X color={colors.text} size={22} />
          </TouchableOpacity>
        </View>
        {state.loading ? (
          <ActivityIndicator color={colors.primary} style={{ marginTop: 40 }} />
        ) : (
          <ScrollView contentContainerStyle={{ padding: 20, paddingBottom: insets.bottom + 24 }}>
            <AppText style={{ color: colors.textSecondary, fontSize: fs.label, lineHeight: lh.label }}>
              {state.failed
                ? 'Could not load this page. Check your internet connection and try again.'
                : state.text || 'This page has not been published yet.'}
            </AppText>
          </ScrollView>
        )}
      </View>
      <ToastOverlay />
    </Modal>
  );
}

/** "I agree to the Terms & Conditions and Privacy Policy" with a checkbox; the two names open the full text. */
export default function TermsAccept({ accepted, onChange }) {
  const { colors } = useTheme();
  const [open, setOpen] = useState(null);
  const link = { color: colors.primary, fontWeight: fw.bold, fontSize: fs.meta, lineHeight: lh.meta };
  return (
    <View style={{ marginTop: 18, paddingHorizontal: 8 }}>
      <TouchableOpacity
        activeOpacity={0.8}
        onPress={() => onChange(!accepted)}
        accessibilityRole="checkbox"
        accessibilityState={{ checked: accepted }}
        style={{ flexDirection: 'row', alignItems: 'flex-start' }}
      >
        <View
          style={{
            width: 24, height: 24, borderRadius: 7, borderWidth: 2, marginTop: 3, marginRight: 14,
            alignItems: 'center', justifyContent: 'center',
            borderColor: accepted ? colors.primary : colors.textMuted,
            backgroundColor: accepted ? colors.primary : 'transparent',
          }}
        >
          {accepted && <Check color="#fff" size={14} strokeWidth={3} />}
        </View>
        <AppText style={{ flex: 1, color: colors.textSecondary, fontSize: fs.meta, lineHeight: lh.meta }}>
          I agree to the{' '}
          <AppText style={link} onPress={() => setOpen('terms')}>Terms & Conditions</AppText>
          {' '}and{' '}
          <AppText style={link} onPress={() => setOpen('privacy')}>Privacy Policy</AppText>
        </AppText>
      </TouchableOpacity>
      <LegalSheet kind={open} onClose={() => setOpen(null)} />
    </View>
  );
}
