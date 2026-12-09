import React, { useEffect, useRef, useState } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import Animated, {
  ZoomIn,
  useSharedValue,
  useAnimatedStyle,
  withSequence,
  withSpring,
  withTiming,
  Easing,
} from 'react-native-reanimated';
import { Heart } from 'lucide-react-native';
import { Plus, Minus } from './MiniIcons';
import { useTheme, useThemedStyles, useVertical } from '../theme';
import Press from './Pressable';
import { useToast } from './Kit';
import { toCartItem, needsChoice } from './CustomizeSheet';
import { useCartFor } from '../navigation/CartContext';
import { playAdd } from '../utils/cartFly';
import { useWishlist } from '../navigation/WishlistContext';

/**
 * The Home cards' add control in the 30 Oct look, with DishAdd's rules:
 * `variant="circle"` = orange round + / stepper on a dish photo, `variant="capsule"` = green Add pill / stepper on a product card.
 * A dish with sizes or add-ons calls `onChoose(dish)` (opens CustomizeSheet) instead of adding straight away.
 */
export default function HomeAdd({ dish, store, onChoose, variant = 'circle', closed, service = 'food' }) {
  const { colors } = useTheme();
  const v = useVertical(service);
  const s = useThemedStyles(makeStyles);
  const { qtyOfItem, add, dec, items } = useCartFor(service);
  const toast = useToast();
  const qty = qtyOfItem(dish.id);
  const circle = variant === 'circle';
  const corner = variant === 'corner';

  if (closed || dish.available === false) {
    return circle || corner ? null : <Text style={s.off}>{closed ? 'Closed' : 'Unavailable'}</Text>;
  }
  if (dish.stockQty !== null && dish.stockQty !== undefined && dish.stockQty <= 0) {
    return circle || corner ? null : <Text style={s.off}>Out of stock</Text>;
  }

  const onAdd = e => {
    e?.stopPropagation?.();
    if (needsChoice(dish)) {
      onChoose(dish);
      return;
    }
    if (dish.maxQty > 0 && qty >= dish.maxQty) {
      toast.show(`You can order at most ${dish.maxQty} of ${dish.name}`, { tone: 'info' });
      return;
    }
    if (dish.stockQty !== null && dish.stockQty !== undefined && qty >= dish.stockQty) {
      toast.show(`Only ${dish.stockQty} left`, { tone: 'info' });
      return;
    }
    const at = e && e.nativeEvent ? { nativeEvent: { pageX: e.nativeEvent.pageX, pageY: e.nativeEvent.pageY } } : null;
    add(toCartItem(dish, store)).then(ok => ok && playAdd(at, { color: corner ? v.color : circle ? colors.primary : colors.green, image: dish.image }));
  };
  const onRemove = e => {
    e?.stopPropagation?.();
    const lines = items.filter(i => i.itemId === dish.id);
    const line = lines[lines.length - 1];
    if (line) dec(line.id);
  };

  // `corner`: sits in the bottom corner of the card photo in the service's colour. ADD turns into - 1 + right there.
  if (corner) {
    return qty === 0 ? (
      <Press bounce feel hitSlop={6} style={[s.cornerBtn, { backgroundColor: v.color }]} onPress={onAdd} accessibilityLabel={`Add ${dish.name}`}>
        <Plus size={16} color={v.onColor} strokeWidth={3} />
      </Press>
    ) : (
      <Animated.View entering={ZoomIn.duration(170)} style={[s.cornerStepper, { backgroundColor: v.color }]}>
        <Press onPress={onRemove} hitSlop={8} style={s.cornerStep} accessibilityLabel={`Remove one ${dish.name}`}>
          <Minus size={13} color={v.onColor} strokeWidth={3} />
        </Press>
        <Text style={[s.cornerQty, { color: v.onColor }]}>{qty}</Text>
        <Press bounce onPress={onAdd} hitSlop={8} style={s.cornerStep} accessibilityLabel={`Add one more ${dish.name}`}>
          <Plus size={13} color={v.onColor} strokeWidth={3} />
        </Press>
      </Animated.View>
    );
  }

  if (qty === 0) {
    return circle ? (
      <Press bounce style={s.circlePlusBtn} onPress={onAdd} accessibilityLabel={`Add ${dish.name}`}>
        <Plus size={16} color={colors.onPrimary} strokeWidth={3} />
      </Press>
    ) : (
      <Press bounce style={s.refAddCapsule} onPress={onAdd} accessibilityLabel={`Add ${dish.name}`}>
        <Text style={s.refAddText}>Add</Text>
        <View style={s.refAddPlusCircle}>
          <Plus size={11} color="#008374" strokeWidth={3} />
        </View>
      </Press>
    );
  }
  return (
    <Animated.View entering={ZoomIn.duration(170)} style={circle ? s.dishStepperCapsule : s.productStepperCapsule}>
      <Press onPress={onRemove} style={circle ? s.dishStepBtn : s.productStepBtn} accessibilityLabel={`Remove one ${dish.name}`}>
        <Minus size={12} color={colors.onPrimary} strokeWidth={3} />
      </Press>
      <Text style={circle ? s.dishStepQty : s.productStepQty}>{qty}</Text>
      <Press bounce onPress={onAdd} style={circle ? s.dishStepBtn : s.productStepBtn} accessibilityLabel={`Add one more ${dish.name}`}>
        <Plus size={12} color={colors.onPrimary} strokeWidth={3} />
      </Press>
    </Animated.View>
  );
}

