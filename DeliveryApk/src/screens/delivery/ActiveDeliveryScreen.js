import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Animated, Easing, Image, Keyboard, ScrollView, View } from 'react-native';
import FocusedStatusBar from '../../components/FocusedStatusBar';
import PayOnlineSheet from '../../components/PayOnlineSheet';
import { PickupOtp, PickupQr, PickupDirect, QrScanner } from '../../components/PickupVerify';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AlertTriangle, ArrowLeft, Banknote, Camera, Check, CreditCard, HelpCircle, MessageCircle, MessageSquareWarning, Navigation, Package, Phone, Store, User } from 'lucide-react-native';
import { radius, shadows, space, useTheme, verticalColor } from '../../theme';
import { useDuty } from '../../context/DutyContext';
import { useToast } from '../../context/ToastContext';
import { fetchRoute, uploadBillPhoto } from '../../api/rider';
import { decodePolyline } from '../../utils/polyline';
import { etaMinutes, kmLabel } from '../../utils/geo';
import { callNumber, openDirections } from '../../utils/nav';
import { digitsOnly } from '../../utils/inputRules';
import { pickPhoto } from '../../utils/pickPhoto';
import { rupees } from '../../utils/format';
import AppText from '../../components/AppText';
import Badge from '../../components/Badge';
import Button from '../../components/Button';
import CodeBoxes from '../../components/CodeBoxes';
import Field from '../../components/Field';
import LiveMap from '../../components/LiveMap';
import Pressable from '../../components/Pressable';
import Sheet from '../../components/Sheet';
import { errorText } from '../../utils/errorText';
import { useReducedMotion } from '../../utils/motion';

const STEPS = [
  { key: 'to_pickup', label: 'Pickup' },
  { key: 'at_pickup', label: 'Collect' },
  { key: 'to_drop', label: 'Deliver' },
  { key: 'at_drop', label: 'Hand over' },
];
const stepIndex = s => Math.max(0, STEPS.findIndex(x => x.key === s));

/**
 * The delivery in progress, same flow for Food and QC (only the pickup place differs):
 *   to_pickup  -> navigate to the restaurant / store, "I have reached"
 *   at_pickup  -> verify with the order's pickup method (OTP by default, or QR / photo / plain confirm), confirm pickup
 *   to_drop    -> navigate to the customer, "I have reached"
 *   at_drop    -> ask the customer's 4-digit code, collect cash if COD, complete. The order cannot be finished without the code.
 * Every button is single-flight (`busy`), so a double tap sends nothing twice.
 */
