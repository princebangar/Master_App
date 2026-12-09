import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { View, StyleSheet, ScrollView, TouchableOpacity, RefreshControl } from 'react-native';
import AppText from '../components/AppText';
import { AlertCircle } from 'lucide-react-native';
import { radius, useTheme } from '../theme';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { fetchRules } from '../api/restaurant';
import { Skeleton, SkeletonScreen } from '../components/Skeleton';
import { fs, lh, fw } from '../theme/typography';

const money = n => `₹${Number(n || 0).toLocaleString('en-IN')}`;

function freeDeliveryText(fd) {
  if (!fd) return 'Set by the platform';
  if (fd.mode === 'inherit') return 'Follows the platform rule';
  if (fd.mode === 'off') return 'Not part of free delivery';
  if (fd.mode === 'custom') return `Free delivery within ${fd.maxDistanceKm} km on orders above ${money(fd.minOrderAmount)}, funded by the platform`;
  return 'Set by the platform';
}

const Row = ({ k, v, styles }) => (
  <View style={styles.row}>
    <AppText style={styles.rowK}>{k}</AppText>
    <AppText style={styles.rowV}>{v}</AppText>
  </View>
);

export default function RulesScreen() {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await fetchRules());
      setError('');
    } catch (e) {
      setError(e?.message || 'Could not load the rules.');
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

  if (loading) {
    return (
      <SkeletonScreen style={[styles.pad, { paddingBottom: insets.bottom + 24 }]} label="Loading rules">
        {[0, 1, 2, 3].map(i => <View key={i} style={{ marginBottom: 12 }}><Skeleton height={i === 0 ? 150 : 100} radius={radius.lg} /></View>)}
      </SkeletonScreen>
    );
  }

  if (error && !data) {
    return (
      <View style={[styles.center, { paddingBottom: insets.bottom }]}>
        <AlertCircle color={colors.danger} size={32} />
        <AppText style={styles.title}>Could not load</AppText>
        <AppText style={styles.muted}>{error}</AppText>
        <TouchableOpacity style={styles.btn} onPress={retry} accessibilityRole="button" accessibilityLabel="Try again">
          <AppText style={styles.btnText}>Try again</AppText>
        </TouchableOpacity>
      </View>
    );
  }

  const { commission, delivery, tax, payouts } = data || {};
  const ex = commission?.example;
  const km = delivery?.radius?.serviceRadiusKm;

  return (
    <ScrollView
      contentContainerStyle={[styles.pad, { paddingBottom: insets.bottom + 32 }]}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} colors={[colors.primary]} />}
    >
      <AppText style={styles.heading}>Commission & Payouts</AppText>

      <View style={styles.card}>
        <AppText style={styles.cardTitle}>What the Platform Charges</AppText>
        <AppText style={styles.big}>{commission?.percent ?? '-'}%</AppText>
        {!!commission?.label && <AppText style={styles.muted}>{commission.label}</AppText>}
        {!!ex && (
          <AppText style={styles.body}>On {money(ex.orderValue)} of food the platform keeps {money(ex.platformKeeps)} and you earn {money(ex.youEarn)}.</AppText>
        )}
        <AppText style={styles.muted}>Set by the admin; delivery fee, packaging and GST are settled separately - see Earnings & Reports.</AppText>
      </View>

      <View style={styles.card}>
        <AppText style={styles.cardTitle}>Delivery</AppText>
        <Row styles={styles} k="Your delivery radius" v={km != null ? `${km} km` : 'Set by the platform'} />
        <Row styles={styles} k="Free delivery" v={freeDeliveryText(delivery?.freeDelivery)} />
      </View>

      <View style={styles.card}>
        <AppText style={styles.cardTitle}>Tax</AppText>
        <Row styles={styles} k="Prices include GST" v={tax?.priceIncludesGst ? 'Yes' : 'No'} />
        <Row styles={styles} k="GST rate" v={tax?.gstRate != null ? `${tax.gstRate}%` : 'Set by the platform'} />
      </View>

      <View style={styles.card}>
        <AppText style={styles.cardTitle}>Payouts</AppText>
        <Row styles={styles} k="Minimum withdrawal" v={money(payouts?.minimumWithdrawal)} />
        <Row styles={styles} k="Withdrawals" v={payouts?.withdrawalsEnabled ? 'Open' : 'Closed right now'} />
        <Row styles={styles} k="After a bank change" v={`${payouts?.bankChangeHoldHours ?? 0}-hour hold on withdrawals`} />
        {payouts && !payouts.bankDetailsAdded && (
          <View style={styles.warn}><AppText style={styles.warnText}>Bank details are missing. Add them to withdraw.</AppText></View>
        )}
      </View>

      <AppText style={styles.muted}>These are set by the admin and cannot be changed in the app, except your delivery radius.</AppText>
    </ScrollView>
  );
}

const createStyles = colors => StyleSheet.create({
  pad: { padding: 16 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  heading: { color: colors.text, fontSize: fs.title, fontWeight: fw.bold, marginBottom: 12 },
  card: { backgroundColor: colors.cardBg, borderColor: colors.cardBorder, borderWidth: 1, borderRadius: radius.lg, padding: 16, marginBottom: 12 },
  cardTitle: { color: colors.text, fontSize: fs.cardTitle, fontWeight: fw.semibold, marginBottom: 8 },
  big: { color: colors.primary, fontSize: 36, fontWeight: fw.bold },
  body: { color: colors.text, fontSize: fs.body, marginTop: 8, lineHeight: lh.body },
  muted: { color: colors.textSecondary, fontSize: fs.secondary, marginTop: 6, lineHeight: lh.secondary },
  row: { paddingVertical: 8 },
  rowK: { color: colors.textSecondary, fontSize: fs.secondary },
  rowV: { color: colors.text, fontSize: fs.cardTitle, fontWeight: fw.semibold, marginTop: 2 },
  warn: { backgroundColor: colors.warningLight, borderRadius: radius.sm, padding: 10, marginTop: 8 },
  warnText: { color: colors.warning, fontSize: fs.secondary, fontWeight: fw.semibold },
  title: { color: colors.text, fontSize: fs.section, fontWeight: fw.semibold, marginTop: 10 },
  btn: { minHeight: 44, minWidth: 120, paddingHorizontal: 20, borderRadius: radius.md, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center', marginTop: 12 },
  btnText: { color: colors.white, fontSize: fs.cardTitle, fontWeight: fw.semibold },
});
