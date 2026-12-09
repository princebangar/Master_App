import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, ScrollView, StyleSheet, Linking, ActivityIndicator, TextInput } from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BadgeCheck, CalendarClock, ChevronRight, CircleSlash, KeyRound, LifeBuoy, MapPin, Phone, Search, Star, UserRound } from 'lucide-react-native';
import { radius, useTheme, useThemedStyles } from '../theme';
import { ScreenHeader } from '../components/Common';
import Press from '../components/Pressable';
import NetImage from '../components/NetImage';
import LiveMap from '../components/LiveMap';
import LocationAge from '../components/LocationAge';
import { takenAt } from '../utils/locationAge';
import { Btn, ErrorState, Skeleton, useDialog } from '../components/Kit';
import { dropCache } from '../hooks/useAsync';
import { getBooking, cancelBooking, answerExtra, getTracking, startOnlinePayment, verifyOnlinePayment, getCancelQuote, rateBooking } from '../api/services';
import { openRazorpay } from '../utils/payOnline';
import { useAuth } from '../navigation/AuthContext';
import { windowLabel } from '../utils/schedule';
import { formatExact } from '../utils/money';

const POLL_MS = 4000; // while a booking is still moving, ask again this often (it stops by itself once it has ended)
const LIVE = ['searching', 'accepted', 'on_the_way', 'arrived', 'in_progress', 'work_done'];
const STAGE = {
  accepted: 'Professional confirmed', on_the_way: 'On the way', arrived: 'Has arrived', in_progress: 'Work in progress', work_done: 'Work done, please confirm', completed: 'Completed',
};

/**
 * One booking, following it until it ends: looking for a professional (with how long is left), confirmed (who, and how to call), then
 * the job's stages, or ended (nobody found, cancelled, completed). The customer may cancel while it is still free to do so.
 */
