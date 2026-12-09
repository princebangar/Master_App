import React, { useMemo, useState } from 'react';
import { useVocab } from '../utils/vertical';
import { View, StyleSheet, ScrollView, RefreshControl } from 'react-native';
import AppText from '../components/AppText';
import { Clock } from 'lucide-react-native';
import { radius, useTheme } from '../theme';
import { useRestaurant } from '../context/RestaurantContext';
import ReportFilter, { useReport } from '../components/ReportFilter';
import {
  BarChart,
  EmptyBox,
  ErrorBox,
  PercentRow,
  ReportSkeleton,
  num,
} from '../components/ReportParts';
import { fs, fw } from '../theme/typography';

const pretty = s => String(s || '').replace(/_/g, ' ').replace(/^./, c => c.toUpperCase());

export default function AnalyticsScreen() {
  const { colors } = useTheme();
  const { isQc } = useVocab();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const { insights } = useRestaurant();
  const { filter, setFilter, data, status, error, reload } = useReport({ range: 'week', outlet: 'all' });
  const [refreshing, setRefreshing] = useState(false);

  const onRefresh = () => {
    setRefreshing(true);
    reload();
    setTimeout(() => setRefreshing(false), 600);
  };

  const t = data?.totals;
  const hasOrders = !!t && t.orders > 0;
  const prep = insights?.avgPrepMinutes;
  const accept = insights?.acceptanceRate;
  const showFulfilment = prep != null || accept != null;
  const peak = data?.peakHours || [];
  const topHour = peak.length ? peak.reduce((a, b) => (b.orders > a.orders ? b : a), peak[0]) : null;

  return (
    <ScrollView
      style={styles.container}
      showsVerticalScrollIndicator={false}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} colors={[colors.primary]} />}
    >
      <ReportFilter value={filter} onChange={setFilter} outlets={data?.outlets || []} />

      {status === 'loading' && <ReportSkeleton />}
      {status === 'error' && <ErrorBox message={error} onRetry={reload} />}
      {status === 'ready' && t && !hasOrders && <EmptyBox />}

      {status === 'ready' && hasOrders && (
        <>
          <View style={styles.row}>
            <View style={styles.statCard}>
              <AppText style={styles.statLabel}>Cancellation rate</AppText>
              <AppText style={[styles.statValue, Number(t.cancellationRate) > 10 && { color: colors.danger }]}>
                {(Number(t.cancellationRate) || 0).toFixed(1)}%
              </AppText>
              <AppText style={styles.statSub}>{num(t.cancelled)} cancelled</AppText>
            </View>
            <View style={styles.statCard}>
              <AppText style={styles.statLabel}>Busiest hour</AppText>
              <AppText style={styles.statValue} numberOfLines={1}>{topHour ? topHour.label : '--'}</AppText>
              <AppText style={styles.statSub}>{topHour ? `${num(topHour.orders)} ${topHour.orders === 1 ? 'order' : 'orders'}` : 'No data'}</AppText>
            </View>
          </View>

          {showFulfilment && (
            <View style={styles.card}>
              <View style={styles.cardHead}>
                <Clock color={colors.primary} size={20} />
                <AppText style={styles.cardTitle}>{isQc ? 'Order fulfilment' : 'Kitchen fulfilment'}</AppText>
              </View>
              <View style={styles.row}>
                {prep != null && (
                  <View style={styles.effBox}>
                    <AppText style={styles.statLabel}>{isQc ? 'Avg packing time' : 'Avg prep time'}</AppText>
                    <AppText style={styles.statValue}>{Math.round(prep)} min</AppText>
                  </View>
                )}
                {accept != null && (
                  <View style={styles.effBox}>
                    <AppText style={styles.statLabel}>Acceptance rate</AppText>
                    <AppText style={styles.statValue}>{Math.round(accept)}%</AppText>
                  </View>
                )}
              </View>
            </View>
          )}

          <AppText style={styles.sectionTitle}>Orders Trend</AppText>
          <View style={styles.card}>
            <BarChart series={data.series || []} valueKey="orders" granularity={data.period?.granularity} format={n => `${num(n)} ${n === 1 ? 'order' : 'orders'}`} />
          </View>

          <AppText style={styles.sectionTitle}>Peak Hours</AppText>
          <View style={styles.card}>
            {peak.length === 0 && <AppText style={styles.statSub}>No data</AppText>}
            {peak.map(h => (
              <PercentRow
                key={h.hour}
                title={h.label}
                right={`${Math.round(h.percent || 0)}%`}
                percent={h.percent}
                sub={`${num(h.orders)} ${h.orders === 1 ? 'order' : 'orders'}`}
                color={h === topHour ? colors.danger : colors.primary}
              />
            ))}
          </View>

          <AppText style={styles.sectionTitle}>Payment Modes</AppText>
          <View style={styles.card}>
            {(data.paymentMix || []).length === 0 && <AppText style={styles.statSub}>No data</AppText>}
            {(data.paymentMix || []).map(p => (
              <PercentRow key={p.method} title={pretty(p.method)} right={`${Math.round(p.percent || 0)}%`} percent={p.percent} sub={`${num(p.orders)} ${p.orders === 1 ? 'order' : 'orders'}`} color={colors.info} />
            ))}
          </View>
        </>
      )}

      <View style={{ height: 40 }} />
    </ScrollView>
  );
}

const createStyles = colors =>
  StyleSheet.create({
    container: { flex: 1, backgroundColor: colors.bg, paddingHorizontal: 16, paddingTop: 12 },
    row: { flexDirection: 'row', gap: 10, marginBottom: 14 },
    statCard: {
      flex: 1,
      backgroundColor: colors.surface,
      padding: 14,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: colors.cardBorder,
    },
    effBox: {
      flex: 1,
      backgroundColor: colors.cardBg,
      padding: 12,
      borderRadius: radius.sm,
      borderWidth: 1,
      borderColor: colors.cardBorder,
    },
    statLabel: { color: colors.textSecondary, fontSize: fs.label, fontWeight: fw.semibold },
    statValue: { color: colors.text, fontSize: fs.amount, fontWeight: fw.bold, marginTop: 3 },
    statSub: { color: colors.textMuted, fontSize: fs.label, marginTop: 4 },
    sectionTitle: { color: colors.textMuted, fontSize: fs.label, fontWeight: fw.semibold, letterSpacing: 0.8, marginBottom: 10 },
    card: {
      backgroundColor: colors.surface,
      padding: 14,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: colors.cardBorder,
      marginBottom: 20,
    },
    cardHead: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 12 },
    cardTitle: { color: colors.text, fontSize: fs.body, fontWeight: fw.semibold },
  });
