import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Image, Keyboard, KeyboardAvoidingView, Modal,Platform, RefreshControl, ScrollView, TouchableOpacity, View } from 'react-native';
import { launchImageLibrary } from 'react-native-image-picker';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ChevronLeft, ChevronRight, Image as ImageIcon, MessageSquare, X } from 'lucide-react-native';
import AppText from '../../components/AppText';
import { radius, useTheme } from '../../theme';
import { fs, fw, lh } from '../../theme/typography';
import { Alert } from '../../components/AppAlert';
import * as worker from '../../api/worker';
import { API_URL } from '../../config';
import { Button, Chip, Field, GhostButton } from '../auth/ui';
import { TOPICS, topicLabel, statusOf, canReply, hasNewReply, ticketProblem, replyProblem, suggestSubject, when, MAX_PHOTOS, photoUrl, applyLive } from '../../utils/workerSupport';
import useSupportSocket from '../../api/supportSocket';
import { ToastOverlay } from '../../context/ToastContext';

const API_ORIGIN = String(API_URL).replace(/\/api\/v1\/?$/, '');

/**
 * Help from the home-services team for a worker, as one full-screen panel with three views:
 *   list     my tickets (live; refreshes every 30 s only while the live connection is down, and on pull)
 *   new      raise one; opened from a job card it carries that job (bookingId) and suggests a subject
 *   ticket   the conversation, a reply (text and/or up to 3 photos) while it is open (live; every 5 s only while the live connection is down), or the closed note
 * `start` = { bookingId, bookingNumber, serviceName } opens "new" for that job; null opens the list.
 * The server makes one ticket of a double tap; the form also keeps one Idempotency-Key, so a retry is the same ticket.
 */
const LIST_POLL_MS = 30_000;
const TICKET_POLL_MS = 5_000; // used only while the socket is down
const START = { start: 0, end: 0 };

export default function SupportPanel({ visible, start, onClose }) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const [view, setView] = useState('list');
  const [ticketId, setTicketId] = useState('');

  const [justSent, setJustSent] = useState(false); // the app's toast is under this Modal, so the ticket itself says "Sent"
  const draft = useRef(false); // typed text that would be lost by leaving this view
  const [live, setLive] = useState(null); // the latest ticket event from the server
  const { connected } = useSupportSocket(ev => setLive({ ...ev, n: Date.now() + Math.random() }), visible);

  useEffect(() => {
    if (!visible) return;
    draft.current = false;
    setJustSent(false);
    setTicketId('');
    setView(start?.bookingId ? 'new' : 'list');
  }, [visible, start]);

  const setDraft = useCallback(v => { draft.current = v; }, []);
  /** Leave the current view; asks first when something typed would be thrown away. */
  const leave = go => {
    const done = () => { draft.current = false; setJustSent(false); go(); };
    if (!draft.current) return done();
    return Alert.alert('Discard your message?', 'What you typed has not been sent.', [
      { text: 'Keep writing', style: 'cancel' },
      { text: 'Discard', style: 'destructive', onPress: done },
    ]);
  };

  const back = () => {
    // Android: Back with the keyboard open only closes the keyboard, it must not close the panel.
    if (Keyboard.isVisible()) return Keyboard.dismiss();
    return leave(() => {
      if (view === 'ticket') return setView('list');
      if (view === 'new' && !start?.bookingId) return setView('list');
      return onClose();
    });
  };
  const title = view === 'new' ? 'Raise a ticket' : view === 'ticket' ? 'Ticket' : 'Help & support';

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={back} statusBarTranslucent>
      <View style={{ flex: 1, backgroundColor: colors.bg, paddingTop: insets.top }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, minHeight: 56, borderBottomWidth: 1, borderBottomColor: colors.cardBorder }}>
          <TouchableOpacity onPress={back} accessibilityRole="button" accessibilityLabel="Back" style={{ width: 48, height: 48, alignItems: 'center', justifyContent: 'center' }}>
            <ChevronLeft color={colors.text} size={24} />
          </TouchableOpacity>
          <AppText style={{ color: colors.text, fontSize: fs.section, fontWeight: fw.semibold }}>{title}</AppText>
        </View>
        <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          {view === 'list' && <TicketList live={live} connected={connected} onOpen={id => { setTicketId(id); setView('ticket'); }} onNew={() => setView('new')} />}
          {view === 'new' && <NewTicket job={start?.bookingId ? start : null} onDraft={setDraft} onSent={id => { draft.current = false; setJustSent(true); setTicketId(id); setView('ticket'); }} />}
          {view === 'ticket' && <TicketView id={ticketId} live={live} connected={connected} sent={justSent} onDraft={setDraft} onAll={() => leave(() => setView('list'))} />}
        </KeyboardAvoidingView>
        <ToastOverlay />
      </View>
    </Modal>
  );
}

