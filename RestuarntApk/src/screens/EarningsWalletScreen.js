import statusLabel from '../utils/statusLabel';
import { TextInput as PaperInput } from 'react-native-paper';
import { Field } from './auth/ui';
import React, { useState, useMemo } from 'react';
import { View, StyleSheet, ScrollView, TouchableOpacity, Modal } from 'react-native';
import { fs, fw } from '../theme/typography';
import AppText, { AppTextInput } from '../components/AppText';
import {
  Wallet,
  ArrowUpRight,
  ArrowDownLeft,
  Building2,
  CheckCircle2,
  Clock,
  TrendingUp,
  Receipt,
  X,
  CreditCard,
  Link2,
} from 'lucide-react-native';
import { radius, shadow, useTheme } from '../theme';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import useKeyboardHeight from '../utils/useKeyboardHeight';
import { useRestaurant } from '../context/RestaurantContext';
import { Skeleton } from '../components/Skeleton';
import ReportFilter, { useReport } from '../components/ReportFilter';
import { ErrorBox, rupee, num } from '../components/ReportParts';
import { decimalOnly } from '../utils/inputRules';
import { ToastOverlay } from '../context/ToastContext';

// Rupees as shown: whole numbers plain, anything else with two decimals (never "279.9").
const rs = n => { const v = Number(n) || 0; return Number.isInteger(v) ? v.toLocaleString() : v.toFixed(2); };

