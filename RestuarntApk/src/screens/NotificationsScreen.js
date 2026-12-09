import React, { useState, useMemo, useCallback } from 'react';
import { View, StyleSheet, ScrollView, TouchableOpacity, RefreshControl } from 'react-native';
import { Alert } from '../components/AppAlert';
import Switch from '../components/MaterialSwitch';
import AppText from '../components/AppText';
import {
  Bell,
  CheckCheck,
  ShoppingBag,
  Bike,
  DollarSign,
  Star,
  Volume2,
  Trash2,
} from 'lucide-react-native';
import { radius, useTheme } from '../theme';
import { useRestaurant } from '../context/RestaurantContext';
import { Skeleton, SkeletonCircle, SkeletonScreen } from '../components/Skeleton';
import { fs, lh, fw } from '../theme/typography';

const FILTERS = [
  { key: 'all', label: 'All' },
  { key: 'order', label: 'Orders' },
  { key: 'rider', label: 'Riders' },
  { key: 'payment', label: 'Payments' },
  { key: 'review', label: 'Reviews' },
  { key: 'system', label: 'System' },
];

export default function NotificationsScreen() {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const {
    notifications,
    markAllNotificationsRead,
    markNotificationRead,
    dismissNotification,
    clearNotifications,
    reloadNotifications,
    unreadNotificationsCount,
    loadStatus,
    isSoundAlertEnabled,
    setIsSoundAlertEnabled,
  } = useRestaurant();

  const [filter, setFilter] = useState('all');
  const [refreshing, setRefreshing] = useState(false);

  const filtered = notifications.filter((n) => {
    if (filter === 'all') return true;
    return n.type === filter;
  });
  const isLoading = loadStatus === 'loading';
  const filterLabel = FILTERS.find((f) => f.key === filter)?.label || filter;

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await reloadNotifications();
    } catch (e) {
      // silent: the list keeps what it had
    } finally {
      setRefreshing(false);
    }
  }, [reloadNotifications]);

  const confirmClearAll = () => {
    Alert.alert(
      'Clear all notifications?',
      'This removes every notification from your inbox.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Clear all', style: 'destructive', onPress: clearNotifications },
      ],
    );
  };

  return (
    <View style={styles.container}>
      {/* Sound Siren Banner */}
      <View style={styles.soundBanner}>
        <Volume2 color={colors.primary} size={22} />
        <View style={{ flex: 1, marginLeft: 12 }}>
          <AppText style={styles.soundTitle}>Loud Order Siren</AppText>
          <AppText style={styles.soundSub}>Continuous ringtone when new orders arrive.</AppText>
        </View>
        <Switch
          value={isSoundAlertEnabled}
          onValueChange={setIsSoundAlertEnabled}
          trackColor={{ false: colors.cardBorder, true: colors.primaryLight }}
          thumbColor={isSoundAlertEnabled ? colors.primary : colors.textMuted}
        />
      </View>

      {/* Header Actions */}
      <View style={styles.headerBar}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <AppText style={styles.feedTitle}>Activity Feed</AppText>
          {unreadNotificationsCount > 0 && (
            <View style={styles.badge}>
              <AppText style={styles.badgeText}>{unreadNotificationsCount} new</AppText>
            </View>
          )}
        </View>

        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
          <TouchableOpacity
            style={[styles.markReadBtn, unreadNotificationsCount === 0 && styles.actionDisabled]}
            onPress={markAllNotificationsRead}
            disabled={unreadNotificationsCount === 0}
            activeOpacity={0.7}
          >
            <CheckCheck color={colors.primary} size={16} />
            <AppText style={styles.markReadText}>Mark all read</AppText>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.markReadBtn, notifications.length === 0 && styles.actionDisabled]}
            onPress={confirmClearAll}
            disabled={notifications.length === 0}
            activeOpacity={0.7}
          >
            <Trash2 color={colors.danger} size={15} />
            <AppText style={[styles.markReadText, { color: colors.danger }]}>Clear all</AppText>
          </TouchableOpacity>
        </View>
      </View>

      {/* Filter Chips */}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.chipsScroll}
        contentContainerStyle={styles.chipsContent}
      >
        {FILTERS.map((f) => {
          const active = filter === f.key;
          return (
            <TouchableOpacity
              key={f.key}
              style={[styles.chip, active && styles.chipActive]}
              onPress={() => setFilter(f.key)}
              activeOpacity={0.7}
            >
              <AppText style={[styles.chipText, active && styles.chipTextActive]}>{f.label}</AppText>
            </TouchableOpacity>
          );
        })}
      </ScrollView>

      {/* Notifications List */}
      <ScrollView
        style={styles.list}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor={colors.primary}
            colors={[colors.primary]}
          />
        }
      >
        {isLoading && (
          <SkeletonScreen label="Loading notifications">
            {[0, 1, 2, 3].map((i) => (
              <View key={i} style={styles.notifCard}>
                <SkeletonCircle size={38} />
                <View style={{ flex: 1, marginLeft: 12, gap: 8 }}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                    <Skeleton width="50%" height={11} />
                    <Skeleton width={36} height={9} />
                  </View>
                  <Skeleton width="90%" height={10} />
                </View>
              </View>
            ))}
          </SkeletonScreen>
        )}

        {!isLoading && filtered.length === 0 && (
          <View style={styles.emptyWrap}>
            <View style={styles.emptyIcon}>
              <Bell color={colors.textMuted} size={26} />
            </View>
            <AppText style={styles.emptyTitle}>
              {filter === 'all' ? 'No notifications yet.' : `Nothing in ${filterLabel}.`}
            </AppText>
            <AppText style={styles.emptySub}>
              {filter === 'all'
                ? 'New orders, rider updates and payments will show up here.'
                : 'Try another filter or pull down to refresh.'}
            </AppText>
          </View>
        )}

        {!isLoading && filtered.map((item) => {
          let Icon = Bell;
          let iconColor = colors.primary;
          let iconBg = colors.primaryLight;

          if (item.type === 'order') {
            Icon = ShoppingBag;
            iconColor = colors.danger;
            iconBg = 'rgba(239, 68, 68, 0.15)';
          } else if (item.type === 'rider') {
            Icon = Bike;
            iconColor = colors.info;
            iconBg = 'rgba(59, 130, 246, 0.15)';
          } else if (item.type === 'payment') {
            Icon = DollarSign;
            iconColor = colors.success;
            iconBg = 'rgba(16, 185, 129, 0.15)';
          } else if (item.type === 'review') {
            Icon = Star;
            iconColor = colors.warning;
            iconBg = 'rgba(245, 158, 11, 0.15)';
          }

          return (
            <TouchableOpacity
              key={item.id}
              style={[styles.notifCard, item.unread && styles.notifCardUnread]}
              onPress={() => item.unread && markNotificationRead(item.id)}
              activeOpacity={0.8}
            >
              <View style={[styles.iconContainer, { backgroundColor: iconBg }]}>
                <Icon color={iconColor} size={20} />
              </View>

              <View style={{ flex: 1, marginLeft: 12 }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                  <AppText style={styles.notifTitle}>{item.title}</AppText>
                  <AppText style={styles.notifTime}>{item.time}</AppText>
                </View>
                <AppText style={styles.notifMessage}>{item.message}</AppText>
              </View>

              {item.unread && <View style={styles.unreadDot} />}
              <TouchableOpacity
                style={styles.dismissBtn}
                onPress={() => dismissNotification(item.id)}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                activeOpacity={0.6}
                accessibilityLabel="Dismiss notification"
              >
                <Trash2 color={colors.textMuted} size={14} />
              </TouchableOpacity>
            </TouchableOpacity>
          );
        })}
        <View style={{ height: 40 }} />
      </ScrollView>
    </View>
  );
}

