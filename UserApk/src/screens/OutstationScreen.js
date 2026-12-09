import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, ScrollView, StyleSheet, KeyboardAvoidingView, Platform } from 'react-native';
import { useNavigation, useFocusEffect } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, MapPin, Navigation, Car, Check, Banknote, Wallet, Minus, Plus } from 'lucide-react-native';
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
import { activeRide, bookOutstation, listVehicleTypes, quoteOutstation } from '../api/taxi';
import { getCurrentCoords, reverseGeocode } from '../utils/geo';
import { formatINR } from '../utils/pricing';
import { timeSlots, dayLabel, whenLabel } from '../utils/schedule';
import { TRIP_TYPES, MAX_PASSENGERS, returnDays, returnTimes, daysAway, daysLabel, tripProblem, fareLines } from '../utils/outstation';
import Press from '../components/Pressable';
import LocationPicker from '../components/LocationPicker';
import { PrimaryButton } from '../components/Common';
import { Skeleton, EmptyState, ErrorState } from '../components/Kit';

/**
 * Outstation: a trip to another city, one way or there and back over several days. It rides on the same server engine as a city ride.
 * Two steps in one screen; the back arrow (and the phone's back key) goes back a step before it leaves:
 *   1  where from, where to, one way or round trip, when you leave, when you come back, how many people
 *   2  the vehicle, how you pay, and the price (read from the server, never worked out here)
 * Booking is safe to tap twice (one Idempotency-Key per attempt), and a customer who already has a trip is taken to it.
 */
const INDORE = { lat: 22.7196, lng: 75.8577 };
const STEPS = ['Your trip', 'Vehicle and payment'];
const shortText = a => (a?.road ? [a.road, a.area, a.city].filter(Boolean).join(', ') : (a?.text || '').split(',').slice(0, 3).join(',').trim());
const clock = ms => new Date(ms).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true });
const iso = ms => new Date(ms).toISOString();

