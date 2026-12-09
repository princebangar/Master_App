import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Modal, Platform, ScrollView, StyleSheet, TouchableOpacity, View } from 'react-native';
import Switch from './MaterialSwitch';
import AppText from './AppText';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import useKeyboardHeight from '../utils/useKeyboardHeight';
import { Image as ImageIcon, MapPin, Store, Truck, User, UtensilsCrossed } from 'lucide-react-native';
import { radius, useTheme } from '../theme';
import { MINT, MINT_DARK } from './InvKit';
import { useRestaurant } from '../context/RestaurantContext';
import { uploadOutletImage } from '../api/restaurant';
import { pickPhoto } from '../utils/pickPhoto';
import MapPicker, { LocationSummary } from './MapPicker';
import { FormBar, FormHeader, FormSection, SquarePhotos } from './FormKit';
import { Button, Chip, Field } from '../screens/auth/ui';
import TimeField from './TimeField';
import { fs, lh, fw } from '../theme/typography';
import { ToastOverlay } from '../context/ToastContext';

/*
 * The Add-outlet form. The same fields as the admin panel's outlet form (Backend-v2 restaurants/outletForm.js), so an outlet reads the same
 * wherever it was made: name, restaurant, pin, zone, address, city, pincode, owner, contact, photos, veg, hours, days, radius, delivery time.
 * The owner phone is the login number and is locked; the zone is found by the server from the pin. The admin approves a new outlet first.
 */

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const DAYS = [['Mon', 'Monday'], ['Tue', 'Tuesday'], ['Wed', 'Wednesday'], ['Thu', 'Thursday'], ['Fri', 'Friday'], ['Sat', 'Saturday'], ['Sun', 'Sunday']];
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const digits = (v, max) => String(v || '').replace(/\D/g, '').slice(0, max);
const str = v => (v === null || v === undefined ? '' : String(v));
const isLocal = v => v && typeof v !== 'string';
const MAX_PHOTOS = 10;

/** The form as it opens: owner and timings come from the outlet that is open, everything about the place is blank. */
const initial = (profile, od) => ({
  outletName: '', latitude: null, longitude: null, formattedAddress: '', addressLine1: '', area: '', city: '', state: '', pincode: '',
  ownerName: profile?.ownerName || '', ownerEmail: profile?.email || '', ownerPhone: digits(profile?.phone, 12).slice(-10),
  contactNumber: '', mainImage: null, images: [], isVeg: od?.isVeg === true,
  openingTime: od?.openingTime || '', closingTime: od?.closingTime || '', openDays: od?.openDays?.length ? od.openDays : [],
  deliveryRadiusKm: str(od?.deliveryRadiusKm), estimatedDeliveryTimeMinutes: str(od?.estimatedDeliveryTimeMinutes),
});

/** Same rules as the server, so a mistake is caught before anything is uploaded. */
function check(f) {
  const e = {};
  if (f.outletName.trim().length < 2) e.outletName = 'Enter the outlet name.';
  if (f.latitude === null) e.location = 'Pin the outlet on the map.';
  if (f.addressLine1.trim().length < 3) e.addressLine1 = 'Enter the address.';
  if (f.city.trim().length < 2) e.city = 'Enter the city.';
  if (!/^[1-9]\d{5}$/.test(f.pincode)) e.pincode = f.pincode.length < 6 ? `PIN code must be 6 digits (${f.pincode.length}/6)` : 'Enter a valid 6-digit PIN code';
  if (f.ownerName.trim().length < 2) e.ownerName = 'Enter the owner name.';
  if (f.ownerEmail.trim() && !EMAIL.test(f.ownerEmail.trim())) e.ownerEmail = 'Enter a valid email.';
  if (!/^\d{10,14}$/.test(f.ownerPhone)) e.ownerPhone = 'Owner phone is missing. Sign in again.';
  if (f.contactNumber && !/^\d{10,14}$/.test(f.contactNumber)) e.contactNumber = `Phone number must be 10 to 14 digits (${f.contactNumber.length} entered)`;
  if (!HHMM.test(f.openingTime)) e.openingTime = 'Use 24-hour time like 09:30.';
  if (!HHMM.test(f.closingTime)) e.closingTime = 'Use 24-hour time like 23:00.';
  if (HHMM.test(f.openingTime) && f.openingTime === f.closingTime) e.closingTime = 'Closing time cannot be the same as opening time.';
  if (!f.openDays.length) e.openDays = 'Choose at least one open day.';
  const r = Number(f.deliveryRadiusKm);
  if (f.deliveryRadiusKm === '' || !Number.isFinite(r) || r < 0.5 || r > 100) e.deliveryRadiusKm = 'Between 0.5 and 100 km.';
  const m = Number(f.estimatedDeliveryTimeMinutes);
  if (f.estimatedDeliveryTimeMinutes === '' || !Number.isInteger(m) || m < 5 || m > 180) e.estimatedDeliveryTimeMinutes = 'Between 5 and 180 minutes.';
  return e;
}