export default function ActiveDeliveryScreen({ navigation }) {
  const { colors, isDark } = useTheme();
  const insets = useSafeAreaInsets();
  const { toast } = useToast();
  const { active, position, busy, advance, deliver, releaseOrder, reloadActive } = useDuty();

  const [route, setRoute] = useState([]);
  const [routeInfo, setRouteInfo] = useState(null);
  const [pickupOtp, setPickupOtp] = useState('');
  const [scan, setScan] = useState(false); // the QR scanner is open
  const method = active?.pickupMethod || ''; // how this order's pickup is verified ('' = an older order with no method: a plain confirm)
  const [noError, setNoError] = useState('');
  const [bill, setBill] = useState({ uri: '', url: '', uploading: false });
  const [otp, setOtp] = useState('');
  const [otpError, setOtpError] = useState('');
  const [sheet, setSheet] = useState(''); // '' | 'release' | 'help' | 'items'
  const [reason, setReason] = useState('');
  const [sending, setSending] = useState(false);
  const scrollRef = useRef(null);
  const [paySheet, setPaySheet] = useState(false); // the "how is the customer paying?" popup for an unpaid cash-on-delivery order
  const [mapFull, setMapFull] = useState(false); // the handle on the sheet: tall map with a short sheet, or the usual split
  // The pins must stay clear of the floating header (top) and the sheet that overlaps the map's bottom edge when the map zooms to fit them.
  const fitPadding = useMemo(() => ({ top: insets.top + 112, bottom: 60, left: 50, right: 50 }), [insets.top]);
  const [kbd, setKbd] = useState(0); // keyboard height; the window does not resize on this Android, so the screen pads itself // while the keyboard is up the map folds away so the field being typed in stays visible
  useEffect(() => {
    const a = Keyboard.addListener('keyboardDidShow', e => { setKbd(e?.endCoordinates?.height || 1); setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 150); });
    const b = Keyboard.addListener('keyboardDidHide', () => setKbd(0));
    return () => { a.remove(); b.remove(); };
  }, []);

  // The order ended (delivered, or called off): leave this screen. The overlay explains which.
  useEffect(() => {
    if (!active) { if (navigation.canGoBack()) navigation.goBack(); else navigation.navigate('Tabs'); }
  }, [active, navigation]);

  // A validation message sits below the fold of the bottom sheet: bring it into view, or a tap on the button looks like it did nothing.
  useEffect(() => { if (noError || otpError) setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 60); }, [noError, otpError]);
  useEffect(() => { setNoError(''); setBill({ uri: '', url: '', uploading: false }); setOtp(''); setOtpError(''); }, [active?.key]);

  const bucket = position ? `${position.lat.toFixed(3)},${position.lng.toFixed(3)}` : '';
  const leg = active && (active.step === 'to_drop' || active.step === 'at_drop') ? 'customer' : 'restaurant';
  useEffect(() => {
    if (!active || !position) return undefined;
    let cancel = false;
    fetchRoute(active.vertical, active.id, { lat: position.lat, lng: position.lng, target: leg })
      .then(r => { if (!cancel) { setRoute(decodePolyline(r?.polyline)); setRouteInfo(r?.distanceKm != null ? { km: r.distanceKm, mins: r.durationMins } : null); } })
      .catch(() => { if (!cancel) { setRoute([]); setRouteInfo(null); } });
    return () => { cancel = true; };
  }, [active?.key, leg, bucket]); // eslint-disable-line react-hooks/exhaustive-deps

  // Google's Directions can be unavailable (key, quota). The map then gets a dashed straight line to the target instead of no line at all.
  const targetPoint = active ? (leg === 'customer' ? active.drop.point : active.pickup.point) : null;
  const drawRoute = useMemo(() => (route.length > 1 ? route : position && targetPoint ? [[position.lat, position.lng], [targetPoint.lat, targetPoint.lng]] : []), [route, position, targetPoint]);

  const markers = useMemo(() => (active ? [
    active.pickup.point && { id: 'p', ...active.pickup.point, kind: 'pickup' },
    active.drop.point && { id: 'd', ...active.drop.point, kind: 'drop' },
  ].filter(Boolean) : []), [active]);

  if (!active) return <View style={{ flex: 1, backgroundColor: colors.bg }} />;

  const vc = verticalColor(colors, active.vertical);
  const isQc = active.vertical === 'qc';
  const placeWord = isQc ? 'store' : 'restaurant';
  const idx = stepIndex(active.step);
  const toDrop = active.step === 'to_drop' || active.step === 'at_drop';
  const target = toDrop ? active.drop : active.pickup;
  // the customer of this order, in the app's own chat (the server keeps the thread on the order and closes it after delivery)
  const openChat = () => navigation.navigate('Chat', { kind: 'order', orderId: active.id, vertical: active.vertical, name: active.drop.name, phone: active.drop.phone });
  const straight = toDrop ? active.km?.toDrop : active.km?.toPickup;
  const distText = routeInfo?.km != null ? kmLabel(routeInfo.km) : kmLabel(straight);
  const mins = routeInfo?.mins ?? etaMinutes(straight);
  const canRelease = active.step === 'to_pickup' || active.step === 'at_pickup';
  const preparing = active.step === 'to_pickup' && ['confirmed', 'preparing'].includes(active.status);

  const takeBill = async () => {
    const p = await pickPhoto('camera');
    if (!p) return;
    setBill({ uri: p.uri, url: '', uploading: true });
    try {
      const form = new FormData();
      form.append('bill', { uri: p.uri, name: p.name, type: p.type });
      const r = await uploadBillPhoto(active.vertical, active.id, form);
      setBill({ uri: p.uri, url: r?.url || r?.billImageUrl || '', uploading: false });
    } catch (e) {
      setBill({ uri: '', url: '', uploading: false });
      toast({ type: 'error', title: 'Photo not uploaded', error: e, fallback: 'Could not upload the photo. Try again.' });
    }
  };

  const pickupErrorText = e => ({
    WRONG_PICKUP_OTP: 'Wrong code. Ask the restaurant to read it again.',
    WRONG_PICKUP_QR: e.message || 'That QR code does not match this order.',
    PICKUP_PHOTO_REQUIRED: 'Take a photo of the order to continue.',
    PICKUP_CODE_EXPIRED: 'This code has expired. Ask the restaurant to show a new one.',
    PICKUP_LOCKED: 'Too many wrong tries. Ask the restaurant for a new code, or contact support.',
    ORDER_NOT_READY: `The ${isQc ? 'store' : 'restaurant'} has not marked this order Ready yet. Ask them to tap Ready in their app, then confirm again.`,
  }[e.code] || errorText(e, 'Could not confirm the pickup. Try again.'));

  // What goes to the server depends on how THIS order's pickup is verified; the server checks it again and decides.
  const confirmPickup = async (scanned = {}) => {
    const body = {};
    if (method === 'otp') {
      if (pickupOtp.length !== 4) { setNoError('Enter the 4-digit pickup code'); return; }
      body.pickupOtp = pickupOtp;
    } else if (method === 'qr') {
      if (!scanned.pickupQr) { setNoError(''); setScan(true); return; }
      body.pickupQr = scanned.pickupQr;
    } else if (method === 'image') {
      if (!bill.url) { setNoError('Take a photo of the order to continue.'); return; }
    } // 'direct', and older orders placed before a method existed: the rider only confirms (no order number is ever typed)
    if (bill.url) body.billImageUrl = bill.url;
    setNoError('');
    try {
      await advance('confirmPickup', body);
    } catch (e) {
      setNoError(pickupErrorText(e));
      if (method === 'otp') setPickupOtp('');
    }
  };
  const onScanned = code => { setScan(false); confirmPickup({ pickupQr: code }); };

  const complete = async () => {
    if (otp.length !== 4) { setOtpError('Ask the customer for the 4-digit code'); return; }
    setOtpError('');
    // Cash on delivery and not paid yet: ask how the customer is paying (cash, or a Razorpay QR) before handing over.
    if (active.payment.isCod && !active.payment.paid) { setPaySheet(true); return; }
    await finish();
  };

  const finish = async () => {
    try { await deliver(otp); } catch (e) {
      setOtp('');
      if (e.code === 'WRONG_OTP') setOtpError('Wrong code. Ask the customer to read it from their app again.');
      else if (e.code === 'OTP_LOCKED') setOtpError('Too many wrong codes. Contact support to finish this delivery.');
      else if (e.code === 'PAYMENT_PENDING') setOtpError('The customer is still paying by QR. Wait for it to finish, or collect cash instead.');
      else setOtpError(errorText(e, 'Could not complete the delivery. Try again.'));
    }
  };

  const sendRelease = async () => {
    if (reason.trim().length < 10) { toast({ type: 'warning', title: 'Add a reason', message: 'Describe the problem in at least 10 characters.' }); return; }
    setSending(true);
    const ok = await releaseOrder(reason.trim());
    setSending(false);
    if (ok) { setSheet(''); setReason(''); }
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg, paddingBottom: kbd }}>
      <FocusedStatusBar barStyle={isDark ? 'light-content' : 'dark-content'} />
      <View style={kbd ? { height: 0, overflow: 'hidden' } : { height: mapFull ? '66%' : '46%', minHeight: 200 }}>
        <LiveMap style={{ flex: 1 }} rider={position} markers={markers} route={drawRoute} routeDashed={route.length <= 1} fitPadding={fitPadding} />
        <View pointerEvents="box-none" style={{ position: 'absolute', top: insets.top + space.sm, left: space.lg, right: space.lg, flexDirection: 'row', alignItems: 'center' }}>
          <Pressable accessibilityLabel="Back to home" onPress={() => navigation.navigate('Tabs')} style={[{ width: 46, height: 46, borderRadius: 23, backgroundColor: colors.cardBg, alignItems: 'center', justifyContent: 'center' }, shadows.float]}>
            <ArrowLeft size={22} color={colors.text} />
          </Pressable>
          <View style={[{ flex: 1, marginLeft: space.md, backgroundColor: colors.cardBg, borderRadius: radius.pill, paddingHorizontal: space.lg, paddingVertical: space.sm, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }, shadows.float]}>
            <Badge label={active.isBulk ? (isQc ? 'QC' : 'Food') : isQc ? 'Quick Commerce' : 'Food'} tone={active.vertical} icon={isQc ? Package : Store} />
            {active.isBulk ? <View style={{ marginLeft: space.sm }}><Badge label="BULK" tone="warning" /></View> : null}
            <AppText variant="smallStrong" color={vc.fg}>{active.displayId}</AppText>
          </View>
        </View>
      </View>

      <View style={[{ flex: 1, backgroundColor: colors.surface, borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl, marginTop: kbd ? 0 : -space.xl, paddingTop: kbd ? insets.top : 0 }, shadows.float]}>
        {kbd ? null : (
          <Pressable accessibilityLabel={mapFull ? 'Show the order details' : 'Show more of the map'} onPress={() => setMapFull(v => !v)} style={{ alignItems: 'center', justifyContent: 'center', minHeight: 32 }}>
            <View style={{ width: 44, height: 5, borderRadius: 3, backgroundColor: colors.border }} />
          </Pressable>
        )}
        <ScrollView ref={scrollRef} contentContainerStyle={{ padding: space.lg, paddingTop: space.sm, paddingBottom: space.lg }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
          <StepBar index={idx} tint={vc.fg} />

          <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: space.lg }}>
            <View style={{ flex: 1 }}>
              <AppText variant="h2">{{ to_pickup: `Go to the ${placeWord}`, at_pickup: 'Collect the order', to_drop: 'Deliver to the customer', at_drop: 'Hand over to the customer' }[active.step]}</AppText>
              <AppText variant="small" color="textSecondary">{preparing ? 'The order is being prepared' : active.status === 'ready_for_pickup' && active.step === 'to_pickup' ? 'Ready for pickup' : ' '}</AppText>
            </View>
            <View style={{ alignItems: 'flex-end' }}>
              <AppText variant="h3" color={vc.fg}>{rupees(active.earning)}</AppText>
              <AppText variant="caption" color="textMuted">YOUR EARNING</AppText>
            </View>
          </View>

          <PlaceCard icon={toDrop ? User : isQc ? Package : Store} tint={toDrop ? colors.success : vc.fg} tintBg={toDrop ? colors.successLight : vc.bg} title={target.name} address={target.address} phone={target.phone}
            onChat={toDrop ? openChat : undefined}
            meta={`${distText}${mins != null ? ` · ${mins} min` : ''}`} instructions={toDrop ? [...active.instructions, ...(active.note ? [active.note] : [])] : []}
            onNavigate={() => openDirections(target.point, target.name).then(ok => { if (!ok) toast({ type: 'warning', title: 'No maps app', message: 'Could not open navigation on this phone.' }); })} />

          <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: space.sm, paddingHorizontal: space.xs }}>
            {toDrop ? <Store size={14} color={colors.textMuted} /> : <User size={14} color={colors.textMuted} />}
            <AppText variant="small" color="textSecondary" numberOfLines={1} style={{ flex: 1, marginLeft: space.xs }}>
              {toDrop ? `Picked up from ${active.pickup.name}` : `Then deliver to ${active.drop.name || 'the customer'}${active.drop.address ? ` · ${active.drop.address}` : ''}`}
            </AppText>
          </View>

          {active.payment.isCod && !toDrop ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', backgroundColor: colors.warningLight, borderRadius: radius.lg, padding: space.md, marginTop: space.md }}>
              <Banknote size={20} color={colors.warning} />
              <AppText variant="smallStrong" style={{ flex: 1, marginLeft: space.sm }}>Cash on delivery. Collect {rupees(active.payment.collect || active.total)} from the customer.</AppText>
            </View>
          ) : null}

          {active.payment.isCod && toDrop ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', backgroundColor: active.payment.paid ? colors.successLight : colors.warningLight, borderRadius: radius.lg, padding: space.lg, marginTop: space.md }}>
              <Banknote size={26} color={active.payment.paid ? colors.success : colors.warning} />
              <View style={{ flex: 1, marginLeft: space.md }}>
                <AppText variant="bodyStrong">{active.payment.paid ? 'Cash collected' : `Collect ${rupees(active.payment.collect || active.total)} in cash`}</AppText>
                <AppText variant="small" color="textSecondary">Cash on delivery. Count it before you hand over.</AppText>
              </View>
            </View>
          ) : toDrop ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', backgroundColor: colors.successLight, borderRadius: radius.lg, padding: space.md, marginTop: space.md }}>
              <CreditCard size={20} color={colors.success} /><AppText variant="smallStrong" style={{ marginLeft: space.sm }}>Paid online. Do not collect money.</AppText>
            </View>
          ) : null}

          <Pressable onPress={() => setSheet('items')} accessibilityLabel="View items" style={{ marginTop: space.md }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: space.md, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.border }}>
              <AppText variant="bodyStrong">{active.itemCount} {active.itemCount === 1 ? 'item' : 'items'} in this order</AppText>
              <AppText variant="smallStrong" color="primary">View</AppText>
            </View>
          </Pressable>

          {active.step === 'at_pickup' ? (
            <View style={{ marginTop: space.lg }}>
              {method === 'otp' ? <PickupOtp value={pickupOtp} onChange={t => { setPickupOtp(t); setNoError(''); }} error={noError} /> : null}
              {method === 'qr' ? <PickupQr onScan={() => { setNoError(''); setScan(true); }} error={noError} busy={Boolean(busy)} /> : null}
              {method === 'direct' || !method ? <PickupDirect error={noError} /> : null}
              {!method || method === 'image' ? (
              <Pressable onPress={takeBill} disabled={bill.uploading} accessibilityLabel={method === 'image' ? 'Photograph the order' : 'Photograph the bill'} style={{ marginBottom: space.lg }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', padding: space.md, borderRadius: radius.lg, borderWidth: 1.5, borderStyle: 'dashed', borderColor: bill.url ? colors.success : colors.border }}>
                  {bill.uri ? <Image source={{ uri: bill.uri }} style={{ width: 52, height: 52, borderRadius: radius.sm }} /> : <View style={{ width: 52, height: 52, borderRadius: radius.sm, backgroundColor: colors.borderLight, alignItems: 'center', justifyContent: 'center' }}><Camera size={22} color={colors.textMuted} /></View>}
                  <View style={{ flex: 1, marginLeft: space.md }}>
                    <AppText variant="bodyStrong">{bill.uploading ? 'Uploading…' : bill.url ? (method === 'image' ? 'Order photo added' : 'Bill photo added') : (method === 'image' ? 'Photograph the order' : 'Photograph the bill (optional)')}</AppText>
                    <AppText variant="small" color="textSecondary">Helps if the customer disputes the order.</AppText>
                  </View>
                  {bill.url ? <Check size={20} color={colors.success} /> : null}
                </View>
              </Pressable>
              ) : null}
              {method === 'image' && noError ? <AppText variant="smallStrong" color="danger" style={{ marginTop: -space.sm, marginBottom: space.md }}>{noError}</AppText> : null}
            </View>
          ) : null}

          {active.step === 'at_drop' ? (
            <View style={{ marginTop: space.lg, alignItems: 'center' }}>
              <AppText variant="h3">Customer's delivery code</AppText>
              <AppText variant="small" color="textSecondary" style={{ textAlign: 'center', marginTop: space.xs, marginBottom: space.lg }}>Ask the customer for the 4-digit code shown in their app.</AppText>
              <CodeBoxes length={4} value={otp} onChange={t => { setOtp(t); setOtpError(''); }} error={Boolean(otpError)} label="Customer's 4-digit delivery code" />
              <AppText variant="smallStrong" color={otpError ? 'danger' : 'textMuted'} style={{ textAlign: 'center', marginTop: space.md }}>{otpError || 'You cannot complete the delivery without it.'}</AppText>
            </View>
          ) : null}

          <View style={{ flexDirection: 'row', marginTop: space.sm }}>
            {canRelease ? <LinkBtn icon={HelpCircle} label="Can't take this order" onPress={() => setSheet('release')} /> : null}
            <LinkBtn icon={MessageSquareWarning} label="Need help" onPress={() => setSheet('help')} />
          </View>
        </ScrollView>

        <View style={{ paddingHorizontal: space.lg, paddingTop: space.md, paddingBottom: (kbd ? 0 : insets.bottom) + space.md, borderTopWidth: 1, borderTopColor: colors.border }}>
          {active.step === 'to_pickup' ? <Button title={`I have reached the ${placeWord}`} tint={vc.fg} loadingTitle="Updating…" loading={busy === 'reachedPickup'} disabled={Boolean(busy)} onPress={() => advance('reachedPickup')} /> : null}
          {active.step === 'at_pickup' ? <Button title={method === 'qr' ? 'Scan QR to confirm pickup' : 'Confirm pickup'} tint={vc.fg} loadingTitle="Confirming…" loading={busy === 'confirmPickup'} disabled={Boolean(busy) || bill.uploading || (method === 'otp' && pickupOtp.length !== 4) || (method === 'image' && !bill.url)} onPress={() => confirmPickup()} /> : null}
          {active.step === 'to_drop' ? <Button title="I have reached the customer" tint={colors.success} loadingTitle="Updating…" loading={busy === 'reachedDrop'} disabled={Boolean(busy)} onPress={() => advance('reachedDrop')} /> : null}
          {active.step === 'at_drop' ? <Button title={active.payment.collect > 0 ? `Collect ${rupees(active.payment.collect)} · Complete delivery` : 'Complete delivery'} tint={colors.success} loading={busy === 'deliver'} disabled={Boolean(busy) || otp.length !== 4} onPress={complete} /> : null}
        </View>
      </View>

      <QrScanner visible={scan} onClose={() => setScan(false)} onCode={onScanned} />
      <PayOnlineSheet visible={paySheet} order={active} onClose={() => setPaySheet(false)} onCash={finish} onPaid={reloadActive} />
      <Sheet visible={sheet === 'items'} onClose={() => setSheet('')} title="Order items" subtitle={`${active.pickup.name} · ${active.displayId}`}>
        {active.items.map((it, i) => (
          <View key={`${it.name}-${i}`} style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: space.md, borderBottomWidth: 1, borderBottomColor: colors.borderLight }}>
            <View style={{ minWidth: 36, height: 28, borderRadius: radius.sm, backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center', marginRight: space.md }}><AppText variant="smallStrong" color="primary">{it.qty}×</AppText></View>
            <AppText variant="body" style={{ flex: 1 }}>{it.name}</AppText>
          </View>
        ))}
        <View style={{ height: space.md }} />
      </Sheet>

      <Sheet visible={sheet === 'release'} onClose={() => !sending && setSheet('')} locked={sending} title="Can't take this order?" subtitle="Support will reassign it. This is possible only before pickup.">
        <Field label="What happened?" value={reason} onChangeText={setReason} multiline placeholder="e.g. my bike broke down on the way" maxLength={500} />
        <Button title="Send request" variant="danger" loadingTitle="Sending…" loading={sending} onPress={sendRelease} />
        <View style={{ height: space.md }} />
      </Sheet>

      <Sheet visible={sheet === 'help'} onClose={() => setSheet('')} title="Need help?" subtitle={`Order ${active.displayId}`}>
        <HelpRow icon={Phone} title={`Call the ${toDrop ? 'customer' : placeWord}`} sub={(toDrop ? active.drop.phone : active.pickup.phone) || 'No number on file'} disabled={!(toDrop ? active.drop.phone : active.pickup.phone)} onPress={() => callNumber(toDrop ? active.drop.phone : active.pickup.phone)} />
        <HelpRow icon={Phone} title={`Call the ${toDrop ? placeWord : 'customer'}`} sub={(toDrop ? active.pickup.phone : active.drop.phone) || 'No number on file'} disabled={!(toDrop ? active.pickup.phone : active.drop.phone)} onPress={() => callNumber(toDrop ? active.pickup.phone : active.drop.phone)} />
        {toDrop ? <HelpRow icon={AlertTriangle} title="Customer is not answering" sub="Try calling twice, wait a few minutes at the address, then contact support." onPress={() => { setSheet(''); navigation.navigate('Support', { orderId: active.displayId, vertical: active.vertical, topic: 'Customer unreachable' }); }} /> : null}
        <HelpRow icon={MessageCircle} title="Message the customer" sub="Chat inside the app." onPress={() => { setSheet(''); openChat(); }} />
        <HelpRow icon={MessageSquareWarning} title="Contact support" sub="Raise an issue about this order." onPress={() => { setSheet(''); navigation.navigate('Support', { orderId: active.displayId, vertical: active.vertical }); }} />
        <View style={{ height: space.md }} />
      </Sheet>
    </View>
  );
}

