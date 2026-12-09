import React, { useRef } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import { Store, Pin as MapPin, Star, Clock } from './MiniIcons';
import { radius, shadow, useTheme, useThemedStyles, useVertical } from '../theme';
import { prefetchRestaurant } from '../api/commerce';
import Press from './Pressable';
import NetImage from './NetImage';
import ImageCarousel from './ImageCarousel';
import { SharedPhoto, openWithPhoto } from './SharedPhoto';
import HomeAdd, { HomeHeart, dishWishItem, storeWishItem } from './HomeAdd';
import { Badge, RatingChip, TimeBadge, Reveal } from './Premium';
import { Skeleton } from './Kit';
import { formatDistance } from '../utils/distance';
import { formatMoney } from '../utils/money';

const ROW_IMG_W = 112;
const ROW_IMG_H = 132;
const FADE = ['rgba(0,0,0,0)', 'rgba(0,0,0,0.38)'];
const FADE_STRONG = ['rgba(0,0,0,0)', 'rgba(0,0,0,0.72)'];

const VegMark = ({ veg }) => {
  const { colors } = useTheme();
  const c = veg ? colors.success : colors.danger;
  return (
    <View style={[styles.vegSq, { borderColor: c, backgroundColor: colors.surface }]} accessibilityLabel={veg ? 'Vegetarian' : 'Non-vegetarian'}>
      <View style={[styles.vegDot, { backgroundColor: c }]} />
    </View>
  );
};

/** A dish: the photo leads, with its delivery time, veg mark and ADD in the corner. Time and price are the restaurant's real ones. */
function DishCardImpl({ dish, store, time, onOpen, onChoose, width = 124, index = 0, flyPhoto = true }) {
  const s = useThemedStyles(makeStyles);
  const v = useVertical('food');
  const pct = dish.mrp > dish.price ? Math.round(((dish.mrp - dish.price) / dish.mrp) * 100) : 0;
  const unavailable = dish.available === false;
  const tag = useRef(`dish-${dish.id}-${Math.random().toString(36).slice(2, 7)}`).current; // one tag per card, so two cards of the same dish never share it
  const open = () => {
    if (flyPhoto) openWithPhoto(dish.id, tag, dish.image, () => onOpen?.()); // only the cards that ask for it: the photo flies to the dish page
    else onOpen?.();
  };
  return (
    <Reveal index={index} style={{ width }}>
      <View style={[s.card, { width }]}>
        <View>
          <Press feel onPressIn={() => prefetchRestaurant(dish.storeId)} onPress={open} accessibilityLabel={`${dish.name}, from ${dish.storeName}`}>
            <SharedPhoto tag={tag}>
              <ImageCarousel images={dish.images?.length ? dish.images : [dish.image]} style={[s.dishImg, { width, opacity: unavailable ? 0.45 : 1 }]} />
            </SharedPhoto>
          </Press>
          <LinearGradient colors={FADE} style={s.fade} pointerEvents="none" />
          <View style={s.tl} pointerEvents="none">
            <VegMark veg={dish.veg} />
          </View>
          <HomeHeart style={s.tr} item={dishWishItem(dish, store)} />
          {time && !unavailable ? <TimeBadge text={time} tone="dark" style={s.bl} compact /> : null}
          {unavailable ? (
            <Badge text={dish.servingLabel ? `Not now · ${dish.servingLabel}` : 'Unavailable'} tone="dark" style={[s.bl, { maxWidth: width - 16 }]} />
          ) : (
            <HomeAdd dish={dish} store={store} variant="corner" service="food" onChoose={onChoose} />
          )}
        </View>
        <Press feel onPressIn={() => prefetchRestaurant(dish.storeId)} onPress={open} accessibilityLabel={`${dish.name}, from ${dish.storeName}`} style={s.body}>
          <View style={s.bodyTop}>
            <SharedPhoto tag={tag} part="title">
              <Text style={s.name} numberOfLines={2}>
                {dish.name}
              </Text>
            </SharedPhoto>
            <View style={[s.row, { alignItems: 'flex-start' }]}>
              <Store size={12} color={s.sub.color} style={{ marginTop: 2 }} />
              <Text style={s.sub} numberOfLines={2}>
                {dish.storeName}
              </Text>
            </View>
          </View>
          <View style={{ gap: 2 }}>
            <View style={s.row}>
              <SharedPhoto tag={tag} part="price">
                <Text style={[s.price, { color: v.ink }]}>
                  {dish.variants?.length ? 'From ' : ''}₹{formatMoney(dish.variants?.[0]?.price ?? dish.price)}
                </Text>
              </SharedPhoto>
              {dish.mrp > dish.price ? <Text style={s.mrp}>₹{formatMoney(dish.mrp)}</Text> : null}
            </View>
            {pct > 0 ? (
              <View style={s.savePill}>
                <Text style={s.save} numberOfLines={1}>{pct}% off · save ₹{formatMoney(dish.mrp - dish.price)}</Text>
              </View>
            ) : null}
          </View>
        </Press>
      </View>
    </Reveal>
  );
}

