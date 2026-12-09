import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import AddFab from './AddFab';
import { ActivityIndicator, Image, KeyboardAvoidingView, Modal, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, TouchableOpacity, View } from 'react-native';
import { Alert } from './AppAlert';
import Switch from './MaterialSwitch';
import AppText, { AppTextInput } from './AppText';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import useKeyboardHeight from '../utils/useKeyboardHeight';
import { Boxes, History, Package, Pencil, RefreshCw, Search, Trash2, X } from 'lucide-react-native';
import { radius, useTheme } from '../theme';
import { useRestaurant } from '../context/RestaurantContext';
import { adjustStockApi, fetchStock, fetchStockHistory } from '../api/restaurant';
import { imageUri } from '../utils/imageUri';
import { Skeleton, SkeletonScreen } from './Skeleton';
import ProductSheet from './ProductSheet';
import { Button, Chip, Field } from '../screens/auth/ui';

import { decimalOnly, digitsOnly } from '../utils/inputRules';
import { fs, lh, fw } from '../theme/typography';
import { ToastOverlay } from '../context/ToastContext';
const dateText = at => { try { return new Date(at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }); } catch { return ''; } };
const whole = v => digitsOnly(v, 6);
const REASONS = { manual: 'Count changed',sale: 'Sold', order: 'Sold', import: 'Sheet upload', bulk: 'Bulk change', tracking: 'Tracking', refund: 'Returned', cancel: 'Order cancelled' };

/** The chip that says where a unit's stock stands. */
const stockChip = (u, colors) => {
  if (u.status === 'untracked' || u.stockQty === null || u.stockQty === undefined) return { label: 'Not tracked', color: colors.textSecondary, bg: colors.bg };
  if (u.status === 'out' || Number(u.stockQty) <= 0) return { label: 'Out of stock', color: colors.danger, bg: colors.dangerLight };
  if (u.status === 'low') return { label: 'Low stock', color: colors.warning, bg: colors.warningLight };
  return { label: 'In stock', color: colors.success, bg: colors.successLight };
};

const chipsOf = (item, colors) => {
  const out = [];
  if (!item) return out;
  if (item.approvalStatus === 'pending') out.push({ label: 'Pending approval', color: colors.warning, bg: colors.warningLight });
  if (item.approvalStatus === 'rejected') out.push({ label: 'Not approved', color: colors.danger, bg: colors.dangerLight });
  if (item.review?.status === 'pending') out.push({ label: 'Changes in review', color: colors.warning, bg: colors.warningLight });
  if (item.review?.status === 'rejected') out.push({ label: 'Changes not approved', color: colors.danger, bg: colors.dangerLight });
  return out;
};

