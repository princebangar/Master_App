import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, View, Text, ScrollView, StyleSheet, Image, RefreshControl } from 'react-native';
import { useNavigation, useRoute, useFocusEffect } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { launchImageLibrary, launchCamera } from 'react-native-image-picker';
import { ArrowLeft, Car, Check, Banknote, Wallet, CreditCard, MapPin, Camera, ImageIcon, ShieldCheck, Clock } from 'lucide-react-native';
import { radius, shadow, useTheme, useThemedStyles, useVertical } from '../theme';
import { useHardwareBack } from '../hooks/useHardwareBack';
import { useAsync } from '../hooks/useAsync';
import { useAuth } from '../navigation/AuthContext';
import { useAddresses } from '../navigation/AddressContext';
import { useWallet } from '../navigation/WalletContext';
import { useWalletEnabled } from '../navigation/AppConfigContext';
import { newIdempotencyKey } from '../api/client';
import { listRentalVehicles, listMyRentals, getRental, bookRental, cancelRental, endRental, uploadRentalKyc, sendRentalLocation, createRentalQuote, listMyRentalQuotes, payRentalAdvance, verifyRentalAdvance } from '../api/rental';
import { openRazorpay } from '../utils/payOnline';
import { getCurrentCoords } from '../utils/geo';
import { ensureCameraPermission, CAMERA_DENIED } from '../utils/cameraPermission';
import { formatINR } from '../utils/pricing';
import { timeSlots, dayLabel, whenLabel } from '../utils/schedule';
import { returnDays, returnTimes } from '../utils/outstation';
import { advanceFor, lowestPackage, packageLine, extrasLine, statusText, stepOf, STEPS, canCancel, canEnd, sharesLocation, bookingProblem, finalLines, advanceDue } from '../utils/rental';
import Press from '../components/Pressable';
import Field from '../components/Field';
import { dropCache } from '../hooks/useAsync';
import { quoteLine, quoteProblem } from '../utils/taxiSupport';
import { PrimaryButton } from '../components/Common';
import { Skeleton, EmptyState, ErrorState } from '../components/Kit';

/**
 * Self-drive rental: pick a vehicle and a package, a store, a pickup and a return time, send photos of your licence and Aadhaar, pay the advance
 * (wallet) or pay at the store. The store confirms, hands the vehicle over (meter and photos noted) and takes it back; the final charge is worked out
 * by the server from the hours and the km. While the vehicle is out the phone shares where it is.
 *   Rental       the vehicles, and your own rentals
 *   RentalBook   one vehicle: the form
 *   RentalTrip   one booking: where it stands, cancel, end, the bill
 */
const INDORE = { lat: 22.7196, lng: 75.8577 };
const clock = ms => new Date(ms).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true });
const iso = ms => new Date(ms).toISOString();

function useBack(navigation) {
  const back = useCallback(() => navigation.goBack(), [navigation]);
  useHardwareBack(false, back);
  return back;
}

