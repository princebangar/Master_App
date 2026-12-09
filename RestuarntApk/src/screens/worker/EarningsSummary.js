import React from 'react';
import { View } from 'react-native';
import AppText from '../../components/AppText';
import { radius, useTheme } from '../../theme';
import { fs, fw } from '../../theme/typography';
import { rupees } from './useWorkerJobs';

const startOfDay = d => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/**
 * What the worker earned, from the finished jobs the server sent (the latest 60): today, this week (7 days), all of them; and how those jobs
 * were paid. Cash is held by the worker (the platform's commission on it is what they owe, shown in the wallet below); online payments go
 * to the wallet. `past` is null while loading.
 */
export default function EarningsSummary({ past, error, onReload }) {
  const { colors } = useTheme();
  const card = { backgroundColor: colors.cardBg, borderRadius: radius.md, borderWidth: 1, borderColor: colors.cardBorder, padding: 16, marginTop: 14 };
  const label = { color: colors.textSecondary, fontSize: fs.label };
  const big = { color: colors.text, fontSize: fs.title, fontWeight: fw.bold, marginTop: 2 };
  // A late cancellation whose fee was paid is money earned too (the server settles the fee like a price, with its own split).
  const done = (past || []).filter(j => j.earning && (j.status === 'completed' || (j.status === 'cancelled' && j.cancelFee)));
  const fees = done.filter(j => j.status === 'cancelled');
  const t0 = startOfDay(new Date());
  const sum = list => list.reduce((n, j) => n + (j.earning?.worker || 0), 0);
  const when = j => new Date(j.completedAt || j.payment?.paidAt || j.cancelledAt).getTime();
  const today = sum(done.filter(j => when(j) >= t0));
  const week = sum(done.filter(j => when(j) >= t0 - 6 * 86400000));
  const all = sum(done);
  const cash = done.filter(j => j.payment?.method === 'cash');
  const online = done.filter(j => j.payment?.method !== 'cash');
  const cashHeld = cash.reduce((n, j) => n + (j.payment?.amount || 0), 0);
  const commission = done.reduce((n, j) => n + (j.earning?.commission || 0), 0);

  if (past === null && !error) return <View style={card}><AppText style={label}>Loading your earnings…</AppText></View>;
  if (past === null && error) return <View style={card}><AppText style={{ color: colors.danger, fontSize: fs.secondary }}>{error}</AppText><AppText onPress={onReload} style={{ color: colors.primary, fontSize: fs.secondary, fontWeight: fw.semibold, marginTop: 8 }}>Try again</AppText></View>;

  const row = (a, b, c) => (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 8 }}>
      <AppText style={{ color: colors.textSecondary, fontSize: fs.secondary }}>{a}</AppText>
      <AppText style={{ color: c || colors.text, fontSize: fs.secondary, fontWeight: fw.semibold }}>{b}</AppText>
    </View>
  );

  return (
    <View style={card}>
      <AppText style={{ color: colors.text, fontSize: fs.section, fontWeight: fw.semibold }}>What you earned</AppText>
      <View style={{ flexDirection: 'row', gap: 12, marginTop: 10 }}>
        <View style={{ flex: 1 }}><AppText style={label}>Today</AppText><AppText style={big} numberOfLines={1}>{rupees(today)}</AppText></View>
        <View style={{ flex: 1 }}><AppText style={label}>Last 7 days</AppText><AppText style={big} numberOfLines={1}>{rupees(week)}</AppText></View>
        <View style={{ flex: 1 }}><AppText style={label}>All shown</AppText><AppText style={big} numberOfLines={1}>{rupees(all)}</AppText></View>
      </View>
      <View style={{ height: 1, backgroundColor: colors.cardBorder, marginTop: 14 }} />
      {row(`Cash collected from customers (${cash.length} job${cash.length === 1 ? '' : 's'})`, rupees(cashHeld))}
      {row(`Paid online, to your wallet (${online.length} job${online.length === 1 ? '' : 's'})`, rupees(sum(online)))}
      {fees.length > 0 && row(`Of these, cancellation fees (${fees.length})`, rupees(sum(fees)))}
      {row('Platform commission on these jobs', rupees(commission))}
      <AppText style={{ color: colors.textMuted, fontSize: fs.meta, marginTop: 10 }}>Counted from your latest 60 finished jobs. What you still owe and what you can withdraw is in the wallet below.</AppText>
    </View>
  );
}
