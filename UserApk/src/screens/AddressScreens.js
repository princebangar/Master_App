import React, { useEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  TextInput,
  ScrollView,
  StyleSheet,
  KeyboardAvoidingView,
  Platform,
} from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  House,
  Briefcase,
  MapPin,
  Pencil,
  Trash2,
  Check,
  LocateFixed,
  Navigation,
  Plus,
  ArrowLeft,
} from 'lucide-react-native';
import { radius, shadow, useTheme, useThemedStyles } from '../theme';
import MaterialField from '../components/Field';
import Press from '../components/Pressable';
import { ScreenHeader, GoldButton, GuestPrompt } from '../components/Common';
import PageHeader from '../components/PageHeader';
import LinearGradient from 'react-native-linear-gradient';
import {
  Skeleton,
  EmptyState,
  ErrorState,
  useDialog,
  useToast,
} from '../components/Kit';
import LocationPicker from '../components/LocationPicker';
import { useAuth } from '../navigation/AuthContext';
import { useAddresses, formatAddress } from '../navigation/AddressContext';
import {
  getCurrentCoords,
  reverseGeocode,
  searchPlaces,
} from '../utils/geo';

const LABEL_ICONS = { Home: House, Work: Briefcase, Other: MapPin };
export function AddressesScreen() {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const nav = useNavigation();
  const { params } = useRoute();
  const insets = useSafeAreaInsets();
  const { user } = useAuth();
  const { confirm } = useDialog();
  const { show } = useToast();
  const { addresses, selected, select, remove, loading, loaded, error, reload } =
    useAddresses();
  const picking = !!params?.select;
  const busy = useRef(false);
  if (!user) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg }}>
        <ScreenHeader title="My Addresses" />
        <GuestPrompt
          title="Log in to save addresses"
          body="Your saved addresses are kept on your account so checkout is one tap."
        />
      </View>
    );
  }
  const confirmDelete = async a => {
    if (busy.current) return;
    busy.current = true;
    try {
      const ok = await confirm({
        title: 'Delete this address?',
        body: `Your ${a.label} address will be removed.`,
        confirmLabel: 'Delete',
        destructive: true,
      });
      if (!ok) return;
      await remove(a.id);
      show('Address deleted');
    } catch (e) {
      show(e?.message || 'Could not delete the address', { tone: 'error' });
    } finally {
      busy.current = false;
    }
  };
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <PageHeader
        title={picking ? 'Select address' : 'My Addresses'}
        subtitle={picking ? 'Choose where to deliver' : addresses.length ? `${addresses.length} saved ${addresses.length === 1 ? 'place' : 'places'}` : 'Your delivery places'}
        left={
          <Press onPress={() => nav.goBack()} accessibilityRole="button" accessibilityLabel="Go back" style={s.addrBack}>
            <ArrowLeft size={22} color={colors.text} />
          </Press>
        }
      />
      {loading && !loaded && addresses.length === 0 ? (
        <View style={{ padding: 16, gap: 12 }}>
          {[0, 1, 2].map(i => (
            <Skeleton key={i} height={132} rounded={radius.lg} />
          ))}
        </View>
      ) : error && addresses.length === 0 ? (
        <ErrorState
          title="Could not load your addresses"
          body={error}
          onAction={reload}
        />
      ) : addresses.length === 0 ? (
        <EmptyState
          icon={MapPin}
          title="No saved addresses"
          body="Add one to get faster checkout."
          actionLabel="Add address"
          onAction={() => nav.navigate('AddAddress')}
        />
      ) : (
        <>
          <ScrollView
            showsVerticalScrollIndicator={false}
            contentContainerStyle={{
              paddingHorizontal: 16,
              paddingTop: 4,
              paddingBottom: insets.bottom + 100,
            }}
          >
            {addresses.map(a => {
              const Icon = LABEL_ICONS[a.label] ?? MapPin;
              const on = selected?.id === a.id;
              return (
                <Press
                  key={a.id}
                  disabled={!picking}
                  accessibilityRole={picking ? 'radio' : undefined}
                  accessibilityState={{ selected: on }}
                  accessibilityLabel={`${a.label}, ${formatAddress(a)}`}
                  onPress={() => {
                    select(a.id);
                    nav.goBack();
                  }}
                  style={[s.card, on && s.cardOn]}
                >
                  <View style={s.cardTop}>
                    <View style={[s.iconWrap, on && { backgroundColor: colors.primary }]}>
                      <Icon size={20} color={on ? colors.onPrimary : colors.primary} />
                    </View>
                    <View style={{ flex: 1, marginLeft: 12 }}>
                      <View style={s.nameRow}>
                        <Text style={s.name}>{a.label}</Text>
                        {on && (
                          <View style={s.pill}>
                            <Check size={10} color={colors.success} strokeWidth={3.5} />
                            <Text style={s.pillText}>{picking ? 'Selected' : 'Delivering here'}</Text>
                          </View>
                        )}
                      </View>
                      <Text style={s.addr} numberOfLines={3}>
                        {formatAddress(a)}
                      </Text>
                    </View>
                    {picking && (
                      <View style={[s.radio, on && s.radioOn]}>
                        {on && <View style={s.radioDot} />}
                      </View>
                    )}
                  </View>
                  <View style={s.cardActions}>
                    <Press
                      onPress={() => nav.navigate('AddAddress', { id: a.id })}
                      accessibilityRole="button"
                      accessibilityLabel={`Edit ${a.label} address`}
                      style={s.act}
                    >
                      <Pencil size={15} color={colors.text} />
                      <Text style={s.actText}>Edit</Text>
                    </Press>
                    <Press
                      onPress={() => confirmDelete(a)}
                      accessibilityRole="button"
                      accessibilityLabel={`Delete ${a.label} address`}
                      style={[s.act, s.actDanger]}
                    >
                      <Trash2 size={15} color={colors.danger} />
                      <Text style={[s.actText, { color: colors.danger }]}>Delete</Text>
                    </Press>
                  </View>
                </Press>
              );
            })}
          </ScrollView>
          <Press
            feel
            onPress={() => nav.navigate('AddAddress')}
            accessibilityRole="button"
            accessibilityLabel="Add new address"
            style={[s.fab, { bottom: insets.bottom + 20 }]}
          >
            <LinearGradient colors={colors.primaryGradient || [colors.primary, colors.primaryDark]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={s.fabFill}>
              <Plus size={28} color={colors.onPrimary} strokeWidth={2.6} />
            </LinearGradient>
          </Press>
        </>
      )}
    </View>
  );
}
const EMPTY = {
  label: 'Home',
  line1: '',
  area: '',
  city: '',
  state: '',
  pincode: '',
  landmark: '',
  lat: null,
  lng: null,
};
export function AddAddressScreen() {
  const insetB = useSafeAreaInsets().bottom;
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const nav = useNavigation();
  const { params } = useRoute();
  const { user } = useAuth();
  const { show } = useToast();
  const { addresses, save } = useAddresses();
  const existing = addresses.find(a => a.id === params?.id);
  const [f, setF] = useState(existing ?? EMPTY);
  const [mapOpen, setMapOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [locating, setLocating] = useState(false);
  const [err, setErr] = useState('');
  const working = useRef(false);
  const set = k => v => {
    setF(cur => ({ ...cur, [k]: v }));
    if (err) setErr('');
  };
  useEffect(() => {
    if (!user) nav.goBack();
  }, [user, nav]);
  const fill = (lat, lng, a) =>
    setF(cur => ({
      ...cur,
      lat,
      lng,
      line1: cur.line1 || a?.road || '',
      area: a?.area || cur.area,
      city: a?.city || cur.city,
      state: a?.state || cur.state,
      pincode: a?.pincode || cur.pincode,
    }));
  const useCurrent = async () => {
    if (working.current) return;
    working.current = true;
    setLocating(true);
    setErr('');
    try {
      const { lat, lng } = await getCurrentCoords('fill in your address');
      fill(lat, lng, await reverseGeocode(lat, lng));
    } catch (e) {
      setErr(e?.message || 'Could not get your location.');
    } finally {
      working.current = false;
      setLocating(false);
    }
  };
  const picked = ({ lat, lng, address }) => {
    fill(lat, lng, address);
    setErr('');
    setMapOpen(false);
  };
  const submit = async () => {
    if (working.current) return;
    if (!f.line1.trim() || !f.area.trim())
      return setErr('Enter house / flat and area.');
    if (!f.city.trim()) return setErr('Enter your city.');
    if (!/^\d{6}$/.test(f.pincode)) return setErr('Enter a 6-digit pincode.');
    working.current = true;
    setSaving(true);
    setErr('');
    try {
      let { lat, lng, state } = f;
      if (lat == null) {
        const q1 = await searchPlaces(
          `${f.line1}, ${f.area}, ${f.city} ${f.pincode}`,
        );
        const near =
          q1[0] ||
          (await searchPlaces(`${f.area}, ${f.city} ${f.pincode}`))[0];
        if (!near) {
          setErr('We could not find this address on the map. Tap "Pin on map".');
          return;
        }
        lat = near.lat;
        lng = near.lng;
      }
      if (!state) state = (await reverseGeocode(lat, lng))?.state || '';
      if (!state) {
        setErr('We could not tell the state for this place. Tap "Pin on map".');
        return;
      }
      await save({
        ...f,
        lat,
        lng,
        state,
        line1: f.line1.trim(),
        area: f.area.trim(),
        city: f.city.trim(),
        landmark: (f.landmark ?? '').trim(),
        phone: f.phone || user?.phone || '',
      });
      show('Address saved', { tone: 'success' });
      nav.goBack();
    } catch (e) {
      setErr(e?.message || 'Could not save the address.');
    } finally {
      working.current = false;
      setSaving(false);
    }
  };
  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: colors.bg }}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <ScreenHeader title={existing ? 'Edit address' : 'Add address'} />
      <ScrollView
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ padding: 16, paddingBottom: 16 }}
      >
        <View style={s.mapCard}>
          <View style={s.mapHead}>
            <View style={[s.iconWrap, f.lat != null && { backgroundColor: colors.success }]}>
              {f.lat != null ? (
                <Check size={20} color={colors.onPrimary} strokeWidth={3} />
              ) : (
                <Navigation size={20} color={colors.primary} />
              )}
            </View>
            <View style={{ flex: 1, marginLeft: 12 }}>
              <Text style={s.pinTitle}>
                {f.lat != null ? 'Location pinned' : 'Set your exact location'}
              </Text>
              <Text style={s.pinSub}>
                {f.lat != null
                  ? 'Riders will find you faster. Tap to move the pin.'
                  : 'A pin on the map gets your order to the right door.'}
              </Text>
            </View>
          </View>
          <View style={s.mapBtns}>
            <Press
              onPress={useCurrent}
              disabled={locating || saving}
              accessibilityRole="button"
              style={[s.mapBtn, s.mapBtnFill]}
            >
              <LocateFixed size={16} color={colors.onPrimary} />
              <Text style={[s.mapBtnText, { color: colors.onPrimary }]}>
                {locating ? 'Finding you...' : 'Use current'}
              </Text>
            </Press>
            <Press
              onPress={() => setMapOpen(true)}
              disabled={saving}
              accessibilityRole="button"
              style={[s.mapBtn, s.mapBtnLine]}
            >
              <MapPin size={16} color={colors.primary} />
              <Text style={[s.mapBtnText, { color: colors.primary }]}>
                {f.lat != null ? 'Move pin' : 'Pin on map'}
              </Text>
            </Press>
          </View>
        </View>

        <Text style={s.section}>Save as</Text>
        <View style={s.segment}>
          {Object.keys(LABEL_ICONS).map(l => {
            const Icon = LABEL_ICONS[l];
            const on = f.label === l;
            return (
              <Press
                key={l}
                onPress={() => set('label')(l)}
                accessibilityRole="radio"
                accessibilityState={{ selected: on }}
                style={[s.seg, on && s.segOn]}
              >
                <Icon size={16} color={on ? colors.onPrimary : colors.textSecondary} />
                <Text style={[s.segText, on && { color: colors.onPrimary }]}>{l}</Text>
              </Press>
            );
          })}
        </View>

        <Text style={s.section}>Address details</Text>
        <View style={s.formCard}>
          <Field
            label="House / Flat / Building"
            value={f.line1}
            onChangeText={set('line1')}
            maxLength={120}
          />
          <Field
            label="Area / Locality"
            value={f.area}
            onChangeText={set('area')}
            maxLength={120}
          />
          <Field
            label="Landmark (optional)"
            value={f.landmark}
            onChangeText={set('landmark')}
            maxLength={120}
          />
          <View style={{ flexDirection: 'row', gap: 12 }}>
            <View style={{ flex: 1 }}>
              <Field
                label="City"
                value={f.city}
                onChangeText={set('city')}
                maxLength={60}
              />
            </View>
            <View style={{ flex: 1 }}>
              <Field
                label="Pincode"
                value={f.pincode}
                onChangeText={v => set('pincode')(v.replace(/\D/g, ''))}
                keyboardType="number-pad"
                maxLength={6}
              />
            </View>
          </View>
        </View>
      </ScrollView>
      <View style={[s.footer, { paddingBottom: insetB + 12 }]}>
        {/* the reason Save did nothing sits right above the button: at the end of the form it was below the visible part and never seen */}
        {!!err && (
          <View style={s.errBox} accessibilityLiveRegion="polite">
            <Text style={s.saveErr}>{err}</Text>
          </View>
        )}
        <GoldButton
          title={saving ? 'Saving...' : 'Save address'}
          onPress={submit}
          disabled={saving}
        />
      </View>
      <LocationPicker
        visible={mapOpen}
        title="Delivery location"
        confirmLabel="Use this location"
        initial={f.lat != null ? { lat: f.lat, lng: f.lng } : undefined}
        onPick={picked}
        onClose={() => setMapOpen(false)}
      />
    </KeyboardAvoidingView>
  );
}
function Field({ label, ...props }) {
  return <MaterialField label={label} containerStyle={{ marginTop: 10 }} style={{ fontSize: 15, height: 52 }} {...props} />;
}
const makeStyles = colors => StyleSheet.create({
  kicker: { fontSize: 12, fontWeight: '700', color: colors.muted, letterSpacing: 0.8, textTransform: 'uppercase', marginBottom: 12 },
  card: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: colors.borderLight,
    overflow: 'hidden',
    ...shadow,
  },
  cardOn: { borderColor: colors.primary, backgroundColor: colors.primaryLight },
  cardTop: { flexDirection: 'row', alignItems: 'flex-start', padding: 14, paddingBottom: 10 },
  addrBack: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surface, ...shadow },
  fab: { position: 'absolute', right: 20, width: 60, height: 60, borderRadius: 30, ...shadow },
  fabFill: { width: 60, height: 60, borderRadius: 30, alignItems: 'center', justifyContent: 'center' },
  iconWrap: {
    width: 44,
    height: 44,
    borderRadius: radius.md,
    backgroundColor: colors.primary + '1F',
    alignItems: 'center',
    justifyContent: 'center',
  },
  nameRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 },
  name: { fontSize: 16, fontWeight: '700', color: colors.text },
  addr: { fontSize: 13, color: colors.textSecondary, marginTop: 4, lineHeight: 19 },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: colors.greenLight,
    borderRadius: radius.pill,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  pillText: { fontSize: 10, fontWeight: '700', color: colors.success },
  radio: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 2,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: 8,
  },
  radioOn: { borderColor: colors.primary },
  radioDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.primary },
  cardActions: {
    flexDirection: 'row',
    gap: 8,
    paddingHorizontal: 14,
    paddingBottom: 14,
    paddingLeft: 70,
  },
  act: {
    minHeight: 40,
    paddingHorizontal: 14,
    flexDirection: 'row',
    gap: 6,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  actDanger: { borderColor: colors.dangerLight, backgroundColor: colors.dangerLight },
  actText: { fontSize: 13, fontWeight: '600', color: colors.text },
  footer: {
    paddingHorizontal: 16,
    paddingTop: 12,
    backgroundColor: colors.bg,
    borderTopWidth: 1,
    borderTopColor: colors.borderLight,
  },
  mapCard: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    padding: 12,
    borderWidth: 1,
    borderColor: colors.borderLight,
    ...shadow,
  },
  mapHead: { flexDirection: 'row', alignItems: 'center' },
  pinTitle: { fontSize: 15, fontWeight: '700', color: colors.text },
  pinSub: { fontSize: 13, color: colors.textSecondary, marginTop: 2, lineHeight: 16 },
  mapBtns: { flexDirection: 'row', gap: 12, marginTop: 14 },
  mapBtn: {
    flex: 1,
    minHeight: 46,
    flexDirection: 'row',
    gap: 6,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.md,
  },
  mapBtnFill: { backgroundColor: colors.primary },
  mapBtnLine: { borderWidth: 1.5, borderColor: colors.primary },
  mapBtnText: { fontSize: 14, fontWeight: '700' },
  section: { fontSize: 14, fontWeight: '700', color: colors.text, marginTop: 20, marginBottom: 10 },
  segment: {
    flexDirection: 'row',
    backgroundColor: colors.chipBg,
    borderRadius: radius.pill,
    padding: 4,
  },
  seg: {
    flex: 1,
    minHeight: 44,
    flexDirection: 'row',
    gap: 6,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.pill,
  },
  segOn: { backgroundColor: colors.primary },
  segText: { fontSize: 13, fontWeight: '700', color: colors.textSecondary },
  formCard: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    paddingHorizontal: 16,
    paddingTop: 2,
    paddingBottom: 16,
    borderWidth: 1,
    borderColor: colors.borderLight,
  },
  lbl: { fontSize: 12, fontWeight: '600', color: colors.textSecondary, marginBottom: 6 },
  input: {
    minHeight: 48,
    backgroundColor: colors.bg,
    borderRadius: radius.md,
    borderWidth: 1.5,
    borderColor: 'transparent',
    paddingHorizontal: 16,
    fontSize: 15,
    color: colors.text,
  },
  inputOn: { borderColor: colors.primary, backgroundColor: colors.surface },
  errBox: {
    marginTop: 16,
    backgroundColor: colors.dangerLight,
    borderRadius: radius.md,
    padding: 12,
  },
  saveErr: { color: colors.danger, fontSize: 13, fontWeight: '600' },
});
