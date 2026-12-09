import React, { useMemo } from 'react';
import { StyleSheet, TouchableOpacity, View } from 'react-native';
import AppText from '../../components/AppText';
import {
  ArrowRight, BellRing, CheckCircle2, ChefHat, ClipboardList, Clock, IndianRupee, Package, PackageOpen, PackageX, ShoppingBasket, Star, Tag, Timer,
  TrendingUp, Truck, Wallet, Headphones, UtensilsCrossed, XCircle,
} from 'lucide-react-native';
import { useTheme } from '../../theme';
import { useRestaurant } from '../../context/RestaurantContext';
import { Skeleton } from '../../components/Skeleton';
import { useMint, useTone } from '../../components/InvKit';
import { fs, fw } from '../../theme/typography';
import { useVocab } from '../../utils/vertical';

/*
 * The Home sections below the availability card, in the order an owner needs them:
 * today's numbers, the order pipeline, the latest orders, earnings, stock alerts, performance, and shortcuts.
 * One small type scale is used throughout (title 14, figure 20, label 11) so nothing jumps in size from card to card.
 */

const money = n => `₹${(Number(n) || 0).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
const count0 = n => String(Number(n) || 0);

/** A white rounded card with a title and, optionally, a green "View all" link on the right. */
function Card({ title, action, onAction, children, style }) {
  const { colors } = useTheme();
  const mint = useMint();
  return (
    <View style={[k.card, { backgroundColor: colors.cardBg, borderColor: colors.cardBorder }, style]}>
      {!!title && (
        <View style={k.head}>
          <AppText style={[k.title, { color: colors.text }]}>{title}</AppText>
          {!!action && (
            <TouchableOpacity onPress={onAction} style={k.link} activeOpacity={0.7} accessibilityRole="button" accessibilityLabel={action}>
              <AppText style={[k.linkText, { color: mint.main }]}>{action}</AppText>
              <ArrowRight color={mint.main} size={13} />
            </TouchableOpacity>
          )}
        </View>
      )}
      {children}
    </View>
  );
}

/** A round icon, a big figure and its caption. `pending` shows a grey block while the number loads. */
function Figure({ icon: Icon, tint, bg, value, label, pending, flat }) {
  const { colors } = useTheme();
  const mint = useMint();
  const tone = useTone();
  tint = tone(tint || mint.main);
  bg = tone(bg || mint.soft);
  return (
    <View style={[k.fig, !flat && { backgroundColor: colors.cardBg, borderColor: colors.cardBorder, borderWidth: 1 }]}>
      <View style={[k.figIcon, { backgroundColor: bg }]}><Icon color={tint} size={16} /></View>
      <View style={{ flex: 1 }}>
        {pending ? <Skeleton width={46} height={20} radius={5} /> : <AppText style={[k.figValue, { color: colors.text }]} numberOfLines={1}>{value}</AppText>}
        <AppText style={[k.figLabel, { color: colors.textSecondary }]} numberOfLines={1}>{label}</AppText>
      </View>
    </View>
  );
}

const at = iso => (iso ? new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }) : '');

const STATUS = {
  new: { label: 'New', color: '#DC2626', bg: '#FDECEC' },
  preparing: { label: 'Preparing', color: '#B45309', bg: '#FEF3C7' },
  ready: { label: 'Ready', color: '#047857', bg: '#DCFCE7' },
  delivered: { label: 'Delivered', color: '#0B5D3B', bg: '#E3F5EC' },
  cancelled: { label: 'Cancelled', color: '#6B7280', bg: '#F1F5F9' },
};

const OUT_FOR_DELIVERY = ['picked_up', 'reached_drop'];

/** 1) Today's business: orders and earnings, then what is pending and what is done. */
export function TodayGrid() {
  const mint = useMint();
  const { colors, isDark } = useTheme();
  const { orders, earnings, loaded, loadStatus } = useRestaurant();
  const e = earnings || {};
  const busy = loadStatus === 'loading';
  const pendingOrders = busy || !loaded.orders;
  const pendingMoney = busy || !loaded.earnings;
  const waiting = orders.filter(o => o.orderStatus === 'new').length;
  // "Completed" sits under "Today's business": only orders placed today (the list holds older days too)
  const midnight = new Date();
  midnight.setHours(0, 0, 0, 0);
  const done = orders.filter(o => o.orderStatus === 'delivered' && o.createdAtIso && new Date(o.createdAtIso) >= midnight).length;
  return (
    <View style={k.block}>
      <AppText style={[k.blockTitle, { color: isDark ? colors.text : mint.deep }]}>Today's business</AppText>
      <View style={k.grid}>
        <Figure icon={ClipboardList} value={count0(e.todayOrders || 0)} label="Orders" pending={pendingMoney} />
        <Figure icon={IndianRupee} value={money(e.todayEarnings)} label="Earnings" pending={pendingMoney} />
        <Figure icon={Clock} tint="#B45309" bg="#FEF3C7" value={count0(waiting)} label="Pending" pending={pendingOrders} />
        <Figure icon={CheckCircle2} value={count0(done)} label="Completed" pending={pendingOrders} />
      </View>
    </View>
  );
}

/** 2) Order management: how many orders sit in each stage right now. */
export function OrderFlow({ onNavigate }) {
  const { colors } = useTheme();
  const tone = useTone();
  const { orders, loaded, loadStatus } = useRestaurant();
  const { isQc } = useVocab();
  const pending = loadStatus === 'loading' || !loaded.orders;
  const count = pred => orders.filter(pred).length;
  const stages = [
    { label: 'New orders', icon: BellRing, tint: '#DC2626', bg: '#FDECEC', n: count(o => o.orderStatus === 'new') },
    { label: isQc ? 'Packing' : 'Preparing', icon: isQc ? PackageOpen : ChefHat, tint: '#B45309', bg: '#FEF3C7', n: count(o => o.orderStatus === 'preparing') },
    { label: 'Ready', icon: Package, tint: '#047857', bg: '#DCFCE7', n: count(o => o.orderStatus === 'ready' && !OUT_FOR_DELIVERY.includes(o.backendStatus)) },
    { label: 'On the way', icon: Truck, tint: '#1D4ED8', bg: '#DBEAFE', n: count(o => OUT_FOR_DELIVERY.includes(o.backendStatus)) },
  ];
  return (
    <Card title="Order management" action="View all orders" onAction={() => onNavigate('orders')}>
      <View style={k.stages}>
        {stages.map(s => (
          <View key={s.label} style={[k.stage, { backgroundColor: tone('#F7FBF9') }]}>
            <View style={[k.stageIcon, { backgroundColor: tone(s.bg) }]}><s.icon color={tone(s.tint)} size={16} /></View>
            {pending ? <Skeleton width={26} height={20} radius={4} style={{ marginTop: 6 }} /> : <AppText style={[k.stageNum, { color: tone(s.tint) }]}>{count0(s.n)}</AppText>}
            <AppText style={[k.stageLabel, { color: colors.textSecondary }]} numberOfLines={2}>{s.label}</AppText>
          </View>
        ))}
      </View>
    </Card>
  );
}

/** 3) The latest few orders, newest first. */
export function RecentOrders({ onNavigate }) {
  const { colors } = useTheme();
  const { isQc } = useVocab();
  const tone = useTone();
  const mint = useMint();
  const { orders, loaded, loadStatus } = useRestaurant();
  const pending = loadStatus === 'loading' || !loaded.orders;
  const latest = useMemo(
    () => [...orders].sort((a, b) => new Date(b.createdAtIso || 0) - new Date(a.createdAtIso || 0)).slice(0, 5),
    [orders],
  );
  return (
    <Card title="Recent orders" action="View all orders" onAction={() => onNavigate('orders')}>
      {pending ? [0, 1, 2].map(i => <Skeleton key={i} height={44} radius={12} style={{ marginTop: i ? 8 : 0 }} />) : !latest.length ? (
        <AppText style={[k.empty, { color: colors.textMuted }]}>No orders yet. New orders show up here.</AppText>
      ) : latest.map((o, i) => {
        const st0 = o.orderStatus === 'delivered' ? { ...STATUS.delivered, color: mint.deep, bg: mint.soft } : (STATUS[o.orderStatus] || STATUS.new);
        const st = { ...st0, color: tone(st0.color), bg: tone(st0.bg) };
        const qty = (o.items || []).reduce((n, it) => n + (it.qty || 0), 0);
        return (
          <View key={o._id || o.id} style={[k.orderRow, i > 0 && k.orderRowLine, i > 0 && { borderTopColor: colors.borderLight }]}>
            <View style={{ flex: 1 }}>
              <AppText style={[k.orderId, { color: colors.text }]} numberOfLines={1}>{`#${o.id}`}</AppText>
              <AppText style={[k.orderSub, { color: colors.textSecondary }]} numberOfLines={1}>{`${qty} ${qty === 1 ? 'item' : 'items'} · ${at(o.createdAtIso)}`}</AppText>
            </View>
            <View style={{ alignItems: 'flex-end', gap: 4 }}>
              <AppText style={[k.orderAmt, { color: colors.text }]}>{money(o.totalAmount)}</AppText>
              <View style={[k.chip, { backgroundColor: st.bg }]}><AppText style={[k.chipText, { color: st.color }]}>{isQc && o.orderStatus === 'preparing' ? 'Packing' : st.label}</AppText></View>
            </View>
          </View>
        );
      })}
    </Card>
  );
}

