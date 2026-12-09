import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View, StyleSheet, ScrollView, TouchableOpacity, RefreshControl, Image } from 'react-native';
import { AlertCircle, PackageCheck, Undo2 } from 'lucide-react-native';
import AppText from '../components/AppText';
import ConfirmSheet from '../components/ConfirmSheet';
import { Alert } from '../components/AppAlert';
import Switch from '../components/MaterialSwitch';
import { Skeleton, SkeletonScreen } from '../components/Skeleton';
import { Button, Field, GhostButton } from './auth/ui';
import { fetchReturns, approveReturn, rejectReturn, receiveReturn } from '../api/restaurant';
import { imageUri } from '../utils/imageUri';
import { radius, useTheme } from '../theme';
import { fs, lh, fw } from '../theme/typography';

const STATUS = {
  requested: 'Waiting for your decision',
  approved: 'Approved, finding a delivery partner',
  pickup_assigned: 'Delivery partner is going to the customer',
  picked_up: 'Collected, on the way to you',
  at_store: 'At your store: confirm receipt',
  refunded: 'Refunded to the customer',
  rejected: 'Rejected',
  cancelled: 'Cancelled by the customer',
};
const POLL_MS = 20000;
const when = d => new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

/** A store's return requests: approve or reject a new one, and confirm the items that came back. Confirming refunds the customer. */
export default function ReturnsScreen() {
  const { colors } = useTheme();
  const s = useMemo(() => createStyles(colors), [colors]);
  const [tab, setTab] = useState('open');
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [acting, setActing] = useState(''); // id of the return being saved
  const [rejecting, setRejecting] = useState(null); // { id, reason }
  const [restock, setRestock] = useState({}); // id -> boolean
  const [confirm, setConfirm] = useState(null);
  const busy = useRef(false);
  const seq = useRef(0);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const d = await fetchReturns(tab);
      if (mine !== seq.current) return;
      setRows(d?.returns || []);
      setError('');
    } catch (e) {
      if (mine === seq.current) setError(e?.message || 'Please check your connection.');
    }
  }, [tab]);

  useEffect(() => {
    setRows(null);
    setError('');
    load();
    const t = setInterval(load, POLL_MS);
    return () => {
      clearInterval(t);
      seq.current += 1;
    };
  }, [load]);

  const onRefresh = async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  };

  const run = async (id, fn) => {
    if (busy.current) return false;
    busy.current = true;
    setActing(id);
    try {
      await fn();
      await load();
      return true;
    } catch (e) {
      Alert.alert('Could not save', e?.message || 'Try again.');
      load(); // it may have changed meanwhile (cancelled by the customer)
      return false;
    } finally {
      busy.current = false;
      setActing('');
    }
  };

  const sendReject = async () => {
    if (rejecting.reason.trim().length < 3) {
      setRejecting(r => ({ ...r, error: 'Tell the customer why.' }));
      return;
    }
    if (await run(rejecting.id, () => rejectReturn(rejecting.id, rejecting.reason.trim()))) setRejecting(null);
  };

  const card = r => (
    <View key={r.id} style={s.card}>
      <AppText style={s.status}>{STATUS[r.status] || r.status}</AppText>
      <AppText style={s.meta}>{`${r.returnNumber} · Order ${r.orderNumber} · ${when(r.createdAt)}`}</AppText>
      {r.items.map(i => (
        <AppText key={i.lineIndex} style={s.item}>{`${i.quantity} × ${i.name}${i.variantName ? ` (${i.variantName})` : ''}`}</AppText>
      ))}
      <AppText style={s.reason}>Reason: {r.reason}</AppText>
      {r.photos.length > 0 && (
        <View style={s.photos}>
          {r.photos.map(url => <Image key={url} source={{ uri: imageUri(url) }} style={s.photo} accessibilityLabel="Photo from the customer" />)}
        </View>
      )}
      <AppText style={s.meta}>{`Customer: ${r.customerName}${r.customerPhone ? ` · ${r.customerPhone}` : ''}`}</AppText>
      <AppText style={s.meta}>{`Customer refund ₹${r.refundAmount} · Taken from your earnings ₹${r.storeDeduction}`}</AppText>
      {r.rider ? <AppText style={s.meta}>{`Delivery partner: ${r.rider.name}${r.rider.phone ? ` · ${r.rider.phone}` : ''}`}</AppText> : null}
      {r.status === 'rejected' && r.rejectionReason ? <AppText style={s.meta}>Your reason: {r.rejectionReason}</AppText> : null}
      {r.receivedBy === 'system' && r.status === 'refunded' ? <AppText style={s.meta}>Closed automatically: receipt was not confirmed in time.</AppText> : null}

      {r.status === 'requested' && (rejecting?.id === r.id ? (
        <View>
          <Field label="Why are you rejecting it?" required value={rejecting.reason} onChangeText={t => setRejecting({ id: r.id, reason: t.slice(0, 500) })} error={rejecting.error} />
          <View style={s.actions}>
            <View style={s.flex}><GhostButton title="Back" onPress={() => setRejecting(null)} disabled={!!acting} /></View>
            <View style={s.flex}><Button title="Reject return" loadingTitle="Saving..." color={colors.danger} onPress={sendReject} loading={acting === r.id} /></View>
          </View>
        </View>
      ) : (
        <View style={s.actions}>
          <View style={s.flex}><GhostButton title="Reject" onPress={() => setRejecting({ id: r.id, reason: '' })} disabled={!!acting} /></View>
          <View style={s.flex}><Button title="Approve" loadingTitle="Saving..." onPress={() => run(r.id, () => approveReturn(r.id))} loading={acting === r.id} disabled={!!acting} /></View>
        </View>
      ))}

      {r.status === 'at_store' && (
        <View>
          <View style={s.switchRow}>
            <View style={s.flex}>
              <AppText style={s.item}>Add back to stock</AppText>
              <AppText style={s.meta}>Leave off for damaged or expired items.</AppText>
            </View>
            <Switch value={!!restock[r.id]} onValueChange={v => setRestock(m => ({ ...m, [r.id]: v }))} trackColor={{ false: colors.cardBorder, true: colors.successLight }} thumbColor={restock[r.id] ? colors.success : colors.textMuted} accessibilityLabel="Add back to stock" />
          </View>
          <Button title="Items received, refund customer" loadingTitle="Refunding..." onPress={() => setConfirm(r)} loading={acting === r.id} disabled={!!acting} />
        </View>
      )}
    </View>
  );

  const body = () => {
    if (!rows && error) {
      return (
        <View style={s.stateBox}>
          <AlertCircle color={colors.danger} size={28} />
          <AppText style={s.stateTitle}>Could not load returns.</AppText>
          <AppText style={s.stateSub}>{error}</AppText>
          <Button title="Try again" onPress={load} />
        </View>
      );
    }
    if (!rows) {
      return (
        <SkeletonScreen label="Loading returns">
          {[0, 1, 2].map(n => (
            <View key={n} style={s.card}>
              <Skeleton width={180} height={13} radius={4} />
              <Skeleton width="100%" height={12} radius={4} style={s.skeletonLine} />
              <Skeleton width="60%" height={12} radius={4} style={s.skeletonLine} />
            </View>
          ))}
        </SkeletonScreen>
      );
    }
    if (!rows.length) {
      const Icon = tab === 'open' ? PackageCheck : Undo2;
      return (
        <View style={s.stateBox}>
          <Icon color={colors.textMuted} size={28} />
          <AppText style={s.stateTitle}>{tab === 'open' ? 'No open returns' : 'No closed returns yet'}</AppText>
          <AppText style={s.stateSub}>Only products you marked returnable can be returned.</AppText>
        </View>
      );
    }
    return rows.map(card);
  };

  return (
    <ScrollView
      style={s.container}
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} colors={[colors.primary]} />}
    >
      <View style={s.tabsRow}>
        {[['open', 'Open'], ['closed', 'Closed']].map(([k, label]) => (
          <TouchableOpacity key={k} style={[s.tabBtn, tab === k && s.tabBtnActive]} onPress={() => setTab(k)} accessibilityRole="button" accessibilityState={{ selected: tab === k }}>
            <AppText style={[s.tabText, tab === k && s.tabTextActive]}>{label}</AppText>
          </TouchableOpacity>
        ))}
      </View>
      {rows && error ? <AppText style={s.stale} accessibilityLiveRegion="polite">Could not refresh: {error}</AppText> : null}
      {body()}
      <View style={s.end} />
      <ConfirmSheet
        visible={!!confirm}
        title="Confirm you received the items?"
        message={confirm ? `₹${confirm.refundAmount} goes to the customer's wallet. This cannot be undone.` : ''}
        confirmLabel="Received, refund"
        onClose={() => setConfirm(null)}
        onConfirm={() => {
          const r = confirm;
          setConfirm(null);
          run(r.id, () => receiveReturn(r.id, !!restock[r.id]));
        }}
      />
    </ScrollView>
  );
}

