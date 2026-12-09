import React, { useRef } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import { Store, Bike, Clock, MapPin, Award, Star, Zap, Apple, Milk, Cookie, CupSoda, SprayCan, Wheat, Carrot, ShoppingBasket } from 'lucide-react-native';
import { radius, shadow, useTheme, useThemedStyles, useVertical } from '../theme';
import Press from './Pressable';
import NetImage from './NetImage';
import ImageCarousel from './ImageCarousel';
import { SharedPhoto, openWithPhoto } from './SharedPhoto';
import HomeAdd, { HomeHeart, sellerWishItem } from './HomeAdd';
import { Badge, Reveal } from './Premium';
import { Skeleton } from './Kit';
import { formatMoney } from '../utils/money';
import { prefetchQcSeller } from '../api/commerce';
import { SkLine } from './FoodCards';

/** The big "delivery in N minutes" badge at the top of the grocery tab. `time` is the store's own; without one nothing is shown. */
export function DeliveryBadge({ time, open = true }) {
  const s = useThemedStyles(makeStyles);
  const v = useVertical('grocery');
  if (!time) return null;
  return (
    <View style={[s.timeBadge, { backgroundColor: v.color }]} accessibilityLabel={`Delivery in ${time}`}>
      <Zap size={22} color={v.onColor} fill={v.onColor} />
      <View style={{ flex: 1 }}>
        <Text style={[s.timeBig, { color: v.onColor }]}>{time}</Text>
        <Text style={[s.timeSmall, { color: v.onColor }]}>{open ? 'Delivery from your store' : 'The store is closed right now'}</Text>
      </View>
    </View>
  );
}

// the icon follows the category's name; a name that says nothing gets the basket
const iconFor = name => {
  const n = String(name || '').toLowerCase();
  if (/fruit/.test(n)) return Apple;
  if (/veg/.test(n)) return Carrot;
  if (/dairy|milk|egg|bread/.test(n)) return Milk;
  if (/snack|biscuit|cookie|sweet|chocolate/.test(n)) return Cookie;
  if (/drink|beverage|juice|cold|tea|coffee/.test(n)) return CupSoda;
  if (/clean|personal|care|home|house|soap/.test(n)) return SprayCan;
  if (/atta|rice|dal|grain|oil|ghee|masala|spice/.test(n)) return Wheat;
  return ShoppingBasket;
};

/** Category tiles: rounded, a light green wash, three to a row. `cats` are the real product categories. */
export function CategoryGrid({ cats, active, onPick }) {
  const s = useThemedStyles(makeStyles);
  const v = useVertical('grocery');
  if (!cats.length) return null;
  return (
    <View style={s.catGrid} accessibilityRole="radiogroup">
      {cats.map((c, i) => {
        const Icon = iconFor(c);
        const on = active === c;
        return (
          <Reveal key={c} index={i} style={s.catCell}>
            <Press
              feel
              onPress={() => onPick(on ? null : c)}
              accessibilityRole="radio"
              accessibilityState={{ checked: on }}
              style={[s.catTile, { backgroundColor: on ? v.color : v.tint, borderColor: on ? v.color : v.dark + '33' }]}
            >
              <Icon size={26} color={on ? v.onColor : v.ink} />
              <Text style={[s.catLabel, { color: on ? v.onColor : v.ink }]} numberOfLines={2}>
                {c}
              </Text>
            </Press>
          </Reveal>
        );
      })}
    </View>
  );
}

/** The card's loading shape: built from the same styles as ProductCard (card, image, body), so it is exactly the same size. */
export function ProductCardSkeleton({ width }) {
  const s = useThemedStyles(makeStyles);
  return (
    // the same wrapper the real card has (Reveal gives it its width), so a grid lays the placeholders out like the cards
    <View style={{ width }}>
      <View style={[s.card, { width }]} accessibilityRole="progressbar" accessibilityLabel="Loading product">
        <Skeleton width={width} height={s.img.height} rounded={0} />
        <View style={s.body}>
          <View style={s.bodyTop}>
            <SkLine textStyle={s.unit} width="40%" />
            <View>
              <SkLine textStyle={s.name} width="85%" />
              <SkLine textStyle={s.name} width="55%" />
            </View>
          </View>
          <SkLine textStyle={s.price} width="50%" />
        </View>
      </View>
    </View>
  );
}