// ------------------------------------------------------------------------------------------------- the list
export function RentalScreen() {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  const { user } = useAuth();
  const { selected } = useAddresses();
  const back = useBack(navigation);
  const point = selected && Number.isFinite(selected.lat) ? { lat: selected.lat, lng: selected.lng } : INDORE;
  const vehicles = useAsync(`rental:vehicles:${point.lat.toFixed(2)}:${point.lng.toFixed(2)}`, () => listRentalVehicles(point));
  const mine = useAsync(user ? 'rental:mine' : '', listMyRentals, { enabled: !!user });
  const [refreshing, setRefreshing] = useState(false);
  useFocusEffect(useCallback(() => { if (user) mine.reload?.(); }, [user])); // eslint-disable-line react-hooks/exhaustive-deps
  const onRefresh = async () => { setRefreshing(true); await Promise.allSettled([vehicles.reload?.(), mine.reload?.()]); setRefreshing(false); };
  const list = vehicles.data || [];
  const rentals = (mine.data || []).slice(0, 10);

  return (
    <View style={[s.page, { paddingTop: insets.top }]}>
      <View style={s.header}>
        <Press onPress={back} accessibilityRole="button" accessibilityLabel="Back" style={s.back}><ArrowLeft size={22} color={colors.text} /></Press>
        <View style={{ flex: 1 }}>
          <Text style={s.title}>Rent a vehicle</Text>
          <Text style={s.stepText}>Drive it yourself. Pick it up from a store.</Text>
        </View>
      </View>
      <ScrollView contentContainerStyle={s.scroll} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />} showsVerticalScrollIndicator={false}>
        {rentals.length ? (
          <>
            <Text style={s.section}>Your rentals</Text>
            {rentals.map(b => (
              <Press key={b.id} onPress={() => navigation.navigate('RentalTrip', { id: b.id })} accessibilityRole="button" accessibilityLabel={`${b.vehicleName}, ${statusText(b.status)}`} style={s.rowCard}>
                <View style={{ flex: 1 }}>
                  <Text style={s.vName}>{b.vehicleName}</Text>
                  <Text style={s.vSub}>{statusText(b.status)}</Text>
                  <Text style={s.vSub}>{`${whenLabel(new Date(b.pickupDateTime).getTime())} · ${b.bookingReference}`}</Text>
                </View>
                <Text style={s.vFare}>{formatINR(b.totalCost)}</Text>
              </Press>
            ))}
          </>
        ) : null}

        <Text style={s.section}>Vehicles</Text>
        {vehicles.loading && !vehicles.data ? (
          <><Skeleton height={96} rounded={radius.lg} style={{ marginBottom: 10 }} /><Skeleton height={96} rounded={radius.lg} /></>
        ) : vehicles.error && !vehicles.data ? (
          <ErrorState title="Could not load vehicles" body={vehicles.error} onAction={vehicles.reload} compact />
        ) : list.length === 0 ? (
          <EmptyState icon={Car} compact title="No vehicles to rent yet" body="Rentals are not available in your area right now. Please check again later." />
        ) : (
          list.map(v => {
            const low = lowestPackage(v);
            return (
              <Press key={v.id} onPress={() => navigation.navigate('RentalBook', { vehicle: v })} accessibilityRole="button" accessibilityLabel={`${v.name}${low ? `, from ${formatINR(low.price)}` : ''}`} style={s.vehicle}>
                <View style={[s.vIcon, { backgroundColor: colors.chipBg }]}>
                  {v.image ? <Image source={{ uri: v.image }} style={{ width: 56, height: 56, borderRadius: 28 }} accessibilityIgnoresInvertColors /> : <Car size={26} color={colors.text} />}
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={s.vName}>{v.name}</Text>
                  <Text style={s.vSub}>{`${v.vehicleCategory}${v.capacity ? ` · ${v.capacity} seats` : ''}`}</Text>
                  <Text style={s.vSub}>{`${v.stores.length} ${v.stores.length === 1 ? 'store' : 'stores'}${v.stores[0]?.distanceKm !== undefined ? ` · nearest ${v.stores[0].distanceKm} km` : ''}`}</Text>
                </View>
                {low ? (
                  <View style={{ alignItems: 'flex-end' }}>
                    <Text style={s.vSub}>from</Text>
                    <Text style={s.vFare}>{formatINR(low.price)}</Text>
                    <Text style={s.vSub}>{`${low.durationHours} h`}</Text>
                  </View>
                ) : null}
              </Press>
            );
          })
        )}
        <Press onPress={() => navigation.navigate('RentalQuote')} accessibilityRole="button" accessibilityLabel="Ask for a quote" style={[s.rowCard, { marginTop: 8 }]}>
          <View style={{ flex: 1 }}>
            <Text style={s.vName}>Need something else?</Text>
            <Text style={s.vSub}>A longer rental, a bigger group or a special vehicle: tell us and we will send a quote.</Text>
          </View>
          <Text style={[s.vFare, { fontSize: 13 }]}>Ask</Text>
        </Press>
      </ScrollView>
    </View>
  );
}

// ------------------------------------------------------------------------------------------------- the booking form
const DOC_LABEL = { drivingLicense: 'Driving licence', aadhaarCard: 'Aadhaar card' };

