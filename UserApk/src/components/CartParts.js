import React, { useEffect, useRef } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import Animated, { Easing, FadeIn, FadeInDown, ZoomIn, useAnimatedStyle, useSharedValue, withSequence, withSpring, withTiming } from 'react-native-reanimated';
import { ShoppingBasket, UtensilsCrossed, MapPin, Percent, Tag, ChevronRight, X, Clock, Star, Store, BadgeCheck, Check, Minus, Plus, PartyPopper, ArrowRight, Gift } from 'lucide-react-native';
import { radius, shadow, useTheme, useThemedStyles } from '../theme';
import Press from './Pressable';
import NetImage from './NetImage';

/** A cart line's picture; a line with no picture shows a tinted tile with the kind's icon instead of an empty grey box. */
export function CartThumb({ uri, vertical, style }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const Icon = vertical === 'qc' ? ShoppingBasket : UtensilsCrossed;
  return uri ? (
    <NetImage uri={uri} style={style} />
  ) : (
    <View style={[style, s.thumbNone]}>
      <Icon size={24} color={colors.primary} />
    </View>
  );
}

/** Delivery time and rating of the store the cart is from, when the store answered. */
export function StoreMeta({ store }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  if (!store || (!store.time && !store.rating)) return null;
  return (
    <View style={s.meta}>
      {store.time ? (
        <>
          <Clock size={12} color={colors.textSecondary} />
          <Text style={s.metaText}>{store.time}</Text>
        </>
      ) : null}
      {store.rating ? (
        <>
          <Star size={12} color={colors.gold} fill={colors.gold} />
          <Text style={s.metaText}>{store.rating}</Text>
        </>
      ) : null}
    </View>
  );
}

/**
 * The coupon row of the cart: "Apply coupon" opens the app's Coupons screen; an applied coupon shows its code and what it saves,
 * with a cross that removes it. All the work (checking, applying) is the existing coupon flow; this is only the row.
 */
export function CouponRow({ applied, saving, freeDelivery, onOpen, onRemove, accent, tint }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  // Applying a coupon: the row pops, a green wash fades out of it and the tick zooms in. Only when it BECOMES applied, not on every render.
  const was = useRef(!!applied);
  const pop = useSharedValue(1);
  const wash = useSharedValue(0);
  useEffect(() => {
    if (applied && !was.current) {
      pop.value = withSequence(withTiming(0.96, { duration: 90 }), withSpring(1, { damping: 7, stiffness: 220 }));
      wash.value = withSequence(withTiming(1, { duration: 160 }), withTiming(0, { duration: 900, easing: Easing.out(Easing.quad) }));
    }
    was.current = !!applied;
  }, [applied, pop, wash]);
  const popStyle = useAnimatedStyle(() => ({ transform: [{ scale: pop.value }] }));
  const washStyle = useAnimatedStyle(() => ({ opacity: wash.value * 0.22 }));
  return (
    <Animated.View style={popStyle}>
      <Press
        onPress={onOpen}
        accessibilityRole="button"
        accessibilityLabel={applied ? `${applied} applied. Change coupon` : 'Apply coupon'}
        style={[s.coupon, applied && { backgroundColor: colors.greenLight, borderColor: colors.green }]}
      >
        {applied ? <Animated.View pointerEvents="none" style={[s.couponWash, { backgroundColor: colors.green }, washStyle]} /> : null}
        <View style={[s.couponIcon, { backgroundColor: applied ? colors.green : accent }]}>
          {applied ? (
            <Animated.View key={applied} entering={ZoomIn.springify().damping(9)}>
              <Check size={20} color={colors.onPrimary} strokeWidth={3.2} />
            </Animated.View>
          ) : (
            <Percent size={20} color={colors.onPrimary} />
          )}
        </View>
        <View style={{ flex: 1 }}>
          <Text style={[s.couponTitle, applied && { color: colors.green }]}>{applied ? `${applied} applied` : 'Apply coupon'}</Text>
          {applied ? (
            <Animated.Text key={`${applied}-${saving}`} entering={FadeInDown.duration(260).delay(120)} style={[s.couponSub, { color: colors.green }]} numberOfLines={1}>
              {saving > 0 ? `You save ₹${saving}${freeDelivery ? ' + free delivery' : ''}` : freeDelivery ? 'Free delivery' : 'Coupon added'}
            </Animated.Text>
          ) : (
            <Text style={s.couponSub} numberOfLines={1}>Save more on this order</Text>
          )}
        </View>
        {applied ? (
          <Press onPress={onRemove} accessibilityRole="button" accessibilityLabel="Remove coupon" hitSlop={10} style={s.couponX}>
            <X size={18} color={colors.green} />
          </Press>
        ) : (
          <ChevronRight size={18} color={colors.muted} />
        )}
      </Press>
    </Animated.View>
  );
}

