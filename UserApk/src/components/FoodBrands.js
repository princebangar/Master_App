import React, { useContext, useEffect, useState } from 'react';
import Animated, { scrollTo, useAnimatedRef, useAnimatedScrollHandler, useFrameCallback, useSharedValue } from 'react-native-reanimated';
import { AccessibilityInfo, ScrollView, StyleSheet, Text, View } from 'react-native';
import { NavigationContext } from '@react-navigation/native';
import { Check, Tags, X } from 'lucide-react-native';
import { radius, useTheme, useThemedStyles, useVertical } from '../theme';
import Press from './Pressable';
import NetImage from './NetImage';
import { Skeleton } from './Kit';
import SectionIcon from './SectionIcon';
import { usePageActive } from './KeepAlive';
import { useAppActive } from './Premium';

/**
 * "Shop by brand" on the Food tab: a row of round brand logos (Amul, Coca-Cola ...). Tapping one shows only that brand's dishes; tapping it
 * again (or "Clear") shows everything. A brand with no picture shows a tag icon on its disc. The row is optional: with no brands
 * (none set up, or none with a dish near the customer) it shows nothing, so it never leaves an empty heading behind.
 *
 * With 5+ brands the row drifts left slowly and endlessly (a second copy of the list follows the first, so it wraps without a jump). It
 * pauses while a finger is on it and for a moment after, stops while a brand is selected, and does not move at all when the phone's
 * "reduce motion" setting is on.
 */
const ITEM = 64;
const GAP = 14;
const STEP = ITEM + GAP;
const SPEED = 28; // dp per second
const RESUME_MS = 2500;

