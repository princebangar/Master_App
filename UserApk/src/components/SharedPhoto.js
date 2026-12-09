import React, { useEffect, useRef, useSyncExternalStore } from 'react';
import { View, Image, StyleSheet, useWindowDimensions } from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import Animated, { useSharedValue, useAnimatedStyle, withTiming, Easing, runOnJS } from 'react-native-reanimated';

/**
 * The photo of a dish card flies into the big photo of the dish page.
 *
 * Why not Reanimated's own shared element transition: it is experimental and did not show on the customer's phone. This one is plain:
 *   1. the card's photo is a <SharedPhoto tag=...>; when the card is tapped, `openWithPhoto` measures where that photo is on the screen
 *      (measureInWindow) and only then opens the dish page, handing over that rectangle;
 *   2. the dish page renders <FlyingPhoto> over everything: the same picture, drawn at that rectangle, which grows to the page's photo
 *      area (full width, HERO_H high) while the page fades in under it, then it disappears.
 * No native feature flag, no experimental API; every phone runs the same JS animation. SHARED_PHOTOS switches it off (the page then just
 * opens). The dish page must open with a fade (its screen option), so its own sliding does not move the flying photo.
 */
export const SHARED_PHOTOS = true;
export const FLIGHT_MS = 820; // opening: the photo grows into the page, unhurried
export const FLIGHT_BACK_MS = 820; // going back: it returns to its card (was 1300: the page stayed under the shrinking photo for over half a second and felt stuck)
const SETTLE_MS = 380;
const POP_AT = 0.04; // the page is removed this far into the way back (the stack fades it out), so Home shows under the flying photo almost at once, never a black page
const EASE = Easing && Easing.bezier ? Easing.bezier(0.22, 1, 0.36, 1) : undefined; // (the test renderer's mock has no bezier) // quick start, long soft landing

const refs = new Map(); // tag -> view ref of the photo on screen
let pending = null; // { dishId, rect: {x,y,w,h}, uri, at }

/** Wraps the card's photo so it can be measured. Anything but the photo (name, price) is left as it is. */
export function SharedPhoto({ tag, part = 'photo', style, children }) {
  const ref = useRef(null);
  useEffect(() => {
    if (!tag || part !== 'photo') return undefined;
    refs.set(tag, ref);
    return () => {
      if (refs.get(tag) === ref) refs.delete(tag);
    };
  }, [tag, part]);
  if (part !== 'photo') return <View style={style}>{children}</View>;
  return (
    <View ref={ref} collapsable={false} style={style}>
      {children}
    </View>
  );
}

/** The card calls this on tap: measure the photo, remember where it is, then open the page. Falls back to a plain open. */
// `opts.shade`: the card and the page both darken their photo (a gradient); the flying copy then wears the same gradients, so nothing jumps at take-off or landing
export function openWithPhoto(dishId, tag, uri, open, opts) {
  const ref = SHARED_PHOTOS && tag ? refs.get(tag) : null;
  const node = ref?.current;
  if (!node || !uri) {
    pending = null;
    open();
    return;
  }
  node.measureInWindow((x, y, w, h) => {
    pending = w > 0 && h > 0 ? { dishId: String(dishId), rect: { x, y, w, h }, uri, shade: !!(opts && opts.shade), at: Date.now() } : null;
    open();
  });
}

/** The dish page asks once, when it opens, whether a card photo is flying in. */
export const takeFlight = dishId => {
  const p = pending;
  pending = null;
  return p && p.dishId === String(dishId) && Date.now() - p.at < 4000 ? p : null;
};

/**
 * Draws the flight. `target` is { x, y, w, h } of the page's photo area. Renders nothing without a flight.
 * Forward (default): the card photo grows to the target. `reverse`: it shrinks from the target back to the card, and `onDone` fires
 * when it has landed (the page then closes).
 */