/**
 * The restaurant's "free item above an order amount" offer (`freebie` from the priced bill, see utils/freebie.js).
 * Not reached yet: how much more to add. Reached: the customer taps Add to take it. Taken: green, with a cross to drop it.
 * `busy` while the bill is being priced again, so a second tap cannot flip it back before the answer.
 */
export function FreebieRow({ freebie, onClaim, busy, accent }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  if (!freebie) return null;
  const { earned, next } = freebie;
  if (!earned) {
    if (!next) return null;
    return (
      <View style={s.coupon} accessible accessibilityLabel={`Add ₹${next.amountAway} more to get a free ${next.name}`}>
        <View style={[s.couponIcon, { backgroundColor: accent }]}>
          <Gift size={20} color={colors.onPrimary} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={s.couponTitle} numberOfLines={1}>{`Add ₹${next.amountAway} more`}</Text>
          <Text style={s.couponSub} numberOfLines={2}>{`to get a free ${next.name}`}</Text>
        </View>
      </View>
    );
  }
  const taken = earned.claimed;
  return (
    <Animated.View entering={FadeIn.duration(220)}>
      <Press
        onPress={() => onClaim(!taken)}
        disabled={busy}
        accessibilityRole="button"
        accessibilityState={{ disabled: !!busy, checked: taken }}
        accessibilityLabel={taken ? `Free ${earned.name} added. Tap to remove it` : `Free ${earned.name} unlocked. Tap to add it`}
        style={[s.coupon, taken && { backgroundColor: colors.greenLight, borderColor: colors.green }, busy && { opacity: 0.6 }]}
      >
        <View style={[s.couponIcon, { backgroundColor: taken ? colors.green : accent }]}>
          {taken ? <Check size={20} color={colors.onPrimary} strokeWidth={3.2} /> : <Gift size={20} color={colors.onPrimary} />}
        </View>
        <View style={{ flex: 1 }}>
          <Text style={[s.couponTitle, taken && { color: colors.green }]} numberOfLines={2}>
            {taken ? `Free ${earned.name} added` : `Free ${earned.name} unlocked`}
          </Text>
          <Text style={[s.couponSub, taken && { color: colors.green }]} numberOfLines={1}>
            {taken ? 'It comes with this order' : `On orders above ₹${earned.minOrderValue}`}
          </Text>
        </View>
        {taken ? (
          <View style={s.couponX}>
            <X size={18} color={colors.green} />
          </View>
        ) : (
          <View style={[s.freebieAdd, { backgroundColor: accent }]}>
            <Text style={[s.freebieAddText, { color: colors.onPrimary }]}>Add</Text>
          </View>
        )}
      </Press>
    </Animated.View>
  );
}

/** The store the cart is from: its photo with a green verified tick, its name, the tags line and a pin with the area, and a chevron to open it. */
export function StoreCard({ name, sub, store, onPress, disabled, vertical }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const uri = store?.logo || store?.image;
  return (
    <Press onPress={onPress} disabled={disabled} accessibilityRole="button" accessibilityLabel={`Ordering from ${name || 'your store'}. Open store`} style={s.store}>
      <View>
        <CartThumb uri={uri} vertical={vertical} style={s.storeImg} />
        <View style={[s.storeTick, { backgroundColor: colors.green, borderColor: colors.surface }]}>
          <Check size={12} color={colors.onPrimary} strokeWidth={3.4} />
        </View>
      </View>
      <View style={{ flex: 1 }}>
        <Text style={s.storeName} numberOfLines={1}>{name || 'Your order'}</Text>
        {sub ? <Text style={s.storeSub} numberOfLines={1}>{sub}</Text> : null}
        {store?.area ? (
          <View style={s.meta}>
            <MapPin size={13} color={colors.primary} />
            <Text style={s.metaText} numberOfLines={1}>{store.area}</Text>
          </View>
        ) : (
          <StoreMeta store={store} />
        )}
      </View>
      {disabled ? null : <ChevronRight size={20} color={colors.text} />}
    </Press>
  );
}

