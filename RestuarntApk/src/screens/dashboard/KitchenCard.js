import React, { useMemo } from 'react';
import { View, StyleSheet, TouchableOpacity } from 'react-native';
import AppText from '../../components/AppText';
import { ArrowRight, BellRing, CheckCircle2, Clock } from 'lucide-react-native';
import { radius, useTheme } from '../../theme';
import { useVocab } from '../../utils/vertical';
import { useRestaurant } from '../../context/RestaurantContext';
import { Skeleton } from '../../components/Skeleton';
import { fs, lh, fw } from '../../theme/typography';

export default function KitchenCard({ onNavigate }) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const { orders, profile, insights, loaded, loadStatus } = useRestaurant();
  const { isQc } = useVocab();

  const loading = loadStatus === 'loading';
  const countsPending = loading || !loaded.orders;
  const insightsPending = loading || !loaded.insights || !insights;

  const counts = {
    new: orders.filter(o => o.orderStatus === 'new').length,
    preparing: orders.filter(o => o.orderStatus === 'preparing').length,
    ready: orders.filter(o => o.orderStatus === 'ready').length,
  };
  const segments = [
    { key: 'new', label: 'New', Icon: BellRing, tint: colors.danger, bg: colors.dangerLight },
    { key: 'preparing', label: 'Preparing', Icon: Clock, tint: colors.warning, bg: colors.warningLight },
    { key: 'ready', label: 'Ready', Icon: CheckCircle2, tint: colors.success, bg: colors.successLight },
  ];

  // Prep time against the owner's target, and the accept rate colour bands
  const avg = insights ? insights.avgPrepMinutes : null;
  const target = profile && profile.prepTimeBufferMinutes > 0 ? profile.prepTimeBufferMinutes : 0;
  const prepColor = avg != null && target > 0 && avg > target ? colors.warning : colors.text;
  const prepSub = target > 0 ? `Target ${target} min` : avg == null ? 'Not enough orders yet' : '';
  const prepSubFinal = avg == null && target > 0 ? `Target ${target} min` : prepSub;

  const rate = insights ? insights.acceptanceRate : null;
  const rateColor = rate == null ? colors.text : rate >= 95 ? colors.success : rate >= 85 ? colors.warning : colors.danger;

  const c = insights && insights.cancellations ? insights.cancellations : null;
  const reasons = c && c.topReasons ? c.topReasons.slice(0, 2) : [];

  return (
    <View style={styles.card}>
      <View style={styles.titleRow}>
        <AppText style={styles.cardTitle}>{isQc ? 'Live orders' : 'Live kitchen'}</AppText>
        <TouchableOpacity onPress={() => onNavigate && onNavigate('orders')} style={styles.viewAll} activeOpacity={0.7} accessibilityRole="button" accessibilityLabel="View all orders">
          <AppText style={[styles.viewAllText, { color: colors.primary }]}>View all</AppText>
          <ArrowRight color={colors.primary} size={14} />
        </TouchableOpacity>
      </View>

      <View style={styles.segRow}>
        {segments.map(s => (
          <View key={s.key} style={[styles.seg, { backgroundColor: s.bg }]} accessible accessibilityLabel={countsPending ? `${s.label}, loading` : `${s.label}: ${counts[s.key]}`}>
            <View style={[styles.segIcon, { backgroundColor: s.tint }]}><s.Icon color="#FFFFFF" size={16} /></View>
            <AppText style={styles.segLabel}>{s.label}</AppText>
            {countsPending ? (
              <Skeleton width={32} height={28} radius={6} style={{ marginBottom: 12 }} />
            ) : (
              <AppText style={[styles.segNum, { color: s.tint }]}>{counts[s.key]}</AppText>
            )}
          </View>
        ))}
      </View>

      <View style={styles.statRow}>
        <View style={styles.stat}>
          <AppText style={styles.statLabel}>{isQc ? 'Avg packing time' : 'Avg prep time'}</AppText>
          {insightsPending ? (
            <>
              <Skeleton width={70} height={24} radius={6} style={{ marginTop: 4 }} />
              <Skeleton width={100} height={13} radius={4} style={{ marginTop: 6 }} />
            </>
          ) : (
            <>
              <AppText style={[styles.statValue, { color: prepColor }]}>{avg != null ? `${Math.round(avg)} min` : '—'}</AppText>
              {prepSubFinal ? <AppText style={styles.statSub}>{prepSubFinal}</AppText> : null}
            </>
          )}
        </View>
        <View style={styles.stat}>
          <AppText style={styles.statLabel}>Accepted</AppText>
          {insightsPending ? (
            <>
              <Skeleton width={60} height={24} radius={6} style={{ marginTop: 4 }} />
              <Skeleton width={80} height={13} radius={4} style={{ marginTop: 6 }} />
            </>
          ) : (
            <>
              <AppText style={[styles.statValue, { color: rateColor }]}>{rate != null ? `${Math.round(rate)}%` : '—'}</AppText>
              <AppText style={styles.statSub}>{rate != null ? 'Of orders you received' : 'Not enough orders yet'}</AppText>
            </>
          )}
        </View>
      </View>

      <View style={styles.cancelBox}>
        <AppText style={styles.blockTitle}>Cancellations (7 days)</AppText>
        {insightsPending ? (
          <>
            <Skeleton width={50} height={26} radius={6} style={{ marginTop: 8 }} />
            <Skeleton width={180} height={13} radius={4} style={{ marginTop: 8 }} />
          </>
        ) : c && c.total > 0 ? (
          <>
            <AppText style={styles.cancelNum}>{c.total}</AppText>
            <AppText style={styles.cancelSplit}>By you {c.byRestaurant || 0} - By customers {c.byCustomer || 0}</AppText>
            {reasons.map(r => (
              <AppText key={r.reason} style={styles.reason} numberOfLines={1}>{r.count}x {r.reason}</AppText>
            ))}
            {c.byRestaurant > 0 && (
              <AppText style={styles.advice}>Cancelling because of stock costs you orders - keep sold-out items switched off.</AppText>
            )}
          </>
        ) : (
          <View style={styles.calmRow}>
            <CheckCircle2 color={colors.success} size={18} />
            <AppText style={styles.calmText}>No cancellations - great.</AppText>
          </View>
        )}
      </View>
    </View>
  );
}

