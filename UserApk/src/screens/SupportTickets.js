import React, { useState } from 'react';
import { View, Text, ScrollView, StyleSheet, RefreshControl } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Check, ChevronRight, MessageSquare } from 'lucide-react-native';
import { radius, shadow, useTheme, useThemedStyles } from '../theme';
import { createTicket, listMyTickets, listOrders } from '../api/commerce';
import { useAsync, dropCache } from '../hooks/useAsync';
import { Skeleton, EmptyState, ErrorState, useToast } from '../components/Kit';
import { ScreenHeader, GoldButton } from '../components/Common';
import Field from '../components/Field';
import Press from '../components/Pressable';

// what the customer can pick; the server keeps these as the ticket's category and issue type
const TYPES = [
  { id: 'order', label: 'An order', issues: ['Wrong or missing items', 'Food quality', 'Late delivery', 'Payment or refund', 'Delivery partner', 'Something else'] },
  { id: 'other', label: 'Something else', issues: ['App problem', 'Account or login', 'Offers and coupons', 'Payments and wallet', 'Feedback', 'Something else'] },
];
const STATUS = {
  open: { label: 'Open', tone: 'blue' },
  'in-progress': { label: 'We are on it', tone: 'primary' },
  resolved: { label: 'Resolved', tone: 'green' },
  closed: { label: 'Closed', tone: 'muted' },
};

function Chip({ label, on, onPress, s, colors }) {
  return (
    <Press
      onPress={onPress}
      accessibilityRole="radio"
      accessibilityState={{ selected: on }}
      style={[s.chip, on && { backgroundColor: colors.primary, borderColor: colors.primary }]}
    >
      {on ? <Check size={14} color={colors.onPrimary} strokeWidth={3} /> : null}
      <Text style={[s.chipText, on && { color: colors.onPrimary }]}>{label}</Text>
    </Press>
  );
}

/** Raise a ticket: what it is about, the order (for an order issue), what went wrong. */
export function NewTicketScreen() {
  const nav = useNavigation();
  const { colors } = useTheme();
  const s = useThemedStyles(makeStyles);
  const inset = useSafeAreaInsets().bottom;
  const { show } = useToast();
  const [type, setType] = useState('order');
  const [orderId, setOrderId] = useState('');
  const [issue, setIssue] = useState('');
  const [text, setText] = useState('');
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const orders = useAsync('support:orders', () => listOrders('food'), { enabled: type === 'order' });
  const kind = TYPES.find(t => t.id === type);
  const recent = (orders.data || []).slice(0, 8);

  const problems = {
    order: type === 'order' && !orderId ? 'Choose the order this is about' : '',
    issue: !issue ? 'Choose what went wrong' : '',
    text: text.trim().length < 10 ? 'Tell us a little more (at least 10 letters)' : '',
  };
  const bad = problems.order || problems.issue || problems.text;

  const submit = async () => {
    setTried(true);
    if (bad || busy) return; // a second tap while sending does nothing
    setBusy(true);
    setErr('');
    try {
      await createTicket({ type, orderId: type === 'order' ? orderId : undefined, issueType: issue, description: text.trim() });
      dropCache('support:');
      show('Ticket sent. We will reply here.', { tone: 'success' });
      nav.replace('MyTickets');
    } catch (e) {
      setErr(e?.message || 'Could not send your ticket. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={s.page}>
      <ScreenHeader title="Raise a ticket" />
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 16, paddingBottom: 32 + inset }}>
        <Text style={s.q}>What is this about?</Text>
        <View style={s.chips}>
          {TYPES.map(t => (
            <Chip
              key={t.id}
              label={t.label}
              on={type === t.id}
              s={s}
              colors={colors}
              onPress={() => {
                setType(t.id);
                setIssue('');
              }}
            />
          ))}
        </View>

        {type === 'order' ? (
          <>
            <Text style={[s.q, { marginTop: 22 }]}>Which order?</Text>
            {orders.loading && !orders.data ? (
              <Skeleton height={56} />
            ) : orders.error && !orders.data ? (
              <ErrorState compact title="Could not load your orders" body={orders.error} onAction={orders.reload} />
            ) : recent.length === 0 ? (
              <Text style={s.muted}>You have no food orders yet. Pick "Something else" instead.</Text>
            ) : (
              recent.map(o => (
                <Press
                  key={o.id}
                  onPress={() => setOrderId(o.id)}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: orderId === o.id }}
                  style={[s.orderRow, orderId === o.id && { borderColor: colors.primary, backgroundColor: colors.primaryLight }]}
                >
                  <View style={{ flex: 1 }}>
                    <Text style={s.orderTitle} numberOfLines={1}>{o.title}</Text>
                    <Text style={s.muted}>{o.code ? `#${o.code}` : 'Order'}</Text>
                  </View>
                  {orderId === o.id ? <Check size={18} color={colors.primary} strokeWidth={3} /> : null}
                </Press>
              ))
            )}
            {tried && problems.order ? <Text style={s.err}>{problems.order}</Text> : null}
          </>
        ) : null}

        <Text style={[s.q, { marginTop: 22 }]}>What went wrong?</Text>
        <View style={s.chips}>
          {kind.issues.map(i => (
            <Chip key={i} label={i} on={issue === i} s={s} colors={colors} onPress={() => setIssue(i)} />
          ))}
        </View>
        {tried && problems.issue ? <Text style={s.err}>{problems.issue}</Text> : null}

        <Field
          label="Describe the problem"
          required
          value={text}
          onChangeText={t => {
            setText(t);
            setErr('');
          }}
          multiline
          numberOfLines={5}
          maxLength={1000}
          error={tried ? problems.text : ''}
          containerStyle={{ marginTop: 22 }}
        />
        {!!err && <Text style={[s.err, { marginTop: 12 }]} accessibilityRole="alert">{err}</Text>}
        <GoldButton title={busy ? 'Sending...' : 'Send ticket'} onPress={submit} disabled={busy} style={{ marginTop: 22 }} />
      </ScrollView>
    </View>
  );
}

