import React, { useMemo } from 'react';
import ChipRail from './ChipRail';
import { View, Text, StyleSheet } from 'react-native';
import Animated, { FadeInDown } from 'react-native-reanimated';
import { Trash2 } from 'lucide-react-native';
import { radius, shadow, useTheme, useThemedStyles } from '../theme';
import Press from './Pressable';
import { Skeleton } from './Kit';

const DAY = 86400000;
const startOfDay = d => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** Which day a notice belongs under: Today, Yesterday, or the date. */
export function dayLabel(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Earlier';
  const diff = Math.round((startOfDay(new Date()) - startOfDay(d)) / DAY);
  if (diff <= 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
}

export function groupByDay(list) {
  const out = [];
  list.forEach(n => {
    const key = dayLabel(n.at);
    const g = out[out.length - 1];
    if (g && g.key === key) g.items.push(n);
    else out.push({ key, items: [n] });
  });
  return out;
}

/** The top strip: how many are new, and a Clear all pill. */
export function InboxSummary({ total, unread, onClear }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  return (
    <View style={s.summary}>
      <View style={{ flex: 1 }}>
        <Text style={s.summaryTitle}>{unread > 0 ? `${unread} new` : 'All caught up'}</Text>
        <Text style={s.summarySub}>{total} {total === 1 ? 'notification' : 'notifications'}</Text>
      </View>
      <Press onPress={onClear} accessibilityRole="button" accessibilityLabel="Clear all notifications" style={s.clear}>
        <Trash2 size={15} color={colors.danger} />
        <Text style={s.clearText}>Clear all</Text>
      </Press>
    </View>
  );
}

/** Filter chips (All, Orders, Offers, Wallet), only the kinds that exist. */
export function FilterChips({ options, value, onChange }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  return (
    <ChipRail activeKey={value} hintKey="notif-chips" contentContainerStyle={s.chips}>
      {options.map(o => {
        const on = value === o.key;
        return (
          <Press
            key={o.key}
            onPress={() => onChange(o.key)}
            accessibilityRole="button"
            accessibilityState={{ selected: on }}
            style={[s.chip, on && s.chipOn]}
          >
            <Text style={[s.chipText, on && { color: colors.onPrimary }]}>{o.label}</Text>
            <Text style={[s.chipCount, on && { color: colors.onPrimary }]}>{o.count}</Text>
          </Press>
        );
      })}
    </ChipRail>
  );
}

/** One notice: icon tile, title, body, time. New ones have a tinted card and a dot. */
export function NoticeCard({ n, kind, label, index = 0, onPress }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const { Icon, bg, fg } = kind;
  const fresh = !n.read;
  const card = (
    <View
      accessible
      accessibilityLabel={`${fresh ? 'New. ' : ''}${n.title}. ${n.body || ''}`}
      style={[s.card, fresh && { backgroundColor: colors.primaryLight, borderColor: colors.primary + '33' }]}
    >
      <View style={[s.tile, { backgroundColor: bg }]}>
        <Icon size={20} color={fg} />
      </View>
      <View style={s.body}>
        <View style={s.titleRow}>
          <Text style={s.title} numberOfLines={2}>{n.title}</Text>
          {fresh ? <View style={[s.dot, { backgroundColor: colors.primary }]} /> : null}
        </View>
        {!!n.body && <Text style={s.text}>{n.body}</Text>}
        <View style={s.meta}>
          <View style={[s.tag, { backgroundColor: bg }]}>
            <Text style={[s.tagText, { color: fg }]}>{label}</Text>
          </View>
          <Text style={s.time}>{n.when}</Text>
        </View>
      </View>
    </View>
  );
  const body = onPress ? (
    <Press feel onPress={onPress} accessibilityRole="button" accessibilityLabel={`Open: ${n.title}`}>
      {card}
    </Press>
  ) : card;
  if (index >= 6) return body;
  return <Animated.View entering={FadeInDown.delay(index * 40).duration(300)}>{body}</Animated.View>;
}

/** The loading shape of the inbox: the same summary strip, chips, day title and cards as the loaded screen (same styles, so nothing jumps). */
// whether the loaded inbox showed its filter chips last time (they only show with 3+ kinds of notices): the skeleton copies that, so the
// cards do not jump when it is replaced. Kept for the session; the first load assumes no chips.
let lastHadChips = false;
export const rememberInboxChips = on => {
  lastHadChips = !!on;
};

export function InboxSkeleton() {
  const s = useThemedStyles(makeStyles);
  return (
    <View accessibilityRole="progressbar" accessibilityLabel="Loading notifications">
      <View style={s.summary}>
        {/* the same line boxes as the loaded title (22 pt text ~ 29) and sub line (13 pt ~ 17), so the cards start at the same height */}
        <View style={{ flex: 1 }}>
          <View style={{ height: 29, justifyContent: 'center' }}>
            <Skeleton width={90} height={22} rounded={radius.sm} />
          </View>
          <View style={{ height: 17, marginTop: 2, justifyContent: 'center' }}>
            <Skeleton width={120} height={13} rounded={radius.sm} />
          </View>
        </View>
        <Skeleton width={96} height={44} rounded={radius.pill} />
      </View>
      {lastHadChips ? (
        <View style={[s.chips, { flexDirection: 'row' }]}>
          {[64, 84, 88].map((w, i) => (
            <Skeleton key={i} width={w} height={44} rounded={radius.pill} />
          ))}
        </View>
      ) : null}
      <View style={s.groupTitle}>
        <Skeleton width={56} height={13} rounded={radius.sm} />
      </View>
      {[0, 1, 2, 3].map(i => (
        <View key={i} style={s.card}>
          <Skeleton width={46} height={46} rounded={16} />
          <View style={s.body}>
            <Skeleton width="70%" height={15} rounded={radius.sm} />
            <Skeleton height={13} rounded={radius.sm} style={{ marginTop: 8 }} />
            <View style={s.meta}>
              <Skeleton width={56} height={20} rounded={radius.pill} />
              <Skeleton width={48} height={12} rounded={radius.sm} />
            </View>
          </View>
        </View>
      ))}
    </View>
  );
}

export function DayTitle({ text }) {
  const s = useThemedStyles(makeStyles);
  return <Text style={s.groupTitle} accessibilityRole="header">{text}</Text>;
}

export function useFilterOptions(list, labels) {
  return useMemo(() => {
    const counts = {};
    list.forEach(n => {
      const k = labels[n.kind] ? n.kind : 'order';
      counts[k] = (counts[k] || 0) + 1;
    });
    const opts = [{ key: 'all', label: 'All', count: list.length }];
    Object.keys(labels).forEach(k => {
      if (counts[k]) opts.push({ key: k, label: labels[k], count: counts[k] });
    });
    return opts;
  }, [list, labels]);
}

const makeStyles = colors =>
  StyleSheet.create({
    summary: { flexDirection: 'row', alignItems: 'center', marginBottom: 12 },
    summaryTitle: { fontSize: 22, fontWeight: '800', color: colors.text, letterSpacing: -0.4 },
    summarySub: { fontSize: 13, color: colors.muted, marginTop: 2 },
    clear: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, paddingHorizontal: 14, borderRadius: radius.pill, backgroundColor: colors.dangerLight },
    clearText: { fontSize: 13, fontWeight: '600', color: colors.danger },
    chips: { gap: 8, paddingBottom: 4 },
    chip: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, paddingHorizontal: 16, borderRadius: radius.pill, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border },
    chipOn: { backgroundColor: colors.primary, borderColor: colors.primary },
    chipText: { fontSize: 14, fontWeight: '600', color: colors.text },
    chipCount: { fontSize: 12, fontWeight: '700', color: colors.muted },
    groupTitle: { fontSize: 13, fontWeight: '600', color: colors.muted, marginTop: 20, marginBottom: 2, marginLeft: 4, letterSpacing: 0.3 },
    card: { flexDirection: 'row', backgroundColor: colors.surface, borderRadius: radius.lg, padding: 14, marginTop: 10, borderWidth: 1, borderColor: colors.borderLight, ...shadow },
    tile: { width: 46, height: 46, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
    body: { flex: 1, marginLeft: 12 },
    titleRow: { flexDirection: 'row', alignItems: 'flex-start' },
    title: { flex: 1, fontSize: 15, fontWeight: '700', color: colors.text },
    dot: { width: 8, height: 8, borderRadius: 4, marginTop: 6, marginLeft: 8 },
    text: { fontSize: 13, lineHeight: 19, color: colors.muted, marginTop: 3 },
    meta: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 10 },
    tag: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: radius.pill },
    tagText: { fontSize: 11, fontWeight: '700' },
    time: { fontSize: 12, color: colors.muted },
  });
