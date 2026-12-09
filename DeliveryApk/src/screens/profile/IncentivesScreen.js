import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import { CheckCircle2, Clock, Gift, Hourglass, Lock, Target, Trophy, XCircle } from 'lucide-react-native';
import { radius, shadows, space, useTheme } from '../../theme';
import { useAuth } from '../../context/AuthContext';
import { fetchEarningOffers, fetchIncentive } from '../../api/rider';
import { dateTimeLabel, rupees } from '../../utils/format';
import AppText from '../../components/AppText';
import Badge from '../../components/Badge';
import Screen from '../../components/Screen';
import { EmptyState, ErrorState, Skeleton } from '../../components/States';
import { Bar, VerticalBadge, eachVertical, errMsg, isOffline } from './profileKit';

const surface = colors => ({ backgroundColor: colors.cardBg, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.cardBorder, ...shadows.card });

/** One step of the ladder: "Orders 1-10 -> Rs 100", and whether it is paid, reached, or how many orders are still needed. */
function Tier({ t, done, last }) {
  const { colors } = useTheme();
  const left = Math.max(0, t.toOrders - done);
  const state = t.credited ? 'paid' : t.achieved ? 'reached' : 'locked';
  const Icon = state === 'locked' ? Lock : CheckCircle2;
  const tone = state === 'locked' ? 'textMuted' : 'success';
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: space.md, borderBottomWidth: last ? 0 : 1, borderBottomColor: colors.borderLight }}>
      <View style={{ width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: state === 'locked' ? colors.borderLight : colors.successLight, marginRight: space.md }}>
        <Icon size={19} color={colors[tone]} />
      </View>
      <View style={{ flex: 1 }}>
        <AppText variant="bodyStrong">{`Complete ${t.toOrders} orders`}</AppText>
        <AppText variant="small" color="textSecondary" style={{ marginTop: 2 }}>
          {state === 'paid' ? 'Added to your wallet' : state === 'reached' ? 'Target reached, the reward is on its way' : `${left} more ${left === 1 ? 'order' : 'orders'} to go`}
        </AppText>
      </View>
      <View style={{ alignItems: 'flex-end' }}>
        <AppText variant="h2" color={state === 'locked' ? 'text' : 'success'}>{rupees(t.rewardAmount)}</AppText>
        {state === 'paid' ? <Badge label="Paid" tone="success" style={{ marginTop: space.xs }} /> : null}
      </View>
    </View>
  );
}

/** One running incentive (one per business): headline, progress to the last step, the steps, and when it ends. */
function IncentiveCard({ v, inc, showBusiness }) {
  const { colors } = useTheme();
  const done = Number(inc.completedOrders) || 0;
  const target = Number(inc.targetOrders) || 0;
  const earned = inc.tiers.filter(t => t.achieved).reduce((n, t) => n + Number(t.rewardAmount || 0), 0);
  return (
    <View style={[surface(colors), { padding: space.lg, marginBottom: space.lg }]}>
      <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: space.sm }}>
        <View style={{ width: 44, height: 44, borderRadius: 14, backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center', marginRight: space.md }}>
          <Trophy size={22} color={colors.primary} />
        </View>
        <View style={{ flex: 1 }}>
          <AppText variant="h2" numberOfLines={2}>{inc.title}</AppText>
          <AppText variant="caption" color="textMuted" style={{ marginTop: 2 }}>{inc.windowType === 'weekly' ? 'This week' : 'Today'}</AppText>
        </View>
        {showBusiness ? <VerticalBadge v={v} /> : null}
      </View>

      <View style={{ flexDirection: 'row', alignItems: 'flex-end', marginTop: space.md, marginBottom: space.sm }}>
        <AppText variant="display" color="primary">{Math.min(done, target)}</AppText>
        <AppText variant="body" color="textSecondary" style={{ marginLeft: space.xs, marginBottom: 4 }}>{`/ ${target} orders delivered`}</AppText>
      </View>
      <Bar value={target ? done / target : 0} />
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: space.sm }}>
        <AppText variant="small" color="textSecondary">{`Earned ${rupees(earned)} of ${rupees(inc.totalRewardAmount)}`}</AppText>
        {inc.expiresAt ? (
          <View style={{ flexDirection: 'row', alignItems: 'center' }}>
            <Clock size={14} color={colors.textMuted} />
            <AppText variant="small" color="textMuted" style={{ marginLeft: 4 }}>{`Ends ${dateTimeLabel(inc.expiresAt)}`}</AppText>
          </View>
        ) : null}
      </View>

      <View style={{ marginTop: space.md }}>
        {inc.tiers.map((t, i) => <Tier key={t.id} t={t} done={done} last={i === inc.tiers.length - 1} />)}
      </View>
    </View>
  );
}

