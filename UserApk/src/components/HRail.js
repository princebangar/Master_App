import React from 'react';
import { FlatList } from 'react-native';

/**
 * A sideways rail of cards that draws only the few on (or next to) the screen. A plain horizontal ScrollView draws every card at
 * once, and each card carries several SVG icons (~8 ms apiece on the main thread), so a 12-card rail froze the tab for ~half a second.
 * `render(item, index)` returns one card; items need an `id`.
 */
export default function HRail({ data, render, contentStyle }) {
  return (
    <FlatList
      horizontal
      data={data}
      renderItem={({ item, index }) => render(item, index)}
      keyExtractor={d => String(d.id)}
      showsHorizontalScrollIndicator={false}
      initialNumToRender={3}
      maxToRenderPerBatch={2}
      windowSize={3}
      updateCellsBatchingPeriod={50}
      nestedScrollEnabled
      style={{ marginHorizontal: -16 }}
      contentContainerStyle={[{ paddingHorizontal: 16 }, contentStyle]}
    />
  );
}