/** 4) Earnings: the periods side by side, what is settled and what waits, and the last seven days as bars. */
export function EarningsOverview({ onNavigate }) {
  const { colors } = useTheme();
  const mint = useMint();
  const tone = useTone();
  const { earnings, loaded, loadStatus } = useRestaurant();
  const pending = loadStatus === 'loading' || !loaded.earnings;
  const e = earnings || {};
  const settled = (e.recentWithdrawals || [])
    .filter(w => !['pending', 'rejected', 'failed', 'cancelled'].includes(String(w.status).toLowerCase()))
    .reduce((n, w) => n + (w.amount || 0), 0);
  const series = e.dailySeries || [];
  const max = Math.max(0, ...series.map(d => d.earnings || 0));
  const cells = [
    { label: 'Today', value: money(e.todayEarnings) },
    { label: 'This week', value: money(e.thisWeekEarnings) },
    { label: 'This month', value: money(e.thisMonthEarnings) },
    { label: 'Settled', value: money(settled) },
    { label: 'Pending', value: money(e.pendingSettlement) },
    { label: 'Wallet', value: money(e.walletBalance) },
  ];
  return (
    <Card title="Earnings overview" action="Details" onAction={() => onNavigate('earnings')}>
      <View style={k.cells}>
        {cells.map(c => (
          <View key={c.label} style={k.cell}>
            {pending ? <Skeleton width={56} height={18} radius={4} /> : <AppText style={[k.cellValue, { color: colors.text }]} numberOfLines={1}>{c.value}</AppText>}
            <AppText style={[k.cellLabel, { color: colors.textSecondary }]} numberOfLines={1}>{c.label}</AppText>
          </View>
        ))}
      </View>
      <View style={k.chartHead}>
        <TrendingUp color={mint.main} size={14} />
        <AppText style={[k.chartTitle, { color: colors.textSecondary }]}>Last 7 days</AppText>
      </View>
      {pending ? <Skeleton height={80} radius={12} /> : max === 0 ? (
        <AppText style={[k.empty, { color: colors.textMuted }]}>No sales in the last 7 days yet.</AppText>
      ) : (
        <View style={k.bars} accessible accessibilityLabel="Earnings for the last 7 days">
          {series.map((d, i) => {
            const today = i === series.length - 1;
            const h = Math.max(4, Math.round(((d.earnings || 0) / max) * 64));
            return (
              <View key={d.date || i} style={k.barCol}>
                <View style={[k.bar, { height: h, backgroundColor: today ? mint.main : tone('#BFE6D2') }]} />
                <AppText style={[k.barLabel, { color: colors.textMuted }, today && { color: mint.main, fontWeight: fw.bold }]}>{d.label}</AppText>
              </View>
            );
          })}
        </View>
      )}
    </Card>
  );
}

