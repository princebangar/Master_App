import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Platform, ScrollView, StyleSheet, View } from 'react-native';
import AppText from '../components/AppText';
import { CheckCircle2, Clock, MapPin, Phone, Store, Truck, UtensilsCrossed } from 'lucide-react-native';
import { radius, useTheme } from '../theme';
import { MINT, MINT_DARK } from '../components/InvKit';
import { Skeleton, SkeletonScreen } from '../components/Skeleton';
import { useVocab } from '../utils/vertical';
import { useRestaurant } from '../context/RestaurantContext';
import { useToast } from '../context/ToastContext';
import { fetchOutletById, saveOutlet, saveOutletById, uploadOutletImage } from '../api/restaurant';
import { pickPhoto } from '../utils/pickPhoto';
import { getCurrentCoords } from '../utils/location';
import { FormBar, FormSection, SquarePhotos } from '../components/FormKit';
import MapPicker, { LocationSummary, reverseGeocode } from '../components/MapPicker';
import { Button, Chip, Field, GhostButton } from './auth/ui';
import TimeField from '../components/TimeField';
import { fs, lh, fw } from '../theme/typography';

const DAYS = [['Mon', 'Monday'], ['Tue', 'Tuesday'], ['Wed', 'Wednesday'], ['Thu', 'Thursday'], ['Fri', 'Friday'], ['Sat', 'Saturday'], ['Sun', 'Sunday']];
const CUISINES = ['North Indian', 'South Indian', 'Chinese', 'Fast Food', 'Pizza', 'Biryani', 'Desserts', 'Beverages', 'Street Food', 'Healthy', 'Bakery', 'Cafe'];
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const MOBILE = /^[6-9]\d{9}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const srcOf = v => (typeof v === 'string' ? v : v?.uri || '');
const isLocal = v => v && typeof v !== 'string';
const digits = (v, max) => String(v || '').replace(/\D/g, '').slice(0, max);
const str = v => (v === null || v === undefined ? '' : String(v));

const fromOutlet = (o, restaurantName) => ({
  name: o?.name || restaurantName || '',
  logo: o?.logo || '',
  images: o?.images || [],
  description: o?.description || '',
  addressLine1: o?.addressLine1 || '',
  area: o?.area || '',
  city: o?.city || '',
  state: o?.state || '',
  pincode: o?.pincode || '',
  formattedAddress: o?.formattedAddress || '',
  latitude: o?.latitude ?? null,
  longitude: o?.longitude ?? null,
  openingTime: o?.openingTime || '',
  closingTime: o?.closingTime || '',
  openDays: o?.openDays || [],
  isVeg: typeof o?.isVeg === 'boolean' ? o.isVeg : null,
  cuisines: o?.cuisines || [],
  menuImages: o?.menuImages || [],
  estimatedDeliveryTimeMinutes: str(o?.estimatedDeliveryTimeMinutes),
  preparationTimeMinutes: str(o?.preparationTimeMinutes),
  deliveryRadiusKm: str(o?.deliveryRadiusKm),
  delivery: o?.fulfilment ? o.fulfilment.delivery !== false : true,
  pickup: o?.fulfilment ? o.fulfilment.pickup === true : false,
  contactNumber: o?.contactNumber || '',
  email: o?.email || '',
});

