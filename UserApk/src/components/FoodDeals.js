import React, { useMemo, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import { Store } from './MiniIcons';
import { radius, shadow, useThemedStyles, useTheme, useVertical } from '../theme';
import { prefetchRestaurant } from '../api/commerce';
import Press from './Pressable';
import ImageCarousel from './ImageCarousel';
import { SharedPhoto, openWithPhoto } from './SharedPhoto';
import HomeAdd, { HomeHeart, dishWishItem } from './HomeAdd';
import { DishCard } from './FoodCards';
import { Reveal } from './Premium';
import HRail from './HRail';
import { formatMoney } from '../utils/money';

/** What can be ordered right now: in stock, in its window, from an open restaurant. */
const orderable = d => d.available !== false && d.storeOpen !== false;

/** Percent off a dish (0 when it is not discounted). */
export const percentOff = d => (d.mrp > d.price && d.mrp > 0 ? Math.round(((d.mrp - d.price) / d.mrp) * 100) : 0);

/** The dishes with the biggest discount first (ties: cheaper first). Only discounted, orderable dishes; at most `limit`. */
export function bestDeals(dishes, limit = 8) {
  return (dishes || [])
    .filter(d => orderable(d) && percentOff(d) > 0)
    .sort((a, b) => percentOff(b) - percentOff(a) || a.price - b.price)
    .slice(0, limit);
}

/** The cheapest orderable dishes up to a price (cheapest first), at most `limit`. A dish with sizes counts at its first size. */
export function budgetPicks(dishes, max, limit = 10) {
  const priceOf = d => d.variants?.[0]?.price ?? d.price;
  return (dishes || [])
    .filter(d => orderable(d) && priceOf(d) > 0 && priceOf(d) <= max)
    .sort((a, b) => priceOf(a) - priceOf(b))
    .slice(0, limit);
}

export const BUDGETS = [99, 149, 199, 249];

/** A deal: a wide photo with the discount as the first thing you see, then the dish, its restaurant and the price. */
export function DealCard({ dish, store, onOpen, onChoose, width = 212, index = 0 }) {
  const s = useThemedStyles(makeStyles);
  const v = useVertical('food');
  const pct = percentOff(dish);
  const tag = useRef(`deal-${dish.id}-${Math.random().toString(36).slice(2, 7)}`).current; // one tag per card
  const open = () => openWithPhoto(dish.id, tag, dish.image, () => onOpen?.()); // the photo flies to the dish page
  return (
    <Reveal index={index} style={{ width }}>
      <View style={[s.deal, { width }]}>
        <View>
          <Press feel onPressIn={() => prefetchRestaurant(dish.storeId)} onPress={open} accessibilityLabel={`${dish.name}, ${pct}% off, from ${dish.storeName}`}>
            <SharedPhoto tag={tag}>
              <ImageCarousel images={dish.images?.length ? dish.images : [dish.image]} style={[s.dealImg, { width }]} />
            </SharedPhoto>
          </Press>
          <LinearGradient colors={['rgba(0,0,0,0)', 'rgba(0,0,0,0.55)']} style={s.dealFade} pointerEvents="none" />
          <View style={[s.dealBadge, { backgroundColor: v.color }]} pointerEvents="none">
            <Text style={s.dealBadgeNum}>{pct}%</Text>
            <Text style={s.dealBadgeOff}>OFF</Text>
          </View>
          <HomeHeart style={s.dealHeart} item={dishWishItem(dish, store)} />
          <Text style={s.dealSave} numberOfLines={1} pointerEvents="none">Save ₹{formatMoney(dish.mrp - dish.price)}</Text>
          <HomeAdd dish={dish} store={store} variant="corner" service="food" onChoose={onChoose} />
        </View>
        <Press feel onPressIn={() => prefetchRestaurant(dish.storeId)} onPress={open} accessibilityLabel={`${dish.name}, ${pct}% off, from ${dish.storeName}`} style={s.dealBody}>
          <Text style={s.dealName} numberOfLines={1}>{dish.name}</Text>
          <View style={s.dealRow}>
            <Store size={12} color={s.dealSub.color} />
            <Text style={s.dealSub} numberOfLines={1}>{dish.storeName}</Text>
          </View>
          <View style={s.dealRow}>
            <Text style={[s.dealPrice, { color: v.ink }]}>₹{formatMoney(dish.price)}</Text>
            <Text style={s.dealMrp}>₹{formatMoney(dish.mrp)}</Text>
          </View>
        </Press>
      </View>
    </Reveal>
  );
}

/** "Best deals": the biggest discounts of the moment, one wide card each. Shows nothing when there are none. */
export function BestDealsRail({ dishes, foodStore, onOpen, onChoose, heading }) {
  const deals = useMemo(() => bestDeals(dishes), [dishes]);
  if (deals.length < 2) return null; // one lonely card is not a rail
  return (
    <View style={styles.block}>
      {heading}
      <HRail
        data={deals}
        contentStyle={styles.rail}
        render={(d, i) => <DealCard index={i} dish={d} store={foodStore(d)} onOpen={() => onOpen(d)} onChoose={dish => onChoose(dish, foodStore(d))} />}
      />
    </View>
  );
}

/** "Pocket friendly": pick a budget (₹99 / 149 / 199 / 249) and see the best dishes up to it. Shows nothing when no dish is that cheap. */
export function BudgetRail({ dishes, foodStore, onOpen, onChoose, heading, timeOf }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const v = useVertical('food');
  const [budget, setBudget] = useState(149);
  const picks = useMemo(() => budgetPicks(dishes, budget), [dishes, budget]);
  const anyCheap = useMemo(() => budgetPicks(dishes, BUDGETS[BUDGETS.length - 1], 1).length > 0, [dishes]);
  if (!anyCheap) return null;
  return (
    <View style={styles.block}>
      {heading}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginHorizontal: -16 }} contentContainerStyle={s.budgetRow}>
        {BUDGETS.map(b => {
          const on = b === budget;
          return (
            <Press
              key={b}
              onPress={() => setBudget(b)}
              accessibilityRole="radio"
              accessibilityState={{ selected: on }}
              accessibilityLabel={`Under ${b} rupees`}
              style={[s.budgetChip, on && { backgroundColor: v.color, borderColor: v.color }]}
            >
              <Text style={[s.budgetText, { color: on ? colors.onPrimary : colors.text }]}>Under ₹{b}</Text>
            </Press>
          );
        })}
      </ScrollView>
      {picks.length === 0 ? (
        <Text style={s.budgetEmpty}>Nothing under ₹{budget} right now. Try a higher budget.</Text>
      ) : (
        <HRail
          data={picks}
          contentStyle={styles.rail}
          render={(d, i) => (
            <DishCard
              index={i}
              dish={d}
              store={foodStore(d)}
              time={timeOf ? timeOf(d) : undefined}
              onOpen={() => onOpen(d)}
              onChoose={dish => onChoose(dish, foodStore(d))}
            />
          )}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  block: { marginTop: 16 },
  rail: { gap: 12, paddingBottom: 6 },
});

const makeStyles = colors => StyleSheet.create({
  deal: { backgroundColor: colors.surface, borderRadius: radius.lg, overflow: 'hidden', borderWidth: 1, borderColor: colors.borderLight, ...shadow },
  dealImg: { height: 112, backgroundColor: colors.borderLight },
  dealFade: { position: 'absolute', left: 0, right: 0, top: 112 - 50, height: 50 },
  dealBadge: { position: 'absolute', left: 10, top: 10, paddingHorizontal: 10, paddingVertical: 5, borderRadius: radius.sm, alignItems: 'center' },
  dealBadgeNum: { color: colors.onPrimary, fontSize: 16, fontWeight: '700', lineHeight: 18 },
  dealBadgeOff: { color: colors.onPrimary, fontSize: 9, fontWeight: '700', letterSpacing: 1, lineHeight: 11 },
  dealHeart: { top: 8, right: 8 },
  dealSave: { position: 'absolute', left: 10, bottom: 8, color: '#FFFFFF', fontSize: 11, fontWeight: '600', maxWidth: 140 },
  dealBody: { padding: 10, gap: 3 },
  dealName: { fontSize: 13, fontWeight: '700', color: colors.text },
  dealRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  dealSub: { fontSize: 11, color: colors.textSecondary, flexShrink: 1 },
  dealPrice: { fontSize: 13, fontWeight: '700' },
  dealMrp: { fontSize: 11, color: colors.muted, textDecorationLine: 'line-through' },
  budgetRow: { gap: 8, paddingBottom: 10, paddingHorizontal: 16 },
  budgetChip: { height: 30, paddingHorizontal: 12, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border },
  budgetText: { fontSize: 12, fontWeight: '600' },
  budgetEmpty: { fontSize: 13, color: colors.muted, paddingVertical: 12 },
});
