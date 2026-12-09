import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import Animated, { FadeInDown } from 'react-native-reanimated';
import LinearGradient from 'react-native-linear-gradient';
import { Heart, Star, Clock, Plus, Minus, ChevronRight, Store, ShoppingBasket, ShoppingCart, Leaf } from 'lucide-react-native';
import { radius, shadow, useTheme, useThemedStyles } from '../theme';
import Press from './Pressable';
import NetImage from './NetImage';
import { SharedPhoto, openWithPhoto } from './SharedPhoto';
import { PrimaryButton } from './Common';

/**
 * Pieces of the Wishlist screen. Presentation only: every action (open, add, step, remove) is handed in by the screen, which keeps
 * the cart and wishlist logic. Colours, radii and shadows come from the theme, so light, dark and the accent colour all apply.
 */

/** A small soft pill with its count: All / Dishes / Products / Stores. Shown only when more than one kind is saved. */
export function FilterChip({ label, count, on, onPress, Icon }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  return (
    <Press
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected: on }}
      accessibilityLabel={`${label}, ${count}`}
      style={[s.chip, on && s.chipOn]}
    >
      {Icon ? <Icon size={14} color={on ? colors.primary : colors.textSecondary} /> : null}
      <Text style={[s.chipText, on && { color: colors.primary }]}>{label}</Text>
      <Text style={[s.chipCountText, on && { color: colors.primary }]}>{count}</Text>
    </Press>
  );
}

/** A small uppercase heading over a group ("Restaurants", "Dishes" ...). */
export function GroupTitle({ children }) {
  const s = useThemedStyles(makeStyles);
  return <Text style={s.group}>{children}</Text>;
}

/**
 * A saved dish or product: a big photo with the un-save heart (top right) and the rating chip (bottom left), the shop with a round badge,
 * the delivery time, the price with the old one struck through, and a full-width gradient "Add to Cart" (a - qty + stepper once it is in the cart).
 */