function check(f, qc) {
  const e = {};
  if (f.name.trim().length < 2) e.name = qc ? 'Enter the store name.' : 'Enter the outlet name.';
  if (f.openingTime && !HHMM.test(f.openingTime)) e.openingTime = 'Use 24-hour time like 09:30.';
  if (f.closingTime && !HHMM.test(f.closingTime)) e.closingTime = 'Use 24-hour time like 23:00.';
  if (HHMM.test(f.openingTime) && f.openingTime === f.closingTime) e.closingTime = 'Closing time cannot be the same as opening time.';
  if (f.contactNumber && !MOBILE.test(f.contactNumber)) e.contactNumber = /^\d{10}$/.test(f.contactNumber) ? 'Mobile number must start with 6, 7, 8 or 9.' : `Enter a 10-digit mobile number (${f.contactNumber.length}/10).`;
  if (f.email.trim() && !EMAIL.test(f.email.trim())) e.email = 'Enter a valid email.';
  const mins = (k, lo, hi, msg) => { if (f[k] !== '' && !(Number(f[k]) >= lo && Number(f[k]) <= hi)) e[k] = msg; };
  mins('estimatedDeliveryTimeMinutes', 5, 240, 'Between 5 and 240 minutes.');
  if (!qc) mins('preparationTimeMinutes', 1, 180, 'Between 1 and 180 minutes.');
  if (f.pincode && !/^[1-9]\d{5}$/.test(f.pincode)) e.pincode = f.pincode.length < 6 ? `PIN code must be 6 digits (${f.pincode.length}/6).` : 'Enter a valid 6-digit PIN code.';
  if (f.deliveryRadiusKm !== '' && !(Number(f.deliveryRadiusKm) > 0 && Number(f.deliveryRadiusKm) <= 100)) e.deliveryRadiusKm = 'Radius must be more than 0 and up to 100 km.';
  if (!f.delivery && !f.pickup) e.fulfilment = 'Choose delivery, pickup or both.';
  return e;
}

/** A grey label plus a grey input, in the size of a real `Field` (label margins 16 / 6, input 47 high). */
const skelField = (labelWidth, inputHeight = 47) => (
  <View>
    <Skeleton width={labelWidth} height={12} radius={4} style={{ marginTop: 16, marginBottom: 6 }} />
    <Skeleton height={inputHeight} radius={radius.md} />
  </View>
);