export function RentalBookScreen() {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const v = useVertical('taxi');
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  const vehicle = useRoute().params?.vehicle;
  const { requireAuth, user } = useAuth();
  const { balance, reload: reloadWallet } = useWallet();
  const walletOn = useWalletEnabled();
  const back = useBack(navigation);
  useEffect(() => { reloadWallet?.(); }, []); // eslint-disable-line react-hooks/exhaustive-deps -- the advance is taken from the wallet: show today's balance

  const [pkgId, setPkgId] = useState(vehicle?.pricing?.[0]?.id || '');
  const [storeId, setStoreId] = useState(vehicle?.stores?.[0]?.id || '');
  const [pickDay, setPickDay] = useState(0);
  const [pickupMs, setPickupMs] = useState(null);
  const [retDay, setRetDay] = useState(null);
  const [returnMs, setReturnMs] = useState(null);
  const [docs, setDocs] = useState({ drivingLicense: null, aadhaarCard: null }); // { key, uri } once uploaded
  const [busyDoc, setBusyDoc] = useState('');
  const [docError, setDocError] = useState('');
  const [method, setMethod] = useState('store');
  const [booking, setBooking] = useState(false);
  const [error, setError] = useState('');
  const bookingRef = useRef(false);
  const attemptKey = useRef(newIdempotencyKey());

  const pkg = (vehicle?.pricing || []).find(p => p.id === pkgId) || null;
  const store = (vehicle?.stores || []).find(x => x.id === storeId) || null;
  const advance = advanceFor(vehicle?.advancePayment, pkg?.price);
  const retDays = useMemo(() => (pickupMs ? returnDays(pickupMs) : []), [pickupMs]);
  useEffect(() => { if (returnMs && pickupMs && returnMs <= pickupMs) setReturnMs(null); }, [pickupMs, returnMs]);
  const problem = bookingProblem({ pkg, store, pickupMs, returnMs, licenceKey: docs.drivingLicense?.key, aadhaarKey: docs.aadhaarCard?.key });
  const walletShort = method === 'wallet' && advance > 0 && balance < advance;

  const pickNow = async (kind, source) => {
    if (busyDoc) return;
    setBusyDoc(kind);
    setDocError('');
    try {
      await new Promise(done => setTimeout(done, 300)); // let a closing sheet finish before the picker opens
      const opts = { mediaType: 'photo', selectionLimit: 1, quality: 0.85, maxWidth: 1600, maxHeight: 1600, saveToPhotos: false };
      if (source === 'camera' && !(await ensureCameraPermission())) { setDocError(CAMERA_DENIED); return; }
      const r = source === 'camera' ? await launchCamera({ ...opts, cameraType: 'back' }) : await launchImageLibrary(opts);
      if (r?.errorCode === 'camera_unavailable') { setDocError('No camera is available on this phone.'); return; }
      if (r?.errorCode) { setDocError(r.errorMessage || `Could not open the ${source === 'camera' ? 'camera' : 'gallery'}.`); return; }
      const file = r?.assets?.[0];
      if (r?.didCancel || !file?.uri) return;
      const key = await uploadRentalKyc(kind, file);
      if (!key) throw new Error('The photo could not be saved. Try again.');
      setDocs(d => ({ ...d, [kind]: { key, uri: file.uri } }));
    } catch (e) {
      setDocError(e.message || 'Could not send the photo. Try again.');
    } finally {
      setBusyDoc('');
    }
  };

  // A photo is saved against the account, so ask the person to sign in first (they would otherwise pick a photo and then be told the session expired).
  const pick = (kind, source) => requireAuth(() => pickNow(kind, source));

  const book = () => {
    if (bookingRef.current || problem || walletShort) return;
    requireAuth(async () => {
      if (bookingRef.current) return;
      bookingRef.current = true;
      setBooking(true);
      setError('');
      try {
        const b = await bookRental({
          vehicleTypeId: vehicle.id, packageId: pkg.id, serviceStoreId: store.id, pickupDateTime: iso(pickupMs), returnDateTime: iso(returnMs),
          paymentMethod: method, kyc: { drivingLicenseKey: docs.drivingLicense.key, aadhaarKey: docs.aadhaarCard.key },
        }, attemptKey.current);
        attemptKey.current = newIdempotencyKey();
        // An online advance: open Razorpay now. If the sheet is closed or fails, the booking stays and the trip screen offers Pay again.
        let paidNote = '';
        if (b.checkout) {
          try {
            const res = await openRazorpay({ key: b.checkout.key, orderId: b.checkout.orderId, amount: b.checkout.amount, currency: b.checkout.currency }, user, `Rental advance ${b.bookingReference}`);
            await verifyRentalAdvance(b.id, res);
          } catch (e) { paidNote = e?.message || 'The payment was not completed.'; }
        }
        navigation.replace('RentalTrip', { id: b.id, note: paidNote });
      } catch (e) {
        setError(e.message);
      } finally {
        bookingRef.current = false;
        setBooking(false);
      }
    });
  };

  if (!vehicle) return <View style={s.page}><EmptyState icon={Car} title="Choose a vehicle" body="Go back and pick a vehicle to rent." /></View>;

  return (
    <View style={[s.page, { paddingTop: insets.top }]}>
      <View style={s.header}>
        <Press onPress={back} accessibilityRole="button" accessibilityLabel="Back" style={s.back}><ArrowLeft size={22} color={colors.text} /></Press>
        <View style={{ flex: 1 }}>
          <Text style={s.title}>{vehicle.name}</Text>
          <Text style={s.stepText}>{`${vehicle.vehicleCategory}${vehicle.capacity ? ` · ${vehicle.capacity} seats` : ''}`}</Text>
        </View>
      </View>
      <ScrollView contentContainerStyle={s.scroll} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
        {vehicle.description ? <Text style={s.hint}>{vehicle.description}</Text> : null}

        <Text style={s.section}>Package</Text>
        {(vehicle.pricing || []).map(p => (
          <Press key={p.id} onPress={() => setPkgId(p.id)} accessibilityRole="radio" accessibilityState={{ selected: p.id === pkgId }} style={[s.vehicle, p.id === pkgId && { borderColor: v.color, backgroundColor: v.tint }]}>
            <View style={{ flex: 1 }}>
              <Text style={s.vName}>{p.label}</Text>
              <Text style={s.vSub}>{packageLine(p)}</Text>
            </View>
            <Text style={s.vFare}>{formatINR(p.price)}</Text>
          </Press>
        ))}
        {pkg ? <Text style={s.hint}>{extrasLine(pkg)}</Text> : null}

        <Text style={s.section}>Collect from</Text>
        {(vehicle.stores || []).map(x => (
          <Press key={x.id} onPress={() => setStoreId(x.id)} accessibilityRole="radio" accessibilityState={{ selected: x.id === storeId }} style={[s.vehicle, x.id === storeId && { borderColor: v.color, backgroundColor: v.tint }]}>
            <MapPin size={18} color={colors.textSecondary} />
            <View style={{ flex: 1 }}>
              <Text style={s.vName}>{x.name}</Text>
              <Text style={s.vSub}>{`${x.address || 'Address on the booking'}${x.distanceKm !== undefined ? ` · ${x.distanceKm} km away` : ''}`}</Text>
            </View>
          </Press>
        ))}

        <Text style={s.section}>Pickup time</Text>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.hRow}>
          {[0, 1, 2, 3, 4, 5, 6].map(d => <Chip key={d} s={s} v={v} label={dayLabel(d)} on={pickDay === d} onPress={() => setPickDay(d)} />)}
        </ScrollView>
        <View style={s.chips}>
          {timeSlots(pickDay).map(t => <Chip key={t} s={s} v={v} label={clock(t)} on={pickupMs === t} onPress={() => { setPickupMs(t); setRetDay(null); setReturnMs(null); }} />)}
          {!timeSlots(pickDay).length ? <Text style={s.hint}>No times left on this day. Choose another day.</Text> : null}
        </View>

        <Text style={s.section}>Return time</Text>
        {pickupMs ? (
          <>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.hRow}>
              {retDays.map(d => <Chip key={d} s={s} v={v} label={dayLabel(d)} on={retDay === d} onPress={() => setRetDay(d)} />)}
            </ScrollView>
            <View style={s.chips}>{retDay !== null ? returnTimes(retDay, pickupMs).map(t => <Chip key={t} s={s} v={v} label={clock(t)} on={returnMs === t} onPress={() => setReturnMs(t)} />) : null}</View>
          </>
        ) : <Text style={s.hint}>Choose the pickup time first.</Text>}
        {pickupMs && returnMs ? <Text style={s.hint}>{`${whenLabel(pickupMs)} to ${whenLabel(returnMs)}`}</Text> : null}

        <Text style={s.section}>Your documents</Text>
        <Text style={s.hint}>The store checks them when you collect the vehicle. Bring the originals.</Text>
        {['drivingLicense', 'aadhaarCard'].map(kind => (
          <View key={kind} style={[s.card, { marginTop: 10 }]}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
              {docs[kind] ? <Image source={{ uri: docs[kind].uri }} style={s.thumb} accessibilityIgnoresInvertColors /> : <View style={[s.thumb, { alignItems: 'center', justifyContent: 'center', backgroundColor: colors.chipBg }]}><ShieldCheck size={20} color={colors.textSecondary} /></View>}
              <View style={{ flex: 1 }}>
                <Text style={s.vName}>{DOC_LABEL[kind]}</Text>
                <Text style={s.vSub}>{busyDoc === kind ? 'Sending...' : docs[kind] ? 'Added' : 'Not added yet'}</Text>
              </View>
              {docs[kind] ? <Check size={20} color={colors.success} /> : null}
            </View>
            <View style={[s.segment, { marginTop: 10 }]}>
              <Seg s={s} v={v} on={false} label="Take photo" icon={Camera} disabled={!!busyDoc} onPress={() => pick(kind, 'camera')} />
              <Seg s={s} v={v} on={false} label="From gallery" icon={ImageIcon} disabled={!!busyDoc} onPress={() => pick(kind, 'gallery')} />
            </View>
          </View>
        ))}
        {docError ? <Text style={s.error} accessibilityRole="alert">{docError}</Text> : null}

        <Text style={s.section}>Advance payment</Text>
        {advance > 0 ? <Text style={s.hint}>{`${vehicle.advancePayment?.label || 'Advance'}: ${formatINR(advance)} now. The rest is paid at the store when you return the vehicle.`}</Text> : <Text style={s.hint}>No advance is needed. You pay at the store when you return the vehicle.</Text>}
        <View style={[s.segment, { marginTop: 8 }]}>
          <Seg s={s} v={v} on={method === 'store'} label="At the store" icon={Banknote} onPress={() => setMethod('store')} />
          {advance > 0 ? <Seg s={s} v={v} on={method === 'online'} label="UPI / Card" icon={CreditCard} onPress={() => setMethod('online')} /> : null}
          {walletOn ? <Seg s={s} v={v} on={method === 'wallet'} label={`Wallet · ${formatINR(balance)}`} icon={Wallet} disabled={advance > 0 && balance < advance} onPress={() => setMethod('wallet')} /> : null}
        </View>

        <Text style={s.section}>Summary</Text>
        <View style={s.card}>
          <Row s={s} k="Vehicle" t={vehicle.name} />
          <Row s={s} k="Package" t={pkg ? `${pkg.label} · ${formatINR(pkg.price)}` : ''} />
          <Row s={s} k="Collect" t={store?.name} />
          <Row s={s} k="Pickup" t={pickupMs ? whenLabel(pickupMs) : ''} />
          <Row s={s} k="Return" t={returnMs ? whenLabel(returnMs) : ''} />
          <Row s={s} k="Advance" t={advance > 0 ? formatINR(advance) : 'None'} />
        </View>
        <Text style={s.hint}>{`If you cancel more than ${vehicle.cancellationPolicy?.freeBeforeHours ?? 24} hours before pickup, the advance comes back in full. Later, ${vehicle.cancellationPolicy?.feePercent ?? 20}% of it is kept. The final charge is worked out when you return the vehicle.`}</Text>
        {error ? <Text style={s.error} accessibilityRole="alert">{error}</Text> : null}
      </ScrollView>
      <View style={[s.footer, { paddingBottom: insets.bottom + 12 }]}>
        {problem ? <Text style={[s.hint, { marginTop: 0, marginBottom: 6 }]}>{problem}</Text> : null}
        <PrimaryButton service="taxi" title={booking ? 'Booking...' : advance > 0 && (method === 'wallet' || method === 'online') ? `Book · pay ${formatINR(advance)}` : 'Book rental'} onPress={book} disabled={!!problem || booking || walletShort} />
      </View>
    </View>
  );
}

