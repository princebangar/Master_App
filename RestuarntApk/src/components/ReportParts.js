import React, { useMemo } from 'react';
import { View, StyleSheet, TouchableOpacity } from 'react-native';
import AppText from './AppText';
import { ArrowUpRight, ArrowDownRight, AlertCircle } from 'lucide-react-native';
import { radius, useTheme } from '../theme';
import { Skeleton } from './Skeleton';
import { fs, fw } from '../theme/typography';

export const rupee = n => `₹${Math.round(Number(n) || 0).toLocaleString('en-IN')}`;
export const num = n => (Number(n) || 0).toLocaleString('en-IN');

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const barLabel = (date, granularity, count) => {
  const m = /^(\d{4})-(\d{2})(?:-(\d{2}))?$/.exec(date || '');
  if (!m) return '';
  if (granularity === 'month') return MONTHS[Number(m[2]) - 1] || '';
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return count <= 7 ? WEEKDAYS[d.getDay()] : String(Number(m[3]));
};

/** Percent change vs the previous period. null means there was nothing before: show "--". */
export function ChangeBadge({ value }) {
  const { colors } = useTheme();
  if (value == null || !Number.isFinite(Number(value))) {
    return <AppText style={{ color: colors.textMuted, fontSize: fs.label, marginTop: 4 }}>-- vs previous</AppText>;
  }
  const up = Number(value) >= 0;
  const Icon = up ? ArrowUpRight : ArrowDownRight;
  const color = up ? colors.success : colors.danger;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3, marginTop: 4 }}>
      <Icon color={color} size={13} />
      <AppText style={{ color, fontSize: fs.label, fontWeight: fw.semibold }}>
        {Math.abs(Number(value)).toFixed(1)}% <AppText style={{ color: colors.textMuted, fontWeight: fw.medium }}>vs previous</AppText>
      </AppText>
    </View>
  );
}

/** Simple View bars scaled to the largest value; handles all zeros. */
export function BarChart({ series = [], valueKey = 'sales', granularity = 'day', format = rupee }) {
  const { colors } = useTheme();
  const s = useMemo(() => createStyles(colors), [colors]);
  const max = Math.max(0, ...series.map(p => Number(p[valueKey]) || 0));
  // Long series: label only every few bars so text does not collide.
  const step = series.length > 31 ? 5 : series.length > 14 ? 2 : 1;
  return (
    <View>
      <View style={s.bars}>
        {series.map((p, i) => {
          const v = Number(p[valueKey]) || 0;
          const h = max > 0 ? Math.max(v > 0 ? 4 : 0, (v / max) * 100) : 0;
          return (
            <View key={p.date || i} style={s.col} accessible accessibilityLabel={`${p.date}: ${format(v)}`}>
              <View style={s.track}>
                <View style={[s.fill, { height: `${h}%`, backgroundColor: colors.primary }]} />
              </View>
            </View>
          );
        })}
      </View>
      <View style={s.labels}>
        {series.map((p, i) => (
          <View key={p.date || i} style={s.labelCol}>
            <AppText style={s.label} numberOfLines={1}>{i % step === 0 ? barLabel(p.date, granularity, series.length) : ''}</AppText>
          </View>
        ))}
      </View>
      {max === 0 ? (
        <AppText style={s.zero}>No activity in this period.</AppText>
      ) : (
        <AppText style={s.zero}>Highest: {format(max)}</AppText>
      )}
    </View>
  );
}

/** One labelled row with a percent bar. */
export function PercentRow({ title, sub, percent, right, color }) {
  const { colors } = useTheme();
  const s = useMemo(() => createStyles(colors), [colors]);
  const p = Math.max(0, Math.min(100, Number(percent) || 0));
  return (
    <View style={s.prow}>
      <View style={s.prowTop}>
        <AppText style={s.ptitle} numberOfLines={1}>{title}</AppText>
        <AppText style={s.pright}>{right}</AppText>
      </View>
      <View style={s.ptrack}>
        <View style={[s.pfill, { width: `${p}%`, backgroundColor: color || colors.primary }]} />
      </View>
      {!!sub && <AppText style={s.psub}>{sub}</AppText>}
    </View>
  );
}

