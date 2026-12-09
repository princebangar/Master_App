import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, ScrollView, StyleSheet, RefreshControl } from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { launchImageLibrary, launchCamera } from 'react-native-image-picker';
import { Camera, ChevronRight, Image as ImageIcon, MessageSquare, X } from 'lucide-react-native';
import { radius, shadow, useTheme, useThemedStyles } from '../theme';
import { createServiceTicket, listMyServiceTickets, getServiceTicket, replyServiceTicket, uploadSupportPhoto } from '../api/serviceSupport';
import { on as onRealtime, onStatus, isConnected } from '../api/realtime';
import { ensureCameraPermission, CAMERA_DENIED } from '../utils/cameraPermission';
import NetImage from '../components/NetImage';
import { newIdempotencyKey } from '../api/client';
import { useAsync, dropCache } from '../hooks/useAsync';
import { Skeleton, EmptyState, ErrorState, useToast } from '../components/Kit';
import { ScreenHeader, GoldButton } from '../components/Common';
import Field from '../components/Field';
import Press from '../components/Pressable';
import { TOPICS, topicLabel, statusOf, canReply, hasNewReply, ticketProblem, replyProblem, suggestSubject, applyLive, MAX_PHOTOS, photoUrl } from '../utils/serviceSupport';
import { API_URL } from '../config';

const API_ORIGIN = String(API_URL).replace(/\/api\/v1\/?$/, '');

/**
 * Help with a home service (a booking, the professional, a payment or a refund): the home-services team answers these
 * (the Food and Rides tickets are different lists).
 *   ServiceTickets    my tickets
 *   ServiceNewTicket  raise one (from a booking it carries that booking)
 *   ServiceTicket     one ticket: the conversation, and a reply while it is open
 */
const when = d => {
  const t = d ? new Date(d) : null;
  return t && !isNaN(t) ? t.toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }) : '';
};
const toneColor = (tone, colors) => (tone === 'blue' ? colors.blueBright : tone === 'primary' ? colors.primary : colors.text);
// a soft tint of the tone; the muted (closed) badge is body text on the chip grey (16:1 light, 9.9:1 dark; the old grey was 2.3:1)
const toneBg = (tone, colors) => (tone === 'muted' ? colors.chipBg || colors.borderLight : toneColor(tone, colors) + '1F');
const LIST_POLL_MS = 30_000;
const START = { start: 0, end: 0 };

