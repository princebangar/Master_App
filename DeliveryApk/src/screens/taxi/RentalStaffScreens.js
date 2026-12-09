import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Image, Linking, View } from 'react-native';
import { Alert } from '../../components/AppAlert';
import { useFocusEffect } from '@react-navigation/native';
import { Car, ChevronRight, Phone } from 'lucide-react-native';
import { space, radius, useTheme } from '../../theme';
import { fetchStaffMe, fetchStoreBookings, fetchStoreBooking, confirmBooking, cancelBookingAtStore, handoverBooking, returnBooking, previewReturn } from '../../api/rentalStaff';
import { statusLabel, TABS, inTab, actionsOf, handoverProblem, returnProblem, paymentInfo } from '../../utils/rentalStaff';
import { dateTimeLabel, rupees } from '../../utils/format';
import { errorText } from '../../utils/errorText';
import AppText from '../../components/AppText';
import Badge from '../../components/Badge';
import Button from '../../components/Button';
import Card from '../../components/Card';
import Field from '../../components/Field';
import Pressable from '../../components/Pressable';
import Screen from '../../components/Screen';
import Segmented from '../../components/Segmented';
import { EmptyState, ErrorState, Skeleton } from '../../components/States';
import PhotoField from '../auth/PhotoField';

const TONE = { pending: 'warning', confirmed: 'info', assigned: 'info', end_requested: 'warning', completed: 'success', cancelled: 'danger' };
const time = d => dateTimeLabel(d ? new Date(d) : null);

/** The bookings at the staff member's store, in four tabs. */
export function RentalStoreScreen({ navigation }) {
  const { colors } = useTheme();
  const [me, setMe] = useState(null);
  const [list, setList] = useState(null);
  const [error, setError] = useState('');
  const [tab, setTab] = useState('new');
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try {
      const m = await fetchStaffMe();
      setMe(m);
      if (!m.isStaff) { setList([]); return; }
      setList(await fetchStoreBookings(m.stores[0].id));
      setError('');
    } catch (e) { setError(errorText(e, 'Could not load the bookings.')); }
  }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  const refresh = async () => { setRefreshing(true); await load(); setRefreshing(false); };

  const shown = inTab(list, tab);
  return (
    <Screen title="Rental store" subtitle={me?.stores?.[0]?.name} onBack={() => navigation.goBack()} refreshing={refreshing} onRefresh={refresh}>
      {me && !me.isStaff ? (
        <EmptyState icon={Car} title="You are not set up for a store" message="Ask the admin to add your phone number to a rental store." />
      ) : (
        <>
          <Segmented scrollable options={TABS.map(t => ({ key: t.key, label: t.label, count: inTab(list, t.key).length || undefined }))} value={tab} onChange={setTab} style={{ marginBottom: space.md }} />
          {!list && !error ? <><Skeleton height={84} r={radius.lg} style={{ marginBottom: space.md }} /><Skeleton height={84} r={radius.lg} /></> : null}
          {error && !list ? <ErrorState message={error} onRetry={load} /> : null}
          {list && !shown.length ? <EmptyState icon={Car} title="Nothing here" message={tab === 'new' ? 'New bookings show up here.' : 'No bookings in this list.'} /> : null}
          {shown.map(b => (
            <Pressable key={b.id} accessibilityLabel={`${b.vehicleName}, ${statusLabel(b.status)}`} onPress={() => navigation.navigate('RentalBooking', { id: b.id, storeId: me.stores[0].id })} style={{ marginBottom: space.md }}>
              <Card>
                <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                  <View style={{ flex: 1 }}>
                    <AppText variant="bodyStrong">{b.vehicleName}</AppText>
                    <AppText variant="small" color="textSecondary">{`${b.contactName || 'Customer'} · ${b.bookingReference}`}</AppText>
                    <AppText variant="small" color="textSecondary">{`${time(b.pickupDateTime)} to ${time(b.returnDateTime)}`}</AppText>
                    {b.status !== 'completed' ? <AppText variant="small" color={paymentInfo(b, rupees).tone}>{paymentInfo(b, rupees).text}</AppText> : null}
                    <View style={{ flexDirection: 'row', marginTop: space.sm }}><Badge label={statusLabel(b.status)} tone={TONE[b.status] || 'info'} /></View>
                  </View>
                  <ChevronRight size={22} color={colors.textSecondary} />
                </View>
              </Card>
            </Pressable>
          ))}
        </>
      )}
    </Screen>
  );
}