/** 5) Stock alerts: what is out or running low, what sells best, and how much of the menu is available. */
export function InventoryAlerts({ onNavigate }) {
  const { colors } = useTheme();
  const mint = useMint();
  const tone = useTone();
  const { menuItems, insights, loaded, loadStatus } = useRestaurant();
  const V = useVocab();
  const pending = loadStatus === 'loading' || !loaded.menu;
  const dishes = menuItems.filter(i => i.isCombo !== true);
  const out = dishes.filter(i => !i.inStock).length;
  const low = dishes.filter(i => i.inStock && i.stockQty != null && i.lowStockThreshold != null && i.stockQty <= i.lowStockThreshold).length;
  const best = insights?.topItems?.[0];
  const alert = out > 0 || low > 0;
  const parts = [out > 0 && `${out} ${out === 1 ? `${V.item} is` : `${V.items} are`} out of stock`, low > 0 && `${low} running low`].filter(Boolean).join(' · ');
  return (
    <Card title={V.isQc ? 'Products & stock' : 'Menu & inventory'}>
      {pending ? <Skeleton height={44} radius={12} /> : (
        <TouchableOpacity
          style={[k.alert, { backgroundColor: alert ? tone('#FEF3C7') : mint.softer, borderColor: alert ? tone('#F6D77A') : mint.line }]}
          onPress={() => onNavigate('inventory')}
          activeOpacity={0.85}
          accessibilityRole="button"
          accessibilityLabel="Update inventory"
        >
          {alert ? <PackageX color={tone('#B45309')} size={18} /> : <CheckCircle2 color={mint.main} size={18} />}
          <AppText style={[k.alertText, { color: alert ? tone('#92400E') : mint.deep }]} numberOfLines={2}>{alert ? parts : `All ${V.items} are in stock`}</AppText>
          <AppText style={[k.alertGo, { color: alert ? tone('#92400E') : mint.main }]}>Update</AppText>
        </TouchableOpacity>
      )}
      <View style={k.cells}>
        <View style={k.cell}>
          <AppText style={[k.cellValue, { color: colors.text }]}>{pending ? '–' : `${dishes.length - out}/${dishes.length}`}</AppText>
          <AppText style={[k.cellLabel, { color: colors.textSecondary }]}>{`${V.Items} available`}</AppText>
        </View>
        <View style={[k.cell, { flex: 2 }]}>
          <AppText style={[k.cellValue, { color: colors.text }]} numberOfLines={1}>{best ? best.name : '–'}</AppText>
          <AppText style={[k.cellLabel, { color: colors.textSecondary }]} numberOfLines={1}>{best ? `Best seller (${best.quantity})` : 'Best seller'}</AppText>
        </View>
      </View>
    </Card>
  );
}

