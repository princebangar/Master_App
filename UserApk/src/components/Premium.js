import React, { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { AppState, View, Text, StyleSheet, Dimensions } from 'react-native';
import Animated, {
  Easing,
  FadeInDown,
  FadeOutUp,
  cancelAnimation,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import LinearGradient from 'react-native-linear-gradient';
import { useIsFocused } from '@react-navigation/native';
import { Pizza, Hamburger, Cookie, IceCreamCone, Croissant, Coffee, Bike, MapPin, Navigation, Apple, Carrot, Milk, Wheat, Citrus, Banana, Wrench, Hammer, Paintbrush, Sparkles } from 'lucide-react-native';
import { Star, Clock } from './MiniIcons';
import { radius, useTheme, useVertical } from '../theme';
import { usePageActive } from './KeepAlive';

/** A list item that fades and rises in, a little after the one before it (the first ten only, so a long list does not crawl). */
export function Reveal({ index = 0, children, style }) {
  // only the first screenful animates in: a card added later by scrolling is drawn plain (a layout animation per card costs frames)
  if (index >= 6) return <View style={style}>{children}</View>;
  return (
    <Animated.View entering={FadeInDown.delay(Math.min(index, 10) * 40).duration(320)} style={style}>
      {children}
    </Animated.View>
  );
}

const T = 110; // one beat of the icon's little motion, ms
// each tab's icon moves in its own way, a short motion then a pause (it never changes shape or size)
const MOTION = {
  swing: { prop: 'rotate', unit: 'deg', steps: [-9, 9, -6, 6, 0] }, // the fork and knife sway
  drive: { prop: 'translateX', unit: '', steps: [3, -1.5, 3, 0] }, // the car pulls forward and settles
  hop: { prop: 'translateY', unit: '', steps: [-3.5, 0, -2, 0] }, // the basket hops
  turn: { prop: 'rotate', unit: 'deg', steps: [-28, 22, -16, 10, 0] }, // the wrench turns a bolt
};

let appActive = AppState?.currentState !== 'background' && AppState?.currentState !== 'inactive';
const appListeners = new Set();
let appSub = null;
function subscribeApp(l) {
  appListeners.add(l);
  if (!appSub && typeof AppState?.addEventListener === 'function') {
    appSub = AppState.addEventListener('change', st => {
      const next = st !== 'background' && st !== 'inactive';
      if (next === appActive) return;
      appActive = next;
      appListeners.forEach(fn => fn());
    });
  }
  return () => {
    appListeners.delete(l);
    if (appListeners.size === 0 && appSub) {
      appSub.remove?.();
      appSub = null;
    }
  };
}
/** True while the app is in the foreground; shared single AppState listener so animations pause cleanly when backgrounded. */
export const useAppActive = () => useSyncExternalStore(subscribeApp, () => appActive, () => true);

/**
 * A tab's icon: the active one wears the service colour (crossfaded from white, not switched) and moves a little every couple of
 * seconds; an inactive one is still. Honours the phone's "reduce motion" setting. `motion`: 'swing' | 'drive' | 'hop' | 'turn'.
 */
export const ModuleIcon = React.memo(function ModuleIcon({ icon: Icon, active, heroActive = true, color, inactiveColor = '#FFFFFF', motion = 'hop', size = 17 }) {
  const reduce = useReducedMotion();
  const screenOn = useIsFocused(); // the icon stops moving while another screen is on top
  const appOn = useAppActive();
  const on = useSharedValue(active ? 1 : 0); // colour crossfade
  const beat = useSharedValue(0); // the motion
  useEffect(() => {
    on.value = withTiming(active ? 1 : 0, { duration: 220 });
    const m = MOTION[motion] || MOTION.hop;
    cancelAnimation(beat);
    if (active && heroActive && !reduce && screenOn && appOn) {
      const move = withSequence(...m.steps.map(v => withTiming(v, { duration: T, easing: Easing.inOut(Easing.quad) })));
      beat.value = withDelay(260, withRepeat(withSequence(move, withDelay(2200, withTiming(0, { duration: 1 }))), -1));
    } else {
      beat.value = withTiming(0, { duration: 120 });
    }
    return () => {
      cancelAnimation(beat);
      cancelAnimation(on);
    };
  }, [active, heroActive, reduce, screenOn, appOn, motion, on, beat]);
  const m = MOTION[motion] || MOTION.hop;
  const moveStyle = useAnimatedStyle(() => ({
    transform: [m.prop === 'rotate' ? { rotate: `${beat.value}deg` } : m.prop === 'translateX' ? { translateX: beat.value } : { translateY: beat.value }],
  }));
  const colouredStyle = useAnimatedStyle(() => ({ opacity: on.value }));
  const plainStyle = useAnimatedStyle(() => ({ opacity: 1 - on.value }));
  return (
    <Animated.View style={[{ width: size, height: size }, moveStyle]}>
      <Animated.View style={[StyleSheet.absoluteFill, plainStyle]}>
        <Icon size={size} color={inactiveColor} strokeWidth={2} />
      </Animated.View>
      <Animated.View style={[StyleSheet.absoluteFill, colouredStyle]}>
        <Icon size={size} color={color} strokeWidth={2.6} />
      </Animated.View>
    </Animated.View>
  );
});

/** The line under the active tab: it grows out from the middle when the tab becomes active without unmounting between switches. */
export function ModuleUnderline({ style, active = true }) {
  const p = useSharedValue(active ? 1 : 0);
  useEffect(() => {
    p.value = withTiming(active ? 1 : 0, { duration: active ? 220 : 120, easing: Easing.out(Easing.cubic) });
  }, [active, p]);
  const grow = useAnimatedStyle(() => ({ opacity: p.value, transform: [{ scaleX: 0.15 + 0.85 * p.value }] }));
  return <Animated.View pointerEvents="none" style={[style, grow]} />;
}

// all four layers stay mounted (Services too), so opening or leaving Services never builds or drops a gradient and six SVG icons
const TINT_SERVICES = ['food', 'taxi', 'grocery', 'services'];

const TintLayer = React.memo(function TintLayer({ service, active, strength }) {
  const v = useVertical(service);
  const op = useSharedValue(active ? strength : 0);
  useEffect(() => {
    op.value = withTiming(active ? strength : 0, { duration: 220 });
  }, [active, strength, op]);
  const anim = useAnimatedStyle(() => ({ opacity: op.value }));
  return (
    <Animated.View style={[StyleSheet.absoluteFill, anim]} pointerEvents="none">
      <LinearGradient colors={[v.color, 'transparent']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={StyleSheet.absoluteFill} />
    </Animated.View>
  );
});

/**
 * The service's colour washed over the top of a screen. Layers stay mounted and crossfade opacity on the UI thread,
 * so switching tabs never destroys or recreates native LinearGradient views.
 */
export function VerticalTint({ service, strength = 0.34 }) {
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      {TINT_SERVICES.map(s => (
        <TintLayer key={s} service={s} active={s === service} strength={strength} />
      ))}
    </View>
  );
}

const HeroLayer = React.memo(function HeroLayer({ service, active }) {
  const v = useVertical(service);
  const op = useSharedValue(active ? 1 : 0);
  useEffect(() => {
    op.value = withTiming(active ? 1 : 0, { duration: 260 });
  }, [active, op]);
  const anim = useAnimatedStyle(() => ({ opacity: op.value }));
  return (
    <Animated.View style={[StyleSheet.absoluteFill, anim]} pointerEvents="none">
      <LinearGradient colors={v.hero || [v.color, v.dark]} start={{ x: 0, y: 0 }} end={{ x: 0.6, y: 1 }} style={StyleSheet.absoluteFill} />
    </Animated.View>
  );
});

/**
 * The Home header's own colour: a rich gradient per service (red for Food, green for Dailyneeds ...). Like VerticalTint, every
 * layer stays mounted and only crossfades, so a module switch never creates a native gradient view.
 */
export function HeroGradient({ service }) {
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      {TINT_SERVICES.map(s => (
        <HeroLayer key={s} service={s} active={s === service} />
      ))}
    </View>
  );
}

/** A small pill on a photo or a card: an optional icon and a short text. tone: 'light' (white pill, dark text) | 'dark' | 'accent' (needs `service`). */
export function Badge({ icon: Icon, text, tone = 'light', service = 'food', style, compact }) {
  const { colors } = useTheme();
  const v = useVertical(service);
  const bg = tone === 'dark' ? colors.dark : tone === 'accent' ? v.color : colors.surface;
  const fg = tone === 'dark' ? colors.onPrimary : tone === 'accent' ? v.onColor : colors.text;
  return (
    <View style={[styles.badge, compact && styles.badgeCompact, { backgroundColor: bg }, style]}>
      {Icon ? <Icon size={compact ? 10 : 12} color={fg} /> : null}
      <Text style={[styles.badgeText, compact && styles.badgeTextCompact, { color: fg }]} numberOfLines={1}>
        {text}
      </Text>
    </View>
  );
}

/** Rating with its count, only when there is a rating. */
export function RatingChip({ rating, count, style }) {
  const { colors } = useTheme();
  if (!rating) return null;
  return (
    <View style={[styles.badge, { backgroundColor: colors.surface }, style]}>
      <Star size={12} color={colors.gold} fill={colors.gold} />
      <Text style={[styles.badgeText, { color: colors.text }]}>
        {rating}
        {count ? ` (${count})` : ''}
      </Text>
    </View>
  );
}

/** Delivery time or ETA, only when there is one. */
export function TimeBadge({ text, tone = 'dark', service = 'food', style, compact }) {
  if (!text) return null;
  return <Badge icon={Clock} text={text} tone={tone} service={service} style={style} compact={compact} />;
}

const styles = StyleSheet.create({
  badge: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, height: 24, borderRadius: radius.pill, alignSelf: 'flex-start' },
  badgeText: { fontSize: 11, fontWeight: '600' },
  // for a narrow card, where the badge shares the photo's bottom edge with the add button
  badgeCompact: { gap: 3, paddingHorizontal: 6, height: 20 },
  badgeTextCompact: { fontSize: 10 },
});

