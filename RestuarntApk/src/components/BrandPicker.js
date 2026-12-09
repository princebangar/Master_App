import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, FlatList, Image, Modal, Pressable, StyleSheet, TextInput, TouchableOpacity, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Check, ChevronDown, Search, Tags, X } from 'lucide-react-native';
import AppText from './AppText';
import { radius, useTheme } from '../theme';
import { fs, fw } from '../theme/typography';
import { fetchItemBrands } from '../api/restaurant';
import { imageUri } from '../utils/imageUri';
import { FieldLabel } from '../screens/auth/ui';
import { ToastOverlay } from '../context/ToastContext';

/**
 * The Brand dropdown of the dish form: the make a dish is sold under ("Amul", "Coca-Cola"). The list is the admin's (every active brand);
 * the restaurant only chooses one, or none. Tapping the field opens a list with search; "No brand" clears it.
 *
 * States: loading (a spinner row), failed (message + Try again), empty (nothing set up yet) and the normal list. The last answer is kept
 * for the next time the sheet opens, so the list shows at once and refreshes behind it. A dish whose brand was switched off since still
 * shows that brand's name (`currentName` from the dish), so the field never goes blank on an edit.
 */
let cache = null;

export default function BrandPicker({ value, onChange, currentName = '', disabled }) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const s = useMemo(() => createStyles(colors), [colors]);
  const [open, setOpen] = useState(false);
  const [brands, setBrands] = useState(cache || []);
  const [loading, setLoading] = useState(!cache);
  const [failed, setFailed] = useState('');
  const [q, setQ] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setFailed('');
    try {
      const d = await fetchItemBrands();
      cache = d?.brands || [];
      setBrands(cache);
    } catch (e) {
      setFailed(e?.status === 0 ? 'No connection. Check your internet and try again.' : 'Could not load the brands.');
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const picked = brands.find(b => b.id === value);
  const shown = picked ? picked.name : value ? currentName || 'Current brand' : '';
  const list = useMemo(() => {
    const t = q.trim().toLowerCase();
    return t ? brands.filter(b => b.name.toLowerCase().includes(t)) : brands;
  }, [brands, q]);
  const close = () => { setOpen(false); setQ(''); };
  const choose = id => { onChange(id); close(); };

  return (
    <View>
      <FieldLabel label="Brand (optional)" />
      <TouchableOpacity
        activeOpacity={0.8}
        disabled={disabled}
        onPress={() => { setOpen(true); if (failed) load(); }}
        accessibilityRole="button"
        accessibilityLabel={`Brand: ${shown || 'none'}. Tap to choose`}
        style={[s.field, disabled && { opacity: 0.5 }]}
      >
        <Tags size={18} color={colors.textSecondary} />
        <AppText style={[s.fieldText, !shown && { color: colors.textMuted }]} numberOfLines={1}>{shown || 'No brand'}</AppText>
        <ChevronDown size={18} color={colors.textSecondary} />
      </TouchableOpacity>

      <Modal visible={open} transparent animationType="slide" onRequestClose={close} statusBarTranslucent>
        <Pressable style={s.backdrop} onPress={close} accessibilityLabel="Close" />
        <View style={[s.sheet, { paddingBottom: insets.bottom + 12 }]}>
          <View style={s.head}>
            <AppText style={s.title}>Choose a brand</AppText>
            <TouchableOpacity onPress={close} accessibilityLabel="Close" hitSlop={10} style={s.x}><X size={20} color={colors.textSecondary} /></TouchableOpacity>
          </View>
          {brands.length > 7 ? (
            <View style={s.search}>
              <Search size={16} color={colors.textSecondary} />
              <TextInput value={q} onChangeText={setQ} placeholder="Search brands" placeholderTextColor={colors.textMuted} style={s.searchInput} autoCorrect={false} accessibilityLabel="Search brands" />
            </View>
          ) : null}
          <TouchableOpacity style={s.row} activeOpacity={0.7} onPress={() => choose('')} accessibilityRole="radio" accessibilityState={{ selected: !value }}>
            <View style={s.logoBox}><X size={16} color={colors.textMuted} /></View>
            <AppText style={[s.rowText, { color: colors.textSecondary }]}>No brand</AppText>
            {!value ? <Check size={18} color={colors.primary} /> : null}
          </TouchableOpacity>
          {loading && !brands.length ? (
            <View style={s.state}><ActivityIndicator color={colors.primary} /><AppText style={s.stateText}>Loading brands…</AppText></View>
          ) : failed && !brands.length ? (
            <View style={s.state}>
              <AppText style={s.stateText}>{failed}</AppText>
              <TouchableOpacity onPress={load} style={s.retry} accessibilityRole="button"><AppText style={s.retryText}>Try again</AppText></TouchableOpacity>
            </View>
          ) : !brands.length ? (
            <View style={s.state}><AppText style={s.stateText}>No brands yet. The admin adds them; they will show here.</AppText></View>
          ) : (
            <FlatList
              data={list}
              keyExtractor={b => b.id}
              keyboardShouldPersistTaps="handled"
              style={{ maxHeight: 360 }}
              ListEmptyComponent={<View style={s.state}><AppText style={s.stateText}>No brand matches “{q}”.</AppText></View>}
              renderItem={({ item: b }) => (
                <TouchableOpacity style={s.row} activeOpacity={0.7} onPress={() => choose(b.id)} accessibilityRole="radio" accessibilityState={{ selected: b.id === value }}>
                  <View style={s.logoBox}>{b.logo ? <Image source={{ uri: imageUri(b.logo) }} style={s.logo} resizeMode="contain" /> : <Tags size={16} color={colors.textMuted} />}</View>
                  <AppText style={s.rowText} numberOfLines={1}>{b.name}</AppText>
                  {b.id === value ? <Check size={18} color={colors.primary} /> : null}
                </TouchableOpacity>
              )}
            />
          )}
        </View>
        <ToastOverlay />
      </Modal>
    </View>
  );
}