/** Quick Commerce: the store's products with the stock of every unit, filters, search, stock adjust and history. */
export default function StockPanel({ loading: menuLoading }) {
  const { colors } = useTheme();
  const s = useMemo(() => createStyles(colors), [colors]);
  const { menuItems, toggleItemStock, removeDish } = useRestaurant();
  const [rows, setRows] = useState([]);
  const [status, setStatus] = useState('loading'); // loading | ready | error
  const [error, setError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [filter, setFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [sheet, setSheet] = useState({ open: false, item: null });
  const [adjust, setAdjust] = useState(null);
  const [history, setHistory] = useState(null);
  const [removing, setRemoving] = useState(null);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  const load = useCallback(async (mode = 'first') => {
    if (mode === 'first') setStatus('loading');
    try {
      const r = await fetchStock('?limit=500');
      if (!alive.current) return;
      setRows(Array.isArray(r?.rows) ? r.rows : []);
      setStatus('ready');
      setError('');
    } catch (e) {
      if (!alive.current) return;
      if (mode === 'quiet') return; // keep what is on screen
      setError(e?.message || 'Could not load your stock.');
      setStatus('error');
    }
  }, []);
  useEffect(() => { load('first'); }, [load]);
  const pull = async () => { setRefreshing(true); await load('pull'); if (alive.current) setRefreshing(false); };

  // One entry per product: the menu's own record (photo, review state) with its units' stock beside it.
  const products = useMemo(() => {
    const byItem = new Map();
    rows.forEach(r => { if (!byItem.has(r.itemId)) byItem.set(r.itemId, []); byItem.get(r.itemId).push(r); });
    const out = [];
    const seen = new Set();
    menuItems.filter(i => i.isCombo !== true).forEach(item => {
      const id = String(item.id);
      seen.add(id);
      const units = byItem.get(id) || [];
      const disc = Number(item.discountPercent) || 0;
      out.push({
        id, item, name: item.name, category: item.categoryName, image: item.image, units,
        available: units.length ? units[0].isAvailable !== false : item.inStock,
        price: units.length ? Math.min(...units.map(u => Number(u.price) || 0)) : Number(item.price) || 0,
        mrp: disc > 0 && !(item.variantsEnabled && item.variants?.length) ? Number(item.basePrice) || 0 : 0,
      });
    });
    byItem.forEach((units, id) => {
      if (seen.has(id)) return;
      out.push({ id, item: null, name: units[0].itemName, category: units[0].categoryName, image: units[0].image, units, available: units[0].isAvailable !== false, price: Math.min(...units.map(u => Number(u.price) || 0)), mrp: 0 });
    });
    return out;
  }, [menuItems, rows]);

  const has = (p, st) => p.units.some(u => (st === 'out' ? u.status === 'out' : u.status === st));
  const counts = useMemo(() => ({
    all: products.length,
    in: products.filter(p => p.units.some(u => u.status === 'in')).length,
    low: products.filter(p => has(p, 'low')).length,
    out: products.filter(p => has(p, 'out')).length,
  }), [products]);
  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products.filter(p => {
      if (filter !== 'all' && !has(p, filter)) return false;
      if (!q) return true;
      return p.name.toLowerCase().includes(q) || (p.category || '').toLowerCase().includes(q) || p.units.some(u => (u.variantName || '').toLowerCase().includes(q));
    });
  }, [products, filter, search]);

  const patchRow = next => setRows(prev => prev.map(r => (r.itemId === next.itemId && (r.variantId || '') === (next.variantId || '') ? { ...r, ...next, storeName: r.storeName, itemName: r.itemName, image: r.image, categoryName: r.categoryName } : r)));

  const flip = async p => {
    const next = !p.available;
    setRows(prev => prev.map(r => (r.itemId === p.id ? { ...r, isAvailable: next } : r)));
    await toggleItemStock(p.id);
    load('quiet'); // the server is the truth (a failed switch is undone there)
  };

  const confirmRemove = p => Alert.alert('Delete this product?', `${p.name} will be removed from your store.`, [
    { text: 'Keep it', style: 'cancel' },
    { text: 'Delete', style: 'destructive', onPress: async () => { setRemoving(p.id); await removeDish(p.id); if (alive.current) { setRemoving(null); load('quiet'); } } },
  ]);

  const body = () => {
    if (menuLoading || status === 'loading') {
      return (
        <SkeletonScreen label="Loading stock">
          {[0, 1, 2, 3].map(n => (
            <View key={n} style={s.card}>
              <View style={{ flexDirection: 'row', gap: 12 }}>
                <Skeleton width={52} height={52} radius={radius.md} />
                <View style={{ flex: 1, gap: 6 }}><Skeleton width="55%" height={14} radius={4} /><Skeleton width="35%" height={11} radius={4} /></View>
              </View>
              <Skeleton width="100%" height={44} radius={radius.md} style={{ marginTop: 12 }} />
            </View>
          ))}
        </SkeletonScreen>
      );
    }
    if (status === 'error') {
      return (
        <View style={s.empty}>
          <Boxes color={colors.textMuted} size={30} />
          <AppText style={s.emptyTitle}>Could not load your stock</AppText>
          <AppText style={s.emptyText}>{error}</AppText>
          <TouchableOpacity style={s.retry} onPress={() => load('first')} accessibilityRole="button" accessibilityLabel="Try again"><RefreshCw color={colors.primary} size={16} /><AppText style={s.retryText}>Try again</AppText></TouchableOpacity>
        </View>
      );
    }
    if (!products.length) {
      return (
        <View style={s.empty}>
          <Package color={colors.textMuted} size={30} />
          <AppText style={s.emptyTitle}>No products yet</AppText>
          <AppText style={s.emptyText}>Add your first product with its units and stock.</AppText>
        </View>
      );
    }
    if (!shown.length) {
      return (
        <View style={s.empty}>
          <Search color={colors.textMuted} size={30} />
          <AppText style={s.emptyTitle}>Nothing matches</AppText>
          <AppText style={s.emptyText}>Try another filter or search.</AppText>
        </View>
      );
    }
    return shown.map(p => {
      const flags = chipsOf(p.item, colors);
      const single = p.units.length === 1 && !p.units[0].variantName;
      const off = p.mrp > p.price ? Math.round(((p.mrp - p.price) / p.mrp) * 100) : 0;
      const tools = p.item ? (
        <View style={s.tools}>
          <TouchableOpacity style={s.tool} onPress={() => setSheet({ open: true, item: p.item })} accessibilityRole="button" accessibilityLabel={`Edit ${p.name}`}>
            <Pencil color={colors.textSecondary} size={17} />
          </TouchableOpacity>
          <TouchableOpacity style={s.tool} onPress={() => confirmRemove(p)} disabled={removing === p.id} accessibilityRole="button" accessibilityLabel={`Delete ${p.name}`}>
            {removing === p.id ? <ActivityIndicator color={colors.danger} size="small" /> : <Trash2 color={colors.danger} size={17} />}
          </TouchableOpacity>
        </View>
      ) : null;
      const unitRow = (u, compact) => {
        const c = stockChip(u, colors);
        const tracked = u.stockQty !== null && u.stockQty !== undefined;
        const label = u.variantName || 'Stock';
        return (
          <TouchableOpacity key={`${u.itemId}:${u.variantId}`} style={[s.unit, compact && s.unitCompact]} onPress={() => setAdjust({ row: u, product: p.name })} activeOpacity={0.8} accessibilityRole="button" accessibilityLabel={`${p.name}, ${label}, ${tracked ? `${u.stockQty} in stock` : 'stock not tracked'}. Change stock`}>
            <View style={[s.dot, { backgroundColor: c.color }]} />
            <View style={{ flex: 1 }}>
              {!compact && <AppText style={s.unitName} numberOfLines={1}>{label}  <AppText style={s.unitPrice}>₹{u.price}</AppText></AppText>}
              <AppText style={compact ? s.unitName : s.unitQty} numberOfLines={1}>{tracked ? `${u.stockQty} in stock` : 'Tap to set stock'}</AppText>
            </View>
            <View style={[s.chip, { backgroundColor: c.bg }]}><AppText style={[s.chipText, { color: c.color }]}>{c.label}</AppText></View>
          </TouchableOpacity>
        );
      };
      return (
        <View key={p.id} style={[s.card, !p.available && s.cardOff]}>
          <View style={s.head}>
            {p.image ? <Image source={{ uri: imageUri(p.image) }} style={s.thumb} accessibilityIgnoresInvertColors /> : <View style={[s.thumb, s.noThumb]}><Package color={colors.textMuted} size={22} /></View>}
            <View style={{ flex: 1 }}>
              <AppText style={s.name} numberOfLines={2}>{p.name}</AppText>
              {!!p.category && <AppText style={s.cat} numberOfLines={1}>{p.category}</AppText>}
              <View style={s.priceRow}>
                <AppText style={s.price}>{p.units.length > 1 ? 'from ' : ''}₹{p.price}</AppText>
                {off > 0 && <AppText style={s.mrp}>₹{p.mrp}</AppText>}
                {off > 0 && <View style={s.offTag}><AppText style={s.offText}>{off}% off</AppText></View>}
              </View>
            </View>
            <View style={s.switchCol}>
              <Switch
                value={p.available}
                onValueChange={() => flip(p)}
                trackColor={{ false: colors.cardBorder, true: colors.successLight }}
                thumbColor={p.available ? colors.success : colors.textMuted}
                accessibilityLabel={`${p.name} available`}
              />
              <AppText style={[s.avail, { color: p.available ? colors.success : colors.textMuted }]}>{p.available ? 'Live' : 'Off'}</AppText>
            </View>
          </View>

          {flags.length > 0 && (
            <View style={s.chips}>{flags.map(x => <View key={x.label} style={[s.chip, { backgroundColor: x.bg }]}><AppText style={[s.chipText, { color: x.color }]}>{x.label}</AppText></View>)}</View>
          )}
          {p.item?.approvalStatus === 'rejected' && !!p.item.rejectionReason && <AppText style={s.reason}>Reason: {p.item.rejectionReason}</AppText>}
          {p.item?.review?.status === 'rejected' && !!p.item.review.rejectionReason && <AppText style={s.reason}>Changes not approved: {p.item.review.rejectionReason}</AppText>}

          {single ? (
            <View style={s.foot}>
              <View style={{ flex: 1 }}>{unitRow(p.units[0], true)}</View>
              {tools}
            </View>
          ) : (
            <>
              <View style={{ marginTop: 10, gap: 6 }}>
                {p.units.map(u => unitRow(u, false))}
                {!p.units.length && <AppText style={s.sub}>Stock is not available for this product yet. Pull down to refresh.</AppText>}
              </View>
              {!!tools && <View style={[s.foot, { justifyContent: 'flex-end' }]}>{tools}</View>}
            </>
          )}
        </View>
      );
    });
  };

  const ready = !menuLoading && status === 'ready';
  return (
    <View style={{ flex: 1 }}>
      <View style={s.summaryRow}>
        {[['all', 'Products', colors.text], ['in', 'In stock', colors.success], ['low', 'Low', colors.warning], ['out', 'Out', colors.danger]].map(([k, label, color]) => (
          <TouchableOpacity key={k} style={[s.summaryCard, filter === k && s.summaryOn]} onPress={() => setFilter(k)} accessibilityRole="button" accessibilityState={{ selected: filter === k }} accessibilityLabel={`${label}${ready ? `, ${counts[k]}` : ''}`}>
            {ready ? <AppText style={[s.summaryValue, { color }]}>{counts[k]}</AppText> : <Skeleton width={24} height={20} radius={4} />}
            <AppText style={[s.summaryLabel, filter === k && { color: colors.primary }]}>{label}</AppText>
          </TouchableOpacity>
        ))}
      </View>

      <View style={s.search}>
        <Search color={colors.textSecondary} size={18} />
        <AppTextInput style={s.searchInput} placeholder="Search products or units..." placeholderTextColor={colors.textMuted} value={search} onChangeText={setSearch} accessibilityLabel="Search products" />
      </View>

      <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled" refreshControl={<RefreshControl refreshing={refreshing} onRefresh={pull} tintColor={colors.primary} colors={[colors.primary]} />}>
        {body()}
        <View style={{ height: 40 }} />
      </ScrollView>

      <AddFab style={{ right: 4 }} onPress={() => setSheet({ open: true, item: null })} label="New product" />

      <ProductSheet visible={sheet.open} item={sheet.item} stockRows={sheet.item ? rows.filter(r => r.itemId === String(sheet.item.id)) : []} onClose={() => setSheet({ open: false, item: null })} onSaved={() => load('quiet')} />
      <AdjustSheet target={adjust} onClose={() => setAdjust(null)} onSaved={patchRow} onHistory={t => { setAdjust(null); setHistory(t); }} />
      <HistorySheet target={history} onClose={() => setHistory(null)} />
    </View>
  );
}

