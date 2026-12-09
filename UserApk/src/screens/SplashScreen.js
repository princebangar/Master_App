import React, { useEffect, useRef } from 'react';
import { StyleSheet, Dimensions, StatusBar, View, Text } from 'react-native';
import Animated, {
  Easing,
  interpolate,
  Extrapolation,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withTiming,
} from 'react-native-reanimated';
import Svg, { Circle, Ellipse, G, Path, Rect } from 'react-native-svg';
import { onHomeReady } from '../utils/startup';
import { startBootLoad } from '../utils/bootLoad';

/*
 * App splash (Dec 2026, in the style of the Foodie app's splash, with a quick-commerce touch; background = the logo's navy):
 *   1. entrance: the Aodo logo starts exactly where the native splash drew it (220 dp, centred on the same navy), shrinks and
 *      lifts; a warm spotlight and a plate fade in below it;
 *   2. show: a burger is built on the plate layer by layer (bun, patty, cheese, lettuce, tomato, sesame bun), fries pop up on
 *      the left, a grocery bag with a lightning badge and speed lines slides in on the right (Dailyneeds), sparkles burst and
 *      "FOOD · GROCERIES · FAST" fades in;
 *   3. the app mounts behind the finished scene (mounting during the build stalls the UI thread and the burger stutters), and
 *      the splash zooms a little and fades out once Home has its data (or at the latest EXIT_AT).
 * Every animation runs on the UI thread (Reanimated). The parent contract is unchanged: onReveal mounts the app, onDone
 * unmounts the splash.
 */

const { width, height } = Dimensions.get('window');

// the navy of the Aodo logo's own tile, so the logo sits in it instead of looking like a separate square
// (same as android/app/src/main/res/values/colors.xml splash_bg)
export const SPLASH_BG = '#011350';
const WARM = '#FFD58A';

// the logo: native splash draws it 220 dp, centred; here it ends smaller, above the scene
const NATIVE_LOGO = 220;
const FINAL_LOGO = Math.round(Math.min(150, width * 0.38));

// scene: viewBox 240 x 160, burger centred on x = 120, plate top at y = 140
const VB_W = 240;
const VB_H = 160;
const BW = Math.round(Math.min(width * 0.92, 380));
const BH = Math.round((BW * VB_H) / VB_W);
const K = BW / VB_W; // viewBox unit -> dp
const SCENE_TOP = Math.round(height * 0.5);
const SCENE_LEFT = (width - BW) / 2;
const LOGO_CENTER_Y = SCENE_TOP - FINAL_LOGO / 2 + 4;
const LIFT = height / 2 - LOGO_CENTER_Y;
const DROP = Math.min(height * 0.3, 260); // how far above its place a layer starts falling

// Timeline (ms)
const START = 150; // after the native splash hands over
const ENTRANCE_MS = 420;
const SHOW_MS = 820;
const BUILT_AT = START + ENTRANCE_MS + SHOW_MS;
const MOUNT_AT = BUILT_AT + 40; // the navigator mounts once the scene is complete
const MIN_EXIT_AT = BUILT_AT + 160; // the soonest the splash may leave, even if Home is ready earlier
const EXIT_AT = BUILT_AT + 3200; // the latest: if Home is not ready by now it leaves anyway
const EXIT_MS = 280;

const PRE = 0.004; // Android skips drawing a view at opacity 0: parts start barely visible so their first draw happens early

