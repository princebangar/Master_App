import React, { useEffect, useMemo, useState } from 'react';
import { StyleSheet, TouchableOpacity, View } from 'react-native';
import AppText from './AppText';
import { radius, useTheme } from '../theme';
import { fetchMenuOutlets } from '../api/restaurant';
import { fs, fw } from '../theme/typography';

/**
 * "Also add it to": the owner's other approved outlets as chips, plus All outlets. Each outlet gets its own copy, and the admin approves each on
 * its own. Renders nothing when the owner has no other approved outlet. `value` is [] (this outlet only), 'all', or a list of outlet ids.
 */
export default function OutletTargets({ value, onChange, active }) {
  const { colors } = useTheme();
  const s = useMemo(() => createStyles(colors), [colors]);
  const [outlets, setOutlets] = useState([]);

  useEffect(() => {
    if (!active) return undefined;
    let live = true;
    fetchMenuOutlets().then(d => { if (live) setOutlets(d?.outlets || []); }).catch(() => { if (live) setOutlets([]); });
    return () => { live = false; };
  }, [active]);

  if (!outlets.length) return null;
  const all = value === 'all';
  const picked = Array.isArray(value) ? value : [];
  const toggle = id => onChange(picked.includes(id) ? picked.filter(x => x !== id) : [...picked, id]);
  const chip = (label, on, onPress, key) => (
    <TouchableOpacity key={key} style={[s.chip, on && s.chipOn]} onPress={onPress} activeOpacity={0.8} accessibilityRole="checkbox" accessibilityState={{ checked: on }}>
      <AppText style={[s.chipText, on && s.chipTextOn]} numberOfLines={1}>{label}</AppText>
    </TouchableOpacity>
  );

  return (
    <View>
      <AppText style={s.label}>Also add to other outlets</AppText>
      <View style={s.row}>
        {chip('All outlets', all, () => onChange(all ? [] : 'all'), 'all')}
        {outlets.map(o => chip(o.outletName || o.name, all || picked.includes(o.id), () => (all ? onChange(outlets.map(x => x.id).filter(x => x !== o.id)) : toggle(o.id)), o.id))}
      </View>
      <AppText style={s.hint}>Each outlet gets its own copy, and the admin approves each one.</AppText>
    </View>
  );
}

const createStyles = colors =>
  StyleSheet.create({
    label: { color: colors.textSecondary, fontSize: fs.secondary, fontWeight: fw.semibold, marginTop: 16, marginBottom: 8 },
    row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    chip: { minHeight: 40, justifyContent: 'center', paddingHorizontal: 14, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.cardBorder, backgroundColor: colors.cardBg },
    chipOn: { borderColor: colors.primary, backgroundColor: colors.primaryLight },
    chipText: { color: colors.text, fontSize: fs.body, fontWeight: fw.semibold, maxWidth: 180 },
    chipTextOn: { color: colors.primary, fontWeight: fw.bold },
    hint: { color: colors.textMuted, fontSize: fs.label, marginTop: 6 },
  });
