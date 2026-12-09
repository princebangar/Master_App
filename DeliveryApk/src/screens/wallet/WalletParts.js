import React from 'react';
import { View } from 'react-native';
import { ArrowDownLeft, ArrowUpRight, Banknote, Gift, Wallet as WalletIcon } from 'lucide-react-native';
import { radius, shadows, space, useTheme } from '../../theme';
import { rupees } from '../../utils/format';
import { dateTimeLabel } from '../../utils/format';
import AppText from '../../components/AppText';
import Badge from '../../components/Badge';
import { VLABEL } from './walletCache';

const DAY = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** Bars for the current week (Mon-Sun) built from real delivered trips. `days` = [{label, amount, today}] */
export function WeekBars({ days }) {
  const { colors } = useTheme();
  const max = Math.max(1, ...days.map(d => d.amount));
  const H = 96;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', marginTop: space.md }}>
      {days.map(d => (
        <View key={d.label} style={{ flex: 1, alignItems: 'center' }}>
          <AppText variant="caption" color="textMuted" numberOfLines={1}>{d.amount > 0 ? rupees(d.amount) : ''}</AppText>
          <View style={{ height: H, justifyContent: 'flex-end', marginVertical: space.xs }}>
            <View style={{ width: 18, height: Math.max(4, Math.round((d.amount / max) * H)), borderRadius: radius.xs, backgroundColor: d.amount > 0 ? (d.today ? colors.primary : colors.primaryLight) : colors.borderLight }} />
          </View>
          <AppText variant="caption" color={d.today ? 'text' : 'textMuted'}>{d.label}</AppText>
        </View>
      ))}
    </View>
  );
}

/** Build Mon-Sun bars from pocket-details trips of every business. */
export function weekDays(trips) {
  const now = new Date();
  const dow = (now.getDay() + 6) % 7;
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - dow);
  const days = DAY.map((label, i) => {
    const d = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i);
    return { label, key: d.toDateString(), amount: 0, today: d.toDateString() === now.toDateString() };
  });
  trips.forEach(t => {
    const d = new Date(t.time || t.orderTime);
    if (Number.isNaN(d.getTime())) return;
    const slot = days.find(x => x.key === d.toDateString());
    if (slot) slot.amount += Number(t.deliveryEarning) || 0;
  });
  return days;
}

const TYPE_META = {
  payment: { icon: ArrowDownLeft, label: 'Delivery earning' },
  bonus: { icon: Gift, label: 'Bonus' },
  withdrawal: { icon: ArrowUpRight, label: 'Withdrawal' },
  deposit: { icon: Banknote, label: 'Cash handed in' },
};
const STATUS_TONE = { Pending: 'warning', Approved: 'info', Processed: 'success', Rejected: 'danger', Cancelled: 'neutral' };

/** One transaction as its own card: icon, what it was (type + details), date, business/status chips, and the amount on the right. */
export function TransactionRow({ tx }) {
  const { colors } = useTheme();
  const meta = TYPE_META[tx.type] || { icon: WalletIcon, label: 'Transaction' };
  const Icon = meta.icon;
  const credit = tx.type === 'payment' || tx.type === 'bonus';
  const failed = tx.type === 'withdrawal' && (tx.status === 'Rejected' || tx.status === 'Cancelled');
  const tint = credit ? colors.success : tx.type === 'withdrawal' ? colors.warning : colors.info;
  const tintBg = credit ? colors.successLight : tx.type === 'withdrawal' ? colors.warningLight : colors.infoLight;
  const sign = credit ? '+' : tx.type === 'withdrawal' ? '-' : '';
  const detail = tx.description && tx.description !== meta.label ? tx.description : '';
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-start', backgroundColor: colors.cardBg, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.cardBorder, padding: space.md, marginBottom: space.sm, ...shadows.card }}>
      <View style={{ width: 44, height: 44, borderRadius: radius.md, backgroundColor: tintBg, alignItems: 'center', justifyContent: 'center', marginRight: space.md }}>
        <Icon size={21} color={tint} strokeWidth={2} />
      </View>
      <View style={{ flex: 1, minWidth: 0, paddingRight: space.sm }}>
        <AppText variant="bodyStrong" numberOfLines={1}>{meta.label}</AppText>
        {detail ? <AppText variant="small" color="textSecondary" numberOfLines={2}>{detail}</AppText> : null}
        <AppText variant="caption" color="textMuted" style={{ marginTop: 2 }}>{dateTimeLabel(tx.date)}</AppText>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginTop: space.xs + 2 }}>
          <Badge label={VLABEL[tx.vertical]} tone={tx.vertical} style={{ marginRight: space.xs, marginBottom: space.xs }} />
          {tx.type === 'withdrawal' ? <Badge label={tx.status} tone={STATUS_TONE[tx.status] || 'neutral'} style={{ marginBottom: space.xs }} /> : null}
        </View>
      </View>
      <AppText variant="h3" color={failed ? 'textMuted' : credit ? 'success' : 'text'} numberOfLines={1} style={[{ flexShrink: 0 }, failed ? { textDecorationLine: 'line-through' } : null]}>
        {sign}{rupees(tx.amount)}
      </AppText>
    </View>
  );
}