// ------------------------------------------------------------------------------------------------- my tickets
export function ServiceTicketsScreen() {
  const nav = useNavigation();
  const { colors } = useTheme();
  const s = useThemedStyles(makeStyles);
  const inset = useSafeAreaInsets().bottom;
  const req = useAsync('svsupport:mine', listMyServiceTickets);
  const list = req.data || [];
  useEffect(() => nav.addListener('focus', () => { dropCache('svsupport:'); req.reload?.(); }), [nav]); // eslint-disable-line react-hooks/exhaustive-deps
  // While the list is on screen, look again every 30 s so a reply or a closed ticket shows without pulling down.
  useEffect(() => {
    let timer = null;
    const start = () => { if (!timer) timer = setInterval(() => { dropCache('svsupport:'); req.reload?.(); }, LIST_POLL_MS); };
    const stop = () => { if (timer) { clearInterval(timer); timer = null; } };
    if (nav.isFocused()) start();
    const offFocus = nav.addListener('focus', start);
    const offBlur = nav.addListener('blur', stop);
    return () => { stop(); offFocus(); offBlur(); };
  }, [nav]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <View style={s.page}>
      <ScreenHeader title="Home services help" />
      <ScrollView
        contentContainerStyle={{ padding: 16, paddingBottom: 32 + inset, flexGrow: 1 }}
        refreshControl={<RefreshControl refreshing={req.loading && !!req.data} onRefresh={req.reload} tintColor={colors.primary} />}
      >
        {req.loading && !req.data ? (
          <View style={{ gap: 12 }}><Skeleton height={96} /><Skeleton height={96} /></View>
        ) : req.error && !req.data ? (
          <ErrorState title="Could not load your tickets" body={req.error} onAction={req.reload} />
        ) : list.length === 0 ? (
          <EmptyState title="No tickets yet" body="If something goes wrong with a home-service booking, a professional, a payment or a refund, tell us here and we will reply." actionLabel="Raise a ticket" onAction={() => nav.navigate('ServiceNewTicket')} />
        ) : (
          <>
            {list.map(t => {
              const st = statusOf(t.status);
              const fresh = hasNewReply(t);
              return (
                <Press key={t.id} onPress={() => nav.navigate('ServiceTicket', { id: t.id })} accessibilityRole="button" accessibilityLabel={`${t.subject}, ${st.label}${fresh ? ', new reply' : ''}`} style={s.card}>
                  <View style={s.cardTop}>
                    <Text style={s.code}>{t.number}{t.bookingNumber ? ` · ${t.bookingNumber}` : ''}</Text>
                    <View style={[s.badge, { backgroundColor: toneBg(st.tone, colors) }]}><Text style={[s.badgeText, { color: toneColor(st.tone, colors) }]}>{st.label}</Text></View>
                  </View>
                  <Text style={s.subject}>{t.subject}</Text>
                  {t.preview ? <Text style={s.body} numberOfLines={2}>{`${t.lastBy === 'admin' ? 'Support' : 'You'}: ${t.preview}`}</Text> : null}
                  <View style={s.cardFoot}>
                    <Text style={s.muted}>{`${topicLabel(t.category)} · ${when(t.lastAt || t.createdAt)}`}</Text>
                    {fresh ? <Text style={s.newReply}>New reply</Text> : null}
                  </View>
                </Press>
              );
            })}
            <Press onPress={() => nav.navigate('ServiceNewTicket')} accessibilityRole="button" style={s.again}>
              <Text style={s.againText}>Raise another ticket</Text>
              <ChevronRight size={16} color={colors.primary} />
            </Press>
          </>
        )}
      </ScrollView>
    </View>
  );
}

// ------------------------------------------------------------------------------------------------- photos on a message
/** Up to MAX_PHOTOS pictures for one message: pick (camera or gallery), upload at once, remove. `onError(text)` shows a problem. */
function usePhotos(onError) {
  const [photos, setPhotos] = useState([]);
  const [uploading, setUploading] = useState(false);
  const busy = useRef(false);
  const add = async source => {
    if (busy.current || photos.length >= MAX_PHOTOS) return;
    busy.current = true;
    try {
      if (source === 'camera' && !(await ensureCameraPermission())) { onError(CAMERA_DENIED); return; }
      const opts = { mediaType: 'photo', selectionLimit: 1, quality: 0.8, maxWidth: 1280, maxHeight: 1280, saveToPhotos: false };
      const res = source === 'camera' ? await launchCamera(opts) : await launchImageLibrary(opts);
      if (res?.errorCode) { onError(res.errorMessage || 'Could not open the camera or gallery.'); return; }
      const file = res?.assets?.[0];
      if (res?.didCancel || !file?.uri) return;
      onError(''); setUploading(true);
      const url = await uploadSupportPhoto(file);
      setPhotos(p => [...p, url].slice(0, MAX_PHOTOS));
    } catch (e) {
      onError(e?.message || 'Could not upload the photo. Try again.');
    } finally { busy.current = false; setUploading(false); }
  };
  const remove = url => setPhotos(p => p.filter(x => x !== url));
  return { photos, uploading, add, remove, clear: () => setPhotos([]) };
}

