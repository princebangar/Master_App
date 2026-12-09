import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useVocab } from '../utils/vertical';
import { View, StyleSheet, ScrollView, TouchableOpacity, RefreshControl, Share } from 'react-native';
import { fs, fw } from '../theme/typography';
import AppText from '../components/AppText';
import { Share2, Gift, AlertCircle, Users } from 'lucide-react-native';
import { radius, useTheme } from '../theme';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { fetchReferral } from '../api/restaurant';
import { Skeleton, SkeletonScreen } from '../components/Skeleton';

const REASONS = {
  reward_disabled: 'Rewards were off',
  limit_reached: 'Limit reached',
  same_owner: 'Same owner',
  phone_already_rewarded: 'Already rewarded',
};

const money = n => `₹${Number(n || 0).toLocaleString('en-IN')}`;
const day = d => {
  const t = d ? new Date(d) : null;
  return t && !isNaN(t) ? t.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
};

export default function ReferralScreen() {
  const { colors } = useTheme();
  const { isQc, Outlet } = useVocab();
  const insets = useSafeAreaInsets();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await fetchReferral());
      setError('');
    } catch (e) {
      setError(e?.message || 'Could not load your referrals.');
    }
  }, []);

  useEffect(() => {
    let live = true;
    load().finally(() => live && setLoading(false));
    return () => { live = false; };
  }, [load]);

  const retry = async () => {
    setLoading(true);
    await load();
    setLoading(false);
  };
  const onRefresh = async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  };

  const share = () => {
    if (!data?.code) return;
    Share.share({ message: `Join me as a ${isQc ? 'store' : 'restaurant'} partner. Use my code ${data.code} when you sign up.` }).catch(() => {});
  };

  const chip = r => {
    if (r.status === 'rejected') return { text: 'Not approved', bg: colors.warningLight, fg: colors.warning };
    if (r.rewardStatus === 'credited') return { text: `Reward credited ${money(r.reward)}`, bg: colors.successLight, fg: colors.success };
    if (r.rewardStatus === 'rejected') return { text: 'Not rewarded', bg: colors.warningLight, fg: colors.warning };
    if (r.rewardStatus === 'pending') return { text: 'Reward pending', bg: colors.surface, fg: colors.textSecondary };
    return { text: 'Waiting for approval', bg: colors.surface, fg: colors.textSecondary };
  };

  if (loading) {
    return (
      <SkeletonScreen style={[styles.pad, { paddingBottom: insets.bottom + 24 }]} label="Loading referrals">
        <Skeleton height={170} radius={radius.lg} />
        <View style={{ flexDirection: 'row', marginTop: 12 }}>
          {[0, 1, 2].map(i => <View key={i} style={{ flex: 1, marginRight: i < 2 ? 8 : 0 }}><Skeleton height={64} radius={radius.md} /></View>)}
        </View>
        {[0, 1, 2].map(i => <View key={i} style={{ marginTop: 12 }}><Skeleton height={72} radius={radius.md} /></View>)}
      </SkeletonScreen>
    );
  }

  if (error && !data) {
    return (
      <View style={[styles.center, { paddingBottom: insets.bottom }]}>
        <AlertCircle color={colors.danger} size={32} />
        <AppText style={styles.stateTitle}>Could not load</AppText>
        <AppText style={styles.stateText}>{error}</AppText>
        <TouchableOpacity style={styles.btn} onPress={retry} accessibilityRole="button" accessibilityLabel="Try again">
          <AppText style={styles.btnText}>Try again</AppText>
        </TouchableOpacity>
      </View>
    );
  }

  const reward = Number(data?.reward) || 0;
  const limit = Number(data?.limit) || 0;
  const stats = data?.stats || {};
  const list = data?.referrals || [];

  return (
    <ScrollView
      contentContainerStyle={[styles.pad, { paddingBottom: insets.bottom + 32 }]}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} colors={[colors.primary]} />}
    >
      <View style={styles.hero}>
        <Gift color={colors.primary} size={22} />
        <AppText style={styles.heroLabel}>Your referral code</AppText>
        <AppText style={styles.code} selectable accessibilityLabel={`Your referral code is ${data?.code || ''}`}>{data?.code || '-'}</AppText>
        <AppText style={styles.heroNote}>
          {reward > 0
            ? `You earn ${money(reward)} when a friend you refer is approved${limit > 0 ? `, up to ${limit} friends` : ''}.`
            : 'Rewards are not switched on right now.'}
        </AppText>
        <TouchableOpacity style={styles.btn} onPress={share} accessibilityRole="button" accessibilityLabel="Share your referral code">
          <Share2 color={colors.white} size={18} />
          <AppText style={[styles.btnText, { marginLeft: 8 }]}>Share</AppText>
        </TouchableOpacity>
      </View>

      <View style={styles.statsRow}>
        {[['Invited', stats.invited || 0], ['Approved', stats.approved || 0], ['Earned', money(stats.earned)]].map(([k, v], i) => (
          <View key={k} style={[styles.stat, i < 2 && { marginRight: 8 }]}>
            <AppText style={styles.statValue}>{v}</AppText>
            <AppText style={styles.statLabel}>{k}</AppText>
          </View>
        ))}
      </View>

      <AppText style={styles.section}>Friends You Invited</AppText>
      {list.length === 0 ? (
        <View style={styles.empty}>
          <Users color={colors.textSecondary} size={28} />
          <AppText style={styles.stateTitle}>No one invited yet</AppText>
          <AppText style={styles.stateText}>{`Share your code with another ${isQc ? 'store' : 'restaurant'} owner to get started.`}</AppText>
        </View>
      ) : (
        list.map((r, i) => {
          const c = chip(r);
          const why = r.rewardStatus === 'rejected' ? REASONS[r.reason] : '';
          return (
            <View key={r.id || i} style={styles.row}>
              <View style={{ flex: 1 }}>
                <AppText style={styles.name} numberOfLines={1}>{r.name || (isQc ? 'Store' : 'Restaurant')}</AppText>
                <AppText style={styles.date}>{day(r.date)}</AppText>
                {!!why && <AppText style={styles.date}>{why}</AppText>}
              </View>
              <View style={[styles.chip, { backgroundColor: c.bg }]}>
                <AppText style={[styles.chipText, { color: c.fg }]}>{c.text}</AppText>
              </View>
            </View>
          );
        })
      )}
    </ScrollView>
  );
}