export function ReportSkeleton() {
  return (
    <View accessibilityLabel="Loading report" style={{ gap: 10 }}>
      <View style={{ flexDirection: 'row', gap: 10 }}>
        <Skeleton height={86} radius={radius.md} style={{ flex: 1 }} />
        <Skeleton height={86} radius={radius.md} style={{ flex: 1 }} />
      </View>
      <View style={{ flexDirection: 'row', gap: 10 }}>
        <Skeleton height={86} radius={radius.md} style={{ flex: 1 }} />
        <Skeleton height={86} radius={radius.md} style={{ flex: 1 }} />
      </View>
      <Skeleton height={180} radius={radius.md} />
      <Skeleton height={140} radius={radius.md} />
    </View>
  );
}

export function ErrorBox({ message, onRetry }) {
  const { colors } = useTheme();
  const s = useMemo(() => createStyles(colors), [colors]);
  return (
    <View style={s.box}>
      <AlertCircle color={colors.danger} size={28} />
      <AppText style={s.boxTitle}>Could not load the report.</AppText>
      <AppText style={s.boxSub}>{message}</AppText>
      <TouchableOpacity style={s.retry} onPress={onRetry} accessibilityRole="button" accessibilityLabel="Try again">
        <AppText style={s.retryText}>Try again</AppText>
      </TouchableOpacity>
    </View>
  );
}

export function EmptyBox({ text = 'No delivered orders in this period.' }) {
  const { colors } = useTheme();
  const s = useMemo(() => createStyles(colors), [colors]);
  return (
    <View style={s.box}>
      <AppText style={s.boxTitle}>{text}</AppText>
      <AppText style={s.boxSub}>Try a longer period or another outlet.</AppText>
    </View>
  );
}

const createStyles = colors =>
  StyleSheet.create({
    bars: { flexDirection: 'row', alignItems: 'flex-end', height: 130, gap: 3 },
    labels: { flexDirection: 'row', gap: 3, marginTop: 6 },
    col: { flex: 1, alignItems: 'center', height: '100%' },
    labelCol: { flex: 1, alignItems: 'center' },
    track: { width: '70%', maxWidth: 28, height: '100%', justifyContent: 'flex-end', backgroundColor: colors.cardBg, borderRadius: 4, overflow: 'hidden' },
    fill: { width: '100%', borderRadius: 4 },
    label: { color: colors.textMuted, fontSize: fs.meta, textAlign: 'center' },
    zero: { color: colors.textMuted, fontSize: fs.label, marginTop: 8, textAlign: 'center' },
    prow: { paddingVertical: 8 },
    prowTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
    ptitle: { color: colors.text, fontSize: fs.secondary, fontWeight: fw.semibold, flex: 1, marginRight: 8 },
    pright: { color: colors.text, fontSize: fs.secondary, fontWeight: fw.semibold },
    ptrack: { height: 6, borderRadius: 3, backgroundColor: colors.cardBg, marginTop: 6, overflow: 'hidden' },
    pfill: { height: '100%', borderRadius: 3 },
    psub: { color: colors.textSecondary, fontSize: fs.label, marginTop: 4 },
    box: { alignItems: 'center', padding: 24, backgroundColor: colors.surface, borderRadius: radius.md, borderWidth: 1, borderColor: colors.cardBorder, gap: 6 },
    boxTitle: { color: colors.text, fontSize: fs.body, fontWeight: fw.semibold, textAlign: 'center' },
    boxSub: { color: colors.textSecondary, fontSize: fs.label, textAlign: 'center' },
    retry: { minHeight: 44, paddingHorizontal: 24, marginTop: 8, borderRadius: radius.md, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
    retryText: { color: '#fff', fontSize: fs.body, fontWeight: fw.semibold },
  });