/**
 * One line of the cart as its own card: a big photo, the name, "price • pack size", a green In Stock pill (only when the seller's
 * catalogue says so), the line total, an accent stepper and a kebab for the line's menu. `onDec` / `onAdd` / `onMenu` are the cart's own.
 */
export function CartLineCard({ item, vertical, unit, inStock, saved, offerNote, onDec, onAdd, onMenu }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const total = Math.round(item.price * item.qty * 100) / 100;
  const mrp = item.mrp > item.price && !item.variantId && !(item.addonIds || []).length ? Math.round(item.mrp * item.qty * 100) / 100 : 0;
  return (
    <View style={s.line}>
      <CartThumb uri={item.image} vertical={vertical} style={s.lineImg} />
      <View style={s.lineInfo}>
        <View style={s.lineTop}>
          <Text style={[s.lineName, { flex: 1 }]} numberOfLines={2}>{item.name}</Text>
          {inStock ? (
            <View style={[s.stock, { backgroundColor: colors.greenLight }]}>
              <Check size={12} color={colors.green} strokeWidth={3} />
              <Text style={[s.stockText, { color: colors.green }]}>In Stock</Text>
            </View>
          ) : null}
        </View>
        <View style={s.priceRow}>
          <View style={s.priceGroup}>
            <Text style={s.lineTotal} numberOfLines={1}>{`₹${total}`}</Text>
            {mrp ? <Text style={[s.lineMrp, { color: colors.muted }]}>{`₹${mrp}`}</Text> : null}
          </View>
          <View style={[s.stepper, { backgroundColor: colors.primaryLight }]}>
            <Press onPress={onDec} style={s.stepBtn} accessibilityRole="button" accessibilityLabel={`Remove one ${item.name}`} hitSlop={6}>
              <Minus size={18} color={colors.primary} strokeWidth={2.8} />
            </Press>
            <Text style={[s.qty, { color: colors.text }]}>{item.qty}</Text>
            <Press onPress={onAdd} style={s.stepBtn} accessibilityRole="button" accessibilityLabel={`Add one more ${item.name}`} hitSlop={6}>
              <Plus size={18} color={colors.primary} strokeWidth={2.8} />
            </Press>
          </View>
        </View>
        {unit ? <Text style={s.lineMeta}>{unit}</Text> : null}
        {item.note ? <Text style={s.lineMeta} numberOfLines={2}>{item.note}</Text> : null}
        {saved > 0 ? (
          <View style={[s.savePill, { backgroundColor: colors.greenLight }]}>
            <Tag size={14} color={colors.green} />
            <Text numberOfLines={1} style={[s.lineSave, { color: colors.green }]}>{`You save ₹${saved}`}</Text>
          </View>
        ) : null}
        {offerNote ? (
          <View style={[s.savePill, { backgroundColor: colors.greenLight }]}>
            <Tag size={14} color={colors.green} />
            <Text numberOfLines={2} style={[s.lineSave, { color: colors.green, flexShrink: 1 }]}>{offerNote}</Text>
          </View>
        ) : null}
      </View>
    </View>
  );
}

const BURST = 16;
/** One piece of confetti: flies out from the centre on its own angle, falls with a little gravity, spins and fades. */
function Confetti({ index, color }) {
  const p = useSharedValue(0);
  const angle = (index / BURST) * Math.PI * 2 + (index % 2) * 0.2;
  const reach = 90 + (index % 4) * 28;
  const spin = (index % 2 ? 1 : -1) * (220 + index * 18);
  useEffect(() => {
    p.value = withTiming(1, { duration: 1100 + (index % 3) * 120, easing: Easing.out(Easing.cubic) });
  }, [p, index]);
  const style = useAnimatedStyle(() => ({
    opacity: p.value < 0.7 ? 1 : 1 - (p.value - 0.7) / 0.3,
    transform: [
      { translateX: Math.cos(angle) * reach * p.value },
      { translateY: Math.sin(angle) * reach * p.value + 90 * p.value * p.value },
      { rotate: `${spin * p.value}deg` },
      { scale: 0.6 + 0.4 * (1 - p.value) },
    ],
  }));
  return <Animated.View pointerEvents="none" style={[{ position: 'absolute', width: index % 3 === 0 ? 12 : 8, height: index % 3 === 0 ? 6 : 8, borderRadius: index % 3 === 0 ? 2 : 4, backgroundColor: color }, style]} />;
}

