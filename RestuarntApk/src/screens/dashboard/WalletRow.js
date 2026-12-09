import React from 'react';
import { StyleSheet, TouchableOpacity, View } from 'react-native';
import AppText from '../../components/AppText';
import { Wallet } from 'lucide-react-native';
import { useTheme } from '../../theme';
import { useRestaurant } from '../../context/RestaurantContext';
import { Skeleton } from '../../components/Skeleton';
import { fs, fw } from '../../theme/typography';

const money = n => {
  const v = Number(n) || 0;
  const frac = !Number.isInteger(v);
  return `₹${v.toLocaleString('en-IN', { minimumFractionDigits: frac ? 2 : 0, maximumFractionDigits: frac ? 2 : 0 })}`;
};

/** Wallet balance with today's money under it; the button opens Earnings & Wallet (Withdraw once the minimum is reached). */
export default function WalletRow({ onNavigate }) {
  const { colors } = useTheme();
  const { earnings, loaded, loadStatus } = useRestaurant();
  const pending = loadStatus === 'loading' || !loaded.earnings;
  const e = earnings || {};
  const wallet = e.walletBalance || 0;
  const canWithdraw = wallet > 0 && wallet >= (e.minimumWithdrawal || 0);
  const today = e.todayOrders > 0
    ? `Today ${money(e.todayEarnings)} · ${e.todayOrders} ${e.todayOrders === 1 ? 'order' : 'orders'}`
    : 'No orders yet today';

  return (
    <View style={[styles.card, { backgroundColor: colors.cardBg, borderColor: colors.cardBorder }]}>
      <View style={[styles.icon, { backgroundColor: colors.primaryLight }]}>
        <Wallet color={colors.primary} size={24} />
      </View>
      <View style={{ flex: 1 }}>
        <AppText style={[styles.label, { color: colors.textSecondary }]}>Wallet balance</AppText>
        {pending ? (
          <Skeleton width={90} height={24} radius={6} style={{ marginTop: 4 }} />
        ) : (
          <AppText style={[styles.amount, { color: colors.text }]} numberOfLines={1}>{money(wallet)}</AppText>
        )}
        {!pending && <AppText style={[styles.today, { color: colors.textMuted }]} numberOfLines={1}>{today}</AppText>}
      </View>
      <TouchableOpacity
        style={[styles.btn, { backgroundColor: colors.primary }]}
        onPress={() => onNavigate && onNavigate('earnings')}
        activeOpacity={0.85}
        accessibilityRole="button"
        accessibilityLabel={canWithdraw ? 'Withdraw from wallet' : 'Open wallet and earnings'}
      >
        <AppText style={styles.btnText}>{canWithdraw ? 'Withdraw' : 'Wallet'}</AppText>
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { flexDirection: 'row', alignItems: 'center', gap: 12, borderRadius: 20, borderWidth: 1, padding: 14, marginBottom: 14 },
  icon: { width: 48, height: 48, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  label: { fontSize: fs.body, fontWeight: fw.semibold },
  amount: { fontSize: fs.title, fontWeight: fw.bold, letterSpacing: -0.4 },
  today: { fontSize: fs.secondary, fontWeight: fw.semibold, marginTop: 1 },
  btn: { height: 42, paddingHorizontal: 20, borderRadius: 21, alignItems: 'center', justifyContent: 'center' },
  btnText: { color: '#FFFFFF', fontSize: fs.cardTitle, fontWeight: fw.semibold },
});