function useStyles() {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  return {
    colors,
    pad: { padding: 16, paddingBottom: insets.bottom + 32 },
    card: { backgroundColor: colors.cardBg, borderRadius: radius.md, borderWidth: 1, borderColor: colors.cardBorder, padding: 16, marginBottom: 12 },
    h: { color: colors.text, fontSize: fs.cardTitle, fontWeight: fw.semibold },
    body: { color: colors.textSecondary, fontSize: fs.secondary, lineHeight: lh.secondary },
    meta: { color: colors.textSecondary, fontSize: fs.meta },
    err: { color: colors.danger, fontSize: fs.secondary, marginTop: 8 },
    link: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4, minHeight: 48 },
    linkText: { color: colors.primary, fontSize: fs.body, fontWeight: fw.semibold },
  };
}

function StatusBadge({ status }) {
  const { colors } = useTheme();
  const st = statusOf(status);
  // closed = body text on the light surface, so it stays readable (a grey-on-grey badge was too faint)
  const fg = st.tone === 'info' ? colors.info : st.tone === 'primary' ? colors.primary : colors.text;
  const bg = st.tone === 'info' ? colors.infoLight : st.tone === 'primary' ? colors.primaryLight : colors.surfaceLight;
  return (
    <View style={{ paddingHorizontal: 10, paddingVertical: 4, borderRadius: radius.pill, backgroundColor: bg }}>
      <AppText style={{ color: fg, fontSize: fs.meta, fontWeight: fw.bold }}>{st.label}</AppText>
    </View>
  );
}

// ------------------------------------------------------------------------------------------------- photos on a message
/** Up to MAX_PHOTOS pictures for one message: pick from the gallery, upload at once, remove. `onError(text)` shows a problem; `onChange()` marks a draft. */
function usePhotos(onError, onChange) {
  const [photos, setPhotos] = useState([]);
  const [uploading, setUploading] = useState(false);
  const busy = useRef(false);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  const add = async () => {
    if (busy.current || photos.length >= MAX_PHOTOS) return;
    busy.current = true;
    try {
      const res = await launchImageLibrary({ mediaType: 'photo', selectionLimit: 1, quality: 0.8, maxWidth: 1280, maxHeight: 1280 });
      if (res?.errorCode) { onError(res.errorMessage || 'Could not open the gallery.'); return; }
      const file = res?.assets?.[0];
      if (res?.didCancel || !file?.uri) return;
      onError(''); setUploading(true);
      const url = await worker.uploadSupportPhoto(file);
      if (alive.current) { setPhotos(p => [...p, url].slice(0, MAX_PHOTOS)); onChange?.(); }
    } catch (e) {
      if (alive.current) onError(e?.message || 'Could not upload the photo. Try again.');
    } finally { busy.current = false; if (alive.current) setUploading(false); }
  };
  return { photos, uploading, add, remove: u => setPhotos(p => p.filter(x => x !== u)), clear: () => setPhotos([]) };
}