/** A restaurant: big photo, rating, delivery time, distance, its own offer line, and a clear CLOSED state. */
function RestaurantCardImpl({ store, onOpen, width = 204, index = 0 }) {
  const s = useThemedStyles(makeStyles);
  const tag = useRef(`rest-${store.id}-${Math.random().toString(36).slice(2, 7)}`).current;
  return (
    <Reveal index={index} style={{ width }}>
      <Press feel onPressIn={() => prefetchRestaurant(store.id)} onPress={() => openWithPhoto(store.id, tag, store.image, () => onOpen?.())} accessibilityLabel={`${store.name}${store.open ? '' : ', closed'}`} style={[s.card, { width }]}>
        <View>
          <SharedPhoto tag={tag}>
            <NetImage uri={store.image} style={[s.restImg, { width, opacity: store.open ? 1 : 0.5 }]} />
          </SharedPhoto>
          {store.rating ? <RatingChip rating={store.rating} count={store.count} style={s.br} /> : null}
          <HomeHeart style={s.tr} item={storeWishItem(store)} />
          {store.open ? (
            <TimeBadge text={store.time} tone="dark" style={s.bl} />
          ) : (
            <Badge text={store.opensAt ? `Closed · opens ${store.opensAt}` : 'Closed'} tone="dark" style={s.bl} />
          )}
          {store.offer ? <Badge text={store.offer} tone="accent" service="food" style={s.tl} /> : null}
        </View>
        <View style={s.body}>
          <View style={s.bodyTop}>
            <Text style={s.name} numberOfLines={2}>
              {store.name}
            </Text>
            <Text style={s.sub} numberOfLines={2}>
              {store.tags}
            </Text>
          </View>
          {formatDistance(store.distanceKm) ? (
            <View style={s.row}>
              <MapPin size={12} color={s.sub.color} />
              <Text style={s.sub}>{formatDistance(store.distanceKm)} away</Text>
            </View>
          ) : null}
        </View>
      </Press>
    </Reveal>
  );
}

/**
 * A restaurant as a list row (the Food home list): the photo on the left with its offer line along the bottom, and on the right the
 * name, rating and delivery time, cuisines, and area with the distance. Closed: the photo dims and the corner says when it opens.
 */
function RestaurantRowCardImpl({ store, onOpen, index = 0 }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const dist = formatDistance(store.distanceKm);
  const place = [store.area, dist].filter(Boolean).join(' • ');
  const tag = useRef(`restrow-${store.id}-${Math.random().toString(36).slice(2, 7)}`).current;
  return (
    <Reveal index={index}>
      <Press feel onPressIn={() => prefetchRestaurant(store.id)} onPress={() => openWithPhoto(store.id, tag, store.image, () => onOpen?.())} accessibilityLabel={`${store.name}${store.open ? '' : ', closed'}`} style={s.rowCard}>
        <View style={s.rowImgWrap}>
          <SharedPhoto tag={tag}>
            <NetImage uri={store.image} style={[s.rowImg, { opacity: store.open ? 1 : 0.5 }]} />
          </SharedPhoto>
          {store.offer ? (
            <LinearGradient colors={FADE_STRONG} style={s.rowOffer} pointerEvents="none">
              <Text style={s.rowOfferText} numberOfLines={2}>{store.offer}</Text>
            </LinearGradient>
          ) : null}
          {store.open ? (
            <View style={s.openChip} accessibilityLabel="Open now">
              <View style={[s.openDot, { backgroundColor: colors.success }]} />
              <Text style={[s.openText, { color: colors.success }]}>Open</Text>
            </View>
          ) : null}
          {!store.open ? (
            <Badge text={store.opensAt ? `Closed · opens ${store.opensAt}` : 'Closed'} tone="dark" style={s.rowClosed} />
          ) : null}
          <HomeHeart style={s.tr} item={storeWishItem(store)} />
        </View>
        <View style={s.rowBody}>
          <Text style={s.rowName} numberOfLines={2}>{store.name}</Text>
          <View style={[s.row, s.rowWrap]}>
            {store.rating ? (
              <View style={[s.ratePill, { backgroundColor: colors.success }]}>
                <Text style={s.rateText}>{store.rating}</Text>
                <Star size={10} color="#FFFFFF" fill="#FFFFFF" />
              </View>
            ) : null}
            {store.rating && store.count ? <Text style={[s.rowSub, s.rowNoShrink]}>({store.count})</Text> : null}
            {store.time ? (
              <View style={s.timePill}>
                <Clock size={12} color={colors.textSecondary} />
                <Text style={s.timeText}>{store.time}</Text>
              </View>
            ) : null}
          </View>
          {!store.open && store.opensAt ? <Text style={[s.rowSub, { color: colors.danger || colors.muted }]} numberOfLines={1}>Opens {store.opensAt}</Text> : null}
          {store.tags ? <Text style={s.rowSub} numberOfLines={2}>{store.tags}</Text> : null}
          {place ? (
            <View style={s.placeRow}>
              <MapPin size={13} color={colors.muted} />
              <Text style={[s.rowSub, { flex: 1 }]} numberOfLines={1}>{place}</Text>
            </View>
          ) : null}
        </View>
      </Press>
    </Reveal>
  );
}