/**
 * The moment a coupon is applied: a card pops in the middle of the screen with a green tick that springs in and rings out, confetti bursts
 * from it, then it fades away by itself. It never blocks a tap (pointerEvents none) and calls `onDone` when it has gone.
 */
export function CouponCelebration({ code, saving, onDone }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const fade = useSharedValue(1);
  useEffect(() => {
    fade.value = withSequence(withTiming(1, { duration: 1700 }), withTiming(0, { duration: 350 }));
    const t = setTimeout(() => onDone && onDone(), 2100);
    return () => clearTimeout(t);
  }, [fade, onDone]);
  const wrapStyle = useAnimatedStyle(() => ({ opacity: fade.value }));
  const palette = [colors.primary, colors.green, colors.gold, colors.blueBright];
  return (
    <Animated.View pointerEvents="none" style={[s.celebrate, wrapStyle]} accessibilityLiveRegion="polite" accessibilityLabel={`${code} coupon applied${saving > 0 ? `, you save ${saving} rupees` : ''}`}>
      <Animated.View entering={FadeIn.duration(180)} style={s.celebrateCard}>
        <View style={s.celebrateBadgeWrap}>
          <Animated.View entering={FadeIn.delay(80).duration(220)} style={[s.celebrateBadge, { backgroundColor: colors.green }]}>
            <Check size={34} color={colors.onPrimary} strokeWidth={3.4} />
          </Animated.View>
          {Array.from({ length: BURST }).map((_, i) => (
            <Confetti key={i} index={i} color={palette[i % palette.length]} />
          ))}
        </View>
        <Animated.Text entering={FadeInDown.delay(220).duration(320)} style={s.celebrateTitle}>Coupon applied!</Animated.Text>
        <Animated.Text entering={FadeInDown.delay(320).duration(320)} style={s.celebrateSub}>
          {saving > 0 ? `${code} · You saved ₹${saving}` : code}
        </Animated.Text>
      </Animated.View>
    </Animated.View>
  );
}

/** "You are saving ₹X on this order": a soft accent strip with a tag on the left and a party popper on the right. */
export function SavingStrip({ amount }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  return (
    <View style={[s.saving, { backgroundColor: colors.primaryLight }]} accessibilityLabel={`You are saving ${amount} rupees on this order`}>
      <Tag size={18} color={colors.primary} />
      <Text style={[s.savingText, { color: colors.primary }]}>You are saving ₹{amount} on this order</Text>
      <PartyPopper size={20} color={colors.primary} />
    </View>
  );
}

