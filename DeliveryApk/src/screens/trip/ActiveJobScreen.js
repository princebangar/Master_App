import React, { useEffect, useMemo, useState } from 'react';
import { View } from 'react-native';
import { Alert } from '../../components/AppAlert';
import { Banknote, Check, MapPin, MessageCircle, Navigation, Package, Phone, User } from 'lucide-react-native';
import { radius, space, useTheme, verticalColor } from '../../theme';
import { useJobs } from '../../context/JobContext';
import { useToast } from '../../context/ToastContext';
import { fetchCancelReasons } from '../../api/taxi';
import { callNumber, openDirections } from '../../utils/nav';
import { rupees, dateTimeLabel } from '../../utils/format';
import AppText from '../../components/AppText';
import Badge from '../../components/Badge';
import Button from '../../components/Button';
import Card from '../../components/Card';
import CancelReasonSheet from '../../components/CancelReasonSheet';
import CodeBoxes from '../../components/CodeBoxes';
import Screen from '../../components/Screen';
import { EmptyState } from '../../components/States';

const STEPS = [
  { key: 'toPickup', label: 'Pickup' },
  { key: 'atPickup', label: 'Start' },
  { key: 'toDrop', label: 'Drop' },
  { key: 'atDrop', label: 'Finish' },
];
// A parcel names the same steps by what happens to the parcel.
const PARCEL_LABELS = { atPickup: 'Collect', toDrop: 'Deliver', atDrop: 'Hand over' };
const stepIndex = s => Math.max(0, STEPS.findIndex(x => x.key === s));

/**
 * A ride or a parcel in progress: the same four steps for both.
 *   toPickup  drive to the pickup                       -> "I have reached the pickup"   (the server checks you are within 500 m)
 *   atPickup  take the passenger / parcel               -> the PICKUP code (the sender or passenger tells you)
 *   toDrop    drive to the drop                         -> "I have reached the drop"
 *   atDrop    collect cash if it is a cash trip, and for a parcel the receiver's DELIVERY code -> complete
 * The driver is never sent either code: the server checks what is typed here and says if it is wrong (5 wrong delivery codes lock it).
 */