function ReadOnly({ label, value, hint, s }) {
  return (
    <View>
      <AppText style={s.label}>{label}</AppText>
      <View style={s.readOnly}><AppText style={s.readOnlyText} numberOfLines={1}>{value || '–'}</AppText></View>
      {!!hint && <AppText style={s.hint}>{hint}</AppText>}
    </View>
  );
}

/** Full-screen form: add another outlet. It is sent to the admin and waits as pending; nothing opens until it is approved. */
export default function AddOutletSheet({ visible, onClose }) {
  const { colors, isDark } = useTheme();
  const insets = useSafeAreaInsets();
  const kb = useKeyboardHeight();
  const s = useMemo(() => createStyles(colors, isDark), [colors, isDark]);
  const { addOutlet, profile, outlet } = useRestaurant();
  const [f, setF] = useState(() => initial(profile, outlet?.data));
  const [errors, setErrors] = useState({});
  const [serverError, setServerError] = useState('');
  const [mapOpen, setMapOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const scroller = useRef(null);

  // A fresh form each time it opens (the profile may have loaded since).
  useEffect(() => {
    if (visible) { setF(initial(profile, outlet?.data)); setErrors({}); setServerError(''); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  const set = (k, v) => { setF(p => ({ ...p, [k]: v })); setErrors(p => (p[k] ? { ...p, [k]: undefined } : p)); };
  const toggleDay = d => set('openDays', f.openDays.includes(d) ? f.openDays.filter(x => x !== d) : [...f.openDays, d]);

  const onMapConfirm = p => {
    setF(prev => ({
      ...prev,
      latitude: p.latitude,
      longitude: p.longitude,
      formattedAddress: p.address || prev.formattedAddress,
      addressLine1: prev.addressLine1.trim() ? prev.addressLine1 : (p.address || '').split(',').slice(0, 2).join(',').trim(),
      city: prev.city.trim() ? prev.city : p.city,
      state: prev.state.trim() ? prev.state : p.state,
      pincode: prev.pincode ? prev.pincode : digits(p.pincode, 10),
    }));
    setErrors(p => ({ ...p, location: undefined }));
    setMapOpen(false);
  };

  const addPhoto = key => async source => {
    const a = await pickPhoto(source);
    if (!a?.uri) return;
    if (key === 'mainImage') set('mainImage', a);
    else set('images', [...f.images, a].slice(0, MAX_PHOTOS));
  };

  const submit = async () => {
    if (sendingRef.current) return;
    const e = check(f);
    setErrors(e);
    setServerError('');
    if (Object.keys(e).length) { scroller.current?.scrollTo({ y: 0, animated: true }); return; }
    sendingRef.current = true;
    setSending(true);
    try {
      // Photos first: a failed upload stops here, before anything is sent.
      const up = v => (isLocal(v) ? uploadOutletImage(v) : v);
      const [mainImage, images] = await Promise.all([f.mainImage ? up(f.mainImage) : '', Promise.all(f.images.map(up))]);
      const t = v => String(v || '').trim();
      const body = {
        outletName: t(f.outletName), addressLine1: t(f.addressLine1), city: t(f.city), pincode: f.pincode,
        ...(t(f.area) ? { area: t(f.area) } : {}), ...(t(f.state) ? { state: t(f.state) } : {}),
        ...(f.formattedAddress ? { formattedAddress: f.formattedAddress } : {}),
        latitude: f.latitude, longitude: f.longitude,
        ownerName: t(f.ownerName), ownerPhone: f.ownerPhone, ...(t(f.ownerEmail) ? { ownerEmail: t(f.ownerEmail) } : {}),
        ...(f.contactNumber ? { contactNumber: f.contactNumber } : {}),
        ...(mainImage ? { mainImage } : {}), images, isVeg: f.isVeg,
        openingTime: f.openingTime, closingTime: f.closingTime, openDays: f.openDays,
        deliveryRadiusKm: Number(f.deliveryRadiusKm), estimatedDeliveryTimeMinutes: Number(f.estimatedDeliveryTimeMinutes),
      };
      const res = await addOutlet(body);
      if (res === true) onClose();
      else { setServerError(typeof res === 'string' ? res : 'Could not add the outlet. Try again.'); scroller.current?.scrollTo({ y: 0, animated: true }); }
    } catch (err) {
      setServerError(err?.message || 'Could not upload the photos. Try again.');
      scroller.current?.scrollTo({ y: 0, animated: true });
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={sending ? undefined : onClose} statusBarTranslucent>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={s.screen}>
        <FormHeader title="Add Outlet" onBack={onClose} disabled={sending} />

        <ScrollView ref={scroller} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} contentContainerStyle={s.content}>
          <View style={s.notice}>
            <AppText style={s.noticeTitle}>New outlets go to the admin first</AppText>
            <AppText style={s.noticeText}>The admin approves a new outlet before it can take orders.</AppText>
          </View>
          {!!serverError && (
            <View style={s.errBox}><AppText style={s.errBoxText}>{serverError}</AppText></View>
          )}

          <FormSection icon={Store} title="Outlet">
            <Field label="Outlet name" required placeholder="e.g. Vijay Nagar" value={f.outletName} onChangeText={t => set('outletName', t)} error={errors.outletName} />
            <ReadOnly s={s} label="Restaurant" value={profile?.name} hint="The outlet is added under this restaurant." />
            <ReadOnly s={s} label="Outlet code" value="Assigned after approval (OUT-001, OUT-002 ...)" />
          </FormSection>

          <FormSection icon={MapPin} title="Location">
            {f.latitude !== null ? (
              <LocationSummary latitude={f.latitude} longitude={f.longitude} address={f.formattedAddress} onPress={() => setMapOpen(true)} />
            ) : (
              <Button mode="outlined" icon={({ color, size }) => <MapPin color={color} size={size} />} title="Pin on the map" onPress={() => setMapOpen(true)} error={!!errors.location} style={{ marginTop: 10 }} />
            )}
            {!!errors.location && <AppText style={s.err}>{errors.location}</AppText>}
            <ReadOnly s={s} label="Zone" value="Found from the pin when you send" />
            <Field label="Address (shop no., building, street)" required placeholder="Shop no., building, street" value={f.addressLine1} onChangeText={t => set('addressLine1', t)} error={errors.addressLine1} />
            <View style={s.row}>
              <View style={s.col}><Field label="City" required placeholder="e.g. Indore" value={f.city} onChangeText={t => set('city', t)} error={errors.city} /></View>
              <View style={s.col}><Field label="Pincode" required placeholder="e.g. 452001" value={f.pincode} onChangeText={t => set('pincode', t)} kind="pin" error={errors.pincode} /></View>
            </View>
          </FormSection>

          <FormSection icon={User} title="Owner and Contact">
            <Field label="Owner name" required value={f.ownerName} onChangeText={t => set('ownerName', t)} error={errors.ownerName} />
            <Field label="Owner email" placeholder="name@example.com" value={f.ownerEmail} onChangeText={t => set('ownerEmail', t)} keyboardType="email-address" autoCapitalize="none" error={errors.ownerEmail} />
            <ReadOnly s={s} label="Owner phone" value={f.ownerPhone} hint="This is your login number, so it cannot change." />
            {!!errors.ownerPhone && <AppText style={s.err}>{errors.ownerPhone}</AppText>}
            <Field label="Outlet contact number" placeholder="Phone customers and riders can call" value={f.contactNumber} onChangeText={t => set('contactNumber', digits(t, 14))} keyboardType="number-pad" maxLength={14} error={errors.contactNumber} />
          </FormSection>

          <FormSection icon={ImageIcon} title="Photos">
            <SquarePhotos label="Outlet main image" sheetTitle="Outlet main image" items={f.mainImage ? [f.mainImage] : []} max={1} onAdd={addPhoto('mainImage')} onRemove={() => set('mainImage', null)} />
            <SquarePhotos label="More photos" sheetTitle="Add photos" items={f.images} max={MAX_PHOTOS} onAdd={addPhoto('images')} onRemove={i => set('images', f.images.filter((_, idx) => idx !== i))} hint={`Up to ${MAX_PHOTOS} photos.`} />
          </FormSection>

          <FormSection icon={UtensilsCrossed} title="Food and Timings">
            <View style={s.switchRow}>
              <View style={{ flex: 1 }}>
                <AppText style={s.switchTitle}>Pure veg outlet</AppText>
                <AppText style={s.hint}>Turn on only if every dish is vegetarian.</AppText>
              </View>
              <Switch value={f.isVeg} onValueChange={v => set('isVeg', v)} trackColor={{ false: colors.cardBorder, true: colors.success }} thumbColor="#FFFFFF" accessibilityLabel="Pure veg outlet" />
            </View>
            <View style={s.row}>
              <View style={s.col}><TimeField required label="Opening time" value={f.openingTime} onChange={t => set('openingTime', t)} fallback="09:00" error={errors.openingTime} /></View>
              <View style={s.col}><TimeField required label="Closing time" value={f.closingTime} onChange={t => set('closingTime', t)} fallback="23:00" error={errors.closingTime} /></View>
            </View>
            <AppText style={s.label}>Open days</AppText>
            <View style={s.chips}>
              {DAYS.map(([short, full]) => <Chip key={full} label={short} on={f.openDays.includes(full)} onPress={() => toggleDay(full)} />)}
              <Chip label="All days" on={f.openDays.length === 7} onPress={() => set('openDays', f.openDays.length === 7 ? [] : DAYS.map(d => d[1]))} />
            </View>
            {!!errors.openDays && <AppText style={s.err}>{errors.openDays}</AppText>}
          </FormSection>

          <FormSection icon={Truck} title="Delivery">
            <View style={s.row}>
              <View style={s.col}><Field label="Delivery radius (km)" required placeholder="e.g. 5" value={f.deliveryRadiusKm} onChangeText={t => set('deliveryRadiusKm', t)} kind="decimal" maxLength={5} error={errors.deliveryRadiusKm} /></View>
              <View style={s.col}><Field label="Delivery time (min)" required placeholder="e.g. 35" value={f.estimatedDeliveryTimeMinutes} onChangeText={t => set('estimatedDeliveryTimeMinutes', t)} kind="int" maxLength={3} error={errors.estimatedDeliveryTimeMinutes} /></View>
            </View>
          </FormSection>

          <View style={s.note}>
            <AppText style={s.noteText}>Status: Pending approval. Once approved it appears in your list, and you can switch it online or offline.</AppText>
          </View>
        </ScrollView>
        <FormBar bottom={kb > 0 ? kb : insets.bottom}>
          <Button title="Send for approval" loadingTitle="Sending..." onPress={submit} loading={sending} />
        </FormBar>
      </KeyboardAvoidingView>

      <MapPicker
        visible={mapOpen}
        title="Outlet Location"
        initial={f.latitude !== null ? { latitude: f.latitude, longitude: f.longitude } : null}
        onClose={() => setMapOpen(false)}
        onConfirm={onMapConfirm}
      />
      <ToastOverlay />
    </Modal>
  );
}

const createStyles = (colors, isDark) => {
  const mint = isDark ? MINT_DARK : MINT;
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: colors.bg },
    content: { padding: 16, paddingBottom: 130 },
    notice: { backgroundColor: mint.softer, borderRadius: 22, padding: 16, marginBottom: 16, borderWidth: 1, borderColor: mint.line },
    noticeTitle: { color: mint.deep, fontWeight: fw.semibold, fontSize: fs.cardTitle },
    noticeText: { color: colors.textSecondary, fontSize: fs.secondary, marginTop: 4, lineHeight: lh.secondary },
    label: { color: colors.textSecondary, fontSize: fs.secondary, fontWeight: fw.semibold, marginTop: 16, marginBottom: 6 },
    hint: { color: colors.textMuted, fontSize: fs.label, marginTop: 4 },
    row: { flexDirection: 'row', gap: 12 },
    col: { flex: 1 },
    readOnly: { minHeight: 47, justifyContent: 'center', paddingHorizontal: 14, borderRadius: radius.md, borderWidth: 1, borderColor: colors.cardBorder, backgroundColor: colors.surfaceLight },
    readOnlyText: { color: colors.textSecondary, fontSize: fs.cardTitle },
    pin: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 48, marginTop: 10, paddingHorizontal: 14, borderRadius: radius.md, borderWidth: 1, borderColor: colors.cardBorder, backgroundColor: colors.cardBg },
    pinText: { color: colors.primary, fontSize: fs.cardTitle, fontWeight: fw.semibold },
    err: { color: colors.danger, fontSize: fs.label, marginTop: 4 },
    chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    switchRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 12 },
    switchTitle: { color: colors.text, fontSize: fs.cardTitle, fontWeight: fw.semibold },
    errBox: { backgroundColor: colors.dangerLight, borderRadius: 18, padding: 14, marginBottom: 16 },
    errBoxText: { color: colors.danger, fontSize: fs.body, fontWeight: fw.semibold, lineHeight: lh.body },
    note: { backgroundColor: mint.softer, borderRadius: 18, padding: 14, marginBottom: 8, borderWidth: 1, borderColor: mint.line },
    noteText: { color: mint.deep, fontSize: fs.secondary, fontWeight: fw.semibold, lineHeight: lh.secondary },
  });
};
