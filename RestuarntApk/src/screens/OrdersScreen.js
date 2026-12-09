import React, { useState, useMemo, useEffect, useCallback, useRef } from 'react';
import { View, StyleSheet, ScrollView, FlatList, TouchableOpacity, Share, RefreshControl } from 'react-native';
import AppText from '../components/AppText';
import { AlertCircle, ChefHat, Power, ShoppingBag } from 'lucide-react-native';
import { useTheme } from '../theme';
import { useRestaurant } from '../context/RestaurantContext';
import { useVocab } from '../utils/vertical';
import { Skeleton, SkeletonScreen } from '../components/Skeleton';
import HeaderTail from '../components/HeaderTail';
import { SearchBar, useMint } from '../components/InvKit';
import { fetchOrdersAcross } from '../api/restaurant';
import { mapOrder } from '../api/mappers';
import OrderCard from './orders/OrderCard';
import OrderDetail from './orders/OrderDetail';
import { FILTERS, stageLabel, stageOf } from './orders/orderStage';
import { fs, lh, fw } from '../theme/typography';

const REFRESH_MS = 30000;

/**
 * Orders: a status filter on the top bar (All, New, Preparing, Ready, Out for delivery, Completed, Cancelled), a search box, and every order as a
 * compact card. Tapping a card opens the full order; the next step (accept, decline, mark ready) is on the card and on the full order.
 */
