import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { History as HistoryIcon } from 'lucide-react-native';
import { radius, space } from '../../theme';
import { dateLabel, rupees } from '../../utils/format';
import { useAuth } from '../../context/AuthContext';
import { fetchTrips } from '../../api/rider';
import { mapTrip } from '../../api/mappers';
import AppText from '../../components/AppText';
import Button from '../../components/Button';
import OfflineBanner from '../../components/OfflineBanner';
import Screen from '../../components/Screen';
import Segmented from '../../components/Segmented';
import { EmptyState, ErrorState, Skeleton } from '../../components/States';
import TripCard, { VLABEL } from './TripCard';
import { errorText } from '../../utils/errorText';

const LIMIT = 20;
const FRESH_MS = 30000;
// Two filters that work together: which business (Food / QC) and which status. "Completed" + "Food" shows the completed Food orders.
const BUSINESS = [{ key: 'all', label: 'All orders' }, { key: 'food', label: 'Food' }, { key: 'qc', label: 'QC' }];
const STATUS = [{ key: 'all', label: 'Any status' }, { key: 'completed', label: 'Completed' }, { key: 'cancelled', label: 'Cancelled' }];
const emptyTitle = (business, status) => {
  if (business === 'all' && status === 'all') return 'No orders yet';
  const what = [status === 'all' ? '' : status, business === 'food' ? 'Food' : business === 'qc' ? 'QC' : ''].filter(Boolean).join(' ');
  return `No ${what} orders`;
};

export default function HistoryScreen({ navigation }) {
  const { verticals } = useAuth();
  const vKey = verticals.join(',');
  // per business: { items, page, hasMore, error }
  const [lists, setLists] = useState({});
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [more, setMore] = useState(false);
  const [business, setBusiness] = useState('all'); // all | food | qc
  const [status, setStatus] = useState('all'); // all | completed | cancelled
  const loadedAt = useRef(0);
  const reqId = useRef(0);
  const moreBusy = useRef(false);

  const fetchPage = async (v, page) => {
    const r = await fetchTrips(v, { status: 'all', page, limit: LIMIT });
    const rows = (r?.trips || r?.data || []).map(t => mapTrip(t, v));
    return { rows, hasMore: page < (r?.meta?.totalPages || 1) };
  };

  const load = useCallback(async ({ silent } = {}) => {
    const id = ++reqId.current;
    if (!verticals.length) { setLoading(false); return; }
    if (!silent) setLoading(true);
    const res = await Promise.all(verticals.map(async v => {
      try { const p = await fetchPage(v, 1); return [v, { items: p.rows, page: 1, hasMore: p.hasMore, error: null }]; } catch (e) { return [v, { items: [], page: 0, hasMore: false, error: e }]; }
    }));
    if (id !== reqId.current) return;
    setLists(Object.fromEntries(res));
    loadedAt.current = Date.now();
    setLoading(false);
    setRefreshing(false);
  }, [vKey]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { load(); }, [load]);
  useFocusEffect(useCallback(() => {
    if (Date.now() - loadedAt.current > FRESH_MS) load({ silent: true });
  }, [load]));

  const wanted = business === 'food' || business === 'qc' ? [business] : verticals;
  const loadMore = async () => {
    if (moreBusy.current) return;
    moreBusy.current = true;
    setMore(true);
    const targets = wanted.filter(v => lists[v]?.hasMore);
    const res = await Promise.all(targets.map(async v => {
      try { const p = await fetchPage(v, lists[v].page + 1); return [v, p, null]; } catch (e) { return [v, null, e]; }
    }));
    setLists(prev => {
      const next = { ...prev };
      res.forEach(([v, p, e]) => {
        if (p) {
          const seen = new Set(prev[v].items.map(t => t.key));
          next[v] = { ...prev[v], items: [...prev[v].items, ...p.rows.filter(t => !seen.has(t.key))], page: prev[v].page + 1, hasMore: p.hasMore, error: null };
        } else next[v] = { ...prev[v], error: e };
      });
      return next;
    });
    moreBusy.current = false;
    setMore(false);
  };

  const all = useMemo(() => verticals.flatMap(v => lists[v]?.items || []).sort((a, b) => new Date(b.at) - new Date(a.at)), [lists, vKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = all.filter(t => (business === 'all' || t.vertical === business) && (status === 'all' || t.status === status));
  const total = shown.reduce((n, t) => n + (t.status === 'completed' ? t.earning : 0), 0);
  const groups = [];
  shown.forEach(t => {
    const label = dateLabel(t.at) || 'Earlier';
    const g = groups[groups.length - 1];
    if (g && g.label === label) g.items.push(t); else groups.push({ label, items: [t] });
  });
  const failed = verticals.filter(v => lists[v]?.error);
  const allFailed = verticals.length > 0 && failed.length === verticals.length;
  const canMore = wanted.some(v => lists[v]?.hasMore);
  const err = lists[failed[0]]?.error;

  let body;
  if (!verticals.length) body = <EmptyState icon={HistoryIcon} title="No delivery account" message="Sign in to see your orders." />;
  else if (loading) body = <View>{[0, 1, 2, 3].map(i => <Skeleton key={i} height={128} r={radius.lg} style={{ marginBottom: space.md }} />)}</View>;
  else if (allFailed) body = <ErrorState offline={err?.status === 0} message={errorText(err)} onRetry={() => load()} />;
  else {
    body = (
      <View>
        {failed.length ? (
          <AppText variant="small" color="warning" style={{ marginBottom: space.md }}>
            {failed.map(v => VLABEL[v]).join(' and ')} orders could not be loaded. Pull down to try again.
          </AppText>
        ) : null}
        <AppText variant="smallStrong" color="textSecondary" style={{ marginBottom: space.md }}>
          {shown.length} {shown.length === 1 ? 'order' : 'orders'}{status === 'cancelled' ? '' : `, ${rupees(total)} earned`}
        </AppText>
        {shown.length === 0 ? (
          <EmptyState icon={HistoryIcon} title={emptyTitle(business, status)} message={canMore ? 'Older orders may match. Load more below.' : 'Orders you deliver will show up here.'} />
        ) : groups.map(g => (
          <View key={g.label}>
            <AppText variant="caption" color="textMuted" style={{ marginVertical: space.sm }}>{g.label.toUpperCase()}</AppText>
            {g.items.map(t => <TripCard key={t.key} trip={t} onPress={() => navigation.navigate('TripDetail', { trip: t })} />)}
          </View>
        ))}
        {canMore ? <Button title="Load more" variant="outline" loadingTitle="Loading…" loading={more} onPress={loadMore} style={{ marginTop: space.sm }} /> : null}
      </View>
    );
  }

  return (
    <Screen title="History" brandBar refreshing={refreshing} onRefresh={() => { setRefreshing(true); load({ silent: true }); }}>
      <OfflineBanner />
      {verticals.length > 1 ? <Segmented scrollable options={BUSINESS} value={business} onChange={setBusiness} style={{ marginBottom: space.sm, flexGrow: 0 }} /> : null}
      <Segmented scrollable options={STATUS} value={status} onChange={setStatus} style={{ marginBottom: space.lg, flexGrow: 0 }} />
      {body}
    </Screen>
  );
}