/** The loading shape of a seller card in the Top Sellers rail: the same styles as SellerRailCard (cover, logo, name, place, chips). */
export function SellerRailCardSkeleton({ width }) {
  const s = useThemedStyles(makeStyles);
  return (
    <View style={{ width }}>
      <View style={[s.card, { width }]} accessibilityRole="progressbar" accessibilityLabel="Loading store">
        <Skeleton width={width} height={s.sellerCover.height} rounded={0} />
        <View style={s.sellerBody}>
          <Skeleton width={48} height={48} rounded={radius.md} style={{ position: 'absolute', top: -24, left: 12 }} />
          <Skeleton width="70%" height={16} rounded={8} />
          <Skeleton width="50%" height={12} rounded={6} />
          <View style={s.sellerChips}>
            <Skeleton width={64} height={22} rounded={radius.pill} />
            <Skeleton width={52} height={22} rounded={radius.pill} />
          </View>
        </View>
      </View>
    </View>
  );
}

/** Under a product's price: the seller's average rating and the delivery time the seller set. Each is left out when the store has none. */
function CardMeta({ store, wide }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const v = useVertical('grocery');
  if (!store) return null;
  const mt = wide ? s.metaTextWide : null;
  const rating = store.rating; // the seller's average; "New" until the seller's first rating
  const time = store.time;
  return (
    <View style={s.meta} accessibilityLabel={`${rating ? `Rated ${rating}. ` : 'New seller. '}${time ? `Delivery in ${time}` : ''}`}>
      <View style={s.metaItem}>
        <Star size={wide ? 12 : 10} color={colors.gold} fill={colors.gold} />
        <Text style={[s.metaText, mt]}>{rating || 'New'}</Text>
      </View>
      {time ? (
        <View style={[s.metaItem, s.metaFlex]}>
          <Clock size={wide ? 12 : 10} color={v.ink} />
          <Text style={[s.metaText, mt, { color: v.ink }]} numberOfLines={1}>{time}</Text>
        </View>
      ) : null}
    </View>
  );
}

/** One tag per card (two cards of the same product never share it) + the tap that flies the photo to the product page. */
const useFlyOpen = (p, onOpen) => {
  const tag = useRef(`prod-${p.id}-${Math.random().toString(36).slice(2, 7)}`).current;
  return { tag, open: () => openWithPhoto(p.id, tag, p.image, () => onOpen?.()) };
};

/** A product: photo, + in its corner (it becomes - 1 + there), a discount chip only when the product really has a list price above its price. */
export function ProductCard({ p, store, width, onOpen, onChoose, closed, index = 0 }) {
  const s = useThemedStyles(makeStyles);
  const v = useVertical('grocery');
  const off = p.mrp > p.price ? Math.round(((p.mrp - p.price) / p.mrp) * 100) : 0;
  const fly = useFlyOpen(p, onOpen);
  // a rail card (about 104 wide) keeps the small shape; a grid card (about half the screen) gets a taller photo and larger text, so the + and the heart have room
  const wide = width >= 140;
  return (
    <Reveal index={index} style={{ width }}>
      <View style={[s.card, { width }]}>
        <View>
          <Press feel onPress={fly.open} accessibilityLabel={`${p.name}, details`}>
            <SharedPhoto tag={fly.tag}>
              <ImageCarousel images={p.images?.length ? p.images : [p.image]} style={[s.img, wide && s.imgWide, { width }]} resizeMode="cover" />
            </SharedPhoto>
          </Press>
          {off > 0 ? (
            <View style={[s.offChip, { backgroundColor: v.color }]} pointerEvents="none">
              <Text style={[s.offChipText, { color: v.onColor }]} numberOfLines={1}>{off}% OFF</Text>
            </View>
          ) : null}
          <HomeHeart
            style={s.heart}
            item={{
              id: p.id,
              name: p.name,
              price: p.price,
              oldPrice: p.mrp || undefined,
              image: p.image,
              shop: store.name,
              type: 'grocery',
              vertical: 'qc',
              storeId: store.id,
              veg: p.veg,
              choose: p.variants?.length > 0 || p.addonIds?.length > 0,
            }}
          />
          {closed ? <Badge text="Store closed" tone="dark" style={s.bl} /> : <HomeAdd dish={p} store={store} variant="corner" service="grocery" onChoose={onChoose} />}
          {p.available === false && !closed ? <Badge text="Unavailable" tone="dark" style={s.bl} /> : null}
        </View>
        <Press feel onPress={fly.open} accessibilityLabel={`${p.name}, details`} style={[s.body, wide && s.bodyWide]}>
          <View style={s.bodyTop}>
            {p.unit ? <Text style={[s.unit, wide && s.unitWide]}>{p.unit}</Text> : null}
            <Text style={[s.name, wide && s.nameWide]} numberOfLines={2}>
              {p.name}
            </Text>
          </View>
          <View style={[s.row, wide && s.rowWide]}>
            <Text style={[s.price, wide && s.priceWide, { color: v.ink }]}>
              {p.variants?.length ? 'From ' : ''}₹{formatMoney(p.variants?.[0]?.price ?? p.price)}
            </Text>
            {p.mrp > p.price ? <Text style={[s.mrp, wide && s.mrpWide]}>₹{formatMoney(p.mrp)}</Text> : null}
          </View>
          <CardMeta store={store} wide={wide} />
        </Press>
      </View>
    </Reveal>
  );
}

