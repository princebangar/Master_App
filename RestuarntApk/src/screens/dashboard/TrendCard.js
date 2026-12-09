import React, { useMemo } from 'react';
import { View, StyleSheet, TouchableOpacity } from 'react-native';
import AppText from '../../components/AppText';
import { Star, ChevronRight } from 'lucide-react-native';
import { useTheme } from '../../theme';
import { useRestaurant } from '../../context/RestaurantContext';
import { Skeleton } from '../../components/Skeleton';
import { fs, lh, fw } from '../../theme/typography';

const money = n => `₹${(Number(n) || 0).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
const CHART_H = 96;
const SPARK_H = 28;

// Last 7 days: earnings bars, best sellers, busiest hours and the rating line
export default function TrendCard({ onNavigate }) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const { earnings, profile, insights, loaded, loadStatus } = useRestaurant();

  const loading = loadStatus === 'loading';
  const chartPending = loading || !loaded.earnings;
  const insightsPending = loading || !loaded.insights || !insights;

  const series = earnings?.dailySeries || [];
  const total = series.reduce((s, d) => s + (d.earnings || 0), 0);
  const max = Math.max(0, ...series.map(d => d.earnings || 0));
  const avg = series.length ? Math.round(total / series.length) : 0;

  const top = (insights?.topItems || []).slice(0, 3);
  const peaks = (insights?.peakHours || []).slice(0, 3);
  const byHour = insights?.byHour || [];
  const maxHour = Math.max(0, ...byHour);

  const reviews = profile?.totalReviews || 0;

  return (
    <View style={styles.card}>
      <View style={styles.head}>
        <AppText style={styles.title}>Last 7 days</AppText>
        {chartPending ? (
          <Skeleton width={90} height={18} radius={5} />
        ) : (
          <View style={{ alignItems: 'flex-end' }}>
            <AppText style={styles.total}>{money(total)}</AppText>
            <AppText style={styles.avg}>avg {money(avg)}/day</AppText>
          </View>
        )}
      </View>

      {/* (a) bar chart */}
      {chartPending ? (
        <View style={[styles.bars, { marginTop: 14 }]}>
          {[0.5, 0.8, 0.4, 0.9, 0.6, 0.7, 0.55].map((h, i) => (
            <View key={i} style={styles.barCol}>
              <Skeleton width={22} height={CHART_H * h} radius={6} />
            </View>
          ))}
        </View>
      ) : max === 0 ? (
        <View style={styles.empty}>
          <AppText style={styles.emptyText}>No sales in the last 7 days yet.</AppText>
        </View>
      ) : (
        <View style={{ marginTop: 14 }}>
          <View
            style={styles.bars}
            accessible
            accessibilityLabel={`Earnings for the last 7 days, total ${money(total)}`}
          >
            {series.map((d, i) => {
              const isToday = i === series.length - 1;
              const isMax = (d.earnings || 0) === max;
              const h = Math.max(4, Math.round(((d.earnings || 0) / max) * CHART_H));
              return (
                <View key={d.date || i} style={styles.barCol}>
                  <AppText style={[styles.barTop, !isMax && { opacity: 0 }]} numberOfLines={1}>{money(max)}</AppText>
                  <View style={[styles.bar, { height: h, backgroundColor: isToday ? colors.primary : colors.primaryLight }]} />
                </View>
              );
            })}
          </View>
          <View style={styles.labels}>
            {series.map((d, i) => (
              <AppText
                key={d.date || i}
                style={[styles.dayLabel, i === series.length - 1 && { color: colors.primary, fontWeight: fw.bold }]}
              >
                {d.label}
              </AppText>
            ))}
          </View>
        </View>
      )}

      {/* (b) best sellers */}
      <View style={styles.divider} />
      <AppText style={styles.subTitle}>Best sellers</AppText>
      {insightsPending ? (
        [0, 1, 2].map(i => (
          <View key={i} style={styles.itemRow}>
            <Skeleton width={26} height={26} radius={13} />
            <Skeleton width={140} height={14} radius={5} style={{ flex: 1 }} />
            <Skeleton width={56} height={14} radius={5} />
          </View>
        ))
      ) : top.length === 0 ? (
        <AppText style={styles.muted}>Best sellers appear after your first delivered orders.</AppText>
      ) : (
        top.map((it, i) => (
          <View key={`${it.name}-${i}`} style={styles.itemRow}>
            <View style={styles.rank}><AppText style={styles.rankText}>{i + 1}</AppText></View>
            <View style={{ flex: 1 }}>
              <AppText style={styles.itemName} numberOfLines={1}>{it.name}</AppText>
              <AppText style={styles.itemSub}>{it.quantity} sold</AppText>
            </View>
            <AppText style={styles.itemRev}>{money(it.revenue)}</AppText>
          </View>
        ))
      )}

      {/* (c) busiest hours; skipped when empty */}
      {insightsPending ? (
        <>
          <View style={styles.divider} />
          <AppText style={styles.subTitle}>Busiest hours</AppText>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <Skeleton width={110} height={30} radius={15} />
            <Skeleton width={110} height={30} radius={15} />
          </View>
        </>
      ) : peaks.length > 0 ? (
        <>
          <View style={styles.divider} />
          <AppText style={styles.subTitle}>Busiest hours</AppText>
          <View style={styles.pills}>
            {peaks.map((p, i) => (
              <View key={`${p.hour}-${i}`} style={[styles.pill, i === 0 && { backgroundColor: colors.primaryLight }]}>
                <AppText style={[styles.pillText, i === 0 && { color: colors.primary }]}>
                  {i === 0 ? 'Peak ' : ''}{p.label} · {p.orders} {p.orders === 1 ? 'order' : 'orders'}
                </AppText>
              </View>
            ))}
          </View>
          {byHour.length === 24 && maxHour > 0 && (
            <View style={styles.spark} accessible accessibilityLabel="Orders by hour of the day">
              {byHour.map((v, h) => (
                <View
                  key={h}
                  style={{
                    flex: 1,
                    height: Math.max(2, Math.round((v / maxHour) * SPARK_H)),
                    borderRadius: 2,
                    backgroundColor: v === maxHour ? colors.primary : colors.primaryLight,
                  }}
                />
              ))}
            </View>
          )}
        </>
      ) : null}

      {/* rating line */}
      <View style={styles.divider} />
      <TouchableOpacity
        style={styles.ratingRow}
        onPress={() => onNavigate && onNavigate('reviews')}
        activeOpacity={0.8}
        accessibilityRole="button"
        accessibilityLabel={reviews > 0 ? `Rating ${profile.rating}, ${reviews} reviews` : 'No reviews yet'}
      >
        <Star color={reviews > 0 ? colors.warning : colors.textMuted} fill={reviews > 0 ? colors.warning : 'transparent'} size={18} />
        {reviews > 0 ? (
          <AppText style={styles.ratingText}>
            {profile.rating} <AppText style={styles.ratingSub}>({reviews} {reviews === 1 ? 'review' : 'reviews'})</AppText>
          </AppText>
        ) : (
          <AppText style={styles.ratingSub}>No reviews yet.</AppText>
        )}
        <View style={{ flex: 1 }} />
        <ChevronRight color={colors.textMuted} size={18} />
      </TouchableOpacity>
    </View>
  );
}

const createStyles = colors => StyleSheet.create({
  card: { backgroundColor: colors.cardBg, borderRadius: 20, padding: 16, borderWidth: 1, borderColor: colors.cardBorder, marginBottom: 16 },
  head: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' },
  title: { color: colors.text, fontSize: fs.section, fontWeight: fw.semibold },
  total: { color: colors.text, fontSize: fs.amount, fontWeight: fw.bold },
  avg: { color: colors.textSecondary, fontSize: fs.body, marginTop: 1 },
  bars: { flexDirection: 'row', alignItems: 'flex-end', height: CHART_H + 18, gap: 6 },
  barCol: { flex: 1, alignItems: 'center', justifyContent: 'flex-end' },
  bar: { width: '70%', maxWidth: 32, borderRadius: 6 },
  barTop: { color: colors.textSecondary, fontSize: fs.label, fontWeight: fw.semibold, marginBottom: 3, width: 60, textAlign: 'center' },
  labels: { flexDirection: 'row', gap: 6, marginTop: 6 },
  dayLabel: { flex: 1, textAlign: 'center', color: colors.textSecondary, fontSize: fs.body },
  empty: { alignItems: 'center', justifyContent: 'center', height: 96, marginTop: 14, borderRadius: 14, backgroundColor: colors.primaryLight },
  emptyText: { color: colors.textSecondary, fontSize: fs.cardTitle },
  divider: { height: 1, backgroundColor: colors.borderLight, marginVertical: 14 },
  subTitle: { color: colors.text, fontSize: fs.section, fontWeight: fw.semibold, marginBottom: 8 },
  muted: { color: colors.textMuted, fontSize: fs.body, lineHeight: lh.body },
  itemRow: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44 },
  rank: { width: 26, height: 26, borderRadius: 13, backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center' },
  rankText: { color: colors.primary, fontSize: fs.body, fontWeight: fw.semibold },
  itemName: { color: colors.text, fontSize: fs.section, fontWeight: fw.semibold },
  itemSub: { color: colors.textSecondary, fontSize: fs.body, marginTop: 1 },
  itemRev: { color: colors.text, fontSize: fs.section, fontWeight: fw.semibold },
  pills: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  pill: { backgroundColor: colors.borderLight, paddingHorizontal: 12, paddingVertical: 7, borderRadius: 999 },
  pillText: { color: colors.textSecondary, fontSize: fs.body, fontWeight: fw.semibold },
  spark: { flexDirection: 'row', alignItems: 'flex-end', height: SPARK_H, gap: 2, marginTop: 12 },
  ratingRow: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44 },
  ratingText: { color: colors.text, fontSize: fs.section, fontWeight: fw.semibold },
  ratingSub: { color: colors.textSecondary, fontSize: fs.body, fontWeight: fw.medium },
});
