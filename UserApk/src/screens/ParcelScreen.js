import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, TextInput, ScrollView, StyleSheet, KeyboardAvoidingView, Platform } from 'react-native';
import { useNavigation, useFocusEffect } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, MapPin, Navigation, Package, Truck, Bike, Check, Banknote, Wallet } from 'lucide-react-native';
import { radius, shadow, useTheme, useThemedStyles, useVertical } from '../theme';
import { useHardwareBack } from '../hooks/useHardwareBack';
import { useAsync } from '../hooks/useAsync';
import { useAuth } from '../navigation/AuthContext';
import { useAddresses } from '../navigation/AddressContext';
import { useOrders } from '../navigation/OrdersContext';
import { useWallet } from '../navigation/WalletContext';
import { useWalletEnabled } from '../navigation/AppConfigContext';
import { resetOverTabs } from '../navigation/ref';
import { newIdempotencyKey } from '../api/client';
import { activeRide, bookParcel, listDeliveryVehicles, listGoodsTypes, quoteParcel } from '../api/taxi';
import { getCurrentCoords, reverseGeocode } from '../utils/geo';
import { formatINR } from '../utils/pricing';
import MaterialField from '../components/Field';
import Press from '../components/Pressable';
import LocationPicker from '../components/LocationPicker';
import { PrimaryButton } from '../components/Common';
import { Skeleton, EmptyState, ErrorState } from '../components/Kit';

/**
 * Send a parcel: it rides where a passenger would. Three steps in one screen, and the back arrow (and the phone's back key) goes
 * back one step before it leaves:
 *   1  pickup and drop
 *   2  who sends, who receives, what and how heavy
 *   3  the delivery vehicle, who pays, and the price (read from the server, never worked out here)
 * Booking is safe to tap twice (one Idempotency-Key per attempt), and a customer who already has a trip is taken to it.
 */
const INDORE = { lat: 22.7196, lng: 75.8577 };
const STEPS = ['Pickup and drop', 'Parcel details', 'Vehicle and payment'];
const digits = t => String(t || '').replace(/\D/g, '').slice(-10);
const mobileOk = t => /^[6-9]\d{9}$/.test(digits(t));
const shortText = a => (a?.road ? [a.road, a.area, a.city].filter(Boolean).join(', ') : (a?.text || '').split(',').slice(0, 3).join(',').trim());
const vehicleIcon = icon => (/bike|moto|scooter/.test(String(icon)) ? Bike : /truck|tempo|van|pickup/.test(String(icon)) ? Truck : Package);