export default function EarningsWalletScreen() {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const kb = useKeyboardHeight();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const { earnings, requestWithdrawal, profile, loaded, loadStatus } = useRestaurant();
  const report = useReport({ range: 'month', outlet: 'all' });
  const rt = report.data?.totals;
  const rOutlets = [...(report.data?.byOutlet || [])].sort((a, b) => (b.sales || 0) - (a.sales || 0));
  // Earnings arrive after the profile: until they have answered, show grey shapes instead of zeros.
  const ready = loaded.earnings && loadStatus !== 'loading';
  const [modalVisible, setModalVisible] = useState(false);
  const [amountInput, setAmountInput] = useState('');
  const [withdrawSuccess, setWithdrawSuccess] = useState(false);
  const [sending, setSending] = useState(false);
  const [amountErr, setAmountErr] = useState('');
  const changeAmount = t => { setAmountInput(decimalOnly(t, 7, 2)); setAmountErr(''); };

  const handleWithdraw = async () => {
    if (sending) return;
    const val = parseFloat(amountInput);
    if (!val || val <= 0) {
      setAmountErr(amountInput ? 'Enter an amount greater than 0.' : 'Enter the amount to withdraw.');
      return;
    }
    if (val > earnings.walletBalance) {
      setAmountErr(`Amount cannot be more than your balance of ₹${earnings.walletBalance.toLocaleString()}.`);
      return;
    }
    setSending(true);
    const success = await requestWithdrawal(val);
    setSending(false);
    if (success) {
      setAmountInput('');
      setModalVisible(false);
      setWithdrawSuccess(true);
      setTimeout(() => setWithdrawSuccess(false), 2500);
    }
  };

  return (
    <ScrollView style={styles.container} showsVerticalScrollIndicator={false}>
      {/* Wallet Balance Hero Card */}
      <View style={styles.walletHero}>
        <View style={styles.walletHeroTop}>
          <View>
            <AppText style={styles.walletLabel}>Available wallet balance</AppText>
            {ready ? (
              <AppText style={styles.walletAmount}>₹{earnings.walletBalance.toLocaleString()}</AppText>
            ) : (
              <Skeleton width={130} height={27} radius={6} style={{ marginTop: 4 }} />
            )}
          </View>
          <View style={styles.walletIconBox}>
            <Wallet color={colors.primary} size={28} />
          </View>
        </View>

        <View style={styles.pendingRow}>
          <Clock color={colors.warning} size={14} />
          {ready ? (
            <AppText style={styles.pendingText}>
              ₹{earnings.pendingSettlement.toLocaleString()} in a withdrawal request, waiting for the admin.
            </AppText>
          ) : (
            <Skeleton width={170} height={12} radius={4} />
          )}
        </View>

        {ready ? (
          <TouchableOpacity
            style={styles.withdrawBtn}
            onPress={() => setModalVisible(true)}
            activeOpacity={0.8}
          >
            <ArrowUpRight color={colors.white} size={18} />
            <AppText style={styles.withdrawBtnText}>Request withdrawal to bank</AppText>
          </TouchableOpacity>
        ) : (
          <Skeleton height={42} radius={radius.md} style={{ marginTop: 14 }} />
        )}
      </View>

      {/* Earnings for a chosen period and outlet */}
      <AppText style={styles.sectionTitle}>Earnings</AppText>
      <ReportFilter value={report.filter} onChange={report.setFilter} outlets={report.data?.outlets || []} />
      {report.status === 'loading' && <Skeleton height={150} radius={radius.md} style={{ marginBottom: 20 }} />}
      {report.status === 'error' && <View style={{ marginBottom: 20 }}><ErrorBox message={report.error} onRetry={report.reload} /></View>}
      {report.status === 'ready' && rt && (
        <View style={styles.periodCard}>
          <View style={styles.periodGrid}>
            <View style={styles.periodCell}>
              <AppText style={styles.breakdownLabel}>Gross sales</AppText>
              <AppText style={styles.periodValue}>{rupee(rt.sales)}</AppText>
            </View>
            <View style={styles.periodCell}>
              <AppText style={styles.breakdownLabel}>Orders</AppText>
              <AppText style={styles.periodValue}>{num(rt.orders)}</AppText>
            </View>
            <View style={styles.periodCell}>
              <AppText style={styles.breakdownLabel}>Commission</AppText>
              <AppText style={styles.periodValue}>{rupee(rt.commission)}</AppText>
            </View>
            {Math.abs(rt.other || 0) >= 0.01 && (
              <View style={styles.periodCell}>
                <AppText style={styles.breakdownLabel}>Packaging, tax & discounts</AppText>
                <AppText style={styles.periodValue}>{(rt.other > 0 ? '+' : '-') + rupee(Math.abs(rt.other))}</AppText>
              </View>
            )}
            <View style={styles.periodCell}>
              <AppText style={styles.breakdownLabel}>Your earnings</AppText>
              <AppText style={[styles.periodValue, { color: colors.success }]}>{rupee(rt.earnings)}</AppText>
            </View>
          </View>
          {rt.orders === 0 && <AppText style={styles.periodNote}>No delivered orders in this period.</AppText>}
          {rOutlets.map(o => (
            <View key={o.id} style={styles.periodOutlet}>
              <AppText style={styles.periodOutletName} numberOfLines={1}>{o.name}</AppText>
              <AppText style={styles.periodOutletVal}>{rupee(o.earnings)} <AppText style={styles.periodNote}>of {rupee(o.sales)}</AppText></AppText>
            </View>
          ))}
        </View>
      )}

      {/* Revenue Breakdown */}
      <AppText style={styles.sectionTitle}>Revenue Breakdown</AppText>
      <View style={styles.breakdownRow}>
        <View style={styles.breakdownCard}>
          <AppText style={styles.breakdownLabel}>Today</AppText>
          {ready ? (
            <>
              <AppText style={styles.breakdownValue}>₹{rs(earnings.todayEarnings)}</AppText>
              <AppText style={styles.breakdownSub}>From {earnings.todayOrders} {earnings.todayOrders === 1 ? 'order' : 'orders'}</AppText>
            </>
          ) : (
            <>
              <Skeleton width={56} height={14} radius={4} style={{ marginTop: 3 }} />
              <Skeleton width={64} height={11} radius={4} style={{ marginTop: 2 }} />
            </>
          )}
        </View>

        <View style={styles.breakdownCard}>
          <AppText style={styles.breakdownLabel}>This week</AppText>
          {ready ? (
            <AppText style={styles.breakdownValue}>₹{rs(earnings.thisWeekEarnings)}</AppText>
          ) : (
            <Skeleton width={56} height={14} radius={4} style={{ marginTop: 3 }} />
          )}
        </View>

        <View style={styles.breakdownCard}>
          <AppText style={styles.breakdownLabel}>This month</AppText>
          {ready ? (
            <AppText style={styles.breakdownValue}>₹{rs(earnings.thisMonthEarnings)}</AppText>
          ) : (
            <Skeleton width={56} height={14} radius={4} style={{ marginTop: 3 }} />
          )}
        </View>
      </View>

      {/* Linked Bank Account Card */}
      <AppText style={styles.sectionTitle}>Linked Settlement Account</AppText>
      <View style={styles.bankCard}>
        <View style={styles.bankTop}>
          <View style={styles.bankIcon}>
            <Building2 color={colors.text} size={20} />
          </View>
          {ready ? (
            <>
              <View style={{ flex: 1, marginLeft: 12 }}>
                <AppText style={styles.bankName}>{earnings.bankAccount.bankName}</AppText>
                <AppText style={styles.accountNumber}>{earnings.bankAccount.accountNumber}</AppText>
              </View>
              <View style={styles.verifiedTag}>
                <Link2 color={colors.success} size={14} />
                <AppText style={styles.verifiedText}>Linked</AppText>
              </View>
            </>
          ) : (
            <>
              <View style={{ flex: 1, marginLeft: 12 }}>
                <Skeleton width={110} height={13} radius={4} />
                <Skeleton width={80} height={12} radius={4} style={{ marginTop: 2 }} />
              </View>
              <Skeleton width={78} height={22} radius={radius.pill} />
            </>
          )}
        </View>

        <View style={styles.bankMeta}>
          {ready ? (
            <>
              <AppText style={styles.bankMetaItem}>IFSC: {earnings.bankAccount.ifsc}</AppText>
              <AppText style={styles.bankMetaItem}>A/C: {earnings.bankAccount.holderName}</AppText>
            </>
          ) : (
            <>
              <Skeleton width={90} height={11} radius={4} />
              <Skeleton width={100} height={11} radius={4} />
            </>
          )}
        </View>
      </View>

      {/* Recent Withdrawals */}
      <AppText style={styles.sectionTitle}>Recent Payouts / Withdrawals</AppText>
      <View style={styles.cardBox}>
        {!ready && [0, 1].map(i => (
          <View key={i} style={styles.payoutRow}>
            <View style={styles.payoutLeft}>
              <Skeleton width={30} height={30} radius={radius.sm} />
              <View style={{ marginLeft: 10 }}>
                <Skeleton width={120} height={12} radius={4} />
                <Skeleton width={80} height={11} radius={4} style={{ marginTop: 1 }} />
              </View>
            </View>
            <View style={{ alignItems: 'flex-end' }}>
              <Skeleton width={50} height={12} radius={4} />
              <Skeleton width={40} height={11} radius={4} style={{ marginTop: 2 }} />
            </View>
          </View>
        ))}
        {ready && earnings.recentWithdrawals.map((w) => (
          <View key={w.id} style={styles.payoutRow}>
            <View style={styles.payoutLeft}>
              <View style={styles.payoutIcon}>
                <ArrowUpRight color={colors.warning} size={16} />
              </View>
              <View style={{ marginLeft: 10 }}>
                <AppText style={styles.payoutId}>Withdrawal • {w.date}</AppText>
                {!!w.refId && <AppText style={styles.payoutRef}>Ref: {w.refId}</AppText>}
              </View>
            </View>

            <View style={{ alignItems: 'flex-end' }}>
              <AppText style={styles.payoutAmount}>₹{w.amount.toLocaleString()}</AppText>
              <AppText style={styles.payoutStatus}>{statusLabel(w.status)}</AppText>
            </View>
          </View>
        ))}
      </View>

      {/* Transaction Ledger */}
      <AppText style={styles.sectionTitle}>Recent Order Ledger</AppText>
      <View style={styles.cardBox}>
        {!ready && [0, 1, 2].map(i => (
          <View key={i} style={styles.ledgerRow}>
            <View style={styles.ledgerLeft}>
              <Skeleton width={32} height={32} radius={radius.sm} />
              <View style={{ marginLeft: 10 }}>
                <Skeleton width={140} height={12} radius={4} />
                <Skeleton width={70} height={11} radius={4} style={{ marginTop: 2 }} />
              </View>
            </View>
            <Skeleton width={52} height={13} radius={4} />
          </View>
        ))}
        {ready && earnings.recentTransactions.map((tx) => {
          const isCredit = tx.type === 'Credit';
          return (
            <View key={tx.id} style={styles.ledgerRow}>
              <View style={styles.ledgerLeft}>
                <View
                  style={[
                    styles.txIconBox,
                    isCredit ? { backgroundColor: colors.successLight } : { backgroundColor: colors.dangerLight },
                  ]}
                >
                  {isCredit ? (
                    <ArrowDownLeft color={colors.success} size={16} />
                  ) : (
                    <ArrowUpRight color={colors.danger} size={16} />
                  )}
                </View>
                <View style={{ marginLeft: 10 }}>
                  <AppText style={styles.txOrderId}>{tx.orderId} • {tx.note}</AppText>
                  <AppText style={styles.txDate}>{tx.date}</AppText>
                </View>
              </View>

              <AppText
                style={[
                  styles.txAmount,
                  isCredit ? { color: colors.success } : { color: colors.danger },
                ]}
              >
                {isCredit ? '+' : '-'}₹{tx.amount.toLocaleString()}
              </AppText>
            </View>
          );
        })}
      </View>

      <View style={{ height: 40 }} />

      {/* Withdrawal Modal */}
      <Modal statusBarTranslucent navigationBarTranslucent visible={modalVisible} animationType="slide" transparent>
        <View style={[styles.modalOverlay, { paddingBottom: kb }]}>
          <View style={[styles.modalSheet, { paddingBottom: (kb > 0 ? 0 : insets.bottom) + 20 }]}>
            <View style={styles.modalHeader}>
              <AppText style={styles.modalHeading}>Withdraw to Bank Account</AppText>
              <TouchableOpacity onPress={() => setModalVisible(false)}>
                <X color={colors.text} size={22} />
              </TouchableOpacity>
            </View>

            <AppText style={styles.sheetSub}>
              Available balance: <AppText style={{ color: colors.text, fontWeight: fw.bold }}>₹{earnings.walletBalance.toLocaleString()}</AppText>
            </AppText>

            <Field
              required
              label="Amount to withdraw"
              placeholder="e.g. 10000"
              left={<PaperInput.Affix text="₹" />}
              keyboardType="decimal-pad"
              maxLength={10}
              value={amountInput}
              onChangeText={changeAmount}
              error={amountErr}
            />

            <View style={styles.quickAmtRow}>
              {[5000, 10000, 20000, earnings.walletBalance].map((val, idx) => (
                <TouchableOpacity
                  key={idx}
                  style={styles.quickAmtBtn}
                  onPress={() => { setAmountInput(String(val)); setAmountErr(''); }}
                >
                  <AppText style={styles.quickAmtText}>
                    {val === earnings.walletBalance ? 'Full balance' : `₹${val.toLocaleString()}`}
                  </AppText>
                </TouchableOpacity>
              ))}
            </View>

            <View style={styles.bankVerifyNote}>
              <CheckCircle2 color={colors.success} size={16} />
              <AppText style={styles.bankVerifyText}>
                Funds will be deposited to {earnings.bankAccount.bankName} ({earnings.bankAccount.accountNumber}) once the admin approves the request.
              </AppText>
            </View>

            <TouchableOpacity
              style={styles.confirmWithdrawBtn}
              onPress={handleWithdraw}
              disabled={sending}
              activeOpacity={0.8}
            >
              <AppText style={styles.confirmWithdrawText}>{sending ? 'Sending...' : 'Confirm & transfer'}</AppText>
            </TouchableOpacity>
          </View>
        </View>
        <ToastOverlay />
      </Modal>

      {/* Success Modal */}
      <Modal statusBarTranslucent navigationBarTranslucent visible={withdrawSuccess} transparent animationType="fade">
        <View style={styles.successOverlay}>
          <View style={styles.successCard}>
            <CheckCircle2 color={colors.success} size={36} />
            <AppText style={styles.successTitle}>Transfer request placed!</AppText>
            <AppText style={styles.successDesc}>
              The settlement process has started. Bank reference will be updated shortly.
            </AppText>
          </View>
        </View>
        <ToastOverlay />
      </Modal>
    </ScrollView>
  );
}

