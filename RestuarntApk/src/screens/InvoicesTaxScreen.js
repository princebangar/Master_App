import React, { useMemo, useState, useCallback, useEffect } from 'react';
import { View, StyleSheet, ScrollView, TouchableOpacity, RefreshControl } from 'react-native';
import { fs, fw } from '../theme/typography';
import AppText from '../components/AppText';
import { Receipt, FileText, AlertCircle } from 'lucide-react-native';
import { radius, useTheme } from '../theme';
import { useRestaurant } from '../context/RestaurantContext';
import { Skeleton, SkeletonScreen } from '../components/Skeleton';

export default function InvoicesTaxScreen() {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const { invoices, profile, sections, reloadSection } = useRestaurant();
  const [refreshing, setRefreshing] = useState(false);
  const state = sections?.invoices;
  const list = invoices || [];

  const retry = useCallback(() => reloadSection?.invoices?.(), [reloadSection]);
  // read again on every open: an order delivered since the last visit changes this month's figures
  useEffect(() => { reloadSection?.invoices?.(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try { await reloadSection?.invoices?.(); } finally { setRefreshing(false); }
  }, [reloadSection]);

  const stats = inv => [
    ['Orders', String(inv.orders ?? 0), null],
    ['Gross sales', inv.grossSales, null],
    ['Commission', inv.commission, null],
    ...(inv.other ? [['Packaging, tax & discounts', inv.other, null]] : []),
    ['Net earnings', inv.netEarnings, colors.success],
  ];

  return (
    <ScrollView
      style={styles.container}
      showsVerticalScrollIndicator={false}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} colors={[colors.primary]} tintColor={colors.primary} />}
    >
      <View style={styles.profileCard}>
        <View style={styles.iconBox}>
          <Receipt color={colors.primary} size={22} />
        </View>
        <View style={{ flex: 1, marginLeft: 12 }}>
          <AppText style={styles.profileTitle}>GST & Tax Registration</AppText>
          <AppText style={styles.gstText}>GSTIN: {profile?.gstNumber || 'Not added'}</AppText>
          <AppText style={styles.fssaiText}>FSSAI licence: {profile?.fssaiNumber || 'Not added'}</AppText>
        </View>
      </View>

      <AppText style={styles.sectionTitle}>Monthly Statements</AppText>

      {state === 'loading' && (
        <SkeletonScreen label="Loading statements">
          {[1, 2, 3].map(n => (
            <View key={n} style={styles.invoiceCard}>
              <Skeleton width={120} height={13} radius={4} />
              <View style={{ height: 14 }} />
              <Skeleton height={12} radius={4} />
              <View style={{ height: 10 }} />
              <Skeleton width="70%" height={12} radius={4} />
            </View>
          ))}
        </SkeletonScreen>
      )}

      {state === 'error' && (
        <View style={styles.stateBox}>
          <AlertCircle color={colors.danger} size={28} />
          <AppText style={styles.stateTitle}>Could not load statements.</AppText>
          <TouchableOpacity style={styles.retryBtn} onPress={retry} accessibilityRole="button" accessibilityLabel="Try again">
            <AppText style={styles.retryText}>Try again</AppText>
          </TouchableOpacity>
        </View>
      )}

      {state === 'ready' && list.length === 0 && (
        <View style={styles.stateBox}>
          <FileText color={colors.textMuted} size={28} />
          <AppText style={styles.stateTitle}>No statements yet</AppText>
          <AppText style={styles.stateSub}>Monthly statements appear here once you receive orders.</AppText>
        </View>
      )}

      {state === 'ready' && list.map(inv => {
        const open = inv.status === 'open';
        return (
          <View key={inv.id} style={styles.invoiceCard}>
            <View style={styles.invTop}>
              <AppText style={styles.invMonth}>{inv.month}</AppText>
              <View style={[styles.chip, { backgroundColor: open ? colors.warningLight : colors.cardBg }]}>
                <AppText style={[styles.chipText, { color: open ? colors.warning : colors.textSecondary }]}>
                  {open ? 'In progress' : 'Closed'}
                </AppText>
              </View>
            </View>
            <View style={styles.grid}>
              {stats(inv).map(([label, val, color]) => (
                <View key={label} style={styles.gridItem}>
                  <AppText style={styles.gridLabel}>{label}</AppText>
                  <AppText style={[styles.gridVal, color && { color }]}>{val}</AppText>
                </View>
              ))}
            </View>
          </View>
        );
      })}

      <View style={{ height: 40 }} />
    </ScrollView>
  );
}

const createStyles = colors => StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.bg,
    paddingHorizontal: 16,
    paddingTop: 12,
  },
  profileCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surface,
    padding: 16,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.cardBorder,
    marginBottom: 16,
  },
  iconBox: {
    width: 42,
    height: 42,
    borderRadius: radius.sm,
    backgroundColor: colors.primaryLight,
    alignItems: 'center',
    justifyContent: 'center',
  },
  profileTitle: {
    color: colors.text,
    fontSize: fs.label,
    fontWeight: fw.semibold,
  },
  gstText: {
    color: colors.textSecondary,
    fontSize: fs.meta,
    fontWeight: fw.semibold,
    marginTop: 2,
  },
  fssaiText: {
    color: colors.textMuted,
    fontSize: fs.meta,
    marginTop: 1,
  },
  sectionTitle: {
    color: colors.textMuted,
    fontSize: fs.meta,
    fontWeight: fw.semibold,
    letterSpacing: 0.8,
    marginBottom: 10,
  },
  invoiceCard: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    padding: 14,
    borderWidth: 1,
    borderColor: colors.cardBorder,
    marginBottom: 12,
  },
  invTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingBottom: 10,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderLight,
  },
  invMonth: {
    color: colors.text,
    fontSize: fs.label,
    fontWeight: fw.semibold,
  },
  invId: {
    color: colors.textMuted,
    fontSize: fs.meta,
    marginTop: 1,
  },
  chip: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: radius.pill },
  chipText: { fontSize: fs.meta, fontWeight: fw.semibold },
  stateBox: { alignItems: 'center', paddingVertical: 36, paddingHorizontal: 20, gap: 8 },
  stateTitle: { color: colors.text, fontSize: fs.secondary, fontWeight: fw.semibold, textAlign: 'center' },
  stateSub: { color: colors.textMuted, fontSize: fs.meta, textAlign: 'center' },
  retryBtn: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 20, borderRadius: radius.sm, backgroundColor: colors.primary, marginTop: 4 },
  retryText: { color: colors.white, fontSize: fs.label, fontWeight: fw.semibold },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    marginTop: 10,
  },
  gridItem: {
    width: '50%',
    paddingVertical: 6,
  },
  gridLabel: {
    color: colors.textMuted,
    fontSize: fs.meta,
    fontWeight: fw.semibold,
  },
  gridVal: {
    color: colors.text,
    fontSize: fs.meta,
    fontWeight: fw.semibold,
    marginTop: 2,
  },
});

