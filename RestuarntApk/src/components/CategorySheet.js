import React, { useEffect, useMemo, useRef, useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, TouchableOpacity, View } from 'react-native';
import { Alert } from './AppAlert';
import AppText from './AppText';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import useKeyboardHeight from '../utils/useKeyboardHeight';
import { X } from 'lucide-react-native';
import { radius, useTheme } from '../theme';
import { useRestaurant } from '../context/RestaurantContext';
import OutletTargets from './OutletTargets';
import { Button, Chip, Field } from '../screens/auth/ui';
import { fs, fw } from '../theme/typography';
import { useVocab } from '../utils/vertical';
import { pickPhoto } from '../utils/pickPhoto';
import { imageUri } from '../utils/imageUri';
import { uploadOutletImage } from '../api/restaurant';
import PhotoPick from './PhotoPick';
import { ToastOverlay } from '../context/ToastContext';

const SCOPES = [['Both', 'Veg and non-veg'], ['Veg', 'Veg only'], ['Non-Veg', 'Non-veg only']];

/** Bottom sheet: add a category, or change one of the owner's own. Either way it goes to the admin; a live one keeps showing as it is meanwhile. */
export default function CategorySheet({ visible, onClose, category }) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const kb = useKeyboardHeight();
  const s = useMemo(() => createStyles(colors), [colors]);
  const { saveCategory } = useRestaurant();
  const { vegControls } = useVocab(); // a store (Quick Commerce) sells goods, not cooked food: no veg / non-veg on its categories
  const editing = !!category;
  const [name, setName] = useState('');
  const [scope, setScope] = useState('Both');
  const [image, setImage] = useState(null); // a link already on file (string), or a photo picked now ({ uri, ... })
  const [outletIds, setOutletIds] = useState([]);
  const [error, setError] = useState('');
  const [photoError, setPhotoError] = useState('');
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);

  useEffect(() => {
    if (!visible) return;
    setName(category?.name || '');
    setScope(category?.foodTypeScope || 'Both');
    setImage(category?.image || null);
    setOutletIds([]);
    setError('');
    setPhotoError('');
  }, [visible, category]);

  const submit = async () => {
    if (sendingRef.current) return;
    if (name.trim().length < 2) { setError('Enter the category name.'); return; }
    if (!image) { setPhotoError('Add a category photo.'); return; }
    sendingRef.current = true;
    setSending(true);
    const body = { name: name.trim(), foodTypeScope: vegControls ? scope : 'Both' };
    if (image && typeof image !== 'string') {
      try { body.image = await uploadOutletImage(image); } catch (e) { sendingRef.current = false; setSending(false); setError(e?.message || 'Could not upload the photo. Try again.'); return; } // a failed upload stops here, before anything is saved
    }
    const r = await saveCategory(category?.id, body, editing ? null : (outletIds === 'all' || outletIds.length ? outletIds : null));
    sendingRef.current = false;
    setSending(false);
    if (!r.ok) return;
    const failed = (r.copies || []).filter(c => !c.ok);
    if (failed.length) Alert.alert('Some outlets were skipped', failed.map(c => `${c.name}: ${c.error}`).join('\n'));
    onClose();
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={sending ? undefined : onClose} statusBarTranslucent>
      <Pressable style={s.backdrop} onPress={sending ? undefined : onClose} accessibilityLabel="Close" />
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={[s.wrap, { paddingBottom: kb }]} pointerEvents="box-none">
        <View style={[s.sheet, { paddingBottom: kb > 0 ? 12 : Math.max(insets.bottom, 12) + 8 }]}>
          <View style={s.grab} />
          <View style={s.titleRow}>
            <AppText style={s.title}>{editing ? 'Edit Category' : 'New Category'}</AppText>
            <TouchableOpacity onPress={onClose} disabled={sending} style={s.close} accessibilityRole="button" accessibilityLabel="Close"><X color={colors.textSecondary} size={18} /></TouchableOpacity>
          </View>
          <AppText style={s.sub}>{editing && category?.approvalStatus === 'approved' ? 'Customers keep seeing the current category until the admin approves your change.' : 'The admin approves a category before it shows to customers.'}</AppText>
          <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} style={{ flexGrow: 0 }}>
            <Field required label="Category name" placeholder={vegControls ? "e.g. Thalis" : "e.g. Fruits & Vegetables"} value={name} onChangeText={t => { setName(t); setError(''); }} error={error} />
            {vegControls && (
              <>
                <AppText style={s.label}>Serves</AppText>
                <View style={s.chips}>{SCOPES.map(([k, label]) => <Chip key={k} label={label} on={scope === k} onPress={() => setScope(k)} />)}</View>
              </>
            )}
            <PhotoPick required label="Category photo" error={photoError} value={image ? { uri: typeof image === 'string' ? imageUri(image) : image.uri } : null} onPick={async src => { const a = await pickPhoto(src); if (a?.uri) { setImage(a); setPhotoError(''); } }} />
            {!editing && <OutletTargets value={outletIds} onChange={setOutletIds} active={visible} />}
            <View style={{ height: 16 }} />
            <Button title={editing ? 'Send changes for approval' : 'Send for approval'} loadingTitle="Sending..." onPress={submit} loading={sending} />
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
      <ToastOverlay />
    </Modal>
  );
}

const createStyles = colors =>
  StyleSheet.create({
    backdrop: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(0,0,0,0.45)' },
    wrap: { flex: 1, justifyContent: 'flex-end' },
    sheet: { maxHeight: '90%', backgroundColor: colors.surface, borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl, paddingHorizontal: 16, paddingTop: 10 },
    grab: { alignSelf: 'center', width: 40, height: 4, borderRadius: 2, backgroundColor: colors.cardBorder, marginBottom: 12 },
    titleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    title: { color: colors.text, fontSize: fs.amount, fontWeight: fw.bold },
    close: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', marginRight: -12 },
    sub: { color: colors.textSecondary, fontSize: fs.secondary, marginBottom: 6 },
    label: { color: colors.textSecondary, fontSize: fs.secondary, fontWeight: fw.semibold, marginTop: 16, marginBottom: 6 },
    chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  });
