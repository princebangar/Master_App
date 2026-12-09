import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import AddFab from '../components/AddFab';
import { ActivityIndicator, Image, RefreshControl, ScrollView, StyleSheet, TouchableOpacity, View } from 'react-native';
import { Alert } from '../components/AppAlert';
import Switch from '../components/MaterialSwitch';
import AppText from '../components/AppText';
import { Package, Pencil, Trash2 } from 'lucide-react-native';
import { radius, useTheme } from '../theme';
import { useToast } from '../context/ToastContext';
import { imageUri } from '../utils/imageUri';
import { Skeleton } from '../components/Skeleton';
import ComboSheet from '../components/ComboSheet';
import { deleteComboApi, fetchCombos, setComboActiveApi } from '../api/restaurant';
import { fs, lh, fw } from '../theme/typography';

const money = n => `₹${Math.round(Number(n) * 100) / 100}`;
const shortDate = iso => new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });

/** Approval first, then the dates, then stock: the chips that say where a combo stands. */
const chipsOf = (c, colors) => {
  const out = [];
  if (c.approvalStatus === 'pending') out.push({ label: 'Pending approval', color: colors.warning, bg: colors.warningLight });
  else if (c.approvalStatus === 'rejected') out.push({ label: 'Not approved', color: colors.danger, bg: colors.dangerLight });
  else out.push({ label: 'Approved', color: colors.success, bg: colors.successLight });
  if (c.review?.status === 'pending') out.push({ label: 'Changes in review', color: colors.warning, bg: colors.warningLight });
  else if (c.review?.status === 'rejected') out.push({ label: 'Changes not approved', color: colors.danger, bg: colors.dangerLight });
  const now = Date.now();
  const start = c.comboStartDate ? new Date(c.comboStartDate).getTime() : null;
  const end = c.comboEndDate ? new Date(c.comboEndDate).getTime() : null;
  if (end != null && end < now) out.push({ label: 'Ended', color: colors.textSecondary, bg: colors.surfaceLight });
  else if (start != null && start > now) out.push({ label: `Starts ${shortDate(c.comboStartDate)}`, color: colors.primary, bg: colors.primaryLight });
  else out.push({ label: 'On sale', color: colors.success, bg: colors.successLight });
  if (c.comboStock != null) {
    out.push(c.comboStock <= 0
      ? { label: 'Sold out', color: colors.danger, bg: colors.dangerLight }
      : { label: `${c.comboStock} left`, color: colors.textSecondary, bg: colors.surfaceLight });
  }
  return out;
};