// burger layers, bottom -> top (drop order); `at` = start on the show timeline (0..1)
const LAYERS = [
  {
    key: 'bun-bottom',
    at: 0.0,
    draw: (
      <G>
        <Path d="M74 126 H166 Q166 141 152 141 H88 Q74 141 74 126 Z" fill="#D9862B" />
        <Path d="M76 126 H164 Q163 130 160 131 H80 Q77 130 76 126 Z" fill="#F2B55A" />
      </G>
    ),
  },
  {
    key: 'patty',
    at: 0.09,
    draw: (
      <G>
        <Rect x="68" y="112" width="104" height="15" rx="7.5" fill="#5B2E14" />
        <Rect x="72" y="114" width="96" height="4" rx="2" fill="#7A4123" />
        {[84, 100, 118, 136, 152].map(x => (
          <Circle key={x} cx={x} cy={121} r={1.4} fill="#3B1C0B" />
        ))}
      </G>
    ),
  },
  {
    key: 'cheese',
    at: 0.18,
    draw: (
      <Path
        d="M66 107 H174 V113 H160 Q157 113 156 117 L153 124 Q151 128 149 124 L146 116 Q145 113 141 113 H112 Q108 113 107 117 L104 126 Q102 130 100 126 L97 117 Q96 113 92 113 H80 Q76 113 75 116 L73 120 Q71 123 69 120 L66 113 Z"
        fill="#FBBF24"
      />
    ),
  },
  {
    key: 'lettuce',
    at: 0.27,
    draw: (
      <Path
        d="M64 105 Q70 98 76 104 Q82 98 88 104 Q94 98 100 104 Q106 98 112 104 Q118 98 124 104 Q130 98 136 104 Q142 98 148 104 Q154 98 160 104 Q166 98 172 104 Q176 108 172 109 H68 Q62 108 64 105 Z"
        fill="#22C55E"
      />
    ),
  },
  {
    key: 'tomato',
    at: 0.36,
    draw: (
      <G>
        <Rect x="74" y="94" width="44" height="8" rx="4" fill="#EF4444" />
        <Rect x="122" y="94" width="44" height="8" rx="4" fill="#EF4444" />
        <Rect x="80" y="96" width="30" height="2" rx="1" fill="#FCA5A5" />
        <Rect x="128" y="96" width="30" height="2" rx="1" fill="#FCA5A5" />
      </G>
    ),
  },
  {
    key: 'bun-top',
    at: 0.46,
    draw: (
      <G>
        <Path d="M68 95 Q68 56 120 54 Q172 56 172 95 Q172 99 167 99 H73 Q68 99 68 95 Z" fill="#E39A3B" />
        <Path d="M80 80 Q84 64 108 60" stroke="#F8C77A" strokeWidth="5" strokeLinecap="round" fill="none" />
        {[
          [100, 66, -20],
          [120, 63, 0],
          [140, 67, 20],
          [90, 78, -30],
          [111, 75, -8],
          [131, 76, 10],
          [151, 80, 30],
        ].map(([x, y, r]) => (
          <Ellipse key={`${x}-${y}`} cx={x} cy={y} rx={3.2} ry={1.6} fill="#FFF7E0" rotation={r} origin={`${x}, ${y}`} />
        ))}
      </G>
    ),
  },
];
const LAND = 0.11; // share of the timeline a layer takes to fall
const BOUNCE = 0.07;
const LAST_LANDS = LAYERS[LAYERS.length - 1].at + LAND; // the top bun lands: burst + steam start

// sparkles bursting from the top of the burger when the top bun lands: angle (deg), distance (viewBox units), colour
const SPARKS = [
  [-160, 70, '#FDE68A'],
  [-130, 62, '#FFFFFF'],
  [-100, 58, '#4ADE80'],
  [-75, 60, '#FDE68A'],
  [-50, 64, '#FFFFFF'],
  [-20, 72, '#FB923C'],
  [-145, 44, '#FB923C'],
  [-35, 46, '#4ADE80'],
  [-90, 36, '#FFFFFF'],
];

