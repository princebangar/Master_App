import React, { useCallback, useState } from 'react';
import { FlatList, RefreshControl, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { Car, Package } from 'lucide-react-native';
import { radius, space, useTheme } from '../../theme';
import { fetchTaxiHistory } from '../../api/taxi';
import { dateTimeLabel, rupees } from '../../utils/format';
import { errorText } from '../../utils/errorText';
import AppText from '../../components/AppText';
import Badge from '../../components/Badge';
import Card from '../../components/Card';
import Pressable from '../../components/Pressable';
import Screen from '../../components/Screen';
import Segmented from '../../components/Segmented';
import Sheet from '../../components/Sheet';
import { EmptyState, ErrorState, Skeleton } from '../../components/States';

const FILTERS = [{ key: '', label: 'All' }, { key: 'completed', label: 'Completed' }, { key: 'cancelled', label: 'Cancelled' }];
const TONE = { completed: 'success', cancelled: 'danger', ongoing: 'info', accepted: 'info', searching: 'warning' };

/** Every ride and parcel this driver has carried or been given, newest first. Tap one for the details. */
/** What kind of trip a history row is: an outstation trip says one way or round trip (and for how many days); a parcel says so; a plain ride says nothing. */
const typeLabel = r => {
  if (r?.serviceType === 'parcel') return 'Parcel';
  if (r?.serviceType === 'outstation') return `Outstation ${r.outstation?.tripType === 'round_trip' ? `round trip${r.outstation?.days > 1 ? `, ${r.outstation.days} days` : ''}` : 'one way'}`;
  return '';
};

export default function TaxiHistory() {
  const { colors } = useTheme();
  const [filter, setFilter] = useState('');
  const [rows, setRows] = useState(null);
  const [page, setPage] = useState(1);
  const [more, setMore] = useState(false);
  const [error, setError] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const [pick, setPick] = useState(null);

  const load = useCallback(async (f, p = 1, append = false) => {
    try {
      const d = await fetchTaxiHistory(p, f);
      const list = d?.results || [];
      setRows(prev => (append && prev ? [...prev, ...list] : list)); setPage(p); setMore(list.length >= 20); setError(null);
    } catch (e) { setError(e); }
  }, []);
  useFocusEffect(useCallback(() => { load(filter, 1); }, [load, filter]));
  const refresh = async () => { setRefreshing(true); await load(filter, 1); setRefreshing(false); };
  const change = f => { setFilter(f); setRows(null); };

  const header = (
    <View style={{ paddingHorizontal: space.lg, paddingTop: space.md, paddingBottom: space.md }}>
      <Segmented options={FILTERS} value={filter} onChange={change} />
    </View>
  );

  return (
    <Screen brandBar title="History" subtitle="Your rides and parcels" scroll={false} padded={false}>
      {header}
      {error && !rows ? <View style={{ padding: space.lg }}><ErrorState offline={error.status === 0} message={errorText(error)} onRetry={() => load(filter, 1)} /></View> : null}
      {!rows && !error ? <View style={{ padding: space.lg }}>{[0, 1, 2].map(i => <Skeleton key={i} height={84} r={radius.lg} style={{ marginBottom: space.md }} />)}</View> : null}
      {rows ? (
        <FlatList
          data={rows}
          keyExtractor={r => String(r.id || r._id)}
          contentContainerStyle={{ paddingHorizontal: space.lg, paddingBottom: space.x4 }}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.primary} colors={[colors.primary]} />}
          ListEmptyComponent={<EmptyState icon={Car} title="No trips yet" message="Rides and parcels you take will show up here." />}
          onEndReached={() => { if (more) load(filter, page + 1, true); }}
          onEndReachedThreshold={0.4}
          renderItem={({ item: r }) => {
            const parcel = r.serviceType === 'parcel';
            const kindText = typeLabel(r);
            const Icon = parcel ? Package : Car;
            return (
              <Pressable accessibilityLabel={`Trip ${r.request_id}`} onPress={() => setPick(r)} style={{ marginBottom: space.md }}>
                <Card>
                  <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                    <View style={{ width: 40, height: 40, borderRadius: radius.md, backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center', marginRight: space.md }}><Icon size={20} color={colors.primary} /></View>
                    <View style={{ flex: 1 }}>
                      <AppText variant="bodyStrong">{r.request_id}</AppText>
                      <AppText variant="small" color="textSecondary">{kindText ? `${kindText} · ` : ''}{dateTimeLabel(r.completedAt || r.createdAt)}</AppText>
                    </View>
                    <View style={{ alignItems: 'flex-end' }}>
                      <AppText variant="bodyStrong">{rupees(r.fare)}</AppText>
                      <Badge label={r.status} tone={TONE[r.status] || 'neutral'} style={{ marginTop: 2 }} />
                    </View>
                  </View>
                  <AppText variant="small" color="textSecondary" numberOfLines={1} style={{ marginTop: space.sm }}>{r.pickupAddress} → {r.dropAddress}</AppText>
                </Card>
              </Pressable>
            );
          }}
        />
      ) : null}
      <Sheet visible={Boolean(pick)} onClose={() => setPick(null)} title={pick ? pick.request_id : ''} subtitle={pick ? dateTimeLabel(pick.completedAt || pick.createdAt) : ''}>
        {pick ? (
          <View>
            <Badge label={pick.status} tone={TONE[pick.status] || 'neutral'} style={{ marginBottom: space.md }} />
            {typeLabel(pick) ? <AppText variant="bodyStrong" style={{ marginBottom: space.md }}>{typeLabel(pick)}</AppText> : null}
            <AppText variant="caption" color="textMuted">PICKUP</AppText><AppText variant="bodyStrong" style={{ marginBottom: space.md }}>{pick.pickupAddress}</AppText>
            <AppText variant="caption" color="textMuted">DROP</AppText><AppText variant="bodyStrong" style={{ marginBottom: space.md }}>{pick.dropAddress}</AppText>
            <View style={{ flexDirection: 'row' }}>
              <View style={{ flex: 1 }}><AppText variant="caption" color="textMuted">FARE</AppText><AppText variant="h3">{rupees(pick.fare)}</AppText></View>
              <View style={{ flex: 1 }}><AppText variant="caption" color="textMuted">PAYMENT</AppText><AppText variant="h3">{pick.paymentMethod === 'cash' ? 'Cash' : pick.paymentVia === 'wallet' ? 'Wallet' : 'Online'}</AppText></View>
            </View>
            {pick.settlement ? <AppText variant="small" color="textSecondary" style={{ marginTop: space.md }}>Your earnings {rupees((pick.settlement.earnings || 0) / 100)} · commission {rupees((pick.settlement.commission || 0) / 100)}</AppText> : null}
            {pick.cancelReason || pick.cancelledReason ? <AppText variant="small" color="danger" style={{ marginTop: space.md }}>{pick.cancelReason || pick.cancelledReason}</AppText> : null}
          </View>
        ) : null}
      </Sheet>
    </Screen>
  );
}
