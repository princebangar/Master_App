import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { Check, MapPin, Navigation, PackageCheck, Phone, Store, Undo2 } from 'lucide-react-native';
import { radius, space, useTheme, verticalColor } from '../../theme';
import { useToast } from '../../context/ToastContext';
import { acceptReturn, declineReturn, dropReturn, fetchCurrentReturn, fetchReturnPickups, pickupReturn } from '../../api/rider';
import { mapReturn } from '../../api/mappers';
import { callNumber, openDirections } from '../../utils/nav';
import { digitsOnly } from '../../utils/inputRules';
import { errorText } from '../../utils/errorText';
import { rupees } from '../../utils/format';
import AppText from '../../components/AppText';
import Badge from '../../components/Badge';
import Button from '../../components/Button';
import Card from '../../components/Card';
import CodeBoxes from '../../components/CodeBoxes';
import Screen from '../../components/Screen';
import { EmptyState, ErrorState, Skeleton } from '../../components/States';

const OTP_ERRORS = {
  WRONG_OTP: 'Wrong code. Ask the customer to read their pickup code again.',
  OTP_LOCKED: 'Too many wrong codes. Contact support.',
};

/**
 * Return pickups for a Quick Commerce rider: the ones offered to them, and the one in hand.
 *   offered          Accept / Skip
 *   to_customer      go to the customer, take the 4-digit pickup code from them, "Collected"  (or hand the pickup back)
 *   to_store         go to the store, "Dropped at the store"
 * Every write is single-flight (`busy` holds the id being written), so a double tap sends nothing twice. The server decides; the
 * screen reloads from it after each step.
 */
export default function ReturnPickupsScreen({ navigation }) {
  const { colors } = useTheme();
  const { toast } = useToast();
  const [state, setState] = useState('loading'); // 'loading' | 'ready' | 'error'
  const [err, setErr] = useState(null);
  const [current, setCurrent] = useState(null);
  const [offers, setOffers] = useState([]);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState(''); // '<id>:<action>' while a write is in flight
  const [otp, setOtp] = useState('');
  const [otpError, setOtpError] = useState('');
  const live = useRef(true);
  const lock = useRef(false);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);

  const load = useCallback(async (quiet) => {
    if (!quiet) setState(s => (s === 'ready' ? s : 'loading'));
    try {
      const [c, a] = await Promise.all([fetchCurrentReturn(), fetchReturnPickups()]);
      if (!live.current) return;
      setCurrent(mapReturn(c?.return));
      setOffers((a?.returns || []).map(mapReturn));
      setState('ready');
    } catch (e) {
      if (!live.current) return;
      setErr(e);
      setState(s => (quiet && s === 'ready' ? s : 'error'));
    }
  }, []);

  useFocusEffect(useCallback(() => {
    load();
    const t = setInterval(() => load(true), 20000); // new offers arrive while the screen is open
    return () => clearInterval(t);
  }, [load]));
  useEffect(() => { setOtp(''); setOtpError(''); }, [current?.id, current?.step]);

  const refresh = async () => { setRefreshing(true); await load(true); if (live.current) setRefreshing(false); };

  // One write at a time, whatever the button.
  const run = async (id, action, fn, done) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(`${id}:${action}`);
    try {
      await fn();
      if (done) toast({ type: 'success', title: done });
    } catch (e) {
      const text = OTP_ERRORS[e?.code] || errorText(e, 'Could not complete this. Try again.');
      if (action === 'pickup') setOtpError(text); else toast({ type: 'error', title: 'Not done', message: text });
    } finally {
      lock.current = false;
      if (live.current) setBusy('');
      await load(true);
    }
  };

  const accept = r => run(r.id, 'accept', () => acceptReturn(r.id), 'Pickup accepted');
  const skip = r => run(r.id, 'skip', () => declineReturn(r.id), 'Pickup skipped');
  const handBack = r => run(r.id, 'skip', () => declineReturn(r.id), 'Pickup handed back');
  const collect = r => {
    if (otp.length !== 4) { setOtpError('Enter the 4-digit pickup code'); return; }
    setOtpError('');
    run(r.id, 'pickup', () => pickupReturn(r.id, otp), 'Collected. Take it to the store.');
  };
  const drop = r => run(r.id, 'drop', () => dropReturn(r.id), 'Dropped at the store');

  const back = () => (navigation.canGoBack() ? navigation.goBack() : navigation.navigate('Tabs'));

  return (
    <Screen title="Return pickups" subtitle="Collect returned items and take them back to the store" onBack={back} refreshing={refreshing} onRefresh={refresh}>
      {state === 'loading' ? (
        <View><Skeleton height={150} r={radius.lg} style={{ marginBottom: space.md }} /><Skeleton height={110} r={radius.lg} /></View>
      ) : state === 'error' ? (
        <ErrorState offline={err?.status === 0} message={errorText(err, 'Could not load return pickups.')} onRetry={() => load()} />
      ) : (
        <View>
          {current ? <Current r={current} busy={busy} otp={otp} onOtp={t => { setOtp(digitsOnly(t, 4)); setOtpError(''); }} otpError={otpError} onCollect={collect} onDrop={drop} onHandBack={handBack} /> : null}
          {offers.length ? <AppText variant="caption" color="textMuted" style={{ marginTop: current ? space.lg : 0, marginBottom: space.sm }}>WAITING FOR A RIDER</AppText> : null}
          {offers.map(r => <Offer key={r.id} r={r} busy={busy} locked={Boolean(current)} onAccept={accept} onSkip={skip} />)}
          {!current && !offers.length ? (
            <EmptyState icon={PackageCheck} title="No return pickups" message="When a customer's return is approved near you, it shows up here. Pull down to refresh." />
          ) : null}
        </View>
      )}
    </Screen>
  );
}

