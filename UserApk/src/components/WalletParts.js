import React, { useMemo } from 'react';
import { View, Text, StyleSheet, TextInput } from 'react-native';
import Animated, { FadeInDown } from 'react-native-reanimated';
import LinearGradient from 'react-native-linear-gradient';
import { Plus, ArrowDownLeft, ArrowUpRight, ShieldCheck, ChevronRight, Wallet as WalletIcon } from 'lucide-react-native';
import { radius, shadow, useTheme, useThemedStyles } from '../theme';
import Field from './Field';
import Press from './Pressable';
import { formatMoney } from '../utils/money';

const GLASS = 'rgba(255,255,255,0.14)';
const GLASS_SOFT = 'rgba(255,255,255,0.08)';
const ON_DARK_SOFT = 'rgba(255,255,255,0.72)';

/** The wallet card: a deep gradient with soft glow circles, the balance big, and what came in / went out (from the real history). */
export function WalletHero({ balance, txns = [], onAdd, loading }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const { added, spent } = useMemo(() => {
    let a = 0;
    let p = 0;
    txns.forEach(t => (t.credit ? (a += t.amt) : (p += t.amt)));
    return { added: a, spent: p };
  }, [txns]);
  return (
    <Animated.View entering={FadeInDown.duration(360)} style={s.heroShadow}>
      <LinearGradient
        colors={[colors.navy, colors.primaryDark || colors.primary]}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={s.hero}
      >
        <View style={s.glowA} />
        <View style={s.glowB} />
        <View style={s.heroTop}>
          <View style={s.heroBadge}>
            <WalletIcon size={14} color={colors.onPrimary} />
            <Text style={s.heroBadgeText}>Aodo Wallet</Text>
          </View>
          <View style={s.secure}>
            <ShieldCheck size={13} color={ON_DARK_SOFT} />
            <Text style={s.secureText}>Secured</Text>
          </View>
        </View>
        <Text style={s.heroLabel}>Available balance</Text>
        <View style={s.balanceRow}>
          <Text style={s.rupee}>₹</Text>
          <Text style={s.balance} accessibilityLabel={`Balance ${formatMoney(balance)} rupees`} numberOfLines={1} adjustsFontSizeToFit>
            {formatMoney(balance)}
          </Text>
        </View>
        <View style={s.statsRow}>
          <View style={s.stat}>
            <View style={[s.statDot, { backgroundColor: colors.green }]}>
              <ArrowDownLeft size={12} color={colors.onPrimary} />
            </View>
            <View>
              <Text style={s.statLabel}>Added</Text>
              <Text style={s.statValue}>{loading ? '-' : `₹${formatMoney(added)}`}</Text>
            </View>
          </View>
          <View style={s.statSep} />
          <View style={s.stat}>
            <View style={[s.statDot, { backgroundColor: colors.danger }]}>
              <ArrowUpRight size={12} color={colors.onPrimary} />
            </View>
            <View>
              <Text style={s.statLabel}>Spent</Text>
              <Text style={s.statValue}>{loading ? '-' : `₹${formatMoney(spent)}`}</Text>
            </View>
          </View>
        </View>
        <Press
          onPress={onAdd}
          accessibilityRole="button"
          accessibilityLabel="Add money to wallet"
          style={s.addBtn}
        >
          <Plus size={18} color={colors.navy} />
          <Text style={s.addBtnText}>Add money</Text>
        </Press>
      </LinearGradient>
    </Animated.View>
  );
}

/** "25 Nov 2026, 1:20 pm" from a server timestamp; '' when there is none. */
export const txnDateTime = at => {
  if (!at) return '';
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return '';
  const day = d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
  const time = d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true });
  return `${day}, ${time}`;
};

/** What kind of move a row is, in words. */
export const txnKind = t =>
  t.type === 'refund' ? 'Refund' : t.credit ? 'Money added' : 'Money deducted';