function Fries() {
  return (
    <Svg width="100%" height="100%" viewBox="0 0 40 52">
      {[
        [8, 6, -8],
        [14, 2, -3],
        [20, 0, 2],
        [26, 3, 6],
        [31, 7, 10],
        [11, 10, -12],
        [23, 6, 0],
      ].map(([x, y, r]) => (
        <Rect key={`${x}-${y}`} x={x} y={y} width="5" height="26" rx="1.5" fill="#FCD34D" rotation={r} origin={`${x + 2.5}, 30`} />
      ))}
      <Path d="M3 22 H37 L33 51 H7 Z" fill="#DC2626" />
      <Path d="M3 22 Q20 32 37 22" fill="#B91C1C" />
      <Path d="M15 36 Q20 41 25 36" stroke="#FFFFFF" strokeWidth="2.4" strokeLinecap="round" fill="none" />
    </Svg>
  );
}

/** Quick commerce: a paper grocery bag with greens, a carrot and a milk bottle sticking out. */
function GroceryBag() {
  return (
    <Svg width="100%" height="100%" viewBox="0 0 48 60">
      {/* milk bottle */}
      <Rect x="27" y="4" width="11" height="24" rx="3" fill="#FFFFFF" />
      <Rect x="28.5" y="0" width="8" height="6" rx="2" fill="#3B82F6" />
      <Rect x="28" y="13" width="9" height="6" rx="1" fill="#BFDBFE" />
      {/* greens */}
      <Path d="M10 22 Q6 8 14 2 Q16 12 15 22 Z" fill="#16A34A" />
      <Path d="M15 22 Q16 6 24 4 Q22 14 20 22 Z" fill="#22C55E" />
      {/* carrot */}
      <Path d="M20 24 L26 6 L29 8 L24 24 Z" fill="#F97316" />
      <Path d="M25 6 Q24 1 27 0 Q28 3 27 6 Z" fill="#22C55E" />
      {/* bag */}
      <Path d="M5 20 H43 L40 58 Q40 60 38 60 H10 Q8 60 8 58 Z" fill="#D8A25E" />
      <Path d="M5 20 H43 L42.6 25 H5.4 Z" fill="#C08442" />
      <Path d="M17 34 Q24 40 31 34" stroke="#8A5A24" strokeWidth="2.4" strokeLinecap="round" fill="none" />
      <Circle cx="18" cy="31" r="1.6" fill="#8A5A24" />
      <Circle cx="30" cy="31" r="1.6" fill="#8A5A24" />
    </Svg>
  );
}

/** A yellow lightning badge: delivered fast. */
function Bolt() {
  return (
    <Svg width="100%" height="100%" viewBox="0 0 24 24">
      <Circle cx="12" cy="12" r="11.5" fill="#FACC15" />
      <Circle cx="12" cy="12" r="11.5" fill="none" stroke="#FFFFFF" strokeWidth="1.5" />
      <Path d="M13.2 4.5 L7.2 13.2 H11.4 L10.6 19.5 L16.8 10.6 H12.5 Z" fill="#7C2D12" />
    </Svg>
  );
}

/** One burger layer: falls (accelerating), lands, bounces a little, settles. */
function Layer({ show, at, children }) {
  const st = useAnimatedStyle(() => ({
    opacity: interpolate(show.value, [at, at + 0.03], [PRE, 1], Extrapolation.CLAMP),
    transform: [
      {
        translateY: interpolate(
          show.value,
          [at, at + LAND * 0.55, at + LAND, at + LAND + BOUNCE * 0.5, at + LAND + BOUNCE],
          [-DROP, -DROP * 0.42, 0, -7, 0],
          Extrapolation.CLAMP,
        ),
      },
    ],
  }));
  return (
    <Animated.View style={[StyleSheet.absoluteFill, st]}>
      <Svg width={BW} height={BH} viewBox={`0 0 ${VB_W} ${VB_H}`}>
        {children}
      </Svg>
    </Animated.View>
  );
}

