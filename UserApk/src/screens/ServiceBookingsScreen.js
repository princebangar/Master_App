import React, { useEffect, useRef, useState } from 'react';
import { View, Text, ScrollView, StyleSheet } from 'react-native';
import { useIsFocused, useNavigation } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CalendarClock, ClipboardList } from 'lucide-react-native';
import { radius, shadow, useTheme, useThemedStyles } from '../theme';
import { GuestPrompt, ScreenHeader } from '../components/Common';
import Press from '../components/Pressable';
import { EmptyState, ErrorState, Skeleton } from '../components/Kit';
import AppRefreshControl from '../components/AppRefreshControl';
import { useAsync } from '../hooks/useAsync';
import { usePullRefresh } from '../hooks/usePullRefresh';
import { useAuth } from '../navigation/AuthContext';
import { goToTab } from '../navigation/ref';
import { useBottomSpace } from '../utils/safeArea';
import { listBookings } from '../api/services';
import { whenLabel, windowLabel } from '../utils/schedule';
import { formatExact } from '../utils/money';

const LABEL = {
  searching: 'Finding a professional', accepted: 'Confirmed', on_the_way: 'On the way', arrived: 'Arrived', in_progress: 'In progress',
  work_done: 'Work done', completed: 'Completed', cancelled: 'Cancelled', no_worker: 'No professional found',
};

/** Shared body for the Services Bookings tab and the My bookings stack screen. */
function ServiceBookingsBody({ asTab = false }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const nav = useNavigation();
  const insets = useSafeAreaInsets();
  const { tabTop } = useBottomSpace();
  const { user } = useAuth();
  const focused = useIsFocused();
  const [scope, setScope] = useState('active');
  // a short cache is fine here: the status screen is what follows a booking live
  const list = useAsync(`services:bookings:${scope}`, () => listBookings(scope), { enabled: !!user });
  const pull = usePullRefresh(() => [list.reload()]);
  const reloadRef = useRef(list.reload);
  reloadRef.current = list.reload;
  const wasBlurred = useRef(false);
  useEffect(() => {
    if (!focused) {
      wasBlurred.current = true;
      return;
    }
    if (wasBlurred.current && user) {
      wasBlurred.current = false;
      reloadRef.current();
    }
  }, [focused, user]);

  const brand = colors.verticals.services;
  const bad = st => st === 'cancelled' || st === 'no_worker';

  if (asTab && !user) {
    return (
      <GuestPrompt
        title="Log in to see your bookings"
        body="Track your service bookings in one place."
      />
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      {asTab ? (
        <View style={[s.tabHead, { paddingTop: insets.top + 16 }]}>
          <Text style={s.tabTitle}>Bookings</Text>
        </View>
      ) : (
        <ScreenHeader title="My bookings" />
      )}
      <View style={s.seg}>
        {[['active', 'Active'], ['past', 'Past']].map(([k, label]) => {
          const on = scope === k;
          return (
            <Press key={k} onPress={() => setScope(k)} accessibilityRole="button" accessibilityState={{ selected: on }} style={[s.segBtn, on && { backgroundColor: brand.color, borderColor: brand.color }]}>
              <Text style={[s.segText, on && { color: brand.onColor }]}>{label}</Text>
            </Press>
          );
        })}
      </View>
      <ScrollView
        showsVerticalScrollIndicator={false}
        refreshControl={<AppRefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} />}
        contentContainerStyle={{ padding: 16, paddingBottom: asTab ? tabTop + 56 : 32 + insets.bottom }}
      >
        {list.loading && !list.data ? [0, 1, 2].map(i => <Skeleton key={i} height={88} style={{ marginBottom: 12 }} />)
          : list.error && !list.data ? <ErrorState title="Could not load your bookings" body={list.error} onAction={list.reload} />
          : !list.data?.length ? (
            <EmptyState
              icon={ClipboardList}
              title={scope === 'active' ? 'No active bookings' : 'No past bookings'}
              body={scope === 'active' ? 'Book a home service and it will show up here.' : 'Finished and cancelled bookings are kept here.'}
              actionLabel={asTab && scope === 'active' ? 'Browse services' : undefined}
              onAction={asTab && scope === 'active' ? () => goToTab('Home') : undefined}
            />
          )
          : list.data.map(b => (
            <Press key={b.id} feel onPress={() => nav.navigate('ServiceBookingStatus', { id: b.id })} accessibilityRole="button" accessibilityLabel={`${b.service.name}, ${LABEL[b.status] || b.status}`} style={s.card}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                <Text style={s.name} numberOfLines={1}>{b.service.name}{b.quantity > 1 ? ` x${b.quantity}` : ''}</Text>
                {/* what this booking costs now: the fee for a late cancellation, nothing for a free one, the final price (with extras) once done */}
                {bad(b.status)
                  ? <Text style={b.cancelFee ? s.price : s.muted}>{b.cancelFee ? `₹${formatExact(b.cancelFee.amount)}` : 'Not charged'}</Text>
                  : <Text style={s.price}>₹{formatExact(b.status === 'completed' ? b.finalTotal : b.total)}</Text>}
              </View>
              <View style={s.line}><CalendarClock size={14} color={colors.muted} /><Text style={s.muted}>{b.instant ? `Booked ${whenLabel(new Date(b.createdAt).getTime())}` : windowLabel(b.scheduledFor, b.scheduledUntil)}</Text></View>
              <View style={[s.badge, { backgroundColor: bad(b.status) ? colors.dangerLight : brand.tint }]}>
                <Text style={[s.badgeText, { color: bad(b.status) ? colors.danger : brand.ink }]}>{b.status === 'cancelled' && b.cancelFee && b.payment?.status === 'pending' ? 'Cancelled · fee due' : (LABEL[b.status] || b.status)}</Text>
              </View>
            </Press>
          ))}
      </ScrollView>
    </View>
  );
}

/** The customer's home-service bookings: those still going, and the past ones. Opening one follows it. */
export default function ServiceBookingsScreen() {
  return <ServiceBookingsBody asTab={false} />;
}

/** Bookings tab view when browsing Home services. */
export function ServiceBookingsTab() {
  return <ServiceBookingsBody asTab />;
}

const makeStyles = colors => StyleSheet.create({
  tabHead: { paddingHorizontal: 16, paddingBottom: 4 },
  tabTitle: { fontSize: 20, fontWeight: '700', color: colors.text },
  seg: { flexDirection: 'row', gap: 10, paddingHorizontal: 16, paddingVertical: 8 },
  segBtn: { flex: 1, minHeight: 44, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.cardBg, alignItems: 'center', justifyContent: 'center' },
  segText: { fontSize: 14, fontWeight: '600', color: colors.text },
  card: { backgroundColor: colors.cardBg, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, padding: 14, marginBottom: 12, ...shadow },
  name: { flex: 1, fontSize: 15, fontWeight: '600', color: colors.text, marginRight: 8 },
  price: { fontSize: 15, fontWeight: '700', color: colors.text },
  line: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 8 },
  muted: { fontSize: 13, color: colors.textSecondary },
  badge: { alignSelf: 'flex-start', marginTop: 10, paddingHorizontal: 10, paddingVertical: 4, borderRadius: radius.pill },
  badgeText: { fontSize: 12, fontWeight: '600' },
});