/** An admin offer: "deliver N orders between these dates, earn Rs X". The admin credits the reward after the target is met. */
function OfferCard({ v, o, showBusiness }) {
  const { colors } = useTheme();
  const done = Number(o.currentOrders) || 0;
  const target = Number(o.targetOrders) || 0;
  const left = Math.max(0, target - done);
  const status = o.rewardStatus === 'credited' ? { icon: CheckCircle2, tone: 'success', text: `${rupees(o.targetAmount)} added to your wallet` }
    : o.rewardStatus === 'cancelled' ? { icon: XCircle, tone: 'danger', text: 'This reward was not approved. Contact support if you think it is wrong.' }
      : o.achieved || o.rewardStatus === 'pending' ? { icon: Hourglass, tone: 'warning', text: 'Target reached. The reward is added to your wallet after a quick check.' }
        : { icon: Target, tone: 'primary', text: `${left} more ${left === 1 ? 'order' : 'orders'} to earn ${rupees(o.targetAmount)}` };
  const Icon = status.icon;
  return (
    <View style={[surface(colors), { padding: space.lg, marginBottom: space.lg }]}>
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        <View style={{ width: 44, height: 44, borderRadius: 14, backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center', marginRight: space.md }}>
          <Gift size={22} color={colors.primary} />
        </View>
        <View style={{ flex: 1 }}>
          <AppText variant="h2" numberOfLines={2}>{o.title}</AppText>
          {o.description ? <AppText variant="small" color="textSecondary" style={{ marginTop: 2 }} numberOfLines={3}>{o.description}</AppText> : null}
        </View>
        {showBusiness ? <VerticalBadge v={v} /> : null}
      </View>

      <View style={{ flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', marginTop: space.lg, marginBottom: space.sm }}>
        <View style={{ flexDirection: 'row', alignItems: 'flex-end' }}>
          <AppText variant="display" color="primary">{Math.min(done, target)}</AppText>
          <AppText variant="body" color="textSecondary" style={{ marginLeft: space.xs, marginBottom: 4 }}>{`/ ${target} orders`}</AppText>
        </View>
        <View style={{ alignItems: 'flex-end' }}>
          <AppText variant="caption" color="textMuted">REWARD</AppText>
          <AppText variant="h2" color="success">{rupees(o.targetAmount)}</AppText>
        </View>
      </View>
      <Bar value={target ? done / target : 0} color={o.achieved ? colors.success : undefined} />

      <View style={{ flexDirection: 'row', alignItems: 'flex-start', marginTop: space.md, padding: space.md, borderRadius: radius.md, backgroundColor: colors[`${status.tone}Light`] }}>
        <Icon size={18} color={colors[status.tone]} />
        <AppText variant="small" color="text" style={{ flex: 1, marginLeft: space.sm }}>{status.text}</AppText>
      </View>
      {o.validTill ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: space.sm }}>
          <Clock size={14} color={colors.textMuted} />
          <AppText variant="small" color="textMuted" style={{ marginLeft: 4 }}>{`Ends ${dateTimeLabel(o.validTill)}`}</AppText>
        </View>
      ) : null}
    </View>
  );
}

function IncentivesSkeleton() {
  const { colors } = useTheme();
  return (
    <View style={[surface(colors), { padding: space.lg }]}>
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        <Skeleton width={44} height={44} r={14} style={{ marginRight: space.md }} />
        <View style={{ flex: 1 }}><Skeleton width="70%" height={18} r={6} /><Skeleton width={60} height={11} r={6} style={{ marginTop: space.sm }} /></View>
      </View>
      <Skeleton width={140} height={34} r={8} style={{ marginTop: space.lg, marginBottom: space.sm }} />
      <Skeleton height={8} r={4} />
      {[0, 1, 2].map(i => <Skeleton key={i} height={48} r={radius.md} style={{ marginTop: space.md }} />)}
    </View>
  );
}

/**
 * Per business: GET /delivery/earning-addons/active (the admin's "deliver N orders, earn Rs X" offers, credited by the admin after
 * the target) and GET /delivery/incentives/current (a daily / weekly ladder, paid by the server at each step; null when none).
 */
export default function IncentivesScreen({ navigation }) {
  const { verticals } = useAuth();
  const [rows, setRows] = useState([]); // [{ v, offers, inc }]
  const [state, setState] = useState('loading');
  const [error, setError] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);

  const load = useCallback(async () => {
    // the offers are the main list; a ladder that fails to load does not hide them
    const rs = await eachVertical(verticals, async v => {
      const [offers, inc] = await Promise.all([fetchEarningOffers(v), fetchIncentive(v).catch(() => null)]);
      return { offers: Array.isArray(offers?.offers) ? offers.offers : [], inc: inc && Array.isArray(inc.tiers) && inc.tiers.length ? inc : null };
    });
    if (!live.current) return;
    if (!rs.length || rs.every(r => !r.ok)) { setError(rs.length ? rs[0].error : null); setState('error'); return; }
    setRows(rs.filter(r => r.ok).map(r => ({ v: r.v, ...r.value })));
    setState('ready');
  }, [verticals.join()]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { load(); }, [load]);
  const onRefresh = async () => { setRefreshing(true); await load(); if (live.current) setRefreshing(false); };

  return (
    <Screen title="Incentives" onBack={() => navigation.goBack()} refreshing={refreshing} onRefresh={onRefresh}>
      {state === 'loading' ? (
        <IncentivesSkeleton />
      ) : state === 'error' ? (
        <ErrorState offline={isOffline(error)} message={error ? errMsg(error) : 'Sign in to see your incentives.'} onRetry={() => { setState('loading'); load(); }} />
      ) : rows.every(r => !r.offers.length && !r.inc) ? (
        <EmptyState icon={Gift} title="No incentive running right now" message="When a bonus starts, it shows here with your progress. Pull down to check again." />
      ) : (
        rows.map(r => (
          <View key={r.v}>
            {r.offers.map(o => <OfferCard key={String(o.id)} v={r.v} o={o} showBusiness={verticals.length > 1} />)}
            {r.inc ? <IncentiveCard v={r.v} inc={r.inc} showBusiness={verticals.length > 1} /> : null}
          </View>
        ))
      )}
    </Screen>
  );
}
