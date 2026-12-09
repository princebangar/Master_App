import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Share, View } from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import { BadgeCheck, Gift, Share2, UserPlus, Wallet } from 'lucide-react-native';
import { radius, shadows, space, useTheme } from '../../theme';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import { fetchReferral } from '../../api/rider';
import { rupees } from '../../utils/format';
import AppText from '../../components/AppText';
import Button from '../../components/Button';
import Screen from '../../components/Screen';
import { ErrorState, Skeleton } from '../../components/States';
import { eachVertical, errMsg, isOffline } from './profileKit';

const surface = colors => ({ backgroundColor: colors.cardBg, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.cardBorder, ...shadows.card });

function Stat({ icon: Icon, tone, label, value, valueColor }) {
  const { colors } = useTheme();
  return (
    <View style={[surface(colors), { flex: 1, padding: space.md }]}>
      <View style={{ width: 38, height: 38, borderRadius: 12, backgroundColor: colors[`${tone}Light`], alignItems: 'center', justifyContent: 'center', marginBottom: space.sm }}>
        <Icon size={19} color={colors[tone]} />
      </View>
      <AppText variant="h1" color={valueColor || 'text'} numberOfLines={1}>{value}</AppText>
      <AppText variant="caption" color="textMuted">{label}</AppText>
    </View>
  );
}

function Step({ n, icon: Icon, title, text, last }) {
  const { colors } = useTheme();
  return (
    <View style={{ flexDirection: 'row' }}>
      <View style={{ alignItems: 'center', marginRight: space.md }}>
        <View style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center' }}>
          <Icon size={19} color={colors.primary} />
        </View>
        {last ? null : <View style={{ width: 2, flex: 1, minHeight: 16, backgroundColor: colors.borderLight, marginVertical: 2 }} />}
      </View>
      <View style={{ flex: 1, paddingBottom: last ? 0 : space.md }}>
        <AppText variant="bodyStrong">{`${n}. ${title}`}</AppText>
        <AppText variant="small" color="textSecondary" style={{ marginTop: 2 }}>{text}</AppText>
      </View>
    </View>
  );
}

/** Same blocks as the real screen (hero, two stats, code card), so nothing jumps when the data arrives. */
function ReferralSkeleton() {
  const { colors } = useTheme();
  return (
    <View>
      <Skeleton height={150} r={radius.xl} style={{ marginBottom: space.lg }} />
      <View style={{ flexDirection: 'row', marginBottom: space.lg }}>
        <View style={[surface(colors), { flex: 1, padding: space.md, marginRight: space.md }]}>
          <Skeleton width={38} height={38} r={12} style={{ marginBottom: space.sm }} /><Skeleton width={50} height={24} r={6} /><Skeleton width={110} height={11} r={6} style={{ marginTop: space.sm }} />
        </View>
        <View style={[surface(colors), { flex: 1, padding: space.md }]}>
          <Skeleton width={38} height={38} r={12} style={{ marginBottom: space.sm }} /><Skeleton width={70} height={24} r={6} /><Skeleton width={110} height={11} r={6} style={{ marginTop: space.sm }} />
        </View>
      </View>
      <View style={[surface(colors), { padding: space.lg }]}>
        <Skeleton width={90} height={11} r={6} />
        <Skeleton height={84} r={radius.md} style={{ marginVertical: space.md }} />
        <Skeleton height={52} r={radius.pill} />
      </View>
    </View>
  );
}

