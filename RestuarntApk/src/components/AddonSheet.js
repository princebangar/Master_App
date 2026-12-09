import React, { useEffect, useMemo, useRef, useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, TouchableOpacity, View } from 'react-native';
import { Alert } from './AppAlert';
import AppText from './AppText';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import useKeyboardHeight from '../utils/useKeyboardHeight';
import { X } from 'lucide-react-native';
import { radius, useTheme } from '../theme';
import { useRestaurant } from '../context/RestaurantContext';
import { uploadOutletImage } from '../api/restaurant';
import { pickPhoto } from '../utils/pickPhoto';
import { imageUri } from '../utils/imageUri';
import OutletTargets from './OutletTargets';
import PhotoPick from './PhotoPick';
import { Button, Field } from '../screens/auth/ui';

import { decimalOnly, digitsOnly } from '../utils/inputRules';
import { fs, lh, fw } from '../theme/typography';
import { ToastOverlay } from '../context/ToastContext';
const money = v => decimalOnly(v, 6, 2);

/** Bottom sheet: add an add-on (an extra a customer can add to a dish), or change one. It goes to the admin; an approved one keeps selling as it is meanwhile. */
export default function AddonSheet({ visible, onClose, addon }) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const kb = useKeyboardHeight();
  const s = useMemo(() => createStyles(colors), [colors]);
  const { saveAddon } = useRestaurant();
  const editing = !!addon;
  const [f, setF] = useState({ name: '', price: '', description: '', image: '' });
  const [errors, setErrors] = useState({});
  const [outletIds, setOutletIds] = useState([]);
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);

  useEffect(() => {
    if (!visible) return;
    setF({ name: addon?.name || '', price: addon ? String(addon.price || '') : '', description: addon?.description || '', image: addon?.image || '' });
    setErrors({});
    setOutletIds([]);
  }, [visible, addon]);

  const set = (k, v) => { setF(p => ({ ...p, [k]: v })); setErrors(p => ({ ...p, [k]: undefined })); };

  const submit = async () => {
    if (sendingRef.current) return;
    const e = {};
    if (f.name.trim().length < 2) e.name = 'Enter the add-on name.';
    if (!(Number(f.price) >= 0) || f.price === '') e.price = 'Enter a price (0 for free).';
    setErrors(e);
    if (Object.keys(e).length) return;
    sendingRef.current = true;
    setSending(true);
    try {
      let image = f.image;
      if (image && typeof image !== 'string') image = await uploadOutletImage(image); // a failed upload stops here, before anything is saved
      const body = { name: f.name.trim(), price: Number(f.price), description: f.description.trim(), image: image || '' };
      const r = await saveAddon(addon?.id, body, editing ? null : (outletIds === 'all' || outletIds.length ? outletIds : null));
      if (!r.ok) return;
      const failed = (r.copies || []).filter(c => !c.ok);
      if (failed.length) Alert.alert('Some outlets were skipped', failed.map(c => `${c.name}: ${c.error}`).join('\n'));
      onClose();
    } catch (err) {
      Alert.alert('Could not upload the photo', err?.message || 'Try again.');
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={sending ? undefined : onClose} statusBarTranslucent>
      <Pressable style={s.backdrop} onPress={sending ? undefined : onClose} accessibilityLabel="Close" />
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={[s.wrap, { paddingBottom: kb }]} pointerEvents="box-none">
        <View style={[s.sheet, { paddingBottom: kb > 0 ? 12 : Math.max(insets.bottom, 12) + 8 }]}>
          <View style={s.grab} />
          <View style={s.titleRow}>
            <AppText style={s.title}>{editing ? 'Edit Add-on' : 'New Add-on'}</AppText>
            <TouchableOpacity onPress={onClose} disabled={sending} style={s.close} accessibilityRole="button" accessibilityLabel="Close"><X color={colors.textSecondary} size={18} /></TouchableOpacity>
          </View>
          <AppText style={s.sub}>{editing && addon?.published ? `Customers keep paying ₹${addon.published.price} for it until the admin approves your change. On / off applies at once.` : 'The admin approves an add-on before customers can add it to a dish.'}</AppText>
          <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} style={{ flexGrow: 0 }}>
            <Field required label="Add-on name" placeholder="e.g. Extra cheese" value={f.name} onChangeText={t => set('name', t)} error={errors.name} />
            <Field required label="Price (₹)" placeholder="e.g. 30" value={f.price} onChangeText={t => set('price', money(t))} keyboardType="decimal-pad" error={errors.price} />
            <Field label="Description (optional)" placeholder="What it is" value={f.description} onChangeText={t => set('description', t.slice(0, 500))} />
            <PhotoPick label="Photo (optional)" value={f.image ? { uri: typeof f.image === 'string' ? imageUri(f.image) : f.image.uri } : null} onPick={async src => { const a = await pickPhoto(src); if (a?.uri) set('image', a); }} />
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
    sub: { color: colors.textSecondary, fontSize: fs.secondary, marginBottom: 6, lineHeight: lh.secondary },
  });