const createStyles = colors => StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.bg, paddingHorizontal: 16, paddingTop: 12 },
  tabsRow: { flexDirection: 'row', gap: 8, marginBottom: 16 },
  tabBtn: { flex: 1, minHeight: 48, alignItems: 'center', justifyContent: 'center', borderRadius: radius.sm, backgroundColor: colors.surfaceLight },
  tabBtnActive: { backgroundColor: colors.primary },
  tabText: { color: colors.textSecondary, fontSize: fs.meta, fontWeight: fw.semibold },
  tabTextActive: { color: colors.white },
  card: { backgroundColor: colors.surface, padding: 16, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.cardBorder, marginBottom: 12, gap: 4 },
  status: { color: colors.primary, fontSize: fs.label, fontWeight: fw.bold },
  meta: { color: colors.textSecondary, fontSize: fs.meta, lineHeight: lh.meta },
  item: { color: colors.text, fontSize: fs.label, fontWeight: fw.semibold },
  reason: { color: colors.text, fontSize: fs.label, lineHeight: lh.label },
  photos: { flexDirection: 'row', gap: 8, marginVertical: 8 },
  photo: { width: 72, height: 72, borderRadius: radius.sm, backgroundColor: colors.surfaceLight },
  actions: { flexDirection: 'row', gap: 12, marginTop: 12, alignItems: 'center' },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: 12, marginVertical: 12 },
  flex: { flex: 1 },
  stateBox: { alignItems: 'center', paddingVertical: 32, paddingHorizontal: 16, gap: 8 },
  stateTitle: { color: colors.text, fontSize: fs.secondary, fontWeight: fw.semibold },
  stateSub: { color: colors.textSecondary, fontSize: fs.meta, textAlign: 'center', lineHeight: lh.meta },
  stale: { color: colors.danger, fontSize: fs.meta, marginBottom: 8 },
  skeletonLine: { marginTop: 8 },
  end: { height: 40 },
});