/**
 * A Best Seller: a wider card than the normal product card, with a rank ribbon (#1, #2 ...) and how many the store really sold lately.
 * `rank` is 1-based, `sold` is the delivered quantity (hidden when unknown).
 */
export function BestSellerCard({ p, store, width, rank, sold, onOpen, onChoose, closed, index = 0 }) {
  const s = useThemedStyles(makeStyles);
  const v = useVertical('grocery');
  const off = p.mrp > p.price ? Math.round(((p.mrp - p.price) / p.mrp) * 100) : 0;
  const fly = useFlyOpen(p, onOpen);
  return (
    <Reveal index={index} style={{ width }}>
      <View style={[s.card, s.bsCard, { width, borderColor: v.color }]}>
        <View>
          <Press feel onPress={fly.open} accessibilityLabel={`${p.name}, best seller number ${rank}`}>
            <SharedPhoto tag={fly.tag}>
              <NetImage uri={p.image} style={[s.bsImg, { width }]} resizeMode="cover" />
            </SharedPhoto>
          </Press>
          <View style={[s.rank, { backgroundColor: v.color }]} pointerEvents="none">
            <Award size={11} color={v.onColor} />
            <Text style={[s.rankText, { color: v.onColor }]}>{`#${rank}`}</Text>
          </View>
          <HomeHeart
            style={s.heart}
            item={{ id: p.id, name: p.name, price: p.price, oldPrice: p.mrp || undefined, image: p.image, shop: store.name, type: 'grocery', vertical: 'qc', storeId: store.id, veg: p.veg, choose: p.variants?.length > 0 || p.addonIds?.length > 0 }}
          />
        </View>
        <Press feel onPress={fly.open} accessibilityLabel={`${p.name}, details`} style={s.bsBody}>
          <Text style={s.name} numberOfLines={2}>{p.name}</Text>
          {sold ? <Text style={[s.soldText, { color: v.ink }]}>{`${sold} sold this month`}</Text> : p.unit ? <Text style={s.unit}>{p.unit}</Text> : null}
          <View style={s.bsFoot}>
            <View>
              <Text style={[s.price, { color: v.ink }]}>{p.variants?.length ? 'From ' : ''}₹{formatMoney(p.variants?.[0]?.price ?? p.price)}</Text>
              {p.mrp > p.price ? <Text style={s.mrp}>₹{formatMoney(p.mrp)}{off ? `  ${off}% off` : ''}</Text> : null}
              <CardMeta store={store} />
            </View>
            {closed ? <Badge text="Closed" tone="dark" /> : <HomeAdd dish={p} store={store} variant="capsule" service="grocery" onChoose={onChoose} />}
          </View>
        </Press>
      </View>
    </Reveal>
  );
}

/**
 * A seller (store) on Home under "Top Sellers": cover photo with rating and a heart (save the seller), logo, name, area and distance,
 * delivery time, hours and the seller's own offer. Tapping opens that seller's page.
 */