export default function ParcelScreen() {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const v = useVertical('taxi');
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  const { user, requireAuth } = useAuth();
  const { selected } = useAddresses();
  const { addOrder } = useOrders();
  const { balance } = useWallet();
  const walletOn = useWalletEnabled();

  const [step, setStep] = useState(0);
  const [pickup, setPickup] = useState(null);
  const [drop, setDrop] = useState(null);
  const [picking, setPicking] = useState(null);
  const [locating, setLocating] = useState(true);
  const [locError, setLocError] = useState('');

  const [senderName, setSenderName] = useState(user?.name || '');
  const [senderMobile, setSenderMobile] = useState(digits(user?.phone));
  const [receiverName, setReceiverName] = useState('');
  const [receiverMobile, setReceiverMobile] = useState('');
  const [goodsId, setGoodsId] = useState('');
  const [slotId, setSlotId] = useState('');
  const [description, setDescription] = useState('');
  const [instructions, setInstructions] = useState('');
  const [tried, setTried] = useState(false); // after one tap on Continue, every problem is shown next to its field

  const [vehicleId, setVehicleId] = useState('');
  const [payer, setPayer] = useState('sender');
  const [method, setMethod] = useState('cash');
  const [quote, setQuote] = useState({ loading: false, error: '', data: null });
  const [booking, setBooking] = useState(false);
  const [bookError, setBookError] = useState('');
  const bookingRef = useRef(false);
  const attemptKey = useRef(newIdempotencyKey());
  const quoteSeq = useRef(0);

  const back = useCallback(() => {
    if (step > 0) setStep(n => n - 1);
    else navigation.goBack();
  }, [step, navigation]);
  useHardwareBack(step > 0, back);

  // A customer who already has a trip goes straight to it (one live trip at a time).
  useFocusEffect(
    useCallback(() => {
      if (!user) return undefined;
      let alive = true;
      activeRide()
        .then(r => {
          if (alive && r) {
            addOrder(r);
            resetOverTabs('OrderTracking', { id: r.id, type: 'ride' });
          }
        })
        .catch(() => {});
      return () => {
        alive = false;
      };
    }, [user, addOrder]),
  );

  // Pickup starts at the phone's position.
  const locateMe = useCallback(async () => {
    setLocating(true);
    setLocError('');
    try {
      const c = await getCurrentCoords('set the pickup');
      const a = await reverseGeocode(c.lat, c.lng);
      setPickup({ ...c, text: shortText(a) || 'Current location' });
    } catch (e) {
      setLocError(e.message);
    } finally {
      setLocating(false);
    }
  }, []);
  useEffect(() => {
    locateMe();
  }, [locateMe]);

  const here = pickup || (selected && Number.isFinite(selected.lat) ? { lat: selected.lat, lng: selected.lng } : INDORE);
  const vehicles = useAsync(`parcel:vehicles:${here.lat.toFixed(2)}:${here.lng.toFixed(2)}`, () => listDeliveryVehicles(here.lat, here.lng), { enabled: !locating });
  const goods = useAsync('parcel:goods', listGoodsTypes);
  const list = useMemo(() => vehicles.data || [], [vehicles.data]);
  const types = useMemo(() => goods.data || [], [goods.data]);
  const type = types.find(g => g.id === goodsId) || null;
  const slot = type?.slots.find(w => w.id === slotId) || null;

  // The fares for the chosen goods, from the server, whenever the route, the goods or the weight changes.
  const ids = useMemo(() => list.map(x => x.id), [list]);
  const quoteKey = step === 2 && pickup && drop && goodsId && ids.length ? `${pickup.lat},${pickup.lng}|${drop.lat},${drop.lng}|${goodsId}|${slotId}|${ids.join(',')}|${user ? 1 : 0}` : '';
  useEffect(() => {
    if (!quoteKey || !user) {
      setQuote({ loading: false, error: '', data: null });
      return undefined;
    }
    const mine = ++quoteSeq.current;
    setQuote({ loading: true, error: '', data: null });
    quoteParcel({ pickup, drop, vehicleTypeIds: ids, goodsTypeId: goodsId, weightSlotId: slotId })
      .then(d => {
        if (mine !== quoteSeq.current) return;
        setQuote({ loading: false, error: '', data: d });
        setVehicleId(cur => (cur && d.byVehicle[cur]?.available ? cur : ids.find(id => d.byVehicle[id]?.available) || ''));
      })
      .catch(e => {
        if (mine === quoteSeq.current) setQuote({ loading: false, error: e.message, data: null });
      });
    return undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quoteKey]);

  const picked = p => {
    const point = { lat: p.lat, lng: p.lng, text: shortText(p.address) || 'Pinned location' };
    if (picking === 'pickup') setPickup(point);
    else setDrop(point);
    setPicking(null);
  };

  // ---- the checks of step 2, one message per field
  const errors = {
    senderName: senderName.trim().length < 2 ? 'Enter the sender\'s name' : '',
    senderMobile: mobileOk(senderMobile) ? '' : 'Enter a 10-digit mobile number',
    receiverName: receiverName.trim().length < 2 ? 'Enter the receiver\'s name' : '',
    receiverMobile: mobileOk(receiverMobile) ? '' : 'Enter a 10-digit mobile number',
    goods: goodsId ? '' : 'Choose what you are sending',
    weight: !type || !type.slots.length || slotId ? '' : 'Choose the weight',
  };
  const detailsOk = Object.values(errors).every(e => !e);

  const next = () => {
    if (step === 0) {
      if (pickup && drop) setStep(1);
      return;
    }
    if (step === 1) {
      setTried(true);
      if (detailsOk) setStep(2);
    }
  };

  const total = quote.data?.byVehicle[vehicleId]?.total || 0;
  const wallet = payer === 'sender' && walletOn;
  const book = () => {
    if (bookingRef.current || !pickup || !drop || !vehicleId) return;
    requireAuth(async () => {
      if (bookingRef.current) return;
      bookingRef.current = true;
      setBooking(true);
      setBookError('');
      try {
        const ride = await bookParcel(
          {
            pickup,
            drop,
            pickupAddress: pickup.text,
            dropAddress: drop.text,
            vehicleTypeId: vehicleId,
            paymentMethod: payer === 'receiver' ? 'cash' : method === 'wallet' ? 'wallet' : 'cash',
            parcel: {
              senderName: senderName.trim(),
              senderMobile: digits(senderMobile),
              receiverName: receiverName.trim(),
              receiverMobile: digits(receiverMobile),
              goodsTypeId: goodsId,
              ...(slotId ? { weightSlotId: slotId } : {}),
              payer,
              description: description.trim(),
              instructions: instructions.trim(),
            },
          },
          attemptKey.current,
        );
        attemptKey.current = newIdempotencyKey();
        addOrder(ride);
        resetOverTabs('OrderSuccess', { id: ride.id, type: 'ride' });
      } catch (e) {
        const rideId = e.data?.details?.rideId;
        if (e.status === 409 && rideId) {
          resetOverTabs('OrderTracking', { id: rideId, type: 'ride' });
          return;
        }
        setBookError(e.message);
      } finally {
        bookingRef.current = false;
        setBooking(false);
      }
    });
  };

  const ready = step === 0 ? !!pickup && !!drop : step === 1 ? true : !!vehicleId && !quote.loading && !booking;
  const action = step === 2 ? (booking ? 'Sending...' : total ? `Send parcel · ${formatINR(total)}` : 'Send parcel') : 'Continue';
  const onAction = step === 2 ? book : next;

  return (
    <KeyboardAvoidingView style={[s.page, { paddingTop: insets.top }]} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={s.header}>
        <Press onPress={back} accessibilityRole="button" accessibilityLabel="Back" style={s.back}>
          <ArrowLeft size={22} color={colors.text} />
        </Press>
        <View style={{ flex: 1 }}>
          <Text style={s.title}>Send a parcel</Text>
          <Text style={s.stepText}>
            Step {step + 1} of 3 · {STEPS[step]}
          </Text>
        </View>
      </View>
      <View style={s.bars}>
        {STEPS.map((x, i) => (
          <View key={x} style={[s.bar, { backgroundColor: i <= step ? v.color : colors.border }]} />
        ))}
      </View>

      <ScrollView contentContainerStyle={s.scroll} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
        {step === 0 ? (
          <View style={s.card}>
            <PlaceRow s={s} colors={colors} tone={colors.success} label="Pickup" value={locating ? 'Finding your location...' : pickup?.text} placeholder="Choose pickup" onPress={() => setPicking('pickup')} />
            {locError && !pickup ? (
              <Text style={s.error} accessibilityRole="alert">
                {locError}
              </Text>
            ) : null}
            <View style={s.divider} />
            <PlaceRow s={s} colors={colors} tone={v.color} label="Drop" value={drop?.text} placeholder="Where should it go?" onPress={() => setPicking('drop')} />
          </View>
        ) : null}

        {step === 1 ? (
          <>
            <Text style={s.section}>Sender (at the pickup)</Text>
            <View style={s.card}>
              <Input s={s} colors={colors} label="Name" value={senderName} onChangeText={setSenderName} error={tried ? errors.senderName : ''} autoCapitalize="words" />
              <Input s={s} colors={colors} label="Mobile number" value={senderMobile} onChangeText={t => setSenderMobile(digits(t))} error={tried ? errors.senderMobile : ''} keyboardType="number-pad" maxLength={10} prefix="+91" />
            </View>
            <Text style={s.section}>Receiver (at the drop)</Text>
            <View style={s.card}>
              <Input s={s} colors={colors} label="Name" value={receiverName} onChangeText={setReceiverName} error={tried ? errors.receiverName : ''} autoCapitalize="words" />
              <Input s={s} colors={colors} label="Mobile number" value={receiverMobile} onChangeText={t => setReceiverMobile(digits(t))} error={tried ? errors.receiverMobile : ''} keyboardType="number-pad" maxLength={10} prefix="+91" />
            </View>
            <Text style={s.section}>What are you sending?</Text>
            {goods.loading && !goods.data ? (
              <Skeleton height={44} rounded={radius.pill} />
            ) : goods.error && !goods.data ? (
              <ErrorState title="Could not load the list" body={goods.error} onAction={goods.reload} compact />
            ) : types.length === 0 ? (
              <EmptyState icon={Package} compact title="Parcels are not set up yet" body="Delivery is not available right now. Please try again later." />
            ) : (
              <View style={s.chips}>
                {types.map(g => (
                  <Chip
                    key={g.id}
                    s={s}
                    colors={colors}
                    v={v}
                    label={g.name}
                    on={g.id === goodsId}
                    onPress={() => {
                      setGoodsId(g.id);
                      setSlotId('');
                    }}
                  />
                ))}
              </View>
            )}
            {tried && errors.goods ? <Text style={s.error}>{errors.goods}</Text> : null}
            {type && type.slots.length ? (
              <>
                <Text style={s.section}>How heavy is it?</Text>
                <View style={s.chips}>
                  {type.slots.map(w => (
                    <Chip key={w.id} s={s} colors={colors} v={v} label={w.price > 0 ? `${w.label} · +${formatINR(w.price)}` : w.label} on={w.id === slotId} onPress={() => setSlotId(w.id)} />
                  ))}
                </View>
                {tried && errors.weight ? <Text style={s.error}>{errors.weight}</Text> : null}
              </>
            ) : null}
            <Text style={s.section}>Anything the driver should know? (optional)</Text>
            <View style={s.card}>
              <Input s={s} colors={colors} label="What is inside" value={description} onChangeText={setDescription} maxLength={200} />
              <Input s={s} colors={colors} label="Instructions for the driver" value={instructions} onChangeText={setInstructions} maxLength={300} placeholder="e.g. call before you reach, gate no. 3" />
            </View>
          </>
        ) : null}

        {step === 2 ? (
          <>
            <Text style={s.section}>Choose a vehicle</Text>
            {vehicles.loading && !vehicles.data ? (
              <>
                <Skeleton height={72} rounded={radius.lg} style={{ marginBottom: 10 }} />
                <Skeleton height={72} rounded={radius.lg} />
              </>
            ) : vehicles.error && !vehicles.data ? (
              <ErrorState title="Could not load vehicles" body={vehicles.error} onAction={vehicles.reload} compact />
            ) : list.length === 0 ? (
              <EmptyState icon={Truck} compact title="No delivery vehicle here" body="Parcel delivery is not available at this pickup yet." actionLabel="Change pickup" onAction={() => setStep(0)} />
            ) : (
              list.map(x => {
                const q = quote.data?.byVehicle[x.id];
                const off = !quote.loading && !!quote.data && q?.available === false;
                const Icon = vehicleIcon(x.icon);
                const on = x.id === vehicleId;
                return (
                  <Press
                    key={x.id}
                    onPress={() => !off && setVehicleId(x.id)}
                    disabled={off}
                    accessibilityRole="radio"
                    accessibilityState={{ selected: on, disabled: off }}
                    accessibilityLabel={`${x.name}${q?.total ? `, ${formatINR(q.total)}` : ''}`}
                    style={[s.vehicle, on && { borderColor: v.color, backgroundColor: v.tint }, off && { opacity: 0.45 }]}
                  >
                    <View style={[s.vIcon, { backgroundColor: colors.chipBg }]}>
                      <Icon size={22} color={colors.text} />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={s.vName}>{x.name}</Text>
                      <Text style={s.vSub}>{off ? 'Not available for this trip' : x.desc || 'Delivery vehicle'}</Text>
                    </View>
                    {quote.loading ? <Skeleton width={56} height={18} /> : q?.available ? <Text style={s.vFare}>{formatINR(q.total)}</Text> : null}
                  </Press>
                );
              })
            )}
            {quote.error ? (
              <Text style={s.error} accessibilityRole="alert">
                {quote.error}
              </Text>
            ) : null}
            {!user ? <Text style={s.hint}>Log in to see the price and send the parcel.</Text> : null}

            <Text style={s.section}>Who pays?</Text>
            <View style={s.segment}>
              <Seg s={s} v={v} on={payer === 'sender'} label="Sender (me)" onPress={() => setPayer('sender')} />
              <Seg s={s} v={v} on={payer === 'receiver'} label="Receiver, on delivery" onPress={() => { setPayer('receiver'); setMethod('cash'); }} />
            </View>
            {payer === 'receiver' ? <Text style={s.hint}>The receiver pays the driver in cash when the parcel is handed over.</Text> : null}
            {payer === 'sender' ? (
              <View style={[s.segment, { marginTop: 10 }]}>
                <Seg s={s} v={v} on={method === 'cash'} label="Cash" icon={Banknote} onPress={() => setMethod('cash')} />
                {wallet ? <Seg s={s} v={v} on={method === 'wallet'} label={`Wallet · ${formatINR(balance)}`} icon={Wallet} disabled={!!total && balance < total} onPress={() => setMethod('wallet')} /> : null}
              </View>
            ) : null}

            <Text style={s.section}>Summary</Text>
            <View style={s.card}>
              <SummaryRow s={s} k="From" t={pickup?.text} />
              <SummaryRow s={s} k="To" t={drop?.text} />
              <SummaryRow s={s} k="Parcel" t={[type?.name, slot?.label].filter(Boolean).join(' · ')} />
              <SummaryRow s={s} k="Receiver" t={`${receiverName.trim()} · ${digits(receiverMobile)}`} />
              {quote.data ? <SummaryRow s={s} k="Distance" t={`${quote.data.distanceKm} km · about ${quote.data.minutes} min`} /> : null}
            </View>
            <Text style={s.hint}>You get a pickup code and a delivery code once a driver accepts. Share the delivery code with the receiver: the driver needs it to hand the parcel over.</Text>
            {bookError ? (
              <Text style={s.error} accessibilityRole="alert">
                {bookError}
              </Text>
            ) : null}
          </>
        ) : null}
      </ScrollView>

      <View style={[s.footer, { paddingBottom: insets.bottom + 12 }]}>
        <PrimaryButton service="taxi" title={action} onPress={onAction} disabled={!ready} />
      </View>

      <LocationPicker
        visible={!!picking}
        title={picking === 'pickup' ? 'Pickup location' : 'Drop location'}
        confirmLabel={picking === 'pickup' ? 'Confirm pickup' : 'Confirm drop'}
        initial={picking === 'pickup' ? pickup || undefined : drop || undefined}
        onPick={picked}
        onClose={() => setPicking(null)}
      />
    </KeyboardAvoidingView>
  );
}