/** 6) How the outlet is doing: rating, reviews, acceptance, preparation time and cancellations. */
export function Performance({ onNavigate }) {
  const { colors } = useTheme();
  const mint = useMint();
  const tone = useTone();
  const { profile, insights, loaded, loadStatus } = useRestaurant();
  const { isQc } = useVocab();
  const pending = loadStatus === 'loading' || !loaded.insights || !insights;
  const reviews = profile?.totalReviews || 0;
  const rate = insights?.acceptanceRate;
  const prep = insights?.avgPrepMinutes;
  const canc = insights?.cancellations?.total || 0;
  const received = insights?.orders || 0;
  const cancelRate = received > 0 ? Math.min(100, Math.round((canc / received) * 100)) : canc > 0 ? 100 : 0;
  const tiles = [
    { icon: Star, tint: '#B45309', bg: '#FEF3C7', value: reviews > 0 ? `${Number(profile.rating || 0).toFixed(1)} ★` : '–', label: 'Rating', live: true },
    { icon: ClipboardList, value: String(reviews), label: 'Reviews', live: true },
    { icon: CheckCircle2, value: rate != null ? `${Math.round(rate)}%` : '–', label: 'Accepted' },
    { icon: Timer, value: prep != null && prep > 0 ? `${Math.max(1, Math.round(prep))} min` : '–', label: isQc ? 'Packing time' : 'Prep time' },
    { icon: XCircle, tint: '#DC2626', bg: '#FDECEC', value: `${cancelRate}%`, label: 'Cancelled' },
  ];
  return (
    <Card title="Performance" action="Reviews" onAction={() => onNavigate('reviews')}>
      <View style={k.perf}>
        {tiles.map(t => (
          <View key={t.label} style={[k.perfTile, { backgroundColor: tone('#F7FBF9') }]}>
            <View style={[k.perfIcon, { backgroundColor: t.bg ? tone(t.bg) : mint.soft }]}><t.icon color={t.tint ? tone(t.tint) : mint.main} size={14} /></View>
            {pending && !t.live ? <Skeleton width={34} height={16} radius={4} style={{ marginTop: 6 }} /> : <AppText style={[k.perfValue, { color: colors.text }]} numberOfLines={1}>{t.value}</AppText>}
            <AppText style={[k.perfLabel, { color: colors.textSecondary }]} numberOfLines={1}>{t.label}</AppText>
          </View>
        ))}
      </View>
    </Card>
  );
}