// ------------------------------------------------------------------------------------------------- one rental
export function RentalTripScreen() {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const v = useVertical('taxi');
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  const id = useRoute().params?.id;
  const { user } = useAuth();
  const back = useBack(navigation);
  const [b, setB] = useState(null);
  const [error, setError] = useState(useRoute().params?.note || '');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [sharing, setSharing] = useState('');
  const busyRef = useRef(false);

  const load = useCallback(async () => {
    try { setB(await getRental(id)); setError(''); } catch (e) { setError(e.message); }
  }, [id]);
  useEffect(() => { load(); }, [load]);
  // The store changes the status (confirm, hand over, take back): look again every 20 seconds while the rental is open.
  useEffect(() => {
    if (!b || b.status === 'completed' || b.status === 'cancelled') return undefined;
    const t = setInterval(load, 20_000);
    return () => clearInterval(t);
  }, [b, load]);

  // While the vehicle is out the phone says where it is, every 30 seconds.
  const out = sharesLocation(b);
  useEffect(() => {
    if (!out) { setSharing(''); return undefined; }
    let alive = true;
    const send = async () => {
      try {
        const c = await getCurrentCoords('share where the rented vehicle is');
        await sendRentalLocation(id, { lat: c.lat, lng: c.lng });
        if (alive) setSharing('Sharing the vehicle\'s location with the store.');
      } catch (e) {
        if (alive) setSharing('Turn on location so the store can see where the vehicle is.');
      }
    };
    send();
    const t = setInterval(send, 30_000);
    return () => { alive = false; clearInterval(t); };
  }, [out, id]);

  // The online advance of this booking: a fresh Razorpay sheet, then the server checks it.
  const payAdvance = async () => {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true); setError('');
    try {
      const withCheckout = await payRentalAdvance(b.id);
      const c = withCheckout.checkout;
      const res = await openRazorpay({ key: c.key, orderId: c.orderId, amount: c.amount, currency: c.currency }, user, `Rental advance ${b.bookingReference}`);
      setB(await verifyRentalAdvance(b.id, res));
    } catch (e) { setError(e?.message || 'The payment was not completed.'); await load(); } finally { busyRef.current = false; setBusy(false); }
  };

  const act = (title, body, confirmLabel, run) => {
    if (busyRef.current) return;
    Alert.alert(title, body, [{ text: 'Not now', style: 'cancel' }, { text: confirmLabel, style: 'destructive', onPress: async () => {
      if (busyRef.current) return;
      busyRef.current = true; setBusy(true); setError(''); setNote('');
      try { const out2 = await run(); setB(out2); if (out2?.estimate) setNote(`Estimated charge so far: ${formatINR(out2.estimate.total)}. The store works out the final charge when it takes the vehicle back.`); } catch (e) { setError(e.message); } finally { busyRef.current = false; setBusy(false); }
    } }]);
  };

  if (!b) {
    return (
      <View style={[s.page, { paddingTop: insets.top }]}>
        <View style={s.header}><Press onPress={back} accessibilityRole="button" accessibilityLabel="Back" style={s.back}><ArrowLeft size={22} color={colors.text} /></Press><Text style={s.title}>Rental</Text></View>
        <View style={{ padding: 16 }}>{error ? <ErrorState title="Could not load this rental" body={error} onAction={load} compact /> : <Skeleton height={160} rounded={radius.lg} />}</View>
      </View>
    );
  }
  const step = stepOf(b.status);
  const lines = finalLines(b);
  return (
    <View style={[s.page, { paddingTop: insets.top }]}>
      <View style={s.header}>
        <Press onPress={back} accessibilityRole="button" accessibilityLabel="Back" style={s.back}><ArrowLeft size={22} color={colors.text} /></Press>
        <View style={{ flex: 1 }}>
          <Text style={s.title}>{b.vehicleName}</Text>
          <Text style={s.stepText}>{b.bookingReference}</Text>
        </View>
      </View>
      <ScrollView contentContainerStyle={s.scroll} showsVerticalScrollIndicator={false}>
        <View style={[s.card, { alignItems: 'center' }]}>
          <Text style={[s.vName, { fontSize: 18, textAlign: 'center' }]}>{advanceDue(b) ? 'Pay the advance to book' : statusText(b.status)}</Text>
          {b.status === 'cancelled' && b.cancelReason ? <Text style={s.vSub}>{b.cancelReason}</Text> : null}
        </View>
        {step >= 0 ? (
          <View style={s.bars}>{STEPS.map((x, i) => <View key={x} style={{ flex: 1 }}><View style={[s.bar, { backgroundColor: i <= step ? v.color : colors.border }]} /><Text style={[s.vSub, { marginTop: 4 }]}>{x}</Text></View>)}</View>
        ) : null}

        {advanceDue(b) ? <Text style={s.hint}>Your rental is booked once the advance is paid. If it is not paid within 30 minutes the booking is cancelled.</Text> : null}
        {b.status === 'confirmed' || b.status === 'pending' ? <Text style={s.hint}>{`Collect it from ${b.serviceLocation?.name || 'the store'} at ${whenLabel(new Date(b.pickupDateTime).getTime())}. Bring your driving licence and Aadhaar card.`}</Text> : null}
        {(b.status === 'assigned' || b.status === 'end_requested') && b.assignedVehicle?.registration ? <View style={s.card}><Text style={s.vSub}>Registration number</Text><Text style={[s.vName, { fontSize: 20 }]}>{b.assignedVehicle.registration}</Text></View> : null}
        {sharing ? <View style={[s.card, { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 10 }]}><Clock size={16} color={colors.textSecondary} /><Text style={[s.vSub, { flex: 1 }]}>{sharing}</Text></View> : null}

        <Text style={s.section}>Rental</Text>
        <View style={s.card}>
          <Row s={s} k="Package" t={`${b.selectedPackage?.label || ''} · ${formatINR(b.selectedPackage?.price || 0)}`} />
          <Row s={s} k="Store" t={`${b.serviceLocation?.name || ''}${b.serviceLocation?.address ? `, ${b.serviceLocation.address}` : ''}`} />
          <Row s={s} k="Pickup" t={whenLabel(new Date(b.pickupDateTime).getTime())} />
          <Row s={s} k="Return" t={whenLabel(new Date(b.returnDateTime).getTime())} />
          <Row s={s} k="Advance" t={b.advancePaid > 0 ? `${formatINR(b.advancePaid)} paid` : advanceDue(b) ? `${formatINR(b.payableNow)} to pay now` : b.payableNow > 0 ? `${formatINR(b.payableNow)} at the store` : 'None'} />
        </View>

        {b.status === 'completed' ? (
          <>
            <Text style={s.section}>Your bill</Text>
            <View style={s.card}>
              {lines.map(l => <Row key={l.label} s={s} k={l.label} t={formatINR(l.amount)} />)}
              <Row s={s} k="Total" t={formatINR(b.finalCharge)} />
              <Row s={s} k="Advance paid" t={formatINR(b.advancePaid)} />
              <Row s={s} k="Paid at the store" t={formatINR(b.collected?.amount || 0)} />
              {b.amountDue > 0 ? <Row s={s} k="Still to pay" t={formatINR(b.amountDue)} /> : null}
            </View>
            {b.finalBreakdown?.kmDriven !== null && b.finalBreakdown?.kmDriven !== undefined ? <Text style={s.hint}>{`${b.finalBreakdown.kmDriven} km driven.`}</Text> : null}
          </>
        ) : null}
        {b.status === 'cancelled' && (b.refundedAmount > 0 || b.cancellationFee > 0) ? <Text style={s.hint}>{`${formatINR(b.refundedAmount)} was returned to your wallet${b.cancellationFee > 0 ? `; ${formatINR(b.cancellationFee)} was kept as the cancellation fee` : ''}.`}</Text> : null}

        {note && b.status !== 'completed' && b.status !== 'cancelled' ? <Text style={s.hint}>{note}</Text> : null}
        {error ? <Text style={s.error} accessibilityRole="alert">{error}</Text> : null}
      </ScrollView>
      {canCancel(b) || canEnd(b) ? (
        <View style={[s.footer, { paddingBottom: insets.bottom + 12 }]}>
          {advanceDue(b) ? <PrimaryButton service="taxi" title={busy ? 'Please wait...' : `Pay advance ${formatINR(b.payableNow)}`} onPress={payAdvance} disabled={busy} /> : null}
          {canEnd(b) ? <PrimaryButton service="taxi" title={busy ? 'Please wait...' : 'I am done. End the rental'} onPress={() => act('End the rental?', 'Take the vehicle back to the store. The store checks it and works out the final charge.', 'End rental', () => endRental(b.id))} disabled={busy} /> : null}
          {canCancel(b) ? <PrimaryButton service="taxi" title={busy ? 'Please wait...' : 'Cancel this rental'} onPress={() => act('Cancel this rental?', 'If it is late, part of your advance may be kept.', 'Cancel rental', () => cancelRental(b.id, 'Cancelled by the customer'))} disabled={busy} /> : null}
        </View>
      ) : null}
    </View>
  );
}

