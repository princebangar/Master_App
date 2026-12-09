import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { Bell, BellOff, CheckCheck, Headset, Megaphone, Package, Trash2, Wallet } from 'lucide-react-native';
import { radius, shadows, space, useTheme } from '../../theme';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import { clearInbox, fetchInbox, readAllInbox, readInbox } from '../../api/rider';
import AppText from '../../components/AppText';
import Button from '../../components/Button';
import Pressable from '../../components/Pressable';
import Screen from '../../components/Screen';
import Sheet from '../../components/Sheet';
import { EmptyState, ErrorState, Skeleton } from '../../components/States';
import { Note, VerticalBadge, eachVertical, errMsg, isOffline, useBusy, verticalLabel } from './profileKit';

/**
 * Inbox of both businesses merged, newest first, grouped by day. Item: { _id, title, message, link, category, isRead, createdAt }.
 * Tap = mark read (PATCH /notifications/:id/read) and open where it belongs: orders -> Home, payments -> Wallet, support -> Support.
 * "Mark all read" = PATCH .../inbox/read-all, "Clear all" = DELETE .../inbox/all (dismisses every row for this rider).
 */
const KINDS = {
  order: { tone: 'primary', icon: Package, label: 'Order', open: nav => nav.navigate('Tabs', { screen: 'Home' }) },
  payment: { tone: 'success', icon: Wallet, label: 'Payment', open: nav => nav.navigate('Tabs', { screen: 'Wallet' }) },
  wallet: { tone: 'success', icon: Wallet, label: 'Wallet', open: nav => nav.navigate('Tabs', { screen: 'Wallet' }) },
  payout: { tone: 'success', icon: Wallet, label: 'Payout', open: nav => nav.navigate('Tabs', { screen: 'Wallet' }) },
  withdrawal: { tone: 'success', icon: Wallet, label: 'Withdrawal', open: nav => nav.navigate('Tabs', { screen: 'Wallet' }) },
  support: { tone: 'info', icon: Headset, label: 'Support', open: nav => nav.navigate('Support') },
  complaint: { tone: 'info', icon: Headset, label: 'Support', open: nav => nav.navigate('Support') },
  general: { tone: 'warning', icon: Megaphone, label: 'Notice', open: null },
};
const kindOf = n => KINDS[String(n.category || 'general').toLowerCase()] || KINDS.general;

const startOfDay = d => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x.getTime(); };
const dayLabel = at => {
  const diff = Math.round((startOfDay(Date.now()) - startOfDay(at)) / 86400000);
  return diff <= 0 ? 'Today' : diff === 1 ? 'Yesterday' : 'Earlier';
};
const ago = at => {
  const m = Math.max(0, Math.round((Date.now() - new Date(at).getTime()) / 60000));
  if (m < 1) return 'Just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = new Date(at);
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) + ', ' + d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true });
};

const TONES = c => ({ primary: [c.primaryLight, c.primary], success: [c.successLight, c.success], info: [c.infoLight, c.info], warning: [c.warningLight, c.warning] });

const cardStyle = colors => ({ backgroundColor: colors.cardBg, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.cardBorder, marginBottom: space.sm, overflow: 'hidden', ...shadows.card });

function Row({ n, many, onPress }) {
  const { colors } = useTheme();
  const k = kindOf(n);
  const Icon = k.icon;
  const [tint, fg] = TONES(colors)[k.tone] || TONES(colors).primary;
  return (
    <Pressable onPress={() => onPress(n)} accessibilityLabel={`${n.isRead ? '' : 'Unread. '}${n.title}`} pressedOpacity={0.85}>
      <View style={[cardStyle(colors), { flexDirection: 'row', alignItems: 'flex-start', padding: space.md }]}>
        {!n.isRead ? <View style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: 4, backgroundColor: colors.primary }} /> : null}
        <View style={{ width: 44, height: 44, borderRadius: 14, backgroundColor: tint, alignItems: 'center', justifyContent: 'center', marginRight: space.md }}>
          <Icon size={21} color={fg} />
        </View>
        <View style={{ flex: 1 }}>
          <View style={{ flexDirection: 'row', alignItems: 'flex-start' }}>
            <AppText variant="bodyStrong" color={n.isRead ? 'textSecondary' : 'text'} style={{ flex: 1 }} numberOfLines={2}>{n.title}</AppText>
            <AppText variant="caption" color={n.isRead ? 'textMuted' : 'primary'} style={{ marginLeft: space.sm, marginTop: 2 }}>{ago(n.createdAt)}</AppText>
          </View>
          {n.message ? <AppText variant="small" color="textSecondary" style={{ marginTop: space.xxs }} numberOfLines={3}>{n.message}</AppText> : null}
          <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: space.sm }}>
            <View style={{ backgroundColor: tint, borderRadius: radius.pill, paddingHorizontal: space.sm, paddingVertical: 2 }}>
              <AppText variant="caption" style={{ color: fg }}>{k.label}</AppText>
            </View>
            {many ? <View style={{ marginLeft: space.sm }}><VerticalBadge v={n.vertical} /></View> : null}
            <View style={{ flex: 1 }} />
            {!n.isRead ? <View style={{ width: 9, height: 9, borderRadius: 5, backgroundColor: colors.primary }} /> : null}
          </View>
        </View>
      </View>
    </Pressable>
  );
}