export function FlyingPhoto({ flight, target, onDone, onArrive, reverse = false }) {
  const t = useSharedValue(reverse ? 1 : 0);
  const melt = useSharedValue(1); // 1 = fully drawn; goes to 0 after landing (forward only)
  useEffect(() => {
    if (!flight) return;
    t.value = reverse ? 1 : 0;
    melt.value = 1;
    t.value = withTiming(reverse ? 0 : 1, { duration: reverse ? FLIGHT_BACK_MS : FLIGHT_MS, easing: EASE }, finished => {
      if (!finished) return;
      if (reverse) {
        // it has reached its card: the page is removed now (under the photo), then the photo dissolves into the card
        if (onArrive) runOnJS(onArrive)();
        melt.value = withTiming(0, { duration: SETTLE_MS }, done => {
          if (done && onDone) runOnJS(onDone)();
        });
      } else {
        melt.value = withTiming(0, { duration: SETTLE_MS }, done => {
          if (done && onDone) runOnJS(onDone)();
        });
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flight, reverse]);
  const style = useAnimatedStyle(() => {
    if (!flight) return {};
    const k = t.value;
    return {
      left: flight.rect.x + (target.x - flight.rect.x) * k,
      top: flight.rect.y + (target.y - flight.rect.y) * k,
      width: flight.rect.w + (target.w - flight.rect.w) * k,
      // the page's sheet overlaps the photo's bottom edge (`target.clip`): the flying box ends where the sheet begins, the picture inside keeps the page photo's full size
      height: flight.rect.h + (target.h - flight.rect.h) * k - (target.clip || 0) * k,
      borderRadius: 18 * (1 - k),
            opacity: melt.value,
      shadowOpacity: 0.25 * Math.sin(Math.PI * k), // a soft lift while it travels, none at rest
    };
  });
  // the photo inside gets the same animated size as the box: on Android a plain absoluteFill child kept its first size, so the picture
  // stayed small inside a growing white box instead of covering it from the very first frame
  const imgStyle = useAnimatedStyle(() => {
    if (!flight) return {};
    const k = t.value;
    return { width: flight.rect.w + (target.w - flight.rect.w) * k, height: flight.rect.h + (target.h - flight.rect.h) * k };
  });
  const cardShade = useAnimatedStyle(() => ({ opacity: 1 - t.value }));
  const pageShade = useAnimatedStyle(() => ({ opacity: t.value }));
  if (!flight) return null;
  return (
    <Animated.View pointerEvents="none" style={[styles.fly, style]}>
      <Animated.Image source={{ uri: flight.uri }} style={[styles.flyImg, imgStyle]} resizeMode="cover" resizeMethod="scale" fadeDuration={0} />
      {flight.shade ? (
        <>
          <Animated.View style={[styles.shade, { height: '64%', top: undefined, bottom: 0 }, cardShade]}>
            <LinearGradient colors={['transparent', 'rgba(0,0,0,0.55)']} style={StyleSheet.absoluteFill} />
          </Animated.View>
          <Animated.View style={[styles.shade, pageShade]}>
            <LinearGradient colors={['rgba(0,0,0,0.45)', 'transparent', 'rgba(0,0,0,0.35)']} style={StyleSheet.absoluteFill} />
          </Animated.View>
        </>
      ) : null}
    </Animated.View>
  );
}

/** Convenience for the page: the target rectangle of a full-width photo area at the top of the window. */
export const useFlightTarget = (heroH, overlap = 0) => {
  const { width } = useWindowDimensions();
  return { x: 0, y: 0, w: width, h: heroH, clip: overlap };
};

const styles = StyleSheet.create({
  shade: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 },
  flyImg: { position: 'absolute', left: 0, top: 0 },
  fly: { position: 'absolute', overflow: 'hidden', zIndex: 100, elevation: 20, shadowColor: '#000', shadowRadius: 18, shadowOffset: { width: 0, height: 10 } },
});

// ---- the flight layer: one overlay above the whole app, so a photo can fly over the screens that open and close under it ----
let layer = null; // { id, flight, target, reverse }
let seq = 0;
const subs = new Set();
const setLayer = v => {
  layer = v;
  subs.forEach(l => l());
};
/** Starts a flight over everything: forward (card -> page) or reverse (page -> card). */
export const beginFlight = (flight, target, reverse = false, onArrive = null) => {
  if (!flight || !SHARED_PHOTOS) return;
  if (flight.uri) Image.prefetch(flight.uri).catch(() => {});
  seq += 1;
  setLayer({ id: seq, flight, target, reverse, onArrive });
};
const subscribe = l => {
  subs.add(l);
  return () => subs.delete(l);
};
/** Mounted once, at the root of the app. */
export function FlightLayer() {
  const cur = useSyncExternalStore(subscribe, () => layer, () => layer);
  if (!cur) return null;
  return <FlyingPhoto key={cur.id} flight={cur.flight} target={cur.target} reverse={cur.reverse} onArrive={cur.onArrive} onDone={() => layer && layer.id === cur.id && setLayer(null)} />;
}

/**
 * The page side of the flight, with a slow, smooth way back. Opening: starts the flight. Back (button, hardware key): the close is held,
 * the page fades out while the photo flies back to its card, and only when it has arrived is the page really removed (under the photo, which
 * then dissolves into the card). Other ways a page leaves (reset, replace) keep the plain flight. Returns the style to put on the page's content.
 */
export const useSmoothBack = (nav, flight0, target) => {
  const fade = useSharedValue(1);
  const state = useRef('open'); // open | closing | gone
  useEffect(() => {
    if (flight0) beginFlight(flight0, target, false);
    return nav.addListener('beforeRemove', e => {
      if (state.current === 'gone') return;
      const type = e.data && e.data.action && e.data.action.type;
      if (type !== 'POP' && type !== 'GO_BACK') {
        if (flight0) beginFlight(flight0, target, true);
        return;
      }
      // opened without a flying photo (a link inside a page, search, wishlist): the stack's own fade closes it. The page content is never
      // faded by hand: it sits on an opaque dark page, so fading it to 0 only showed a black screen before Home appeared.
      if (!flight0) return;
      e.preventDefault();
      if (state.current === 'closing') return; // a second tap while it is going back
      state.current = 'closing';
      const action = e.data.action;
      beginFlight(flight0, target, true);
      setTimeout(() => {
        state.current = 'gone';
        nav.dispatch(action);
      }, FLIGHT_BACK_MS * POP_AT);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nav, flight0]);
  return useAnimatedStyle(() => ({ opacity: fade.value }));
};
