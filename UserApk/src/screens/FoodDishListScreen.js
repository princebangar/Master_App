import React, { useCallback, useMemo, useState } from 'react';
import { View, Text, ScrollView, StyleSheet, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, Flame, BadgePercent, IndianRupee, Store } from 'lucide-react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { useTheme, useThemedStyles, useVertical, radius, shadow } from '../theme';
import { useDeliveryPoint } from '../hooks/useDeliveryPoint';
import { listPopularDishes } from '../api/commerce';
import { useAsync } from '../hooks/useAsync';
import { usePullRefresh } from '../hooks/usePullRefresh';
import NetImage from '../components/NetImage';
import { SharedPhoto, openWithPhoto } from '../components/SharedPhoto';
import Press from '../components/Pressable';
import { SearchBox } from '../components/Common';
import { Skeleton, EmptyState, ErrorState } from '../components/Kit';
import DishAdd from '../components/DishAdd';
import CustomizeSheet from '../components/CustomizeSheet';
import FloatingCartBar from '../components/FloatingCartBar';
import { ProgressiveList } from '../components/Later';
import AppRefreshControl from '../components/AppRefreshControl';
import { bestDeals, budgetPicks, percentOff, BUDGETS } from '../components/FoodDeals';
import { formatINR } from '../utils/pricing';

const KINDS = {
  popular: { title: 'Popular Dishes', icon: Flame, empty: 'Dishes from open restaurants will show up here.', searchHint: 'Search popular dishes' },
  deals: { title: 'Best Deals', icon: BadgePercent, empty: 'Discounted dishes will show up here. Check back soon.', searchHint: 'Search deals' },
  budget: { title: 'Pocket Friendly', icon: IndianRupee, empty: 'Nothing is that cheap right now. Try a higher budget.', searchHint: 'Search budget dishes' },
};

/** One dish card of the grid. Memoised, so typing in the search box or picking a budget only redraws the cards that appear or go. */
const DishCard = React.memo(function DishCard({ dish: d, width, onOpen, onChoose }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const v = useVertical('food');
  const off = percentOff(d);
  return (
    <View style={[s.card, { width }]}>
      <Press onPress={() => openWithPhoto(d.id, `dishlist-${d.id}`, d.image, () => onOpen(d))} accessibilityLabel={`${d.name}, details`}>
        <SharedPhoto tag={`dishlist-${d.id}`}>
          <NetImage uri={d.image} style={s.img} />
        </SharedPhoto>
        {off > 0 ? (
          <View style={[s.off, { backgroundColor: v.color }]} pointerEvents="none">
            <Text style={s.offText}>{off}% OFF</Text>
          </View>
        ) : null}
      </Press>
      <View style={s.body}>
        <Text style={s.name} numberOfLines={2}>{d.name}</Text>
        <View style={s.shopRow}>
          <Store size={12} color={colors.muted} />
          <Text style={s.shop} numberOfLines={1}>{d.storeName}</Text>
        </View>
        <View style={s.priceRow}>
          <Text style={s.price}>{formatINR(d.variants?.[0]?.price ?? d.price)}</Text>
          {d.mrp > d.price ? <Text style={s.mrp}>{formatINR(d.mrp)}</Text> : null}
        </View>
        <View style={{ marginTop: 8, alignItems: 'flex-start' }}>
          <DishAdd dish={d} store={{ id: d.storeId, name: d.storeName, vertical: 'food' }} closed={d.storeOpen === false} onChoose={onChoose} />
        </View>
      </View>
    </View>
  );
});

/**
 * The full list behind a Food home rail's "View All": Popular (meal-time) dishes, Best Deals (biggest discount first) or Pocket Friendly (pick a budget).
 * Params: { kind: 'popular' | 'deals' | 'budget', title?, budget? }. Same dishes as the rails, just all of them.
 */