/** Pops up beside the plate: slides in from `fromX`, overshoots its size a little, untilts. */
function PopIn({ show, at, fromX, style, children }) {
  const st = useAnimatedStyle(() => {
    const p = interpolate(show.value, [at, at + 0.1, at + 0.16], [0, 1.15, 1], Extrapolation.CLAMP);
    return {
      opacity: interpolate(show.value, [at, at + 0.04], [PRE, 1], Extrapolation.CLAMP),
      transform: [
        { translateX: interpolate(show.value, [at, at + 0.12], [fromX, 0], Extrapolation.CLAMP) },
        { scale: 0.001 + p },
        { rotate: `${interpolate(show.value, [at, at + 0.16], [fromX < 0 ? -25 : 25, 0], Extrapolation.CLAMP)}deg` },
      ],
    };
  });
  return <Animated.View style={[s.abs, style, st]}>{children}</Animated.View>;
}

function Spark({ show, angle, dist, color, size, x, y }) {
  const rad = (angle * Math.PI) / 180;
  const dx = Math.cos(rad) * dist * K;
  const dy = Math.sin(rad) * dist * K;
  const st = useAnimatedStyle(() => {
    const b = interpolate(show.value, [LAST_LANDS, LAST_LANDS + 0.22], [0, 1], Extrapolation.CLAMP);
    return {
      opacity: interpolate(
        show.value,
        [LAST_LANDS, LAST_LANDS + 0.02, LAST_LANDS + 0.16, LAST_LANDS + 0.26],
        [PRE, 1, 1, 0],
        Extrapolation.CLAMP,
      ),
      transform: [{ translateX: dx * b }, { translateY: dy * b }, { scale: interpolate(b, [0, 0.4, 1], [0.3, 1.3, 0.6]) }],
    };
  });
  return (
    <Animated.View
      style={[s.abs, { left: x - size / 2, top: y - size / 2, width: size, height: size, borderRadius: size / 2, backgroundColor: color }, st]}
    />
  );
}

/** Speed lines trailing the bag (quick delivery). */
function SpeedLines({ show, style }) {
  const st = useAnimatedStyle(() => ({
    opacity: interpolate(show.value, [0.42, 0.5, 0.75, 1], [PRE, 1, 0.9, 0.75], Extrapolation.CLAMP),
    transform: [{ translateX: interpolate(show.value, [0.42, 0.58], [24, 0], Extrapolation.CLAMP) }],
  }));
  return (
    <Animated.View style={[s.abs, style, st]}>
      <View style={[s.speed, { width: '100%' }]} />
      <View style={[s.speed, { width: '70%', marginLeft: '30%' }]} />
      <View style={[s.speed, { width: '85%', marginLeft: '15%' }]} />
    </Animated.View>
  );
}