/** GET /delivery/referrals/stats per business -> stats { rewardAmount, totalReferrals, referralCode, referralCount, totalReferralEarnings }. */
export default function ReferralScreen({ navigation }) {
  const { colors, headerGradient } = useTheme();
  const { toast } = useToast();
  const { verticals, profiles } = useAuth();
  const [rows, setRows] = useState([]); // [{ v, code, reward, total, rewarded, earnings }]
  const [state, setState] = useState('loading');
  const [error, setError] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);

  const load = useCallback(async () => {
    const rs = await eachVertical(verticals, v => fetchReferral(v));
    if (!live.current) return;
    if (!rs.length || rs.every(r => !r.ok)) { setError(rs.length ? rs[0].error : null); setState('error'); return; }
    setRows(rs.filter(r => r.ok).map(r => {
      const s = (r.value && r.value.stats) || r.value || {};
      return {
        v: r.v, code: s.referralCode || profiles[r.v]?.referralCode || '', reward: Number(s.rewardAmount) || 0,
        total: Number(s.totalReferrals) || 0, rewarded: Number(s.referralCount) || 0, earnings: Number(s.totalReferralEarnings) || 0,
      };
    }));
    setState('ready');
  }, [verticals.join()]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { load(); }, [load]);
  const onRefresh = async () => { setRefreshing(true); await load(); if (live.current) setRefreshing(false); };

  const share = async c => {
    try {
      await Share.share({ message: `Deliver with Aodo and earn on every trip. Use my referral code ${c} when you sign up as a delivery partner.` });
    } catch (e) {
      toast({ type: 'error', title: 'Could not open share', message: errMsg(e) });
    }
  };

  const top = rows.find(r => r.reward > 0);
  const totalEarn = rows.reduce((n, r) => n + r.earnings, 0);
  const totalRef = rows.reduce((n, r) => n + r.rewarded, 0);
  const totalJoined = rows.reduce((n, r) => n + r.total, 0);
  const code = (rows.find(r => r.code) || {}).code || '';

  return (
    <Screen title="Refer & Earn" onBack={() => navigation.goBack()} refreshing={refreshing} onRefresh={onRefresh}>
      {state === 'loading' ? (
        <ReferralSkeleton />
      ) : state === 'error' ? (
        <ErrorState offline={isOffline(error)} message={error ? errMsg(error) : 'Sign in to see your referrals.'} onRetry={() => { setState('loading'); load(); }} />
      ) : (
        <>
          <LinearGradient colors={headerGradient} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={{ borderRadius: radius.xl, padding: space.xl, marginBottom: space.lg, overflow: 'hidden', ...shadows.card }}>
            <View style={{ position: 'absolute', right: -28, top: -28, width: 130, height: 130, borderRadius: 65, backgroundColor: 'rgba(255,255,255,0.10)' }} />
            <View style={{ position: 'absolute', right: 30, bottom: -40, width: 90, height: 90, borderRadius: 45, backgroundColor: 'rgba(255,255,255,0.08)' }} />
            <View style={{ width: 48, height: 48, borderRadius: 16, backgroundColor: 'rgba(255,255,255,0.2)', alignItems: 'center', justifyContent: 'center', marginBottom: space.md }}>
              <Gift size={24} color="#FFFFFF" />
            </View>
            <AppText variant="h1" color="#FFFFFF">{top ? `Earn ${rupees(top.reward)} per rider` : 'Invite riders, earn rewards'}</AppText>
            <AppText variant="small" color="rgba(255,255,255,0.85)" style={{ marginTop: space.xs }}>
              Share your code. When your friend joins and is approved, {top ? `${rupees(top.reward)} goes` : 'your reward goes'} straight to your wallet.
            </AppText>
          </LinearGradient>

          <View style={{ flexDirection: 'row', marginBottom: space.lg }}>
            <View style={{ flex: 1, marginRight: space.md, flexDirection: 'row' }}>
              <Stat icon={BadgeCheck} tone="primary" label="Rewarded referrals" value={String(totalRef)} />
            </View>
            <View style={{ flex: 1, flexDirection: 'row' }}>
              <Stat icon={Wallet} tone="success" label="Referral earnings" value={rupees(totalEarn)} valueColor="success" />
            </View>
          </View>

          {/* One code for the rider, whatever businesses they deliver for. */}
          <View style={[surface(colors), { padding: space.lg, marginBottom: space.lg }]}>
            <View style={{ flexDirection: 'row', alignItems: 'center' }}>
              <AppText variant="bodyStrong" style={{ flex: 1 }}>Your referral code</AppText>
              <View style={{ backgroundColor: colors.borderLight, borderRadius: radius.pill, paddingHorizontal: space.sm + 2, paddingVertical: 3 }}>
                <AppText variant="caption" color="textSecondary">{totalJoined} joined</AppText>
              </View>
            </View>
            {code ? (
              <>
                <View style={{ alignItems: 'center', paddingVertical: space.xl, marginVertical: space.md, borderRadius: radius.lg, borderWidth: 1.5, borderStyle: 'dashed', borderColor: colors.primary, backgroundColor: colors.primaryLight }}>
                  <AppText variant="display" color="primary" selectable style={{ letterSpacing: 3 }}>{code}</AppText>
                  <AppText variant="caption" color="textSecondary" style={{ marginTop: space.xs }}>Press and hold the code to copy it</AppText>
                </View>
                <Button title="Share my code" icon={Share2} onPress={() => share(code)} />
              </>
            ) : (
              <AppText variant="small" color="textSecondary" style={{ marginTop: space.md }}>Your referral code is not ready yet. Pull down to refresh.</AppText>
            )}
          </View>

          <View style={[surface(colors), { padding: space.lg }]}>
            <AppText variant="bodyStrong" style={{ marginBottom: space.md }}>How it works</AppText>
            <Step n={1} icon={Share2} title="Share your code" text="Send it to a friend who wants to deliver with Aodo." />
            <Step n={2} icon={UserPlus} title="They sign up" text="Your friend enters your code when registering as a delivery partner." />
            <Step n={3} icon={Wallet} title="You get paid" text="Once our team approves them, the reward is added to your wallet." last />
          </View>
        </>
      )}
    </Screen>
  );
}
