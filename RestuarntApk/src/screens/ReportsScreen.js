import React, { useMemo, useState } from 'react';
import { useVocab } from '../utils/vertical';
import { View, StyleSheet, ScrollView, RefreshControl } from 'react-native';
import { fs, fw } from '../theme/typography';
import AppText from '../components/AppText';
import { radius, useTheme } from '../theme';
import ReportFilter, { useReport } from '../components/ReportFilter';
import {
  BarChart,
  ChangeBadge,
  EmptyBox,
  ErrorBox,
  PercentRow,
  ReportSkeleton,
  num,
  rupee,
} from '../components/ReportParts';

const pretty = s => String(s || '').replace(/_/g, ' ').replace(/^./, c => c.toUpperCase());

export default function ReportsScreen() {
  const { colors } = useTheme();
  const { isQc } = useVocab();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const { filter, setFilter, data, status, error, reload } = useReport({ range: 'week', outlet: 'all' });
  const [refreshing, setRefreshing] = useState(false);

  const onRefresh = () => {
    setRefreshing(true);
    reload();
    setTimeout(() => setRefreshing(false), 600);
  };

  const t = data?.totals;
  const change = data?.change || {};
  const outlets = data?.outlets || [];
  const byOutlet = [...(data?.byOutlet || [])].sort((a, b) => (b.sales || 0) - (a.sales || 0));
  const hasOrders = !!t && t.orders > 0;

  return (
    <ScrollView
      style={styles.container}
      showsVerticalScrollIndicator={false}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} colors={[colors.primary]} />}
    >
      <ReportFilter value={filter} onChange={setFilter} outlets={outlets} />

      {status === 'loading' && <ReportSkeleton />}
      {status === 'error' && <ErrorBox message={error} onRetry={reload} />}

      {status === 'ready' && t && !hasOrders && <EmptyBox />}

      {status === 'ready' && hasOrders && (
        <>
          <View style={styles.metricsGrid}>
            <View style={styles.metricCard}>
              <AppText style={styles.metricLabel}>Sales</AppText>
              <AppText style={styles.metricValue}>{rupee(t.sales)}</AppText>
              <ChangeBadge value={change.sales} />
            </View>
            <View style={styles.metricCard}>
              <AppText style={styles.metricLabel}>Orders</AppText>
              <AppText style={styles.metricValue}>{num(t.orders)}</AppText>
              <ChangeBadge value={change.orders} />
            </View>
            <View style={styles.metricCard}>
              <AppText style={styles.metricLabel}>Avg order value</AppText>
              <AppText style={styles.metricValue}>{rupee(t.avgOrderValue)}</AppText>
              <AppText style={styles.metricSub}>Per delivered order</AppText>
            </View>
            <View style={styles.metricCard}>
              <AppText style={styles.metricLabel}>Cancellation rate</AppText>
              <AppText style={styles.metricValue}>{(Number(t.cancellationRate) || 0).toFixed(1)}%</AppText>
              <AppText style={styles.metricSub}>{num(t.cancelled)} cancelled</AppText>
            </View>
          </View>

          <View style={styles.earnStrip}>
            <View style={styles.earnCol}>
              <AppText style={styles.metricLabel}>Platform commission</AppText>
              <AppText style={styles.earnValue}>{rupee(t.commission)}</AppText>
            </View>
            <View style={styles.earnDivider} />
            <View style={styles.earnCol}>
              <AppText style={styles.metricLabel}>Your earnings</AppText>
              <AppText style={[styles.earnValue, { color: colors.success }]}>{rupee(t.earnings)}</AppText>
              <ChangeBadge value={change.earnings} />
            </View>
          </View>

          {Math.abs(t.other || 0) >= 0.01 && (
            <AppText style={[styles.metricSub, { marginTop: 12, marginBottom: 8 }]}>
              Earnings = sales − commission {t.other > 0 ? '+' : '−'} {rupee(Math.abs(t.other))} packaging, tax and discounts.
            </AppText>
          )}

          <AppText style={styles.sectionTitle}>Sales</AppText>
          <View style={styles.card}>
            <BarChart series={data.series || []} valueKey="sales" granularity={data.period?.granularity} />
          </View>

          <AppText style={styles.sectionTitle}>Top Selling Items</AppText>
          <View style={styles.card}>
            {(data.topItems || []).length === 0 && <AppText style={styles.muted}>No items sold.</AppText>}
            {(data.topItems || []).map((it, i) => (
              <PercentRow
                key={`${it.name}-${i}`}
                title={`${i + 1}. ${it.name}`}
                right={rupee(it.revenue)}
                percent={it.percent}
                sub={`${num(it.quantity)} sold, ${Math.round(it.percent || 0)}% of item sales`}
              />
            ))}
          </View>

          <AppText style={styles.sectionTitle}>Peak Hours</AppText>
          <View style={styles.card}>
            {(data.peakHours || []).length === 0 && <AppText style={styles.muted}>No data</AppText>}
            {(data.peakHours || []).map(h => (
              <PercentRow key={h.hour} title={h.label} right={`${num(h.orders)} orders`} percent={h.percent} color={colors.warning} />
            ))}
          </View>

          <AppText style={styles.sectionTitle}>How Customers Paid</AppText>
          <View style={styles.card}>
            {(data.paymentMix || []).length === 0 && <AppText style={styles.muted}>No data</AppText>}
            {(data.paymentMix || []).map(p => (
              <PercentRow key={p.method} title={pretty(p.method)} right={`${Math.round(p.percent || 0)}%`} percent={p.percent} sub={`${num(p.orders)} orders`} color={colors.info} />
            ))}
          </View>

          {!isQc && byOutlet.length > 0 && (
            <>
              <AppText style={styles.sectionTitle}>Outlet-wise</AppText>
              <View style={styles.card}>
                {byOutlet.map((o, i) => (
                  <View key={o.id} style={[styles.outletRow, i > 0 && styles.outletRowBorder]}>
                    <View style={{ flex: 1 }}>
                      <AppText style={styles.outletName} numberOfLines={1}>{i + 1}. {o.name}</AppText>
                      <AppText style={styles.muted}>{num(o.orders)} orders, earnings {rupee(o.earnings)}</AppText>
                    </View>
                    <AppText style={styles.outletSales}>{rupee(o.sales)}</AppText>
                  </View>
                ))}
              </View>
            </>
          )}
        </>
      )}

      <View style={{ height: 40 }} />
    </ScrollView>
  );
}