/**
 * Motion that runs while the page is simply sitting there. All three of these stop when the screen is not the one in front
 * (a hidden tab must not keep animating) and when the phone's "reduce motion" setting is on.
 */
function useIdleLoop(duration, reverse = true, enabled = true) {
  const reduce = useReducedMotion();
  const isFocused = useIsFocused();
  const pageActive = usePageActive();
  const appOn = useAppActive();
  const focused = enabled && isFocused && pageActive && appOn; // hidden tabs, other screens, and backgrounded apps do not animate
  const v = useSharedValue(0);
  useEffect(() => {
    if (reduce || !focused) {
      cancelAnimation(v);
      v.value = withTiming(0, { duration: 200 });
      return undefined;
    }
    v.value = 0;
    v.value = withRepeat(withTiming(1, reverse ? { duration, easing: Easing.inOut(Easing.sin) } : { duration, easing: Easing.linear }), -1, reverse);
    return () => cancelAnimation(v);
  }, [reduce, focused, duration, reverse, v]);
  return v;
}

/** A picture that drifts very slowly (a gentle zoom and sideways drift), so a still hero feels alive. */
export function DriftImage({ source, style, resizeMode = 'cover', active = true, ...rest }) {
  const v = useIdleLoop(14000, true, active);
  const a = useAnimatedStyle(() => ({ transform: [{ scale: 1.03 + v.value * 0.07 }, { translateX: (0.5 - v.value) * 14 }] }));
  return <Animated.Image source={source} resizeMode={resizeMode} resizeMethod="resize" fadeDuration={0} renderToHardwareTextureAndroid style={[style, a]} {...rest} />;
}

