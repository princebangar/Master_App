import React from 'react';
import AnimatedChip from './AnimatedChip';
import ChipRail from './ChipRail';
import { StyleSheet, Text } from 'react-native';
import { Star, Zap, Leaf, Tag, Clock, Navigation, X } from 'lucide-react-native';
import { radius, useTheme, useThemedStyles, useVertical } from '../theme';
import Press from './Pressable';

/** The chips above the restaurant list. Each one is on/off; they combine (all that are on must hold). */
export const RESTAURANT_FILTERS = [
  { key: 'rating', label: 'Rating 4.0+', icon: Star },
  { key: 'fast', label: 'Fast delivery', icon: Zap },
  { key: 'veg', label: 'Pure veg', icon: Leaf },
  { key: 'offer', label: 'Offers', icon: Tag },
  { key: 'open', label: 'Open now', icon: Clock },
  { key: 'near', label: 'Nearest', icon: Navigation },
];

/** The first number of a delivery time: "30-40 mins" -> 30, "25 mins" -> 25; NaN when there is none. */
export const minutesOf = time => {
  const m = /(\d+)/.exec(String(time || ''));
  return m ? Number(m[1]) : NaN;
};

/** Applies the chosen chips (a Set of keys) to a list of stores. "Nearest" sorts by distance; the others narrow the list. */
export function applyRestaurantFilters(list, on) {
  if (!on || on.size === 0) return list;
  const out = list.filter(
    r =>
      (!on.has('rating') || Number(r.rating) >= 4) &&
      (!on.has('fast') || minutesOf(r.time) <= 30) &&
      (!on.has('veg') || r.veg) &&
      (!on.has('offer') || !!r.offer) &&
      (!on.has('open') || r.open),
  );
  return on.has('near')
    ? [...out].sort((a, b) => (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity))
    : out;
}

export default function RestaurantFilters({ active, onToggle, onClear }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const v = useVertical('food');
  return (
    <ChipRail hintKey="restaurant-filters" style={{ marginHorizontal: -16 }} contentContainerStyle={s.row} keyboardShouldPersistTaps="handled">
      {active.size > 0 ? (
        <Press onPress={onClear} accessibilityRole="button" accessibilityLabel="Clear restaurant filters" style={[s.chip, { borderColor: colors.border }]}>
          <X size={14} color={colors.text} />
          <Text style={[s.text, { color: colors.text }]}>Clear</Text>
        </Press>
      ) : null}
      {RESTAURANT_FILTERS.map(f => {
        const on = active.has(f.key);
        const Icon = f.icon;
        return (
          <AnimatedChip
            key={f.key}
            on={on}
            onPress={() => onToggle(f.key)}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: on }}
            accessibilityLabel={f.label}
            style={s.chip}
            idleBg={colors.surface}
            idleBorder={colors.border}
            onBg={v.color}
            onBorder={v.color}
          >
            <Icon size={14} color={on ? v.onColor : colors.textSecondary} />
            <Text style={[s.text, { color: on ? v.onColor : colors.text }]}>{f.label}</Text>
          </AnimatedChip>
        );
      })}
    </ChipRail>
  );
}

const makeStyles = colors =>
  StyleSheet.create({
    row: { gap: 8, paddingBottom: 8, paddingHorizontal: 16 },
    chip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      height: 36,
      paddingHorizontal: 12,
      borderRadius: radius.pill,
      borderWidth: 1,
    },
    text: { fontSize: 13, fontWeight: '600' },
  });