/** Bottom sheet shell shared by the two small sheets. */
function Shell({ visible, title, onClose, busy, children }) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const kb = useKeyboardHeight();
  const s = useMemo(() => createStyles(colors), [colors]);
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={busy ? undefined : onClose} statusBarTranslucent>
      <Pressable style={s.backdrop} onPress={busy ? undefined : onClose} accessibilityLabel="Close" />
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={[s.wrap, { paddingBottom: kb }]} pointerEvents="box-none">
        <View style={[s.sheet, { paddingBottom: kb > 0 ? 12 : Math.max(insets.bottom, 12) + 8 }]}>
          <View style={s.grab} />
          <View style={s.titleRow}>
            <AppText style={s.title} numberOfLines={2}>{title}</AppText>
            <TouchableOpacity onPress={onClose} disabled={busy} style={s.close} accessibilityRole="button" accessibilityLabel="Close"><X color={colors.textSecondary} size={18} /></TouchableOpacity>
          </View>
          {children}
        </View>
      </KeyboardAvoidingView>
      <ToastOverlay />
    </Modal>
  );
}

/** Set the count, or add / remove from it. The answer from the server replaces the row on screen. */
function AdjustSheet({ target, onClose, onSaved, onHistory }) {
  const { colors } = useTheme();
  const s = useMemo(() => createStyles(colors), [colors]);
  const row = target?.row;
  const [mode, setMode] = useState('set');
  const [val, setVal] = useState('');
  const [neg, setNeg] = useState(false);
  const [low, setLow] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  useEffect(() => {
    if (!row) return;
    setMode(row.stockQty === null || row.stockQty === undefined ? 'set' : 'add');
    setVal(''); setNeg(false); setErr('');
    setLow(row.lowStockThreshold === null || row.lowStockThreshold === undefined ? '' : String(row.lowStockThreshold));
  }, [row?.itemId, row?.variantId]); // eslint-disable-line react-hooks/exhaustive-deps

  const send = async (payload, fallback) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      const r = await adjustStockApi({ itemId: row.itemId, variantId: row.variantId || '', ...payload });
      onSaved(r?.itemId ? r : { itemId: row.itemId, variantId: row.variantId, ...fallback });
      onClose();
    } catch (e) {
      setErr(e?.message || 'Could not update the stock. Try again.');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const save = () => {
    if (val === '' && mode === 'add') { setErr('Enter how many to add or remove'); return; }
    if (val === '' && mode === 'set') { setErr('Enter the count on your shelf'); return; }
    const n = Number(val) * (mode === 'add' && neg ? -1 : 1);
    if (mode === 'add' && n === 0) { setErr('Enter a number above zero'); return; }
    const cur = row.stockQty;
    const nextQty = mode === 'set' ? n : Math.max(0, (Number(cur) || 0) + n);
    send({ mode, value: n, lowStockThreshold: low === '' ? null : Number(low) }, { stockQty: nextQty, lowStockThreshold: low === '' ? null : Number(low), status: nextQty <= 0 ? 'out' : low !== '' && nextQty <= Number(low) ? 'low' : 'in' });
  };
  const stopTracking = () => send({ mode: 'set', value: null }, { stockQty: null, status: 'untracked' });
  const tracked = row && row.stockQty !== null && row.stockQty !== undefined;

  return (
    <Shell visible={!!row} title={row ? `${target.product}${row.variantName ? `  ${row.variantName}` : ''}` : ''} onClose={onClose} busy={busy}>
      {!!row && (
        <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} style={{ flexGrow: 0 }}>
          <AppText style={s.sub}>{tracked ? `${row.stockQty} in stock now` : 'Stock is not tracked for this unit yet.'}</AppText>
          <View style={[s.chips, { marginTop: 12 }]}>
            <Chip label="Set count" on={mode === 'set'} onPress={() => { setMode('set'); setErr(''); }} />
            <Chip label="Add / remove" on={mode === 'add'} onPress={() => { setMode('add'); setErr(''); }} />
          </View>
          {mode === 'add' && (
            <View style={[s.chips, { marginTop: 10 }]}>
              <Chip label="Add" on={!neg} onPress={() => setNeg(false)} />
              <Chip label="Remove" on={neg} onPress={() => setNeg(true)} />
            </View>
          )}
          <Field label={mode === 'set' ? 'Count on the shelf' : 'How many'} placeholder="e.g. 24" value={val} onChangeText={t => { setVal(whole(t)); setErr(''); }} keyboardType="number-pad" />
          <Field label="Low-stock level (optional)" placeholder="Warn me at or below" value={low} onChangeText={t => setLow(whole(t))} keyboardType="number-pad" />
          {!!err && <AppText style={s.err}>{err}</AppText>}
          <View style={{ height: 14 }} />
          <Button title="Save stock" loadingTitle="Saving..." onPress={save} loading={busy} />
          <View style={s.linkRow}>
            <TouchableOpacity style={s.link} onPress={() => onHistory({ row, product: target.product })} disabled={busy} accessibilityRole="button" accessibilityLabel="Stock history"><History color={colors.primary} size={16} /><AppText style={s.linkText}>History</AppText></TouchableOpacity>
            {tracked && <TouchableOpacity style={s.link} onPress={stopTracking} disabled={busy} accessibilityRole="button" accessibilityLabel="Stop tracking stock"><AppText style={[s.linkText, { color: colors.danger }]}>Stop tracking</AppText></TouchableOpacity>}
          </View>
        </ScrollView>
      )}
    </Shell>
  );
}

