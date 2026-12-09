import React, { useCallback, useEffect, useRef, useState } from 'react';
import { FlatList, View, StyleSheet } from 'react-native';
import { useTheme } from '../theme';
import NetImage from './NetImage';

/**
 * A dish or product with several photos: swipe sideways, a row of dots shows which one you are on. With one photo (or none) it is just
 * the photo, so it is a drop-in for NetImage wherever an item's picture is drawn. `images` is a list of urls (cover first).
 * `style` carries the size; the width is measured, so it works for a fixed card width and for a full-width hero alike.
 */
function ImageCarousel({ images, style, resizeMode = 'cover', dots = true, dotsBottom = 8 }) {
  const { colors } = useTheme();
  const list = Array.isArray(images) ? images.filter(Boolean) : [];
  const [w, setW] = useState(0);
  const [idx, setIdx] = useState(0);
  const ref = useRef(null);
  useEffect(() => {
    setIdx(0);
    if (ref.current && list.length > 1) ref.current.scrollToOffset?.({ offset: 0, animated: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list[0], list.length]);
  const flat = StyleSheet.flatten(style) || {};
  const h = flat.height;
  const onEnd = useCallback(
    e => {
      if (w > 0) setIdx(Math.round(e.nativeEvent.contentOffset.x / w));
    },
    [w],
  );
  if (list.length <= 1) return <NetImage uri={list[0]} style={style} resizeMode={resizeMode} />;
  return (
    <View style={[style, { overflow: 'hidden' }]} onLayout={e => setW(Math.round(e.nativeEvent.layout.width))}>
      {w > 0 ? (
        <FlatList
          ref={ref}
          data={list}
          keyExtractor={(u, i) => `${i}:${u}`}
          horizontal
          pagingEnabled
          nestedScrollEnabled
          showsHorizontalScrollIndicator={false}
          onMomentumScrollEnd={onEnd}
          getItemLayout={(_, i) => ({ length: w, offset: w * i, index: i })}
          initialNumToRender={1}
          windowSize={3}
          renderItem={({ item }) => <NetImage uri={item} style={{ width: w, height: h }} resizeMode={resizeMode} />}
          accessibilityLabel={`Photo ${idx + 1} of ${list.length}`}
        />
      ) : null}
      {dots ? (
        <View style={[s.dots, { bottom: dotsBottom }]} pointerEvents="none">
          {list.map((u, i) => (
            <View key={`${i}:${u}`} style={[s.dot, { backgroundColor: i === idx ? colors.primary : 'rgba(255,255,255,0.85)', width: i === idx ? 14 : 6 }]} />
          ))}
        </View>
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  dots: { position: 'absolute', left: 0, right: 0, bottom: 8, flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 4 },
  dot: { height: 6, borderRadius: 3 },
});

export default React.memo(ImageCarousel);