const when = d => {
  const t = d ? new Date(d) : null;
  return t && !isNaN(t) ? t.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
};

function TicketCard({ t, s, colors }) {
  const st = STATUS[t.status] || { label: t.status, tone: 'muted' };
  const tone = st.tone === 'green' ? colors.green : st.tone === 'blue' ? colors.blueBright : st.tone === 'primary' ? colors.primary : colors.muted;
  return (
    <View style={s.card}>
      <View style={s.cardTop}>
        <Text style={s.ticketId}>{t.ticketId}</Text>
        <View style={[s.badge, { backgroundColor: tone + '1F' }]}>
          <Text style={[s.badgeText, { color: tone }]}>{st.label}</Text>
        </View>
      </View>
      <Text style={s.subject}>{t.subject}</Text>
      <Text style={s.body} numberOfLines={4}>{t.description}</Text>
      <Text style={s.muted}>
        {when(t.createdAt)}
        {t.orderRef ? `  ·  Order #${t.orderRef}` : ''}
      </Text>
      {t.adminResponse ? (
        <View style={[s.reply, { borderColor: colors.primary }]}>
          <View style={s.replyHead}>
            <MessageSquare size={14} color={colors.primary} />
            <Text style={[s.replyTitle, { color: colors.primary }]}>Reply from support</Text>
          </View>
          <Text style={s.body}>{t.adminResponse}</Text>
        </View>
      ) : (
        <Text style={[s.muted, { marginTop: 10 }]}>Waiting for a reply. We usually answer within a day.</Text>
      )}
    </View>
  );
}

/** The customer's own tickets, newest first, with the support team's reply under each. */
export function MyTicketsScreen() {
  const nav = useNavigation();
  const { colors } = useTheme();
  const s = useThemedStyles(makeStyles);
  const inset = useSafeAreaInsets().bottom;
  const req = useAsync('support:mine', listMyTickets);
  const list = req.data || [];
  return (
    <View style={s.page}>
      <ScreenHeader title="My tickets" />
      <ScrollView
        contentContainerStyle={{ padding: 16, paddingBottom: 32 + inset, flexGrow: 1 }}
        refreshControl={<RefreshControl refreshing={req.loading && !!req.data} onRefresh={req.reload} tintColor={colors.primary} />}
      >
        {req.loading && !req.data ? (
          <View style={{ gap: 12 }}>
            <Skeleton height={130} />
            <Skeleton height={130} />
          </View>
        ) : req.error && !req.data ? (
          <ErrorState title="Could not load your tickets" body={req.error} onAction={req.reload} />
        ) : list.length === 0 ? (
          <EmptyState
            title="No tickets yet"
            body="If something goes wrong with an order or the app, raise a ticket and we will reply here."
            actionLabel="Raise a ticket"
            onAction={() => nav.navigate('NewTicket')}
          />
        ) : (
          <>
            {list.map(t => (
              <TicketCard key={t.id} t={t} s={s} colors={colors} />
            ))}
            <Press onPress={() => nav.navigate('NewTicket')} accessibilityRole="button" style={s.again}>
              <Text style={s.againText}>Raise another ticket</Text>
              <ChevronRight size={16} color={colors.primary} />
            </Press>
          </>
        )}
      </ScrollView>
    </View>
  );
}

const makeStyles = colors =>
  StyleSheet.create({
    page: { flex: 1, backgroundColor: colors.bg },
    q: { fontSize: 15, fontWeight: '700', color: colors.text, marginBottom: 10 },
    chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    chip: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 14, paddingVertical: 10, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface },
    chipText: { fontSize: 13, fontWeight: '600', color: colors.text },
    orderRow: { flexDirection: 'row', alignItems: 'center', padding: 14, marginBottom: 8, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface },
    orderTitle: { fontSize: 14, fontWeight: '700', color: colors.text, marginBottom: 2 },
    muted: { fontSize: 12, color: colors.textSecondary },
    err: { fontSize: 12, color: colors.danger, marginTop: 8 },
    card: { backgroundColor: colors.surface, borderRadius: radius.lg, padding: 16, marginBottom: 12, borderWidth: 1, borderColor: colors.borderLight, ...shadow },
    cardTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 },
    ticketId: { fontSize: 12, fontWeight: '700', color: colors.muted, letterSpacing: 0.5 },
    badge: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: radius.pill },
    badgeText: { fontSize: 12, fontWeight: '700' },
    subject: { fontSize: 15, fontWeight: '700', color: colors.text, marginBottom: 4 },
    body: { fontSize: 13, lineHeight: 19, color: colors.textSecondary, marginBottom: 6 },
    reply: { marginTop: 12, padding: 12, borderLeftWidth: 3, borderRadius: radius.md, backgroundColor: colors.primaryLight },
    replyHead: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 6 },
    replyTitle: { fontSize: 12, fontWeight: '700' },
    again: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4, padding: 14 },
    againText: { fontSize: 14, fontWeight: '700', color: colors.primary },
  });