/** The pictures chosen so far and the add button. */
function PhotoBar({ ph, disabled, s }) {
  const off = disabled || ph.uploading || ph.photos.length >= MAX_PHOTOS;
  return (
    <>
      {ph.photos.length || ph.uploading ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 16 }}>
          {ph.photos.map(u => (
            <View key={u}>
              <Image source={{ uri: photoUrl(u, API_ORIGIN) }} accessibilityLabel="Photo to send" style={{ width: 64, height: 64, borderRadius: radius.md }} />
              <TouchableOpacity onPress={() => ph.remove(u)} accessibilityRole="button" accessibilityLabel="Remove photo" style={{ position: 'absolute', top: -6, right: -6, width: 24, height: 24, borderRadius: radius.pill, backgroundColor: s.colors.text, alignItems: 'center', justifyContent: 'center' }}>
                <X color={s.colors.bg} size={14} />
              </TouchableOpacity>
            </View>
          ))}
          {ph.uploading ? <ActivityIndicator color={s.colors.primary} style={{ width: 64, height: 64 }} /> : null}
        </View>
      ) : null}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginVertical: 8 }}>
        <TouchableOpacity onPress={ph.add} disabled={off} accessibilityRole="button" accessibilityLabel="Add a photo from the gallery" style={{ width: 48, height: 48, borderRadius: radius.md, borderWidth: 1, borderColor: s.colors.cardBorder, backgroundColor: s.colors.cardBg, alignItems: 'center', justifyContent: 'center', opacity: off ? 0.5 : 1 }}>
          <ImageIcon color={s.colors.primary} size={20} />
        </TouchableOpacity>
        <AppText style={s.meta}>{`${ph.photos.length}/${MAX_PHOTOS} photos`}</AppText>
      </View>
    </>
  );
}

// ------------------------------------------------------------------------------------------------- my tickets
function TicketList({ live, connected, onOpen, onNew }) {
  const s = useStyles();
  const [list, setList] = useState(null);
  const [error, setError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  const load = useCallback(async () => {
    try { const d = await worker.myTickets(); if (alive.current) { setList(d?.tickets || []); setError(''); } } catch (e) { if (alive.current) setError(e?.message || 'Could not load your tickets.'); }
  }, []);
  useEffect(() => { load(); }, [load, live, connected]); // a live event, or the connection coming back, reloads the list
  useEffect(() => { if (connected) return undefined; const t = setInterval(load, LIST_POLL_MS); return () => clearInterval(t); }, [load, connected]);

  return (
    <ScrollView contentContainerStyle={[s.pad, { flexGrow: 1 }]} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await load(); if (alive.current) setRefreshing(false); }} tintColor={s.colors.primary} />}>
      {list === null && !error ? <ActivityIndicator color={s.colors.primary} style={{ marginTop: 24 }} /> : null}
      {error && list === null ? (
        <View style={s.card}><AppText style={s.err}>{error}</AppText><GhostButton title="Try again" onPress={load} /></View>
      ) : null}
      {list && list.length === 0 ? (
        <View style={[s.card, { alignItems: 'center' }]}>
          <MessageSquare color={s.colors.primary} size={28} />
          <AppText style={[s.h, { marginTop: 10 }]}>No tickets yet</AppText>
          <AppText style={[s.body, { textAlign: 'center', marginTop: 4 }]}>A problem with a job, a customer, a payment or the app? Tell the support team here and they will reply.</AppText>
          <Button title="Raise a ticket" onPress={onNew} style={{ alignSelf: 'stretch' }} />
        </View>
      ) : null}
      {(list || []).map(t => (
        <TouchableOpacity key={t.id} onPress={() => onOpen(t.id)} activeOpacity={0.8} accessibilityRole="button" accessibilityLabel={`${t.subject}, ${statusOf(t.status).label}${hasNewReply(t) ? ', new reply' : ''}`} style={s.card}>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <AppText style={[s.meta, { flex: 1, fontWeight: fw.semibold }]}>{`${t.number}${t.bookingNumber ? ` · ${t.bookingNumber}` : ''}`}</AppText>
            <StatusBadge status={t.status} />
          </View>
          <AppText style={[s.h, { marginTop: 8 }]}>{t.subject}</AppText>
          {t.preview ? <AppText style={[s.body, { marginTop: 4 }]} numberOfLines={2}>{`${t.lastBy === 'admin' ? 'Support' : 'You'}: ${t.preview}`}</AppText> : null}
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 6 }}>
            <AppText style={s.meta}>{`${topicLabel(t.category)} · ${when(t.lastAt || t.createdAt)}`}</AppText>
            {hasNewReply(t) ? <AppText style={[s.meta, { color: s.colors.primary, fontWeight: fw.bold }]}>New reply</AppText> : null}
          </View>
        </TouchableOpacity>
      ))}
      {list && list.length > 0 ? (
        <TouchableOpacity onPress={onNew} accessibilityRole="button" style={s.link}><AppText style={s.linkText}>Raise another ticket</AppText><ChevronRight color={s.colors.primary} size={16} /></TouchableOpacity>
      ) : null}
    </ScrollView>
  );
}