const createStyles = colors =>
  StyleSheet.create({
    container: { flex: 1, backgroundColor: colors.bg, paddingHorizontal: 16, paddingTop: 12 },
    metricsGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginBottom: 12 },
    metricCard: {
      width: '48%',
      flexGrow: 1,
      backgroundColor: colors.surface,
      padding: 14,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: colors.cardBorder,
    },
    metricLabel: { color: colors.textSecondary, fontSize: fs.label, fontWeight: fw.semibold },
    metricValue: { color: colors.text, fontSize: fs.amount, fontWeight: fw.bold, marginTop: 3 },
    metricSub: { color: colors.textMuted, fontSize: fs.label, marginTop: 4 },
    earnStrip: {
      flexDirection: 'row',
      backgroundColor: colors.surface,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: colors.cardBorder,
      padding: 14,
      marginBottom: 20,
    },
    earnCol: { flex: 1 },
    earnDivider: { width: 1, backgroundColor: colors.borderLight, marginHorizontal: 12 },
    earnValue: { color: colors.text, fontSize: fs.amount, fontWeight: fw.bold, marginTop: 3 },
    sectionTitle: { color: colors.textMuted, fontSize: fs.label, fontWeight: fw.semibold, letterSpacing: 0.8, marginBottom: 10 },
    card: {
      backgroundColor: colors.surface,
      padding: 14,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: colors.cardBorder,
      marginBottom: 20,
    },
    muted: { color: colors.textSecondary, fontSize: fs.label, marginTop: 2 },
    outletRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 10 },
    outletRowBorder: { borderTopWidth: 1, borderTopColor: colors.borderLight },
    outletName: { color: colors.text, fontSize: fs.secondary, fontWeight: fw.semibold },
    outletSales: { color: colors.text, fontSize: fs.body, fontWeight: fw.semibold, marginLeft: 10 },
  });
