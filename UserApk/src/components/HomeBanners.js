import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, FlatList, StyleSheet, useWindowDimensions } from 'react-native';
import { useIsFocused } from '@react-navigation/native';
import LinearGradient from 'react-native-linear-gradient';
import Animated, { useAnimatedStyle, withTiming, Easing } from 'react-native-reanimated';
import { ArrowRight, Clock } from 'lucide-react-native';
import { radius, useTheme, useVertical } from '../theme';
import { Skeleton } from './Kit';
import Press from './Pressable';
import NetImage from './NetImage';
import { prefetchRestaurant } from '../api/commerce';
import { usePageActive } from './KeepAlive';
import { useAppActive } from './Premium';

const GAP = 12;
const SLIDE_MS = 4500; // one banner every 4.5 seconds
const RESUME_MS = 7000; // after the customer swipes, wait this long before sliding again
const RATIO = 0.52; // banner height = 52% of its width (about 1.9 : 1): room for badge, a two-line heading, subtext and a button
const PAD = 14;
const SHOW_COUNTDOWN_UNDER_MS = 72 * 3600e3; // "ends in" only when it is close: three days or less

// the wash behind the words: black or white at the strength each style needs (the picture decides nothing about legibility)
const INK = 'rgba(0,0,0,';
const WASH = { dark: `${INK}0.42)`, light: 'rgba(255,255,255,0.6)' };

// where the block sits: row -> vertical alignment, column -> horizontal alignment
const justify = { top: 'flex-start', center: 'center', bottom: 'flex-end' };
const align = { left: 'flex-start', center: 'center', right: 'flex-end' };
const parts = pos => (pos === 'center' ? ['center', 'center'] : pos.split('-')); // 'top-left' -> ['top', 'left']

/** The wash fades out away from the words: a left block darkens the left side, a bottom block the bottom, a centred one all over. */
function Wash({ overlay, position }) {
  if (overlay === 'none') return null;
  if (overlay === 'dark' || overlay === 'light') {
    return <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: WASH[overlay] }]} />;
  }
  const [row, col] = parts(position);
  if (row === 'center' && col === 'center') {
    return <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: `${INK}0.5)` }]} />;
  }
  const x0 = col === 'left' ? 0 : col === 'right' ? 1 : 0.5;
  const y0 = row === 'top' ? 0 : row === 'bottom' ? 1 : 0.5;
  // from the block's own corner or edge toward the far side
  const start = { x: x0, y: y0 };
  const end = { x: col === 'center' ? 0.5 : 1 - x0, y: row === 'center' ? 0.5 : 1 - y0 };
  return (
    <LinearGradient
      pointerEvents="none"
      colors={[`${INK}0.86)`, `${INK}0.55)`, `${INK}0)`]}
      locations={[0, 0.55, 1]}
      start={start}
      end={end}
      style={StyleSheet.absoluteFill}
    />
  );
}

