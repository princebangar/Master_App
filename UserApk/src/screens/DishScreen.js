import React, { useMemo, useRef, useState } from 'react';
import { View, Text, ScrollView, StyleSheet, Share } from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, Share2, Star, Clock, ChevronRight, UtensilsCrossed, ShoppingBasket, Tag } from 'lucide-react-native';
import { useTheme, useThemedStyles, radius, shadow } from '../theme';
import { useBottomSpace } from '../utils/safeArea';
import { getStore, getMenu } from '../api/commerce';
import { useAsync } from '../hooks/useAsync';
import Press from '../components/Pressable';
import NetImage from '../components/NetImage';
import ImageCarousel from '../components/ImageCarousel';
import Animated, { FadeIn, FadeInDown } from 'react-native-reanimated';
import { SharedPhoto, openWithPhoto, takeFlight, useFlightTarget, useSmoothBack, FLIGHT_MS } from '../components/SharedPhoto';
import DishAdd from '../components/DishAdd';
import { HomeHeart, dishWishItem } from '../components/HomeAdd';
import CustomizeSheet from '../components/CustomizeSheet';
import FloatingCartBar from '../components/FloatingCartBar';
import { Skeleton, ErrorState } from '../components/Kit';
import { ScreenHeader } from '../components/Common';

const HERO_H = 300;
const BAR_H = 84;

/** A small veg / non-veg mark. */
function VegMark({ veg, colors }) {
  const c = veg ? colors.green : colors.danger;
  return (
    <View style={[styles.vegDot, { borderColor: c }]}>
      <View style={[styles.vegInner, { backgroundColor: c }]} />
    </View>
  );
}

/**
 * One dish in full: big photo, price and savings, description, sizes, the restaurant it comes from, and more from the same restaurant.
 * Opened from the Food home, search, the 99 Store and the restaurant menu with { id, storeId, dish? }. `dish` (when given) is what the
 * customer saw on the card, so a 99 Store price stays the 99 Store price; otherwise the dish is found in the restaurant's menu.
 */