/** What a Food dish saves to the wishlist (the shape the Wishlist screen reads). `choose`: it has sizes/add-ons, so it is added on its restaurant's page. */
export const dishWishItem = (dish, store) => ({
  id: dish.id,
  name: dish.name,
  price: dish.variants?.[0]?.price ?? dish.price,
  oldPrice: dish.mrp > dish.price && !dish.variants?.length ? dish.mrp : undefined,
  image: dish.image,
  shop: store?.name || dish.storeName || '',
  type: 'food',
  vertical: 'food',
  storeId: store?.id || dish.storeId,
  veg: dish.veg,
  choose: needsChoice(dish),
});

/** What a restaurant saves to the wishlist: opened (not added to the cart) from the Wishlist screen. */
export const storeWishItem = store => ({
  id: store.id,
  name: store.name,
  image: store.image,
  shop: store.tags || '',
  rating: store.rating,
  time: store.time,
  type: 'restaurant',
  vertical: 'food',
  storeId: store.id,
});

/** What a Dailyneeds seller saves to the wishlist: opened (its products) from the Wishlist screen. */
export const sellerWishItem = store => ({
  id: store.id,
  name: store.name,
  image: store.image || store.logo,
  shop: store.area || '',
  rating: store.rating,
  time: store.time,
  type: 'seller',
  vertical: 'qc',
  storeId: store.id,
});

// Small hearts that float up from the saved heart, one after another (like a live-stream "like"): [x drift, delay ms, size]
const FLOATS = [[-8, 0, 9], [7, 90, 11], [-2, 180, 8]];

function FloatHeart({ drift, delay, size, progress }) {
  const st = useAnimatedStyle(() => {
    const t = Math.max(0, Math.min(1, (progress.value * 1000 - delay) / 650));
    return {
      opacity: t === 0 || t === 1 ? 0 : 1 - t * t,
      transform: [{ translateX: drift * t }, { translateY: -34 * t }, { scale: 0.5 + 0.7 * Math.min(1, t * 2) }, { rotate: `${drift * 2 * t}deg` }],
    };
  });
  return (
    <Animated.View pointerEvents="none" style={[styles.floater, st]}>
      <Heart size={size} color="#FF3B5C" fill="#FF3B5C" strokeWidth={0} />
    </Animated.View>
  );
}

/**
 * Heart on a card image: saves to / removes from the wishlist (shape the Wishlist screen reads). No backing circle: just the heart on the photo.
 * Not saved: a white outline heart with a soft dark fill (reads on any photo). Saved: a plain red heart (no edge).
 * Saving is a heartbeat (it swells past full size, dips, swells again, settles with a small tilt) while three little hearts float up and fade.
 * Removing is a quick, quiet shrink.
 */