function Items({ items }) {
  return (
    <View style={{ marginTop: space.sm }}>
      {items.map((i, k) => <AppText key={k} variant="small" color="textSecondary" numberOfLines={1}>{i.qty} × {i.name}</AppText>)}
    </View>
  );
}

function Offer({ r, busy, locked, onAccept, onSkip }) {
  const accepting = busy === `${r.id}:accept`;
  const skipping = busy === `${r.id}:skip`;
  const working = Boolean(busy);
  return (
    <Card style={{ marginBottom: space.md }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <Badge label="Return pickup" tone="qc" icon={Undo2} />
        <AppText variant="bodyStrong" color="success">{rupees(r.earning)}</AppText>
      </View>
      <AppText variant="bodyStrong" style={{ marginTop: space.md }} numberOfLines={1}>{r.store.name}</AppText>
      <AppText variant="small" color="textSecondary" numberOfLines={2}>Collect from {r.customer.address || 'the customer'}</AppText>
      <Items items={r.items} />
      {locked ? <AppText variant="small" color="warning" style={{ marginTop: space.sm }}>Finish your current pickup before accepting another.</AppText> : null}
      <View style={{ flexDirection: 'row', marginTop: space.md }}>
        <View style={{ flex: 1, marginRight: space.sm }}><Button title="Skip" variant="outline" size="md" loading={skipping} loadingTitle="Please wait…" disabled={working || locked} onPress={() => onSkip(r)} /></View>
        <View style={{ flex: 1 }}><Button title="Accept" size="md" icon={Check} loading={accepting} loadingTitle="Accepting…" disabled={working || locked} onPress={() => onAccept(r)} /></View>
      </View>
    </Card>
  );
}

function Current({ r, busy, otp, onOtp, otpError, onCollect, onDrop, onHandBack }) {
  const { colors } = useTheme();
  const vc = verticalColor(colors, 'qc');
  const toStore = r.step === 'to_store';
  const place = toStore ? { name: r.store.name, address: r.store.address, phone: r.store.phone, point: r.store.point, Icon: Store } : { name: r.customer.name, address: r.customer.address, phone: r.customer.phone, point: r.customer.point, Icon: MapPin };
  const working = Boolean(busy);
  return (
    <View style={{ backgroundColor: vc.bg, borderRadius: radius.lg, padding: space.lg, borderWidth: 1.5, borderColor: vc.fg }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <Badge label="Return in progress" tone="qc" icon={Undo2} />
        <AppText variant="bodyStrong" color="success">{rupees(r.earning)}</AppText>
      </View>
      <AppText variant="h2" style={{ marginTop: space.md }}>{toStore ? 'Drop at the store' : 'Collect from customer'}</AppText>
      <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: space.sm }}>
        <place.Icon size={18} color={vc.fg} />
        <View style={{ flex: 1, marginLeft: space.sm }}>
          <AppText variant="bodyStrong" numberOfLines={1}>{place.name}</AppText>
          <AppText variant="small" color="textSecondary" numberOfLines={3}>{place.address}</AppText>
        </View>
      </View>
      <Items items={r.items} />
      <View style={{ flexDirection: 'row', marginTop: space.md }}>
        <View style={{ flex: 1, marginRight: space.sm }}><Button title="Navigate" variant="outline" size="md" icon={Navigation} disabled={!place.point} onPress={() => openDirections(place.point, place.name)} /></View>
        <View style={{ flex: 1 }}><Button title="Call" variant="outline" size="md" icon={Phone} disabled={!place.phone} onPress={() => callNumber(place.phone)} /></View>
      </View>

      {toStore ? (
        <View style={{ marginTop: space.lg }}>
          <Button title="Dropped at the store" tint={vc.fg} icon={Check} loading={busy === `${r.id}:drop`} loadingTitle="Saving…" disabled={working} onPress={() => onDrop(r)} />
        </View>
      ) : (
        <View style={{ marginTop: space.lg }}>
          <AppText variant="smallStrong" style={{ textAlign: 'center', marginBottom: space.sm }}>Ask the customer for their 4-digit pickup code</AppText>
          <CodeBoxes length={4} value={otp} onChange={onOtp} error={Boolean(otpError)} label="Pickup code" editable={!working} />
          {otpError ? <AppText variant="smallStrong" color="danger" style={{ textAlign: 'center', marginTop: space.sm }}>{otpError}</AppText> : null}
          <View style={{ marginTop: space.md }}>
            <Button title="Collected" tint={vc.fg} icon={Check} loading={busy === `${r.id}:pickup`} loadingTitle="Checking…" disabled={working || otp.length !== 4} onPress={() => onCollect(r)} />
          </View>
          <View style={{ marginTop: space.sm }}>
            <Button title="Hand this pickup back" variant="ghost" size="md" loading={busy === `${r.id}:skip`} loadingTitle="Please wait…" disabled={working} onPress={() => onHandBack(r)} />
          </View>
        </View>
      )}
    </View>
  );
}
