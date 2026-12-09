import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, ScrollView, StyleSheet, RefreshControl } from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Check, ChevronRight, MessageSquare } from 'lucide-react-native';
import { radius, shadow, useTheme, useThemedStyles } from '../theme';
import { listTaxiTopics, createTaxiTicket, listMyTaxiTickets, getTaxiTicket, replyTaxiTicket } from '../api/taxiSupport';
import { useAsync, dropCache } from '../hooks/useAsync';
import { Skeleton, EmptyState, ErrorState, useToast } from '../components/Kit';
import { ScreenHeader, GoldButton } from '../components/Common';
import Field from '../components/Field';
import Press from '../components/Pressable';
import { statusOf, canReply, ticketProblem, replyProblem } from '../utils/taxiSupport';

/**
 * Help with a ride, a parcel, an outstation trip or a rental: the Taxi team answers these (the Food tickets are a different list).
 *   TaxiTickets    my tickets
 *   TaxiNewTicket  raise one (from a ride it carries that ride)
 *   TaxiTicket     one ticket: the conversation, and a reply while it is open
 */
const when = d => {
  const t = d ? new Date(d) : null;
  return t && !isNaN(t) ? t.toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }) : '';
};
const toneColor = (tone, colors) => (tone === 'blue' ? colors.blueBright : tone === 'primary' ? colors.primary : colors.muted);

// ------------------------------------------------------------------------------------------------- my tickets
export function TaxiTicketsScreen() {
  const nav = useNavigation();
  const { colors } = useTheme();
  const s = useThemedStyles(makeStyles);
  const inset = useSafeAreaInsets().bottom;
  const req = useAsync('taxisupport:mine', listMyTaxiTickets);
  const list = req.data || [];
  useEffect(() => nav.addListener('focus', () => { dropCache('taxisupport:'); req.reload?.(); }), [nav]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <View style={s.page}>
      <ScreenHeader title="Rides & rental help" />
      <ScrollView
        contentContainerStyle={{ padding: 16, paddingBottom: 32 + inset, flexGrow: 1 }}
        refreshControl={<RefreshControl refreshing={req.loading && !!req.data} onRefresh={req.reload} tintColor={colors.primary} />}
      >
        {req.loading && !req.data ? (
          <View style={{ gap: 12 }}><Skeleton height={96} /><Skeleton height={96} /></View>
        ) : req.error && !req.data ? (
          <ErrorState title="Could not load your tickets" body={req.error} onAction={req.reload} />
        ) : list.length === 0 ? (
          <EmptyState title="No tickets yet" body="If something goes wrong with a ride, a parcel or a rental, tell us here and we will reply." actionLabel="Raise a ticket" onAction={() => nav.navigate('TaxiNewTicket')} />
        ) : (
          <>
            {list.map(t => {
              const st = statusOf(t.status);
              const last = (t.messages || []).slice(-1)[0];
              return (
                <Press key={t.id} onPress={() => nav.navigate('TaxiTicket', { code: t.ticketCode })} accessibilityRole="button" accessibilityLabel={`${t.title}, ${st.label}`} style={s.card}>
                  <View style={s.cardTop}>
                    <Text style={s.code}>{t.ticketCode}</Text>
                    <View style={[s.badge, { backgroundColor: toneColor(st.tone, colors) + '1F' }]}><Text style={[s.badgeText, { color: toneColor(st.tone, colors) }]}>{st.label}</Text></View>
                  </View>
                  <Text style={s.subject}>{t.title}</Text>
                  {last ? <Text style={s.body} numberOfLines={2}>{`${last.senderRole === 'user' ? 'You' : 'Support'}: ${last.message}`}</Text> : null}
                  <Text style={s.muted}>{when(t.lastMessageAt || t.createdAt)}</Text>
                </Press>
              );
            })}
            <Press onPress={() => nav.navigate('TaxiNewTicket')} accessibilityRole="button" style={s.again}>
              <Text style={s.againText}>Raise another ticket</Text>
              <ChevronRight size={16} color={colors.primary} />
            </Press>
          </>
        )}
      </ScrollView>
    </View>
  );
}

