import React, { useEffect, useMemo, useRef, useState } from 'react';
import { View, StyleSheet, TouchableOpacity, ActivityIndicator } from 'react-native';
import AppText from '../../components/AppText';
import { ShoppingBag, Store, PackageX, FileWarning } from 'lucide-react-native';
import { radius, useTheme } from '../../theme';
import { useRestaurant } from '../../context/RestaurantContext';
import { useVocab } from '../../utils/vertical';
import { fs, fw } from '../../theme/typography';
import { useMint } from '../../components/InvKit';

const MAX_ORDERS = 2;
const SLOW_MS = 3 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

// "2x Biryani, 1x Raita" (first two dishes, then "+N more")
const itemSummary = (items = []) => {
  const head = items.slice(0, 2).map(it => `${it.qty}x ${it.name}`).join(', ');
  return items.length > 2 ? `${head} +${items.length - 2} more` : head;
};

const waitedText = ms => {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
};

export default function ActionStrip({ onNavigate }) {
  const { colors } = useTheme();
  const mint = useMint();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const { profile, orders, acceptOrder, rejectOrder, outlet, menuItems, insights, loaded } = useRestaurant();
  const V = useVocab();

  // Tick every 15s so the waiting time stays fresh
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 15000);
    return () => clearInterval(t);
  }, []);

  // Orders with a call in flight (state for the disabled look, ref to block a second tap in the same frame)
  const [busy, setBusy] = useState({});
  const busyRef = useRef({});
  const act = async (id, fn) => {
    if (busyRef.current[id]) return;
    busyRef.current[id] = true;
    setBusy(b => ({ ...b, [id]: true }));
    try {
      await fn(id);
    } finally {
      busyRef.current[id] = false;
      setBusy(b => ({ ...b, [id]: false }));
    }
  };

  const newOrders = loaded.orders ? orders.filter(o => o.orderStatus === 'new') : [];

  const setupMissing = outlet && outlet.loaded && !outlet.complete;

  // Best sellers that are switched off
  const soldOutTop = useMemo(() => {
    if (!loaded.menu || !loaded.insights || !insights || !insights.topItems) return [];
    const off = new Set(menuItems.filter(m => !m.inStock).map(m => String(m.name || '').trim().toLowerCase()));
    return insights.topItems.filter(t => off.has(String(t.name || '').trim().toLowerCase())).map(t => t.name);
  }, [loaded.menu, loaded.insights, insights, menuItems]);

  // FSSAI: expired, or inside the next 30 days
  let fssai = null;
  if (profile && profile.fssaiExpiry) {
    const d = new Date(profile.fssaiExpiry);
    if (!isNaN(d.getTime())) {
      const days = Math.ceil((d.getTime() - now) / DAY_MS);
      const dateText = d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
      if (days < 0) fssai = { tone: 'danger', title: `FSSAI licence expired on ${dateText}` };
      else if (days <= 30) fssai = { tone: 'warning', title: `FSSAI licence expires in ${days} ${days === 1 ? 'day' : 'days'}` };
    }
  }

  const shown = newOrders.slice(0, MAX_ORDERS);

  // The non-order alerts share one card, one row each
  const rows = [];
  if (setupMissing) rows.push({ key: 'setup', Icon: Store, tone: 'info', title: `Finish your ${V.outlet} to get orders`, sub: (outlet.missing || []).slice(0, 3).join(', '), button: 'Complete setup', onPress: () => onNavigate('outletEdit', profile.id) });
  if (soldOutTop.length > 0) rows.push({ key: 'stock', Icon: PackageX, tone: 'warning', title: `${soldOutTop.length} best ${soldOutTop.length === 1 ? 'seller is' : 'sellers are'} sold out`, sub: soldOutTop.join(', '), button: 'Open stock', onPress: () => onNavigate('inventory') });
  if (profile && profile.documentReview?.status === 'rejected') rows.push({ key: 'docs', Icon: FileWarning, tone: 'danger', title: 'Documents not approved', sub: profile.documentReview.reason || 'Fix them and send again.', button: 'Fix & resend', onPress: () => onNavigate('documents') });
  if (fssai) rows.push({ key: 'fssai', Icon: FileWarning, tone: fssai.tone, title: fssai.title, button: 'Update', label: 'Update documents', onPress: () => onNavigate('documents') });

  if (shown.length === 0 && rows.length === 0) return null;

  return (
    <View style={styles.wrap}>
      {shown.length > 0 && (
        <View style={[styles.card, { borderColor: colors.danger }]}>
          <View style={styles.headRow}>
            <ShoppingBag color={colors.danger} size={18} />
            <AppText style={styles.headTitle}>{newOrders.length} new {newOrders.length === 1 ? 'order' : 'orders'}</AppText>
            {newOrders.length > MAX_ORDERS && (
              <TouchableOpacity
                onPress={() => onNavigate('orders')}
                hitSlop={{ top: 12, bottom: 12, left: 12, right: 8 }}
                accessibilityRole="button"
                accessibilityLabel={`View all ${newOrders.length} new orders`}
              >
                <AppText style={[styles.link, { color: mint.main }]}>View all</AppText>
              </TouchableOpacity>
            )}
          </View>
          {shown.map(ord => {
            const waited = ord.createdAtIso ? now - new Date(ord.createdAtIso).getTime() : 0;
            const slow = waited > SLOW_MS;
            const timeColor = waited > SLOW_MS * 2 ? colors.danger : slow ? colors.warning : colors.textSecondary;
            const inFlight = !!busy[ord.id];
            const who = ord.customerName || 'customer';
            return (
              <View key={ord.id} style={styles.orderBlock}>
                <View style={styles.row}>
                  <View style={styles.flex}>
                    <AppText style={styles.name} numberOfLines={1}>{who}</AppText>
                    <AppText style={styles.sub} numberOfLines={1}>{itemSummary(ord.items)}</AppText>
                    {/* the waiting time on its own line so a long dish list never cuts it off */}
                    <AppText style={[styles.sub, { color: timeColor, fontWeight: slow ? '800' : '600' }]} numberOfLines={1}>Waiting {waitedText(waited)}</AppText>
                  </View>
                  <AppText style={styles.amount}>₹{ord.totalAmount}</AppText>
                </View>
                <View style={styles.btnRow}>
                  <TouchableOpacity
                    style={[styles.rejectBtn, inFlight && styles.disabled]}
                    disabled={inFlight}
                    onPress={() => act(ord.id, rejectOrder)}
                    activeOpacity={0.8}
                    accessibilityRole="button"
                    accessibilityLabel={`Reject order from ${who}`}
                    accessibilityState={{ disabled: inFlight }}
                  >
                    <AppText style={styles.rejectText}>Reject</AppText>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.acceptBtn, inFlight && styles.disabled]}
                    disabled={inFlight}
                    onPress={() => act(ord.id, acceptOrder)}
                    activeOpacity={0.85}
                    accessibilityRole="button"
                    accessibilityLabel={`Accept order from ${who}`}
                    accessibilityState={{ disabled: inFlight, busy: inFlight }}
                  >
                    {inFlight ? <ActivityIndicator color="#FFFFFF" /> : <AppText style={styles.acceptText}>Accept</AppText>}
                  </TouchableOpacity>
                </View>
              </View>
            );
          })}
        </View>
      )}

      {rows.length > 0 && (
        <View style={[styles.card, { borderColor: colors.cardBorder, paddingVertical: 4 }]}>
          {rows.map((r, i) => (
            <View key={r.key} style={[styles.noticeRow, i > 0 && styles.divider]}>
              <View style={[styles.iconBox, { backgroundColor: colors[`${r.tone}Light`] }]}>
                <r.Icon color={colors[r.tone]} size={16} />
              </View>
              <View style={styles.flex}>
                <AppText style={styles.noticeTitle} numberOfLines={2}>{r.title}</AppText>
                {r.sub ? <AppText style={styles.noticeSub} numberOfLines={1}>{r.sub}</AppText> : null}
              </View>
              <TouchableOpacity
                style={[styles.pill, { backgroundColor: r.tone === 'info' ? mint.main : colors[r.tone] }]}
                onPress={r.onPress}
                hitSlop={{ top: 5, bottom: 5, left: 4, right: 4 }}
                activeOpacity={0.85}
                accessibilityRole="button"
                accessibilityLabel={r.label || r.button}
              >
                <AppText style={styles.pillText}>{r.button}</AppText>
              </TouchableOpacity>
            </View>
          ))}
        </View>
      )}
    </View>
  );
}