function StepBar({ index, tint }) {
  const { colors } = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: space.sm }}>
      {STEPS.map((s, i) => (
        <React.Fragment key={s.key}>
          <View style={{ alignItems: 'center' }}>
            <View style={{ width: 26, height: 26, borderRadius: 13, backgroundColor: i <= index ? tint : colors.border, alignItems: 'center', justifyContent: 'center' }}>
              {i < index ? <Check size={14} color={colors.white} strokeWidth={3} /> : <AppText variant="caption" color={i <= index ? colors.white : colors.textMuted}>{i + 1}</AppText>}
            </View>
            <AppText variant="caption" color={i <= index ? 'text' : 'textMuted'} style={{ marginTop: 4 }}>{s.label.toUpperCase()}</AppText>
          </View>
          {i < STEPS.length - 1 ? <StepLine done={i < index} tint={tint} /> : null}
        </React.Fragment>
      ))}
    </View>
  );
}

/** The line between two steps: fills with the business colour (left to right) when the rider completes the step before it. */
function StepLine({ done, tint }) {
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const fill = useRef(new Animated.Value(done ? 1 : 0)).current;
  useEffect(() => {
    if (reduced) { fill.setValue(done ? 1 : 0); return; }
    Animated.timing(fill, { toValue: done ? 1 : 0, duration: 320, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
  }, [done, reduced, fill]);
  return (
    <View style={{ flex: 1, height: 3, borderRadius: 2, backgroundColor: colors.border, marginHorizontal: space.xs, marginBottom: 16, overflow: 'hidden' }}>
      <Animated.View style={{ height: 3, backgroundColor: tint, transformOrigin: 'left', transform: [{ scaleX: fill }] }} />
    </View>
  );
}

function PlaceCard({ icon: Icon, tint, tintBg, title, address, phone, meta, instructions = [], onNavigate, onChat }) {
  const { colors } = useTheme();
  return (
    <View style={{ marginTop: space.lg, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.border, padding: space.lg }}>
      <View style={{ flexDirection: 'row', alignItems: 'flex-start' }}>
        <View style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: tintBg, alignItems: 'center', justifyContent: 'center', marginRight: space.md }}><Icon size={22} color={tint} /></View>
        <View style={{ flex: 1 }}>
          <AppText variant="h3" numberOfLines={1}>{title}</AppText>
          <AppText variant="small" color="textSecondary">{address || 'Address not available'}</AppText>
          <AppText variant="smallStrong" color={tint} style={{ marginTop: space.xs }}>{meta}</AppText>
        </View>
      </View>
      {instructions.length ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginTop: space.md }}>
          {instructions.map((t, i) => <View key={`${t}-${i}`} style={{ marginRight: space.sm, marginBottom: space.xs }}><Badge label={t} tone="warning" /></View>)}
        </View>
      ) : null}
      {/* three buttons do not fit one row on a narrow phone ("Naviga/te"): with both Chat and Call, Navigate takes its own row */}
      {onChat && phone ? <View style={{ marginTop: space.md }}><Button title="Navigate" icon={Navigation} variant="secondary" size="md" onPress={onNavigate} /></View> : null}
      <View style={{ flexDirection: 'row', marginTop: onChat && phone ? space.sm : space.md }}>
        {onChat && phone ? null : <View style={{ flex: 1, marginRight: phone || onChat ? space.sm : 0 }}><Button title="Navigate" icon={Navigation} variant="secondary" size="md" onPress={onNavigate} /></View>}
        {onChat ? <View style={{ flex: 1, marginRight: phone ? space.sm : 0 }}><Button title="Chat" icon={MessageCircle} variant="outline" size="md" onPress={onChat} /></View> : null}
        {phone ? <View style={{ flex: 1 }}><Button title="Call" icon={Phone} variant="outline" size="md" onPress={() => callNumber(phone)} /></View> : null}
      </View>
    </View>
  );
}

function LinkBtn({ icon: Icon, label, onPress }) {
  const { colors } = useTheme();
  return (
    <Pressable onPress={onPress} accessibilityLabel={label} style={{ flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', minHeight: 48 }}>
      <Icon size={16} color={colors.textSecondary} /><AppText variant="smallStrong" color="textSecondary" style={{ marginLeft: space.xs }}>{label}</AppText>
    </Pressable>
  );
}

function HelpRow({ icon: Icon, title, sub, onPress, disabled }) {
  const { colors } = useTheme();
  return (
    <Pressable onPress={onPress} disabled={disabled} accessibilityLabel={title}>
      <View style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: space.md, borderBottomWidth: 1, borderBottomColor: colors.borderLight }}>
        <View style={{ width: 40, height: 40, borderRadius: radius.md, backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center', marginRight: space.md }}><Icon size={20} color={colors.primary} /></View>
        <View style={{ flex: 1 }}><AppText variant="bodyStrong">{title}</AppText><AppText variant="small" color="textSecondary">{sub}</AppText></View>
      </View>
    </Pressable>
  );
}