/** Persistent hero backdrop layers for Food/Rides/Dailyneeds so tab switches crossfade opacity without remounting images. */
export function HeroBackdrop({ items, active = true, strength = 0.9 }) {
  const activeItem = items.find(i => i.active && i.uri);
  const v = useIdleLoop(14000, true, active && !!activeItem);
  const driftStyle = useAnimatedStyle(() => ({ transform: [{ scale: 1.03 + v.value * 0.07 }, { translateX: (0.5 - v.value) * 14 }] }));
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      {items.map(it => (it.uri ? <BackdropLayer key={it.key} uri={it.uri} active={it.active} driftStyle={driftStyle} strength={strength} /> : null))}
    </View>
  );
}

const BackdropLayer = React.memo(function BackdropLayer({ uri, active, driftStyle, strength = 0.9 }) {
  // the picture fades in once it has loaded; showing it at full strength before that made the top of the home flash in
  const [loaded, setLoaded] = useState(false);
  const op = useSharedValue(0);
  useEffect(() => {
    setLoaded(false);
  }, [uri]);
  useEffect(() => {
    op.value = withTiming(active && loaded ? strength : 0, { duration: 240 });
  }, [active, loaded, op, strength]);
  const fade = useAnimatedStyle(() => ({ opacity: op.value }));
  const source = useMemo(() => ({ uri }), [uri]);
  return (
    <Animated.Image
      source={source}
      onLoad={() => setLoaded(true)}
      resizeMode="cover"
      resizeMethod="resize"
      fadeDuration={0}
      renderToHardwareTextureAndroid={active}
      style={[StyleSheet.absoluteFill, active ? driftStyle : undefined, fade]}
    />
  );
});