/** 7) Four shortcuts. */
export function QuickActions({ onNavigate }) {
  const { colors, isDark } = useTheme();
  const mint = useMint();
  const { isQc } = useVocab();
  const actions = [
    { label: isQc ? 'Products' : 'Menu', icon: isQc ? ShoppingBasket : UtensilsCrossed, to: 'inventory' },
    { label: 'Offers', icon: Tag, to: 'offers' },
    { label: 'Wallet', icon: Wallet, to: 'earnings' },
    { label: 'Support', icon: Headphones, to: 'support' },
  ];
  return (
    <View style={k.block}>
      <AppText style={[k.blockTitle, { color: isDark ? colors.text : mint.deep }]}>Quick actions</AppText>
      <View style={k.quick}>
        {actions.map(a => (
          <TouchableOpacity key={a.label} style={[k.quickTile, { backgroundColor: colors.cardBg, borderColor: colors.cardBorder }]} onPress={() => onNavigate(a.to)} activeOpacity={0.85} accessibilityRole="button" accessibilityLabel={a.label}>
            <View style={[k.quickIcon, { backgroundColor: mint.soft }]}><a.icon color={mint.main} size={18} /></View>
            <AppText style={[k.quickText, { color: colors.text }]} numberOfLines={1}>{a.label}</AppText>
          </TouchableOpacity>
        ))}
      </View>
    </View>
  );
}