export function SellerRailCard({ store, width, onOpen, index = 0 }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const v = useVertical('grocery');
  const open = store.open;
  const tag = useRef(`seller-${store.id}-${Math.random().toString(36).slice(2, 7)}`).current;
  const cover = store.image || store.logo;
  const where = [store.area, store.distanceKm != null ? `${store.distanceKm < 10 ? store.distanceKm.toFixed(1) : Math.round(store.distanceKm)} km` : ''].filter(Boolean).join(' · ');
  return (
    <View style={{ width }}>
      <View style={[s.card, { width }]}>
        <Press feel onPressIn={() => prefetchQcSeller(store.id)} onPress={() => openWithPhoto(store.id, tag, cover, () => onOpen?.(), { shade: true })} accessibilityRole="button" accessibilityLabel={`${store.name}, ${open ? 'open' : 'closed'}, see products`}>
          <View>
            {cover ? <SharedPhoto tag={tag}><NetImage uri={cover} style={[s.sellerCover, { width }]} resizeMode="cover" /></SharedPhoto> : <View style={[s.sellerCover, s.sellerEmpty, { width }]}><Store size={34} color={colors.textSecondary} /></View>}
            <LinearGradient colors={['transparent', 'rgba(0,0,0,0.55)']} style={s.sellerShade} pointerEvents="none" />
            <View style={[s.sellerTag, { backgroundColor: open ? v.color : colors.text }]}>
              <Text style={[s.rankText, { color: open ? v.onColor : colors.bg }]}>{open ? 'Open now' : store.opensAt ? `Opens ${store.opensAt}` : 'Closed'}</Text>
            </View>
            <View style={s.sellerRatingPill}>
              <Star size={12} color={colors.gold} fill={colors.gold} />
              <Text style={s.sellerRatingText}>{store.rating ? `${store.rating}${store.count ? ` (${store.count})` : ''}` : 'New'}</Text>
            </View>
          </View>
          <View style={s.sellerBody}>
            <View style={s.sellerLogo}>
              {store.logo || store.image ? <NetImage uri={store.logo || store.image} style={s.sellerLogoImg} resizeMode="cover" /> : <View style={[s.sellerLogoImg, s.sellerEmpty]}><Store size={20} color={colors.textSecondary} /></View>}
            </View>
            <Text style={s.sellerName} numberOfLines={1}>{store.name}</Text>
            {where ? (
              <View style={s.sellerMeta}>
                <MapPin size={12} color={colors.textSecondary} />
                <Text style={[s.sellerMetaText, s.flex1]} numberOfLines={1}>{where}</Text>
              </View>
            ) : null}
            <View style={s.sellerChips}>
              {store.time ? (
                <View style={s.sellerChip}>
                  <Bike size={12} color={v.ink} />
                  <Text style={[s.sellerChipText, { color: v.ink }]}>{store.time}</Text>
                </View>
              ) : null}
              {store.hours ? (
                <View style={s.sellerChip}>
                  <Clock size={12} color={colors.textSecondary} />
                  <Text style={s.sellerChipText}>{store.hours}</Text>
                </View>
              ) : null}
            </View>
            {store.offer ? <Text style={[s.sellerOffer, { color: v.ink }]} numberOfLines={1}>{store.offer}</Text> : null}
          </View>
        </Press>
        <HomeHeart style={s.sellerHeart} item={sellerWishItem(store)} />
      </View>
    </View>
  );
}

