import React, { useCallback, useRef, useState } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { launchImageLibrary, launchCamera } from 'react-native-image-picker';
import { Camera, Image as ImageIcon, Minus, Plus, Check, X, RotateCcw } from 'lucide-react-native';
import { radius, shadow, useTheme, useThemedStyles } from '../theme';
import { Section } from './Checkout';
import { BottomSheet, Btn, Skeleton, useDialog, useToast } from './Kit';
import Press from './Pressable';
import NetImage from './NetImage';
import Field from './Field';
import { useAsync } from '../hooks/useAsync';
import { useWallet } from '../navigation/WalletContext';
import { getReturnOptions, uploadReturnPhoto, requestReturn, cancelReturn } from '../api/returns';
import { ensureCameraPermission, CAMERA_DENIED } from '../utils/cameraPermission';
import { haptic } from '../utils/haptics';

const STATUS = {
  requested: { label: 'Waiting for the store', tone: 'primary' },
  approved: { label: 'Approved, finding a delivery partner', tone: 'primary' },
  pickup_assigned: { label: 'Delivery partner is coming', tone: 'primary' },
  picked_up: { label: 'Collected, on the way to the store', tone: 'primary' },
  at_store: { label: 'Reached the store, refund pending', tone: 'primary' },
  refunded: { label: 'Refunded to your wallet', tone: 'green' },
  rejected: { label: 'Rejected by the store', tone: 'danger' },
  cancelled: { label: 'Cancelled', tone: 'muted' },
};
const POLL_MS = 20000;
const day = d => new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });

function ReturnCard({ r, onCancel, busy }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const st = STATUS[r.status] || { label: r.status, tone: 'muted' };
  return (
    <View style={s.panel}>
      <Text style={[s.status, { color: colors[st.tone] }]}>{st.label}</Text>
      <Text style={s.muted}>{`${r.returnNumber} · ₹${r.refundAmount} refund`}</Text>
      {r.items.map(i => (
        <Text key={i.lineIndex} style={s.name}>{`${i.quantity} × ${i.name}${i.variantName ? ` (${i.variantName})` : ''}`}</Text>
      ))}
      <Text style={s.muted}>Reason: {r.reason}</Text>
      {r.status === 'rejected' && r.rejectionReason ? <Text style={[s.muted, { color: colors.danger }]}>Store said: {r.rejectionReason}</Text> : null}
      {r.pickupOtp ? (
        <View style={s.otp} accessible accessibilityLabel={`Pickup code ${r.pickupOtp.split('').join(' ')}`}>
          <Text style={s.muted}>Pickup code. Share it only when the delivery partner collects the items.</Text>
          <Text style={s.otpCode}>{r.pickupOtp}</Text>
        </View>
      ) : null}
      {r.rider ? <Text style={s.muted}>{`Delivery partner: ${r.rider.name}${r.rider.phone ? ` · ${r.rider.phone}` : ''}`}</Text> : null}
      {r.canCancel ? <Btn title="Cancel return" outline small loading={busy} onPress={() => onCancel(r)} style={s.cancel} /> : null}
    </View>
  );
}