export default function FoodBrands({ brands, loading, selectedId, onSelect, service = 'food' }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const v = useVertical(service);
  const n = brands?.length || 0;
  const loop = n >= 5;
  const ref = useAnimatedRef();
  const off = useSharedValue(0); // where the drift is, in dp
  const hold = useSharedValue(0); // ms left before the drift starts again (a finger on the row, or just lifted)
  const run = useSharedValue(0);
  const wrapAt = useSharedValue(n * STEP);
  const [reduceMotion, setReduceMotion] = useState(false);
  const pageOn = usePageActive(); // a hidden tab page does not drift
  const nav = useContext(NavigationContext);
  const [isFocused, setIsFocused] = useState(() => (nav?.isFocused ? nav.isFocused() : true));
  const appOn = useAppActive();

  useEffect(() => {
    if (!nav?.addListener) return undefined;
    setIsFocused(nav.isFocused());
    const off1 = nav.addListener('focus', () => setIsFocused(true));
    const off2 = nav.addListener('blur', () => setIsFocused(false));
    return () => {
      off1();
      off2();
    };
  }, [nav]);

  useEffect(() => {
    let live = true;
    AccessibilityInfo.isReduceMotionEnabled?.().then(on => { if (live) setReduceMotion(!!on); }).catch(() => {});
    return () => { live = false; };
  }, []);
  useEffect(() => {
    run.value = loop && !selectedId && !reduceMotion && pageOn && isFocused && appOn ? 1 : 0;
    wrapAt.value = n * STEP;
  }, [loop, selectedId, reduceMotion, pageOn, isFocused, appOn, n, run, wrapAt]);

  // The drift is moved once per screen frame on the UI thread (not by the JS thread), so it stays smooth while the page is busy.
  useFrameCallback(frame => {
    'worklet';
    if (!run.value) return;
    const dt = Math.min(frame.timeSincePreviousFrame || 16, 64);
    if (hold.value > 0) {
      hold.value -= dt;
      return;
    }
    let x = off.value + (SPEED * dt) / 1000;
    if (x >= wrapAt.value) x -= wrapAt.value; // the second copy of the list is on screen: jump back by one list, unseen
    off.value = x;
    scrollTo(ref, x, 0, false);
  });
  const onScroll = useAnimatedScrollHandler({
    onBeginDrag: () => { hold.value = 1e9; },
    onScroll: e => { if (hold.value > 0) off.value = e.contentOffset.x; }, // follow the finger; the drift's own moves are not read back
    onEndDrag: () => { hold.value = RESUME_MS; },
    onMomentumEnd: e => { off.value = e.contentOffset.x; hold.value = 900; },
  });

  if (loading && !brands?.length) {
    return (
      <View accessibilityRole="progressbar" accessibilityLabel="Loading brands">
        <View style={s.titleRow}><SectionIcon icon={Tags} /><Text style={s.heading} accessibilityRole="header">Shop by Brand</Text></View>
        <ScrollView horizontal scrollEnabled={false} showsHorizontalScrollIndicator={false} style={{ marginHorizontal: -16 }} contentContainerStyle={s.row}>
          {[0, 1, 2, 3, 4].map(i => <Skeleton key={i} width={56} height={56} rounded={28} />)}
        </ScrollView>
      </View>
    );
  }
  if (!brands?.length) return null;

  return (
    <View>
      <View style={s.headRow}>
        <View style={s.titleRow}><SectionIcon icon={Tags} /><Text style={s.heading} accessibilityRole="header">Shop by Brand</Text></View>
        {selectedId ? (
          <Press onPress={() => onSelect('')} hitSlop={10} accessibilityRole="button" accessibilityLabel="Clear the brand filter" style={s.clear}>
            <X size={14} color={v.ink} />
            <Text style={[s.clearText, { color: v.ink }]}>Clear</Text>
          </Press>
        ) : null}
      </View>
      <Animated.ScrollView
        ref={ref}
        horizontal
        showsHorizontalScrollIndicator={false}
        style={{ marginHorizontal: -16 }}
        contentContainerStyle={s.row}
        scrollEventThrottle={16}
        onScroll={onScroll}
      >
        {(loop ? [...brands, ...brands] : brands).map((b, idx) => {
          const copy = idx >= n;
          const on = b.id === selectedId;
          return (
            <Press
              key={`${b.id}-${copy ? 'b' : 'a'}`}
              importantForAccessibility={copy ? 'no-hide-descendants' : 'auto'}
              accessibilityElementsHidden={copy}
              onPress={() => onSelect(on ? '' : b.id)}
              accessibilityRole="radio"
              accessibilityState={{ selected: on }}
              accessibilityLabel={`${b.name}${b.dishes ? `, ${b.dishes} dishes` : ''}`}
              style={s.item}
            >
              <View style={[s.disc, on && { borderColor: v.color, borderWidth: 2.5 }]}>
                {b.logo ? <NetImage uri={b.logo} style={s.logo} resizeMode="cover" /> : <Tags size={22} color={colors.muted} />}
                {on ? <View style={[s.tick, { backgroundColor: v.color }]}><Check size={11} color={v.onColor} strokeWidth={3} /></View> : null}
              </View>
              <Text style={[s.name, on && { color: v.ink, fontWeight: '600' }]} numberOfLines={1}>{b.name}</Text>
            </Press>
          );
        })}
      </Animated.ScrollView>
    </View>
  );
}

const makeStyles = colors => StyleSheet.create({
  headRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 },
  titleRow: { flexDirection: 'row', alignItems: 'center' },
  heading: { fontSize: 14, fontWeight: '700', color: colors.text, letterSpacing: 0.4, marginBottom: 0 },
  clear: { flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 32, paddingHorizontal: 6 },
  clearText: { fontSize: 12, fontWeight: '600' },
  row: { gap: GAP, paddingBottom: 8, paddingHorizontal: 16 },
  item: { width: ITEM, alignItems: 'center' },
  disc: { width: 56, height: 56, borderRadius: 28, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, alignItems: 'center', justifyContent: 'center', overflow: 'visible' },
  logo: { width: 50, height: 50, borderRadius: 25 },
  tick: { position: 'absolute', right: -2, bottom: -2, width: 20, height: 20, borderRadius: 10, alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderColor: colors.surface },
  name: { marginTop: 6, fontSize: 11, fontWeight: '500', color: colors.textSecondary, textAlign: 'center', maxWidth: ITEM },
});
