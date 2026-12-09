import React, { useEffect } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { useNavigation, useIsFocused } from '@react-navigation/native';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withSequence,
  withSpring,
  withTiming,
  interpolate,
} from 'react-native-reanimated';
import LinearGradient from 'react-native-linear-gradient';
import { onCartLand, setCartTarget } from '../utils/cartFly';
import { ShoppingBag, ChevronRight } from 'lucide-react-native';
import { useCart } from '../navigation/CartContext';
import { useFreeDelivery, freeDeliveryProgress } from '../hooks/useFreeDelivery';
import Press from './Pressable';
import NetImage from './NetImage';
import { useTheme, useThemedStyles } from '../theme';

// The cart bar wears the colour of what is in the cart (Foodie-style pill): red for a food cart, green for a Dailyneeds (qc) cart.
const SERVICE_OF = { food: 'food', qc: 'grocery', grocery: 'grocery', taxi: 'taxi', services: 'services' };
const THUMB = 42;

export default function FloatingCartBar({ bottomOffset = 80, visible = true }) {
  const nav = useNavigation();
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const { count, total, shop, items, vertical } = useCart();
  const freeRule = useFreeDelivery(count > 0 ? vertical : null);
  const free = freeDeliveryProgress(freeRule, Number(total) || 0);
  const focused = useIsFocused() && visible;
  const hit = useSharedValue(1); // 0..1 ripple after an item lands
  const bump = useSharedValue(1);
  const pop = useSharedValue(1);
  const roll = useSharedValue(1); // the "N items . total" line slides in when it changes
  const bag = useSharedValue(1);

  // the add-to-cart orb flies to whichever bar is on the focused screen
  useEffect(
    () => (focused ? setCartTarget({ bottomOffset }) : undefined),
    [focused, bottomOffset],
  );
  useEffect(() => {
    if (!focused) return undefined;
    return onCartLand(() => {
      hit.value = 0;
      hit.value = withTiming(1, { duration: 520 });
      bump.value = withSequence(
        withTiming(1.025, { duration: 90 }),
        withSpring(1, { damping: 8, stiffness: 300 }),
      );
      roll.value = 0;
      roll.value = withTiming(1, { duration: 300 });
      bag.value = withSequence(
        withTiming(1.25, { duration: 110 }),
        withSpring(1, { damping: 5, stiffness: 260 }),
      );
      pop.value = withSequence(
        withTiming(1.7, { duration: 100 }),
        withSpring(1, { damping: 4, stiffness: 280 }),
      );
    });
  }, [focused, hit, bump, pop, roll, bag]);
  const barAnim = useAnimatedStyle(() => ({
    transform: [{ scale: bump.value }],
  }));
  const rollAnim = useAnimatedStyle(() => ({
    opacity: interpolate(roll.value, [0, 1], [0.15, 1]),
    transform: [{ translateY: interpolate(roll.value, [0, 1], [9, 0]) }],
  }));
  const bagAnim = useAnimatedStyle(() => ({
    transform: [{ scale: bag.value }],
  }));
  const badgeAnim = useAnimatedStyle(() => ({
    transform: [{ scale: pop.value }],
  }));
  const rippleAnim = useAnimatedStyle(() => ({
    opacity: interpolate(hit.value, [0, 1], [0.8, 0]),
    transform: [{ scale: interpolate(hit.value, [0, 1], [0.8, 2.2]) }],
  }));

  if (count === 0) return null;
  const vt = colors.verticals[SERVICE_OF[vertical] || 'food'] || colors.verticals.food;
  const fill = [vt.dark, vt.color, vt.dark];
  const amount = Number(Number(total).toFixed(2));
  const label = `${count} ${count === 1 ? 'item' : 'items'}`;
  // the bar names what is in the cart (item names with quantity), not the restaurant
  const names = (items || []).filter(i => i?.name).map(i => (i.qty > 1 ? `${i.name} ×${i.qty}` : i.name)).join(', ');
  // up to three photos, newest in front (the first one is the one the added item flies into)
  const thumbs = [];
  for (let i = (items || []).length - 1; i >= 0 && thumbs.length < 3; i -= 1) {
    const img = items[i]?.image;
    if (img && !thumbs.includes(img)) thumbs.push(img);
  }

  return (
    <Animated.View
      style={[s.container, { bottom: bottomOffset }, !visible && { display: 'none' }]}
      pointerEvents={visible ? 'box-none' : 'none'}
      accessibilityElementsHidden={!visible}
      importantForAccessibility={visible ? 'auto' : 'no-hide-descendants'}
    >
      <Animated.View style={barAnim}>
        <Press
          onPress={() => nav.navigate('Cart')}
          style={s.barShell}
          accessibilityRole="button"
          accessibilityLabel={`View cart, ${label}, total ${amount} rupees`}
        >
          <LinearGradient colors={fill} start={{ x: 0, y: 0.5 }} end={{ x: 1, y: 0.5 }} style={s.bar}>
            {/* soft sheen on the top half */}
            <LinearGradient pointerEvents="none" colors={['rgba(255,255,255,0.16)', 'rgba(255,255,255,0)']} style={s.sheen} />
            <View style={s.left}>
              <View style={s.iconWrap}>
                <Animated.View pointerEvents="none" style={[s.ripple, rippleAnim]} />
                <Animated.View style={[s.thumbStack, bagAnim]}>
                  {thumbs.length ? (
                    thumbs.map((uri, i) => (
                      <View key={uri} style={[s.thumbWrap, i > 0 && s.thumbBehind, { zIndex: 3 - i, elevation: 3 - i }]}>
                        <NetImage uri={uri} style={s.thumb} />
                      </View>
                    ))
                  ) : (
                    <View style={s.thumbWrap}>
                      <ShoppingBag size={20} color="#FFFFFF" strokeWidth={2.2} />
                    </View>
                  )}
                </Animated.View>
                <Animated.View style={[s.badge, badgeAnim]}>
                  <Text style={[s.badgeText, { color: vt.dark }]}>{count > 99 ? '99+' : count}</Text>
                </Animated.View>
              </View>
              <View style={s.textCol}>
                <Text style={s.title} numberOfLines={1}>
                  {names || shop || 'Your cart'}
                </Text>
                <Animated.Text style={[s.sub, rollAnim]} numberOfLines={1}>
                  {label} • ₹{amount}
                </Animated.Text>
                {free ? (
                  <View style={s.freeWrap} accessibilityLabel={free.reached ? 'Free delivery' : `Add ₹${free.left} more for free delivery`}>
                    <View style={s.freeTrack}>
                      <View style={[s.freeFill, { width: `${Math.round(free.pct * 100)}%` }]} />
                    </View>
                    <Text style={s.freeText} numberOfLines={1}>
                      {free.reached ? 'Free delivery unlocked' : `Add ₹${free.left} more for free delivery`}
                    </Text>
                  </View>
                ) : null}
              </View>
            </View>

            <View style={s.right}>
              <Text style={[s.ctaText, { color: vt.dark }]}>View cart</Text>
              <ChevronRight size={16} color={vt.dark} strokeWidth={2.8} />
            </View>
          </LinearGradient>
        </Press>
      </Animated.View>
    </Animated.View>
  );
}