/** The pictures chosen so far, and the camera / gallery buttons. */
function PhotoBar({ ph, disabled, s, colors }) {
  const full = ph.photos.length >= MAX_PHOTOS;
  return (
    <>
      {ph.photos.length || ph.uploading ? (
        <View style={[s.photos, { marginTop: 16 }]}>
          {ph.photos.map(url => (
            <View key={url}>
              <NetImage uri={photoUrl(url, API_ORIGIN)} style={s.photo} />
              <Press onPress={() => ph.remove(url)} style={s.remove} accessibilityRole="button" accessibilityLabel="Remove photo"><X size={14} color={colors.onPrimary} /></Press>
            </View>
          ))}
          {ph.uploading ? <Skeleton width={64} height={64} /> : null}
        </View>
      ) : null}
      <View style={s.attachRow}>
        <Press onPress={() => ph.add('camera')} disabled={disabled || ph.uploading || full} style={s.addPhoto} accessibilityRole="button" accessibilityLabel="Take a photo"><Camera size={20} color={colors.primary} /></Press>
        <Press onPress={() => ph.add('gallery')} disabled={disabled || ph.uploading || full} style={s.addPhoto} accessibilityRole="button" accessibilityLabel="Choose a photo from the gallery"><ImageIcon size={20} color={colors.primary} /></Press>
        <Text style={s.muted}>{`${ph.photos.length}/${MAX_PHOTOS} photos`}</Text>
      </View>
    </>
  );
}

// ------------------------------------------------------------------------------------------------- a new ticket
export function ServiceNewTicketScreen() {
  const nav = useNavigation();
  const params = useRoute().params || {};
  const { bookingId, bookingNumber, serviceName } = params;
  const { colors } = useTheme();
  const s = useThemedStyles(makeStyles);
  const inset = useSafeAreaInsets().bottom;
  const { show } = useToast();
  const [topic, setTopic] = useState(bookingId ? 'booking' : '');
  const [subject, setSubject] = useState(bookingId ? suggestSubject('booking', serviceName) : '');
  const [subjectTouched, setSubjectTouched] = useState(false);
  const [subjectFocused, setSubjectFocused] = useState(false);
  const [message, setMessage] = useState('');
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const busyRef = useRef(false);
  const ph = usePhotos(setErr);
  const key = useRef(newIdempotencyKey()); // one key for this form: a retry after a timeout is the same ticket
  const problem = ticketProblem({ topic, subject, message });

  const pick = id => {
    setTopic(id); setErr('');
    // fill a subject for them until they write their own
    if (!subjectTouched) setSubject(suggestSubject(id, serviceName));
  };

  const submit = async () => {
    setTried(true);
    if (problem || busyRef.current || ph.uploading) return;
    busyRef.current = true; setBusy(true); setErr('');
    try {
      const t = await createServiceTicket({ category: topic, subject: subject.trim(), message: message.trim(), bookingId, attachments: ph.photos }, key.current);
      dropCache('svsupport:');
      show('Sent. We will reply here.', { tone: 'success' });
      nav.replace('ServiceTicket', { id: t.id });
    } catch (e) {
      setErr(e?.message || 'Could not send your ticket. Please try again.');
    } finally {
      busyRef.current = false; setBusy(false);
    }
  };

  return (
    <View style={s.page}>
      <ScreenHeader title="Raise a ticket" />
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 16, paddingBottom: 32 + inset }}>
        {bookingId ? <Text style={s.rideNote}>{`About your booking${serviceName ? ` for ${serviceName}` : ''}${bookingNumber ? ` (${bookingNumber})` : ''}`}</Text> : null}
        <Text style={s.q}>What is it about?</Text>
        <View style={s.chips}>
          {TOPICS.map(t => (
            <Press key={t.id} onPress={() => pick(t.id)} disabled={busy} accessibilityRole="radio" accessibilityState={{ selected: topic === t.id }} style={[s.chip, topic === t.id && { backgroundColor: colors.primary, borderColor: colors.primary }]}>
              <Text style={[s.chipText, topic === t.id && { color: colors.onPrimary }]}>{t.label}</Text>
            </Press>
          ))}
        </View>
        <Field
          label="Subject"
          required
          value={subject}
          onChangeText={v => { setSubject(v); setSubjectTouched(true); setErr(''); }}
          onFocus={() => setSubjectFocused(true)}
          onBlur={() => setSubjectFocused(false)}
          // Android keeps a one-line field scrolled to its cursor (the end), so a long filled-in subject showed only its tail
          selection={subjectFocused ? undefined : START}
          maxLength={150}
          editable={!busy} containerStyle={{ marginTop: 16 }} />
        <Field label="What happened?" required value={message} onChangeText={v => { setMessage(v); setErr(''); }} multiline numberOfLines={5} maxLength={2000} editable={!busy} containerStyle={{ marginTop: 16 }} />
        <PhotoBar ph={ph} disabled={busy} s={s} colors={colors} />
        {tried && problem ? <Text style={s.err} accessibilityRole="alert">{problem}</Text> : null}
        {err ? <Text style={[s.err, { marginTop: 12 }]} accessibilityRole="alert">{err}</Text> : null}
        <GoldButton title={busy ? 'Sending...' : 'Send ticket'} onPress={submit} disabled={busy || ph.uploading} style={{ marginTop: 20 }} />
      </ScrollView>
    </View>
  );
}