export default function OutstationScreen() {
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

  const [tripType, setTripType] = useState('one_way');
  const [later, setLater] = useState(false); // false = leave now
  const [leaveDay, setLeaveDay] = useState(0);
  const [leaveMs, setLeaveMs] = useState(null);
  const [retDay, setRetDay] = useState(null);
  const [returnMs, setReturnMs] = useState(null);
  const [passengers, setPassengers] = useState(1);
  const [tried, setTried] = useState(false);

  const [vehicleId, setVehicleId] = useState('');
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
  const vehicles = useAsync(`outstation:vehicles:${here.lat.toFixed(2)}:${here.lng.toFixed(2)}`, () => listVehicleTypes(here.lat, here.lng), { enabled: !locating });
  const list = useMemo(() => vehicles.data || [], [vehicles.data]);
  const ids = useMemo(() => list.map(x => x.id), [list]);

  // When the trip leaves: the chosen time, or now. A return time that no longer fits is cleared.
  const leaveAt = later ? leaveMs : null;
  const leaveForMath = leaveAt || Date.now();
  const retDays = useMemo(() => (tripType === 'round_trip' ? returnDays(leaveForMath) : []), [tripType, leaveForMath]);
  useEffect(() => {
    if (returnMs && (returnMs - leaveForMath < 3600_000 || returnMs - leaveForMath > 30 * 24 * 3600_000)) setReturnMs(null);
  }, [leaveForMath, returnMs]);

  const problem = tripProblem({ pickup, drop, tripType, leaveMs: leaveForMath, returnMs, passengers }) || (later && !leaveMs ? 'Choose when the trip starts.' : '');
  const quoteKey = step === 1 && !problem && ids.length && user ? `${pickup.lat},${pickup.lng}|${drop.lat},${drop.lng}|${tripType}|${leaveAt || 'now'}|${returnMs || ''}|${passengers}|${ids.join(',')}` : '';
  useEffect(() => {
    if (!quoteKey) {
      setQuote({ loading: false, error: '', data: null });
      return undefined;
    }
    const mine = ++quoteSeq.current;
    setQuote({ loading: true, error: '', data: null });
    quoteOutstation({ pickup, drop, vehicleTypeIds: ids, tripType, returnAt: returnMs ? iso(returnMs) : undefined, passengers, scheduledAt: leaveAt ? iso(leaveAt) : undefined })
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

  const next = () => {
    setTried(true);
    if (!problem) setStep(1);
  };

  const chosen = quote.data?.byVehicle[vehicleId] || null;
  const total = chosen?.total || 0;
  const days = tripType === 'round_trip' && returnMs ? daysAway(leaveForMath, returnMs) : 1;
  const book = () => {
    if (bookingRef.current || problem || !vehicleId) return;
    requireAuth(async () => {
      if (bookingRef.current) return;
      bookingRef.current = true;
      setBooking(true);
      setBookError('');
      try {
        const ride = await bookOutstation(
          {
            pickup,
            drop,
            pickupAddress: pickup.text,
            dropAddress: drop.text,
            vehicleTypeId: vehicleId,
            paymentMethod: method === 'wallet' ? 'wallet' : 'cash',
            tripType,
            returnAt: returnMs ? iso(returnMs) : undefined,
            passengers,
            scheduledAt: leaveAt ? iso(leaveAt) : undefined,
          },
          attemptKey.current,
        );
        attemptKey.current = newIdempotencyKey();
        addOrder(ride);
        resetOverTabs('OrderTracking', { id: ride.id, type: 'ride' });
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

  const ready = step === 0 ? !!pickup && !!drop : !!vehicleId && !quote.loading && !booking;
  const action = step === 1 ? (booking ? 'Booking...' : total ? `Book outstation · ${formatINR(total)}` : 'Book outstation') : 'See vehicles and prices';
  const onAction = step === 1 ? book : next;
  const lines = fareLines(chosen?.fare);

  return (
    <KeyboardAvoidingView style={[s.page, { paddingTop: insets.top }]} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={s.header}>
        <Press onPress={back} accessibilityRole="button" accessibilityLabel="Back" style={s.back}>
          <ArrowLeft size={22} color={colors.text} />
        </Press>
        <View style={{ flex: 1 }}>
          <Text style={s.title}>Outstation</Text>
          <Text style={s.stepText}>
            Step {step + 1} of 2 · {STEPS[step]}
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
          <>
            <View style={s.card}>
              <PlaceRow s={s} colors={colors} tone={colors.success} label="From" value={locating ? 'Finding your location...' : pickup?.text} placeholder="Choose where you start" onPress={() => setPicking('pickup')} />
              {locError && !pickup ? (
                <Text style={s.error} accessibilityRole="alert">
                  {locError}
                </Text>
              ) : null}
              <View style={s.divider} />
              <PlaceRow s={s} colors={colors} tone={v.color} label="To" value={drop?.text} placeholder="Which city or place are you going to?" onPress={() => setPicking('drop')} />
            </View>

            <Text style={s.section}>Trip</Text>
            <View style={s.segment}>
              {TRIP_TYPES.map(t => (
                <Seg
                  key={t.key}
                  s={s}
                  v={v}
                  on={tripType === t.key}
                  label={t.label}
                  onPress={() => {
                    setTripType(t.key);
                    if (t.key === 'one_way') setReturnMs(null);
                  }}
                />
              ))}
            </View>

            <Text style={s.section}>When do you leave?</Text>
            <View style={s.segment}>
              <Seg s={s} v={v} on={!later} label="Now" onPress={() => { setLater(false); setLeaveMs(null); }} />
              <Seg s={s} v={v} on={later} label="Later" onPress={() => setLater(true)} />
            </View>
            {later ? (
              <>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.hRow}>
                  {[0, 1, 2, 3, 4, 5, 6].map(d => (
                    <Chip key={d} s={s} colors={colors} v={v} label={dayLabel(d)} on={leaveDay === d} onPress={() => setLeaveDay(d)} />
                  ))}
                </ScrollView>
                <View style={s.chips}>
                  {timeSlots(leaveDay).map(t => (
                    <Chip key={t} s={s} colors={colors} v={v} label={clock(t)} on={leaveMs === t} onPress={() => setLeaveMs(t)} />
                  ))}
                  {!timeSlots(leaveDay).length ? <Text style={s.hint}>No times left on this day. Choose another day.</Text> : null}
                </View>
              </>
            ) : null}

            {tripType === 'round_trip' ? (
              <>
                <Text style={s.section}>When do you come back?</Text>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.hRow}>
                  {retDays.map(d => (
                    <Chip key={d} s={s} colors={colors} v={v} label={dayLabel(d)} on={retDay === d} onPress={() => setRetDay(d)} />
                  ))}
                </ScrollView>
                <View style={s.chips}>
                  {retDay !== null ? returnTimes(retDay, leaveForMath).map(t => <Chip key={t} s={s} colors={colors} v={v} label={clock(t)} on={returnMs === t} onPress={() => setReturnMs(t)} />) : null}
                </View>
                {returnMs ? <Text style={s.hint}>{`Back ${whenLabel(returnMs)} · ${daysLabel(days)} away`}</Text> : <Text style={s.hint}>Pick a day, then a time.</Text>}
              </>
            ) : null}

            <Text style={s.section}>How many people?</Text>
            <View style={s.stepper}>
              <Press onPress={() => setPassengers(n => Math.max(1, n - 1))} disabled={passengers <= 1} accessibilityRole="button" accessibilityLabel="One fewer passenger" style={s.stepBtn}>
                <Minus size={18} color={colors.text} />
              </Press>
              <Text style={s.stepValue} accessibilityLabel={`${passengers} passengers`}>
                {passengers}
              </Text>
              <Press onPress={() => setPassengers(n => Math.min(MAX_PASSENGERS, n + 1))} disabled={passengers >= MAX_PASSENGERS} accessibilityRole="button" accessibilityLabel="One more passenger" style={s.stepBtn}>
                <Plus size={18} color={colors.text} />
              </Press>
            </View>

            {tried && problem ? (
              <Text style={s.error} accessibilityRole="alert">
                {problem}
              </Text>
            ) : null}
          </>
        ) : null}

        {step === 1 ? (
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
              <EmptyState icon={Car} compact title="No vehicle here" body="Outstation trips are not available from this place yet." actionLabel="Change pickup" onAction={() => setStep(0)} />
            ) : (
              list.map(x => {
                const q = quote.data?.byVehicle[x.id];
                const off = !quote.loading && !!quote.data && q?.available === false;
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
                      <Car size={22} color={colors.text} />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={s.vName}>{x.name}</Text>
                      <Text style={s.vSub}>{off ? 'Not available for outstation' : x.desc || (x.seats ? `${x.seats} ${x.seats === 1 ? 'seat' : 'seats'}` : 'Outstation')}</Text>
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
            {!user ? <Text style={s.hint}>Log in to see the price and book the trip.</Text> : null}

            <Text style={s.section}>How will you pay?</Text>
            <View style={s.segment}>
              <Seg s={s} v={v} on={method === 'cash'} label="Cash to the driver" icon={Banknote} onPress={() => setMethod('cash')} />
              {walletOn ? <Seg s={s} v={v} on={method === 'wallet'} label={`Wallet · ${formatINR(balance)}`} icon={Wallet} disabled={!!total && balance < total} onPress={() => setMethod('wallet')} /> : null}
            </View>

            <Text style={s.section}>Summary</Text>
            <View style={s.card}>
              <SummaryRow s={s} k="From" t={pickup?.text} />
              <SummaryRow s={s} k="To" t={drop?.text} />
              <SummaryRow s={s} k="Trip" t={tripType === 'round_trip' ? `Round trip · ${daysLabel(quote.data?.days || days)}` : 'One way'} />
              <SummaryRow s={s} k="Leaves" t={leaveAt ? whenLabel(leaveAt) : 'Now'} />
              {returnMs ? <SummaryRow s={s} k="Back" t={whenLabel(returnMs)} /> : null}
              <SummaryRow s={s} k="People" t={String(passengers)} />
              {quote.data ? <SummaryRow s={s} k="Distance" t={`${quote.data.distanceKm} km one way`} /> : null}
              {lines.map(l => (
                <SummaryRow key={l.label} s={s} k={l.label} t={formatINR(l.amount)} />
              ))}
            </View>
            <Text style={s.hint}>The price is for the whole trip. Tolls and parking are paid by you to the driver as they come. Your driver and car are assigned after you book.</Text>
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
        title={picking === 'pickup' ? 'Where does the trip start?' : 'Where are you going?'}
        confirmLabel={picking === 'pickup' ? 'Confirm start' : 'Confirm destination'}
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
      {label === 'From' ? <Navigation size={18} color={colors.textSecondary} /> : <MapPin size={18} color={colors.textSecondary} />}
    </Press>
  );
}

function Chip({ s, v, label, on, onPress }) {
  return (
    <Press onPress={onPress} accessibilityRole="radio" accessibilityState={{ selected: on }} style={[s.chip, on && { backgroundColor: v.tint, borderColor: v.color }]}>
      {on ? <Check size={14} color={v.ink} style={{ marginRight: 6 }} /> : null}
      <Text style={[s.chipText, on && { color: v.ink, fontWeight: '600' }]}>{label}</Text>
    </Press>
  );
}

function Seg({ s, v, on, label, onPress, icon: Icon, disabled }) {
  return (
    <Press onPress={onPress} disabled={disabled} accessibilityRole="radio" accessibilityState={{ selected: on, disabled: !!disabled }} style={[s.seg, on && { backgroundColor: v.color }, disabled && { opacity: 0.45 }]}>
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
    error: { fontSize: 12, color: colors.danger, marginTop: 6 },
    hint: { fontSize: 12, color: colors.textSecondary, marginTop: 8, lineHeight: 17 },
    chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 10 },
    hRow: { gap: 8, paddingTop: 10 },
    chip: { flexDirection: 'row', alignItems: 'center', minHeight: 44, paddingHorizontal: 14, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface },
    chipText: { fontSize: 13, fontWeight: '500', color: colors.text },
    vehicle: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12, minHeight: 72, borderRadius: radius.lg, borderWidth: 2, borderColor: colors.borderLight, backgroundColor: colors.surface, marginBottom: 10 },
    vIcon: { width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center' },
    vName: { fontSize: 15, fontWeight: '600', color: colors.text },
    vSub: { fontSize: 12, color: colors.textSecondary, marginTop: 2 },
    vFare: { fontSize: 16, fontWeight: '600', color: colors.text },
    segment: { flexDirection: 'row', gap: 8 },
    seg: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', minHeight: 46, borderRadius: radius.md, backgroundColor: colors.chipBg, paddingHorizontal: 10 },
    segText: { fontSize: 13, fontWeight: '500', color: colors.text },
    stepper: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    stepBtn: { width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.chipBg },
    stepValue: { minWidth: 44, textAlign: 'center', fontSize: 18, fontWeight: '600', color: colors.text },
    sumRow: { flexDirection: 'row', gap: 12, paddingVertical: 6 },
    sumK: { width: 96, fontSize: 12, color: colors.textSecondary },
    sumV: { flex: 1, fontSize: 13, fontWeight: '500', color: colors.text },
    footer: { paddingHorizontal: 16, paddingTop: 10, backgroundColor: colors.bg, borderTopWidth: 1, borderTopColor: colors.borderLight },
  });
