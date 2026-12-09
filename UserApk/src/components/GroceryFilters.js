import React from 'react';
import AnimatedChip from './AnimatedChip';
import { StyleSheet, Text, View } from 'react-native';
import { TrendingDown, TrendingUp, Percent, Tag, Package, Leaf, X } from 'lucide-react-native';
import { radius, useTheme, useThemedStyles, useVertical } from '../theme';
import Press from './Pressable';
import ChipRail from './ChipRail';

/**
 * Sort & filter for a seller's products. `value` is
 * { sort: '' | 'low' | 'high' | 'disc', band: '' | key, minOff: 0 | 10 | 25 | 40 | 60, veg: bool, inStock: bool }.
 * The price used is what the customer pays (a product sold by sizes counts at its first size).
 */
export const PRICE_BANDS = [
  { key: 'u50', label: 'Under ₹50', test: p => p < 50 },
  { key: 'u100', label: '₹50 - ₹100', test: p => p >= 50 && p < 100 },
  { key: 'u250', label: '₹100 - ₹250', test: p => p >= 100 && p < 250 },
  { key: 'o250', label: 'Above ₹250', test: p => p >= 250 },
];
export const SORTS = [
  { key: '', label: 'Relevance' },
  { key: 'low', label: 'Price: low to high' },
  { key: 'high', label: 'Price: high to low' },
  { key: 'disc', label: 'Biggest discount' },
];
export const DISCOUNTS = [10, 25, 40, 60];
export const NO_FILTERS = { sort: '', band: '', minOff: 0, veg: false, inStock: false };
/** How many of the filters (sort counts as one) are switched on. */
export const filterCount = f => (f.sort ? 1 : 0) + (f.band ? 1 : 0) + (f.minOff ? 1 : 0) + (f.veg ? 1 : 0) + (f.inStock ? 1 : 0);
export const filtersOn = f => filterCount(f) > 0;

const priceOf = p => (p.variants?.length ? p.variants[0].price : p.price);
const offOf = p => (p.mrp > p.price ? ((p.mrp - p.price) / p.mrp) * 100 : 0);
const inStock = p => p.available !== false && !(p.stockQty !== null && p.stockQty !== undefined && p.stockQty <= 0);

/** Applies the chosen filters and sort to a list of products. */
export function applyGroceryFilters(list, f) {
  let out = list;
  if (f.band) {
    const b = PRICE_BANDS.find(x => x.key === f.band);
    if (b) out = out.filter(p => b.test(priceOf(p)));
  }
  if (f.minOff) out = out.filter(p => offOf(p) >= f.minOff);
  if (f.veg) out = out.filter(p => p.veg);
  if (f.inStock) out = out.filter(inStock);
  if (f.sort === 'low') out = [...out].sort((a, b) => priceOf(a) - priceOf(b));
  else if (f.sort === 'high') out = [...out].sort((a, b) => priceOf(b) - priceOf(a));
  else if (f.sort === 'disc') out = [...out].sort((a, b) => offOf(b) - offOf(a));
  return out;
}

// the chips, in one row like the Food filters. sort / band / minOff are "one of" groups (tap the lit one again to switch it off); veg and
// inStock are plain on/off.
const CHIPS = [
  { key: 'sort:low', group: 'sort', val: 'low', label: 'Price: low to high', icon: TrendingDown },
  { key: 'sort:high', group: 'sort', val: 'high', label: 'Price: high to low', icon: TrendingUp },
  { key: 'sort:disc', group: 'sort', val: 'disc', label: 'Biggest discount', icon: Percent },
  ...PRICE_BANDS.map(b => ({ key: `band:${b.key}`, group: 'band', val: b.key, label: b.label, icon: Tag })),
  ...DISCOUNTS.filter(d => d !== 60).map(d => ({ key: `off:${d}`, group: 'minOff', val: d, label: `${d}% off or more`, icon: Percent })),
  { key: 'inStock', group: 'inStock', val: true, label: 'In stock', icon: Package },
  { key: 'veg', group: 'veg', val: true, label: 'Veg only', icon: Leaf },
];

/**
 * The filters of a seller's products as one sideways row of chips (like the restaurant filters on Food), then the "N items" line.
 * `count` is how many products are listed now.
 */
export default function GroceryFilters({ value, onChange, count, service = 'grocery', lead = null, leadActiveKey, hintKey = 'grocery-filters' }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const v = useVertical(service);
  const isOn = c => (c.group === 'inStock' || c.group === 'veg' ? !!value[c.group] : value[c.group] === c.val);
  const toggle = c => onChange({ ...value, [c.group]: isOn(c) ? NO_FILTERS[c.group] : c.val });
  const n = filterCount(value);
  return (
    <View style={s.wrapper}>
      <ChipRail activeKey={leadActiveKey} hintKey={hintKey} style={s.rail} contentContainerStyle={s.row} keyboardShouldPersistTaps="handled">
        {lead}
        {lead && lead.length ? <View key="lead-divider" style={s.divider} /> : null}
        {n > 0 ? (
          <Press key="clear" onPress={() => onChange(NO_FILTERS)} accessibilityRole="button" accessibilityLabel="Clear filters" style={[s.chip, { borderColor: colors.border }]}>
            <X size={14} color={colors.text} />
            <Text style={[s.text, { color: colors.text }]}>Clear</Text>
          </Press>
        ) : null}
        {CHIPS.map(c => {
          const on = isOn(c);
          const Icon = c.icon;
          return (
            <AnimatedChip
              key={c.key}
              on={on}
              onPress={() => toggle(c)}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: on }}
              accessibilityLabel={c.label}
              style={s.chip}
              idleBg={colors.surface}
              idleBorder={colors.border}
              onBg={v.color}
              onBorder={v.color}
            >
              <Icon size={14} color={on ? v.onColor : colors.textSecondary} />
              <Text style={[s.text, { color: on ? v.onColor : colors.text }]}>{c.label}</Text>
            </AnimatedChip>
          );
        })}
      </ChipRail>
      {typeof count === 'number' ? <Text style={s.count}>{`${count} ${count === 1 ? 'item' : 'items'}`}</Text> : null}
    </View>
  );
}

const makeStyles = colors =>
  StyleSheet.create({
    wrapper: { marginBottom: 12 },
    rail: { marginHorizontal: -16 },
    row: { gap: 8, paddingBottom: 8, paddingHorizontal: 16 },
    chip: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 36, paddingHorizontal: 12, borderRadius: radius.pill, borderWidth: 1 },
    text: { fontSize: 13, fontWeight: '600' },
    divider: { width: 1, height: 24, alignSelf: 'center', backgroundColor: colors.border },
    count: { fontSize: 13, color: colors.textSecondary, marginTop: 2 },
  });