function PlaceRow({ s, colors, tone, label, value, placeholder, onPress }) {
  return (
    <Press onPress={onPress} accessibilityRole="button" accessibilityLabel={`${label}: ${value || placeholder}`} style={s.place}>
      <View style={[s.dot, { backgroundColor: tone }]} />
      <View style={{ flex: 1 }}>
        <Text style={s.placeLabel}>{label}</Text>
        <Text style={[s.placeValue, !value && { color: colors.muted }]} numberOfLines={2}>
          {value || placeholder}
        </Text>
      </View>
      {label === 'Pickup' ? <Navigation size={18} color={colors.textSecondary} /> : <MapPin size={18} color={colors.textSecondary} />}
    </Press>
  );
}

function Input({ label, error, prefix, s: _s, colors: _c, ...rest }) {
  return <MaterialField label={label} error={error} prefix={prefix} containerStyle={{ marginTop: 0, marginBottom: 12 }} {...rest} />;
}

function Chip({ s, colors, v, label, on, onPress }) {
  return (
    <Press onPress={onPress} accessibilityRole="radio" accessibilityState={{ selected: on }} style={[s.chip, on && { backgroundColor: v.tint, borderColor: v.color }]}>
      {on ? <Check size={14} color={v.ink} style={{ marginRight: 6 }} /> : null}
      <Text style={[s.chipText, on && { color: v.ink, fontWeight: '600' }]}>{label}</Text>
    </Press>
  );
}