export function FoodDishListScreen() {
  const navigation = useNavigation();
  const { params } = useRoute();
  const kind = KINDS[params?.kind] ? params.kind : 'popular';
  const cfg = KINDS[kind];
  const title = params?.title || cfg.title;
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const v = useVertical('food');
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const where = useDeliveryPoint(true);
  const pkey = where.point ? `${where.point.lat.toFixed(3)},${where.point.lng.toFixed(3)}` : 'none';
  // the Food home already loaded its 20 popular dishes under this very key: they paint at once (no skeleton), the full 60 replace them when they arrive
  const quick = useAsync(`dishes:food:${pkey}:all`, () => listPopularDishes('food', { point: where.point, diet: 'all' }), { enabled: !!where.point });
  const full = useAsync(`dishes:food:full:${pkey}`, () => listPopularDishes('food', { point: where.point, limit: 60 }), { enabled: !!where.point });
  const dishes = { data: full.data || quick.data, loading: full.loading && quick.loading, error: full.data || quick.data ? '' : full.error || quick.error, reload: () => Promise.all([full.reload(), quick.reload()]) };
  const [q, setQ] = useState('');
  const [budget, setBudget] = useState(BUDGETS.includes(params?.budget) ? params.budget : 149);
  const [choosing, setChoosing] = useState(null);
  const pull = usePullRefresh(() => [dishes.reload()]);
  // one stable handler for every card, so the memoised cards are not redrawn on each keystroke
  const openDish = useCallback(d => navigation.navigate('Dish', { id: d.id, storeId: d.storeId, dish: d }), [navigation]);

  const cw = (width - 16 * 2 - 12) / 2;
  const list = useMemo(() => {
    const all = (dishes.data || []).filter(d => d.available !== false && d.storeOpen !== false);
    const base = kind === 'deals' ? bestDeals(all, 60) : kind === 'budget' ? budgetPicks(all, budget, 60) : all;
    const needle = q.trim().toLowerCase();
    return needle ? base.filter(d => `${d.name} ${d.storeName}`.toLowerCase().includes(needle)) : base;
  }, [dishes.data, kind, budget, q]);

  const locating = !where.point && where.status === 'detecting';
  const loading = locating || (!!where.point && dishes.loading && !dishes.data);
  const failed = !!dishes.error && !dishes.data;
  const needsPlace = !where.point && !locating;
  const Icon = cfg.icon;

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
          <Icon size={20} color={v.ink} />
          <Text style={s.title} accessibilityRole="header" numberOfLines={1}>{title}</Text>
        </View>

        <View style={{ marginTop: 12 }}>
          <SearchBox placeholder={cfg.searchHint} value={q} onChangeText={setQ} />
        </View>

        {kind === 'budget' ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginHorizontal: -16, marginTop: 12 }} contentContainerStyle={s.chipRow}>
            {BUDGETS.map(b => {
              const on = b === budget;
              return (
                <Press
                  key={b}
                  onPress={() => setBudget(b)}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: on }}
                  accessibilityLabel={`Under ${b} rupees`}
                  style={[s.chip, on && { backgroundColor: v.color, borderColor: v.color }]}
                >
                  <Text style={[s.chipText, { color: on ? colors.onPrimary : colors.text }]}>Under ₹{b}</Text>
                </Press>
              );
            })}
          </ScrollView>
        ) : null}

        {loading ? (
          <View style={s.grid} accessibilityRole="progressbar" accessibilityLabel={`Loading ${title}`}>
            {[0, 1, 2, 3].map(i => <Skeleton key={i} width={cw} height={230} rounded={radius.md} />)}
          </View>
        ) : needsPlace ? (
          <EmptyState icon={Store} title="Choose a delivery address" body="Pick where to deliver and we will show what is near you." actionLabel="Choose address" onAction={() => navigation.navigate('Addresses')} />
        ) : failed ? (
          <ErrorState title={`Could not load ${title}`} body={dishes.error} onAction={dishes.reload} />
        ) : list.length === 0 ? (
          <EmptyState
            icon={Icon}
            title={q.trim() ? 'No dishes found' : 'Nothing here yet'}
            body={q.trim() ? 'Try another name.' : cfg.empty}
            actionLabel={q.trim() ? 'Clear search' : 'Refresh'}
            onAction={q.trim() ? () => setQ('') : dishes.reload}
          />
        ) : (
          <View style={s.grid}>
            {/* the cards are drawn a few at a time: all 60 at once froze the screen on opening */}
            <ProgressiveList
              items={list}
              start={6}
              step={2}
              ms={70}
              render={d => <DishCard key={d.id} dish={d} width={cw} onOpen={openDish} onChoose={setChoosing} />}
            />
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
  headRow: { flexDirection: 'row', alignItems: 'center', marginLeft: -8, gap: 8 },
  back: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  title: { flex: 1, fontSize: 24, fontWeight: '600', color: colors.text },
  chipRow: { gap: 8, paddingHorizontal: 16 },
  chip: { height: 36, paddingHorizontal: 14, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border },
  chipText: { fontSize: 13, fontWeight: '600' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12, marginTop: 14 },
  card: { backgroundColor: colors.surface, borderRadius: radius.md, overflow: 'hidden', ...shadow },
  img: { width: '100%', height: 120, backgroundColor: colors.borderLight },
  off: { position: 'absolute', left: 8, top: 8, paddingHorizontal: 8, paddingVertical: 3, borderRadius: radius.sm },
  offText: { color: colors.onPrimary, fontSize: 11, fontWeight: '700' },
  body: { padding: 10 },
  name: { fontSize: 14, fontWeight: '600', color: colors.text, minHeight: 36 },
  shopRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 2 },
  shop: { fontSize: 11, color: colors.muted, flex: 1 },
  priceRow: { flexDirection: 'row', alignItems: 'baseline', gap: 6, marginTop: 6 },
  price: { fontSize: 16, fontWeight: '600', color: colors.primary },
  mrp: { fontSize: 12, color: colors.muted, textDecorationLine: 'line-through' },
});