export default function ServiceBookingStatusScreen() {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const nav = useNavigation();
  const insets = useSafeAreaInsets();
  const { params } = useRoute();
  const { confirm } = useDialog();
  const { user } = useAuth();
  const [b, setB] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [answering, setAnswering] = useState(''); // the extra being answered
  const [paying, setPaying] = useState(false);
  const [stars, setStars] = useState(0);
  const [comment, setComment] = useState('');
  const [rating, setRating] = useState(false);
  const [track, setTrack] = useState(null); // where the professional is, while they are coming
  const [, setTick] = useState(0); // only to redraw the countdown
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  const brand = colors.verticals.services;

  const load = useCallback(async () => {
    try {
      const d = await getBooking(params.id);
      if (!alive.current) return;
      setB(d);
      setError('');
      if (d.status === 'on_the_way' || d.status === 'arrived') {
        // the map is a bonus: if it cannot be read this time the page still works and the next poll tries again
        getTracking(d.id).then(t => { if (alive.current) setTrack(t?.worker ? { ...t, takenAt: takenAt(t.worker.ageSeconds) } : t); }).catch(() => {});
      } else setTrack(null);
    } catch (e) {
      if (alive.current) setError(e?.message || 'Could not load this booking.');
    }
  }, [params.id]);
  useEffect(() => { load(); }, [load]);

  // still moving: the job's stages, and a finished job whose payment has not come in yet (the worker may mark cash at any moment)
  const feeDue = !!b && b.status === 'cancelled' && !!b.cancelFee && b.payment?.status === 'pending';
  const live = b && (LIVE.includes(b.status) || (b.status === 'completed' && b.payment?.status === 'pending') || feeDue);
  useEffect(() => {
    if (!live) return undefined;
    const t = setInterval(load, POLL_MS);
    return () => clearInterval(t);
  }, [live, load]);
  // the countdown only needs to redraw once a second while searching
  useEffect(() => {
    if (b?.status !== 'searching') return undefined;
    const t = setInterval(() => setTick(x => x + 1), 1000);
    return () => clearInterval(t);
  }, [b?.status]);

  // Cancelling: first ask what it costs NOW, show it, and send back exactly that amount. If the professional moved on meanwhile the price may have
  // changed: the server cancels nothing and says so, and the customer is asked again with the new price.
  const cancel = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const q = await getCancelQuote(b.id);
      if (!q.allowed) { setError(q.reason); return; }
      const fee = q.charge > 0;
      setBusy(false); // the dialog is the customer's moment: the button is free again while they read it
      const ok = await confirm({
        title: 'Cancel this booking?',
        body: fee ? `Your professional is already ${q.stage === 'arrived' ? 'at your address' : q.stage === 'onTheWay' ? 'on the way' : 'booked'}. Cancelling now costs ₹${formatExact(q.charge)}, which you pay for their time.` : (q.stage === 'searching' ? 'We will stop looking for a professional.' : 'Cancelling is free right now.'),
        confirmLabel: fee ? `Cancel and pay ₹${formatExact(q.charge)}` : 'Cancel booking', cancelLabel: 'Keep it', destructive: true,
      });
      if (!ok) return;
      setBusy(true);
      setB(await cancelBooking(b.id, { chargeAmount: q.charge }));
      dropCache('services:bookings:');
    } catch (e) {
      setError(e?.message || 'Could not cancel.');
      load();
    } finally {
      setBusy(false);
    }
  };

  const submitRating = async () => {
    if (rating || !stars) return;
    setRating(true);
    setError('');
    try { setB(await rateBooking(b.id, stars, comment.trim())); dropCache('services:bookings:'); } catch (e) { setError(e?.message || 'Could not send your rating.'); load(); } finally { setRating(false); }
  };

  const left = b?.status === 'searching' ? Math.max(0, Math.round((new Date(b.searchExpiresAt).getTime() - Date.now()) / 1000)) : 0;

  // one answer at a time; the server answers with the booking as it is, so a double tap or a take-back is shown correctly
  const answer = async (extra, approve) => {
    if (answering) return;
    setAnswering(extra.id);
    try { setB(await answerExtra(b.id, extra.id, approve)); dropCache('services:bookings:'); setError(''); } catch (e) { setError(e?.message || 'Could not send your answer.'); load(); } finally { setAnswering(''); }
  };
  // Pay online: the server makes the payment, the Razorpay sheet takes the money, the server checks what came back. Cash needs nothing here.
  const payNow = async () => {
    if (paying) return;
    setPaying(true);
    setError('');
    try {
      const order = await startOnlinePayment(b.id);
      const r = await openRazorpay(order, user, `${b.service.name} (${b.number})`);
      setB(await verifyOnlinePayment(b.id, r));
      dropCache('services:bookings:');
    } catch (e) {
      setError(e?.message || 'The payment could not be completed.');
      load(); // the professional may have been paid in cash meanwhile: show the booking as it is
    } finally {
      setPaying(false);
    }
  };
  const pendingExtras = (b?.extras || []).filter(e => e.status === 'pending');
  const answered = (b?.extras || []).filter(e => e.status !== 'pending');
  const code = b?.codes?.start || b?.codes?.completion || null;
  const codeFor = b?.codes?.start ? 'start' : 'completion';

  let hero = null;
  if (b) {
    if (b.status === 'searching') {
      hero = (
        <View style={[s.hero, { backgroundColor: brand.tint }]}>
          <ActivityIndicator color={brand.ink} size="large" />
          <Text style={[s.heroTitle, { color: brand.ink }]}>Finding a professional</Text>
          <Text style={s.heroSub}>{b.instant ? 'We are asking professionals near you.' : 'We are asking professionals who are free at your time.'} {left > 0 ? `Still looking for about ${Math.ceil(left / 60)} min.` : ''}</Text>
        </View>
      );
    } else if (b.status === 'no_worker') {
      hero = (
        <View style={[s.hero, { backgroundColor: colors.dangerLight }]}>
          <CircleSlash size={34} color={colors.danger} />
          <Text style={[s.heroTitle, { color: colors.danger }]}>No professional found</Text>
          <Text style={s.heroSub}>No one was free to take this booking. Please try again, or pick another time.</Text>
        </View>
      );
    } else if (b.status === 'cancelled') {
      hero = (
        <View style={[s.hero, { backgroundColor: colors.chipBg }]}>
          <CircleSlash size={34} color={colors.textSecondary} />
          <Text style={[s.heroTitle, { color: colors.text }]}>Booking cancelled</Text>
          <Text style={s.heroSub}>{b.cancelledBy === 'admin' ? 'Cancelled by support. ' : ''}{b.cancelReason || ''}{b.cancelFee ? `${b.cancelReason ? ' ' : ''}A cancellation fee of ₹${formatExact(b.cancelFee.amount)} applies.` : ''}</Text>
        </View>
      );
    } else {
      hero = (
        <View style={[s.hero, { backgroundColor: brand.tint }]}>
          <BadgeCheck size={34} color={brand.ink} />
          <Text style={[s.heroTitle, { color: brand.ink }]}>{STAGE[b.status] || 'Confirmed'}</Text>
          {/* the line under the title follows the step (it used to say "is on it" even when the job was done); a later job still waiting to start shows its time */}
          <Text style={s.heroSub}>{!b.instant && b.status === 'accepted' ? `Scheduled for ${windowLabel(b.scheduledFor, b.scheduledUntil)}.` : ({ accepted: 'Your professional has accepted your booking.', on_the_way: 'Your professional is on the way.', arrived: 'Your professional is at your address.', in_progress: 'Your professional is on it.', work_done: 'The work is done. Check it before you share the code.', completed: 'Thank you for booking with us.' }[b.status] || 'Your professional is on it.')}</Text>
        </View>
      );
    }
  }

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <ScreenHeader title={b ? `Booking ${b.number}` : 'Booking'} />
      {!b && !error ? <View style={{ padding: 16 }}><Skeleton height={150} /><Skeleton height={100} style={{ marginTop: 12 }} /></View> : null}
      {!b && error ? <ErrorState title="Could not open this booking" body={error} onAction={load} /> : null}
      {b ? (
        <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ padding: 16, paddingBottom: 32 + insets.bottom }}>
          {hero}
          {!!error ? <Text style={[s.err, { marginTop: 12 }]}>{error}</Text> : null}

          {b.worker ? (
            <View style={s.card}>
              <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                {b.worker.photo ? <NetImage uri={b.worker.photo} style={s.avatar} /> : <View style={[s.avatar, { alignItems: 'center', justifyContent: 'center' }]}><UserRound size={26} color={colors.muted} /></View>}
                <View style={{ flex: 1, marginLeft: 14 }}>
                  <Text style={s.name}>{b.worker.name}</Text>
                  {b.worker.rating ? <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 2 }}><Star size={13} color={colors.gold} fill={colors.gold} /><Text style={[s.muted, { marginLeft: 4, marginTop: 0 }]}>{b.worker.rating} ({b.worker.ratingCount})</Text></View> : <Text style={s.muted}>Your professional</Text>}
                </View>
                <Press onPress={() => Linking.openURL(`tel:${b.worker.phone}`)} accessibilityRole="button" accessibilityLabel={`Call ${b.worker.name}`} style={[s.call, { backgroundColor: brand.color }]}>
                  <Phone size={20} color={brand.onColor} />
                </Press>
              </View>
            </View>
          ) : null}

          {track?.visible ? (
            <View style={{ marginTop: 14 }}>
              <LiveMap to={track.destination} rider={track.worker} delivery height={240} />
              <Text style={[s.muted, { textAlign: 'center', marginTop: 8 }]} accessibilityLiveRegion="polite">
                {b.status === 'arrived' ? 'Your professional has arrived.'
                  : !track.worker ? "Waiting for your professional's location..."
                  : track.worker.stale ? 'The arrival time shows again when the location updates.'
                  : `Arriving in about ${track.etaMinutes} min · ${track.distanceKm} km away (estimate)`}
              </Text>
              {b.status !== 'arrived' && track.worker ? <LocationAge at={track.takenAt} style={{ marginTop: 4 }} /> : null}
            </View>
          ) : null}

          {code ? (
            <View style={[s.card, { backgroundColor: brand.tint, borderColor: brand.color }]}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <KeyRound size={18} color={brand.ink} />
                <Text style={[s.name, { color: brand.ink }]}>{codeFor === 'start' ? 'Your start code' : 'Your completion code'}</Text>
              </View>
              <Text style={s.code} accessibilityLabel={`Code ${code.split('').join(' ')}`} selectable>{code}</Text>
              <Text style={s.muted}>{codeFor === 'start' ? 'Tell this to your professional when they arrive, so the work can begin. Do not share it earlier.' : 'The work is done. Tell this to your professional only when you are happy with it.'}</Text>
            </View>
          ) : null}

          {(b.status === 'completed' || (b.status === 'cancelled' && b.cancelFee)) && b.payment?.status === 'pending' ? (
            <View style={[s.card, { borderColor: brand.color }]}>
              <Text style={s.name}>{b.status === 'cancelled' ? 'Pay the cancellation fee' : 'Pay for this job'}</Text>
              <Text style={s.total}>₹{formatExact(b.finalTotal)}</Text>
              <Text style={s.muted}>{b.status === 'cancelled' ? 'You cancelled after your professional had set off. Pay the fee in the app, or give it to them in cash. You can book again once it is paid.' : 'Pay now in the app, or give the amount to your professional in cash.'}</Text>
              <Btn title={`Pay ₹${formatExact(b.finalTotal)} online`} onPress={payNow} loading={paying} disabled={paying} style={{ marginTop: 12 }} />
            </View>
          ) : null}
          {(b.status === 'completed' || b.cancelFee) && b.payment?.status === 'paid' ? (
            <View style={[s.card, { backgroundColor: brand.tint, borderColor: brand.color }]}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}><BadgeCheck size={18} color={brand.ink} /><Text style={[s.name, { color: brand.ink }]}>{b.payment.method === 'online' ? 'Paid online' : b.payment.method === 'waived' ? 'Fee waived' : 'Paid in cash'}</Text></View>
              <Text style={s.muted}>Thank you. ₹{formatExact(b.payment.amount ?? b.finalTotal)} received.</Text>
            </View>
          ) : null}

          {b.status === 'completed' ? (
            b.rating ? (
              <View style={s.card}>
                <Text style={s.name}>Your rating</Text>
                <View style={{ flexDirection: 'row', marginTop: 8 }}>{[1, 2, 3, 4, 5].map(n => <Star key={n} size={22} color={colors.gold} fill={n <= b.rating.stars ? colors.gold : 'transparent'} />)}</View>
                {b.rating.comment ? <Text style={[s.muted, { marginTop: 8 }]}>{b.rating.comment}</Text> : null}
              </View>
            ) : (
              <View style={s.card}>
                <Text style={s.name}>How was {b.worker?.name || 'your professional'}?</Text>
                <View style={{ flexDirection: 'row', marginTop: 8 }}>
                  {[1, 2, 3, 4, 5].map(n => (
                    <Press key={n} onPress={() => setStars(n)} accessibilityRole="button" accessibilityLabel={`${n} star${n > 1 ? 's' : ''}`} accessibilityState={{ selected: stars === n }} style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
                      <Star size={28} color={colors.gold} fill={n <= stars ? colors.gold : 'transparent'} />
                    </Press>
                  ))}
                </View>
                <TextInput value={comment} onChangeText={setComment} maxLength={300} multiline placeholder="Say a few words (optional)" placeholderTextColor={colors.muted} style={s.input} accessibilityLabel="Your comment" />
                <Btn title="Send rating" onPress={submitRating} loading={rating} disabled={!stars || rating} style={{ marginTop: 12 }} />
              </View>
            )
          ) : null}

          {pendingExtras.map(e => (
            <View key={e.id} style={[s.card, { borderColor: colors.gold }]}>
              <Text style={s.name}>Extra work to approve</Text>
              <Text style={s.lineText}>{e.title}</Text>
              <Text style={s.total}>₹{formatExact(e.amount)}</Text>
              <Text style={s.muted}>It is added to your bill only if you approve.</Text>
              <View style={{ flexDirection: 'row', gap: 10, marginTop: 12 }}>
                <Btn title="Decline" outline onPress={() => answer(e, false)} disabled={!!answering} style={{ flex: 1 }} />
                <Btn title="Approve" onPress={() => answer(e, true)} loading={answering === e.id} disabled={!!answering} style={{ flex: 1 }} />
              </View>
            </View>
          ))}

          <View style={s.card}>
            <Text style={s.name}>{b.service.name}{b.quantity > 1 ? ` x${b.quantity}` : ''}</Text>
            <View style={s.line}><CalendarClock size={16} color={colors.muted} /><Text style={s.lineText}>{b.instant ? 'As soon as possible' : windowLabel(b.scheduledFor, b.scheduledUntil)}</Text></View>
            <View style={s.line}><MapPin size={16} color={colors.muted} /><Text style={s.lineText}>{b.address.text}</Text></View>
            {answered.map(e => (
              <View key={e.id} style={s.line}>
                <Text style={[s.lineText, e.status !== 'approved' && { color: colors.muted, textDecorationLine: 'line-through' }]}>{e.title}{e.status === 'rejected' ? ' (declined)' : e.status === 'withdrawn' ? ' (taken back)' : ''}</Text>
                <Text style={[s.lineText, { flex: 0 }, e.status !== 'approved' && { color: colors.muted, textDecorationLine: 'line-through' }]}>₹{formatExact(e.amount)}</Text>
              </View>
            ))}
            {/* a booking that ended without a worker, or was cancelled: nothing is to be paid (except a cancellation fee), so never "Pay after the service ₹0" */}
            {['cancelled', 'no_worker'].includes(b.status) ? (
              <View style={s.totalRow}><Text style={s.muted}>{b.cancelFee ? 'Cancellation fee' : 'Not charged'}</Text><Text style={s.total}>₹{formatExact(b.cancelFee ? b.cancelFee.amount : 0)}</Text></View>
            ) : (
              <View style={s.totalRow}><Text style={s.muted}>{b.status === 'completed' ? (b.payment?.status === 'paid' ? 'Total paid' : 'Total to pay') : 'Pay after the service'}</Text><Text style={s.total}>₹{formatExact(b.finalTotal ?? b.total)}</Text></View>
            )}
          </View>

          {['searching', 'accepted', 'on_the_way', 'arrived'].includes(b.status) ? <Btn title="Cancel booking" outline onPress={cancel} loading={busy} style={{ marginTop: 16 }} /> : null}
          {b.status === 'no_worker' || b.status === 'cancelled' ? (
            <Btn title="Book again" onPress={() => nav.replace('ServiceDetail', { id: b.service.id, at: { lat: b.address.lat, lng: b.address.lng } })} style={{ marginTop: 16 }} />
          ) : null}
          {!live ? <Btn title="My bookings" outline onPress={() => nav.replace('ServiceBookings')} style={{ marginTop: 10 }} /> : null}
          {live ? <Text style={[s.muted, { textAlign: 'center', marginTop: 14 }]}><Search size={12} color={colors.muted} /> This page updates by itself.</Text> : null}
          <Press
            onPress={() => nav.navigate('ServiceNewTicket', { bookingId: b.id, bookingNumber: b.number, serviceName: b.service.name })}
            accessibilityRole="button"
            accessibilityLabel="Need help with this booking?"
            style={s.helpRow}
          >
            <LifeBuoy size={18} color={colors.primary} />
            <Text style={s.helpText}>Need help with this booking?</Text>
            <ChevronRight size={16} color={colors.primary} />
          </Press>
        </ScrollView>
      ) : null}
    </View>
  );
}