export function HomeHeart({ item, style }) {
  const { colors } = useTheme();
  const s = useThemedStyles(makeStyles);
  const { isWishlisted, toggleWishlist, restoreWishlist } = useWishlist();
  const toast = useToast();
  const saved = isWishlisted(item.id);
  const scale = useSharedValue(1);
  const tilt = useSharedValue(0);
  const burst = useSharedValue(0);
  const first = useRef(true);
  // The little hearts that float up exist only while that animation runs (~1 s). Kept mounted they were 3 SVGs on every card, idle.
  const [floating, setFloating] = useState(false);
  useEffect(() => {
    if (first.current) { first.current = false; return undefined; }
    if (saved) {
      setFloating(true);
      const t = setTimeout(() => setFloating(false), 1000);
      scale.value = withSequence(
        withTiming(1.55, { duration: 130 }),
        withTiming(0.9, { duration: 100 }),
        withTiming(1.25, { duration: 110 }),
        withSpring(1, { damping: 8, stiffness: 240, mass: 0.6 }),
      );
      tilt.value = withSequence(withTiming(-14, { duration: 130 }), withTiming(10, { duration: 160 }), withSpring(0, { damping: 9, stiffness: 220 }));
      burst.value = 0;
      burst.value = withTiming(1, { duration: 900, easing: Easing.linear });
      return () => clearTimeout(t);
    }
    scale.value = withSequence(withTiming(0.75, { duration: 80 }), withTiming(1, { duration: 120 }));
    burst.value = 0;
    setFloating(false);
    return undefined;
  }, [saved, scale, tilt, burst]);
  const pop = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }, { rotate: `${tilt.value}deg` }] }));
  return (
    <Press
      style={[s.heartBtn, style]}
      hitSlop={10}
      accessibilityRole="button"
      accessibilityState={{ selected: saved }}
      accessibilityLabel={saved ? `Remove ${item.name} from wishlist` : `Save ${item.name} to wishlist`}
      onPress={e => {
        e?.stopPropagation?.();
        toggleWishlist(item);
        if (saved) {
          toast.show(`${item.name} removed from your wishlist`, { action: { label: 'Undo', onPress: () => restoreWishlist(item) } });
        } else {
          toast.show(`${item.name} saved to your wishlist`, { tone: 'success' });
        }
      }}
    >
      {floating ? FLOATS.map(([drift, delay, size]) => <FloatHeart key={delay} drift={drift} delay={delay} size={size} progress={burst} />) : null}
      <Animated.View style={pop}>
        {saved ? (
          <Heart size={20} color="#FFFFFF" fill={colors.danger} strokeWidth={2.5} />
        ) : (
          <Heart size={20} color="#FFFFFF" fill="rgba(0,0,0,0.28)" strokeWidth={2.5} />
        )}
      </Animated.View>
    </Press>
  );
}

const styles = StyleSheet.create({
  floater: { position: 'absolute' },
});

const makeStyles = colors => StyleSheet.create({
  cornerBtn: { position: 'absolute', right: 8, bottom: 8, width: 30, height: 30, borderRadius: 15, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4, shadowColor: colors.dark, shadowOpacity: 0.25, shadowRadius: 6, shadowOffset: { width: 0, height: 3 }, elevation: 4 },
  cornerText: { fontSize: 11, fontWeight: '700', letterSpacing: 0.4 },
  cornerStepper: { position: 'absolute', right: 8, bottom: 8, height: 28, borderRadius: 14, flexDirection: 'row', alignItems: 'center', shadowColor: colors.dark, shadowOpacity: 0.25, shadowRadius: 6, shadowOffset: { width: 0, height: 3 }, elevation: 4 },
  cornerStep: { width: 28, height: 28, alignItems: 'center', justifyContent: 'center' },
  cornerQty: { minWidth: 18, textAlign: 'center', fontSize: 12, fontWeight: '700' },
  off: { fontSize: 11, color: colors.textSecondary, fontWeight: '600' },
  circlePlusBtn: {
    position: 'absolute',
    top: 8,
    right: 8,
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOpacity: 0.25,
    shadowRadius: 4,
    elevation: 3,
  },
  refAddCapsule: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: '#008374',
    borderRadius: 999,
    paddingVertical: 4,
    paddingHorizontal: 10,
    shadowColor: '#008374',
    shadowOpacity: 0.3,
    shadowRadius: 4,
    elevation: 2,
  },
  refAddText: { color: colors.onPrimary, fontSize: 11, fontWeight: '600' },
  refAddPlusCircle: {
    width: 15,
    height: 15,
    borderRadius: 8,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  productStepperCapsule: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#008374',
    borderRadius: 999,
    paddingHorizontal: 4,
    paddingVertical: 2,
    gap: 4,
  },
  productStepBtn: { width: 20, height: 20, alignItems: 'center', justifyContent: 'center' },
  productStepQty: { color: colors.onPrimary, fontSize: 11, fontWeight: '700', minWidth: 16, textAlign: 'center' },
  dishStepperCapsule: {
    position: 'absolute',
    top: 8,
    right: 8,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.primary,
    borderRadius: 999,
    paddingHorizontal: 6,
    paddingVertical: 3,
    gap: 4,
    shadowColor: '#000',
    shadowOpacity: 0.25,
    shadowRadius: 4,
    elevation: 4,
  },
  dishStepBtn: { width: 18, height: 18, alignItems: 'center', justifyContent: 'center' },
  dishStepQty: { color: colors.onPrimary, fontSize: 11, fontWeight: '700', minWidth: 14, textAlign: 'center' },
  heartBtn: {
    position: 'absolute',
    top: 4,
    right: 4,
    width: 30,
    height: 30,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'visible',
  },
});