function RequestSheet({ orderId, lines, maxPhotos, onClose, onDone }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const toast = useToast();
  const [picked, setPicked] = useState({}); // lineIndex -> quantity
  const [reason, setReason] = useState('');
  const [photos, setPhotos] = useState([]);
  const [uploading, setUploading] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const busy = useRef(false);

  const eligible = lines.filter(l => l.eligible);
  const items = Object.entries(picked).filter(([, q]) => q > 0).map(([lineIndex, quantity]) => ({ lineIndex: Number(lineIndex), quantity }));
  const set = (i, q) => {
    haptic('light');
    setError('');
    setPicked(p => ({ ...p, [i]: q }));
  };

  const addPhoto = async source => {
    if (busy.current || photos.length >= maxPhotos) return;
    busy.current = true;
    try {
      if (source === 'camera' && !(await ensureCameraPermission())) {
        setError(CAMERA_DENIED);
        return;
      }
      const opts = { mediaType: 'photo', selectionLimit: 1, quality: 0.8, maxWidth: 1280, maxHeight: 1280, saveToPhotos: false };
      const res = source === 'camera' ? await launchCamera(opts) : await launchImageLibrary(opts);
      if (res?.errorCode) {
        setError(res.errorMessage || 'Could not open the camera or gallery.');
        return;
      }
      const file = res?.assets?.[0];
      if (res?.didCancel || !file?.uri) return;
      setError('');
      setUploading(true);
      const url = await uploadReturnPhoto(orderId, file);
      setPhotos(p => [...p, url]);
    } catch (e) {
      setError(e?.message || 'Could not upload the photo. Please try again.');
    } finally {
      busy.current = false;
      setUploading(false);
    }
  };

  const submit = async () => {
    if (busy.current) return;
    if (!items.length) return setError('Choose at least one item.');
    if (reason.trim().length < 3) return setError('Tell the store why you are returning it.');
    busy.current = true;
    setSending(true);
    try {
      await requestReturn(orderId, { items, reason: reason.trim(), photos });
      toast.show('Return requested', { tone: 'success' });
      onDone();
    } catch (e) {
      setError(e?.message || 'Could not request the return. Please try again.');
    } finally {
      busy.current = false;
      setSending(false);
    }
  };

  return (
    <BottomSheet
      visible
      tall
      onClose={onClose}
      title="Return items"
      footer={<Btn title="Request return" onPress={submit} loading={sending} disabled={uploading || !items.length} />}
    >
      {eligible.map(l => {
        const q = picked[l.lineIndex] || 0;
        return (
          <View key={l.lineIndex} style={s.line}>
            <Press onPress={() => set(l.lineIndex, q ? 0 : 1)} style={[s.tick, q > 0 && s.tickOn]} accessibilityRole="checkbox" accessibilityState={{ checked: q > 0 }} accessibilityLabel={l.name}>
              {q > 0 ? <Check size={16} color={colors.onPrimary} strokeWidth={3} /> : null}
            </Press>
            <NetImage uri={l.image} style={s.img} />
            <View style={s.flex}>
              <Text style={s.name} numberOfLines={2}>{l.name}{l.variantName ? ` (${l.variantName})` : ''}</Text>
              <Text style={s.muted}>{`₹${l.unitPrice} · return till ${day(l.returnUntil)}`}</Text>
            </View>
            {q > 0 && l.returnableQuantity > 1 ? (
              <View style={s.stepper}>
                <Press onPress={() => set(l.lineIndex, q - 1)} style={s.step} accessibilityRole="button" accessibilityLabel="One less">
                  <Minus size={16} color={colors.primary} />
                </Press>
                <Text style={s.name}>{q}</Text>
                <Press onPress={() => set(l.lineIndex, Math.min(l.returnableQuantity, q + 1))} style={s.step} accessibilityRole="button" accessibilityLabel="One more">
                  <Plus size={16} color={colors.primary} />
                </Press>
              </View>
            ) : null}
          </View>
        );
      })}
      <Field label="Reason" required placeholder="Damaged, wrong item, wrong size..." value={reason} onChangeText={t => { setReason(t); setError(''); }} multiline maxLength={500} />
      <Text style={[s.name, s.gap]}>{`Photos (optional, up to ${maxPhotos})`}</Text>
      <View style={s.photos}>
        {photos.map(url => (
          <View key={url}>
            <NetImage uri={url} style={s.photo} />
            <Press onPress={() => setPhotos(p => p.filter(x => x !== url))} style={s.remove} accessibilityRole="button" accessibilityLabel="Remove photo">
              <X size={14} color={colors.onPrimary} />
            </Press>
          </View>
        ))}
        {uploading ? <Skeleton width={64} height={64} /> : null}
        {!uploading && photos.length < maxPhotos ? (
          <>
            <Press onPress={() => addPhoto('camera')} style={s.addPhoto} accessibilityRole="button" accessibilityLabel="Take a photo">
              <Camera size={20} color={colors.primary} />
            </Press>
            <Press onPress={() => addPhoto('gallery')} style={s.addPhoto} accessibilityRole="button" accessibilityLabel="Choose from gallery">
              <ImageIcon size={20} color={colors.primary} />
            </Press>
          </>
        ) : null}
      </View>
      <Text style={[s.muted, s.gap]}>The store checks your request. The refund reaches your wallet after the items are back at the store. Delivery and platform fees are not refunded.</Text>
      {error ? <Text style={s.error} accessibilityLiveRegion="polite">{error}</Text> : null}
    </BottomSheet>
  );
}