export function DishScreen() {
  const { inset } = useBottomSpace();
  const insets = useSafeAreaInsets();
  const nav = useNavigation();
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const { params } = useRoute();
  const storeId = params?.storeId || params?.dish?.storeId;
  const dishId = params?.id || params?.dish?.id;
  const [choosing, setChoosing] = useState(null);
  // the same page opens a Grocery product ({ vertical: 'qc' }): a product, a seller's shop, no veg mark
  const vertical = params?.vertical || params?.dish?.vertical || 'food';
  const isQc = vertical === 'qc';
  const noun = isQc ? 'product' : 'dish';

  const menuReq = useAsync(storeId ? `menu:${vertical}:${storeId}` : null, () => getMenu(vertical, storeId), { enabled: !!storeId });
  const storeReq = useAsync(storeId ? `store:${vertical}:${storeId}` : null, () => getStore(vertical, storeId), { enabled: !!storeId });

  const fromMenu = useMemo(() => (menuReq.data?.dishes || []).find(d => d.id === String(dishId)), [menuReq.data, dishId]);
  const dish = params?.dish || fromMenu || null;
  const flight0 = useRef(takeFlight(params?.id || dish?.id)).current;
  // the photo that flew in from a card flies back to it when the page closes (the flight runs in the layer above the app, so it
  // keeps going while this page leaves and Home shows underneath)
  const flightTarget = useFlightTarget(HERO_H, 24);
  const pageFade = useSmoothBack(nav, flight0, flightTarget);
  const store = storeReq.data;
  const closed = store ? !store.open : false;
  const shop = useMemo(
    () => ({ id: storeId, name: store?.name || dish?.storeName || menuReq.data?.name || '', vertical }),
    [storeId, store, dish, menuReq.data, vertical],
  );
  const more = useMemo(() => {
    if (!dish) return [];
    const all = (menuReq.data?.dishes || []).filter(d => d.id !== dish.id && d.available !== false);
    const same = all.filter(d => d.category === dish.category);
    return [...same, ...all.filter(d => d.category !== dish.category)].slice(0, 10);
  }, [menuReq.data, dish]);

  const open = d => nav.push('Dish', { id: d.id, storeId, dish: d, vertical });
  const share = async () => {
    try {
      await Share.share({ message: `${dish.name}${shop.name ? ` from ${shop.name}` : ''} for ₹${dish.price}: order on our app` });
    } catch (e) {
      // the share sheet was closed: nothing to do
    }
  };

  if (!dish) {
    const loading = !menuReq.error && (menuReq.loading || !menuReq.data);
    return (
      <View style={s.page}>
        <ScreenHeader title={isQc ? 'Product' : 'Dish'} cart />
        {!storeId || !dishId ? (
          <ErrorState title={`Could not open this ${noun}`} body={`No ${noun} was selected.`} />
        ) : loading ? (
          <View style={s.skel} accessibilityRole="progressbar" accessibilityLabel="Loading">
            <Skeleton height={HERO_H - 60} rounded={radius.lg} />
            <Skeleton width="70%" height={26} />
            <Skeleton width="40%" height={18} />
            <Skeleton height={60} />
          </View>
        ) : menuReq.error && !menuReq.data ? (
          <ErrorState title={`Could not load this ${noun}`} body={menuReq.error} onAction={menuReq.reload} />
        ) : (
          <ErrorState
            title={`This ${noun} is not available any more`}
            body={isQc ? 'The seller may have removed it. You can still look at the rest of the store.' : 'The restaurant may have removed it. You can still look at the rest of the menu.'}
            actionLabel={isQc ? 'Open store' : 'Open restaurant'}
            onAction={() => (isQc ? nav.replace('Grocery', { storeId }) : nav.replace('Restaurant', { id: storeId }))}
          />
        )}
      </View>
    );
  }

  const hasVariants = dish.variants?.length > 0;
  const from = hasVariants ? dish.variants[0].price : dish.price;
  const saved = dish.mrp > dish.price && !hasVariants ? dish.mrp - dish.price : 0;
  const off = dish.available === false;

  return (
    <View style={s.page}>
      <Animated.View style={[{ flex: 1 }, pageFade]}>
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: BAR_H + 40 + inset }}>
        {/* while the card's photo is still flying in, the page's own photo and buttons wait (two copies of one picture); they fade in as it lands */}
        <Animated.View entering={flight0 ? FadeIn.delay(Math.round(FLIGHT_MS * 0.8)).duration(420) : undefined} style={{ height: HERO_H }}>
          {dish.image ? (
            <ImageCarousel images={dish.images?.length ? dish.images : [dish.image]} style={s.heroImg} dotsBottom={36} />
          ) : (
            <View style={[s.heroImg, s.heroNone]}>
              {isQc ? <ShoppingBasket size={48} color={colors.muted} /> : <UtensilsCrossed size={48} color={colors.muted} />}
            </View>
          )}
          <View style={[s.heroBtns, { top: insets.top + 12 }]}>
            <Press onPress={() => nav.goBack()} accessibilityRole="button" accessibilityLabel="Go back" style={s.heroBtn}>
              <ArrowLeft size={22} color={colors.onPrimary} />
            </Press>
            <View style={s.flex} />
            <HomeHeart style={s.heroHeart} item={isQc ? { ...dishWishItem(dish, { id: storeId, name: shop.name }), type: 'grocery', vertical: 'qc' } : dishWishItem(dish, { id: storeId, name: shop.name })} />
            <Press onPress={share} accessibilityRole="button" accessibilityLabel={`Share this ${noun}`} style={s.heroBtn}>
              <Share2 size={20} color={colors.onPrimary} />
            </Press>
          </View>
        </Animated.View>

        <Animated.View entering={flight0 ? FadeInDown.delay(260).duration(480) : undefined} style={s.sheet}>
          <View style={s.nameRow}>
            {isQc ? null : <VegMark veg={dish.veg} colors={colors} />}
            {dish.recommended ? (
              <View style={s.tag}>
                <Star size={12} color={colors.gold} fill={colors.gold} />
                <Text style={s.tagText}>Recommended</Text>
              </View>
            ) : null}
            {dish.store99 ? (
              <View style={s.tag}>
                <Tag size={12} color={colors.primary} />
                <Text style={s.tagText}>99 Store</Text>
              </View>
            ) : null}
          </View>
          <Text style={s.name}>{dish.name}</Text>
          {dish.brandName ? <Text style={s.brand}>{`by ${dish.brandName}`}</Text> : null}

          <View style={s.priceRow}>
            <Text style={s.price}>{hasVariants ? 'From ' : ''}₹{from}</Text>
            {saved ? <Text style={s.mrp}>{`₹${dish.mrp}`}</Text> : null}
            {saved ? (
              <View style={s.savePill}>
                <Text style={s.saveText}>{`You save ₹${saved}`}</Text>
              </View>
            ) : null}
            {dish.offerLabel ? (
              <View style={s.savePill}>
                <Text style={s.saveText}>{dish.offerLabel}</Text>
              </View>
            ) : null}
            {dish.unit ? <Text style={s.unit}>{dish.unit}</Text> : null}
          </View>

          {!off && dish.stockQty != null && dish.stockQty > 0 && dish.stockQty <= 5 ? (
            <Text style={[s.offNote, { color: colors.danger }]}>{`Only ${dish.stockQty} left`}</Text>
          ) : null}
          {off ? (
            <Text style={s.offNote}>
              {dish.servingLabel ? `Not available now: ${dish.servingLabel}` : 'Not available right now.'}
            </Text>
          ) : closed ? (
            <Text style={s.offNote}>{isQc ? 'This store is closed now. You can look, but not order yet.' : 'This restaurant is closed now. You can look, but not order yet.'}</Text>
          ) : null}

          {isQc ? (
            <Text style={s.desc}>
              {dish.returnDays > 0 ? `Returnable within ${dish.returnDays} ${dish.returnDays === 1 ? 'day' : 'days'} of delivery` : 'This item cannot be returned'}
            </Text>
          ) : null}

          {dish.desc ? (
            <>
              <Text style={s.h}>{`About this ${noun}`}</Text>
              <Text style={s.desc}>{dish.desc}</Text>
            </>
          ) : null}

          {hasVariants ? (
            <>
              <Text style={s.h}>Sizes</Text>
              <View style={s.card}>
                {dish.variants.map((v, i) => (
                  <View key={v.id} style={[s.varRow, i > 0 && s.line]}>
                    <Text style={s.varName} numberOfLines={1}>{v.name}</Text>
                    <Text style={s.varPrice}>{`₹${v.price}`}</Text>
                  </View>
                ))}
              </View>
              <Text style={s.hint}>You choose the size when you tap Add.</Text>
            </>
          ) : null}

          {shop.name ? (
            <>
              <Text style={s.h}>{isQc ? 'Sold by' : 'From'}</Text>
              <Press onPress={() => (isQc ? nav.navigate('Grocery', { storeId }) : nav.navigate('Restaurant', { id: storeId }))} accessibilityRole="button" accessibilityLabel={`Open ${shop.name}`} style={s.shopCard}>
                {store?.logo || store?.image ? <NetImage uri={store.logo || store.image} style={s.shopImg} /> : null}
                <View style={s.flex}>
                  <Text style={s.shopName} numberOfLines={1}>{shop.name}</Text>
                  <View style={s.shopMeta}>
                    {store?.rating ? (
                      <>
                        <Star size={12} color={colors.gold} fill={colors.gold} />
                        <Text style={s.shopMetaText}>{store.rating}</Text>
                      </>
                    ) : null}
                    {store?.time ? (
                      <>
                        <Clock size={12} color={colors.muted} />
                        <Text style={s.shopMetaText}>{store.time}</Text>
                      </>
                    ) : null}
                    {store?.area ? <Text style={s.shopMetaText} numberOfLines={1}>{store.area}</Text> : null}
                  </View>
                </View>
                <ChevronRight size={20} color={colors.muted} />
              </Press>
            </>
          ) : null}

          {more.length > 0 ? (
            <>
              <Text style={s.h}>{shop.name ? `More from ${shop.name}` : isQc ? 'More from this store' : 'More from this restaurant'}</Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} nestedScrollEnabled contentContainerStyle={s.rail}>
                {more.map(d => (
                  <Press key={d.id} onPress={() => openWithPhoto(d.id, `more-${d.id}`, d.image, () => open(d))} accessibilityRole="button" accessibilityLabel={`${d.name}, ₹${d.price}`} style={s.mini}>
                    {d.image ? <SharedPhoto tag={`more-${d.id}`}><NetImage uri={d.image} style={s.miniImg} /></SharedPhoto> :<View style={[s.miniImg, s.heroNone]} />}
                    <View style={s.miniBody}>
                      <Text style={s.miniName} numberOfLines={2}>{d.name}</Text>
                      <Text style={s.miniPrice}>{`${d.variants?.length ? 'From ' : ''}₹${d.variants?.length ? d.variants[0].price : d.price}`}</Text>
                    </View>
                  </Press>
                ))}
              </ScrollView>
            </>
          ) : null}
        </Animated.View>
      </ScrollView>

      <View style={[s.bar, { paddingBottom: 12 + inset }]}>
        <View style={s.flex}>
          <Text style={s.barPrice}>{hasVariants ? 'From ' : ''}₹{from}</Text>
          {saved ? <Text style={s.barSave}>{`You save ₹${saved}`}</Text> : null}
        </View>
        <DishAdd dish={dish} store={shop} closed={closed} onChoose={setChoosing} />
      </View>
      </Animated.View>
      <FloatingCartBar bottomOffset={BAR_H + inset + 8} />
      <CustomizeSheet dish={choosing} store={shop} visible={!!choosing} onClose={() => setChoosing(null)} />
    </View>
  );
}