// ------------------------------------------------------------------------------------------------- one ticket
export function ServiceTicketScreen() {
  const nav = useNavigation();
  const id = useRoute().params?.id;
  const { colors } = useTheme();
  const s = useThemedStyles(makeStyles);
  const inset = useSafeAreaInsets().bottom;
  const [t, setT] = useState(null);
  const [error, setError] = useState('');
  const [reply, setReply] = useState('');
  const [busy, setBusy] = useState(false);
  const [sendError, setSendError] = useState('');
  const busyRef = useRef(false);
  const ph = usePhotos(setSendError);
  const [live, setLive] = useState(isConnected());

  const load = useCallback(async () => {
    try { setT(await getServiceTicket(id)); setError(''); } catch (e) { setError(e?.message || 'Could not load this ticket.'); }
  }, [id]);
  useEffect(() => { load(); }, [load]);
  // The team's answer arrives live (socket). When the connection is down, look again every 20 seconds while the ticket is open.
  useEffect(() => onStatus(setLive), []);
  useEffect(() => onRealtime('sv_support:ticket', ev => { setT(cur => applyLive(cur, ev)); if (ev?.ticket?.id === id) dropCache('svsupport:'); }), [id]);
  const open = !!t && canReply(t);
  useEffect(() => {
    if (!open || busy || live) return undefined;
    const iv = setInterval(load, 20_000);
    return () => clearInterval(iv);
  }, [open, busy, live, load]);

  // Back to the list that is already below this screen (a second copy would make Back cycle between the two).
  const toList = () => {
    const routes = nav.getState().routes;
    const i = routes.findIndex(x => x.name === 'ServiceTickets');
    if (i >= 0 && i < routes.length - 1) nav.pop(routes.length - 1 - i);
    else nav.navigate('ServiceTickets');
  };

  const send = async () => {
    const p = replyProblem(reply, ph.photos.length);
    if (p) { setSendError(p); return; }
    if (busyRef.current || ph.uploading) return;
    busyRef.current = true; setBusy(true); setSendError('');
    try {
      setT(await replyServiceTicket(id, reply.trim(), ph.photos)); setReply(''); ph.clear(); dropCache('svsupport:');
    } catch (e) {
      setSendError(e?.message || 'Could not send. Try again.');
      if ((e?.data?.code ?? e?.data?.error?.code) === 'TICKET_CLOSED') load(); // closed meanwhile: show it closed
    } finally { busyRef.current = false; setBusy(false); }
  };

  if (!t) {
    return (
      <View style={s.page}>
        <ScreenHeader title="Ticket" />
        <View style={{ padding: 16 }}>{error ? <ErrorState title="Could not load this ticket" body={error} onAction={load} compact /> : <Skeleton height={160} />}</View>
      </View>
    );
  }
  const st = statusOf(t.status);
  return (
    <View style={s.page}>
      <ScreenHeader title={t.number || 'Ticket'} />
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 16, paddingBottom: 32 + inset }}>
        <View style={s.cardTop}>
          <Text style={s.subject}>{t.subject}</Text>
          <View style={[s.badge, { backgroundColor: toneBg(st.tone, colors) }]}><Text style={[s.badgeText, { color: toneColor(st.tone, colors) }]}>{st.label}</Text></View>
        </View>
        <Text style={s.muted}>{`${topicLabel(t.category)}${t.bookingNumber ? ` · Booking ${t.bookingNumber}` : ''}`}</Text>
        {(t.messages || []).map(m => {
          const mine = m.by !== 'admin';
          return (
            <View key={m.id} style={[s.msg, mine ? s.mine : { borderLeftWidth: 3, borderLeftColor: colors.primary, backgroundColor: colors.primaryLight }]}>
              <View style={s.replyHead}>
                {!mine ? <MessageSquare size={14} color={colors.primary} /> : null}
                <Text style={[s.replyTitle, { color: mine ? colors.textSecondary : colors.primary }]}>{`${mine ? 'You' : 'Support'} · ${when(m.at)}`}</Text>
              </View>
              {m.text ? <Text style={s.body}>{m.text}</Text> : null}
              {m.attachments?.length ? (
                <View style={s.photos}>{m.attachments.map(u => <NetImage key={u} uri={photoUrl(u, API_ORIGIN)} style={s.photoBig} />)}</View>
              ) : null}
            </View>
          );
        })}
        {canReply(t) ? (
          <>
            <Field label="Your reply" value={reply} onChangeText={v => { setReply(v); setSendError(''); }} multiline numberOfLines={3} maxLength={2000} editable={!busy} containerStyle={{ marginTop: 16 }} />
            {sendError ? <Text style={s.err} accessibilityRole="alert">{sendError}</Text> : null}
            <PhotoBar ph={ph} disabled={busy} s={s} colors={colors} />
            <GoldButton title={busy ? 'Sending...' : 'Send reply'} onPress={send} disabled={busy || ph.uploading} style={{ marginTop: 12 }} />
          </>
        ) : <Text style={[s.muted, { marginTop: 16, textAlign: 'center' }]}>This ticket is closed. Raise a new one if you still need help.</Text>}
        <Press onPress={toList} accessibilityRole="button" style={s.again}><Text style={s.againText}>All my tickets</Text><ChevronRight size={16} color={colors.primary} /></Press>
      </ScrollView>
    </View>
  );
}

