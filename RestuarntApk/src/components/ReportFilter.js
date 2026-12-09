import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View, StyleSheet, ScrollView, TouchableOpacity } from 'react-native';
import AppText from './AppText';
import { radius, useTheme } from '../theme';
import { Field } from '../screens/auth/ui';
import { fetchReport } from '../api/restaurant';
import { fs, fw } from '../theme/typography';

const PERIODS = [
  { key: 'today', label: 'Today' },
  { key: 'week', label: '7 days' },
  { key: 'month', label: 'Month' },
  { key: 'year', label: 'Year' },
  { key: 'custom', label: 'Custom' },
];

// "12112025" -> "12/11/2025" while typing
const maskDate = raw => {
  const d = String(raw || '').replace(/\D/g, '').slice(0, 8);
  if (d.length <= 2) return d;
  if (d.length <= 4) return `${d.slice(0, 2)}/${d.slice(2)}`;
  return `${d.slice(0, 2)}/${d.slice(2, 4)}/${d.slice(4)}`;
};

// DD/MM/YYYY -> Date (local midnight) or null when not a real calendar date
const parseDate = txt => {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(txt || '');
  if (!m) return null;
  const dd = Number(m[1]);
  const mm = Number(m[2]);
  const yyyy = Number(m[3]);
  const dt = new Date(yyyy, mm - 1, dd);
  if (dt.getFullYear() !== yyyy || dt.getMonth() !== mm - 1 || dt.getDate() !== dd || yyyy < 2000) return null;
  return dt;
};

const iso = dt => `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
const fromIso = s => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || '');
  return m ? `${m[3]}/${m[2]}/${m[1]}` : '';
};

/** Returns an error message, or null when the range can be applied. */
const validateRange = (fromTxt, toTxt) => {
  const a = parseDate(fromTxt);
  const b = parseDate(toTxt);
  if (!a) return 'Enter a valid From date (DD/MM/YYYY).';
  if (!b) return 'Enter a valid To date (DD/MM/YYYY).';
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  if (a > today || b > today) return 'Dates cannot be in the future.';
  if (a > b) return 'From date must be on or before To date.';
  const days = Math.round((b - a) / 86400000) + 1;
  if (days > 366) return 'Pick at most 366 days.';
  return null;
};

/** Loads the report for the current filter. Stale answers are ignored. */
export function useReport(initial = { range: 'week', outlet: 'all' }) {
  const [filter, setFilter] = useState(initial);
  const [data, setData] = useState(null);
  const [status, setStatus] = useState('loading');
  const [error, setError] = useState('');
  const counter = useRef(0);

  const load = useCallback(f => {
    const id = ++counter.current;
    setStatus('loading');
    setError('');
    fetchReport({ range: f.range, from: f.from, to: f.to, outlet: f.outlet || 'all' })
      .then(res => {
        if (id !== counter.current) return;
        setData(res);
        setStatus('ready');
      })
      .catch(e => {
        if (id !== counter.current) return;
        setError(e?.message || 'Could not load the report.');
        setStatus('error');
      });
  }, []);

  useEffect(() => {
    // Custom needs both dates; wait until they are applied.
    if (filter.range === 'custom' && !(filter.from && filter.to)) return;
    load(filter);
  }, [filter, load]);

  useEffect(() => () => { counter.current += 1; }, []);

  const reload = useCallback(() => load(filter), [filter, load]);
  return { filter, setFilter, data, status, error, reload };
}

function Pill({ label, on, onPress, styles }) {
  return (
    <TouchableOpacity
      style={[styles.chip, on && styles.chipOn]}
      onPress={onPress}
      activeOpacity={0.8}
      accessibilityRole="button"
      accessibilityState={{ selected: on }}
      accessibilityLabel={label}
    >
      <AppText style={[styles.chipText, on && styles.chipTextOn]} numberOfLines={1}>{label}</AppText>
    </TouchableOpacity>
  );
}

export default function ReportFilter({ value, onChange, outlets = [] }) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const [fromTxt, setFromTxt] = useState(fromIso(value.from));
  const [toTxt, setToTxt] = useState(fromIso(value.to));
  const [err, setErr] = useState('');

  const pickRange = key => {
    setErr('');
    if (key === 'custom') {
      onChange({ ...value, range: 'custom' });
      return;
    }
    onChange({ range: key, outlet: value.outlet || 'all' });
  };

  const apply = () => {
    const problem = validateRange(fromTxt, toTxt);
    setErr(problem || '');
    if (problem) return;
    onChange({ range: 'custom', from: iso(parseDate(fromTxt)), to: iso(parseDate(toTxt)), outlet: value.outlet || 'all' });
  };

  return (
    <View style={styles.wrap}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.row}>
        {PERIODS.map(p => (
          <Pill key={p.key} styles={styles} label={p.label} on={value.range === p.key} onPress={() => pickRange(p.key)} />
        ))}
      </ScrollView>

      {value.range === 'custom' && (
        <View style={styles.customBox}>
          <View style={styles.dateRow}>
            <View style={styles.dateCol}>
              <Field
                label="From"
                value={fromTxt}
                onChangeText={t => setFromTxt(maskDate(t))}
                placeholder="DD/MM/YYYY"
                keyboardType="number-pad"
                maxLength={10}
                accessibilityLabel="From date"
              />
            </View>
            <View style={styles.dateCol}>
              <Field
                label="To"
                value={toTxt}
                onChangeText={t => setToTxt(maskDate(t))}
                placeholder="DD/MM/YYYY"
                keyboardType="number-pad"
                maxLength={10}
                accessibilityLabel="To date"
              />
            </View>
          </View>
          {!!err && <AppText style={styles.err}>{err}</AppText>}
          <TouchableOpacity style={styles.apply} onPress={apply} activeOpacity={0.85} accessibilityRole="button" accessibilityLabel="Apply custom dates">
            <AppText style={styles.applyText}>Apply</AppText>
          </TouchableOpacity>
        </View>
      )}

      {outlets.length > 1 && (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.row}>
          <Pill styles={styles} label="All outlets" on={(value.outlet || 'all') === 'all'} onPress={() => onChange({ ...value, outlet: 'all' })} />
          {outlets.map(o => (
            <Pill key={o.id} styles={styles} label={o.name} on={value.outlet === o.id} onPress={() => onChange({ ...value, outlet: o.id })} />
          ))}
        </ScrollView>
      )}
    </View>
  );
}

const createStyles = colors =>
  StyleSheet.create({
    wrap: { marginBottom: 8 },
    row: { flexDirection: 'row', alignItems: 'center', paddingBottom: 8, gap: 8 },
    chip: {
      minHeight: 44,
      paddingHorizontal: 16,
      justifyContent: 'center',
      borderRadius: radius.pill,
      borderWidth: 1,
      borderColor: colors.cardBorder,
      backgroundColor: colors.cardBg,
    },
    chipOn: { backgroundColor: colors.primary, borderColor: colors.primary },
    chipText: { color: colors.text, fontSize: fs.secondary, fontWeight: fw.semibold },
    chipTextOn: { color: '#fff' },
    customBox: {
      backgroundColor: colors.surface,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: colors.cardBorder,
      padding: 12,
      marginBottom: 10,
    },
    dateRow: { flexDirection: 'row', gap: 10 },
    dateCol: { flex: 1 },
    err: { color: colors.danger, fontSize: fs.label, marginTop: 8 },
    apply: {
      minHeight: 44,
      marginTop: 10,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: radius.md,
      backgroundColor: colors.primary,
    },
    applyText: { color: '#fff', fontSize: fs.body, fontWeight: fw.semibold },
  });