/** Bobs its content up and down a few points, like a pin hovering over the map. */
export function Float({ children, amplitude = 3, duration = 1100, style }) {
  const v = useIdleLoop(duration);
  const a = useAnimatedStyle(() => ({ transform: [{ translateY: (v.value - 0.5) * 2 * amplitude }] }));
  return <Animated.View style={[style, a]}>{children}</Animated.View>;
}

/** A search hint that changes by itself: `prefix` + one of `hints` + `suffix`; the old one lifts away as the next rises in. */
export function RotatingHint({ prefix = '', hints = [], suffix = '', style, containerStyle, height = 18, interval = 2600 }) {
  const reduce = useReducedMotion();
  const isFocused = useIsFocused();
  const pageActive = usePageActive();
  const appOn = useAppActive();
  const focused = isFocused && pageActive && appOn;
  const [i, setI] = useState(0);
  const n = hints.length;
  useEffect(() => {
    setI(0);
  }, [n]);
  useEffect(() => {
    if (reduce || !focused || n < 2) return undefined;
    const t = setInterval(() => setI(x => (x + 1) % n), interval);
    return () => clearInterval(t);
  }, [reduce, focused, n, interval]);
  if (n === 0) return null;
  const h = hints[i % n];
  return (
    <View pointerEvents="none" style={[{ height, overflow: 'hidden', justifyContent: 'center' }, containerStyle]}>
      <Animated.Text
        key={h}
        entering={FadeInDown.duration(260)}
        exiting={FadeOutUp.duration(220)}
        numberOfLines={1}
        style={[{ position: 'absolute', left: 0, right: 0 }, style]}
      >
        {prefix}
        {h}
        {suffix}
      </Animated.Text>
    </View>
  );
}

/* ---------------------------------------------------------------------------------------------------------------- */

const FLOATERS = {
  food: [Pizza, Hamburger, Cookie, IceCreamCone, Croissant, Coffee],
  taxi: [MapPin, Navigation, Bike, MapPin, Navigation, Bike],
  grocery: [Apple, Carrot, Milk, Wheat, Citrus, Banana],
  services: [Wrench, Hammer, Paintbrush, Sparkles, Wrench, Hammer],
};
// where each one hovers, as a share of the header: the edges and the gaps, away from the text and the tab bar
const SPOTS = [
  // the first four stay right of the greeting (it ends near 45% of the width) and below the status bar, so they never cover text
  // (Home header, Dec 2026: they now sit faintly on the right, at the greeting's height, below the location row and its buttons)
  { l: 58, t: 38, size: 26, rot: -12, phase: 0 },
  { l: 68, t: 33, size: 22, rot: 14, phase: 1.1 },
  { l: 78, t: 39, size: 26, rot: -10, phase: 2.2 },
  { l: 88, t: 33, size: 22, rot: 12, phase: 5.0 },
  { l: 2, t: 68, size: 30, rot: 10, phase: 3.1 },
  { l: 90, t: 66, size: 30, rot: -14, phase: 4.0 },
];