const createStyles = colors => StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.bg,
    paddingHorizontal: 16,
    paddingTop: 14,
  },
  walletHero: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    padding: 18,
    borderWidth: 1,
    borderColor: colors.cardBorder,
    marginBottom: 20,
  },
  walletHeroTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  walletLabel: {
    color: colors.textSecondary,
    fontSize: fs.meta,
    fontWeight: fw.semibold,
    letterSpacing: 0.8,
  },
  walletAmount: {
    color: colors.text,
    fontSize: fs.title,
    fontWeight: fw.bold,
    marginTop: 4,
  },
  walletIconBox: {
    width: 48,
    height: 48,
    borderRadius: radius.md,
    backgroundColor: colors.primaryLight,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pendingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 10,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: colors.borderLight,
  },
  pendingText: {
    color: colors.warning,
    fontSize: fs.meta,
    fontWeight: fw.semibold,
  },
  withdrawBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.primary,
    borderRadius: radius.md,
    paddingVertical: 12,
    marginTop: 14,
    gap: 8,
  },
  withdrawBtnText: {
    color: colors.white,
    fontSize: fs.meta,
    fontWeight: fw.semibold,
  },
  periodCard: {
    backgroundColor: colors.surface,
    padding: 14,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.cardBorder,
    marginBottom: 20,
  },
  periodGrid: { flexDirection: 'row', flexWrap: 'wrap', rowGap: 14 },
  periodCell: { width: '50%' },
  periodValue: { color: colors.text, fontSize: fs.amount, fontWeight: fw.bold, marginTop: 3 },
  periodNote: { color: colors.textMuted, fontSize: fs.label, fontWeight: fw.medium, marginTop: 8 },
  periodOutlet: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    minHeight: 44,
    borderTopWidth: 1,
    borderTopColor: colors.borderLight,
    marginTop: 8,
  },
  periodOutletName: { color: colors.text, fontSize: fs.secondary, fontWeight: fw.semibold, flex: 1, marginRight: 8 },
  periodOutletVal: { color: colors.text, fontSize: fs.secondary, fontWeight: fw.semibold },
  sectionTitle: {
    color: colors.textMuted,
    fontSize: fs.meta,
    fontWeight: fw.semibold,
    letterSpacing: 0.8,
    marginBottom: 10,
  },
  breakdownRow: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: 20,
  },
  breakdownCard: {
    flex: 1,
    backgroundColor: colors.surface,
    padding: 12,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.cardBorder,
  },
  breakdownLabel: {
    color: colors.textSecondary,
    fontSize: fs.meta,
    fontWeight: fw.semibold,
  },
  breakdownValue: {
    color: colors.text,
    fontSize: fs.secondary,
    fontWeight: fw.semibold,
    marginTop: 3,
  },
  breakdownSub: {
    color: colors.textMuted,
    fontSize: fs.meta,
    marginTop: 2,
  },
  bankCard: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    padding: 14,
    borderWidth: 1,
    borderColor: colors.cardBorder,
    marginBottom: 20,
  },
  bankTop: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  bankIcon: {
    width: 38,
    height: 38,
    borderRadius: radius.sm,
    backgroundColor: colors.cardBg,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.cardBorder,
  },
  bankName: {
    color: colors.text,
    fontSize: fs.label,
    fontWeight: fw.semibold,
  },
  accountNumber: {
    color: colors.textSecondary,
    fontSize: fs.meta,
    marginTop: 2,
  },
  verifiedTag: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.successLight,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radius.pill,
    gap: 4,
  },
  verifiedText: {
    color: colors.success,
    fontSize: fs.meta,
    fontWeight: fw.semibold,
  },
  bankMeta: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginTop: 10,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: colors.borderLight,
  },
  bankMetaItem: {
    color: colors.textMuted,
    fontSize: fs.meta,
  },
  cardBox: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    padding: 12,
    borderWidth: 1,
    borderColor: colors.cardBorder,
    marginBottom: 20,
  },
  payoutRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderLight,
  },
  payoutLeft: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  payoutIcon: {
    width: 30,
    height: 30,
    borderRadius: radius.sm,
    backgroundColor: colors.cardBg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  payoutId: {
    color: colors.text,
    fontSize: fs.meta,
    fontWeight: fw.semibold,
  },
  payoutRef: {
    color: colors.textMuted,
    fontSize: fs.meta,
    marginTop: 1,
  },
  payoutAmount: {
    color: colors.text,
    fontSize: fs.meta,
    fontWeight: fw.semibold,
  },
  payoutStatus: {
    color: colors.success,
    fontSize: fs.meta,
    fontWeight: fw.semibold,
    marginTop: 2,
  },
  ledgerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderLight,
  },
  ledgerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
    paddingRight: 10,
  },
  txIconBox: {
    width: 32,
    height: 32,
    borderRadius: radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  txOrderId: {
    color: colors.text,
    fontSize: fs.meta,
    fontWeight: fw.semibold,
  },
  txDate: {
    color: colors.textMuted,
    fontSize: fs.meta,
    marginTop: 2,
  },
  txAmount: {
    fontSize: fs.label,
    fontWeight: fw.semibold,
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.7)',
    justifyContent: 'flex-end',
  },
  modalSheet: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    padding: 20,
  },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
  },
  modalHeading: {
    color: colors.text,
    fontSize: fs.body,
    fontWeight: fw.semibold,
  },
  sheetSub: {
    color: colors.textSecondary,
    fontSize: fs.meta,
    marginBottom: 16,
  },
  inputLabel: {
    color: colors.textSecondary,
    fontSize: fs.meta,
    fontWeight: fw.semibold,
    marginBottom: 8,
  },
  amountInput: {
    backgroundColor: colors.cardBg,
    borderRadius: radius.sm,
    paddingHorizontal: 14,
    paddingVertical: 12,
    color: colors.text,
    fontSize: fs.cardTitle,
    fontWeight: fw.semibold,
    borderWidth: 1,
    borderColor: colors.cardBorder,
  },
  quickAmtRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 10,
  },
  quickAmtBtn: {
    backgroundColor: colors.cardBg,
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.cardBorder,
  },
  quickAmtText: {
    color: colors.textSecondary,
    fontSize: fs.meta,
    fontWeight: fw.semibold,
  },
  bankVerifyNote: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: colors.successLight,
    padding: 10,
    borderRadius: radius.sm,
    marginTop: 14,
  },
  bankVerifyText: {
    color: colors.success,
    fontSize: fs.meta,
    fontWeight: fw.semibold,
    flex: 1,
  },
  confirmWithdrawBtn: {
    backgroundColor: colors.primary,
    borderRadius: radius.sm,
    paddingVertical: 13,
    alignItems: 'center',
    marginTop: 16,
    marginBottom: 20,
  },
  confirmWithdrawText: {
    color: colors.white,
    fontSize: fs.label,
    fontWeight: fw.semibold,
  },
  successOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.6)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  successCard: {
    backgroundColor: colors.surface,
    padding: 24,
    borderRadius: radius.md,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: colors.cardBorder,
    width: '80%',
  },
  successTitle: {
    color: colors.text,
    fontSize: fs.body,
    fontWeight: fw.semibold,
    marginTop: 10,
  },
  successDesc: {
    color: colors.textSecondary,
    fontSize: fs.meta,
    textAlign: 'center',
    marginTop: 4,
  },
});

