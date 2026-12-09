import React from 'react';
import { ScrollView, View } from 'react-native';
import { radius, space, useTheme } from '../theme';
import AppText from './AppText';
import Pressable from './Pressable';

/**
 * A row of filter chips / tabs. options: [{ key, label, count? , color? }]. `scrollable` for many options (History filters).
 * Equal-width when it fits (`scrollable={false}`), otherwise a horizontal scroller.
 */
export default function Segmented({ options, value, onChange, scrollable = false, style }) {
  const { colors } = useTheme();
  const chips = options.map(o => {
    const on = o.key === value;
    return (
      <Pressable
        key={o.key}
        accessibilityState={{ selected: on }}
        onPress={() => onChange(o.key)}
        style={{ flex: scrollable ? undefined : 1, minHeight: 40, paddingHorizontal: scrollable ? space.lg : space.xs, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center', marginRight: scrollable ? space.sm : 0, backgroundColor: on ? (o.color || colors.primary) : colors.cardBg, borderWidth: 1, borderColor: on ? (o.color || colors.primary) : colors.border }}
      >
        <AppText variant="smallStrong" numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.85} color={on ? colors.white : colors.textSecondary}>{o.label}{o.count != null ? `  ${o.count}` : ''}</AppText>
      </Pressable>
    );
  });
  if (scrollable) return <ScrollView horizontal showsHorizontalScrollIndicator={false} style={style} contentContainerStyle={{ paddingRight: space.lg }}>{chips}</ScrollView>;
  return <View style={[{ flexDirection: 'row', gap: space.sm }, style]}>{chips}</View>;
}
