import React, { useCallback, useMemo, useState } from 'react';
import { View, StyleSheet, ScrollView, RefreshControl, TouchableOpacity } from 'react-native';
import AppText from '../components/AppText';
import { AlertCircle } from 'lucide-react-native';
import { useTheme } from '../theme';
import { useRestaurant } from '../context/RestaurantContext';
import OnlineCard from './dashboard/OnlineCard';
import ActionStrip from './dashboard/ActionStrip';
import OutletsCard from './dashboard/OutletsCard';
import { EarningsOverview, InventoryAlerts, OrderFlow, Performance, QuickActions, RecentOrders, TodayGrid } from './dashboard/HomeSections';
import { fs, fw } from '../theme/typography';

/**
 * Home. What an owner needs, in this order: whether the outlet is taking orders, today's numbers, the order pipeline, the latest orders,
 * earnings, stock alerts, performance, and four shortcuts. The top bar above it carries the logo, outlet, switcher, bell and profile.
 */
export default function DashboardScreen({ onNavigate }) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const { loadStatus, loadError, reload, reloadDashboard, viewAll } = useRestaurant();

  // Pull down to refresh everything the home screen shows.
  const [refreshing, setRefreshing] = useState(false);
  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try { await reloadDashboard(); } finally { setRefreshing(false); }
  }, [reloadDashboard]);

  const refresh = <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} colors={[colors.primary]} />;

  if (loadStatus === 'error') {
    return (
      <View style={[styles.container, { alignItems: 'center', justifyContent: 'center', paddingHorizontal: 32 }]}>
        <AlertCircle color={colors.danger} size={36} />
        <AppText style={{ color: colors.text, fontSize: fs.section, fontWeight: fw.semibold, marginTop: 12 }}>Could not load.</AppText>
        <AppText style={{ color: colors.textSecondary, fontSize: fs.secondary, textAlign: 'center', marginTop: 6 }}>{loadError}</AppText>
        <TouchableOpacity onPress={reload} activeOpacity={0.85} style={{ marginTop: 18, backgroundColor: colors.primary, paddingHorizontal: 26, paddingVertical: 11, borderRadius: 14 }}>
          <AppText style={{ color: '#FFFFFF', fontWeight: fw.semibold, fontSize: fs.body }}>Try again</AppText>
        </TouchableOpacity>
      </View>
    );
  }

  // "All outlets" from the switcher: only the cross-outlet card; tapping an outlet in it opens that outlet.
  if (viewAll) {
    return (
      <ScrollView style={styles.container} contentContainerStyle={{ paddingBottom: 40 }} showsVerticalScrollIndicator={false} refreshControl={refresh}>
        <OutletsCard onNavigate={onNavigate} />
      </ScrollView>
    );
  }

  return (
    <ScrollView style={styles.container} contentContainerStyle={{ paddingBottom: 40 }} showsVerticalScrollIndicator={false} refreshControl={refresh}>
      <OnlineCard />
      <ActionStrip onNavigate={onNavigate} />
      <TodayGrid />
      <OrderFlow onNavigate={onNavigate} />
      <RecentOrders onNavigate={onNavigate} />
      <EarningsOverview onNavigate={onNavigate} />
      <InventoryAlerts onNavigate={onNavigate} />
      <Performance onNavigate={onNavigate} />
      <QuickActions onNavigate={onNavigate} />
    </ScrollView>
  );
}

const createStyles = colors => StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.bg, paddingHorizontal: 16, paddingTop: 14 },
});