/** The owner's combos: dishes sold together at one lower price. */
export default function CombosScreen() {
  const { colors } = useTheme();
  const s = useMemo(() => createStyles(colors), [colors]);
  const { showToast } = useToast();
  const [combos, setCombos] = useState([]);
  const [status, setStatus] = useState('loading'); // loading | ready | error
  const [error, setError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [sheet, setSheet] = useState({ open: false, combo: null });
  const [busy, setBusy] = useState({}); // id -> true while a toggle / delete runs
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  const load = useCallback(async (mode = 'initial') => {
    if (mode === 'initial') setStatus('loading');
    try {
      const d = await fetchCombos();
      if (!alive.current) return;
      setCombos(Array.isArray(d?.combos) ? d.combos : []);
      setStatus('ready');
    } catch (e) {
      if (!alive.current) return;
      if (mode === 'silent') { showToast({ type: 'error', title: 'Could not refresh', message: e?.message || 'Try again.' }); return; }
      setError(e?.message || 'Could not load your combos.');
      setStatus('error');
    }
  }, [showToast]);

  useEffect(() => { load('initial'); }, [load]);

  const refresh = async () => { setRefreshing(true); await load('silent'); if (alive.current) setRefreshing(false); };

  const toggle = async (c, value) => {
    if (busy[c.id]) return;
    setBusy(b => ({ ...b, [c.id]: true }));
    setCombos(list => list.map(x => (x.id === c.id ? { ...x, isActive: value } : x)));
    try {
      await setComboActiveApi(c.id, value);
      await load('silent');
    } catch (e) {
      if (alive.current) setCombos(list => list.map(x => (x.id === c.id ? { ...x, isActive: !value } : x)));
      showToast({ type: 'error', title: 'Could not change the combo', message: e?.message || 'Try again.' });
      await load('silent');
    } finally {
      if (alive.current) setBusy(b => ({ ...b, [c.id]: false }));
    }
  };

  const confirmDelete = c => {
    Alert.alert('Delete this combo?', `${c.name} will be removed. Your dishes stay as they are.`, [
      { text: 'Keep it', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          setBusy(b => ({ ...b, [c.id]: true }));
          try {
            await deleteComboApi(c.id);
            showToast({ type: 'success', title: 'Combo deleted.' });
          } catch (e) {
            showToast({ type: 'error', title: 'Could not delete', message: e?.message || 'Try again.' });
          }
          await load('silent');
          if (alive.current) setBusy(b => ({ ...b, [c.id]: false }));
        },
      },
    ]);
  };

  const loading = status === 'loading';

  return (
    <View style={s.screen}>
      <ScrollView
        contentContainerStyle={s.content}
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.primary} colors={[colors.primary]} />}
      >
        <View style={s.head}>
          <View style={{ flex: 1 }}>
            <AppText style={s.title}>Combos</AppText>
            <AppText style={s.sub}>Sell several of your dishes together at one lower price.</AppText>
          </View>
        </View>

        {loading && [0, 1].map(i => (
          <View key={i} style={s.card}>
            <Skeleton height={140} radius={0} />
            <View style={{ padding: 14, gap: 8 }}>
              <Skeleton width="55%" height={16} radius={4} />
              <Skeleton width="75%" height={12} radius={4} />
              <Skeleton width="35%" height={14} radius={4} />
            </View>
          </View>
        ))}

        {status === 'error' && (
          <View style={s.center}>
            <AppText style={s.emptyTitle}>Could not load combos</AppText>
            <AppText style={s.emptyText}>{error}</AppText>
            <TouchableOpacity style={s.btn} onPress={() => load('initial')} activeOpacity={0.85} accessibilityRole="button" accessibilityLabel="Try again">
              <AppText style={s.btnText}>Try again</AppText>
            </TouchableOpacity>
          </View>
        )}

        {status === 'ready' && !combos.length && (
          <View style={s.center}>
            <Package color={colors.textMuted} size={36} />
            <AppText style={s.emptyTitle}>No combos yet</AppText>
            <AppText style={s.emptyText}>A combo bundles dishes you already sell, like Dal + Naan for Rs 150, at a lower price than buying them one by one.</AppText>
          </View>
        )}

        {status === 'ready' && combos.map(c => {
          const parts = (c.comboComponents || []).map(p => `${p.nameSnapshot}${p.variantNameSnapshot ? ` (${p.variantNameSnapshot})` : ''} x${p.quantity}`).join(' + ');
          const saving = Number(c.formulationStrikePrice) - Number(c.price);
          const blocked = c.comboState && !c.comboState.hidden && c.comboState.available === false;
          const reasons = (c.comboState?.blockedBy || []).map(b => (b.name ? `${b.name}: ${b.reason}` : b.reason)).filter(Boolean).join(', ');
          const working = !!busy[c.id];
          return (
            <View key={c.id} style={s.card}>
              {c.image ? (
                <Image source={{ uri: imageUri(c.image) }} style={s.photo} resizeMode="cover" accessibilityIgnoresInvertColors />
              ) : (
                <View style={[s.photo, s.noPhoto]}><Package color={colors.textMuted} size={30} /></View>
              )}
              <View style={s.body}>
                <AppText style={s.name} numberOfLines={2}>{c.name}</AppText>
                <AppText style={s.parts}>{parts}</AppText>
                <View style={s.priceRow}>
                  <AppText style={s.price}>{money(c.price)}</AppText>
                  {Number(c.formulationStrikePrice) > Number(c.price) && <AppText style={s.strike}>{money(c.formulationStrikePrice)}</AppText>}
                  {saving > 0 && <AppText style={s.save}>Save {money(saving)}</AppText>}
                </View>
                <View style={s.chips}>
                  {chipsOf(c, colors).map(ch => <View key={ch.label} style={[s.chip, { backgroundColor: ch.bg }]}><AppText style={[s.chipText, { color: ch.color }]}>{ch.label}</AppText></View>)}
                </View>
                {c.approvalStatus === 'rejected' && !!c.rejectionReason && <AppText style={s.reason}>Reason: {c.rejectionReason}</AppText>}
                {c.review?.status === 'pending' && <AppText style={s.muted}>Customers keep seeing the current combo until the admin approves your changes.</AppText>}
                {c.review?.status === 'rejected' && !!c.review.rejectionReason && <AppText style={s.reason}>Reason: {c.review.rejectionReason}</AppText>}
                {blocked && <AppText style={s.reason}>Not available{reasons ? `: ${reasons}` : ''}</AppText>}

                <View style={s.onlineRow}>
                  <AppText style={s.onlineTitle}>{c.isActive ? 'On' : 'Off'}</AppText>
                  <Switch
                    value={!!c.isActive}
                    onValueChange={v => toggle(c, v)}
                    disabled={working}
                    trackColor={{ false: colors.cardBorder, true: colors.successLight }}
                    thumbColor={c.isActive ? colors.success : colors.textMuted}
                    accessibilityLabel={`${c.name} ${c.isActive ? 'on' : 'off'}`}
                  />
                </View>

                <View style={s.actions}>
                  <TouchableOpacity style={s.btn} onPress={() => setSheet({ open: true, combo: c })} disabled={working} activeOpacity={0.85} accessibilityRole="button" accessibilityLabel={`Edit ${c.name}`}>
                    <Pencil color={colors.text} size={15} />
                    <AppText style={s.btnText}>Edit</AppText>
                  </TouchableOpacity>
                  <TouchableOpacity style={[s.btn, s.btnDanger]} onPress={() => confirmDelete(c)} disabled={working} activeOpacity={0.85} accessibilityRole="button" accessibilityLabel={`Delete ${c.name}`}>
                    {working ? <ActivityIndicator color={colors.danger} size="small" /> : <Trash2 color={colors.danger} size={15} />}
                    <AppText style={[s.btnText, { color: colors.danger }]}>Delete</AppText>
                  </TouchableOpacity>
                </View>
              </View>
            </View>
          );
        })}
      </ScrollView>

      <AddFab onPress={() => setSheet({ open: true, combo: null })} disabled={loading} label="New combo" />

      <ComboSheet visible={sheet.open} combo={sheet.combo} onClose={() => setSheet({ open: false, combo: null })} onSaved={() => load('silent')} />
    </View>
  );
}