export function RestaurantRowSkeleton() {
  const s = useThemedStyles(makeStyles);
  return (
    <View style={s.rowCard} accessibilityRole="progressbar" accessibilityLabel="Loading restaurant">
      <Skeleton width={ROW_IMG_W} height={ROW_IMG_H} rounded={radius.md} />
      <View style={s.rowBody}>
        <SkLine textStyle={s.rowName} width="75%" />
        <SkLine textStyle={s.rowMeta} width="50%" />
        <SkLine textStyle={s.rowSub} width="65%" />
        <SkLine textStyle={s.rowSub} width="45%" />
      </View>
    </View>
  );
}

/**
 * One line of a card's text as a placeholder. It holds an invisible copy of the real text style, so the line is exactly as tall as the real
 * one and the skeleton card ends up the same size as the card it stands in for.
 */
export function SkLine({ textStyle, width, bar = 0.7 }) {
  return (
    <View>
      <Text style={[textStyle, { opacity: 0 }]}> </Text>
      <View style={styles.skLine} pointerEvents="none">
        <Skeleton width={width} height={Math.round((textStyle.fontSize || 14) * bar)} rounded={6} />
      </View>
    </View>
  );
}

/** The card shapes below are built from the same styles as DishCard and RestaurantCard (card, image, body), so they match them exactly. */
export function DishCardSkeleton({ width = 124 }) {
  const s = useThemedStyles(makeStyles);
  return (
    <View style={[s.card, { width }]} accessibilityRole="progressbar" accessibilityLabel="Loading dish">
      <Skeleton width={width} height={s.dishImg.height} rounded={0} />
      <View style={s.body}>
        <View style={s.bodyTop}>
          <View>
            <SkLine textStyle={s.name} width="80%" />
            <SkLine textStyle={s.name} width="50%" />
          </View>
          <SkLine textStyle={s.sub} width={width - 52} />
        </View>
        <View style={{ gap: 2 }}>
          <SkLine textStyle={s.price} width="45%" />
          <SkLine textStyle={s.save} width="70%" />
        </View>
      </View>
    </View>
  );
}

export function RestaurantCardSkeleton({ width = 204 }) {
  const s = useThemedStyles(makeStyles);
  return (
    <View style={[s.card, { width }]} accessibilityRole="progressbar" accessibilityLabel="Loading restaurant">
      <Skeleton width={width} height={s.restImg.height} rounded={0} />
      <View style={s.body}>
        <View style={s.bodyTop}>
          <SkLine textStyle={s.name} width="70%" />
          <SkLine textStyle={s.sub} width="55%" />
        </View>
        <View style={s.row}>
          <SkLine textStyle={s.sub} width={44} />
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  skLine: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, justifyContent: 'center' },
  vegSq: { width: 18, height: 18, borderWidth: 1.5, borderRadius: 4, alignItems: 'center', justifyContent: 'center' },
  vegDot: { width: 8, height: 8, borderRadius: 4 },
});

