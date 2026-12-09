import React, { useMemo, useState } from 'react';
import { View, StyleSheet, ScrollView, TouchableOpacity, RefreshControl } from 'react-native';
import { fs, lh, fw } from '../theme/typography';
import AppText from '../components/AppText';
import { Info, AlertCircle, Star, ThumbsDown } from 'lucide-react-native';
import { radius, useTheme } from '../theme';
import { useRestaurant } from '../context/RestaurantContext';
import { Skeleton, SkeletonScreen } from '../components/Skeleton';

export default function ComplaintsScreen() {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const { complaints, sections, reloadSection } = useRestaurant();
  const [refreshing, setRefreshing] = useState(false);

  const status = sections?.complaints;
  const isLoading = status === 'loading';
  const isError = status === 'error';
  const all = complaints || [];
  const [tab, setTab] = useState('all');
  const hasComment = (c) => !!c.issue && !/with no comment$/.test(c.issue);
  const written = all.filter(hasComment);
  const silent = all.filter((c) => !hasComment(c));
  const list = tab === 'written' ? written : tab === 'silent' ? silent : all;

  const retry = () => reloadSection?.complaints?.();
  const onRefresh = async () => {
    setRefreshing(true);
    try {
      await reloadSection?.complaints?.();
    } finally {
      setRefreshing(false);
    }
  };

  const renderBody = () => {
    if (isLoading) {
      return (
        <SkeletonScreen label="Loading complaints">
          {[0, 1, 2].map((n) => (
            <View key={n} style={styles.card}>
              <Skeleton width={140} height={13} radius={4} />
              <Skeleton width={90} height={11} radius={4} style={{ marginTop: 6 }} />
              <Skeleton width="100%" height={12} radius={4} style={{ marginTop: 12 }} />
              <Skeleton width="60%" height={12} radius={4} style={{ marginTop: 6 }} />
            </View>
          ))}
        </SkeletonScreen>
      );
    }
    if (isError) {
      return (
        <View style={styles.stateBox}>
          <AlertCircle color={colors.danger} size={28} />
          <AppText style={styles.stateTitle}>Could not load complaints.</AppText>
          <AppText style={styles.stateSub}>Please try again. If you are offline, check your connection.</AppText>
          <TouchableOpacity style={styles.retryBtn} onPress={retry} accessibilityRole="button" accessibilityLabel="Try again">
            <AppText style={styles.retryText}>Try again</AppText>
          </TouchableOpacity>
        </View>
      );
    }
    if (list.length === 0) {
      return (
        <View style={styles.stateBox}>
          <ThumbsDown color={colors.textMuted} size={28} />
          <AppText style={styles.stateTitle}>No complaints</AppText>
          <AppText style={styles.stateSub}>No complaints. Customers who give 1 or 2 stars show up here.</AppText>
        </View>
      );
    }
    if (list.length === 0) {
      return (
        <View style={styles.stateBox}>
          <ThumbsDown color={colors.textMuted} size={28} />
          <AppText style={styles.stateTitle}>Nothing here</AppText>
          <AppText style={styles.stateSub}>No ratings in this tab.</AppText>
        </View>
      );
    }
    return list.map((c) => (
      <View key={c.id} style={styles.card}>
        <View style={styles.topRow}>
          <View style={{ flex: 1, paddingRight: 8 }}>
            <AppText style={styles.customerName}>{c.customerName}</AppText>
            <AppText style={styles.dateText}>{c.date}</AppText>
          </View>
          <View style={styles.pill} accessible accessibilityLabel={`${c.rating} out of 5 stars`}>
            <Star size={11} color={colors.warning} fill={colors.warning} />
            <AppText style={styles.pillText}>{c.rating} {c.rating === 1 ? 'star' : 'stars'}</AppText>
          </View>
        </View>

        <AppText style={styles.orderId}>Order {c.orderId}</AppText>
        {c.items ? <AppText style={styles.itemsText}>{c.items}</AppText> : null}

        {c.issue ? (
          <AppText style={styles.issueText}>"{c.issue}"</AppText>
        ) : (
          <AppText style={styles.noIssueText}>The customer did not leave a comment.</AppText>
        )}
      </View>
    ));
  };

  return (
    <ScrollView
      style={styles.container}
      showsVerticalScrollIndicator={false}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} colors={[colors.primary]} />}
    >
      <View style={styles.noticeCard}>
        <Info color={colors.warning} size={18} />
        <AppText style={styles.noticeSub}>These are customers' 1 and 2 star ratings.</AppText>
      </View>

      <View style={styles.tabsRow}>
        {[['all', `All (${all.length})`], ['written', `Written (${written.length})`], ['silent', `No Comment (${silent.length})`]].map(([k, label]) => (
          <TouchableOpacity
            key={k}
            style={[styles.tabBtn, tab === k && styles.tabBtnActive]}
            onPress={() => setTab(k)}
            accessibilityRole="button"
            accessibilityState={{ selected: tab === k }}
            accessibilityLabel={label}
          >
            <AppText style={[styles.tabText, tab === k && styles.tabTextActive]}>{label}</AppText>
          </TouchableOpacity>
        ))}
      </View>
      {renderBody()}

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
  noticeCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.warningLight,
    padding: 12,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.warning,
    marginBottom: 16,
    gap: 10,
  },
  noticeSub: {
    flex: 1,
    color: colors.textSecondary,
    fontSize: fs.meta,
    lineHeight: lh.meta,
  },
  tabsRow: { flexDirection: 'row', gap: 8, marginBottom: 14 },
  tabBtn: {
    flex: 1,
    minHeight: 40,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.sm,
    backgroundColor: colors.surfaceLight,
  },
  tabBtnActive: { backgroundColor: colors.primary },
  tabText: { color: colors.textSecondary, fontSize: fs.meta, fontWeight: fw.semibold },
  tabTextActive: { color: colors.white },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: colors.warningLight,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: radius.pill,
  },
  pillText: { color: colors.warning, fontSize: fs.meta, fontWeight: fw.semibold },
  card: {
    backgroundColor: colors.surface,
    padding: 14,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.cardBorder,
    marginBottom: 10,
  },
  topRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
  },
  customerName: {
    color: colors.text,
    fontSize: fs.label,
    fontWeight: fw.semibold,
  },
  dateText: {
    color: colors.textMuted,
    fontSize: fs.meta,
    marginTop: 1,
  },
  starsRow: {
    flexDirection: 'row',
    gap: 2,
  },
  orderId: {
    color: colors.primary,
    fontSize: fs.meta,
    fontWeight: fw.semibold,
    marginTop: 8,
  },
  itemsText: {
    color: colors.textSecondary,
    fontSize: fs.meta,
    marginTop: 3,
    lineHeight: lh.meta,
  },
  issueText: {
    color: colors.text,
    fontSize: fs.label,
    fontWeight: fw.semibold,
    lineHeight: lh.label,
    marginTop: 10,
    fontStyle: 'italic',
  },
  noIssueText: {
    color: colors.textMuted,
    fontSize: fs.meta,
    marginTop: 10,
  },
  stateBox: {
    alignItems: 'center',
    paddingVertical: 36,
    paddingHorizontal: 16,
  },
  stateTitle: {
    color: colors.text,
    fontSize: fs.secondary,
    fontWeight: fw.semibold,
    marginTop: 10,
  },
  stateSub: {
    color: colors.textSecondary,
    fontSize: fs.meta,
    marginTop: 4,
    textAlign: 'center',
    lineHeight: lh.meta,
  },
  retryBtn: {
    marginTop: 14,
    minHeight: 44,
    paddingHorizontal: 22,
    justifyContent: 'center',
    backgroundColor: colors.primary,
    borderRadius: radius.sm,
  },
  retryText: {
    color: colors.white,
    fontSize: fs.label,
    fontWeight: fw.semibold,
  },
});