const styles = StyleSheet.create({
  vegDot: { width: 18, height: 18, borderWidth: 1.5, borderRadius: 4, alignItems: 'center', justifyContent: 'center' },
  vegInner: { width: 8, height: 8, borderRadius: 4 },
});

const makeStyles = colors => StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.bg },
  flex: { flex: 1 },
  skel: { padding: 16, gap: 12 },
  heroImg: { width: '100%', height: HERO_H },
  heroNone: { backgroundColor: colors.chipBg, alignItems: 'center', justifyContent: 'center' },
  heroBtns: { position: 'absolute', left: 16, right: 16, flexDirection: 'row', alignItems: 'center', gap: 12 },
  heroBtn: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.overlay },
  heroHeart: { position: 'relative', top: 0, right: 0, width: 44, height: 44, borderRadius: 22, backgroundColor: colors.overlay },
  sheet: { marginTop: -24, borderTopLeftRadius: radius.xl || 24, borderTopRightRadius: radius.xl || 24, backgroundColor: colors.bg, paddingHorizontal: 16, paddingTop: 20 },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  tag: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, height: 26, borderRadius: radius.pill, backgroundColor: colors.chipBg },
  tagText: { fontSize: 12, fontWeight: '600', color: colors.textSecondary },
  name: { fontSize: 20, fontWeight: '700', color: colors.text, marginTop: 10 },
  brand: { fontSize: 12, color: colors.textSecondary, marginTop: 2 },
  priceRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginTop: 12 },
  price: { fontSize: 18, fontWeight: '700', color: colors.text },
  mrp: { fontSize: 13, color: colors.muted, textDecorationLine: 'line-through' },
  savePill: { paddingHorizontal: 10, height: 26, borderRadius: radius.pill, justifyContent: 'center', backgroundColor: `${colors.success}1F` },
  saveText: { fontSize: 11, fontWeight: '700', color: colors.success },
  unit: { fontSize: 13, color: colors.muted },
  offNote: { fontSize: 13, fontWeight: '600', color: colors.danger, marginTop: 10 },
  h: { fontSize: 15, fontWeight: '700', color: colors.text, marginTop: 24, marginBottom: 8 },
  desc: { fontSize: 13, lineHeight: 19, color: colors.textSecondary },
  card: { borderRadius: radius.lg, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface, paddingHorizontal: 14 },
  varRow: { flexDirection: 'row', alignItems: 'center', minHeight: 48, gap: 12 },
  line: { borderTopWidth: 1, borderTopColor: colors.borderLight },
  varName: { flex: 1, fontSize: 13, fontWeight: '500', color: colors.text },
  varPrice: { fontSize: 13, fontWeight: '700', color: colors.text },
  hint: { fontSize: 12, color: colors.muted, marginTop: 6 },
  shopCard: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface, minHeight: 72 },
  shopImg: { width: 48, height: 48, borderRadius: radius.sm },
  shopName: { fontSize: 14, fontWeight: '700', color: colors.text },
  shopMeta: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 4 },
  shopMetaText: { fontSize: 12, color: colors.textSecondary, marginRight: 6, flexShrink: 1 },
  rail: { gap: 12, paddingRight: 16 },
  mini: { width: 140, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface, overflow: 'hidden' },
  miniImg: { width: 140, height: 100 },
  miniBody: { padding: 10 },
  miniName: { fontSize: 12, fontWeight: '600', color: colors.text, minHeight: 34 },
  miniPrice: { fontSize: 13, fontWeight: '700', color: colors.text, marginTop: 4 },
  bar: { position: 'absolute', left: 0, right: 0, bottom: 0, flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 16, paddingTop: 12, backgroundColor: colors.surface, borderTopWidth: 1, borderTopColor: colors.border, ...shadow },
  barPrice: { fontSize: 16, fontWeight: '700', color: colors.text },
  barSave: { fontSize: 12, fontWeight: '600', color: colors.success, marginTop: 2 },
});