const createStyles = colors => StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.bg,
    paddingHorizontal: 16,
    paddingTop: 12,
  },
  soundBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surface,
    padding: 14,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.cardBorder,
    marginBottom: 16,
  },
  soundTitle: {
    color: colors.text,
    fontSize: fs.label,
    fontWeight: fw.semibold,
  },
  soundSub: {
    color: colors.textSecondary,
    fontSize: fs.meta,
    marginTop: 2,
  },
  headerBar: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 12,
  },
  feedTitle: {
    color: colors.text,
    fontSize: fs.secondary,
    fontWeight: fw.semibold,
  },
  badge: {
    backgroundColor: colors.primary,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: radius.pill,
  },
  badgeText: {
    color: colors.white,
    fontSize: fs.meta,
    fontWeight: fw.semibold,
  },
  markReadBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  markReadText: {
    color: colors.primary,
    fontSize: fs.meta,
    fontWeight: fw.semibold,
  },
  actionDisabled: {
    opacity: 0.4,
  },
  chipsScroll: {
    flexGrow: 0,
    marginBottom: 12,
  },
  chipsContent: {
    gap: 8,
  },
  chip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.cardBorder,
    backgroundColor: colors.surface,
  },
  chipActive: {
    backgroundColor: colors.primary,
    borderColor: colors.primary,
  },
  chipText: {
    color: colors.textSecondary,
    fontSize: fs.meta,
    fontWeight: fw.semibold,
  },
  chipTextActive: {
    color: colors.white,
  },
  dismissBtn: {
    marginLeft: 10,
    marginTop: 2,
  },
  emptyWrap: {
    alignItems: 'center',
    paddingTop: 60,
    paddingHorizontal: 24,
  },
  emptyIcon: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.cardBorder,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 14,
  },
  emptyTitle: {
    color: colors.text,
    fontSize: fs.body,
    fontWeight: fw.semibold,
  },
  emptySub: {
    color: colors.textSecondary,
    fontSize: fs.meta,
    marginTop: 4,
    textAlign: 'center',
  },
  list: {
    flex: 1,
  },
  notifCard: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    backgroundColor: colors.surface,
    padding: 14,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.cardBorder,
    marginBottom: 10,
  },
  notifCardUnread: {
    borderColor: colors.primaryLight,
    backgroundColor: colors.surfaceLight,
  },
  iconContainer: {
    width: 38,
    height: 38,
    borderRadius: radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  notifTitle: {
    color: colors.text,
    fontSize: fs.meta,
    fontWeight: fw.semibold,
  },
  notifTime: {
    color: colors.textMuted,
    fontSize: fs.meta,
  },
  notifMessage: {
    color: colors.textSecondary,
    fontSize: fs.meta,
    marginTop: 4,
    lineHeight: lh.meta,
  },
  unreadDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: colors.primary,
    marginLeft: 8,
    marginTop: 4,
  },
});