const k = StyleSheet.create({
  block: { marginBottom: 14 },
  blockTitle: { fontSize: fs.cardTitle, fontWeight: fw.semibold, marginBottom: 8 },
  card: { borderRadius: 20, borderWidth: 1, borderColor: '#E3EFE8', padding: 14, marginBottom: 14, shadowColor: '#0B5D3B', shadowOpacity: 0.06, shadowRadius: 10, shadowOffset: { width: 0, height: 3 }, elevation: 2 },
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 },
  title: { fontSize: fs.cardTitle, fontWeight: fw.semibold },
  link: { flexDirection: 'row', alignItems: 'center', gap: 3, paddingVertical: 2 },
  linkText: { fontSize: fs.label, fontWeight: fw.semibold },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  fig: { width: '48%', flexGrow: 1, flexDirection: 'row', alignItems: 'center', gap: 10, borderRadius: 18, paddingVertical: 12, paddingHorizontal: 12 },
  figIcon: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  figValue: { fontSize: fs.amount, fontWeight: fw.bold, letterSpacing: -0.3 },
  figLabel: { fontSize: fs.meta, fontWeight: fw.semibold, marginTop: 1 },
  stages: { flexDirection: 'row', gap: 8 },
  stage: { flex: 1, alignItems: 'center', borderRadius: 16, paddingVertical: 10, paddingHorizontal: 4, backgroundColor: '#F7FBF9' },
  stageIcon: { width: 30, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center' },
  stageNum: { fontSize: fs.title, fontWeight: fw.bold, marginTop: 4 },
  stageLabel: { color: '#4B5563', fontSize: fs.meta, fontWeight: fw.semibold, textAlign: 'center', marginTop: 1, minHeight: 26 },
  orderRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 9 },
  orderRowLine: { borderTopWidth: 1, borderTopColor: '#EEF3F0' },
  orderId: { fontSize: fs.body, fontWeight: fw.semibold },
  orderSub: { fontSize: fs.label, marginTop: 2 },
  orderAmt: { fontSize: fs.body, fontWeight: fw.semibold },
  chip: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: 10 },
  chipText: { fontSize: fs.meta, fontWeight: fw.semibold },
  empty: { fontSize: fs.label, textAlign: 'center', paddingVertical: 12 },
  cells: { flexDirection: 'row', flexWrap: 'wrap', rowGap: 12, marginBottom: 4 },
  cell: { width: '33.33%', flexGrow: 1, paddingRight: 6 },
  cellValue: { fontSize: fs.section, fontWeight: fw.semibold },
  cellLabel: { fontSize: fs.meta, fontWeight: fw.semibold, marginTop: 2 },
  chartHead: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 14, marginBottom: 8 },
  chartTitle: { fontSize: fs.label, fontWeight: fw.semibold },
  bars: { flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', gap: 6 },
  barCol: { flex: 1, alignItems: 'center', justifyContent: 'flex-end', gap: 4 },
  bar: { width: '70%', borderRadius: 6 },
  barLabel: { color: '#6B7280', fontSize: fs.meta, fontWeight: fw.semibold },
  alert: { flexDirection: 'row', alignItems: 'center', gap: 10, borderRadius: 14, borderWidth: 1, paddingHorizontal: 12, paddingVertical: 10, marginBottom: 12 },
  alertText: { flex: 1, fontSize: fs.secondary, fontWeight: fw.semibold },
  alertGo: { fontSize: fs.label, fontWeight: fw.semibold },
  perf: { flexDirection: 'row', flexWrap: 'wrap', rowGap: 10, columnGap: 8 },
  perfTile: { width: '31%', flexGrow: 1, borderRadius: 16, backgroundColor: '#F7FBF9', paddingVertical: 10, paddingHorizontal: 10 },
  perfIcon: { width: 26, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
  perfValue: { fontSize: fs.section, fontWeight: fw.semibold, marginTop: 6 },
  perfLabel: { fontSize: fs.meta, fontWeight: fw.semibold, marginTop: 2 },
  quick: { flexDirection: 'row', gap: 10 },
  quickTile: { flex: 1, alignItems: 'center', borderRadius: 18, paddingVertical: 12, borderWidth: 1, borderColor: '#E3EFE8' },
  quickIcon: { width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center' },
  quickText: { fontSize: fs.label, fontWeight: fw.semibold, marginTop: 6 },
});
