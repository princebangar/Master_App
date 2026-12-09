import React, { useMemo, useState } from 'react';
import { View, Text, ScrollView, StyleSheet, useWindowDimensions } from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, Tag, Store } from 'lucide-react-native';
import { useNavigation } from '@react-navigation/native';
import { useTheme, useThemedStyles, radius, shadow } from '../theme';
import { useDeliveryPoint } from '../hooks/useDeliveryPoint';
import { get99Store } from '../api/commerce';
import { useAsync } from '../hooks/useAsync';
import NetImage from '../components/NetImage';
import { SharedPhoto, openWithPhoto } from '../components/SharedPhoto';
import Press from '../components/Pressable';
import { SearchBox } from '../components/Common';
import { Skeleton, EmptyState, ErrorState } from '../components/Kit';
import DishAdd from '../components/DishAdd';
import CustomizeSheet from '../components/CustomizeSheet';
import FloatingCartBar from '../components/FloatingCartBar';
import { formatINR } from '../utils/pricing';
import { usePullRefresh } from '../hooks/usePullRefresh';
import AppRefreshControl from '../components/AppRefreshControl';

/**
 * The 99 Store screen (opened from the Food tab's "99 STORE" section): dishes from restaurants at a special price. The shelf's name and its price ceiling are set by the admin,
 * each restaurant chooses its dishes, so everything here comes from the server.
 */
export function Store99Screen() {
  const navigation = useNavigation();
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const where = useDeliveryPoint(true);
  const pkey = where.point ? `${where.point.lat.toFixed(3)},${where.point.lng.toFixed(3)}` : 'none';
  const shelf = useAsync(`store99:shelf:full:${pkey}`, () => get99Store(60, { point: where.point }));
  const [q, setQ] = useState('');
  const [choosing, setChoosing] = useState(null);
  const pull = usePullRefresh(() => [shelf.reload()]);

  const data = shelf.data;
  const cw = (width - 16 * 2 - 12) / 2;
  const list = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (data?.dishes || []).filter(d => d.available && (!needle || `${d.name} ${d.storeName}`.toLowerCase().includes(needle)));
  }, [data, q]);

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
          <View style={{ flex: 1 }}>
            <Text style={s.title}>{data?.name || '99 Store'}</Text>
            <Text style={s.sub}>{data ? `Dishes under ${formatINR(data.maxPrice)}` : ' '}</Text>
          </View>
        </View>

        {data?.banner || data?.description ? (
          <LinearGradient colors={[colors.primaryDark, colors.primary, colors.primaryGradient[1]]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={s.banner}>
            <View style={{ flex: 1 }}>
              <Text style={s.bannerTitle}>{data.name}</Text>
              {data.description ? <Text style={s.bannerSub}>{data.description}</Text> : null}
            </View>
            {data.banner ? <NetImage uri={data.banner} style={s.bannerImg} /> : null}
          </LinearGradient>
        ) : null}

        <View style={{ marginTop: 12 }}>
          <SearchBox placeholder="Search the 99 Store" value={q} onChangeText={setQ} />
        </View>

        {shelf.loading && !data ? (
          <View style={s.grid} accessibilityRole="progressbar" accessibilityLabel="Loading the 99 Store">
            {[0, 1, 2, 3].map(i => (
              <Skeleton key={i} width={cw} height={230} rounded={radius.md} />
            ))}
          </View>
        ) : shelf.error && !data ? (
          <ErrorState title="Could not load the 99 Store" body={shelf.error} onAction={shelf.reload} />
        ) : list.length === 0 ? (
          <EmptyState
            icon={Tag}
            title={q.trim() ? 'No dishes found' : 'Nothing on the shelf yet'}
            body={q.trim() ? 'Try another name.' : 'Restaurants add their special-price dishes here. Check back soon.'}
            actionLabel={q.trim() ? 'Clear search' : 'Refresh'}
            onAction={q.trim() ? () => setQ('') : shelf.reload}
          />
        ) : (
          <View style={s.grid}>
            {list.map(d => (
              <View key={d.id} style={[s.card, { width: cw }]}>
                <Press onPress={() => openWithPhoto(d.id, `store99-${d.id}`, d.image, () => navigation.navigate('Dish', { id: d.id, storeId: d.storeId, dish: { ...d, store99: true } }))} accessibilityLabel={`${d.name}, details`}>
                  <SharedPhoto tag={`store99-${d.id}`}>
                    <NetImage uri={d.image} style={s.img} />
                  </SharedPhoto>
                </Press>
                <View style={s.body}>
                  <Text style={s.name} numberOfLines={2}>
                    {d.name}
                  </Text>
                  <View style={s.shopRow}>
                    <Store size={12} color={colors.muted} />
                    <Text style={s.shop} numberOfLines={1}>
                      {d.storeName}
                    </Text>
                  </View>
                  <View style={s.priceRow}>
                    <Text style={s.price}>{formatINR(d.price)}</Text>
                    {d.mrp ? <Text style={s.mrp}>{formatINR(d.mrp)}</Text> : null}
                  </View>
                  <View style={{ marginTop: 8, alignItems: 'flex-start' }}>
                    <DishAdd dish={d} store={{ id: d.storeId, name: d.storeName, vertical: 'food' }} closed={!d.storeOpen} onChoose={setChoosing} />
                  </View>
                </View>
              </View>
            ))}
          </View>
        )}
      </ScrollView>
      <FloatingCartBar bottomOffset={insets.bottom + 16} />
      <CustomizeSheet
        dish={choosing}
        store={choosing ? { id: choosing.storeId, name: choosing.storeName, vertical: 'food' } : null}
        visible={!!choosing}
        onClose={() => setChoosing(null)}
      />
    </View>
  );
}

const makeStyles = colors => StyleSheet.create({
  headRow: { flexDirection: 'row', alignItems: 'center', marginLeft: -8 },
  back: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  title: { fontSize: 24, fontWeight: '600', color: colors.text },
  sub: { fontSize: 13, color: colors.textSecondary, marginTop: 2 },
  banner: { flexDirection: 'row', alignItems: 'center', borderRadius: radius.lg, padding: 16, marginTop: 14, gap: 12 },
  bannerTitle: { color: '#fff', fontSize: 20, fontWeight: '600' },
  bannerSub: { color: 'rgba(255,255,255,0.9)', fontSize: 13, marginTop: 4 },
  bannerImg: { width: 84, height: 84, borderRadius: 42 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12, marginTop: 14 },
  card: { backgroundColor: colors.surface, borderRadius: radius.md, overflow: 'hidden', ...shadow },
  img: { width: '100%', height: 120, backgroundColor: colors.borderLight },
  body: { padding: 10 },
  name: { fontSize: 14, fontWeight: '600', color: colors.text, minHeight: 36 },
  shopRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 2 },
  shop: { fontSize: 11, color: colors.muted, flex: 1 },
  priceRow: { flexDirection: 'row', alignItems: 'baseline', gap: 6, marginTop: 6 },
  price: { fontSize: 16, fontWeight: '600', color: colors.primary },
  mrp: { fontSize: 12, color: colors.muted, textDecorationLine: 'line-through' },
});