/** Same card, same paddings, same blocks as Row, so the list does not jump when the real data arrives. */
function SkeletonRow() {
  const { colors } = useTheme();
  return (
    <View style={[cardStyle(colors), { flexDirection: 'row', alignItems: 'flex-start', padding: space.md }]}>
      <Skeleton width={44} height={44} r={14} style={{ marginRight: space.md }} />
      <View style={{ flex: 1 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
          <Skeleton height={15} width="58%" r={6} style={{ flex: 0 }} />
          <View style={{ flex: 1 }} />
          <Skeleton height={11} width={44} r={6} />
        </View>
        <Skeleton height={12} width="92%" r={6} style={{ marginTop: space.sm }} />
        <Skeleton height={12} width="64%" r={6} style={{ marginTop: space.xs + 2 }} />
        <Skeleton height={18} width={64} r={radius.pill} style={{ marginTop: space.sm + 2 }} />
      </View>
    </View>
  );
}

function SkeletonList() {
  return (
    <View>
      <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: space.sm }}>
        <Skeleton height={26} width={84} r={radius.pill} />
        <View style={{ flex: 1 }} />
        <Skeleton height={14} width={90} r={6} style={{ marginRight: space.lg }} />
        <Skeleton height={14} width={46} r={6} />
      </View>
      <Skeleton height={11} width={54} r={6} style={{ marginTop: space.md, marginBottom: space.sm, marginLeft: space.xs }} />
      {[0, 1, 2, 3].map(i => <SkeletonRow key={i} />)}
    </View>
  );
}