const createStyles = colors => StyleSheet.create({
  pad: { padding: 16 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  hero: { backgroundColor: colors.cardBg, borderColor: colors.cardBorder, borderWidth: 1, borderRadius: radius.lg, padding: 20, alignItems: 'center' },
  heroLabel: { color: colors.textSecondary, fontSize: fs.secondary, fontWeight: fw.semibold, marginTop: 8 },
  code: { color: colors.text, fontSize: 34, fontWeight: fw.bold, letterSpacing: 3, marginVertical: 6 },
  heroNote: { color: colors.textSecondary, fontSize: fs.body, textAlign: 'center', marginBottom: 14 },
  btn: { minHeight: 44, minWidth: 120, paddingHorizontal: 20, borderRadius: radius.md, backgroundColor: colors.primary, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', marginTop: 8 },
  btnText: { color: colors.white, fontSize: fs.cardTitle, fontWeight: fw.semibold },
  statsRow: { flexDirection: 'row', marginTop: 12 },
  stat: { flex: 1, backgroundColor: colors.cardBg, borderColor: colors.cardBorder, borderWidth: 1, borderRadius: radius.md, paddingVertical: 12, alignItems: 'center' },
  statValue: { color: colors.text, fontSize: fs.amount, fontWeight: fw.bold },
  statLabel: { color: colors.textSecondary, fontSize: fs.label, marginTop: 2 },
  section: { color: colors.text, fontSize: fs.cardTitle, fontWeight: fw.semibold, marginTop: 20, marginBottom: 8 },
  row: { flexDirection: 'row', alignItems: 'center', backgroundColor: colors.cardBg, borderColor: colors.cardBorder, borderWidth: 1, borderRadius: radius.md, padding: 12, marginBottom: 8, minHeight: 56 },
  name: { color: colors.text, fontSize: fs.cardTitle, fontWeight: fw.semibold },
  date: { color: colors.textSecondary, fontSize: fs.label, marginTop: 2 },
  chip: { borderRadius: radius.pill, paddingHorizontal: 10, paddingVertical: 5, marginLeft: 8, maxWidth: '45%' },
  chipText: { fontSize: fs.label, fontWeight: fw.semibold },
  empty: { alignItems: 'center', padding: 24 },
  stateTitle: { color: colors.text, fontSize: fs.section, fontWeight: fw.semibold, marginTop: 10 },
  stateText: { color: colors.textSecondary, fontSize: fs.body, textAlign: 'center', marginTop: 4, marginBottom: 8 },
});