export function ProductTile({ item, width, qty, onOpen, onRemove, onAdd, onDec, adding, index = 0 }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const hasOld = item.oldPrice && item.oldPrice > item.price;
  const BadgeIcon = item.type === 'food' ? Leaf : Store;
  const badgeTone = item.type === 'food' && item.veg === false ? colors.danger : colors.green;
  return (
    <Animated.View entering={FadeInDown.delay(Math.min(index, 8) * 40).duration(260)} style={[s.tile, { width }]}>
      <View style={s.photoWrap}>
        <Press feel onPress={() => openWithPhoto(item.id, `wish-${item.id}`, item.image, onOpen)} accessibilityRole="button" accessibilityLabel={`${item.name}, details`}>
          <SharedPhoto tag={`wish-${item.id}`}>
            <NetImage uri={item.image} style={[s.tileImg, { width: width - 18 }]} />
          </SharedPhoto>
        </Press>
        <Press
          onPress={onRemove}
          hitSlop={8}
          style={s.heart}
          accessibilityRole="button"
          accessibilityLabel={`Remove ${item.name} from wishlist`}
        >
          <Heart size={16} color={colors.danger} fill={colors.danger} />
        </Press>
        {item.rating ? (
          <View style={s.ratingChip} pointerEvents="none">
            <Star size={12} color={colors.gold} fill={colors.gold} />
            <Text style={s.ratingText}>{item.rating}</Text>
          </View>
        ) : null}
      </View>
      <Press feel onPress={() => openWithPhoto(item.id, `wish-${item.id}`, item.image, onOpen)} accessibilityLabel={`${item.name}, details`} style={s.tileBody}>
        <Text style={s.tileName} numberOfLines={1}>{item.name}</Text>
        {item.shop ? (
          <View style={s.shopRow}>
            <View style={[s.badgeIcon, { backgroundColor: badgeTone + '1F' }]}>
              <BadgeIcon size={11} color={badgeTone} />
            </View>
            <Text style={s.shopName} numberOfLines={1}>{item.shop}</Text>
          </View>
        ) : null}
        {item.time ? (
          <View style={s.shopRow}>
            <Clock size={13} color={colors.muted} />
            <Text style={s.shopName} numberOfLines={1}>{item.time}</Text>
          </View>
        ) : null}
        <View style={s.priceRow}>
          <Text style={s.price}>{`₹${item.price}`}</Text>
          {hasOld ? <Text style={s.mrp}>{`₹${item.oldPrice}`}</Text> : null}
        </View>
      </Press>
      {qty > 0 ? (
        <View style={s.stepper}>
          <Press onPress={onDec} hitSlop={6} style={s.stepBtn} accessibilityRole="button" accessibilityLabel={`One less ${item.name}`}>
            <Minus size={16} color={colors.primary} />
          </Press>
          <Text style={s.qty}>{qty}</Text>
          <Press bounce onPress={onAdd} hitSlop={6} style={s.stepBtn} accessibilityRole="button" accessibilityLabel={`One more ${item.name}`}>
            <Plus size={16} color={colors.primary} />
          </Press>
        </View>
      ) : (
        <Press bounce onPress={onAdd} disabled={adding} accessibilityRole="button" accessibilityLabel={`Add ${item.name} to cart`} style={[s.addWrap, adding && { opacity: 0.6 }]}>
          <LinearGradient colors={colors.primaryGradient || [colors.primary, colors.primary]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={s.add}>
            <ShoppingCart size={16} color={colors.onPrimary} />
            <Text style={s.addText}>Add to Cart</Text>
          </LinearGradient>
        </Press>
      )}
    </Animated.View>
  );
}

/** A saved restaurant or seller as a row: logo (or its first letter), name, rating, time, what it sells and the way in. */
export function StoreRow({ item, onOpen, onRemove, index = 0 }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const seller = item.type === 'seller';
  const Icon = seller ? ShoppingBasket : Store;
  return (
    <Animated.View entering={FadeInDown.delay(Math.min(index, 8) * 40).duration(260)}>
      <Press feel onPress={() => openWithPhoto(item.storeId, `wishstore-${item.id}`, item.image, onOpen)} accessibilityRole="button" accessibilityLabel={`Open ${item.name}`} style={s.row}>
        {item.image ? (
          <SharedPhoto tag={`wishstore-${item.id}`}>
            <NetImage uri={item.image} style={s.avatar} />
          </SharedPhoto>
        ) : (
          <View style={[s.avatar, s.avatarNone]}>
            <Icon size={22} color={colors.primary} />
          </View>
        )}
        <View style={s.rowMid}>
          <Text style={s.rowName} numberOfLines={1}>{item.name}</Text>
          <View style={s.rowMeta}>
            {item.rating ? (
              <>
                <Star size={12} color={colors.gold} fill={colors.gold} />
                <Text style={s.rowMetaText}>{item.rating}</Text>
              </>
            ) : null}
            {item.time ? (
              <>
                <Clock size={12} color={colors.textSecondary} />
                <Text style={s.rowMetaText}>{item.time}</Text>
              </>
            ) : null}
          </View>
          {item.shop ? <Text style={s.rowSub} numberOfLines={1}>{item.shop}</Text> : null}
          <View style={s.go}>
            <Text style={s.goText}>{seller ? 'View products' : 'View menu'}</Text>
            <ChevronRight size={14} color={colors.primary} />
          </View>
        </View>
        <Press
          onPress={onRemove}
          hitSlop={8}
          style={s.rowHeart}
          accessibilityRole="button"
          accessibilityLabel={`Remove ${item.name} from wishlist`}
        >
          <Heart size={18} color={colors.danger} fill={colors.danger} />
        </Press>
      </Press>
    </Animated.View>
  );
}

/** Nothing saved here: says what goes here and offers the way to find it. */
export function EmptyWishlist({ title, body, onExplore }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  return (
    <View style={s.empty}>
      <View style={s.halo}>
        <View style={s.haloIn}>
          <Heart size={40} color={colors.primary} />
        </View>
      </View>
      <Text style={s.emptyTitle}>{title}</Text>
      <Text style={s.emptySub}>{body}</Text>
      <PrimaryButton title="Explore Home & Deals" onPress={onExplore} style={{ marginTop: 24, alignSelf: 'stretch' }} />
    </View>
  );
}

const makeStyles = colors =>
  StyleSheet.create({
    chip: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 36, paddingHorizontal: 12, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.borderLight, backgroundColor: colors.surface },
    chipOn: { backgroundColor: colors.primaryLight, borderColor: colors.primary },
    chipText: { fontSize: 13, fontWeight: '700', color: colors.text },
    chipCountText: { fontSize: 12, fontWeight: '700', color: colors.textSecondary },
    group: { fontSize: 13, fontWeight: '800', color: colors.text, marginTop: 16, marginBottom: 8 },

    tile: { backgroundColor: colors.surface, borderRadius: radius.xl, padding: 8, borderWidth: 1, borderColor: colors.borderLight, ...shadow },
    photoWrap: { borderRadius: radius.lg, overflow: 'hidden' },
    tileImg: { height: 120, borderRadius: radius.lg, backgroundColor: colors.chipBg },
    heart: { position: 'absolute', right: 8, top: 8, width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surface, ...shadow },
    ratingChip: { position: 'absolute', left: 8, bottom: 8, flexDirection: 'row', alignItems: 'center', gap: 4, height: 24, paddingHorizontal: 8, borderRadius: radius.pill, backgroundColor: colors.surface },
    ratingText: { fontSize: 12, fontWeight: '800', color: colors.text },
    tileBody: { paddingHorizontal: 4, paddingTop: 10, gap: 4 },
    tileName: { fontSize: 14, fontWeight: '700', color: colors.text },
    shopRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    badgeIcon: { width: 18, height: 18, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
    shopName: { flex: 1, fontSize: 12, color: colors.textSecondary },
    priceRow: { flexDirection: 'row', alignItems: 'baseline', gap: 6, marginTop: 2 },
    price: { fontSize: 17, fontWeight: '800', color: colors.text },
    mrp: { fontSize: 12, color: colors.muted, textDecorationLine: 'line-through' },
    addWrap: { marginTop: 8, borderRadius: radius.pill, overflow: 'hidden' },
    add: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, height: 44, paddingHorizontal: 12 },
    addText: { fontSize: 13, fontWeight: '800', color: colors.onPrimary },
    stepper: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', height: 44, marginTop: 8, borderRadius: radius.pill, borderWidth: 1.5, borderColor: colors.primary, backgroundColor: colors.primaryLight },
    stepBtn: { width: 48, height: 42, alignItems: 'center', justifyContent: 'center' },
    qty: { minWidth: 20, textAlign: 'center', fontSize: 15, fontWeight: '800', color: colors.primary },

    row: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12, marginBottom: 12, backgroundColor: colors.surface, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.borderLight, ...shadow },
    avatar: { width: 64, height: 64, borderRadius: radius.md, backgroundColor: colors.chipBg },
    avatarNone: { alignItems: 'center', justifyContent: 'center', backgroundColor: colors.primaryLight },
    rowMid: { flex: 1 },
    rowName: { fontSize: 15, fontWeight: '700', color: colors.text },
    rowMeta: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 3 },
    rowMetaText: { fontSize: 12, fontWeight: '600', color: colors.textSecondary, marginRight: 8 },
    rowSub: { fontSize: 12, color: colors.textSecondary, marginTop: 2 },
    go: { flexDirection: 'row', alignItems: 'center', gap: 2, marginTop: 6 },
    goText: { fontSize: 13, fontWeight: '700', color: colors.primary },
    rowHeart: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', alignSelf: 'flex-start' },

    empty: { alignItems: 'center', paddingTop: 48, paddingHorizontal: 8 },
    halo: { width: 128, height: 128, borderRadius: 64, backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center' },
    haloIn: { width: 88, height: 88, borderRadius: 44, backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center', ...shadow },
    emptyTitle: { fontSize: 20, fontWeight: '800', color: colors.text, marginTop: 20 },
    emptySub: { fontSize: 14, color: colors.textSecondary, textAlign: 'center', marginTop: 6, lineHeight: 20 },
  });