const makeStyles = colors =>
  StyleSheet.create({
    container: { position: 'absolute', left: 12, right: 12, zIndex: 999 },
    barShell: { borderRadius: 999 },
    bar: {
      borderRadius: 999,
      overflow: 'hidden',
      minHeight: 60,
      paddingVertical: 8,
      paddingLeft: 10,
      paddingRight: 8,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      borderWidth: 1,
      borderColor: 'rgba(255,255,255,0.16)',
      shadowColor: '#000',
      shadowOpacity: 0.3,
      shadowRadius: 12,
      shadowOffset: { width: 0, height: 8 },
      elevation: 10,
    },
    sheen: { position: 'absolute', left: 0, right: 0, top: 0, height: '50%' },
    left: {
      flexDirection: 'row',
      alignItems: 'center',
      flex: 1,
      marginRight: 8,
    },
    iconWrap: {
      minWidth: THUMB,
      height: THUMB,
      justifyContent: 'center',
    },
    thumbStack: { flexDirection: 'row', alignItems: 'center' },
    thumbWrap: {
      width: THUMB,
      height: THUMB,
      borderRadius: THUMB / 2,
      backgroundColor: colors.onDarkSoft,
      borderWidth: 2,
      borderColor: 'rgba(255,255,255,0.92)',
      overflow: 'hidden',
      alignItems: 'center',
      justifyContent: 'center',
    },
    thumbBehind: { marginLeft: -16 },
    thumb: { width: THUMB, height: THUMB },
    ripple: {
      position: 'absolute',
      left: 0,
      width: THUMB,
      height: THUMB,
      borderRadius: THUMB / 2,
      borderWidth: 2,
      borderColor: 'rgba(255,255,255,0.7)',
    },
    badge: {
      position: 'absolute',
      top: -6,
      left: THUMB - 12,
      backgroundColor: '#FFFFFF',
      borderRadius: 9,
      minWidth: 18,
      height: 18,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: 4,
    },
    badgeText: { fontSize: 10, fontWeight: '800' },
    textCol: { marginLeft: 12, flex: 1 },
    freeWrap: { marginTop: 5 },
    freeTrack: { height: 4, borderRadius: 2, backgroundColor: colors.onDarkSoft, overflow: 'hidden' },
    freeFill: { height: 4, borderRadius: 2, backgroundColor: colors.onPrimary },
    freeText: { color: colors.onPrimary, fontSize: 11, fontWeight: '600', marginTop: 3 },
    title: {
      color: '#FFFFFF',
      fontSize: 15,
      lineHeight: 20,
      fontWeight: '700',
    },
    sub: {
      color: 'rgba(255,255,255,0.9)',
      fontSize: 12,
      lineHeight: 16,
      fontWeight: '600',
      marginTop: 1,
    },
    right: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: '#FFFFFF',
      minHeight: 44,
      paddingLeft: 16,
      paddingRight: 10,
      borderRadius: 999,
      gap: 2,
      overflow: 'hidden',
    },
    ctaText: { fontSize: 14, fontWeight: '800' },
  });