export default function SplashScreen({ onReveal, onDone }) {
  const enter = useSharedValue(0); // logo glide + plate 0 -> 1
  const show = useSharedValue(0); // scene build 0 -> 1
  const exit = useSharedValue(0); // leave 0 -> 1
  // callbacks change identity when the parent re-renders; keep the timeline from restarting
  const cb = useRef({ onReveal, onDone });
  cb.current = { onReveal, onDone };

  useEffect(() => {
    // the location and the Food lists start now, while the splash plays (Home is drawn only at MOUNT_AT)
    startBootLoad();
    enter.value = withDelay(START, withTiming(1, { duration: ENTRANCE_MS, easing: Easing.bezier(0.42, 0, 0.2, 1) }));
    show.value = withDelay(START + ENTRANCE_MS, withTiming(1, { duration: SHOW_MS, easing: Easing.linear }));
    const started = Date.now();
    const timers = [setTimeout(() => cb.current.onReveal && cb.current.onReveal(), MOUNT_AT)];
    let leaving = false;
    const leave = () => {
      if (leaving) return;
      leaving = true;
      exit.value = withTiming(1, { duration: EXIT_MS, easing: Easing.in(Easing.quad) });
      timers.push(setTimeout(() => cb.current.onDone && cb.current.onDone(), EXIT_MS + 60));
    };
    timers.push(setTimeout(leave, EXIT_AT));
    const off = onHomeReady(() => timers.push(setTimeout(leave, Math.max(0, MIN_EXIT_AT - (Date.now() - started)))));
    return () => {
      off();
      timers.forEach(clearTimeout);
    };
  }, [enter, show, exit]);

  const wrapStyle = useAnimatedStyle(() => ({ opacity: 1 - exit.value }));
  const zoomStyle = useAnimatedStyle(() => ({ transform: [{ scale: 1 + 0.08 * exit.value }] }));
  const logoStyle = useAnimatedStyle(() => ({
    transform: [
      { translateY: -LIFT * enter.value },
      { scale: interpolate(enter.value, [0, 1], [1, FINAL_LOGO / NATIVE_LOGO]) },
    ],
  }));
  const plateStyle = useAnimatedStyle(() => ({
    opacity: interpolate(enter.value, [0.3, 0.7, 1], [PRE, 0.85, 1], Extrapolation.CLAMP),
  }));
  // the whole burger squashes a little as the top bun lands (around the plate, so the bottom stays put)
  const squashStyle = useAnimatedStyle(() => ({
    transform: [
      { translateY: 141 * K - BH / 2 },
      { scaleY: interpolate(show.value, [LAST_LANDS - 0.005, LAST_LANDS + 0.03, LAST_LANDS + 0.09], [1, 0.93, 1], Extrapolation.CLAMP) },
      { translateY: BH / 2 - 141 * K },
    ],
  }));
  const glowStyle = useAnimatedStyle(() => ({
    opacity: interpolate(show.value, [LAST_LANDS - 0.05, LAST_LANDS + 0.1, 1], [PRE, 0.5, 0.35], Extrapolation.CLAMP),
  }));
  const steamStyle = useAnimatedStyle(() => ({
    opacity: interpolate(show.value, [LAST_LANDS, LAST_LANDS + 0.12, 1], [PRE, 0.9, 0.7], Extrapolation.CLAMP),
    transform: [{ translateY: interpolate(show.value, [LAST_LANDS, 1], [8 * K, -10 * K], Extrapolation.CLAMP) }],
  }));
  const taglineStyle = useAnimatedStyle(() => ({
    opacity: interpolate(show.value, [0.7, 0.88], [PRE, 1], Extrapolation.CLAMP),
    transform: [{ translateY: interpolate(show.value, [0.7, 0.88], [10, 0], Extrapolation.CLAMP) }],
  }));

  const box = { position: 'absolute', left: SCENE_LEFT, top: SCENE_TOP, width: BW, height: BH };
  const burstX = SCENE_LEFT + 120 * K;
  const burstY = SCENE_TOP + 58 * K;

  return (
    <Animated.View style={[s.wrap, wrapStyle]} pointerEvents="none">
      <StatusBar barStyle="light-content" backgroundColor={SPLASH_BG} />
      <Animated.View style={[StyleSheet.absoluteFill, zoomStyle]}>
        {/* warm spotlight + plate */}
        <Animated.View style={[box, plateStyle]}>
          <Svg width={BW} height={BH} viewBox={`0 0 ${VB_W} ${VB_H}`}>
            <Circle cx="120" cy="100" r="78" fill={WARM} opacity={0.05} />
            <Circle cx="120" cy="100" r="60" fill={WARM} opacity={0.06} />
            <Circle cx="120" cy="100" r="42" fill={WARM} opacity={0.07} />
            <Ellipse cx="120" cy="150" rx="84" ry="7" fill="#000000" opacity={0.2} />
            <Ellipse cx="120" cy="144" rx="80" ry="10" fill="#F8FAFC" />
            <Ellipse cx="120" cy="145.5" rx="62" ry="6" fill="#E2E8F0" />
          </Svg>
        </Animated.View>

        {/* warm glow once the burger is complete */}
        <Animated.View style={[box, glowStyle]}>
          <Svg width={BW} height={BH} viewBox={`0 0 ${VB_W} ${VB_H}`}>
            <Ellipse cx="120" cy="96" rx="66" ry="44" fill={WARM} opacity={0.35} />
          </Svg>
        </Animated.View>

        {/* fries (food) on the left, the grocery bag (Dailyneeds) with speed lines and a bolt on the right */}
        <PopIn show={show} at={0.22} fromX={-30 * K} style={{ left: SCENE_LEFT + 2 * K, top: SCENE_TOP + 90 * K, width: 40 * K, height: 52 * K }}>
          <Fries />
        </PopIn>
        <SpeedLines show={show} style={{ left: SCENE_LEFT + 176 * K, top: SCENE_TOP + 112 * K, width: 18 * K, height: 16 * K }} />
        <PopIn show={show} at={0.34} fromX={34 * K} style={{ left: SCENE_LEFT + 192 * K, top: SCENE_TOP + 86 * K, width: 46 * K, height: 58 * K }}>
          <GroceryBag />
        </PopIn>
        <PopIn show={show} at={0.5} fromX={0} style={{ left: SCENE_LEFT + 222 * K, top: SCENE_TOP + 80 * K, width: 20 * K, height: 20 * K }}>
          <Bolt />
        </PopIn>

        {/* the burger, layer by layer */}
        <Animated.View style={[box, squashStyle]}>
          {LAYERS.map(l => (
            <Layer key={l.key} show={show} at={l.at}>
              {l.draw}
            </Layer>
          ))}
        </Animated.View>

        {/* steam over the finished burger */}
        <Animated.View style={[box, steamStyle]}>
          <Svg width={BW} height={BH} viewBox={`0 0 ${VB_W} ${VB_H}`}>
            {[104, 120, 136].map((x, i) => (
              <Path
                key={x}
                d={`M${x} ${48 - (i % 2) * 4} q-6 -7 0 -14 q6 -7 0 -14 q-6 -7 0 -14`}
                stroke="rgba(255,255,255,0.8)"
                strokeWidth="2.6"
                strokeLinecap="round"
                fill="none"
              />
            ))}
          </Svg>
        </Animated.View>

        {SPARKS.map(([a, d, color], i) => (
          <Spark key={i} show={show} angle={a} dist={d} color={color} size={(i % 3 === 0 ? 7 : 5) * K} x={burstX} y={burstY} />
        ))}

        {/* the logo: where the native splash drew it, then shrinks while it lifts */}
        <Animated.Image
          source={require('../assets/logo.png')}
          style={[s.logo, logoStyle]}
          resizeMode="contain"
          fadeDuration={0}
        />

        <Animated.View style={[s.center, { top: SCENE_TOP + BH + 14 }, taglineStyle]}>
          <View style={s.taglineRow}>
            <View style={s.dot} />
            <Text allowFontScaling={false} style={s.tagline}>
              FOOD · GROCERIES · FAST
            </Text>
            <View style={s.dot} />
          </View>
        </Animated.View>
      </Animated.View>
    </Animated.View>
  );
}

const s = StyleSheet.create({
  wrap: {
    position: 'absolute',
    top: 0,
    left: 0,
    width,
    height,
    backgroundColor: SPLASH_BG,
    zIndex: 10000,
    elevation: 10000,
    overflow: 'hidden',
  },
  abs: { position: 'absolute' },
  logo: {
    position: 'absolute',
    left: (width - NATIVE_LOGO) / 2,
    top: (height - NATIVE_LOGO) / 2,
    width: NATIVE_LOGO,
    height: NATIVE_LOGO,
  },
  center: { position: 'absolute', left: 0, right: 0, alignItems: 'center' },
  taglineRow: { flexDirection: 'row', alignItems: 'center' },
  dot: { width: 5, height: 5, borderRadius: 3, backgroundColor: '#FCD34D', marginHorizontal: 8 },
  tagline: {
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 3,
    color: 'rgba(255,255,255,0.92)',
    includeFontPadding: false,
  },
  speed: { height: 2.5, borderRadius: 2, backgroundColor: 'rgba(255,255,255,0.8)', marginBottom: 4 },
});