/** One move of money as its own card: icon tile, title, date and time, the signed amount. Tapping opens its details. */
export function TxnRow({ t, onPress }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const Icon = t.credit ? ArrowDownLeft : ArrowUpRight;
  const when = txnDateTime(t.at) || t.d;
  return (
    <Press
      onPress={onPress}
      disabled={!onPress}
      accessibilityRole="button"
      accessibilityLabel={`${t.t}, ${t.credit ? 'added' : 'deducted'} ${formatMoney(t.amt)} rupees, ${when}. Open details`}
      style={s.txCard}
    >
      <View style={[s.txIcon, { backgroundColor: t.credit ? colors.greenLight : colors.dangerLight }]}>
        <Icon size={18} color={t.credit ? colors.green : colors.danger} />
      </View>
      <View style={s.txBody}>
        <Text style={s.txTitle} numberOfLines={1}>{t.t}</Text>
        <Text style={s.txSub} numberOfLines={1}>{when}</Text>
      </View>
      <View style={s.txRight}>
        <Text style={[s.txAmt, { color: t.credit ? colors.green : colors.danger }]}>
          {t.credit ? '+' : '-'}₹{formatMoney(t.amt)}
        </Text>
        {onPress ? <ChevronRight size={16} color={colors.muted} /> : null}
      </View>
    </Press>
  );
}

/** History grouped by day; every move is its own card with a gap between. `txns` keep their order from the server (newest first). */
export function TxnGroups({ txns, onOpen }) {
  const s = useThemedStyles(makeStyles);
  const groups = useMemo(() => {
    const out = [];
    txns.forEach(t => {
      const key = t.d || 'Earlier';
      const g = out[out.length - 1];
      if (g && g.key === key) g.items.push(t);
      else out.push({ key, items: [t] });
    });
    return out;
  }, [txns]);
  return (
    <View>
      {groups.map(g => (
        <View key={g.key}>
          <Text style={s.groupTitle}>{g.key}</Text>
          <View style={s.groupList}>
            {g.items.map(t => (
              <TxnRow key={t.id} t={t} onPress={onOpen ? () => onOpen(t) : undefined} />
            ))}
          </View>
        </View>
      ))}
    </View>
  );
}

/** Big amount entry: a rupee sign and a large number on a clean card, quick-pick chips under it. */
export function AmountEntry({ value, onChange, amounts, disabled, problem, formatChip }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  return (
    <View style={s.entryCard}>
      <Field
        label="Enter amount"
        value={value}
        onChangeText={onChange}
        keyboardType="number-pad"
        editable={!disabled}
        prefix="₹"
        placeholder="0"
        error={!!value && !!problem ? problem : ''}
        containerStyle={{ marginTop: 4 }}
      />
      {!(!!value && !!problem) ? <Text style={s.entryHint}>Pick a quick amount or type your own</Text> : null}
      <View style={s.chips}>
        {amounts.map(a => {
          const on = value === String(a);
          return (
            <Press
              key={a}
              disabled={disabled}
              onPress={() => onChange(String(a))}
              accessibilityRole="button"
              accessibilityState={{ selected: on }}
              accessibilityLabel={`Add ${a} rupees`}
              style={[s.chip, on && s.chipOn]}
            >
              <Text style={[s.chipText, on && { color: colors.onPrimary }]}>{formatChip(a)}</Text>
            </Press>
          );
        })}
      </View>
    </View>
  );
}

/** A small trust line: shield and text. */
export function TrustNote({ text }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  return (
    <View style={s.trust}>
      <ShieldCheck size={16} color={colors.green} />
      <Text style={s.trustText}>{text}</Text>
    </View>
  );
}