export default function ActiveJobScreen({ navigation }) {
  const { colors } = useTheme();
  const { toast } = useToast();
  const { active, busy, advance, cancelTrip } = useJobs();
  const [code, setCode] = useState('');
  const [codeError, setCodeError] = useState('');
  const [reasons, setReasons] = useState(null); // the admin's cancel reasons while the "why cancel" sheet is open
  const [asking, setAsking] = useState(false);
  const [cancelling, setCancelling] = useState(false);

  // a new step starts with an empty code box
  useEffect(() => { setCode(''); setCodeError(''); }, [active?.step, active?.id]);
  // the trip ended (completed, called off): leave this screen
  useEffect(() => { if (!active && navigation.canGoBack()) navigation.goBack(); }, [active, navigation]);

  const vc = useMemo(() => verticalColor(colors, active?.kind), [colors, active?.kind]);
  if (!active) return <Screen title="Trip" onBack={() => navigation.goBack()}><EmptyState icon={Package} title="No trip in hand" message="Accept a ride or a parcel request to start." /></Screen>;

  const isParcel = active.kind === 'parcel';
  const p = active.parcel;
  const step = active.step;
  const idx = stepIndex(step);
  const toPickup = step === 'toPickup' || step === 'atPickup';
  const target = toPickup ? active.pickup : active.drop;
  const contact = isParcel
    ? (toPickup ? { name: p?.senderName, phone: p?.senderMobile, role: 'Sender' } : { name: p?.receiverName, phone: p?.receiverMobile, role: 'Receiver' })
    : { name: active.customer?.name, phone: active.customer?.phone, role: 'Passenger' };
  const cashHere = step === 'atDrop' && active.payment.isCod;
  const needsDeliveryCode = step === 'atDrop' && isParcel;

  const run = async (status, withCode) => {
    setCodeError('');
    const r = await advance(status, withCode ? code : undefined);
    if (!r?.ok) {
      if (withCode) setCodeError(r?.message || 'That did not work. Try again.');
      else toast({ type: 'error', title: 'Could not update', message: r?.message });
    }
  };

  const noun = isParcel ? 'parcel delivery' : 'ride';
  // Asks WHY first (the admin's list; the sheet is also the confirmation). No list: the plain question.
  const confirmCancel = async () => {
    if (asking || cancelling) return;
    setAsking(true);
    const list = await fetchCancelReasons();
    setAsking(false);
    if (list.length) { setReasons(list); return; }
    Alert.alert(
      `Cancel this ${noun}?`,
      'Cancel only if you cannot do it. The customer is told, and too many cancellations can affect your account.',
      [{ text: 'Keep it', style: 'cancel' }, { text: 'Cancel trip', style: 'destructive', onPress: () => cancelTrip('Cancelled by driver') }],
    );
  };
  const submitCancel = async reason => {
    if (cancelling) return;
    setCancelling(true);
    const done = await cancelTrip(reason);
    setCancelling(false);
    if (done) setReasons(null);
  };

  const nextTitle = step === 'toPickup' ? 'I have reached the pickup'
    : step === 'atPickup' ? (isParcel ? 'Take the parcel' : 'Start the trip')
    : step === 'toDrop' ? 'I have reached the drop'
    : isParcel ? 'Hand over and complete' : 'Complete the trip';
  const onNext = () => (step === 'toPickup' ? run('arriving') : step === 'atPickup' ? run('started', true) : step === 'toDrop' ? run('arrived') : run('completed', needsDeliveryCode));
  const needsCode = step === 'atPickup' || needsDeliveryCode;
  const ready = !needsCode || code.length === 4;

  return (
    <Screen title={isParcel ? 'Your parcel' : 'Your ride'} subtitle={active.code} onBack={() => navigation.goBack()}
      bottom={(
        <View style={{ paddingHorizontal: space.lg, paddingVertical: space.md }}>
          <Button title={nextTitle} loadingTitle="Please wait…" loading={Boolean(busy)} disabled={!ready} onPress={onNext} tint={vc.fg} />
          {step === 'toPickup' || step === 'atPickup' ? <Button title="Cancel this trip" variant="ghost" loading={asking} disabled={Boolean(busy)} onPress={confirmCancel} style={{ marginTop: space.xs }} /> : null}
        </View>
      )}>
      {/* progress */}
      <View style={{ flexDirection: 'row', marginBottom: space.lg }}>
        {STEPS.map((s0, i) => { const s = isParcel ? { ...s0, label: PARCEL_LABELS[s0.key] || s0.label } : s0; return (
          <View key={s.key} style={{ flex: 1, alignItems: 'center' }}>
            <View style={{ width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: i <= idx ? vc.fg : colors.borderLight }}>
              {i < idx ? <Check size={16} color={colors.white} /> : <AppText variant="smallStrong" color={i <= idx ? colors.white : 'textMuted'}>{i + 1}</AppText>}
            </View>
            <AppText variant="caption" color={i === idx ? 'text' : 'textMuted'} style={{ marginTop: space.xs }}>{s.label}</AppText>
          </View>
        ); })}
      </View>

      <Card>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
          <Badge label={isParcel ? 'Parcel' : active.isOutstation ? (active.outstation?.tripType === 'round_trip' ? 'Outstation · round trip' : 'Outstation · one way') : 'Ride'} tone={active.kind} icon={isParcel ? Package : User} />
          <AppText variant="h2">{rupees(active.fare)}</AppText>
        </View>
        {active.scheduledFor && ['toPickup', 'atPickup'].includes(active.step) ? <AppText variant="smallStrong" color="primary" style={{ marginTop: space.sm }}>{`Booked for later: pickup at ${dateTimeLabel(new Date(active.scheduledFor))}`}</AppText> : null}
        <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: space.sm }}>
          <Banknote size={14} color={colors.textSecondary} />
          <AppText variant="smallStrong" color="textSecondary" style={{ marginLeft: space.xs }}>
            {isParcel && p?.payer === 'receiver' ? 'Receiver pays cash on delivery' : active.payment.isCod ? 'Cash trip: you collect the fare' : 'Paid online: nothing to collect'}
          </AppText>
        </View>
      </Card>

      <Card style={{ marginTop: space.md }}>
        <View style={{ flexDirection: 'row', alignItems: 'flex-start' }}>
          {toPickup ? <Navigation size={20} color={colors.success} /> : <MapPin size={20} color={colors.danger} />}
          <View style={{ flex: 1, marginLeft: space.md }}>
            <AppText variant="smallStrong" color="textSecondary">{toPickup ? 'Pickup' : 'Drop'}</AppText>
            <AppText variant="bodyStrong">{target.address}</AppText>
          </View>
        </View>
        <View style={{ flexDirection: 'row', marginTop: space.md }}>
          <Button title="Navigate" variant="secondary" size="md" icon={Navigation} full={false} onPress={() => openDirections(target.point, target.address, toPickup ? [] : (active.stops || []).map(s => s.point))} style={{ marginRight: space.sm }} />
          {!isParcel ? <Button title="Chat" variant="outline" size="md" icon={MessageCircle} full={false} onPress={() => navigation.navigate('Chat', { kind: 'ride', rideId: active.id, name: contact.name, phone: contact.phone })} style={{ marginRight: space.sm }} /> : null}
          {contact.phone ? <Button title={`Call ${contact.role.toLowerCase()}`} variant="outline" size="md" icon={Phone} full={false} onPress={() => callNumber(contact.phone)} /> : null}
        </View>
        {contact.name ? <AppText variant="small" color="textSecondary" style={{ marginTop: space.sm }}>{contact.role}: {contact.name}</AppText> : null}
      </Card>

      {(active.stops || []).length ? (
        <Card style={{ marginTop: space.md }}>
          <AppText variant="bodyStrong">{active.stops.length === 1 ? '1 stop on the way' : `${active.stops.length} stops on the way`}</AppText>
          <AppText variant="small" color="textSecondary" style={{ marginBottom: space.sm }}>{toPickup ? 'After the pickup, stop here before the drop. Navigate then takes you through them in order.' : 'Pass these before the drop. Navigate takes you through them in order.'}</AppText>
          {active.stops.map((s, i) => (
            <View key={`${i}-${s.address}`} style={{ flexDirection: 'row', alignItems: 'flex-start', marginTop: i ? space.sm : 0 }}>
              <View style={{ width: 22, height: 22, borderRadius: 11, backgroundColor: vc.bg, alignItems: 'center', justifyContent: 'center' }}>
                <AppText variant="caption" color={vc.fg}>{i + 1}</AppText>
              </View>
              <AppText variant="body" style={{ flex: 1, marginLeft: space.sm }}>{s.address}</AppText>
            </View>
          ))}
        </Card>
      ) : null}

      {step === 'atPickup' ? (
        <Card style={{ marginTop: space.md }}>
          <AppText variant="bodyStrong">Pickup code</AppText>
          <AppText variant="small" color="textSecondary" style={{ marginBottom: space.md }}>
            Ask the {isParcel ? 'sender' : 'passenger'} for the 4-digit code{isParcel ? ' and take the parcel only after you have checked it' : ''}.
          </AppText>
          <CodeBoxes length={4} value={code} onChange={v => { setCode(v); setCodeError(''); }} error={Boolean(codeError)} label="Pickup code" />
          {codeError ? <AppText variant="small" color="danger" style={{ marginTop: space.sm }}>{codeError}</AppText> : null}
        </Card>
      ) : null}

      {cashHere ? (
        <Card style={{ marginTop: space.md, backgroundColor: colors.successLight }}>
          <AppText variant="bodyStrong" color="success">Collect {rupees(active.fare)} in cash</AppText>
          <AppText variant="small" color="textSecondary">from the {isParcel && p?.payer === 'receiver' ? 'receiver' : isParcel ? 'sender or receiver, as agreed' : 'passenger'}, then complete the trip.</AppText>
        </Card>
      ) : null}

      {needsDeliveryCode ? (
        <Card style={{ marginTop: space.md }}>
          <AppText variant="bodyStrong">Delivery code</AppText>
          <AppText variant="small" color="textSecondary" style={{ marginBottom: space.md }}>Ask the receiver for their 4-digit code. Hand over the parcel only when it matches.</AppText>
          <CodeBoxes length={4} value={code} onChange={v => { setCode(v); setCodeError(''); }} error={Boolean(codeError)} label="Delivery code" />
          {codeError ? <AppText variant="small" color="danger" style={{ marginTop: space.sm }}>{codeError}</AppText> : null}
        </Card>
      ) : null}

      {isParcel && p ? (
        <Card style={{ marginTop: space.md }}>
          <AppText variant="bodyStrong">Parcel</AppText>
          <Line k="What" v={[p.category, p.weight].filter(Boolean).join(' · ')} />
          <Line k="Sender" v={[p.senderName, p.senderMobile].filter(Boolean).join(' · ')} />
          <Line k="Receiver" v={[p.receiverName, p.receiverMobile].filter(Boolean).join(' · ')} />
          <Line k="Inside" v={p.description} />
          <Line k="Note" v={p.instructions} />
        </Card>
      ) : null}
      <CancelReasonSheet visible={!!reasons} reasons={reasons} noun={noun} busy={cancelling} onPick={submitCancel} onClose={() => setReasons(null)} />
    </Screen>
  );
}

function Line({ k, v }) {
  if (!v) return null;
  return (
    <View style={{ flexDirection: 'row', marginTop: space.sm }}>
      <AppText variant="small" color="textSecondary" style={{ width: 70 }}>{k}</AppText>
      <AppText variant="smallStrong" style={{ flex: 1 }}>{v}</AppText>
    </View>
  );
}