function Seg({ s, v, on, label, onPress, icon: Icon, disabled }) {
  return (
    <Press onPress={onPress} disabled={disabled} accessibilityRole="radio" accessibilityState={{ selected: on, disabled: !!disabled }} style={[s.seg, on && { backgroundColor: v.color }, disabled && { opacity: 0.4 }]}>
      {Icon ? <Icon size={16} color={on ? v.onColor : s.segText.color} style={{ marginRight: 6 }} /> : null}
      <Text style={[s.segText, on && { color: v.onColor, fontWeight: '600' }]} numberOfLines={1}>
        {label}
      </Text>
    </Press>
  );
}

function SummaryRow({ s, k, t }) {
  if (!t) return null;
  return (
    <View style={s.sumRow}>
      <Text style={s.sumK}>{k}</Text>
      <Text style={s.sumV} numberOfLines={2}>
        {t}
      </Text>
    </View>
  );
}

const makeStyles = colors =>
  StyleSheet.create({
    page: { flex: 1, backgroundColor: colors.bg },
    header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, paddingTop: 6, paddingBottom: 8 },
    back: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
    title: { fontSize: 20, fontWeight: '600', color: colors.text },
    stepText: { fontSize: 12, color: colors.textSecondary, marginTop: 2 },
    bars: { flexDirection: 'row', gap: 6, paddingHorizontal: 16, marginBottom: 6 },
    bar: { flex: 1, height: 4, borderRadius: 2 },
    scroll: { padding: 16, paddingBottom: 32 },
    section: { fontSize: 13, fontWeight: '600', color: colors.textSecondary, marginTop: 18, marginBottom: 8, textTransform: 'uppercase', letterSpacing: 0.4 },
    card: { backgroundColor: colors.surface, borderRadius: radius.lg, padding: 14, ...shadow },
    place: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, paddingVertical: 6 },
    dot: { width: 12, height: 12, borderRadius: 6 },
    placeLabel: { fontSize: 12, color: colors.textSecondary },
    placeValue: { fontSize: 15, fontWeight: '600', color: colors.text, marginTop: 2 },
    divider: { height: 1, backgroundColor: colors.borderLight, marginVertical: 6 },
    label: { fontSize: 12, fontWeight: '600', color: colors.textSecondary, marginBottom: 6 },
    field: { flexDirection: 'row', alignItems: 'center', minHeight: 48, borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, backgroundColor: colors.inputBg, paddingHorizontal: 12 },
    prefix: { fontSize: 15, fontWeight: '600', color: colors.text, marginRight: 8 },
    input: { flex: 1, fontSize: 15, color: colors.text, paddingVertical: 8 },
    error: { fontSize: 12, color: colors.danger, marginTop: 6 },
    hint: { fontSize: 12, color: colors.textSecondary, marginTop: 8, lineHeight: 17 },
    chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    chip: { flexDirection: 'row', alignItems: 'center', minHeight: 44, paddingHorizontal: 14, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface },
    chipText: { fontSize: 13, fontWeight: '500', color: colors.text },
    vehicle: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12, minHeight: 72, borderRadius: radius.lg, borderWidth: 2, borderColor: colors.borderLight, backgroundColor: colors.surface, marginBottom: 10 },
    vIcon: { width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center' },
    vName: { fontSize: 15, fontWeight: '600', color: colors.text },
    vSub: { fontSize: 12, color: colors.textSecondary, marginTop: 2 },
    vFare: { fontSize: 16, fontWeight: '600', color: colors.text },
    segment: { flexDirection: 'row', gap: 8 },
    seg: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', minHeight: 46, borderRadius: radius.md, backgroundColor: colors.chipBg, paddingHorizontal: 8 },
    segText: { fontSize: 13, fontWeight: '500', color: colors.text },
    sumRow: { flexDirection: 'row', gap: 12, paddingVertical: 6 },
    sumK: { width: 72, fontSize: 12, color: colors.textSecondary },
    sumV: { flex: 1, fontSize: 13, fontWeight: '500', color: colors.text },
    footer: { paddingHorizontal: 16, paddingTop: 10, backgroundColor: colors.bg, borderTopWidth: 1, borderTopColor: colors.borderLight },
  });
