import React, { useEffect, useMemo, useRef, useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, TouchableOpacity, View } from 'react-native';
import AppText from './AppText';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import useKeyboardHeight from '../utils/useKeyboardHeight';
import { X } from 'lucide-react-native';
import { radius, useTheme } from '../theme';
import { Button, Chip, Field } from '../screens/auth/ui';
import MapPicker, { LocationSummary } from './MapPicker';
import { fs, fw } from '../theme/typography';
import { ToastOverlay } from '../context/ToastContext';

const PRESETS = [2, 3, 5, 8, 10, 15];
const MIN_KM = 0.5;
const MAX_KM = 30;

/**
 * Bottom sheet to add or change a delivery zone (a circle: centre pin + radius).
 * `onSubmit(body)` must resolve to null on success, or to an error message string on failure.
 */
export default function ZoneSheet({ visible, onClose, zone, onSubmit }) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const kb = useKeyboardHeight();
  const s = useMemo(() => createStyles(colors), [colors]);
  const editing = !!zone;
  const [name, setName] = useState('');
  const [area, setArea] = useState('');
  const [pin, setPin] = useState(null); // { latitude, longitude, address }
  const [km, setKm] = useState('5');
  const [errors, setErrors] = useState({});
  const [serverError, setServerError] = useState('');
  const [mapOpen, setMapOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);

  useEffect(() => {
    if (!visible) return;
    setName(zone?.name || '');
    setArea(zone?.serviceLocation || '');
    setPin(zone && zone.latitude != null ? { latitude: zone.latitude, longitude: zone.longitude, address: zone.serviceLocation || '' } : null);
    setKm(zone?.radiusKm != null ? String(zone.radiusKm) : '5');
    setErrors({});
    setServerError('');
  }, [visible, zone]);

  const kmNum = Number(km);
  const clear = k => { setErrors(e => ({ ...e, [k]: undefined })); setServerError(''); };

  const submit = async () => {
    if (sendingRef.current) return;
    const e = {};
    if (name.trim().length < 2) e.name = 'Enter a zone name.';
    if (!area.trim()) e.area = 'Enter the area or city.';
    if (!pin) e.pin = 'Pick the centre of the zone on the map.';
    if (!km.trim() || !isFinite(kmNum) || kmNum < MIN_KM || kmNum > MAX_KM) e.km = `Radius must be between ${MIN_KM} and ${MAX_KM} km.`;
    setErrors(e);
    if (Object.keys(e).length) return;
    sendingRef.current = true;
    setSending(true);
    let err = null;
    try {
      err = await onSubmit({ name: name.trim(), serviceLocation: area.trim(), latitude: pin.latitude, longitude: pin.longitude, radiusKm: kmNum });
    } catch (ex) {
      err = ex?.message || 'Could not save the zone. Try again.';
    }
    sendingRef.current = false;
    setSending(false);
    if (err) setServerError(err);
  };

  const live = editing && zone?.approvalStatus === 'approved';

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={sending ? undefined : onClose} statusBarTranslucent>
      <Pressable style={s.backdrop} onPress={sending ? undefined : onClose} accessibilityLabel="Close" />
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={[s.wrap, { paddingBottom: kb }]} pointerEvents="box-none">
        <View style={[s.sheet, { paddingBottom: kb > 0 ? 12 : Math.max(insets.bottom, 12) + 8 }]}>
          <View style={s.grab} />
          <View style={s.titleRow}>
            <AppText style={s.title}>{editing ? 'Edit Zone' : 'Add Zone'}</AppText>
            <TouchableOpacity onPress={onClose} disabled={sending} style={s.close} accessibilityRole="button" accessibilityLabel="Close">
              <X color={colors.textSecondary} size={18} />
            </TouchableOpacity>
          </View>
          <AppText style={s.sub}>
            {live ? 'The zone keeps serving as it is until the admin approves your change.' : 'The admin approves a zone before you can place an outlet in it.'}
          </AppText>
          <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} style={{ flexGrow: 0 }}>
            <Field required label="Zone name" placeholder="e.g. Vijay Nagar" value={name} onChangeText={t => { setName(t); clear('name'); }} error={errors.name} />
            <Field required label="Area / city" placeholder="e.g. Indore" value={area} onChangeText={t => { setArea(t); clear('area'); }} error={errors.area} />

            <AppText style={s.label}>Centre of the zone</AppText>
            {pin ? (
              <LocationSummary latitude={pin.latitude} longitude={pin.longitude} address={pin.address} onPress={() => setMapOpen(true)} />
            ) : (
              <Button mode="outlined" title="Pick on map" onPress={() => setMapOpen(true)} error={!!errors.pin} style={{ marginTop: 10 }} />
            )}
            {!!errors.pin && <AppText style={s.err}>{errors.pin}</AppText>}

            <AppText style={s.label}>Radius</AppText>
            <View style={s.chips}>
              {PRESETS.map(p => <Chip key={p} label={`${p} km`} on={kmNum === p} onPress={() => { setKm(String(p)); clear('km'); }} />)}
            </View>
            <Field required placeholder="Radius in km" value={km} kind="decimal" maxLength={6} onChangeText={t => { setKm(t); clear('km'); }} error={errors.km} style={{ marginTop: 0 }} />

            {!!serverError && <AppText style={[s.err, { marginTop: 12, fontSize: fs.secondary }]}>{serverError}</AppText>}
            <View style={{ height: 16 }} />
            <Button title={editing ? (live ? 'Send changes for approval' : 'Save zone') : 'Send for approval'} loadingTitle="Sending..." onPress={submit} loading={sending} />
          </ScrollView>
        </View>
      </KeyboardAvoidingView>

      <MapPicker
        visible={mapOpen}
        title="Zone Centre"
        initial={pin ? { latitude: pin.latitude, longitude: pin.longitude } : null}
        onClose={() => setMapOpen(false)}
        onConfirm={r => {
          setMapOpen(false);
          setPin({ latitude: r.latitude, longitude: r.longitude, address: r.address || [r.city, r.state].filter(Boolean).join(', ') });
          if (!area.trim() && r.city) setArea(r.city);
          clear('pin');
        }}
      />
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
    chips: { flexDirection: 'row', flexWrap: 'wrap' },
    pick: { minHeight: 48, borderRadius: radius.md, borderWidth: 1, borderStyle: 'dashed', borderColor: colors.primary, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.primaryLight },
    pickText: { color: colors.primary, fontWeight: fw.semibold, fontSize: fs.body },
    err: { color: colors.danger, fontSize: fs.label, marginTop: 6 },
  });
