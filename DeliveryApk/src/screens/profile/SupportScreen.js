import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ChevronRight, Headset, MessageSquare, Phone, Plus, Siren } from 'lucide-react-native';
import { radius, shadows, space, useTheme } from '../../theme';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import { createTicket, fetchEmergency, fetchTicket, fetchTickets } from '../../api/rider';
import { dateTimeLabel } from '../../utils/format';
import { callNumber } from '../../utils/nav';
import AppText from '../../components/AppText';
import Badge from '../../components/Badge';
import Button from '../../components/Button';
import Card from '../../components/Card';
import Field from '../../components/Field';
import Pressable from '../../components/Pressable';
import Screen from '../../components/Screen';
import Segmented from '../../components/Segmented';
import Sheet from '../../components/Sheet';
import { EmptyState, ErrorState, Skeleton } from '../../components/States';
import { Choice, Note, SectionTitle, VerticalBadge, eachVertical, errMsg, isOffline, useBusy, verticalLabel } from './profileKit';

/**
 * Tickets of both businesses, merged. Create: POST /delivery/support-tickets { category, subject, description, orderRef }
 * (subject >= 3 chars, description >= 10). The server keeps one admin reply per ticket (`adminResponse`), not a chat thread.
 */
const CATEGORIES = [
  { key: 'order', label: 'Order issue' }, { key: 'payment', label: 'Payment or earnings' }, { key: 'account', label: 'Account' },
  { key: 'app', label: 'App problem' }, { key: 'safety', label: 'Safety' }, { key: 'other', label: 'Other' },
];
const EMERGENCY = [
  { key: 'medicalEmergency', label: 'Medical emergency' }, { key: 'accidentHelpline', label: 'Accident helpline' },
  { key: 'contactPolice', label: 'Police' }, { key: 'insurance', label: 'Insurance' },
];
const STATUS = {
  open: { label: 'Open', tone: 'warning' }, 'in-progress': { label: 'In progress', tone: 'info' },
  resolved: { label: 'Resolved', tone: 'success' }, closed: { label: 'Closed', tone: 'neutral' },
};
const accentOf = (colors, status) => ({ open: colors.warning, 'in-progress': colors.info, resolved: colors.success }[status] || colors.textMuted);
const ticketCard = colors => ({ backgroundColor: colors.cardBg, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.cardBorder, marginBottom: space.md, overflow: 'hidden', ...shadows.card });
const isOpen = s => s === 'open' || s === 'in-progress';