// ------------------------------------------------------------------------------------------------- a new ticket
function NewTicket({ job, onSent, onDraft }) {
  const s = useStyles();
  const [topic, setTopic] = useState(job ? 'booking' : '');
  const [subject, setSubject] = useState(job ? suggestSubject('booking', job.serviceName, job.bookingNumber) : '');
  const [touched, setTouched] = useState(false);
  const [focused, setFocused] = useState(false);
  const [message, setMessage] = useState('');
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const inFlight = useRef(false);
  const key = useRef(worker.newRequestKey()); // one key for this form: a retry after a timeout is the same ticket
  const ph = usePhotos(setErr, () => onDraft(true));
  const problem = ticketProblem({ topic, subject, message });

  const pick = id => { setTopic(id); setErr(''); if (!touched) setSubject(suggestSubject(id, job?.serviceName, job?.bookingNumber)); };
  const send = async () => {
    setTried(true);
    if (problem || inFlight.current || ph.uploading) return;
    inFlight.current = true; setBusy(true); setErr('');
    try {
      const d = await worker.createTicket({ category: topic, subject: subject.trim(), message: message.trim(), bookingId: job?.bookingId, attachments: ph.photos }, key.current);
      onSent(d.ticket.id);
    } catch (e) {
      setErr(e?.message || 'Could not send your ticket. Please try again.');
    } finally { inFlight.current = false; setBusy(false); }
  };

  return (
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={s.pad}>
      {job ? <AppText style={[s.body, { marginBottom: 12 }]}>{`About your job${job.serviceName ? ` for ${job.serviceName}` : ''}${job.bookingNumber ? ` (${job.bookingNumber})` : ''}`}</AppText> : null}
      <AppText style={[s.h, { marginBottom: 10 }]}>What is it about?</AppText>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
        {TOPICS.map(t => <Chip key={t.id} label={t.label} on={topic === t.id} check={false} onPress={() => !busy && pick(t.id)} />)}
      </View>
      <Field
        label="Subject"
        required
        value={subject}
        onChangeText={v => { setSubject(v); setTouched(true); setErr(''); }}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        // a one-line field scrolls to its cursor (the end), so a long filled-in subject would show only its tail
        selection={focused ? undefined : START}
        maxLength={150}
        editable={!busy}
      />
      <Field label="What happened?" required value={message} onChangeText={v => { setMessage(v); onDraft(!!v.trim()); setErr(''); }} multiline numberOfLines={5} maxLength={2000} editable={!busy} style={{ minHeight: 120 }} />
      <PhotoBar ph={ph} disabled={busy} s={s} />
      {tried && problem ? <AppText style={s.err} accessibilityRole="alert">{problem}</AppText> : null}
      {err ? <AppText style={s.err} accessibilityRole="alert">{err}</AppText> : null}
      <Button title="Send ticket" loadingTitle="Sending..." onPress={send} loading={busy} disabled={busy || ph.uploading} />
    </ScrollView>
  );
}