/** The outlet form. With `outletId` it edits that outlet of the owner (without switching to it); without, the one that is open. */
export default function OutletSetupScreen({ onNavigate, outletId }) {
  const { colors, isDark } = useTheme();
  const { showToast } = useToast() || {};
  const { profile, outlet: openOutlet, reloadOutlet } = useRestaurant();
  const V = useVocab();
  const qc = V.isQc;
  const external = !!outletId && outletId !== profile.id;
  const [remote, setRemote] = useState({ data: null, complete: true, missing: [], review: null, loaded: false });
  const outlet = external ? remote : openOutlet;
  const initial = useMemo(() => fromOutlet(outlet.data, profile.name), [outlet.data, profile.name]);
  useEffect(() => {
    if (!external) return undefined;
    let live = true;
    fetchOutletById(outletId)
      .then(d => { if (live) setRemote({ data: d?.outlet || null, complete: !!d?.complete, missing: d?.missing || [], review: d?.review || null, loaded: true }); })
      .catch(e => {
        if (!live) return;
        setRemote(prev => ({ ...prev, loaded: true }));
        showToast?.({ type: 'error', title: `Could not load the ${V.outlet}`, message: e?.message || 'Try again.', duration: 4000 });
      });
    return () => { live = false; };
  }, [external, outletId, showToast]);
  const [f, setF] = useState(initial);
  const [errors, setErrors] = useState({});
  const [zoneName, setZoneName] = useState(outlet.data?.zoneName || '');
  const [saving, setSaving] = useState(false);
  const [mapOpen, setMapOpen] = useState(false);
  const [locating, setLocating] = useState(false);
  const [locAddress, setLocAddress] = useState(outlet.data?.formattedAddress || '');
  const sending = useRef(false);
  const baseline = useRef(JSON.stringify(initial));

  // Take the server's copy in once it has loaded (and again after a save), without wiping edits made while it loads.
  const loadedOnce = useRef(false);
  useEffect(() => {
    if (!outlet.loaded || loadedOnce.current) return;
    loadedOnce.current = true;
    setF(initial);
    baseline.current = JSON.stringify(initial);
    setZoneName(outlet.data?.zoneName || '');
    setLocAddress(outlet.data?.formattedAddress || '');
  }, [outlet.loaded, initial, outlet.data]);

  // The navigator lifts the whole screen above the keyboard, so nothing to do here.

  const set = useCallback((k, v) => {
    setF(p => ({ ...p, [k]: v }));
    setErrors(p => (p[k] ? { ...p, [k]: undefined } : p));
  }, []);
  const toggle = (k, v) => set(k, f[k].includes(v) ? f[k].filter(x => x !== v) : [...f[k], v]);
  const dirty = JSON.stringify(f) !== baseline.current;

  const addPhoto = key => async source => {
    const a = await pickPhoto(source);
    if (a?.uri) set(key, [...f[key], a]);
  };
  const removePhoto = key => i => set(key, f[key].filter((_, idx) => idx !== i));

  const onMapConfirm = ({ latitude, longitude, city, state, pincode, address }) => {
    setLocAddress(address || '');
    setF(p => ({
      ...p,
      latitude,
      longitude,
      formattedAddress: address || p.formattedAddress,
      city: p.city.trim() ? p.city : city,
      state: p.state.trim() ? p.state : state,
      pincode: p.pincode ? p.pincode : pincode,
    }));
    setMapOpen(false);
  };
  const locate = async () => {
    setLocating(true);
    try {
      const { latitude, longitude } = await getCurrentCoords(`place your ${V.outlet} on the map`);
      setF(p => ({ ...p, latitude, longitude }));
      const a = await reverseGeocode(latitude, longitude);
      setLocAddress(a?.text || '');
      if (a) setF(p => ({ ...p, formattedAddress: a.text || p.formattedAddress, city: p.city.trim() ? p.city : a.city, state: p.state.trim() ? p.state : a.state, pincode: p.pincode ? p.pincode : a.pincode }));
    } catch (e) {
      showToast?.({ type: 'error', title: 'Location', message: e.message, duration: 4000 });
    } finally {
      setLocating(false);
    }
  };

  const save = async () => {
    if (sending.current) return;
    const e = check(f, qc);
    setErrors(e);
    if (Object.keys(e).length) {
      showToast?.({ type: 'error', title: 'Check the form', message: 'Some fields need attention.', duration: 3500 });
      return;
    }
    sending.current = true;
    setSaving(true);
    try {
      // Photos first: a failed upload stops here, before anything is saved.
      const up = async list => Promise.all(list.map(v => (isLocal(v) ? uploadOutletImage(v) : v)));
      const [logo] = f.logo ? await up([f.logo]) : [''];
      const [images, menuImages] = await Promise.all([up(f.images), qc ? [] : up(f.menuImages)]);
      const t = v => String(v || '').trim();
      const body = {
        name: t(f.name), description: t(f.description), logo, images, ...(qc ? {} : { menuImages }),
        addressLine1: t(f.addressLine1), area: t(f.area), city: t(f.city), state: t(f.state), pincode: t(f.pincode), formattedAddress: t(f.formattedAddress),
        ...(f.latitude !== null && f.longitude !== null ? { latitude: f.latitude, longitude: f.longitude } : {}),
        ...(f.openingTime ? { openingTime: f.openingTime } : {}), ...(f.closingTime ? { closingTime: f.closingTime } : {}),
        ...(f.openDays.length ? { openDays: f.openDays } : {}),
        ...(!qc && f.isVeg !== null ? { isVeg: f.isVeg } : {}), ...(!qc && f.cuisines.length ? { cuisines: f.cuisines } : {}),
        ...(f.estimatedDeliveryTimeMinutes !== '' ? { estimatedDeliveryTimeMinutes: Number(f.estimatedDeliveryTimeMinutes) } : {}),
        ...(!qc && f.preparationTimeMinutes !== '' ? { preparationTimeMinutes: Number(f.preparationTimeMinutes) } : {}),
        ...(f.deliveryRadiusKm !== '' ? { deliveryRadiusKm: Number(f.deliveryRadiusKm) } : {}),
        ...(f.contactNumber ? { contactNumber: f.contactNumber } : {}), email: t(f.email),
        fulfilment: { delivery: f.delivery, pickup: f.pickup },
      };
      const d = external ? await saveOutletById(outletId, body) : await saveOutlet(body);
      const next = fromOutlet(d.outlet, profile.name);
      setF(next);
      baseline.current = JSON.stringify(next);
      setZoneName(d.outlet?.zoneName || '');
      if (external) setRemote(prev => ({ ...prev, data: d.outlet, complete: !!d.complete, missing: d.missing || [], review: d.review || null }));
      else await reloadOutlet().catch(() => {});
      const waiting = d.review?.status === 'pending';
      showToast?.({
        type: 'success',
        title: waiting ? 'Sent for approval' : d.complete ? `${V.Outlet} is ready` : `${V.Outlet} saved`,
        message: waiting
          ? `The ${V.outlet} keeps running on its current details until the admin approves your changes.`
          : d.complete ? 'Customers can now find and order from you.' : `Still needed: ${d.missing.slice(0, 3).join(', ')}${d.missing.length > 3 ? '…' : ''}`,
        duration: 4500,
      });
    } catch (err) {
      showToast?.({ type: 'error', title: 'Could not save', message: err?.message || 'Try again.', duration: 4500 });
    } finally {
      sending.current = false;
      setSaving(false);
    }
  };

  const s = useMemo(() => styles(colors, isDark), [colors, isDark]);

  if (!outlet.loaded) {
    // Same sections, labels and field sizes as the form below, so nothing jumps when the outlet arrives.
    const chipRow = widths => (
      <View style={s.chips}>
        {widths.map((w, i) => <Skeleton key={i} width={w} height={32} radius={radius.pill} style={{ marginRight: 8, marginBottom: 8 }} />)}
      </View>
    );
    return (
      <SkeletonScreen style={s.screen} label={`Loading ${V.outlet} details`}>
        <ScrollView scrollEnabled={false} showsVerticalScrollIndicator={false} contentContainerStyle={{ padding: 16, paddingBottom: 110 }}>
          <FormSection icon={Store} title={V.Outlet} sub={`How customers see this ${V.outlet}.`}>
            {skelField(110)}
            <Skeleton width={110} height={12} radius={4} style={{ marginTop: 16, marginBottom: 6 }} />
            <Skeleton height={47} radius={radius.md} />
            <Skeleton width={90} height={14} radius={4} style={{ marginTop: 12, marginBottom: 6 }} />
            <Skeleton height={47} radius={radius.md} style={{ marginTop: 6 }} />
            {skelField(120, 96)}
          </FormSection>

          <FormSection icon={MapPin} title="Location & Address" sub="Pin the exact spot. Your delivery zone is found from the pin.">
            <Skeleton height={68} radius={16} style={{ marginBottom: 12 }} />
            <Skeleton height={46} radius={radius.md} style={{ marginTop: 22 }} />
            <Skeleton height={42} radius={radius.md} style={{ marginTop: 6 }} />
            <View style={s.zoneRow}>
              <MapPin color={colors.textMuted} size={16} />
              <Skeleton width="70%" height={14} radius={4} />
            </View>
            {skelField(150)}
            {skelField(100)}
            {skelField(40)}
            {skelField(45)}
            {skelField(55)}
          </FormSection>

          <FormSection icon={Clock} title="Timings">
            <View style={{ flexDirection: 'row', gap: 12 }}>
              <View style={{ flex: 1 }}>{skelField(80)}</View>
              <View style={{ flex: 1 }}>{skelField(80)}</View>
            </View>
            <Skeleton width={70} height={14} radius={4} style={{ marginTop: 12, marginBottom: 6 }} />
            {chipRow([50, 50, 50, 50, 50, 50, 50, 70])}
          </FormSection>

          {!qc && <FormSection icon={UtensilsCrossed} title="Food">
            <Skeleton width={70} height={14} radius={4} style={{ marginTop: 12, marginBottom: 6 }} />
            {chipRow([80, 110])}
            <Skeleton width={90} height={14} radius={4} style={{ marginTop: 12, marginBottom: 6 }} />
            {chipRow([100, 100, 80, 80, 60, 70, 80, 90, 90, 70, 60, 50])}
            <Skeleton width={90} height={14} radius={4} style={{ marginTop: 12, marginBottom: 6 }} />
            <Skeleton height={47} radius={radius.md} style={{ marginTop: 6 }} />
          </FormSection>}

          <FormSection icon={Truck} title="Delivery">
            <View style={{ flexDirection: 'row', gap: 12 }}>
              <View style={{ flex: 1 }}>{skelField(100)}</View>
              <View style={{ flex: 1 }}>{skelField(120)}</View>
            </View>
            {skelField(110)}
            <Skeleton width={80} height={14} radius={4} style={{ marginTop: 12, marginBottom: 6 }} />
            {chipRow([80, 70])}
          </FormSection>

          <FormSection icon={Phone} title="Contact">
            {skelField(140)}
            {skelField(130)}
          </FormSection>
        </ScrollView>

        <FormBar>
          <Skeleton height={46} radius={radius.md} style={{ marginTop: 22 }} />
        </FormBar>
      </SkeletonScreen>
    );
  }

  return (
    <View style={s.screen}>
      <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} contentContainerStyle={{ padding: 16, paddingBottom: 110 }}>
        {outlet.review?.status === 'pending' && (
          <View style={s.notice}>
            <AppText style={s.noticeTitle}>Your changes are in review</AppText>
            <AppText style={s.noticeText}>The {V.outlet} keeps running on its current details until the admin approves them. Saving again adds to the same request.</AppText>
          </View>
        )}
        {outlet.review?.status === 'rejected' && (
          <View style={[s.notice, s.noticeBad]}>
            <AppText style={[s.noticeTitle, s.noticeBadTitle]}>Your last changes were not approved</AppText>
            <AppText style={s.noticeText}>{outlet.review.rejectionReason ? `Reason: ${outlet.review.rejectionReason}. ` : ''}The {V.outlet} is still running on its earlier details. Fix and save to send them again.</AppText>
          </View>
        )}
        {!outlet.complete && (
          <View style={s.notice}>
            <AppText style={s.noticeTitle}>Finish your {V.outlet} to start getting orders</AppText>
            <AppText style={s.noticeText}>Still needed: {outlet.missing.join(', ')}.</AppText>
          </View>
        )}

        <FormSection icon={Store} title={V.Outlet} sub={`How customers see this ${V.outlet}.`}>
          {qc && !!outlet.data?.storeType && (
            <View style={s.chips}><Chip label={`Store type: ${String(outlet.data.storeType).replace(/^./, c => c.toUpperCase())}`} on onPress={() => {}} /></View>
          )}
          <Field required label={`${V.Outlet} name`} placeholder={qc ? 'e.g. Sharma Kirana, Vijay Nagar' : 'e.g. Sharma Restaurant, Vijay Nagar'} value={f.name} onChangeText={t => set('name', t)} error={errors.name} />
          <SquarePhotos label={`${V.Outlet} logo (optional)`} sheetTitle={`${V.Outlet} logo`} items={f.logo ? [f.logo] : []} max={1} onAdd={async src => { const a = await pickPhoto(src); if (a?.uri) set('logo', a); }} onRemove={() => set('logo', '')} />
          <SquarePhotos label={`${V.Outlet} photos`} sheetTitle={`Add ${qc ? 'a store' : 'an outlet'} photo`} items={f.images} max={10} onAdd={addPhoto('images')} onRemove={removePhoto('images')} hint="Up to 10 photos. The first one is the cover." />
          <Field
            label="Description (optional)"
            placeholder={`A line or two about this ${V.outlet}`}
            value={f.description}
            onChangeText={t => set('description', t.slice(0, 500))}
            multiline
            numberOfLines={3}
            style={{ height: 96, textAlignVertical: 'top', paddingTop: 12 }}
          />
        </FormSection>

        <FormSection icon={MapPin} title="Location & Address" sub="Pin the exact spot. Your delivery zone is found from the pin.">
          <LocationSummary latitude={f.latitude} longitude={f.longitude} address={locAddress || f.formattedAddress} onPress={() => setMapOpen(true)} />
          <Button title={f.latitude !== null ? 'Change location on map' : 'Choose on map or search'} onPress={() => setMapOpen(true)} />
          <GhostButton title="Use current location" onPress={locate} disabled={locating} />
          <View style={s.zoneRow}>
            {zoneName ? <CheckCircle2 color={colors.success} size={16} /> : <MapPin color={colors.textMuted} size={16} />}
            <AppText style={[s.zoneText, zoneName && { color: colors.success }]}>
              {zoneName ? `Delivery zone: ${zoneName}` : 'Zone is set automatically after you save a pin inside a service area'}
            </AppText>
          </View>
          <Field required label="Address (shop no., building, street)" placeholder="Shop no., building, street" value={f.addressLine1} onChangeText={t => set('addressLine1', t)} />
          <Field label="Area (optional)" placeholder="e.g. Vijay Nagar" value={f.area} onChangeText={t => set('area', t)} />
          <Field required label="City" placeholder="e.g. Indore" value={f.city} onChangeText={t => set('city', t)} />
          <Field label="State" placeholder="e.g. Madhya Pradesh" value={f.state} onChangeText={t => set('state', t)} />
          <Field label="Pincode" placeholder="6-digit pincode" value={f.pincode} onChangeText={t => set('pincode', t)} kind="pin" error={errors.pincode} />
          {f.latitude !== null && (
            <AppText style={s.coords}>Latitude {Number(f.latitude).toFixed(6)}  ·  Longitude {Number(f.longitude).toFixed(6)}</AppText>
          )}
        </FormSection>

        <FormSection icon={Clock} title="Timings">
          <View style={{ flexDirection: 'row', gap: 12 }}>
            <View style={{ flex: 1 }}>
              <TimeField label="Opening time" value={f.openingTime} onChange={t => set('openingTime', t)} fallback="09:00" error={errors.openingTime} />
            </View>
            <View style={{ flex: 1 }}>
              <TimeField label="Closing time" value={f.closingTime} onChange={t => set('closingTime', t)} fallback="23:00" error={errors.closingTime} />
            </View>
          </View>
          <AppText style={s.label}>Open days</AppText>
          <View style={s.chips}>
            {DAYS.map(([short, full]) => <Chip key={full} label={short} on={f.openDays.includes(full)} onPress={() => toggle('openDays', full)} />)}
            <Chip label="All days" on={f.openDays.length === 7} onPress={() => set('openDays', f.openDays.length === 7 ? [] : DAYS.map(d => d[1]))} />
          </View>
        </FormSection>

        {!qc && <FormSection icon={UtensilsCrossed} title="Food">
          <AppText style={s.label}>Food type</AppText>
          <View style={s.chips}>
            <Chip label="Pure veg" on={f.isVeg === true} onPress={() => set('isVeg', true)} />
            <Chip label="Veg & non-veg" on={f.isVeg === false} onPress={() => set('isVeg', false)} />
          </View>
          <AppText style={s.label}>Cuisine type</AppText>
          <View style={s.chips}>
            {CUISINES.map(c => <Chip key={c} label={c} on={f.cuisines.includes(c)} onPress={() => toggle('cuisines', c)} />)}
          </View>
          <SquarePhotos label="Menu photos" sheetTitle="Add a menu photo" items={f.menuImages} max={10} onAdd={addPhoto('menuImages')} onRemove={removePhoto('menuImages')} />
        </FormSection>}

        <FormSection icon={Truck} title="Delivery">
          <View style={{ flexDirection: 'row', gap: 12 }}>
            <View style={{ flex: 1 }}>
              <Field required label={qc ? 'Delivery time (minutes)' : 'Delivery time (min)'} placeholder="35" value={f.estimatedDeliveryTimeMinutes} onChangeText={t => set('estimatedDeliveryTimeMinutes', t)} kind="int" maxLength={3} error={errors.estimatedDeliveryTimeMinutes} />
            </View>
            {!qc && (
              <View style={{ flex: 1 }}>
                <Field label="Preparation time (min)" placeholder="20" value={f.preparationTimeMinutes} onChangeText={t => set('preparationTimeMinutes', t)} kind="int" maxLength={3} error={errors.preparationTimeMinutes} />
              </View>
            )}
          </View>
          <Field label="Delivery radius (km)" placeholder="e.g. 6" value={f.deliveryRadiusKm} onChangeText={t => set('deliveryRadiusKm', t)} kind="decimal" maxLength={5} error={errors.deliveryRadiusKm} />
          <AppText style={s.label}>Order types</AppText>
          <View style={s.chips}>
            <Chip label="Delivery" on={f.delivery} onPress={() => set('delivery', !f.delivery)} />
            <Chip label="Pickup" on={f.pickup} onPress={() => set('pickup', !f.pickup)} />
          </View>
          {!!errors.fulfilment && <AppText style={s.err}>{errors.fulfilment}</AppText>}
          {f.pickup && <AppText style={s.hint}>Pickup is saved for this {V.outlet}. Customers can place delivery orders for now.</AppText>}
        </FormSection>

        <FormSection icon={Phone} title="Contact">
          <Field label={`${V.Outlet} contact number`} placeholder="10-digit number" value={f.contactNumber} onChangeText={t => set('contactNumber', t)} kind="phone" error={errors.contactNumber} />
          <Field label={`${V.Outlet} email (optional)`} placeholder="outlet@example.com" value={f.email} onChangeText={t => set('email', t)} keyboardType="email-address" autoCapitalize="none" error={errors.email} />
        </FormSection>
      </ScrollView>

      <FormBar>
        <Button title={dirty ? (outlet.complete ? 'Send changes for approval' : `Save ${V.outlet}`) : 'Saved'} loadingTitle="Saving..." onPress={save} loading={saving} disabled={!dirty} />
      </FormBar>

      <MapPicker
        visible={mapOpen}
        title={`${V.Outlet} location`}
        initial={f.latitude !== null ? { latitude: f.latitude, longitude: f.longitude } : null}
        onClose={() => setMapOpen(false)}
        onConfirm={onMapConfirm}
      />
    </View>
  );
}

