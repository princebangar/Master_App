import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, Image, StyleSheet, useWindowDimensions } from 'react-native';
import Animated, { Easing, interpolate, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { ShoppingBag } from 'lucide-react-native';
import { getCartTarget, notifyLand, onFly } from '../utils/cartFly';

// A calm add-to-cart: a soft ripple where the finger pressed, and the product's own photo, small, tossed in a light arc
// into the cart bar. No burst and no trail.
const ORB = 30;
const FLIGHT_MS = 620;
const RIPPLE_MS = 380;
// FloatingCartBar: left 14 + padding 12 + half the 38px icon circle; its height is about 60px
const BAR_ICON_X = 45;
const BAR_HALF_H = 30;

/** The touch ripple: a translucent circle that grows and fades where the finger pressed. */
function Ripple({ x, y, color }) {
  const t = useSharedValue(0);
  useEffect(() => {
    t.value = withTiming(1, { duration: RIPPLE_MS, easing: Easing.out(Easing.quad) });
  }, [t]);
  const st = useAnimatedStyle(() => ({
    opacity: interpolate(t.value, [0, 1], [0.35, 0]),
    transform: [{ scale: interpolate(t.value, [0, 1], [0.3, 1.7]) }],
  }));
  return <Animated.View pointerEvents="none" style={[s.ripple, { left: x - 22, top: y - 22, backgroundColor: color }, st]} />;
}

/** The product photo (or a bag when there is none) flying into the cart bar. */
function Flight({ f, h, onDone }) {
  const t = useSharedValue(0);
  const tgt = getCartTarget();
  const x0 = f.x;
  const y0 = f.y;
  const x1 = BAR_ICON_X;
  const y1 = h - (tgt ? tgt.bottomOffset : 80) - BAR_HALF_H;
  useEffect(() => {
    t.value = withTiming(1, { duration: FLIGHT_MS, easing: Easing.inOut(Easing.cubic) });
    const id = setTimeout(() => {
      notifyLand();
      onDone(f.id);
    }, FLIGHT_MS);
    return () => clearTimeout(id);
  }, [t, f.id, onDone]);
  const st = useAnimatedStyle(() => {
    const p = t.value;
    const lift = 46 + Math.min(Math.abs(y1 - y0) * 0.08, 40); // a short toss up, then down into the bar
    return {
      opacity: interpolate(p, [0, 0.08, 0.85, 1], [0, 1, 1, 0]),
      transform: [
        { translateX: x0 + (x1 - x0) * p - ORB / 2 },
        { translateY: y0 + (y1 - y0) * p - lift * 4 * p * (1 - p) - ORB / 2 },
        { scale: interpolate(p, [0, 0.2, 1], [0.7, 1, 0.4]) },
      ],
    };
  });
  return (
    <Animated.View pointerEvents="none" style={[s.orb, { backgroundColor: f.color }, st]}>
      {typeof f.image === 'string' && f.image ? <Image source={{ uri: f.image }} style={s.orbImg} resizeMethod="resize" /> : <ShoppingBag size={15} color="#fff" strokeWidth={2.5} />}
    </Animated.View>
  );
}

/** Mounted once (App.js): draws the touch ripple and the product photo that flies into the floating cart bar. */
export default function CartFlyLayer() {
  const { height } = useWindowDimensions();
  const [fx, setFx] = useState([]);
  const seq = useRef(0);
  const box = useRef({ h: height });
  const done = useCallback(id => setFx(list => list.filter(x => x.id !== id)), []);

  useEffect(() => {
    return onFly(opts => {
      const id = ++seq.current;
      setFx(list => [...list.slice(-4), { id, color: '#10B981', ...opts }]);
    });
  }, []);

  return (
    <View
      pointerEvents="none"
      style={s.layer}
      onLayout={e => {
        box.current = { h: e.nativeEvent.layout.height };
      }}
    >
      {fx.map(f => (
        <React.Fragment key={f.id}>
          <Ripple x={f.x} y={f.y} color={f.color} />
          <Flight f={f} h={box.current.h || height} onDone={done} />
        </React.Fragment>
      ))}
    </View>
  );
}

const s = StyleSheet.create({
  layer: { ...StyleSheet.absoluteFill, zIndex: 9999, elevation: 50 },
  ripple: { position: 'absolute', width: 44, height: 44, borderRadius: 22 },
  orb: {
    position: 'absolute',
    left: 0,
    top: 0,
    width: ORB,
    height: ORB,
    borderRadius: ORB / 2,
    borderWidth: 2,
    borderColor: '#fff',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
    elevation: 10,
    shadowColor: '#000',
    shadowOpacity: 0.25,
    shadowRadius: 5,
  },
  orbImg: { width: ORB - 4, height: ORB - 4, borderRadius: (ORB - 4) / 2 },
});