const makeStyles = colors =>
  StyleSheet.create({
    page: { flex: 1, backgroundColor: colors.bg },
    q: { fontSize: 15, fontWeight: '700', color: colors.text, marginBottom: 10 },
    rideNote: { fontSize: 13, color: colors.textSecondary, marginBottom: 14 },
    chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    chip: { alignItems: 'center', justifyContent: 'center', minHeight: 44,paddingHorizontal: 14, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface },
    chipText: { fontSize: 13, fontWeight: '600', color: colors.text },
    muted: { fontSize: 12, color: colors.textSecondary },
    err: { fontSize: 12, color: colors.danger, marginTop: 8 },
    card: { backgroundColor: colors.surface, borderRadius: radius.lg, padding: 16, marginBottom: 12, borderWidth: 1, borderColor: colors.borderLight, ...shadow },
    cardTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 8 },
    cardFoot: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
    code: { flex: 1, fontSize: 12, fontWeight: '700', color: colors.muted, letterSpacing: 0.5 },
    badge: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: radius.pill },
    badgeText: { fontSize: 12, fontWeight: '700' },
    subject: { flex: 1, fontSize: 15, fontWeight: '700', color: colors.text, marginBottom: 4 },
    body: { fontSize: 13, lineHeight: 19, color: colors.textSecondary, marginBottom: 4 },
    newReply: { fontSize: 12, fontWeight: '700', color: colors.primary },
    msg: { marginTop: 12, padding: 12, borderRadius: radius.md },
    mine: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.borderLight },
    replyHead: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 6 },
    replyTitle: { fontSize: 12, fontWeight: '700' },
    photos: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 },
    photo: { width: 64, height: 64, borderRadius: radius.md },
    photoBig: { width: 112, height: 112, borderRadius: radius.md },
    remove: { position: 'absolute', top: -6, right: -6, width: 24, height: 24, borderRadius: radius.pill, backgroundColor: colors.text, alignItems: 'center', justifyContent: 'center' },
    attachRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 12 },
    addPhoto: { width: 48, height: 48, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center' },
    again: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4, minHeight: 48, padding: 14 },
    againText: { fontSize: 14, fontWeight: '700', color: colors.primary },
  });