/** Same card as a ticket, so nothing jumps when the real list arrives. */
function TicketSkeleton() {
  const { colors } = useTheme();
  return (
    <View style={[ticketCard(colors), { flexDirection: 'row', padding: space.md }]}>
      <Skeleton width={44} height={44} r={14} style={{ marginRight: space.md }} />
      <View style={{ flex: 1 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
          <Skeleton height={11} width={90} r={6} />
          <View style={{ flex: 1 }} />
          <Skeleton height={20} width={62} r={radius.pill} />
        </View>
        <Skeleton height={15} width="70%" r={6} style={{ marginTop: space.sm + 2 }} />
        <Skeleton height={12} width="95%" r={6} style={{ marginTop: space.sm }} />
        <Skeleton height={11} width={110} r={6} style={{ marginTop: space.sm + 2 }} />
      </View>
    </View>
  );
}

export default function SupportScreen({ navigation, route }) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const { toast } = useToast();
  const { verticals, profile } = useAuth();
  const params = (route && route.params) || {};
  const [tickets, setTickets] = useState([]);
  const [emergency, setEmergency] = useState(null);
  const [state, setState] = useState('loading'); // loading | ready | error
  const [error, setError] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const [filter, setFilter] = useState('all');
  const [detail, setDetail] = useState(null); // { ticket, vertical, loading }
  const [form, setForm] = useState(null); // null = closed
  const [errors, setErrors] = useState({});
  const [busy, run] = useBusy();
  const live = useRef(true);
  const opened = useRef(false);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);

  const load = useCallback(async () => {
    const rs = await eachVertical(verticals, v => fetchTickets(v, { page: 1, limit: 50 }));
    if (!live.current) return;
    if (verticals.length && rs.every(r => !r.ok)) { setError(rs[0].error); setState('error'); return; }
    const merged = [];
    rs.forEach(r => { if (r.ok) (r.value?.tickets || []).forEach(t => merged.push({ ...t, vertical: r.v })); });
    merged.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    setTickets(merged); setState('ready');
    // The emergency numbers are one setting for the platform; the first business that answers is enough.
    for (const v of verticals) {
      try { const e = await fetchEmergency(v); if (live.current) setEmergency(e || {}); break; } catch { /* try the other */ }
    }
  }, [verticals.join()]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { load(); }, [load]);

  const openForm = useCallback((prefill = {}) => {
    const v = prefill.vertical && verticals.includes(prefill.vertical) ? prefill.vertical : verticals[0];
    setErrors({});
    setForm({ vertical: v, category: prefill.orderId ? 'order' : 'other', subject: '', description: '', orderRef: prefill.orderId ? String(prefill.orderId) : '' });
  }, [verticals]);

  useEffect(() => {
    if (!opened.current && params.orderId && verticals.length) { opened.current = true; openForm({ orderId: params.orderId, vertical: params.vertical }); }
  }, [params.orderId, params.vertical, verticals.length, openForm]);

  const onRefresh = async () => { setRefreshing(true); await load(); if (live.current) setRefreshing(false); };

  const openDetail = async t => {
    setDetail({ ticket: t, vertical: t.vertical, loading: true });
    try {
      const r = await fetchTicket(t.vertical, t._id || t.id);
      if (live.current && r?.ticket) setDetail(d => (d && d.ticket && (d.ticket._id || d.ticket.id) === (t._id || t.id) ? { ticket: { ...r.ticket, vertical: t.vertical }, vertical: t.vertical, loading: false } : d));
    } catch (e) {
      if (live.current) setDetail(d => (d ? { ...d, loading: false } : d));
    }
  };

  const submit = () => {
    const subject = form.subject.trim(); const description = form.description.trim();
    const e = {
      subject: subject.length < 3 ? 'Write a short subject (at least 3 letters)' : '',
      description: description.length < 10 ? 'Describe the problem in a few words (at least 10 letters)' : '',
    };
    setErrors(e);
    if (e.subject || e.description) return;
    run(async () => {
      try {
        const cat = CATEGORIES.find(c => c.key === form.category);
        const r = await createTicket(form.vertical, { category: form.category, issueType: cat ? cat.label : '', subject, description, orderRef: form.orderRef.trim() });
        toast({ type: 'success', title: r?.duplicate ? 'Already raised' : 'Ticket raised', message: 'Our team will reply here.' });
        setForm(null);
        await load();
      } catch (err) {
        toast({ type: 'error', title: 'Could not raise the ticket', message: errMsg(err) });
      }
    });
  };

  const shown = tickets.filter(t => (filter === 'all' ? true : filter === 'open' ? isOpen(t.status) : !isOpen(t.status)));
  const numbers = EMERGENCY.filter(e => emergency && String(emergency[e.key] || '').trim());

  return (
    <Screen
      title="Support" onBack={() => navigation.goBack()} refreshing={refreshing} onRefresh={onRefresh}
      contentStyle={{ paddingBottom: 110 }}
      overlay={state === 'error' ? null : (
        <Pressable
          onPress={() => openForm({})} disabled={!verticals.length} accessibilityLabel="Raise a ticket" accessibilityRole="button"
          style={{ position: 'absolute', right: space.xl, bottom: insets.bottom + space.xl, width: 60, height: 60, borderRadius: 30, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center', opacity: verticals.length ? 1 : 0.5, ...shadows.float }}
        >
          <Plus size={28} color={colors.white} strokeWidth={2.4} />
        </Pressable>
      )}
    >
      {numbers.length ? (
        <View style={{ backgroundColor: colors.dangerLight, borderRadius: radius.lg, padding: space.md, marginBottom: space.lg }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: space.sm, marginLeft: space.xs }}>
            <Siren size={18} color={colors.danger} />
            <AppText variant="bodyStrong" color="danger" style={{ marginLeft: space.sm }}>In an emergency, call</AppText>
          </View>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginHorizontal: -space.xs }}>
            {numbers.map(n => (
              <View key={n.key} style={{ width: '50%', padding: space.xs }}>
                <Pressable onPress={() => callNumber(emergency[n.key])} accessibilityLabel={`Call ${n.label}`} style={{ flexDirection: 'row', alignItems: 'center', backgroundColor: colors.cardBg, borderRadius: radius.md, padding: space.sm + 2, minHeight: 56 }}>
                  <View style={{ width: 34, height: 34, borderRadius: 17, backgroundColor: colors.danger, alignItems: 'center', justifyContent: 'center', marginRight: space.sm }}>
                    <Phone size={16} color={colors.white} />
                  </View>
                  <View style={{ flex: 1 }}>
                    <AppText variant="smallStrong" numberOfLines={1}>{n.label}</AppText>
                    <AppText variant="caption" color="textSecondary" numberOfLines={1}>{emergency[n.key]}</AppText>
                  </View>
                </Pressable>
              </View>
            ))}
          </View>
        </View>
      ) : null}

      <Segmented
        value={filter} onChange={setFilter}
        options={[{ key: 'all', label: `All (${tickets.length})` }, { key: 'open', label: `Open (${tickets.filter(t => isOpen(t.status)).length})` }, { key: 'done', label: `Resolved (${tickets.filter(t => !isOpen(t.status)).length})` }]}
      />
      <SectionTitle>Your tickets</SectionTitle>

      {state === 'loading' ? (
        <View>{[0, 1, 2].map(i => <TicketSkeleton key={i} />)}</View>
      ) : state === 'error' ? (
        <ErrorState offline={isOffline(error)} message={errMsg(error)} onRetry={() => { setState('loading'); load(); }} />
      ) : !shown.length ? (
        <EmptyState icon={Headset} title={tickets.length ? 'No tickets here' : 'No tickets yet'} message={tickets.length ? 'Try another filter.' : 'Having a problem with an order, a payment or the app? Raise a ticket and we will reply here.'} />
      ) : shown.map(t => {
        const s = STATUS[t.status] || { label: t.status || 'Open', tone: 'neutral' };
        return (
          <Pressable key={`${t.vertical}:${t._id || t.id}`} onPress={() => openDetail(t)} accessibilityLabel={`Ticket ${t.subject}`} pressedOpacity={0.85}>
            <View style={[ticketCard(colors), { flexDirection: 'row', padding: space.md }]}>
              <View style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: 4, backgroundColor: accentOf(colors, t.status) }} />
              <View style={{ width: 44, height: 44, borderRadius: 14, backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center', marginRight: space.md }}>
                <Headset size={21} color={colors.primary} />
              </View>
              <View style={{ flex: 1 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                  <AppText variant="caption" color="textMuted" numberOfLines={1} style={{ flex: 1 }}>{t.ticketId}</AppText>
                  <Badge label={s.label} tone={s.tone} />
                </View>
                <AppText variant="bodyStrong" numberOfLines={1} style={{ marginTop: space.xs + 2 }}>{t.subject}</AppText>
                <AppText variant="small" color="textSecondary" numberOfLines={2} style={{ marginTop: 2 }}>{t.description}</AppText>
                <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: space.sm + 2 }}>
                  <VerticalBadge v={t.vertical} />
                  <AppText variant="caption" color="textMuted" style={{ flex: 1, marginLeft: space.sm }} numberOfLines={1}>{dateTimeLabel(t.createdAt)}</AppText>
                  {t.adminResponse ? <View style={{ flexDirection: 'row', alignItems: 'center', marginRight: space.xs }}><MessageSquare size={14} color={colors.success} /><AppText variant="smallStrong" color="success" style={{ marginLeft: space.xs }}>Reply</AppText></View> : null}
                  <ChevronRight size={16} color={colors.textMuted} />
                </View>
              </View>
            </View>
          </Pressable>
        );
      })}

      <Sheet visible={Boolean(detail)} onClose={() => setDetail(null)} title={detail?.ticket?.subject || 'Ticket'} subtitle={detail?.ticket?.ticketId}>
        {detail ? (
          <View style={{ paddingBottom: space.lg }}>
            <View style={{ flexDirection: 'row', marginBottom: space.md }}>
              <VerticalBadge v={detail.vertical} />
              <Badge label={(STATUS[detail.ticket.status] || { label: detail.ticket.status || 'Open' }).label} tone={(STATUS[detail.ticket.status] || { tone: 'neutral' }).tone} style={{ marginLeft: space.sm }} />
            </View>
            {detail.ticket.orderRef ? <AppText variant="smallStrong" color="textSecondary" style={{ marginBottom: space.sm }}>Order {detail.ticket.orderRef}</AppText> : null}
            <Card flat style={{ marginBottom: space.md }}>
              <AppText variant="caption" color="textMuted">YOU WROTE  |  {dateTimeLabel(detail.ticket.createdAt)}</AppText>
              <AppText style={{ marginTop: space.xs }}>{detail.ticket.description}</AppText>
            </Card>
            {detail.loading ? <Skeleton height={64} r={radius.lg} /> : detail.ticket.adminResponse ? (
              <Card flat tone="success">
                <AppText variant="caption" color="success">SUPPORT REPLY{detail.ticket.respondedAt ? `  |  ${dateTimeLabel(detail.ticket.respondedAt)}` : ''}</AppText>
                <AppText style={{ marginTop: space.xs }}>{detail.ticket.adminResponse}</AppText>
              </Card>
            ) : (
              <Note>No reply yet. We usually answer here, so check back soon.</Note>
            )}
          </View>
        ) : null}
      </Sheet>

      <Sheet visible={Boolean(form)} onClose={() => setForm(null)} locked={busy} title="Raise a ticket" subtitle="Tell us what went wrong">
        {form ? (
          <View style={{ paddingBottom: space.lg }}>
            {verticals.length > 1 ? (
              <View style={{ marginBottom: space.md }}>
                <AppText variant="smallStrong" color="textSecondary" style={{ marginBottom: space.sm }}>About which business?</AppText>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
                  {verticals.map(v => <Choice key={v} label={verticalLabel(v)} on={form.vertical === v} onPress={() => setForm(f => ({ ...f, vertical: v }))} />)}
                </View>
              </View>
            ) : null}
            <AppText variant="smallStrong" color="textSecondary" style={{ marginBottom: space.sm }}>Topic</AppText>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginBottom: space.sm }}>
              {CATEGORIES.map(c => <Choice key={c.key} label={c.label} on={form.category === c.key} onPress={() => setForm(f => ({ ...f, category: c.key }))} />)}
            </View>
            {form.category === 'order' || form.orderRef ? (
              <Field label="Order number (optional)" value={form.orderRef} onChangeText={t => setForm(f => ({ ...f, orderRef: t }))} maxLength={60} autoCapitalize="characters" editable={!busy} />
            ) : null}
            <Field label="Subject" value={form.subject} onChangeText={t => { setForm(f => ({ ...f, subject: t })); setErrors(e => ({ ...e, subject: '' })); }} error={errors.subject} maxLength={200} editable={!busy} />
            <Field label="What happened?" value={form.description} onChangeText={t => { setForm(f => ({ ...f, description: t })); setErrors(e => ({ ...e, description: '' })); }} error={errors.description} multiline maxLength={4000} editable={!busy} />
            {profile?.phone ? <AppText variant="small" color="textMuted" style={{ marginBottom: space.md }}>We will reply in the app. Your number on file is +91 {profile.phone}.</AppText> : null}
            <Button title="Send ticket" loadingTitle="Sending…" loading={busy} onPress={submit} />
          </View>
        ) : null}
      </Sheet>
    </Screen>
  );
}