/** One booking: the customer's papers, and what the store does next (confirm, hand over, take back, cancel). */
export function RentalBookingScreen({ navigation, route }) {
  const { colors } = useTheme();
  const { id, storeId } = route.params || {};
  const [b, setB] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState(null); // 'handover' | 'return' | null
  const [f, setF] = useState({ registration: '', meter: '', fuel: '', notes: '', collected: '', method: 'cash' });
  const [photos, setPhotos] = useState([null, null, null]);
  const [problem, setProblem] = useState('');
  const busyRef = useRef(false);

  const load = useCallback(async () => {
    try { setB(await fetchStoreBooking(id, storeId)); setError(''); } catch (e) { setError(errorText(e, 'Could not load this booking.')); }
  }, [id, storeId]);
  useEffect(() => { load(); }, [load]);
  // The customer ends the rental and the status moves on in the app: look again every 20 seconds while this one is open and no form is being filled.
  useEffect(() => {
    if (!b || form || busy || b.status === 'completed' || b.status === 'cancelled') return undefined;
    const t = setInterval(load, 20_000);
    return () => clearInterval(t);
  }, [b, form, busy, load]);

  // With a meter reading on the take-back form, ask the server what the return comes to, so the store knows how much to collect before it completes.
  const [preview, setPreview] = useState(null);
  useEffect(() => {
    if (form !== 'return' || !String(f.meter).trim()) { setPreview(null); return undefined; }
    let live = true;
    const t = setTimeout(async () => {
      try { const p = await previewReturn(id, storeId, f.meter); if (live) setPreview(p); } catch { if (live) setPreview(null); }
    }, 600);
    return () => { live = false; clearTimeout(t); };
  }, [form, f.meter, id, storeId]);

  const openForm = kind => { setF({ registration: '', meter: '', fuel: '', notes: '', collected: '', method: 'cash' }); setPhotos([null, null, null]); setProblem(''); setPreview(null); setForm(kind); };

  const run = async fn => {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true); setError('');
    try { setB(await fn()); setForm(null); setPhotos([null, null, null]); } catch (e) { setError(errorText(e, 'That did not go through. Try again.')); } finally { busyRef.current = false; setBusy(false); }
  };
  const chosen = () => photos.filter(Boolean);
  const set = k => v => { setProblem(''); setF(x => ({ ...x, [k]: v })); };

  if (!b) {
    return (
      <Screen title="Booking" onBack={() => navigation.goBack()}>
        {error ? <ErrorState message={error} onRetry={load} /> : <Skeleton height={160} r={radius.lg} />}
      </Screen>
    );
  }
  const can = actionsOf(b.status);
  const pay = paymentInfo(b, rupees);
  const meterOut = b.handover?.meterReading ?? null;
  const submitHandover = () => {
    const p = handoverProblem({ registration: f.registration, meter: f.meter });
    setProblem(p);
    if (p) return;
    run(() => handoverBooking(id, { storeId, registration: f.registration.trim(), meterReading: f.meter, fuelLevel: f.fuel, notes: f.notes }, chosen()));
  };
  const submitReturn = () => {
    const p = returnProblem({ meter: f.meter, meterOut, collected: f.collected });
    setProblem(p);
    if (p) return;
    run(() => returnBooking(id, { storeId, meterReading: f.meter, fuelLevel: f.fuel, notes: f.notes, collectedAmount: f.collected || 0, collectMethod: f.method }, chosen()));
  };
  const askCancel = () => Alert.alert('Cancel this booking?', 'The customer is told and the advance is handled by the booking rules.', [
    { text: 'Not now', style: 'cancel' },
    { text: 'Cancel booking', style: 'destructive', onPress: () => run(() => cancelBookingAtStore(id, storeId, 'Cancelled by the store')) },
  ]);

  const docs = b.kycDocuments || {};
  const finished = b.status === 'completed';
  return (
    <Screen title={b.vehicleName} subtitle={b.bookingReference} onBack={() => navigation.goBack()}>
      <Card style={{ marginBottom: space.md }}>
        <Badge label={statusLabel(b.status)} tone={TONE[b.status] || 'info'} />
        <AppText variant="bodyStrong" style={{ marginTop: space.sm }}>{b.contactName || 'Customer'}</AppText>
        {b.contactPhone ? (
          <Pressable accessibilityLabel={`Call ${b.contactPhone}`} onPress={() => Linking.openURL(`tel:${b.contactPhone}`)} style={{ flexDirection: 'row', alignItems: 'center', minHeight: 44 }}>
            <Phone size={16} color={colors.primary} /><AppText variant="body" color="primary" style={{ marginLeft: space.sm }}>{b.contactPhone}</AppText>
          </Pressable>
        ) : null}
        <AppText variant="small" color="textSecondary">{`Package: ${b.selectedPackage?.label || ''} · ${rupees(b.selectedPackage?.price)}`}</AppText>
        <AppText variant="small" color="textSecondary">{`Pickup: ${time(b.pickupDateTime)}`}</AppText>
        <AppText variant="small" color="textSecondary">{`Return: ${time(b.returnDateTime)}`}</AppText>
        <AppText variant="smallStrong" color={pay.tone}>{pay.text}</AppText>
        {b.assignedVehicle?.registration ? <AppText variant="small" color="textSecondary">{`Vehicle: ${b.assignedVehicle.registration}`}</AppText> : null}
      </Card>

      {docs.drivingLicense?.imageUrl || docs.aadhaarCard?.imageUrl ? (
        <Card style={{ marginBottom: space.md }}>
          <AppText variant="bodyStrong" style={{ marginBottom: space.sm }}>Documents of the customer</AppText>
          <AppText variant="small" color="textSecondary" style={{ marginBottom: space.sm }}>Match these with the originals the customer brings.</AppText>
          <View style={{ flexDirection: 'row', gap: space.md }}>
            {[['Driving licence', docs.drivingLicense?.imageUrl], ['Aadhaar card', docs.aadhaarCard?.imageUrl]].map(([label, uri]) => (
              <View key={label} style={{ flex: 1 }}>
                {uri ? <Image source={{ uri }} style={{ height: 110, borderRadius: radius.md, backgroundColor: colors.border }} resizeMode="cover" accessibilityLabel={label} /> : null}
                <AppText variant="small" color="textSecondary" style={{ marginTop: 4 }}>{label}</AppText>
              </View>
            ))}
          </View>
        </Card>
      ) : null}

      {b.handover?.at ? (
        <Card style={{ marginBottom: space.md }}>
          <AppText variant="bodyStrong">Handed over</AppText>
          <AppText variant="small" color="textSecondary">{`${time(b.handover.at)} · meter ${b.handover.meterReading ?? '-'} km${b.handover.fuelLevel ? ` · fuel ${b.handover.fuelLevel}` : ''}`}</AppText>
        </Card>
      ) : null}
      {finished ? (
        <Card style={{ marginBottom: space.md }}>
          <AppText variant="bodyStrong">{`Final charge ${rupees(b.finalCharge)}`}</AppText>
          <AppText variant="small" color="textSecondary">{`Advance ${rupees(b.advancePaid)} · taken at the counter ${rupees(b.collected?.amount || 0)}${b.amountDue > 0 ? ` · still due ${rupees(b.amountDue)}` : ''}`}</AppText>
        </Card>
      ) : null}

      {form ? (
        <Card style={{ marginBottom: space.md }}>
          <AppText variant="h3" style={{ marginBottom: space.md }}>{form === 'handover' ? 'Hand over the vehicle' : 'Take the vehicle back'}</AppText>
          {form === 'handover' ? <Field label="Registration number" required value={f.registration} onChangeText={set('registration')} autoCapitalize="characters" /> : null}
          <Field label="Meter reading (km)" required value={f.meter} onChangeText={set('meter')} kind="amount" hint={form === 'return' && meterOut !== null ? `It was ${meterOut} km when the vehicle went out.` : undefined} />
          <Field label="Fuel level" value={f.fuel} onChangeText={set('fuel')} hint="For example full, half, quarter" />
          <Field label="Notes (scratches, damage)" value={f.notes} onChangeText={set('notes')} multiline />
          {form === 'return' ? <Field label="Amount taken at the counter" value={f.collected} onChangeText={set('collected')} kind="amount" prefix="₹" hint="Cash or UPI the customer paid now. Leave empty if nothing was taken." /> : null}
          {form === 'return' && preview ? (
            <Card flat tone="info" style={{ marginBottom: space.sm }}>
              <AppText variant="bodyStrong">{`Final charge ${rupees(preview.total)}`}</AppText>
              <AppText variant="small" color="textSecondary">{`${preview.kmDriven ?? 0} km driven${preview.extraKm > 0 ? `, ${preview.extraKm} extra km` : ''}${preview.extraHours > 0 ? `, ${preview.extraHours} extra h` : ''} · advance paid ${rupees(preview.advancePaid)}`}</AppText>
              <AppText variant="bodyStrong" style={{ marginTop: space.xs }}>{`Collect ${rupees(preview.due)}`}</AppText>
              {preview.due > 0 && String(f.collected) !== String(preview.due) ? <Button title={`Fill ${rupees(preview.due)}`} variant="secondary" size="sm" full={false} style={{ marginTop: space.sm }} onPress={() => set('collected')(String(preview.due))} /> : null}
            </Card>
          ) : null}
          <AppText variant="bodyStrong" style={{ marginVertical: space.sm }}>Photos of the vehicle</AppText>
          {photos.map((p, i) => <PhotoField key={i} label={`Photo ${i + 1}`} value={p} onChange={v => setPhotos(a => a.map((x, j) => (j === i ? v : x)))} disabled={busy} />)}
          {problem ? <AppText variant="small" color="danger" style={{ marginTop: space.sm }} accessibilityRole="alert">{problem}</AppText> : null}
          <Button title={form === 'handover' ? 'Hand over' : 'Complete the return'} loading={busy} loadingTitle="Please wait…" onPress={form === 'handover' ? submitHandover : submitReturn} style={{ marginTop: space.md }} />
          <Button title="Close" variant="ghost" onPress={() => { setForm(null); setProblem(''); }} disabled={busy} style={{ marginTop: space.sm }} />
        </Card>
      ) : null}

      {error ? <AppText variant="small" color="danger" style={{ marginBottom: space.md }} accessibilityRole="alert">{error}</AppText> : null}

      {!form ? (
        <View style={{ gap: space.sm }}>
          {can.confirm ? <Button title="Confirm booking" disabled={pay.waiting} loading={busy} loadingTitle="Please wait…" onPress={() => run(() => confirmBooking(id, storeId))} /> : null}
          {can.handover ? <Button title="Hand over the vehicle" disabled={busy} onPress={() => openForm('handover')} /> : null}
          {can.takeBack ? <Button title="Take the vehicle back" disabled={busy} onPress={() => openForm('return')} /> : null}
          {can.cancel ? <Button title="Cancel booking" variant="danger" disabled={busy} onPress={askCancel} /> : null}
        </View>
      ) : null}
    </Screen>
  );
}