const styles = (colors, isDark) => {
  const mint = isDark ? MINT_DARK : MINT;
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: colors.bg },
    label: { color: colors.textSecondary, fontSize: fs.secondary, fontWeight: fw.semibold, marginTop: 12, marginBottom: 6 },
    chips: { flexDirection: 'row', flexWrap: 'wrap' },
    notice: { backgroundColor: mint.softer, borderRadius: 22, padding: 16, marginBottom: 16, borderWidth: 1, borderColor: mint.line },
    noticeTitle: { color: mint.deep, fontWeight: fw.semibold, fontSize: fs.cardTitle },
    noticeBad: { backgroundColor: colors.dangerLight, borderColor: colors.danger },
    noticeBadTitle: { color: colors.danger },
    noticeText: { color: colors.textSecondary, fontSize: fs.secondary, marginTop: 4, lineHeight: lh.secondary },
    zoneRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8, marginBottom: 4 },
    zoneText: { flex: 1, color: colors.textMuted, fontSize: fs.secondary, fontWeight: fw.semibold },
    coords: { color: colors.textMuted, fontSize: fs.label, marginTop: 10 },
    err: { color: colors.danger, fontSize: fs.secondary, marginTop: 6 },
    hint: { color: colors.textMuted, fontSize: fs.label, marginTop: 8 },
  });
};