const makeStyles = colors => StyleSheet.create({
  hero: { borderRadius: radius.lg, padding: 22, alignItems: 'center' },
  heroTitle: { fontSize: 19, fontWeight: '700', marginTop: 12, textAlign: 'center' },
  heroSub: { fontSize: 13, lineHeight: 19, color: colors.textSecondary, marginTop: 6, textAlign: 'center' },
  card: { backgroundColor: colors.cardBg, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, padding: 16, marginTop: 14 },
  avatar: { width: 56, height: 56, borderRadius: 28, backgroundColor: colors.chipBg },
  name: { fontSize: 16, fontWeight: '700', color: colors.text },
  muted: { fontSize: 13, color: colors.textSecondary, marginTop: 2 },
  call: { width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center' },
  line: { flexDirection: 'row', alignItems: 'flex-start', marginTop: 10, gap: 10 },
  lineText: { flex: 1, fontSize: 14, color: colors.text, lineHeight: 20 },
  totalRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 14, paddingTop: 14, borderTopWidth: 1, borderTopColor: colors.border },
  total: { fontSize: 18, fontWeight: '700', color: colors.text },
  err: { fontSize: 13, color: colors.danger },
  input: { minHeight: 64, marginTop: 8, borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, padding: 12, fontSize: 14, color: colors.text, textAlignVertical: 'top', backgroundColor: colors.inputBg },
  helpRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, minHeight: 48, marginTop: 12, paddingVertical: 12 },
  helpText: { fontSize: 14, fontWeight: '700', color: colors.primary },
  code: { fontSize: 38, fontWeight: '800', letterSpacing: 10, color: colors.text, marginTop: 10, marginBottom: 6 },
});
