import React, { useEffect, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Boxes, Clock } from 'lucide-react-native';
import AppText from '../../components/AppText';
import { useTheme } from '../../theme';
import { approvalNote, outcomeLine, reasonLine, waitingForApproval } from '../../utils/bulkOrder';
import { fs, lh, fw } from '../../theme/typography';

/** The current time, ticking once a second while `on` (a card that is not counting down does not wake up every second). */
const useNow = on => {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!on) return undefined;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [on]);
  return now;
};

/** The small "BULK" tag next to an order's stage. Nothing for an ordinary order. */
export function BulkPill({ ord }) {
  const { colors } = useTheme();
  const s = useMemo(() => styles(colors), [colors]);
  if (!ord?.bulk) return null;
  return (
    <View style={s.pill} accessible accessibilityLabel="Bulk order">
      <Boxes color="#4338CA" size={11} />
      <AppText style={s.pillText}>BULK</AppText>
    </View>
  );
}

/**
 * What the store should know about a bulk order's approval: a countdown while it waits, and later how it ended.
 * The server owns the deadline and cancels the order itself; this only shows it. Nothing for an ordinary order.
 */
export default function BulkNote({ ord, detail = false }) {
  const { colors } = useTheme();
  const s = useMemo(() => styles(colors), [colors]);
  const waiting = waitingForApproval(ord);
  const now = useNow(waiting);
  if (!ord?.bulk) return null;
  const note = approvalNote(ord, now);
  if (note) {
    const palette = note.tone === 'normal' ? { bg: '#EEF2FF', fg: '#3730A3' } : { bg: '#FDECEC', fg: '#B91C1C' };
    return (
      <View style={[s.note, { backgroundColor: palette.bg }]} accessibilityLiveRegion={note.tone === 'normal' ? 'none' : 'polite'}>
        <Clock color={palette.fg} size={15} />
        <AppText style={[s.noteText, { color: palette.fg }]}>{note.text}</AppText>
      </View>
    );
  }
  if (!detail) return null;
  const lines = [outcomeLine(ord.bulk), reasonLine(ord.bulk), ord.bulk.savings > 0 ? `The customer saved ₹${ord.bulk.savings.toLocaleString('en-IN')} with your bulk prices.` : ''].filter(Boolean);
  if (!lines.length) return null;
  return (
    <View style={[s.note, { backgroundColor: '#EEF2FF', alignItems: 'flex-start' }]}>
      <Boxes color="#3730A3" size={15} style={{ marginTop: 1 }} />
      <View style={{ flex: 1, gap: 2 }}>{lines.map(l => <AppText key={l} style={[s.noteText, { color: '#3730A3' }]}>{l}</AppText>)}</View>
    </View>
  );
}

const styles = () =>
  StyleSheet.create({
    pill: { flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: '#E0E7FF', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 10 },
    pillText: { color: '#4338CA', fontSize: fs.meta, fontWeight: fw.bold, letterSpacing: 0.4 },
    note: { flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: 14, paddingHorizontal: 12, paddingVertical: 9 },
    noteText: { flex: 1, fontSize: fs.label, fontWeight: fw.semibold, lineHeight: lh.label },
  });
