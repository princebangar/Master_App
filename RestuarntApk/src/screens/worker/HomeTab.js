import React from 'react';
import { TouchableOpacity, View } from 'react-native';
import AppText from '../../components/AppText';
import { AlertCircle, ChevronRight } from 'lucide-react-native';
import { radius, useTheme } from '../../theme';
import { fs, fw } from '../../theme/typography';
import RequestCards, { OnlineSwitch } from './RequestCards';
import { splitHeld } from './BookingsTab';
import { rupees } from './useWorkerJobs';

const STEP = { accepted: 'Accepted', on_the_way: 'On the way', arrived: 'At the address', in_progress: 'Work in progress', work_done: 'Waiting for the completion code', completed: 'Job done, waiting for payment', cancelled: 'Cancelled' };
const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

/**
 * Numbers for "today" (from the finished jobs the server sent): jobs completed today, and the worker's share of them plus any
 * cancellation fee paid today (the same money the Earnings tab counts).
 */
export const todayOf = past => {
  const now = new Date();
  const on = d => !!d && sameDay(new Date(d), now);
  const list = (past || []).filter(j => j.status === 'completed' && on(j.completedAt));
  const fees = (past || []).filter(j => j.status === 'cancelled' && j.cancelFee && j.earning && on(j.payment?.paidAt || j.cancelledAt));
  return { jobs: list.length, earned: [...list, ...fees].reduce((n, j) => n + (j.earning?.worker || 0), 0) };
};

function Stat({ label, value, sub }) {
  const { colors } = useTheme();
  return (
    <View style={{ flex: 1 }}>
      <AppText style={{ color: colors.textSecondary, fontSize: fs.label }}>{label}</AppText>
      <AppText style={{ color: colors.text, fontSize: fs.title, fontWeight: fw.bold, marginTop: 2 }} numberOfLines={1}>{value}</AppText>
      {!!sub && <AppText style={{ color: colors.textMuted, fontSize: fs.meta, marginTop: 1 }}>{sub}</AppText>}
    </View>
  );
}

/**
 * Home: the online switch, new requests, today's numbers, the job in hand, how the worker is doing, and what still needs doing
 * (bank details, documents, commission to pay). Everything is drawn from data the other tabs also use, so nothing here is a second source.
 */
export default function HomeTab({ J, past, wallet, partner, goTab }) {
  const { colors } = useTheme();
  const card = { backgroundColor: colors.cardBg, borderRadius: radius.md, borderWidth: 1, borderColor: colors.cardBorder, padding: 16, marginTop: 14 };
  const h = { color: colors.text, fontSize: fs.section, fontWeight: fw.semibold };
  const meta = { color: colors.textSecondary, fontSize: fs.secondary, marginTop: 3 };

  const today = todayOf(past);
  const held = splitHeld(J.jobs);
  const current = held.ongoing[0] || held.upcoming[0] || null;
  const done = (past || []).filter(j => j.status === 'completed').length;
  const cancelled = (past || []).filter(j => j.status === 'cancelled').length;

  const docsToFix = (partner?.documents || []).filter(d => d.status === 'rejected' || !d.uploaded).length;
  const tasks = [];
  if (wallet && !wallet.bank) tasks.push({ key: 'bank', text: 'Add your bank or UPI details to withdraw your earnings', go: () => goTab('earnings') });
  if (wallet?.overLimit) tasks.push({ key: 'due', text: `You owe ${rupees(wallet.due)} commission. Hand it over to keep getting jobs`, go: () => goTab('earnings') });
  if (docsToFix > 0) tasks.push({ key: 'docs', text: `${docsToFix} document${docsToFix > 1 ? 's' : ''} need your attention`, go: () => goTab('profile') });

  return (
    <View>
      <AppText style={{ color: colors.textSecondary, fontSize: fs.label }}>Service Partner</AppText>
      <AppText style={{ color: colors.text, fontSize: fs.title, fontWeight: fw.bold }} numberOfLines={1}>{partner?.name || 'Welcome'}</AppText>
      {partner?.ratingCount ? <AppText style={{ color: colors.textSecondary, fontSize: fs.secondary, marginTop: 2 }}>{`★ ${partner.rating} (${partner.ratingCount} rating${partner.ratingCount > 1 ? 's' : ''})`}</AppText> : null}

      <OnlineSwitch J={J} />
      <RequestCards J={J} hideEmpty={!!current} />

      <View style={card}>
        <AppText style={h}>Today</AppText>
        <View style={{ flexDirection: 'row', gap: 12, marginTop: 10 }}>
          <Stat label="You earned" value={past === null ? '…' : rupees(today.earned)} />
          <Stat label="Jobs done" value={past === null ? '…' : String(today.jobs)} />
        </View>
      </View>

      {!!current && (
        <TouchableOpacity activeOpacity={0.8} onPress={() => goTab('bookings', held.ongoing.length ? 'ongoing' : 'upcoming')} accessibilityRole="button" accessibilityLabel="Open the job in hand" style={[card, { flexDirection: 'row', alignItems: 'center', gap: 12 }]}>
          <View style={{ flex: 1 }}>
            <AppText style={{ color: colors.primary, fontSize: fs.label, fontWeight: fw.semibold }}>{held.ongoing.length ? 'Job in hand' : 'Next job'}</AppText>
            <AppText style={[h, { marginTop: 3 }]} numberOfLines={1}>{`${current.service.name}${current.quantity > 1 ? ` x${current.quantity}` : ''}`}</AppText>
            <AppText style={meta} numberOfLines={1}>{`${STEP[current.status] || current.status} · ${current.address.text}`}</AppText>
          </View>
          <ChevronRight color={colors.textSecondary} size={20} />
        </TouchableOpacity>
      )}

      <View style={card}>
        <AppText style={h}>How you are doing</AppText>
        <View style={{ flexDirection: 'row', gap: 12, marginTop: 10 }}>
          <Stat label="Completed" value={past === null ? '…' : String(done)} />
          <Stat label="Cancelled" value={past === null ? '…' : String(cancelled)} sub="by customers" />
          <Stat label="Rating" value={partner?.ratingCount ? `★ ${partner.rating}` : '—'} sub={partner?.ratingCount ? `${partner.ratingCount} rating${partner.ratingCount > 1 ? 's' : ''}` : 'none yet'} />
        </View>
        <AppText style={[meta, { fontSize: fs.meta, marginTop: 10 }]}>Counted from your latest 60 finished jobs.</AppText>
      </View>

      {tasks.length > 0 && (
        <View style={card}>
          <AppText style={h}>To do</AppText>
          {tasks.map(t => (
            <TouchableOpacity key={t.key} activeOpacity={0.8} onPress={t.go} accessibilityRole="button" accessibilityLabel={t.text} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48, marginTop: 6 }}>
              <AlertCircle color={colors.warning} size={20} />
              <AppText style={{ color: colors.text, fontSize: fs.secondary, flex: 1 }}>{t.text}</AppText>
              <ChevronRight color={colors.textSecondary} size={18} />
            </TouchableOpacity>
          ))}
        </View>
      )}
    </View>
  );
}