export default function OrdersScreen({ alertAt = null, openOrder = null } = {}) {
  const { colors, isDark } = useTheme();
  const M = useMint();
  const V = useVocab();
  const qc = V.isQc;
  const styles = useMemo(() => createStyles(colors, M, isDark), [colors, M, isDark]);
  const { orders: ownOrders, loaded, loadStatus, acceptOrder, rejectOrder, markOrderReady, resendToRiders, outlets, switchToOutlet, profile, toggleOnline } = useRestaurant();
  // Outlet filter: 'this' = the signed-in outlet (live from the context), 'all' or an outlet id = a read-only view loaded here.
  const [view, setView] = useState('this');
  const [remote, setRemote] = useState([]);
  const [remoteState, setRemoteState] = useState('loading'); // loading | ready | error
  const [refreshing, setRefreshing] = useState(false);
  const [opening, setOpening] = useState('');
  const [busyId, setBusyId] = useState('');
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);
  const approved = (outlets || []).filter(o => o.status === 'approved');
  const showOutletRow = !qc && approved.length > 1; // a QC seller has one store, so no outlet filter
  const otherOutlets = approved.filter(o => !o.current);
  const isRemote = showOutletRow && view !== 'this';
  const orders = isRemote ? remote : ownOrders;

  const loadRemote = useCallback(async (silent) => {
    if (!silent) setRemoteState('loading');
    try {
      const d = await fetchOrdersAcross(view);
      if (!mounted.current) return;
      setRemote((d?.orders || []).map(o => ({ ...mapOrder(o), outletId: o.outletId, outletName: o.outletName, canAct: !!o.canAct })));
      setRemoteState('ready');
    } catch (e) {
      if (mounted.current && !silent) setRemoteState('error');
    }
  }, [view]);

  useEffect(() => {
    if (!isRemote) return undefined;
    setRemote([]);
    loadRemote(false);
    const t = setInterval(() => loadRemote(true), REFRESH_MS);
    return () => clearInterval(t);
  }, [isRemote, loadRemote]);

  // If the chosen outlet disappears (removed, or only one left), fall back to this outlet.
  useEffect(() => {
    if (view !== 'this' && view !== 'all' && !approved.some(o => o.id === view)) setView('this');
  }, [view, approved]);

  const onRefresh = async () => {
    setRefreshing(true);
    await loadRemote(true);
    if (mounted.current) setRefreshing(false);
  };

  const openOutlet = async (id) => {
    if (opening) return;
    setOpening(id);
    const ok = await switchToOutlet(id);
    if (mounted.current) {
      setOpening('');
      if (ok) setView('this');
    }
  };

  const [filter, setFilter] = useState('all');
  const [query, setQuery] = useState('');
  const [detailKey, setDetailKey] = useState(null); // `${outletId}${id}` of the order shown in full
  // View on a new-order card: close an order left open here earlier and show the full list, where the new order is on top
  useEffect(() => {
    if (!alertAt) return;
    setDetailKey(null);
    setFilter('all');
    setQuery('');
  }, [alertAt]);
  const isLoading = isRemote ? remoteState === 'loading' : (loadStatus === 'loading' || !loaded.orders);

  const keyOf = o => `${o.outletId || ''}${o.id}`;
  // A tapped order push ("order:<database id>:<order code>"): show that order in full as soon as the list has it (it may still be loading).
  const openedRef = useRef('');
  useEffect(() => {
    if (!openOrder || openedRef.current === openOrder) return;
    const [, mongoId, code] = openOrder.split(':');
    const hit = orders.find(o => (mongoId && String(o._id) === mongoId) || (code && o.id === code));
    if (!hit) return;
    openedRef.current = openOrder;
    setFilter('all');
    setQuery('');
    setDetailKey(keyOf(hit));
  }, [openOrder, orders]); // eslint-disable-line react-hooks/exhaustive-deps
  const counts = useMemo(() => {
    const c = { all: orders.length };
    orders.forEach(o => { const s = stageOf(o); c[s] = (c[s] || 0) + 1; });
    return c;
  }, [orders]);

  const q = query.trim().toLowerCase();
  const shown = orders.filter(o => (filter === 'all' || stageOf(o) === filter) && (!q || String(o.id).toLowerCase().includes(q) || String(o.customerName || '').toLowerCase().includes(q)));
  // The open order is read from the live list, so accepting it from its own screen updates the screen at once.
  const detail = detailKey ? orders.find(o => keyOf(o) === detailKey) : null;

  const act = async (fn, ord) => {
    if (busyId) return;
    setBusyId(keyOf(ord));
    try { await fn(ord.id); } finally { if (mounted.current) setBusyId(''); }
  };

  // No printer is connected to this app, so the slip goes out through the phone's share sheet (print, WhatsApp, save...): the text of the order, nothing pretended.
  const shareSlip = (ord) => {
    if (!ord) return;
    const lines = [
      `${qc ? 'PACKING SLIP' : 'KOT'} - Order #${ord.id}`,
      ...(ord.customerName ? [`Customer: ${ord.customerName}`] : []),
      '',
      ...(ord.items || []).map(it => `${it.qty} x ${it.name}${it.variant ? ` (${it.variant})` : ''}`),
      ...(ord.customerNote ? ['', `Note: ${ord.customerNote}`] : []),
    ];
    Share.share({ message: lines.join('\n') }).catch(() => {});
  };

  const cardFor = ord => (
    <OrderCard
      key={keyOf(ord)}
      ord={ord}
      qc={qc}
      readOnly={isRemote}
      busy={busyId === keyOf(ord)}
      opening={opening === ord.outletId}
      onOpen={() => setDetailKey(keyOf(ord))}
      onAccept={() => act(acceptOrder, ord)}
      onReject={() => act(rejectOrder, ord)}
      onReady={() => act(markOrderReady, ord)}
      onResend={() => act(resendToRiders, ord)}
      onOpenOutlet={() => openOutlet(ord.outletId)}
    />
  );

  return (
    <View style={styles.container}>
      {/* The status filter sits on the top bar, as chips with how many orders each holds. */}
      <HeaderTail>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
          {FILTERS.map(id => {
            const on = filter === id;
            const n = counts[id] || 0;
            return (
              <TouchableOpacity key={id} style={[styles.chip, on && styles.chipOn]} onPress={() => setFilter(id)} activeOpacity={0.8} accessibilityRole="button" accessibilityState={{ selected: on }} accessibilityLabel={`${stageLabel(id, qc)}, ${n}`}>
                <AppText style={[styles.chipText, on && styles.chipTextOn]}>{stageLabel(id, qc)}</AppText>
                {isLoading ? <Skeleton width={14} height={12} radius={6} /> : n > 0 && (
                  <View style={[styles.count, on && styles.countOn]}><AppText style={[styles.countText, on && styles.countTextOn]}>{n}</AppText></View>
                )}
              </TouchableOpacity>
            );
          })}
        </ScrollView>
      </HeaderTail>

      <View style={styles.searchWrap}>
        <SearchBar value={query} onChangeText={setQuery} placeholder="Search order ID or customer..." />
      </View>

      {showOutletRow && (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.outletScroll} contentContainerStyle={styles.outletRow}>
          {[{ id: 'this', label: 'This outlet' }, { id: 'all', label: 'All outlets' }, ...otherOutlets.map(o => ({ id: o.id, label: o.storeName || o.name }))].map(c => {
            const on = view === c.id;
            return (
              <TouchableOpacity key={c.id} style={[styles.outletChip, on && styles.outletChipOn]} onPress={() => setView(c.id)} activeOpacity={0.8} accessibilityRole="button" accessibilityState={{ selected: on }} accessibilityLabel={`Show orders: ${c.label}`}>
                <AppText style={[styles.outletChipText, on && { color: '#FFFFFF' }]} numberOfLines={1}>{c.label}</AppText>
              </TouchableOpacity>
            );
          })}
        </ScrollView>
      )}

      <FlatList
        style={styles.list}
        contentContainerStyle={styles.listContent}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        data={isLoading || (isRemote && remoteState === 'error') ? [] : shown}
        keyExtractor={keyOf}
        renderItem={({ item }) => cardFor(item)}
        initialNumToRender={6}
        maxToRenderPerBatch={6}
        windowSize={7}
        removeClippedSubviews
        refreshControl={isRemote ? <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={M.main} colors={[M.main]} /> : undefined}
        ListEmptyComponent={
          <>
          {isLoading ? (
          <SkeletonScreen label="Loading orders">
            {[0, 1, 2].map(n => (
              <View key={n} style={styles.skelCard}>
                <View style={styles.skelRow}><Skeleton width={84} height={20} radius={10} /><Skeleton width={56} height={12} radius={4} /></View>
                <View style={[styles.skelRow, { marginTop: 14 }]}><Skeleton width={120} height={16} radius={4} /><Skeleton width={60} height={16} radius={4} /></View>
                <Skeleton width="80%" height={12} radius={4} style={{ marginTop: 10 }} />
                <Skeleton width="100%" height={40} radius={20} style={{ marginTop: 14 }} />
              </View>
            ))}
          </SkeletonScreen>
        ) : isRemote && remoteState === 'error' ? (
          <View style={styles.empty}>
            <View style={styles.emptyArt}><AlertCircle color={M.red} size={34} /></View>
            <AppText style={styles.emptyTitle}>Could not load orders.</AppText>
            <TouchableOpacity style={styles.cta} onPress={() => loadRemote(false)} accessibilityRole="button" accessibilityLabel="Try again">
              <AppText style={styles.ctaText}>Try again</AppText>
            </TouchableOpacity>
          </View>
        ) : shown.length === 0 ? (
          <View style={styles.empty}>
            <View style={styles.emptyArt}>{filter === 'all' ? <ShoppingBag color={M.main} size={34} /> : <ChefHat color={M.main} size={34} />}</View>
            <AppText style={styles.emptyTitle}>{q ? 'No order matches' : filter === 'all' ? 'No orders yet' : `No ${stageLabel(filter, qc).toLowerCase()} orders`}</AppText>
            <AppText style={styles.emptySub}>{q ? 'Try another order ID or customer name.' : filter === 'all' ? 'New orders show up here the moment they arrive.' : 'Orders in this stage will appear here.'}</AppText>
            {!isRemote && filter === 'all' && !q && profile.isOnline === false && (
              <TouchableOpacity style={styles.cta} onPress={toggleOnline} activeOpacity={0.85} accessibilityRole="button" accessibilityLabel="Start taking orders">
                <Power color="#FFFFFF" size={15} />
                <AppText style={styles.ctaText}>Start taking orders</AppText>
              </TouchableOpacity>
            )}
          </View>
        ) : null}
          </>
        }
      />

      <OrderDetail
        visible={!!detail}
        ord={detail}
        qc={qc}
        vegControls={V.vegControls}
        readOnly={isRemote}
        busy={!!detail && busyId === keyOf(detail)}
        opening={!!detail && opening === detail.outletId}
        onClose={() => setDetailKey(null)}
        onPrint={() => shareSlip(detail)}
        onAccept={() => detail && act(acceptOrder, detail)}
        onReject={async () => { if (detail) { await act(rejectOrder, detail); } }}
        onReady={() => detail && act(markOrderReady, detail)}
        onResend={() => detail && act(resendToRiders, detail)}
        onOpenOutlet={() => detail && openOutlet(detail.outletId)}
      />
    </View>
  );
}