export default function NotificationsScreen({ navigation }) {
  const { colors } = useTheme();
  const { toast } = useToast();
  const { verticals } = useAuth();
  const [items, setItems] = useState([]);
  const [state, setState] = useState('loading');
  const [error, setError] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [busy, run] = useBusy();
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);

  const load = useCallback(async () => {
    const rs = await eachVertical(verticals, v => fetchInbox(v, { page: 1, limit: 50 }));
    if (!live.current) return;
    if (!rs.length || rs.every(r => !r.ok)) { setError(rs.length ? rs[0].error : null); setState('error'); return; }
    const merged = [];
    rs.forEach(r => { if (r.ok) (r.value?.items || []).forEach(n => merged.push({ ...n, vertical: r.v })); });
    merged.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    setItems(merged); setState('ready');
  }, [verticals.join()]); // eslint-disable-line react-hooks/exhaustive-deps

  // On first open and every time the rider comes back to this screen (a new request may have arrived meanwhile).
  useFocusEffect(useCallback(() => { load(); }, [load]));
  const onRefresh = async () => { setRefreshing(true); await load(); if (live.current) setRefreshing(false); };

  const open = async n => {
    kindOf(n).open?.(navigation);
    if (n.isRead) return;
    setItems(list => list.map(x => (x._id === n._id ? { ...x, isRead: true } : x)));
    try { await readInbox(n.vertical, n._id); } catch (e) {
      if (live.current) setItems(list => list.map(x => (x._id === n._id ? { ...x, isRead: false } : x)));
      toast({ type: 'error', title: 'Could not mark as read', message: errMsg(e) });
    }
  };

  const markAll = () => run(async () => {
    const rs = await eachVertical(verticals, v => readAllInbox(v));
    const bad = rs.filter(r => !r.ok);
    if (bad.length) toast({ type: 'error', title: 'Could not mark all as read', message: `${bad.map(r => verticalLabel(r.v)).join(', ')}: ${errMsg(bad[0].error)}` });
    else toast({ type: 'success', title: 'All marked as read' });
    await load();
  });

  const clearAll = () => run(async () => {
    const rs = await eachVertical(verticals, v => clearInbox(v));
    const bad = rs.filter(r => !r.ok);
    setConfirm(false);
    if (bad.length) toast({ type: 'error', title: 'Could not clear everything', message: `${bad.map(r => verticalLabel(r.v)).join(', ')}: ${errMsg(bad[0].error)}` });
    else toast({ type: 'success', title: 'Notifications cleared' });
    await load();
  });

  const unread = items.filter(n => !n.isRead).length;
  const groups = useMemo(() => {
    const out = [];
    items.forEach(n => {
      const label = dayLabel(n.createdAt);
      const g = out[out.length - 1];
      if (g && g.label === label) g.items.push(n); else out.push({ label, items: [n] });
    });
    return out;
  }, [items]);

  return (
    <Screen title="Notifications" subtitle={state === 'ready' && unread ? `${unread} unread` : undefined} onBack={() => navigation.goBack()} refreshing={refreshing} onRefresh={onRefresh}>
      {state === 'loading' ? (
        <SkeletonList />
      ) : state === 'error' ? (
        <ErrorState offline={isOffline(error)} message={error ? errMsg(error) : 'Sign in to see notifications.'} onRetry={() => { setState('loading'); load(); }} />
      ) : !items.length ? (
        <EmptyState icon={BellOff} title="You are all caught up" message="New delivery updates, payouts and notices from the team will appear here." />
      ) : (
        <>
          <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: space.sm }}>
            <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center' }}>
              <View style={{ backgroundColor: unread ? colors.primaryLight : colors.borderLight, borderRadius: radius.pill, paddingHorizontal: space.md, paddingVertical: space.xs + 1 }}>
                <AppText variant="caption" color={unread ? 'primary' : 'textMuted'}>{unread ? `${unread} unread` : 'All read'}</AppText>
              </View>
            </View>
            <Pressable onPress={markAll} disabled={!unread || busy} accessibilityLabel="Mark all as read" style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: space.sm, paddingHorizontal: space.sm, opacity: !unread || busy ? 0.4 : 1 }}>
              <CheckCheck size={16} color={colors.primary} />
              <AppText variant="caption" color="primary" style={{ marginLeft: space.xs }}>{busy && !confirm ? 'Marking…' : 'Mark all read'}</AppText>
            </Pressable>
            <Pressable onPress={() => setConfirm(true)} disabled={busy} accessibilityLabel="Clear all notifications" style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: space.sm, paddingLeft: space.sm, opacity: busy ? 0.4 : 1 }}>
              <Trash2 size={16} color={colors.danger} />
              <AppText variant="caption" color="danger" style={{ marginLeft: space.xs }}>Clear</AppText>
            </Pressable>
          </View>
          {groups.map(g => (
            <View key={g.label} style={{ marginTop: space.md }}>
              <AppText variant="caption" color="textMuted" style={{ marginBottom: space.sm, marginLeft: space.xs }}>{g.label.toUpperCase()}</AppText>
              {g.items.map(n => <Row key={`${n.vertical}:${n._id}`} n={n} many={verticals.length > 1} onPress={open} />)}
            </View>
          ))}
        </>
      )}

      <Sheet visible={confirm} onClose={() => setConfirm(false)} locked={busy} title="Clear all notifications?" subtitle="They will be removed from this list.">
        <View style={{ paddingVertical: space.md }}>
          <Note tone="warning">This removes every notification for your Food and Quick Commerce accounts. It cannot be undone.</Note>
          <Button title="Clear all" variant="danger" icon={Trash2} loadingTitle="Clearing…" loading={busy} onPress={clearAll} style={{ marginBottom: space.sm }} />
          <Button title="Keep them" variant="ghost" disabled={busy} onPress={() => setConfirm(false)} />
        </View>
      </Sheet>
    </Screen>
  );
}