// ------------------------------------------------------------------------------------------------- one ticket
function TicketView({ id, live, connected, sent, onAll, onDraft }) {
  const s = useStyles();
  const [t, setT] = useState(null);
  const [error, setError] = useState('');
  const [reply, setReply] = useState('');
  const [busy, setBusy] = useState(false);
  const [sendError, setSendError] = useState('');
  const inFlight = useRef(false);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  const ph = usePhotos(setSendError, () => onDraft(true));

  const load = useCallback(async () => {
    try { const d = await worker.getTicket(id); if (alive.current) { setT(d.ticket); setError(''); } } catch (e) { if (alive.current) setError(e?.message || 'Could not load this ticket.'); }
  }, [id]);
  useEffect(() => { load(); }, [load, connected]); // the connection coming back catches up on what was missed
  // support answers while the worker is looking: refresh quietly every few seconds while it is open (and nothing is being sent)
  const open = !!t && canReply(t);
  useEffect(() => {
    if (!open || busy || ph.uploading || connected) return undefined;
    const iv = setInterval(load, TICKET_POLL_MS);
    return () => clearInterval(iv);
  }, [open, busy, ph.uploading, connected, load]);
  // a live change to this ticket: the new message once, and the fresh status
  useEffect(() => { if (live) setT(cur => applyLive(cur, live)); }, [live]);

  const send = async () => {
    const p = replyProblem(reply, ph.photos.length);
    if (p) return setSendError(p);
    if (inFlight.current || ph.uploading) return undefined;
    inFlight.current = true; setBusy(true); setSendError('');
    try {
      const d = await worker.replyTicket(id, reply.trim(), ph.photos);
      if (alive.current) { setT(d.ticket); setReply(''); ph.clear(); onDraft(false); }
    } catch (e) {
      if (alive.current) setSendError(e?.message || 'Could not send. Try again.');
      if ((e?.data?.code ?? e?.data?.error?.code) === 'TICKET_CLOSED') load(); // closed meanwhile: show it closed
    } finally { inFlight.current = false; if (alive.current) setBusy(false); }
    return undefined;
  };

  if (!t) {
    return (
      <View style={s.pad}>
        {error ? <View style={s.card}><AppText style={s.err}>{error}</AppText><GhostButton title="Try again" onPress={load} /></View> : <ActivityIndicator color={s.colors.primary} style={{ marginTop: 24 }} />}
      </View>
    );
  }
  return (
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={s.pad}>
      {sent ? (
        <View accessibilityRole="alert" style={{ marginBottom: 12, padding: 12, borderRadius: radius.md, backgroundColor: s.colors.primaryLight }}>
          <AppText style={[s.body, { color: s.colors.text, fontWeight: fw.semibold }]}>Sent. The support team will reply here.</AppText>
        </View>
      ) : null}
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 }}>
        <AppText style={[s.h, { flex: 1, fontSize: fs.section }]}>{t.subject}</AppText>
        <StatusBadge status={t.status} />
      </View>
      <AppText style={[s.meta, { marginTop: 4, marginBottom: 4 }]}>{`${t.number} · ${topicLabel(t.category)}${t.bookingNumber ? ` · Job ${t.bookingNumber}` : ''}`}</AppText>
      {(t.messages || []).map(m => {
        const mine = m.by !== 'admin';
        return (
          <View key={m.id} style={[{ marginTop: 12, padding: 12, borderRadius: radius.md }, mine ? { backgroundColor: s.colors.cardBg, borderWidth: 1, borderColor: s.colors.cardBorder } : { backgroundColor: s.colors.primaryLight, borderLeftWidth: 3, borderLeftColor: s.colors.primary }]}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 6 }}>
              {!mine ? <MessageSquare color={s.colors.primary} size={14} /> : null}
              <AppText style={[s.meta, { fontWeight: fw.bold, color: mine ? s.colors.textSecondary : s.colors.primary }]}>{`${mine ? 'You' : 'Support'} · ${when(m.at)}`}</AppText>
            </View>
            {m.text ? <AppText style={[s.body, { color: s.colors.text }]}>{m.text}</AppText> : null}
            {m.attachments?.length ? (
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
                {m.attachments.map(u => <Image key={u} source={{ uri: photoUrl(u, API_ORIGIN) }} accessibilityLabel="Photo" style={{ width: 112, height: 112, borderRadius: radius.md, backgroundColor: s.colors.surfaceLight }} />)}
              </View>
            ) : null}
          </View>
        );
      })}
      {canReply(t) ? (
        <>
          <Field label="Your reply" value={reply} onChangeText={v => { setReply(v); onDraft(!!v.trim() || ph.photos.length > 0); setSendError(''); }} multiline numberOfLines={3} maxLength={2000} editable={!busy} />
          <PhotoBar ph={ph} disabled={busy} s={s} />
          {sendError ? <AppText style={s.err} accessibilityRole="alert">{sendError}</AppText> : null}
          <Button title="Send reply" loadingTitle="Sending..." onPress={send} loading={busy} disabled={busy || ph.uploading} />
        </>
      ) : <AppText style={[s.body, { textAlign: 'center', marginTop: 16 }]}>This ticket is closed. Raise a new one if you still need help.</AppText>}
      <TouchableOpacity onPress={onAll} accessibilityRole="button" style={[s.link, { marginTop: 8 }]}><AppText style={s.linkText}>All my tickets</AppText><ChevronRight color={s.colors.primary} size={16} /></TouchableOpacity>
    </ScrollView>
  );
}