const createStyles = colors =>
  StyleSheet.create({
    screen: { flex: 1, backgroundColor: colors.bg },
    content: { padding: 16, paddingBottom: 40, gap: 14 },
    head: { flexDirection: 'row', alignItems: 'center', gap: 12 },
    headAdd: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, paddingHorizontal: 16, borderRadius: radius.pill, backgroundColor: colors.primary },
    headAddText: { color: '#FFFFFF', fontSize: fs.cardTitle, fontWeight: fw.semibold },
    title: { color: colors.text, fontSize: fs.amount, fontWeight: fw.bold },
    sub: { color: colors.textSecondary, fontSize: fs.secondary, marginTop: 4, lineHeight: lh.secondary },
    center: { alignItems: 'center', gap: 8, paddingVertical: 48, paddingHorizontal: 16 },
    emptyTitle: { color: colors.text, fontSize: fs.section, fontWeight: fw.semibold },
    emptyText: { color: colors.textSecondary, fontSize: fs.body, lineHeight: lh.body, textAlign: 'center' },
    card: { backgroundColor: colors.cardBg, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.cardBorder, overflow: 'hidden' },
    photo: { width: '100%', aspectRatio: 16 / 9, backgroundColor: colors.surfaceLight },
    noPhoto: { alignItems: 'center', justifyContent: 'center' },
    body: { padding: 14, gap: 8 },
    name: { color: colors.text, fontSize: fs.section, fontWeight: fw.semibold },
    parts: { color: colors.textSecondary, fontSize: fs.secondary, lineHeight: lh.secondary },
    priceRow: { flexDirection: 'row', alignItems: 'baseline', flexWrap: 'wrap', gap: 8 },
    price: { color: colors.text, fontSize: fs.amount, fontWeight: fw.bold },
    strike: { color: colors.textMuted, fontSize: fs.body, textDecorationLine: 'line-through' },
    save: { color: colors.success, fontSize: fs.secondary, fontWeight: fw.semibold },
    chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
    chip: { paddingHorizontal: 9, paddingVertical: 4, borderRadius: radius.pill },
    chipText: { fontSize: fs.label, fontWeight: fw.semibold },
    muted: { color: colors.textSecondary, fontSize: fs.secondary, lineHeight: lh.secondary },
    reason: { color: colors.danger, fontSize: fs.secondary, lineHeight: lh.secondary },
    onlineRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 44, paddingTop: 6, marginTop: 2, borderTopWidth: 1, borderTopColor: colors.cardBorder },
    onlineTitle: { color: colors.text, fontSize: fs.body, fontWeight: fw.semibold },
    actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 4 },
    btn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, minHeight: 44, paddingHorizontal: 16, borderRadius: radius.md, borderWidth: 1, borderColor: colors.cardBorder, backgroundColor: colors.surface },
    btnText: { color: colors.text, fontSize: fs.body, fontWeight: fw.semibold },
    btnDanger: { borderColor: colors.danger },
  });