const makeStyles = colors =>
  StyleSheet.create({
    card: { backgroundColor: colors.surface, borderRadius: radius.lg, overflow: 'hidden', flex: 1, borderWidth: 1, borderColor: colors.borderLight, ...shadow },
    // fixed photo height and a body that fills the card: in a row the photos, the names (top) and the prices (bottom) line up
    dishImg: { height: 98, backgroundColor: colors.borderLight },
    restImg: { height: 100, backgroundColor: colors.borderLight },
    fade: { position: 'absolute', left: 0, right: 0, top: 98 - 42, height: 42 },
    tl: { position: 'absolute', top: 8, left: 8 },
    tr: { position: 'absolute', top: 8, right: 8 },
    bl: { position: 'absolute', bottom: 6, left: 6 },
    br: { position: 'absolute', bottom: 8, right: 8 },
    body: { padding: 9, gap: 5, flex: 1, justifyContent: 'space-between' },
    bodyTop: { gap: 3 },
    row: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    name: { fontSize: 12, fontWeight: '600', color: colors.text },
    sub: { fontSize: 11, color: colors.textSecondary, flexShrink: 1 },
    price: { fontSize: 12, fontWeight: '700' },
    mrp: { fontSize: 11, color: colors.muted, textDecorationLine: 'line-through' },
    save: { fontSize: 10, fontWeight: '600', color: colors.success },
    savePill: { alignSelf: 'flex-start', paddingHorizontal: 7, paddingVertical: 2, borderRadius: radius.xs, backgroundColor: `${colors.success}1A` },
    rowCard: { flexDirection: 'row', gap: 12, padding: 10, marginVertical: 6, borderRadius: radius.lg, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.borderLight, ...shadow },
    rowImgWrap: { width: ROW_IMG_W, height: ROW_IMG_H, borderRadius: radius.md, overflow: 'hidden', backgroundColor: colors.borderLight },
    rowImg: { width: ROW_IMG_W, height: ROW_IMG_H },
    rowOffer: { position: 'absolute', left: 0, right: 0, bottom: 0, paddingHorizontal: 10, paddingTop: 22, paddingBottom: 8 },
    rowOfferText: { color: '#FFFFFF', fontSize: 12, fontWeight: '700', letterSpacing: 0.2 },
    rowClosed: { position: 'absolute', left: 8, top: 8, maxWidth: ROW_IMG_W - 52 },
    rowBody: { flex: 1, gap: 5, paddingTop: 2 },
    openChip: { position: 'absolute', left: 8, top: 8, maxWidth: ROW_IMG_W - 52, flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 3, borderRadius: radius.pill, backgroundColor: 'rgba(255,255,255,0.94)' },
    openDot: { width: 6, height: 6, borderRadius: 3 },
    openText: { fontSize: 10, fontWeight: '600' },
    rowName: { fontSize: 14, fontWeight: '700', color: colors.text },
    ratePill: { flexDirection: 'row', alignItems: 'center', gap: 3, paddingHorizontal: 7, paddingVertical: 3, borderRadius: radius.xs },
    rateText: { color: '#FFFFFF', fontSize: 11, fontWeight: '700' },
    rowWrap: { flexWrap: 'wrap', rowGap: 4 },
    timePill: { flexDirection: 'row', alignItems: 'center', gap: 4 },
    timeText: { fontSize: 11, fontWeight: '600', color: colors.textSecondary },
    placeRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 'auto', paddingTop: 7, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
    rowMeta: { fontSize: 12, fontWeight: '600', color: colors.text, flexShrink: 1 },
    rowNoShrink: { flexShrink: 0 },
    rowSub: { fontSize: 12, color: colors.textSecondary },
  });

// A re-draw of a list (the Veg switch, a filter) leaves the cards that stay exactly as they are: a card is drawn again only when its own data
// changes. The callbacks are rebuilt on every draw of the list but only ever act on the same dish / store, so they are not compared.
const sameDish = (a, b) => a.dish === b.dish && a.time === b.time && a.width === b.width && a.index === b.index && a.flyPhoto === b.flyPhoto && a.store?.id === b.store?.id && a.store?.name === b.store?.name;
const sameStore = (a, b) => a.store === b.store && a.width === b.width && a.index === b.index;
export const DishCard = React.memo(DishCardImpl, sameDish);
export const RestaurantCard = React.memo(RestaurantCardImpl, sameStore);
export const RestaurantRowCard = React.memo(RestaurantRowCardImpl, sameStore);
