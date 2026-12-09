import React, { useMemo, useState } from 'react';
import { View, Text, ScrollView, StyleSheet, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, Store } from 'lucide-react-native';
import { useNavigation } from '@react-navigation/native';
import { useTheme, useThemedStyles, useVertical } from '../theme';
import { useDeliveryPoint } from '../hooks/useDeliveryPoint';
import { listStores, pointKey } from '../api/commerce';
import { useAsync } from '../hooks/useAsync';
import { usePullRefresh } from '../hooks/usePullRefresh';
import Press from '../components/Pressable';
import { SearchBox } from '../components/Common';
import { EmptyState, ErrorState } from '../components/Kit';
import FloatingCartBar from '../components/FloatingCartBar';
import AppRefreshControl from '../components/AppRefreshControl';
import { SellerRailCard, SellerRailCardSkeleton } from '../components/GroceryCards';

/**
 * The full list behind Dailyneeds Home's "Top Sellers" "View All": every grocery seller that serves the delivery point, open ones first.
 * Tapping a seller opens that seller's shelf (same as the rail on Home).
 */
export function GrocerySellersScreen() {
  const navigation = useNavigation();
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const v = useVertical('grocery');
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const where = useDeliveryPoint(true);
  const pkey = pointKey(where.point);
  const sellers = useAsync(`qc:sellers:all:${pkey}`, () => listStores('qc', { limit: 60, point: where.point }), { enabled: !!where.point });
  const [q, setQ] = useState('');
  const pull = usePullRefresh(() => [sellers.reload()]);

  const cardW = width - 32;
  const list = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const all = [...(sellers.data || [])].sort((a, b) => Number(b.open) - Number(a.open));
    return needle ? all.filter(st => `${st.name} ${st.area || ''}`.toLowerCase().includes(needle)) : all;
  }, [sellers.data, q]);

  const locating = !where.point && where.status === 'detecting';
  const loading = locating || (!!where.point && sellers.loading && !sellers.data);
  const failed = !!sellers.error && !sellers.data;
  const needsPlace = !where.point && !locating;

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <ScrollView
        refreshControl={<AppRefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} progressViewOffset={insets.top} />}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingTop: insets.top + 8, paddingHorizontal: 16, paddingBottom: insets.bottom + 110 }}
      >
        <View style={s.headRow}>
          <Press onPress={() => navigation.goBack()} accessibilityRole="button" accessibilityLabel="Back" style={s.back}>
            <ArrowLeft size={22} color={colors.text} />
          </Press>
          <Store size={20} color={v.ink} />
          <Text style={s.title} accessibilityRole="header" numberOfLines={1}>Top Sellers</Text>
        </View>

        <View style={{ marginTop: 12 }}>
          <SearchBox placeholder="Search sellers" value={q} onChangeText={setQ} />
        </View>

        {loading ? (
          <View style={s.list} accessibilityRole="progressbar" accessibilityLabel="Loading sellers">
            {[0, 1, 2].map(i => <SellerRailCardSkeleton key={i} width={cardW} />)}
          </View>
        ) : needsPlace ? (
          <EmptyState icon={Store} title="Choose a delivery address" body="Pick where to deliver and we will show the sellers near you." actionLabel="Choose address" onAction={() => navigation.navigate('Addresses')} />
        ) : failed ? (
          <ErrorState title="Could not load sellers" body={sellers.error} onAction={sellers.reload} />
        ) : list.length === 0 ? (
          <EmptyState
            icon={Store}
            title={q.trim() ? 'No sellers found' : 'No sellers near you yet'}
            body={q.trim() ? 'Try another name.' : 'Grocery sellers that deliver to you will show up here.'}
            actionLabel={q.trim() ? 'Clear search' : 'Refresh'}
            onAction={q.trim() ? () => setQ('') : sellers.reload}
          />
        ) : (
          <View style={s.list}>
            {list.map((st, i) => (
              <SellerRailCard key={st.id} index={i} store={st} width={cardW} onOpen={() => navigation.navigate('Grocery', { storeId: st.id })} />
            ))}
          </View>
        )}
      </ScrollView>
      <FloatingCartBar bottomOffset={insets.bottom + 16} />
    </View>
  );
}

const makeStyles = colors => StyleSheet.create({
  headRow: { flexDirection: 'row', alignItems: 'center', marginLeft: -8, gap: 8 },
  back: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  title: { flex: 1, fontSize: 24, fontWeight: '600', color: colors.text },
  list: { gap: 14, marginTop: 14 },
});