// ------------------------------------------------------------------------------------------------- ask for a quote
export function RentalQuoteScreen() {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const v = useVertical('taxi');
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  const { user, requireAuth } = useAuth();
  const back = useBack(navigation);
  const vehicles = useAsync('rental:vehicles:quote', () => listRentalVehicles(null));
  const mine = useAsync(user ? 'rental:quotes' : '', listMyRentalQuotes, { enabled: !!user });
  // The admin answers while the customer is away: look again every time the screen comes to the front, and on a pull.
  useEffect(() => navigation.addListener('focus', () => { dropCache('rental:quotes'); mine.reload?.(); }), [navigation]); // eslint-disable-line react-hooks/exhaustive-deps
  const [refreshing, setRefreshing] = useState(false);
  const onRefresh = async () => { setRefreshing(true); dropCache('rental:quotes'); await mine.reload?.(); setRefreshing(false); };
  const [vehicleId, setVehicleId] = useState('');
  const [hours, setHours] = useState('');
  const [day, setDay] = useState(null);
  const [pickupMs, setPickupMs] = useState(null);
  const [seats, setSeats] = useState('');
  const [bags, setBags] = useState('');
  const [phone, setPhone] = useState(String(user?.phone || '').replace(/\D/g, '').slice(-10));
  const [note, setNote] = useState('');
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState('');
  const [error, setError] = useState('');
  const busyRef = useRef(false);
  const problem = quoteProblem({ hours, phone, pickupMs });

  const send = () => {
    setTried(true);
    if (problem || busyRef.current) return;
    requireAuth(async () => {
      if (busyRef.current) return;
      busyRef.current = true; setBusy(true); setError(''); setDone('');
      try {
        await createRentalQuote({
          vehicleTypeId: vehicleId || undefined, requestedHours: Number(hours), contactPhone: phone,
          ...(pickupMs ? { pickupDateTime: iso(pickupMs), returnDateTime: iso(pickupMs + Number(hours) * 3600_000) } : {}),
          ...(seats ? { seatsNeeded: Number(seats) } : {}), ...(bags ? { luggageNeeded: Number(bags) } : {}), specialRequirements: note.trim(),
        });
        dropCache('rental:quotes');
        setDone('Sent. We will send you a quote here.');
        setHours(''); setNote(''); setSeats(''); setBags(''); setPickupMs(null); setDay(null); setTried(false);
        mine.reload?.();
      } catch (e) { setError(e?.message || 'Could not send your request. Please try again.'); } finally { busyRef.current = false; setBusy(false); }
    });
  };

  return (
    <View style={[s.page, { paddingTop: insets.top }]}>
      <View style={s.header}>
        <Press onPress={back} accessibilityRole="button" accessibilityLabel="Back" style={s.back}><ArrowLeft size={22} color={colors.text} /></Press>
        <View style={{ flex: 1 }}>
          <Text style={s.title}>Ask for a quote</Text>
          <Text style={s.stepText}>Tell us what you need. We reply with a price.</Text>
        </View>
      </View>
      <ScrollView contentContainerStyle={s.scroll} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}>
        {user && (mine.data || []).length ? (
          <>
            <Text style={s.section}>Your requests</Text>
            {(mine.data || []).slice(0, 5).map(q => (
              <View key={q.id} style={[s.card, { marginBottom: 10 }]}>
                <Text style={s.vName}>{q.vehicleName || 'Any vehicle'}</Text>
                <Text style={s.vSub}>{`${q.requestedHours} h${q.pickupDateTime ? ` · ${whenLabel(new Date(q.pickupDateTime).getTime())}` : ''}`}</Text>
                <Text style={[s.vName, { marginTop: 6, color: q.status === 'quoted' ? colors.success : colors.text }]}>{quoteLine(q)}</Text>
                {q.adminNote ? <Text style={s.hint}>{q.adminNote}</Text> : null}
              </View>
            ))}
          </>
        ) : null}

        <Text style={s.section}>Vehicle (optional)</Text>
        <View style={s.chips}>
          <Chip s={s} v={v} label="Any" on={!vehicleId} onPress={() => setVehicleId('')} />
          {(vehicles.data || []).map(x => <Chip key={x.id} s={s} v={v} label={x.name} on={vehicleId === x.id} onPress={() => setVehicleId(x.id)} />)}
        </View>

        <Field label="For how many hours?" required value={hours} onChangeText={t => { setHours(t.replace(/\D/g, '').slice(0, 4)); setDone(''); }} keyboardType="number-pad" containerStyle={{ marginTop: 16 }} />
        <Text style={[s.section, { marginTop: 12 }]}>Pickup (optional)</Text>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.hRow}>
          {[0, 1, 2, 3, 4, 5, 6].map(d => <Chip key={d} s={s} v={v} label={dayLabel(d)} on={day === d} onPress={() => { setDay(d); setPickupMs(null); }} />)}
        </ScrollView>
        {day !== null ? <View style={s.chips}>{timeSlots(day).map(t => <Chip key={t} s={s} v={v} label={clock(t)} on={pickupMs === t} onPress={() => setPickupMs(t)} />)}</View> : null}

        <View style={{ flexDirection: 'row', gap: 12, marginTop: 16 }}>
          <View style={{ flex: 1 }}><Field label="People" value={seats} onChangeText={t => setSeats(t.replace(/\D/g, '').slice(0, 2))} keyboardType="number-pad" /></View>
          <View style={{ flex: 1 }}><Field label="Bags" value={bags} onChangeText={t => setBags(t.replace(/\D/g, '').slice(0, 2))} keyboardType="number-pad" /></View>
        </View>
        <Field label="Phone to reach you" required value={phone} onChangeText={t => setPhone(t.replace(/\D/g, '').slice(0, 10))} keyboardType="phone-pad" prefix="+91" containerStyle={{ marginTop: 4 }} />
        <Field label="Anything else we should know?" value={note} onChangeText={setNote} multiline numberOfLines={3} maxLength={500} containerStyle={{ marginTop: 4 }} />
        {tried && problem ? <Text style={s.error} accessibilityRole="alert">{problem}</Text> : null}
        {error ? <Text style={s.error} accessibilityRole="alert">{error}</Text> : null}
        {done ? <Text style={[s.hint, { color: colors.success }]} accessibilityRole="alert">{done}</Text> : null}
        <View style={{ marginTop: 16 }}><PrimaryButton service="taxi" title={busy ? 'Sending...' : 'Send request'} onPress={send} disabled={busy} /></View>
      </ScrollView>
    </View>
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
    <Press onPress={onPress} disabled={disabled} accessibilityRole="button" accessibilityState={{ selected: on, disabled: !!disabled }} style={[s.seg, on && { backgroundColor: v.color }, disabled && { opacity: 0.45 }]}>
      {Icon ? <Icon size={16} color={on ? v.onColor : s.segText.color} style={{ marginRight: 6 }} /> : null}
      <Text style={[s.segText, on && { color: v.onColor, fontWeight: '600' }]} numberOfLines={1}>{label}</Text>
    </Press>
  );
}
function Row({ s, k, t }) {
  if (!t) return null;
  return (
    <View style={s.sumRow}>
      <Text style={s.sumK}>{k}</Text>
      <Text style={s.sumV} numberOfLines={3}>{t}</Text>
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
    bars: { flexDirection: 'row', gap: 6, marginTop: 12 },
    bar: { height: 4, borderRadius: 2 },
    scroll: { padding: 16, paddingBottom: 32 },
    section: { fontSize: 13, fontWeight: '600', color: colors.textSecondary, marginTop: 18, marginBottom: 8, textTransform: 'uppercase', letterSpacing: 0.4 },
    card: { backgroundColor: colors.surface, borderRadius: radius.lg, padding: 14, ...shadow },
    error: { fontSize: 12, color: colors.danger, marginTop: 8 },
    hint: { fontSize: 12, color: colors.textSecondary, marginTop: 8, lineHeight: 17 },
    chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 10 },
    hRow: { gap: 8, paddingTop: 4 },
    chip: { flexDirection: 'row', alignItems: 'center', minHeight: 44, paddingHorizontal: 14, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface },
    chipText: { fontSize: 13, fontWeight: '500', color: colors.text },
    vehicle: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12, minHeight: 72, borderRadius: radius.lg, borderWidth: 2, borderColor: colors.borderLight, backgroundColor: colors.surface, marginBottom: 10 },
    rowCard: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12, borderRadius: radius.lg, backgroundColor: colors.surface, marginBottom: 10, ...shadow },
    vIcon: { width: 56, height: 56, borderRadius: 28, alignItems: 'center', justifyContent: 'center' },
    vName: { fontSize: 15, fontWeight: '600', color: colors.text },
    vSub: { fontSize: 12, color: colors.textSecondary, marginTop: 2 },
    vFare: { fontSize: 16, fontWeight: '600', color: colors.text },
    thumb: { width: 48, height: 48, borderRadius: radius.md },
    segment: { flexDirection: 'row', gap: 8 },
    seg: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', minHeight: 46, borderRadius: radius.md, backgroundColor: colors.chipBg, paddingHorizontal: 10 },
    segText: { fontSize: 13, fontWeight: '500', color: colors.text },
    sumRow: { flexDirection: 'row', gap: 12, paddingVertical: 6 },
    sumK: { width: 104, fontSize: 12, color: colors.textSecondary },
    sumV: { flex: 1, fontSize: 13, fontWeight: '500', color: colors.text },
    footer: { paddingHorizontal: 16, paddingTop: 10, gap: 8, backgroundColor: colors.bg, borderTopWidth: 1, borderTopColor: colors.borderLight },
  });
