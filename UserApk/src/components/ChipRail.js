import React, { useCallback, useEffect, useRef } from 'react';
import { ScrollView, View } from 'react-native';
import { DeferredTheme } from '../theme';

const hinted = new Set(); // rails that already showed the "there is more" scroll this session

/**
 * A sideways row of filter chips (categories, order status ...) that helps the customer find the rest:
 *  - when the row is wider than the screen it scrolls itself a little to the right and back once (a hint that there is more), and stops
 *    the moment a finger touches it;
 *  - `eager` (a number): only that many chips follow a light/dark switch in the first pass; the rest, mostly off screen on a long rail, follow a
 *    frame later (DeferredTheme). Leave it out and every chip follows at once.
 *  - when a chip is chosen (`activeKey` = that chip's key) the row glides so the chosen chip sits in the middle, which also shows its
 *    neighbours on both sides.
 * Children are the chips, each with its own `key`. `hintKey` names the rail (the hint plays once per app run per name).
 */
export default function ChipRail({ children, activeKey, hintKey, hint = true, eager, style, contentContainerStyle, ...rest }) {
  const ref = useRef(null);
  const box = useRef({ w: 0, content: 0 });
  const spots = useRef({}); // key -> { x, w }
  const x = useRef(0);
  const touched = useRef(false);

  const timers = useRef([]);
  const stop = useCallback(() => {
    timers.current.forEach(clearTimeout);
    timers.current = [];
  }, []);
  // the phone's own scroll animation (native, so it stays smooth even while the JS thread is busy)
  const glide = useCallback((to, ms = 0) => {
    stop();
    ref.current?.scrollTo({ x: to, animated: true });
    x.current = to;
    return ms;
  }, [stop]);

  // the hint: out and back, once
  const maybeHint = useCallback(() => {
    const max = box.current.content - box.current.w;
    if (!hint || max < 24 || (hintKey && hinted.has(hintKey)) || touched.current) return;
    if (hintKey) hinted.add(hintKey);
    const out = Math.min(max, 220);
    timers.current.push(
      setTimeout(() => {
        if (touched.current) return;
        ref.current?.scrollTo({ x: out, animated: true });
        timers.current.push(setTimeout(() => !touched.current && ref.current?.scrollTo({ x: 0, animated: true }), 1100));
      }, 800),
    );
  }, [hint, hintKey]);

  // a chosen chip glides to the middle
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const sp = spots.current[String(activeKey)];
    if (!sp || !box.current.w) return;
    const max = Math.max(0, box.current.content - box.current.w);
    const to = Math.max(0, Math.min(max, sp.x + sp.w / 2 - box.current.w / 2));
    touched.current = true; // a choice cancels any hint still running
    glide(to);
  }, [activeKey, glide]);

  useEffect(() => stop, [stop]);

  const items = React.Children.toArray(children).map(c => {
    const k = String(c.key).replace(/^.*\$/, '');
    return (
      <View
        key={c.key}
        onLayout={e => {
          spots.current[k] = { x: e.nativeEvent.layout.x, w: e.nativeEvent.layout.width };
        }}
      >
        {c}
      </View>
    );
  });

  return (
    <ScrollView
      ref={ref}
      horizontal
      showsHorizontalScrollIndicator={false}
      style={style}
      contentContainerStyle={contentContainerStyle}
      scrollEventThrottle={16}
      onScroll={e => {
        x.current = e.nativeEvent.contentOffset.x;
      }}
      onScrollBeginDrag={() => {
        touched.current = true;
        stop();
      }}
      onLayout={e => {
        box.current.w = e.nativeEvent.layout.width;
      }}
      onContentSizeChange={w => {
        box.current.content = w;
        maybeHint();
      }}
      {...rest}
    >
      {eager != null && items.length > eager ? (
        <>
          {items.slice(0, eager)}
          <DeferredTheme active={false} lag={16}>
            {items.slice(eager)}
          </DeferredTheme>
        </>
      ) : (
        items
      )}
    </ScrollView>
  );
}