function fmtLeft(ms) {
  const m = Math.max(1, Math.floor(ms / 60000));
  const d = Math.floor(m / 1440);
  const h = Math.floor((m % 1440) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m % 60}m`;
  return `${m}m`;
}

function Banner({ item, w, h, active, now, accent, onOpen }) {
  const [row, col] = parts(item.textPosition);
  const light = item.overlay === 'light';
  const left = item.endsAt - now;
  const showLeft = item.endsAt > 0 && left > 0 && left <= SHOW_COUNTDOWN_UNDER_MS;
  const color = item.accentColor || accent;
  const shadow = light ? null : styles.shadow;
  const textAlign = col === 'center' ? 'center' : col === 'right' ? 'right' : 'left';

  // the picture settles in (a slow 6% push) and the words rise in when the banner comes to the front
  const pic = useAnimatedStyle(
    () => ({ transform: [{ scale: withTiming(active ? 1 : 1.06, { duration: 1000, easing: Easing.out(Easing.cubic) }) }] }),
    [active],
  );
  const words = useAnimatedStyle(
    () => ({
      opacity: withTiming(active ? 1 : 0, { duration: active ? 380 : 160 }),
      transform: [{ translateY: withTiming(active ? 0 : 10, { duration: active ? 420 : 160, easing: Easing.out(Easing.cubic) }) }],
    }),
    [active],
  );

  const body = (
    <View style={{ width: w, height: h, borderRadius: radius.lg, overflow: 'hidden' }}>
      <Animated.View style={[StyleSheet.absoluteFill, pic]}>
        <NetImage uri={item.image} style={{ width: w, height: h }} />
      </Animated.View>
      <Wash overlay={item.overlay} position={item.textPosition} />
      <View pointerEvents="none" style={[StyleSheet.absoluteFill, { padding: PAD, justifyContent: justify[row], alignItems: align[col] }]}>
        <Animated.View style={[{ maxWidth: col === 'center' ? '86%' : '62%', alignItems: align[col], gap: 5 }, words]}>
          {item.badge || showLeft ? (
            <View style={[styles.chips, { justifyContent: align[col] }]}>
              {item.badge ? (
                <View style={[styles.badge, { backgroundColor: color }]}>
                  <Text style={styles.badgeText} numberOfLines={1}>{item.badge}</Text>
                </View>
              ) : null}
              {showLeft ? (
                <View style={[styles.left, light && styles.leftLight]}>
                  <Clock size={10} color={light ? '#111827' : '#FFFFFF'} strokeWidth={2.6} />
                  <Text style={[styles.leftText, { color: light ? '#111827' : '#FFFFFF' }]}>Ends in {fmtLeft(left)}</Text>
                </View>
              ) : null}
            </View>
          ) : null}
          {item.title ? <Text style={[styles.title, shadow, { color: item.textColor, textAlign }]} numberOfLines={2}>{item.title}</Text> : null}
          {item.subtitle ? <Text style={[styles.sub, shadow, { color: item.textColor, textAlign }]} numberOfLines={2}>{item.subtitle}</Text> : null}
          {item.action && item.ctaText ? (
            <View style={[styles.cta, { backgroundColor: color }]}>
              <Text style={styles.ctaText} numberOfLines={1}>{item.ctaText}</Text>
              <ArrowRight size={13} color="#FFFFFF" strokeWidth={2.8} />
            </View>
          ) : null}
        </Animated.View>
      </View>
    </View>
  );

  const label = [item.badge, item.title, item.subtitle].filter(Boolean).join('. ') || 'Offer';
  if (!item.action) return <View accessible accessibilityLabel={label}>{body}</View>;
  return (
    <Press
      feel
      onPressIn={() => item.action.type === 'store' && prefetchRestaurant(item.action.id)}
      onPress={() => onOpen(item.action)}
      accessibilityRole="button"
      accessibilityLabel={`${label}. ${item.action.type === 'store' ? 'Opens the restaurant' : 'Opens'}`}
    >
      {body}
    </Press>
  );
}

function Dot({ on, color, idleColor }) {
  const a = useAnimatedStyle(() => ({ width: withTiming(on ? 18 : 6, { duration: 200 }), opacity: withTiming(on ? 1 : 0.5, { duration: 200 }) }), [on]);
  return <Animated.View style={[styles.dot, { backgroundColor: on ? color : idleColor }, a]} />;
}

/**
 * The zone's banners as a sliding strip: one at a time, snapping, sliding by itself every few seconds and stopping while the customer
 * touches it or the screen is not in front. Nothing is drawn for no banners (no empty gap). `banners` come from listBanners.
 */
function HomeBanners({ banners, onOpen, ratio, service = 'food' }) {
  const { colors } = useTheme();
  const vertical = useVertical(service); // the dots take the open module's accent (Food orange, Rides yellow, Dailyneeds green, Services purple)
  const { width } = useWindowDimensions();
  const isFocused = useIsFocused();
  const pageActive = usePageActive();
  const appOn = useAppActive();
  const focused = isFocused && pageActive && appOn; // a hidden tab page or backgrounded app does not slide or tick
  const w = width - 32;
  const h = Math.round(w * (ratio || RATIO));
  const step = w + GAP;
  const list = useRef(null);
  const [idx, setIdx] = useState(0);
  const idxRef = useRef(0);
  const pausedUntil = useRef(0);

  // minute clock for the "ends in" chips; a banner whose end has passed drops out by itself
  const [now, setNow] = useState(() => Date.now());
  const timed = useMemo(() => banners.some(b => b.endsAt > 0), [banners]);
  useEffect(() => {
    if (!timed || !focused) return undefined;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(t);
  }, [timed, focused]);
  const live = useMemo(() => banners.filter(b => !b.endsAt || b.endsAt > now), [banners, now]);
  const n = live.length;

  const go = useCallback(
    i => {
      idxRef.current = i;
      setIdx(i);
      list.current?.scrollToOffset({ offset: i * step, animated: true });
    },
    [step],
  );

  useEffect(() => {
    if (n < 2 || !focused) return undefined;
    const t = setInterval(() => {
      if (Date.now() < pausedUntil.current) return;
      go((idxRef.current + 1) % n);
    }, SLIDE_MS);
    return () => clearInterval(t);
  }, [n, focused, go]);

  // a banner list that got shorter must not leave the strip on a banner that is gone
  useEffect(() => {
    if (idxRef.current >= n && n > 0) go(0);
  }, [n, go]);

  const onScrollEnd = useCallback(
    e => {
      const i = Math.max(0, Math.min(n - 1, Math.round(e.nativeEvent.contentOffset.x / step)));
      idxRef.current = i;
      setIdx(i);
    },
    [n, step],
  );
  const pause = useCallback(() => {
    pausedUntil.current = Date.now() + RESUME_MS;
  }, []);

  const render = useCallback(
    ({ item, index }) => <Banner item={item} w={w} h={h} active={index === idx} now={now} accent={colors.primary} onOpen={onOpen} />,
    [w, h, idx, now, colors.primary, onOpen],
  );

  if (!n) return null;
  return (
    <View style={styles.wrap}>
      <FlatList
        ref={list}
        data={live}
        extraData={`${idx}:${now}`}
        horizontal
        renderItem={render}
        keyExtractor={b => b.id}
        showsHorizontalScrollIndicator={false}
        snapToInterval={step}
        decelerationRate="fast"
        disableIntervalMomentum
        ItemSeparatorComponent={Sep}
        initialNumToRender={2}
        windowSize={3}
        getItemLayout={(_, i) => ({ length: step, offset: step * i, index: i })}
        onScrollBeginDrag={pause}
        onMomentumScrollEnd={onScrollEnd}
        style={{ height: h }}
      />
      {n > 1 ? (
        <View style={styles.dots} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          {live.map((b, i) => (
            <Dot key={b.id} on={i === idx} color={vertical.color} idleColor={colors.muted} />
          ))}
        </View>
      ) : null}
    </View>
  );
}

const Sep = () => <View style={{ width: GAP }} />;

const styles = StyleSheet.create({
  wrap: { marginTop: 4, marginBottom: 8 },
  dots: { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 5, marginTop: 8 },
  dot: { height: 6, borderRadius: 3 },
  chips: { flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
  badge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: radius.sm },
  badgeText: { color: '#FFFFFF', fontSize: 10, fontWeight: '600', letterSpacing: 0.8 },
  left: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 7, paddingVertical: 3, borderRadius: radius.sm, backgroundColor: 'rgba(0,0,0,0.45)' },
  leftLight: { backgroundColor: 'rgba(255,255,255,0.75)' },
  leftText: { fontSize: 10, fontWeight: '600' },
  title: { fontSize: 18, lineHeight: 22, fontWeight: '600', letterSpacing: -0.2 },
  sub: { fontSize: 11.5, lineHeight: 15, fontWeight: '500', opacity: 0.92 },
  shadow: { textShadowColor: 'rgba(0,0,0,0.4)', textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 6 },
  cta: { flexDirection: 'row', alignItems: 'center', gap: 5, height: 30, paddingHorizontal: 12, borderRadius: radius.pill, marginTop: 2 },
  ctaText: { color: '#FFFFFF', fontSize: 12, fontWeight: '600' },
});

/** The strip's loading shape: the same width and height as a banner (and the same ratio the screen passes), so the page does not jump when the banners arrive. */
export function HomeBannerSkeleton({ ratio }) {
  const { width } = useWindowDimensions();
  const w = width - 32;
  return (
    <View style={{ marginTop: 4, marginBottom: 6 }} accessibilityRole="progressbar" accessibilityLabel="Loading offers">
      <Skeleton width={w} height={Math.round(w * (ratio || RATIO))} rounded={radius.lg} />
    </View>
  );
}

export default React.memo(HomeBanners);