const makeStyles = colors =>
  StyleSheet.create({
    sellerCover: { height: 88, backgroundColor: colors.borderLight },
    sellerEmpty: { alignItems: 'center', justifyContent: 'center' },
    sellerShade: { position: 'absolute', left: 0, right: 0, bottom: 0, height: 56 },
    sellerTag: { position: 'absolute', top: 8, left: 8, paddingHorizontal: 8, paddingVertical: 3, borderRadius: radius.pill },
    sellerHeart: { top: 8, right: 8 },
    sellerRatingPill: { position: 'absolute', right: 8, bottom: 8, flexDirection: 'row', alignItems: 'center', gap: 3, paddingHorizontal: 8, paddingVertical: 3, borderRadius: radius.pill, backgroundColor: 'rgba(0,0,0,0.6)' },
    sellerRatingText: { fontSize: 11, fontWeight: '700', color: '#FFFFFF' },
    sellerBody: { padding: 12, paddingTop: 28, gap: 6 },
    sellerLogo: { position: 'absolute', top: -24, left: 12, width: 48, height: 48, borderRadius: radius.md, borderWidth: 2, borderColor: colors.surface, backgroundColor: colors.surface, overflow: 'hidden', ...shadow },
    sellerLogoImg: { width: '100%', height: '100%' },
    sellerName: { fontSize: 16, fontWeight: '700', color: colors.text },
    sellerMeta: { flexDirection: 'row', alignItems: 'center', gap: 4 },
    flex1: { flex: 1 },
    sellerMetaText: { fontSize: 12, fontWeight: '500', color: colors.textSecondary },
    sellerChips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
    sellerChip: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, height: 24, borderRadius: radius.pill, backgroundColor: colors.chipBg },
    sellerChipText: { fontSize: 11, fontWeight: '600', color: colors.textSecondary },
    sellerOffer: { fontSize: 12, fontWeight: '700' },
    bsCard: { borderWidth: 1.5 },
    bsImg: { height: 112, backgroundColor: colors.borderLight },
    rank: { position: 'absolute', top: 8, left: 8, flexDirection: 'row', alignItems: 'center', gap: 3, paddingHorizontal: 7, paddingVertical: 3, borderRadius: radius.pill },
    rankText: { fontSize: 11, fontWeight: '700' },
    bsBody: { padding: 10, gap: 4, flex: 1, justifyContent: 'space-between' },
    soldText: { fontSize: 11, fontWeight: '600' },
    bsFoot: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6, marginTop: 4 },
    timeBadge: { flexDirection: 'row', alignItems: 'center', gap: 12, borderRadius: radius.lg, paddingHorizontal: 16, paddingVertical: 14, ...shadow },
    timeBig: { fontSize: 22, fontWeight: '700' },
    timeSmall: { fontSize: 12, fontWeight: '600', opacity: 0.9 },
    catGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 4 },
    catCell: { width: '30.8%' },
    catTile: { minHeight: 96, borderWidth: 1, borderRadius: radius.lg, padding: 12, alignItems: 'flex-start', justifyContent: 'space-between' },
    catLabel: { fontSize: 13, fontWeight: '600' },
    card: { backgroundColor: colors.surface, borderRadius: radius.lg, overflow: 'hidden', flex: 1, ...shadow },
    // fixed photo height and a body that fills the card: in a row the photos, names (top) and prices (bottom) line up
    img: { height: 76, backgroundColor: colors.borderLight },
    imgWide: { height: 136 },
    tl: { position: 'absolute', top: 8, left: 8 },
    offChip: { position: 'absolute', top: 0, left: 0, paddingHorizontal: 7, paddingVertical: 3, borderBottomRightRadius: 10, ...shadow },
    offChipText: { fontSize: 11, fontWeight: '800', letterSpacing: 0.2 },
    bl: { position: 'absolute', bottom: 8, left: 8 },
    heart: { top: 8, right: 8 },
    body: { padding: 8, gap: 4, flex: 1, justifyContent: 'space-between' },
    bodyWide: { padding: 12, gap: 8, justifyContent: 'flex-start' },
    unitWide: { fontSize: 12 },
    nameWide: { fontSize: 14, fontWeight: '600', lineHeight: 20, minHeight: 40 },
    priceWide: { fontSize: 18 },
    mrpWide: { fontSize: 12 },
    metaTextWide: { fontSize: 11 },
    bodyTop: { gap: 4 },
    unit: { fontSize: 9, fontWeight: '500', color: colors.textSecondary },
    name: { fontSize: 11, fontWeight: '500', color: colors.text },
    row: { flexDirection: 'row', alignItems: 'baseline', gap: 6 },
    rowWide: { marginTop: 'auto' },
    price: { fontSize: 15, fontWeight: '800' },
    meta: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    metaItem: { flexDirection: 'row', alignItems: 'center', gap: 2 },
    metaFlex: { flexShrink: 1 },
    metaText: { fontSize: 9, fontWeight: '700', color: colors.textSecondary },
    mrp: { fontSize: 10, color: colors.muted, textDecorationLine: 'line-through' },
  });