function HistorySheet({ target, onClose }) {
  const { colors } = useTheme();
  const s = useMemo(() => createStyles(colors), [colors]);
  const row = target?.row;
  const [list, setList] = useState(null);
  const [err, setErr] = useState('');
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!row) return undefined;
    let on = true;
    setList(null); setErr('');
    fetchStockHistory(row.itemId, row.variantId || '')
      .then(r => { if (on) setList(Array.isArray(r) ? r : r?.rows || []); })
      .catch(e => { if (on) setErr(e?.message || 'Could not load the history.'); });
    return () => { on = false; };
  }, [row?.itemId, row?.variantId, tick]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <Shell visible={!!row} title={row ? `History: ${target.product}${row.variantName ? `  ${row.variantName}` : ''}` : ''} onClose={onClose}>
      <ScrollView showsVerticalScrollIndicator={false} style={{ flexGrow: 0, maxHeight: 420 }}>
        {err ? (
          <View style={s.empty}><AppText style={s.emptyText}>{err}</AppText><TouchableOpacity style={s.retry} onPress={() => setTick(t => t + 1)} accessibilityRole="button" accessibilityLabel="Try again"><RefreshCw color={colors.primary} size={16} /><AppText style={s.retryText}>Try again</AppText></TouchableOpacity></View>
        ) : list === null ? (
          <SkeletonScreen label="Loading history">{[0, 1, 2, 3].map(n => <Skeleton key={n} width="100%" height={44} radius={radius.md} style={{ marginTop: 8 }} />)}</SkeletonScreen>
        ) : !list.length ? (
          <View style={s.empty}><AppText style={s.emptyTitle}>No changes yet</AppText><AppText style={s.emptyText}>Every count change will be listed here.</AppText></View>
        ) : list.map(h => (
          <View key={h.id} style={s.histRow}>
            <View style={{ flex: 1 }}>
              <AppText style={s.unitName}>{REASONS[h.reason] || h.reason || 'Change'}{h.by ? `  by ${h.by}` : ''}</AppText>
              <AppText style={s.unitQty}>{dateText(h.at)}{h.note ? `  |  ${h.note}` : ''}</AppText>
            </View>
            <View style={{ alignItems: 'flex-end' }}>
              <AppText style={[s.unitName, { color: h.delta < 0 ? colors.danger : h.delta > 0 ? colors.success : colors.textSecondary }]}>{h.delta > 0 ? `+${h.delta}` : h.delta}</AppText>
              <AppText style={s.unitQty}>{h.after === null || h.after === undefined ? 'not tracked' : `now ${h.after}`}</AppText>
            </View>
          </View>
        ))}
      </ScrollView>
    </Shell>
  );
}

