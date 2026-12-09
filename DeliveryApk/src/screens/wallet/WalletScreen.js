import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View } from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import { useFocusEffect } from '@react-navigation/native';
import { AlertTriangle, ArrowUpRight, Banknote, Gift, Receipt, TrendingUp } from 'lucide-react-native';
import { radius, shadows, space, useTheme } from '../../theme';
import { num, rupees } from '../../utils/format';
import { useAuth } from '../../context/AuthContext';
import { fetchEarnings, fetchPocket, fetchWallet } from '../../api/rider';
import AppText from '../../components/AppText';
import Badge from '../../components/Badge';
import Button from '../../components/Button';
import Card from '../../components/Card';
import Pressable from '../../components/Pressable';
import OfflineBanner from '../../components/OfflineBanner';
import Screen from '../../components/Screen';
import Segmented from '../../components/Segmented';
import { EmptyState, ErrorState, Skeleton } from '../../components/States';
import { TransactionRow, WeekBars, weekDays } from './WalletParts';
import { FRESH_MS, VLABEL, isOffline, walletStaleSince } from './walletCache';

const PERIODS = [
  { key: 'today', label: 'Today' }, { key: 'week', label: 'Week' }, { key: 'month', label: 'Month' }, { key: 'all', label: 'All time' },
];
const FILTERS = [
  { key: 'all', label: 'All' }, { key: 'payment', label: 'Payments' }, { key: 'bonus', label: 'Bonus' }, { key: 'withdrawal', label: 'Withdrawals' },
];
const PAGE = 20;

const val = r => (r.status === 'fulfilled' ? r.value : null);