const makeStyles = colors =>
  StyleSheet.create({
    heroShadow: { borderRadius: radius.xl || radius.lg, ...shadow, shadowOpacity: 0.18, shadowRadius: 18, elevation: 8 },
    hero: { borderRadius: radius.xl || radius.lg, padding: 20, overflow: 'hidden' },
    glowA: { position: 'absolute', width: 190, height: 190, borderRadius: 95, backgroundColor: GLASS_SOFT, top: -70, right: -50 },
    glowB: { position: 'absolute', width: 130, height: 130, borderRadius: 65, backgroundColor: GLASS_SOFT, bottom: -50, left: -30 },
    heroTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    heroBadge: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: GLASS, paddingHorizontal: 10, paddingVertical: 6, borderRadius: radius.pill },
    heroBadgeText: { color: colors.onPrimary, fontSize: 12, fontWeight: '600' },
    secure: { flexDirection: 'row', alignItems: 'center', gap: 4 },
    secureText: { color: ON_DARK_SOFT, fontSize: 12 },
    heroLabel: { color: ON_DARK_SOFT, fontSize: 13, marginTop: 22 },
    balanceRow: { flexDirection: 'row', alignItems: 'flex-start', marginTop: 4 },
    rupee: { color: ON_DARK_SOFT, fontSize: 24, fontWeight: '600', marginTop: 8, marginRight: 4 },
    balance: { color: colors.onPrimary, fontSize: 44, lineHeight: 52, fontWeight: '800', letterSpacing: -1, flexShrink: 1 },
    statsRow: { flexDirection: 'row', alignItems: 'center', backgroundColor: GLASS, borderRadius: radius.md, paddingVertical: 12, paddingHorizontal: 14, marginTop: 16 },
    stat: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10 },
    statDot: { width: 24, height: 24, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
    statLabel: { color: ON_DARK_SOFT, fontSize: 11 },
    statValue: { color: colors.onPrimary, fontSize: 15, fontWeight: '700' },
    statSep: { width: 1, alignSelf: 'stretch', backgroundColor: GLASS, marginHorizontal: 12 },
    addBtn: { marginTop: 16, minHeight: 52, borderRadius: radius.pill, backgroundColor: colors.onPrimary, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
    addBtnText: { color: colors.navy, fontSize: 16, fontWeight: '700' },
    groupTitle: { fontSize: 13, fontWeight: '600', color: colors.muted, marginTop: 20, marginBottom: 8, marginLeft: 4, letterSpacing: 0.3 },
    groupList: { gap: 12 },
    txCard: { flexDirection: 'row', alignItems: 'center', minHeight: 72, paddingVertical: 12, paddingHorizontal: 14, backgroundColor: colors.surface, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.borderLight, ...shadow },
    txRight: { flexDirection: 'row', alignItems: 'center', gap: 4 },
    txIcon: { width: 42, height: 42, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
    txBody: { flex: 1, marginLeft: 12, marginRight: 8 },
    txTitle: { fontSize: 14, fontWeight: '600', color: colors.text },
    txSub: { fontSize: 12, color: colors.muted, marginTop: 2 },
    txAmt: { fontSize: 15, fontWeight: '700' },
    entryCard: { backgroundColor: colors.surface, borderRadius: radius.lg, padding: 18, marginTop: 16, borderWidth: 1, borderColor: colors.borderLight, ...shadow },
    entryLabel: { fontSize: 13, fontWeight: '600', color: colors.muted },
    entryRow: { flexDirection: 'row', alignItems: 'center', height: 72, borderRadius: radius.md, backgroundColor: colors.inputBg, borderWidth: 1.5, borderColor: colors.border, paddingHorizontal: 16, marginTop: 10 },
    entryRupee: { fontSize: 30, fontWeight: '700', color: colors.muted, marginRight: 6 },
    entryInput: { flex: 1, fontSize: 34, fontWeight: '800', color: colors.text, padding: 0, letterSpacing: -0.5 },
    entryHint: { fontSize: 12, color: colors.muted, marginTop: 10 },
    entryErr: { fontSize: 12, color: colors.danger, marginTop: 10 },
    chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 14 },
    chip: { minHeight: 44, flexGrow: 1, flexBasis: '30%', alignItems: 'center', justifyContent: 'center', borderRadius: radius.pill, backgroundColor: colors.bg, borderWidth: 1, borderColor: colors.border },
    chipOn: { backgroundColor: colors.primary, borderColor: colors.primary },
    chipText: { fontSize: 14, fontWeight: '600', color: colors.text },
    trust: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 16, paddingHorizontal: 4 },
    trustText: { flex: 1, fontSize: 12, color: colors.muted, lineHeight: 17 },
  });