const createStyles = colors => StyleSheet.create({
  field: { flexDirection: 'row', alignItems: 'center', minHeight: 52, borderWidth: 1, borderColor: colors.cardBorder, borderRadius: radius.md, backgroundColor: colors.cardBg, paddingHorizontal: 14, marginBottom: 12 },
  fieldText: { flex: 1, marginHorizontal: 10, color: colors.text, fontSize: fs.body, fontWeight: fw.semibold },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)' },
  sheet: { backgroundColor: colors.surface, borderTopLeftRadius: 20, borderTopRightRadius: 20, paddingTop: 14 },
  head: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 18, marginBottom: 6 },
  title: { flex: 1, color: colors.text, fontSize: fs.amount, fontWeight: fw.bold },
  x: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', marginRight: -10 },
  search: { flexDirection: 'row', alignItems: 'center', marginHorizontal: 18, marginBottom: 6, paddingHorizontal: 12, borderWidth: 1, borderColor: colors.cardBorder, borderRadius: radius.md, backgroundColor: colors.cardBg },
  searchInput: { flex: 1, minHeight: 44, marginLeft: 8, color: colors.text, fontSize: fs.body },
  row: { flexDirection: 'row', alignItems: 'center', minHeight: 56, paddingHorizontal: 18 },
  logoBox: { width: 36, height: 36, borderRadius: 18, backgroundColor: colors.cardBg, borderWidth: 1, borderColor: colors.cardBorder, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  logo: { width: 30, height: 30 },
  rowText: { flex: 1, marginHorizontal: 12, color: colors.text, fontSize: fs.body, fontWeight: fw.semibold },
  state: { alignItems: 'center', paddingVertical: 28, paddingHorizontal: 24 },
  stateText: { color: colors.textSecondary, fontSize: fs.secondary, textAlign: 'center', marginTop: 8 },
  retry: { marginTop: 12, minHeight: 44, paddingHorizontal: 20, justifyContent: 'center', borderRadius: radius.md, borderWidth: 1, borderColor: colors.primary },
  retryText: { color: colors.primary, fontSize: fs.secondary, fontWeight: fw.bold },
});