export default function WalletScreen({ navigation }) {
  const { colors, headerGradient } = useTheme();
  const { verticals } = useAuth();
  const vKey = verticals.join(',');
  const [data, setData] = useState({}); // { food: { wallet, all, pocket } }
  const [errors, setErrors] = useState({}); // { food: ApiError }
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [period, setPeriod] = useState('week');
  const [periodData, setPeriodData] = useState({}); // { food: { totalEarnings, totalTrips } }
  const [periodBusy, setPeriodBusy] = useState(false);
  const [periodError, setPeriodError] = useState(null);
  const [filter, setFilter] = useState('all');
  const [shown, setShown] = useState(PAGE);
  const loadedAt = useRef(0);
  const periodRef = useRef(period);
  const periodReq = useRef(0);
  periodRef.current = period;

  const loadPeriod = useCallback(async p => {
    const id = ++periodReq.current;
    setPeriodBusy(true);
    setPeriodError(null);
    const res = await Promise.all(verticals.map(async v => {
      try { return [v, await fetchEarnings(v, p), null]; } catch (e) { return [v, null, e]; }
    }));
    if (id !== periodReq.current) return;
    const next = {};
    res.forEach(([v, r]) => { if (r) next[v] = r; });
    setPeriodData(next);
    const bad = res.find(x => x[2]);
    setPeriodError(bad && !Object.keys(next).length ? bad[2] : null);
    setPeriodBusy(false);
  }, [vKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const load = useCallback(async ({ silent } = {}) => {
    if (!verticals.length) { setLoading(false); return; }
    if (!silent) setLoading(true);
    const res = await Promise.all(verticals.map(async v => {
      const [w, all, pocket] = await Promise.allSettled([
        fetchWallet(v, { limit: 50 }), fetchEarnings(v, 'all'), fetchPocket(v, { limit: 500 }),
      ]);
      return [v, { wallet: val(w)?.wallet || null, all: val(all), pocket: val(pocket) }, w.status === 'rejected' ? w.reason : null];
    }));
    const d = {}; const er = {};
    res.forEach(([v, x, e]) => { if (x.wallet) d[v] = x; if (e) er[v] = e; });
    setData(d);
    setErrors(er);
    loadedAt.current = Date.now();
    setLoading(false);
    setRefreshing(false);
    loadPeriod(periodRef.current);
  }, [vKey, loadPeriod]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { load(); }, [load]);
  useFocusEffect(useCallback(() => {
    if (Date.now() - loadedAt.current > FRESH_MS || walletStaleSince() > loadedAt.current) load({ silent: true });
  }, [load]));

  const onPeriod = p => { setPeriod(p); loadPeriod(p); };
  const onRefresh = () => { setRefreshing(true); load({ silent: true }); };

  const have = Object.keys(data);
  const sum = fn => have.reduce((n, v) => n + num(fn(data[v])), 0);
  const available = sum(d => d.wallet.pocketBalance);
  const pending = sum(d => d.wallet.pendingWithdrawal);
  const withdrawn = sum(d => d.wallet.totalWithdrawn);
  const bonus = sum(d => d.wallet.totalBonus);
  const lifetime = sum(d => d.all?.totalEarnings);
  const lifetimeKnown = have.some(v => data[v].all);
  const pKeys = Object.keys(periodData);
  const pTotal = pKeys.reduce((n, v) => n + num(periodData[v].totalEarnings), 0);
  const pOrders = pKeys.reduce((n, v) => n + num(periodData[v].totalTrips ?? periodData[v].summary?.totalOrders), 0);

  const txs = useMemo(() => Object.keys(data)
    .flatMap(v => (data[v].wallet.transactions || []).map(t => ({ ...t, vertical: v, key: `${v}:${t.type}:${t.id || t._id}` })))
    .sort((a, b) => new Date(b.date) - new Date(a.date)), [data]);
  const filtered = txs.filter(t => filter === 'all' || t.type === filter);

  const pocketOk = have.some(v => data[v].pocket);
  const days = useMemo(() => (pocketOk ? weekDays(Object.keys(data).flatMap(v => data[v].pocket?.trips || [])) : null), [data, pocketOk]);
  const cashCards = have.map(v => ({ v, w: data[v].wallet })).filter(x => num(x.w.cashInHand) > 0 || x.w.hasCashLimit);
  const failedV = verticals.filter(v => errors[v] && !data[v]);
  const firstError = errors[failedV[0]];

  if (!verticals.length) {
    return <Screen title="Wallet" brandBar><EmptyState icon={Receipt} title="No delivery account" message="Sign in to a Food or Quick Commerce account to see your earnings." /></Screen>;
  }

  let body;
  if (loading) {
    body = (
      <View>
        <Skeleton height={190} r={radius.lg} />
        <Skeleton height={170} r={radius.lg} style={{ marginTop: space.lg }} />
        <Skeleton height={120} r={radius.lg} style={{ marginTop: space.lg }} />
      </View>
    );
  } else if (!have.length) {
    body = <ErrorState offline={isOffline(firstError)} message={firstError?.message} onRetry={() => load()} />;
  } else {
    body = (
      <View>
        {failedV.length ? (
          <Card tone="warning" flat style={{ marginBottom: space.lg }}>
            <AppText variant="smallStrong">{failedV.map(v => VLABEL[v]).join(' and ')} wallet could not be loaded</AppText>
            <AppText variant="small" color="textSecondary">{isOffline(firstError) ? 'No connection. ' : ''}The numbers below do not include it. Pull down to try again.</AppText>
          </Card>
        ) : null}

        {/* The balance card takes the top bar's colours (like the partner app's hero cards), so it follows the theme instead of staying black. */}
        <LinearGradient colors={headerGradient} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={[{ borderRadius: radius.lg, padding: space.lg }, shadows.card]}>
          <AppText variant="small" color="rgba(255,255,255,0.78)">Available balance</AppText>
          <AppText variant="display" color={colors.white} style={{ marginTop: space.xs }}>{rupees(available)}</AppText>
          {have.length > 1 ? (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginTop: space.sm }}>
              {have.map(v => <Badge key={v} tone={v} label={`${VLABEL[v]} ${rupees(data[v].wallet.pocketBalance)}`} style={{ marginRight: space.sm }} />)}
            </View>
          ) : null}
          <View style={{ flexDirection: 'row', marginTop: space.lg }}>
            <View style={{ flex: 1 }}>
              <AppText variant="caption" color="rgba(255,255,255,0.72)">TOTAL EARNINGS</AppText>
              <AppText variant="h3" color={colors.white}>{lifetimeKnown ? rupees(lifetime) : '-'}</AppText>
            </View>
            <View style={{ flex: 1 }}>
              <AppText variant="caption" color="rgba(255,255,255,0.72)">PENDING WITHDRAWAL</AppText>
              <AppText variant="h3" color={colors.white}>{rupees(pending)}</AppText>
            </View>
          </View>
          <Pressable accessibilityLabel="Withdraw" onPress={() => navigation.navigate('Withdraw')} style={{ marginTop: space.lg, minHeight: 52, borderRadius: radius.md, backgroundColor: colors.white, flexDirection: 'row', alignItems: 'center', justifyContent: 'center' }}>
            <ArrowUpRight size={19} color={headerGradient[0]} strokeWidth={2.2} />
            <AppText variant="bodyStrong" color={headerGradient[0]} style={{ marginLeft: space.sm }}>Withdraw</AppText>
          </Pressable>
        </LinearGradient>

        <Card style={{ marginTop: space.lg }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: space.md }}>
            <TrendingUp size={18} color={colors.primary} />
            <AppText variant="h3" style={{ marginLeft: space.sm }}>Earnings</AppText>
          </View>
          <Segmented options={PERIODS} value={period} onChange={onPeriod} />
          {periodBusy && !pKeys.length ? (
            <Skeleton height={44} style={{ marginTop: space.lg }} />
          ) : periodError ? (
            <View style={{ marginTop: space.lg }}>
              <AppText variant="small" color="danger">{isOffline(periodError) ? 'No connection.' : periodError.message || 'Could not load earnings.'}</AppText>
              <Button title="Retry" size="sm" variant="outline" full={false} onPress={() => loadPeriod(period)} style={{ marginTop: space.sm }} />
            </View>
          ) : (
            <View style={{ opacity: periodBusy ? 0.5 : 1, marginTop: space.lg }}>
              <View style={{ flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between' }}>
                <AppText variant="h1">{rupees(pTotal)}</AppText>
                <AppText variant="small" color="textSecondary">{pOrders} {pOrders === 1 ? 'order' : 'orders'}</AppText>
              </View>
              {have.length > 1 ? (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginTop: space.sm }}>
                  {have.filter(v => periodData[v]).map(v => (
                    <Badge key={v} tone={v} label={`${VLABEL[v]} ${rupees(periodData[v].totalEarnings)}`} style={{ marginRight: space.sm, marginBottom: space.xs }} />
                  ))}
                </View>
              ) : null}
            </View>
          )}
          {days ? (
            <View style={{ marginTop: space.lg, paddingTop: space.md, borderTopWidth: 1, borderTopColor: colors.borderLight }}>
              <AppText variant="smallStrong" color="textSecondary">This week by day</AppText>
              <WeekBars days={days} />
            </View>
          ) : null}
        </Card>

        <Card style={{ marginTop: space.lg }}>
          <AppText variant="h3" style={{ marginBottom: space.xs }}>Breakdown</AppText>
          <BreakRow label="Delivery earnings" value={lifetimeKnown ? rupees(lifetime) : '-'} />
          {bonus > 0 ? <BreakRow icon={Gift} label="Incentives and bonus" value={rupees(bonus)} /> : null}
          <BreakRow label="Withdrawn so far" value={rupees(withdrawn)} last />
        </Card>

        {cashCards.length ? (
          <Card style={{ marginTop: space.lg }} tone={cashCards.some(c => c.w.limitReached) ? 'danger' : undefined}>
            <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: space.sm }}>
              <Banknote size={18} color={colors.primary} />
              <AppText variant="h3" style={{ marginLeft: space.sm }}>Cash in hand</AppText>
            </View>
            {cashCards.map(({ v, w }) => (
              <View key={v} style={{ paddingVertical: space.sm }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                    {have.length > 1 ? <Badge label={VLABEL[v]} tone={v} style={{ marginRight: space.sm }} /> : null}
                    <AppText variant="h3">{rupees(w.cashInHand)}</AppText>
                  </View>
                  {w.hasCashLimit ? <AppText variant="small" color="textSecondary">Limit {rupees(w.totalCashLimit)}</AppText> : null}
                </View>
                {w.hasCashLimit ? (
                  <View>
                    <ProgressBar value={w.totalCashLimit ? num(w.cashInHand) / w.totalCashLimit : 0} danger={w.limitReached} />
                    <AppText variant="small" color={w.limitReached ? 'danger' : 'textSecondary'}>
                      {w.limitReached ? 'Limit reached' : `${rupees(w.availableCashLimit)} left before the limit`}
                    </AppText>
                  </View>
                ) : null}
              </View>
            ))}
            {cashCards.some(c => c.w.limitReached) ? (
              <View style={{ flexDirection: 'row', marginTop: space.sm }}>
                <AlertTriangle size={18} color={colors.danger} style={{ marginTop: 2 }} />
                <AppText variant="smallStrong" color="danger" style={{ flex: 1, marginLeft: space.sm }}>
                  Your cash limit is reached. You may not receive new cash orders until you hand the cash in.
                </AppText>
              </View>
            ) : null}
            <AppText variant="small" color="textSecondary" style={{ marginTop: space.sm }}>
              Cash you collect from customers belongs to the platform. Hand it in as instructed by the admin team. It is also kept out of your withdrawable balance until then.
            </AppText>
          </Card>
        ) : null}

        <AppText variant="h3" style={{ marginTop: space.xl, marginBottom: space.md }}>Transactions</AppText>
        <Segmented scrollable options={FILTERS} value={filter} onChange={f => { setFilter(f); setShown(PAGE); }} />
        <View style={{ marginTop: space.md }}>
          {filtered.length === 0 ? (
            <Card>
              <EmptyState icon={Receipt} title="No transactions" message={filter === 'all' ? 'Your earnings and withdrawals will show up here.' : 'Nothing in this category yet.'} />
            </Card>
          ) : (
            filtered.slice(0, shown).map(t => <TransactionRow key={t.key} tx={t} />)
          )}
        </View>
        {filtered.length > shown ? <Button title="Show more" variant="outline" onPress={() => setShown(s => s + PAGE)} style={{ marginTop: space.md }} /> : null}
      </View>
    );
  }

  return (
    <Screen title="Wallet" brandBar refreshing={refreshing} onRefresh={onRefresh}>
      <OfflineBanner />
      {body}
    </Screen>
  );
}

function BreakRow({ label, value, last, icon: Icon }) {
  const { colors } = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: space.md, borderBottomWidth: last ? 0 : 1, borderBottomColor: colors.borderLight }}>
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        {Icon ? <Icon size={16} color={colors.textSecondary} style={{ marginRight: space.sm }} /> : null}
        <AppText color="textSecondary">{label}</AppText>
      </View>
      <AppText variant="bodyStrong">{value}</AppText>
    </View>
  );
}

function ProgressBar({ value, danger }) {
  const { colors } = useTheme();
  const pct = Math.max(0, Math.min(1, Number(value) || 0));
  return (
    <View style={{ height: 8, borderRadius: radius.pill, backgroundColor: colors.borderLight, marginVertical: space.sm, overflow: 'hidden' }}>
      <View style={{ width: `${Math.round(pct * 100)}%`, height: 8, borderRadius: radius.pill, backgroundColor: danger ? colors.danger : colors.primary }} />
    </View>
  );
}