const createStyles = colors => StyleSheet.create({
  card: { backgroundColor: colors.cardBg, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.cardBorder, padding: 16, marginBottom: 18 },
  titleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 },
  cardTitle: { color: colors.text, fontSize: fs.section, fontWeight: fw.semibold },
  viewAll: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingVertical: 4 },
  viewAllText: { fontSize: fs.body, fontWeight: fw.semibold },
  segIcon: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center', marginBottom: 6 },
  segRow: { flexDirection: 'row', gap: 10 },
  seg: { flex: 1, borderRadius: 14, paddingTop: 12, alignItems: 'center', overflow: 'hidden' },
  segNum: { fontSize: fs.title, fontWeight: fw.bold, lineHeight: lh.title, marginBottom: 10 },
  segLabel: { color: colors.textSecondary, fontSize: fs.body, fontWeight: fw.semibold },
  statRow: { flexDirection: 'row', gap: 12, marginTop: 14 },
  stat: { flex: 1, borderRadius: 14, borderWidth: 1, borderColor: colors.borderLight, padding: 12 },
  statLabel: { color: colors.textSecondary, fontSize: fs.body, fontWeight: fw.semibold },
  statValue: { fontSize: fs.title, fontWeight: fw.bold, marginTop: 2 },
  statSub: { color: colors.textMuted, fontSize: fs.body, marginTop: 2 },
  cancelBox: { marginTop: 14, paddingTop: 14, borderTopWidth: 1, borderTopColor: colors.borderLight },
  blockTitle: { color: colors.text, fontSize: fs.section, fontWeight: fw.semibold },
  cancelNum: { color: colors.text, fontSize: fs.title, fontWeight: fw.bold, marginTop: 4 },
  cancelSplit: { color: colors.textSecondary, fontSize: fs.cardTitle, marginTop: 2 },
  reason: { color: colors.textSecondary, fontSize: fs.body, marginTop: 6 },
  advice: { color: colors.warning, fontSize: fs.body, fontWeight: fw.semibold, marginTop: 10, lineHeight: lh.body },
  calmRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8 },
  calmText: { color: colors.success, fontSize: fs.cardTitle, fontWeight: fw.semibold },
});
