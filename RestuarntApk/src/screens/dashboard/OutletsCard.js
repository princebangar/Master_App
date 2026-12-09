import React, { useMemo, useRef, useState } from 'react';
import { View, StyleSheet, TouchableOpacity } from 'react-native';
import { fs, fw } from '../../theme/typography';
import AppText from '../../components/AppText';
import { useTheme } from '../../theme';
import { useRestaurant } from '../../context/RestaurantContext';

const money = n => `₹${(Number(n) || 0).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;

// Multi-outlet glance: today's numbers per approved outlet, tap a row to switch to it
export default function OutletsCard() {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const { outletsSummary, switchToOutlet, viewAll } = useRestaurant();
  const [busyId, setBusyId] = useState(null);
  const lock = useRef(false);

  const all = outletsSummary?.outlets || [];
  const totals = outletsSummary?.totals;
  // Nothing to compare with one outlet, and no zeros while the summary has not answered
  if (all.length < 2 || !totals) return null;

  const rows = all.filter(o => o.status === 'approved');

  const open = async o => {
    if (lock.current || (o.current && !viewAll)) return;
    lock.current = true;
    setBusyId(o.id);
    try {
      await switchToOutlet(o.id);
    } finally {
      lock.current = false;
      setBusyId(null);
    }
  };

  return (
    <View style={styles.card}>
      <AppText style={styles.title}>All outlets today</AppText>
      <AppText style={styles.totals}>
        {money(totals.revenueToday)} · {totals.ordersToday} {totals.ordersToday === 1 ? 'order' : 'orders'} · {totals.waiting} waiting
      </AppText>

      {rows.map((o, i) => {
        const name = o.outletName || o.name;
        const live = o.isAcceptingOrders;
        return (
          <TouchableOpacity
            key={o.id}
            style={[styles.row, i === 0 && { borderTopWidth: 0 }, busyId === o.id && { opacity: 0.6 }]}
            onPress={() => open(o)}
            disabled={(o.current && !viewAll) || !!busyId}
            activeOpacity={0.8}
            accessibilityRole="button"
            accessibilityLabel={o.current && !viewAll ? `${name}, open now` : `Switch to ${name}`}
          >
            <View style={styles.line}>
              <View style={[styles.dot, { backgroundColor: live ? colors.success : colors.danger }]} />
              <AppText style={styles.name} numberOfLines={2}>{name}</AppText>
              <AppText style={styles.figure} numberOfLines={1}>
                {o.ordersToday || 0} {o.ordersToday === 1 ? 'order' : 'orders'} · {money(o.revenueToday)}
              </AppText>
            </View>
            {(o.waiting > 0 || o.current || !live) && (
              <View style={styles.chips}>
                {o.waiting > 0 && (
                  <View style={styles.waitPill}>
                    <AppText style={styles.waitText}>{o.waiting} waiting</AppText>
                  </View>
                )}
                {o.current && (
                  <View style={styles.nowPill}>
                    <AppText style={styles.nowText}>Open now</AppText>
                  </View>
                )}
                {!live && (
                  <View style={styles.offPill}>
                    <AppText style={styles.offText}>Offline</AppText>
                  </View>
                )}
              </View>
            )}
          </TouchableOpacity>
        );
      })}
    </View>
  );
}

const createStyles = colors => StyleSheet.create({
  card: { backgroundColor: colors.cardBg, borderRadius: 20, padding: 16, borderWidth: 1, borderColor: colors.cardBorder, marginBottom: 16 },
  title: { color: colors.text, fontSize: fs.section, fontWeight: fw.semibold },
  totals: { color: colors.textSecondary, fontSize: fs.body, marginTop: 3, marginBottom: 6 },
  row: { minHeight: 48, paddingVertical: 10, borderTopWidth: 1, borderTopColor: colors.borderLight },
  line: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  dot: { width: 10, height: 10, borderRadius: 5 },
  name: { flex: 1, color: colors.text, fontSize: fs.section, fontWeight: fw.semibold },
  figure: { color: colors.textSecondary, fontSize: fs.body, fontWeight: fw.semibold },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 6, marginLeft: 20 },
  offPill: { backgroundColor: colors.dangerLight, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999 },
  offText: { color: colors.danger, fontSize: fs.secondary, fontWeight: fw.semibold },
  waitPill: { backgroundColor: colors.warningLight, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999 },
  waitText: { color: colors.warning, fontSize: fs.secondary, fontWeight: fw.semibold },
  nowPill: { backgroundColor: colors.primaryLight, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999 },
  nowText: { color: colors.primary, fontSize: fs.secondary, fontWeight: fw.semibold },
});