// ------------------------------------------------------------------------------------------------- a new ticket
export function TaxiNewTicketScreen() {
  const nav = useNavigation();
  const rideId = useRoute().params?.rideId;
  const rideTitle = useRoute().params?.rideTitle;
  const { colors } = useTheme();
  const s = useThemedStyles(makeStyles);
  const inset = useSafeAreaInsets().bottom;
  const { show } = useToast();
  const topics = useAsync('taxisupport:topics', listTaxiTopics);
  const [topicId, setTopicId] = useState('');
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const busyRef = useRef(false);
  const list = topics.data || [];
  const noTopics = !topics.loading && list.length === 0;
  const problem = ticketProblem({ topicId, title: noTopics || !topicId ? title : '', description: text });

  const submit = async () => {
    setTried(true);
    if (problem || busyRef.current) return;
    busyRef.current = true; setBusy(true); setErr('');
    try {
      const topic = list.find(t => t.id === topicId);
      const t = await createTaxiTicket({ titleId: topicId || undefined, title: topic ? undefined : title.trim(), description: text.trim(), rideId });
      dropCache('taxisupport:');
      show('Sent. We will reply here.', { tone: 'success' });
      nav.replace('TaxiTicket', { code: t.ticketCode });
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
        {rideId ? <Text style={s.rideNote}>{`About this ride${rideTitle ? `: ${rideTitle}` : ''}`}</Text> : null}
        <Text style={s.q}>What is it about?</Text>
        {topics.loading && !topics.data ? (
          <Skeleton height={44} />
        ) : (
          <View style={s.chips}>
            {list.map(t => (
              <Press key={t.id} onPress={() => setTopicId(topicId === t.id ? '' : t.id)} accessibilityRole="radio" accessibilityState={{ selected: topicId === t.id }} style={[s.chip, topicId === t.id && { backgroundColor: colors.primary, borderColor: colors.primary }]}>
                {topicId === t.id ? <Check size={14} color={colors.onPrimary} strokeWidth={3} /> : null}
                <Text style={[s.chipText, topicId === t.id && { color: colors.onPrimary }]}>{t.title}</Text>
              </Press>
            ))}
          </View>
        )}
        {noTopics || !topicId ? (
          <Field label={noTopics ? 'Short title' : 'Or write your own title'} value={title} onChangeText={v => { setTitle(v); setErr(''); }} maxLength={100} containerStyle={{ marginTop: 16 }} />
        ) : null}
        <Field label="What happened?" required value={text} onChangeText={v => { setText(v); setErr(''); }} multiline numberOfLines={5} maxLength={1000} containerStyle={{ marginTop: 16 }} />
        {tried && problem ? <Text style={s.err} accessibilityRole="alert">{problem}</Text> : null}
        {err ? <Text style={[s.err, { marginTop: 12 }]} accessibilityRole="alert">{err}</Text> : null}
        <GoldButton title={busy ? 'Sending...' : 'Send ticket'} onPress={submit} disabled={busy} style={{ marginTop: 20 }} />
      </ScrollView>
    </View>
  );
}

// ------------------------------------------------------------------------------------------------- one ticket
export function TaxiTicketScreen() {
  const nav = useNavigation();
  const code = useRoute().params?.code;
  const { colors } = useTheme();
  const s = useThemedStyles(makeStyles);
  const inset = useSafeAreaInsets().bottom;
  const [t, setT] = useState(null);
  const [error, setError] = useState('');
  const [reply, setReply] = useState('');
  const [busy, setBusy] = useState(false);
  const [sendError, setSendError] = useState('');
  const busyRef = useRef(false);

  const load = useCallback(async () => {
    try { setT(await getTaxiTicket(code)); setError(''); } catch (e) { setError(e?.message || 'Could not load this ticket.'); }
  }, [code]);
  useEffect(() => { load(); }, [load]);
  // The team answers while the customer is away: look again every 20 seconds while it is open.
  useEffect(() => {
    if (!t || !canReply(t) || busy) return undefined;
    const id = setInterval(load, 20_000);
    return () => clearInterval(id);
  }, [t, busy, load]);

  // Back to the list that is already below this screen (a second copy would make Back cycle between the two).
  const toList = () => {
    const routes = nav.getState().routes;
    const i = routes.findIndex(x => x.name === 'TaxiTickets');
    if (i >= 0 && i < routes.length - 1) nav.pop(routes.length - 1 - i);
    else nav.navigate('TaxiTickets');
  };

  const send = async () => {
    const p = replyProblem(reply);
    if (p) { setSendError(p); return; }
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true); setSendError('');
    try { setT(await replyTaxiTicket(code, reply.trim())); setReply(''); dropCache('taxisupport:'); } catch (e) { setSendError(e?.message || 'Could not send. Try again.'); } finally { busyRef.current = false; setBusy(false); }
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
      <ScreenHeader title={t.ticketCode || 'Ticket'} />
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 16, paddingBottom: 32 + inset }}>
        <View style={s.cardTop}>
          <Text style={s.subject}>{t.title}</Text>
          <View style={[s.badge, { backgroundColor: toneColor(st.tone, colors) + '1F' }]}><Text style={[s.badgeText, { color: toneColor(st.tone, colors) }]}>{st.label}</Text></View>
        </View>
        {(t.messages || []).map(m => {
          const mine = m.senderRole === 'user';
          return (
            <View key={m.id} style={[s.msg, mine ? s.mine : { borderLeftWidth: 3, borderLeftColor: colors.primary, backgroundColor: colors.primaryLight }]}>
              <View style={s.replyHead}>
                {!mine ? <MessageSquare size={14} color={colors.primary} /> : null}
                <Text style={[s.replyTitle, { color: mine ? colors.textSecondary : colors.primary }]}>{`${mine ? 'You' : 'Support'} · ${when(m.createdAt)}`}</Text>
              </View>
              <Text style={s.body}>{m.message}</Text>
            </View>
          );
        })}
        {canReply(t) ? (
          <>
            <Field label="Your reply" value={reply} onChangeText={v => { setReply(v); setSendError(''); }} multiline numberOfLines={3} maxLength={1000} editable={!busy} containerStyle={{ marginTop: 16 }} />
            {sendError ? <Text style={s.err} accessibilityRole="alert">{sendError}</Text> : null}
            <GoldButton title={busy ? 'Sending...' : 'Send reply'} onPress={send} disabled={busy} style={{ marginTop: 12 }} />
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
    chip: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, paddingHorizontal: 14, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface },
    chipText: { fontSize: 13, fontWeight: '600', color: colors.text },
    muted: { fontSize: 12, color: colors.textSecondary },
    err: { fontSize: 12, color: colors.danger, marginTop: 8 },
    card: { backgroundColor: colors.surface, borderRadius: radius.lg, padding: 16, marginBottom: 12, borderWidth: 1, borderColor: colors.borderLight, ...shadow },
    cardTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 8 },
    code: { fontSize: 12, fontWeight: '700', color: colors.muted, letterSpacing: 0.5 },
    badge: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: radius.pill },
    badgeText: { fontSize: 12, fontWeight: '700' },
    subject: { flex: 1, fontSize: 15, fontWeight: '700', color: colors.text, marginBottom: 4 },
    body: { fontSize: 13, lineHeight: 19, color: colors.textSecondary, marginBottom: 4 },
    msg: { marginTop: 12, padding: 12, borderRadius: radius.md },
    mine: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.borderLight },
    replyHead: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 6 },
    replyTitle: { fontSize: 12, fontWeight: '700' },
    again: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4, minHeight: 48, padding: 14 },
    againText: { fontSize: 14, fontWeight: '700', color: colors.primary },
  });