const createStyles = colors => StyleSheet.create({
  wrap: { gap: 10, marginBottom: 14 },
  card: { backgroundColor: colors.cardBg, borderRadius: 20, borderWidth: 1, paddingHorizontal: 14, paddingVertical: 10 },
  flex: { flex: 1 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  headRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  headTitle: { flex: 1, color: colors.danger, fontSize: fs.body, fontWeight: fw.semibold },
  link: { color: colors.primary, fontSize: fs.label, fontWeight: fw.semibold },
  orderBlock: { paddingTop: 10, marginTop: 10, borderTopWidth: 1, borderTopColor: colors.borderLight },
  name: { color: colors.text, fontSize: fs.body, fontWeight: fw.semibold },
  sub: { color: colors.textSecondary, fontSize: fs.label, marginTop: 1 },
  amount: { color: colors.text, fontSize: fs.cardTitle, fontWeight: fw.semibold },
  btnRow: { flexDirection: 'row', gap: 10, marginTop: 8 },
  rejectBtn: { flex: 1, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center', borderWidth: 1.5, borderColor: colors.danger },
  rejectText: { color: colors.danger, fontSize: fs.secondary, fontWeight: fw.semibold },
  acceptBtn: { flex: 1.4, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.primary },
  acceptText: { color: '#FFFFFF', fontSize: fs.secondary, fontWeight: fw.semibold },
  disabled: { opacity: 0.5 },
  noticeRow: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 52, paddingVertical: 8 },
  divider: { borderTopWidth: 1, borderTopColor: colors.borderLight },
  iconBox: { width: 28, height: 28, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  noticeTitle: { color: colors.text, fontSize: fs.secondary, fontWeight: fw.semibold },
  noticeSub: { color: colors.textSecondary, fontSize: fs.label, marginTop: 1 },
  pill: { height: 30, paddingHorizontal: 12, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center' },
  pillText: { color: '#FFFFFF', fontSize: fs.secondary, fontWeight: fw.semibold },
});