const Floater = React.memo(function Floater({ Icon, spot, phase, active }) {
  const a = useAnimatedStyle(() => {
    const wave = Math.sin(phase.value * Math.PI * 2 + spot.phase);
    return {
      transform: [{ translateY: wave * 11 }, { rotate: `${wave * spot.rot}deg` }],
    };
  });
  return (
    <Animated.View renderToHardwareTextureAndroid={active} style={[{ position: 'absolute', left: `${spot.l}%`, top: `${spot.t}%` }, a]}>
      <Icon size={spot.size} color="rgba(255,255,255,0.34)" strokeWidth={1.9} />
    </Animated.View>
  );
});

const FloaterLayer = React.memo(function FloaterLayer({ service, active, animate }) {
  const list = FLOATERS[service] || FLOATERS.food;
  const phase = useIdleLoop(4400, false, active && animate);
  const op = useSharedValue(active ? 1 : 0);
  useEffect(() => {
    op.value = withTiming(active ? 1 : 0, { duration: 220 });
  }, [active, op]);
  const fade = useAnimatedStyle(() => ({ opacity: op.value }));
  return (
    <Animated.View style={[StyleSheet.absoluteFill, fade]} pointerEvents="none">
      {/* only the four top spots: the two near the tab bar and the driving car covered the module bar and the buttons */}
      {list.slice(0, 4).map((Icon, i) => (
        <Floater key={i} Icon={Icon} spot={SPOTS[i]} phase={phase} active={active} />
      ))}
    </Animated.View>
  );
});

/**
 * Light icons hovering in the header of the open service. Layers stay mounted and crossfade opacity while inactive layers
 * and scrolled-off headers pause their animations, so switching tabs never destroys/remounts SVGs and idle CPU work stays minimal.
 */
export function HeroFloaters({ service, active = true }) {
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      {TINT_SERVICES.map(s => (
        <FloaterLayer key={s} service={s} active={s === service} animate={active} />
      ))}
    </View>
  );
}

/* ---------------------------------------------------------------------------------------------------------------- */

// a number between 0 and 1 that is always the same for the same piece and the same trait, so each piece keeps its own path
const rand = (i, n) => {
  const x = Math.sin(i * 97.13 + n * 12.9898) * 43758.5453;
  return x - Math.floor(x);
};

function Piece({ i, color, height }) {
  const t = useSharedValue(0);
  const left = rand(i, 1) * 100;
  const delay = rand(i, 2) * 700;
  const size = 6 + rand(i, 3) * 6;
  const fall = 1900 + rand(i, 4) * 1300;
  const sway = 18 + rand(i, 5) * 34;
  const turns = 1 + rand(i, 6) * 2;
  const round = rand(i, 7) > 0.6;
  useEffect(() => {
    t.value = withDelay(delay, withTiming(1, { duration: fall }));
    return () => cancelAnimation(t);
  }, [t, delay, fall]);
  const a = useAnimatedStyle(() => ({
    opacity: t.value > 0.85 ? (1 - t.value) / 0.15 : 1,
    transform: [
      { translateY: -24 + t.value * (height + 48) },
      { translateX: Math.sin(t.value * Math.PI * 3) * sway },
      { rotate: `${t.value * turns * 360}deg` },
    ],
  }));
  return (
    <Animated.View
      style={[
        { position: 'absolute', top: 0, left: `${left}%`, width: size, height: round ? size : size * 1.6, borderRadius: round ? size / 2 : 2, backgroundColor: color },
        a,
      ]}
    />
  );
}

/** Coloured paper falling from the top of the screen once, for a good moment (an order placed). Not shown under "reduce motion". */
export function Confetti({ palette, count = 28 }) {
  const reduce = useReducedMotion();
  if (reduce || !palette || palette.length === 0) return null;
  const height = Dimensions.get('window').height;
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      {Array.from({ length: count }, (_, i) => (
        <Piece key={i} i={i} color={palette[i % palette.length]} height={height} />
      ))}
    </View>
  );
}