const createStyles = colors => StyleSheet.create({
  summaryRow: { flexDirection: 'row', gap: 8, marginBottom: 10 },
  summaryCard: { flex: 1, minHeight: 60, backgroundColor: colors.surface, paddingVertical: 10, paddingHorizontal: 6, borderRadius: radius.lg, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: colors.cardBorder },
  summaryOn: { borderColor: colors.primary, backgroundColor: colors.primaryLight },
  summaryLabel: { color: colors.textSecondary, fontSize: fs.meta, fontWeight: fw.semibold, marginTop: 1 },
  summaryValue: { fontSize: fs.amount, fontWeight: fw.bold, letterSpacing: -0.3 },
  search: { flexDirection: 'row', alignItems: 'center', backgroundColor: colors.surface, borderRadius: radius.md, paddingHorizontal: 12, minHeight: 44, borderWidth: 1, borderColor: colors.cardBorder, marginBottom: 12 },
  searchInput: { flex: 1, color: colors.text, marginLeft: 10, fontSize: fs.cardTitle, minHeight: 44 },
  add: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, minHeight: 48, marginBottom: 10, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.primary, backgroundColor: colors.primaryLight },
  addText: { color: colors.primary, fontSize: fs.cardTitle, fontWeight: fw.semibold },
  card: { backgroundColor: colors.surface, padding: 12, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.cardBorder, marginBottom: 10 },
  cardOff: { opacity: 0.72 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  thumb: { width: 60, height: 60, borderRadius: radius.md, backgroundColor: colors.bg },
  noThumb: { backgroundColor: colors.bg, alignItems: 'center', justifyContent: 'center' },
  name: { color: colors.text, fontSize: fs.cardTitle, fontWeight: fw.semibold },
  sub: { color: colors.textSecondary, fontSize: fs.secondary, marginTop: 2 },
  switchCol: { alignItems: 'center', gap: 0, alignSelf: 'flex-start' },
  cat: { color: colors.textMuted, fontSize: fs.label, marginTop: 1 },
  priceRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 4 },
  price: { color: colors.text, fontSize: fs.cardTitle, fontWeight: fw.bold },
  mrp: { color: colors.textMuted, fontSize: fs.label, textDecorationLine: 'line-through' },
  offTag: { paddingHorizontal: 6, paddingVertical: 1, borderRadius: radius.pill, backgroundColor: colors.successLight },
  offText: { color: colors.success, fontSize: fs.meta, fontWeight: fw.bold },
  foot: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 10 },
  tools: { flexDirection: 'row', gap: 6 },
  tool: { width: 44, height: 44, borderRadius: radius.md, borderWidth: 1, borderColor: colors.cardBorder, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surface },
  dot: { width: 8, height: 8, borderRadius: 4 },
  unitCompact: { minHeight: 44 },
  avail: { fontSize: fs.meta, fontWeight: fw.semibold, marginTop: -2 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 8 },
  chip: { paddingHorizontal: 9, paddingVertical: 3, borderRadius: radius.pill },
  chipText: { fontSize: fs.label, fontWeight: fw.semibold },
  reason: { color: colors.danger, fontSize: fs.secondary, lineHeight: lh.secondary, marginTop: 6 },
  unit: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48, paddingHorizontal: 12, borderRadius: radius.md, borderWidth: 1, borderColor: colors.cardBorder, backgroundColor: colors.bg },
  unitName: { color: colors.text, fontSize: fs.body, fontWeight: fw.semibold },
  unitPrice: { color: colors.textSecondary, fontSize: fs.secondary, fontWeight: fw.semibold },
  unitQty: { color: colors.textSecondary, fontSize: fs.label, marginTop: 1 },
  actions: { flexDirection: 'row', gap: 8, marginTop: 10 },
  btn: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, paddingHorizontal: 14, borderRadius: radius.md, borderWidth: 1, borderColor: colors.cardBorder, backgroundColor: colors.surface },
  btnText: { color: colors.text, fontSize: fs.body, fontWeight: fw.semibold },
  empty: { alignItems: 'center', paddingVertical: 36, paddingHorizontal: 24, gap: 6 },
  emptyTitle: { color: colors.text, fontSize: fs.section, fontWeight: fw.semibold, marginTop: 6 },
  emptyText: { color: colors.textSecondary, fontSize: fs.secondary, textAlign: 'center', lineHeight: lh.secondary },
  retry: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, paddingHorizontal: 16, marginTop: 8 },
  retryText: { color: colors.primary, fontSize: fs.cardTitle, fontWeight: fw.semibold },
  backdrop: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(0,0,0,0.45)' },
  wrap: { flex: 1, justifyContent: 'flex-end' },
  sheet: { maxHeight: '92%', backgroundColor: colors.surface, borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl, paddingHorizontal: 16, paddingTop: 10 },
  grab: { alignSelf: 'center', width: 40, height: 4, borderRadius: 2, backgroundColor: colors.cardBorder, marginBottom: 12 },
  titleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  title: { flex: 1, color: colors.text, fontSize: fs.amount, fontWeight: fw.bold },
  close: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', marginRight: -12 },
  err: { color: colors.danger, fontSize: fs.secondary, marginTop: 8 },
  linkRow: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 4 },
  link: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44 },
  linkText: { color: colors.primary, fontSize: fs.body, fontWeight: fw.semibold },
  histRow: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 52, borderBottomWidth: 1, borderBottomColor: colors.cardBorder, paddingVertical: 8 },
});
