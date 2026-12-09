import React, { useEffect, useRef } from 'react';
import { ActivityIndicator, ScrollView, View } from 'react-native';
import AppText from '../../components/AppText';
import { Star } from 'lucide-react-native';
import { radius, useTheme } from '../../theme';
import { fs, fw } from '../../theme/typography';
import { Chip, GhostButton } from '../auth/ui';
import JobCard from './JobCard';
import RequestCards from './RequestCards';
import { rupees } from './useWorkerJobs';

export const FILTERS = [
  { key: 'new', label: 'New' },
  { key: 'upcoming', label: 'Upcoming' },
  { key: 'ongoing', label: 'Ongoing' },
  { key: 'completed', label: 'Completed' },
  { key: 'cancelled', label: 'Cancelled' },
];

// the held jobs: "accepted" is still to start; every later step (and a finished job waiting for its payment) is ongoing
export const isUpcoming = j => j.status === 'accepted';
export const splitHeld = jobs => ({ upcoming: (jobs || []).filter(isUpcoming), ongoing: (jobs || []).filter(j => !isUpcoming(j)) });

const day = d => (d ? new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '');

/** A finished job: read only. What the customer paid, what the worker kept, the commission, and the customer's rating. */
function HistoryRow({ job }) {
  const { colors } = useTheme();
  const cancelled = job.status === 'cancelled';
  const text = { color: colors.textSecondary, fontSize: fs.secondary, marginTop: 3 };
  return (
    <View>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
        <AppText style={{ color: colors.text, fontSize: fs.cardTitle, fontWeight: fw.semibold, flex: 1 }}>{`${job.service.name}${job.quantity > 1 ? ` x${job.quantity}` : ''}`}</AppText>
        <AppText style={{ color: cancelled ? colors.textMuted : colors.text, fontSize: fs.cardTitle, fontWeight: fw.semibold }}>{cancelled ? (job.cancelFee ? rupees(job.cancelFee.amount) : '—') : rupees(job.finalTotal)}</AppText>
      </View>
      <AppText style={text}>{`${job.number} · ${day(cancelled ? job.cancelledAt : job.completedAt)}`}</AppText>
      <AppText style={[text, { color: cancelled ? colors.danger : colors.success, fontWeight: fw.semibold }]}>
        {cancelled ? `Cancelled${job.cancelledBy === 'customer' ? ' by the customer' : ''}${job.cancelReason ? `: ${job.cancelReason}` : ''}` : `Completed · paid ${job.payment?.method === 'cash' ? 'in cash' : 'online'}`}
      </AppText>
      {!cancelled && !!job.earning && (
        <AppText style={text}>{`You earned ${rupees(job.earning.worker)} · platform commission ${rupees(job.earning.commission)}`}</AppText>
      )}
      {cancelled && !!job.cancelFee && <AppText style={text}>{`Cancellation fee paid to you: ${rupees(job.cancelFee.amount)}`}</AppText>}
      {!!job.rating && (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 4 }}>
          <Star color={colors.warning} size={14} fill={colors.warning} />
          <AppText style={{ color: colors.text, fontSize: fs.secondary, fontWeight: fw.semibold }}>{`${job.rating.stars}`}</AppText>
          {!!job.rating.comment && <AppText style={{ color: colors.textSecondary, fontSize: fs.secondary, flex: 1 }} numberOfLines={2}>{`· ${job.rating.comment}`}</AppText>}
        </View>
      )}
    </View>
  );
}

/**
 * The worker's bookings in five lists: New (asked of them, accept or pass), Upcoming (accepted, not started), Ongoing (on the way .. paid),
 * Completed and Cancelled (read only). New, Upcoming and Ongoing come from the shared live state `J`; the two finished lists are the
 * server's "past" jobs (`past`, null while loading).
 */
export default function BookingsTab({ J, past, pastError, onReload, onHelp, filter, setFilter }) {
  const { colors } = useTheme();
  const chips = useRef(null);
  // the row is wider than the screen: keep the chosen chip in view (the last one would otherwise be cut at the edge)
  useEffect(() => { chips.current?.scrollTo({ x: filter === 'cancelled' || filter === 'completed' ? 9999 : 0, animated: true }); }, [filter]);
  const held = splitHeld(J.jobs);
  const done = (past || []).filter(j => j.status === 'completed');
  const cancelled = (past || []).filter(j => j.status === 'cancelled');
  const count = { new: J.requests.length, upcoming: held.upcoming.length, ongoing: held.ongoing.length, completed: done.length, cancelled: cancelled.length };
  // when the list being looked at empties because its last job moved on (Upcoming -> Ongoing after "I am on the way"), follow the job
  const prevCount = useRef(count);
  useEffect(() => {
    const was = prevCount.current[filter];
    if ((filter === 'upcoming' || filter === 'ongoing') && was > 0 && count[filter] === 0) {
      const other = filter === 'upcoming' ? 'ongoing' : 'upcoming';
      if (count[other] > 0) setFilter(other);
    }
    prevCount.current = count;
  });
  const card = { backgroundColor: colors.cardBg, borderRadius: radius.md, borderWidth: 1, borderColor: colors.cardBorder, padding: 16, marginTop: 14 };
  const meta = { color: colors.textSecondary, fontSize: fs.secondary };
  const empty = {
    upcoming: 'No accepted job waiting. Jobs you accept will be listed here.',
    ongoing: 'Nothing in progress right now.',
    completed: 'Finished jobs will be listed here.',
    cancelled: 'No cancelled job.',
  };

  let body;
  if (filter === 'new') {
    body = <RequestCards J={J} emptyText="No new job right now. New ones show up here by themselves." />;
  } else if (filter === 'upcoming' || filter === 'ongoing') {
    const list = held[filter];
    body = J.jobs === null ? <View style={card}><ActivityIndicator color={colors.primary} /></View>
      : list.length === 0 ? <View style={card}><AppText style={meta}>{empty[filter]}</AppText></View>
        : list.map(j => <View key={j.id} style={card}><JobCard plain job={j} onJob={J.onJob} onHelp={onHelp} /></View>);
  } else {
    const list = filter === 'completed' ? done : cancelled;
    body = past === null && !pastError ? <View style={card}><ActivityIndicator color={colors.primary} /></View>
      : pastError && past === null ? <View style={card}><AppText style={{ color: colors.danger, fontSize: fs.secondary }}>{pastError}</AppText><GhostButton title="Try again" onPress={onReload} /></View>
        : list.length === 0 ? <View style={card}><AppText style={meta}>{empty[filter]}</AppText></View>
          : list.map(j => <View key={j.id} style={card}><HistoryRow job={j} /></View>);
  }

  return (
    <View>
      <ScrollView ref={chips} horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" style={{ marginTop: 12, marginHorizontal: -16 }} contentContainerStyle={{ paddingHorizontal: 16 }}>
        {FILTERS.map(f => <Chip key={f.key} label={count[f.key] > 0 ? `${f.label} (${count[f.key]})` : f.label} on={filter === f.key} onPress={() => setFilter(f.key)} />)}
      </ScrollView>
      {body}
    </View>
  );
}