const createStyles = (colors, M, isDark) => StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.bg },
  chips: { gap: 8, alignItems: 'center', paddingVertical: 2 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 7, height: 36, paddingHorizontal: 14, borderRadius: 18, backgroundColor: 'rgba(255,255,255,0.14)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.2)' },
  chipOn: { backgroundColor: '#FFFFFF', borderColor: '#FFFFFF' },
  chipText: { color: 'rgba(255,255,255,0.92)', fontSize: fs.secondary, fontWeight: fw.semibold },
  chipTextOn: { color: M.deep, fontWeight: fw.bold },
  count: { minWidth: 20, height: 18, borderRadius: 9, paddingHorizontal: 5, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(255,255,255,0.22)' },
  countOn: { backgroundColor: M.main },
  countText: { color: '#FFFFFF', fontSize: fs.meta, fontWeight: fw.semibold },
  countTextOn: { color: '#FFFFFF' },
  searchWrap: { paddingHorizontal: 16, paddingTop: 14 },
  outletScroll: { flexGrow: 0, maxHeight: 48, marginTop: 10 },
  outletRow: { paddingHorizontal: 16, gap: 8, alignItems: 'center' },
  outletChip: { height: 34, maxWidth: 200, justifyContent: 'center', paddingHorizontal: 14, borderRadius: 17, backgroundColor: isDark ? colors.cardBg : '#FFFFFF', borderWidth: 1, borderColor: M.line },
  outletChipOn: { backgroundColor: M.deep, borderColor: M.deep },
  outletChipText: { color: colors.textSecondary, fontSize: fs.secondary, fontWeight: fw.semibold },
  list: { flex: 1 },
  listContent: { paddingHorizontal: 16, paddingTop: 14, paddingBottom: 40 },
  skelCard: { backgroundColor: colors.cardBg, borderRadius: 22, borderWidth: 1, borderColor: isDark ? colors.cardBorder : '#E3EFE8', padding: 14, marginBottom: 12 },
  skelRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  empty: { alignItems: 'center', paddingVertical: 56, paddingHorizontal: 24 },
  emptyArt: { width: 84, height: 84, borderRadius: 42, alignItems: 'center', justifyContent: 'center', backgroundColor: M.soft },
  emptyTitle: { color: colors.text, fontSize: fs.section, fontWeight: fw.semibold, marginTop: 14 },
  emptySub: { color: colors.textSecondary, fontSize: fs.secondary, marginTop: 4, textAlign: 'center', lineHeight: lh.secondary },
  cta: { flexDirection: 'row', alignItems: 'center', gap: 8, height: 44, paddingHorizontal: 24, borderRadius: 22, backgroundColor: M.main, marginTop: 18 },
  ctaText: { color: '#FFFFFF', fontSize: fs.body, fontWeight: fw.semibold },
  backdrop: { flex: 1, backgroundColor: 'rgba(6,20,14,0.5)', alignItems: 'center', justifyContent: 'center', padding: 24 },
  toast: { width: '100%', maxWidth: 320, backgroundColor: colors.cardBg, borderRadius: 24, paddingVertical: 24, paddingHorizontal: 20, alignItems: 'center' },
  toastIcon: { width: 56, height: 56, borderRadius: 28, backgroundColor: M.soft, alignItems: 'center', justifyContent: 'center' },
  toastTitle: { color: colors.text, fontSize: fs.cardTitle, fontWeight: fw.semibold, marginTop: 12, textAlign: 'center' },
  toastSub: { color: colors.textSecondary, fontSize: fs.secondary, marginTop: 4, textAlign: 'center' },
});