/** The return section of a delivered grocery order. Shows nothing when there is nothing to return and nothing was returned. */
export default function OrderReturns({ orderId }) {
  const s = useThemedStyles(makeStyles);
  const dialog = useDialog();
  const toast = useToast();
  const { reload: reloadWallet } = useWallet();
  const { data, loading, error, reload } = useAsync(`returns:${orderId}`, () => getReturnOptions(orderId));
  const [asking, setAsking] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const busy = useRef(false);
  const open = (data?.returns || []).some(r => !['refunded', 'rejected', 'cancelled'].includes(r.status));

  // Read again on every visit, and keep reading while a return is moving, so the status and the refund show up by themselves.
  useFocusEffect(
    useCallback(() => {
      reload();
      if (!open) return undefined;
      const t = setInterval(reload, POLL_MS);
      return () => clearInterval(t);
    }, [reload, open]),
  );

  const cancel = async r => {
    if (busy.current) return;
    busy.current = true;
    try {
      const yes = await dialog.confirm({ title: 'Cancel this return?', body: 'The items stay with you and no refund is made.', confirmLabel: 'Cancel return', cancelLabel: 'Keep it', destructive: true });
      if (!yes) return;
      setCancelling(true);
      await cancelReturn(r.id);
      await reload();
    } catch (e) {
      toast.show(e?.message || 'Could not cancel the return.', { tone: 'error' });
      reload();
    } finally {
      busy.current = false;
      setCancelling(false);
    }
  };

  if (!data) {
    if (loading) return <Section title="Returns"><Skeleton height={64} /></Section>;
    if (error) {
      return (
        <Section title="Returns">
          <View style={s.panel}>
            <Text style={s.muted}>{error}</Text>
            <Btn title="Try again" outline small onPress={reload} style={s.cancel} />
          </View>
        </Section>
      );
    }
    return null;
  }
  if (!data.canReturn && !data.returns.length) return null;
  return (
    <Section title="Returns">
      {data.returns.map(r => <ReturnCard key={r.id} r={r} onCancel={cancel} busy={cancelling} />)}
      {data.canReturn ? (
        <Btn title="Return items" outline onPress={() => setAsking(true)} style={s.cancel} />
      ) : null}
      {asking ? (
        <RequestSheet
          orderId={orderId}
          lines={data.lines}
          maxPhotos={data.maxPhotos || 3}
          onClose={() => setAsking(false)}
          onDone={() => {
            setAsking(false);
            reload();
            reloadWallet?.();
          }}
        />
      ) : null}
    </Section>
  );
}

const makeStyles = colors => StyleSheet.create({
  panel: { backgroundColor: colors.surface, borderRadius: radius.md, padding: 16, marginBottom: 8, gap: 4, ...shadow },
  status: { fontSize: 15, fontWeight: '700' },
  name: { fontSize: 14, fontWeight: '600', color: colors.text },
  muted: { fontSize: 12, color: colors.textSecondary, lineHeight: 18 },
  error: { fontSize: 13, color: colors.danger, marginTop: 8 },
  otp: { backgroundColor: colors.primaryLight, borderRadius: radius.md, padding: 12, marginTop: 8, alignItems: 'center' },
  otpCode: { fontSize: 24, fontWeight: '800', letterSpacing: 8, color: colors.primary, marginTop: 4 },
  cancel: { marginTop: 8 },
  line: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8 },
  tick: { width: 44, height: 44, borderRadius: radius.md, borderWidth: 2, borderColor: colors.muted, alignItems: 'center', justifyContent: 'center' },
  tickOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  img: { width: 48, height: 48, borderRadius: radius.md },
  flex: { flex: 1 },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  step: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  gap: { marginTop: 16 },
  photos: { flexDirection: 'row', flexWrap: 'wrap', gap: 12, marginTop: 8 },
  photo: { width: 64, height: 64, borderRadius: radius.md },
  remove: { position: 'absolute', top: -8, right: -8, width: 28, height: 28, borderRadius: 14, backgroundColor: colors.danger, alignItems: 'center', justifyContent: 'center' },
  addPhoto: { width: 64, height: 64, borderRadius: radius.md, borderWidth: 1, borderColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
});