/** The sticky checkout bar: one big accent-gradient bar with the total on the left and "Proceed to Checkout" on the right. */
export function CheckoutBar({ total, count, onPress, disabled, bottom }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  return (
    <View style={[s.barWrap, { paddingBottom: bottom }]}>
      <Press
        onPress={onPress}
        disabled={disabled}
        feel
        accessibilityRole="button"
        accessibilityState={{ disabled: !!disabled }}
        accessibilityLabel={`Proceed to checkout, ${total} rupees, ${count} ${count === 1 ? 'item' : 'items'}`}
        style={[s.bar, disabled && { opacity: 0.5 }]}
      >
        <LinearGradient colors={colors.primaryGradient || [colors.primary, colors.primaryDark]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={s.barFill}>
          <View style={s.barLeft}>
            <Text style={[s.barTotal, { color: colors.onPrimary }]}>₹{total}</Text>
            <Text style={[s.barCount, { color: colors.onPrimary }]}>{count} {count === 1 ? 'item' : 'items'}</Text>
          </View>
          <View style={[s.barDivider, { backgroundColor: colors.onPrimary }]} />
          <View style={s.barRight}>
            <Text style={[s.barCta, { color: colors.onPrimary }]}>Proceed to Checkout</Text>
            <ArrowRight size={18} color={colors.onPrimary} strokeWidth={2.6} />
          </View>
        </LinearGradient>
      </Press>
    </View>
  );
}

const makeStyles = colors =>
  StyleSheet.create({
    store: { flexDirection: 'row', alignItems: 'center', gap: 14, padding: 14, backgroundColor: colors.surface, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.borderLight, ...shadow },
    storeImg: { width: 72, height: 72, borderRadius: radius.md },
    storeTick: { position: 'absolute', top: -4, right: -4, width: 22, height: 22, borderRadius: 11, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
    storeName: { fontSize: 15, fontWeight: '600', color: colors.text },
    storeSub: { fontSize: 12, color: colors.textSecondary, marginTop: 2 },
    line: { flexDirection: 'row', gap: 14, padding: 12, backgroundColor: colors.surface, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.borderLight, ...shadow },
    lineImg: { width: 96, height: 112, borderRadius: radius.md },
    lineInfo: { flex: 1 },
    lineTop: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
    priceRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 4 },
    priceGroup: { flexDirection: 'row', alignItems: 'baseline', gap: 8, flexShrink: 1 },
    lineMrp: { fontSize: 14, textDecorationLine: 'line-through' },
    savePill: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 6, paddingHorizontal: 12, height: 30, borderRadius: radius.pill, marginTop: 8 },
    lineName: { fontSize: 15, fontWeight: '600', color: colors.text, lineHeight: 19 },
    lineMeta: { fontSize: 12, color: colors.textSecondary, marginTop: 2 },
    stock: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 4, paddingHorizontal: 8, height: 22, borderRadius: radius.pill },
    stockText: { fontSize: 10, fontWeight: '600' },
    lineBottom: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 10 },
    lineTotal: { fontSize: 18, fontWeight: '700', color: colors.text },
    lineSave: { fontSize: 12, fontWeight: '600' },
    stepper: { flexDirection: 'row', alignItems: 'center', height: 44, borderRadius: radius.pill },
    stepBtn: { width: 36, height: 44, alignItems: 'center', justifyContent: 'center' },
    qty: { fontSize: 14, fontWeight: '700', minWidth: 20, textAlign: 'center' },
    kebab: { position: 'absolute', top: 6, right: 4, width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
    saving: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, minHeight: 52, borderRadius: radius.lg },
    savingText: { flex: 1, fontSize: 13, fontWeight: '600' },
    barWrap: { paddingHorizontal: 16, paddingTop: 8 },
    bar: { borderRadius: radius.lg, overflow: 'hidden', ...shadow },
    barFill: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, minHeight: 52 },
    barLeft: { minWidth: 64 },
    barTotal: { fontSize: 16, fontWeight: '700' },
    barCount: { fontSize: 10, fontWeight: '500', opacity: 0.9 },
    barDivider: { width: 1, height: 24, opacity: 0.35, marginHorizontal: 12 },
    barRight: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    barCta: { fontSize: 14, fontWeight: '700' },
    celebrate: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.28)' },
    celebrateCard: { alignItems: 'center', minWidth: 240, paddingTop: 28, paddingBottom: 24, paddingHorizontal: 28, borderRadius: radius.xl, backgroundColor: colors.surface, ...shadow },
    celebrateBadgeWrap: { width: 72, height: 72, alignItems: 'center', justifyContent: 'center' },
    celebrateRing: { position: 'absolute', width: 72, height: 72, borderRadius: 36 },
    celebrateBadge: { width: 72, height: 72, borderRadius: 36, alignItems: 'center', justifyContent: 'center' },
    celebrateTitle: { fontSize: 20, fontWeight: '700', color: colors.text, marginTop: 16 },
    celebrateSub: { fontSize: 14, fontWeight: '600', color: colors.green, marginTop: 4 },
    thumbNone: { alignItems: 'center', justifyContent: 'center', backgroundColor: colors.primaryLight },
    meta: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 4 },
    metaText: { fontSize: 11, fontWeight: '500', color: colors.textSecondary, marginRight: 8 },
    coupon: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 72, padding: 14, backgroundColor: colors.primaryLight, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.borderLight },
    couponWash: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, borderRadius: radius.lg, opacity: 0 },
    couponIcon: { width: 48, height: 48, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center' },
    couponTitle: { fontSize: 14, fontWeight: '600', color: colors.text },
    couponSub: { fontSize: 12, color: colors.textSecondary, marginTop: 2 },
    couponX: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', marginRight: -8 },
    freebieAdd: { minHeight: 36, minWidth: 64, paddingHorizontal: 16, borderRadius: radius.sm, alignItems: 'center', justifyContent: 'center' },
    freebieAddText: { fontSize: 14, fontWeight: '700' },
  });
