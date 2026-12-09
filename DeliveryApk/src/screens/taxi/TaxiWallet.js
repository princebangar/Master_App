import React, { useCallback, useRef, useState } from 'react';
import { View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { ArrowDownLeft, ArrowUpRight, Landmark, TriangleAlert } from 'lucide-react-native';
import { radius, space, useTheme } from '../../theme';
import { cancelTaxiWithdrawal, fetchTaxiWallet, requestTaxiWithdrawal } from '../../api/taxi';
import { dateTimeLabel, rupees } from '../../utils/format';
import { errorText } from '../../utils/errorText';
import { useToast } from '../../context/ToastContext';
import AppText from '../../components/AppText';
import Badge from '../../components/Badge';
import Button from '../../components/Button';
import Card from '../../components/Card';
import Field from '../../components/Field';
import Screen from '../../components/Screen';
import Sheet from '../../components/Sheet';
import { EmptyState, ErrorState, Skeleton } from '../../components/States';

const newKey = () => `wd-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
const TONE = { pending: 'warning', approved: 'info', paid: 'success', rejected: 'danger', cancelled: 'neutral' };

/** The taxi driver's money: balance, cash in hand, payouts and the ledger. */
export default function TaxiWallet() {
  const { colors } = useTheme();
  const { toast } = useToast();
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({ amount: '', holder: '', number: '', ifsc: '', bank: '' });
  const [formError, setFormError] = useState('');
  const keyRef = useRef(newKey());

  const load = useCallback(async () => {
    try { setData(await fetchTaxiWallet()); setError(null); } catch (e) { setError(e); }
  }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  const refresh = async () => { setRefreshing(true); await load(); setRefreshing(false); };

  const w = data?.wallet || {};
  const minPayout = Number(data?.settings?.minimum_wallet_amount_for_transfer || 100);
  const requests = data?.withdrawalRequests || [];
  const balance = Number(w.balance) || 0;
  const negative = balance < 0;

  const submit = async () => {
    if (busy) return;
    const amount = Number(form.amount);
    if (!(amount >= minPayout)) { setFormError(`The minimum payout is ${rupees(minPayout)}.`); return; }
    if (amount > balance) { setFormError('That is more than your balance.'); return; }
    if (!form.holder.trim() || form.number.trim().length < 6 || !/^[A-Za-z]{4}0[A-Za-z0-9]{6}$/.test(form.ifsc.trim())) { setFormError('Enter the account holder, the account number and a valid IFSC.'); return; }
    setBusy(true); setFormError('');
    try {
      await requestTaxiWithdrawal({ amount, payment_method: 'bank_transfer', payment_details: { account_holder: form.holder.trim(), account_number: form.number.trim(), ifsc: form.ifsc.trim().toUpperCase(), bank_name: form.bank.trim() } }, keyRef.current);
      keyRef.current = newKey();
      setOpen(false); setForm(f => ({ ...f, amount: '' }));
      toast({ type: 'success', title: 'Payout requested', message: 'We will pay it to your bank account.' });
      load();
    } catch (e) { setFormError(errorText(e, 'Could not send the request.')); } finally { setBusy(false); }
  };
  const cancel = async id => {
    try { await cancelTaxiWithdrawal(id); toast({ type: 'success', title: 'Request cancelled' }); load(); } catch (e) { toast({ type: 'error', title: 'Could not cancel', message: errorText(e) }); }
  };

  return (
    <Screen brandBar title="Wallet" subtitle="Your balance and payouts" refreshing={refreshing} onRefresh={refresh}>
      {!data && !error ? <><Skeleton height={120} r={radius.lg} /><Skeleton height={60} style={{ marginTop: space.md }} /></> : null}
      {error && !data ? <ErrorState offline={error.status === 0} message={errorText(error)} onRetry={load} /> : null}
      {data ? (
        <>
          <Card style={{ marginBottom: space.md }}>
            <AppText variant="small" color="textSecondary">Balance</AppText>
            <AppText variant="h1" color={negative ? 'danger' : 'text'}>{negative ? '-' : ''}{rupees(Math.abs(balance))}</AppText>
            <View style={{ flexDirection: 'row', marginTop: space.md }}>
              <View style={{ flex: 1 }}><AppText variant="caption" color="textMuted">CASH IN HAND</AppText><AppText variant="bodyStrong">{rupees(w.cashInHand)}</AppText></View>
              <View style={{ flex: 1 }}><AppText variant="caption" color="textMuted">CASH LIMIT LEFT</AppText><AppText variant="bodyStrong">{rupees(w.availableCashLimit)}</AppText></View>
            </View>
            {negative ? (
              <View style={{ flexDirection: 'row', backgroundColor: colors.warningLight, borderRadius: radius.md, padding: space.md, marginTop: space.md }}>
                <TriangleAlert size={18} color={colors.warning} style={{ marginRight: space.sm, marginTop: 2 }} />
                <AppText variant="small" style={{ flex: 1 }}>Your balance is below zero because of commission on cash rides. Online rides add to it again. Ask support if you want to clear it sooner.</AppText>
              </View>
            ) : null}
            {w.isBlocked ? <Badge label={w.blockMessage || 'Blocked'} tone="danger" style={{ marginTop: space.md }} /> : null}
            <Button title="Request payout" style={{ marginTop: space.lg }} disabled={balance < minPayout} onPress={() => { setFormError(''); setOpen(true); }} />
            {balance < minPayout ? <AppText variant="caption" color="textMuted" style={{ marginTop: space.xs }}>You can request a payout from {rupees(minPayout)}.</AppText> : null}
          </Card>

          <View style={{ flexDirection: 'row', marginBottom: space.md }}>
            <Card style={{ flex: 1, marginRight: space.sm }}><AppText variant="small" color="textSecondary">Online earnings</AppText><AppText variant="h3">{rupees(data.summary?.onlineRideEarnings)}</AppText></Card>
            <Card style={{ flex: 1, marginLeft: space.sm }}><AppText variant="small" color="textSecondary">Tips</AppText><AppText variant="h3">{rupees(data.summary?.totalTips)}</AppText></Card>
          </View>

          {requests.length ? (
            <>
              <AppText variant="h3" style={{ marginBottom: space.sm }}>Payout requests</AppText>
              {requests.map(r => (
                <Card key={r.id || r._id} style={{ marginBottom: space.sm }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                    <Landmark size={20} color={colors.textSecondary} />
                    <View style={{ flex: 1, marginLeft: space.md }}>
                      <AppText variant="bodyStrong">{rupees(r.amount)}</AppText>
                      <AppText variant="small" color="textSecondary">{dateTimeLabel(r.createdAt || r.requestedAt)}</AppText>
                      {r.status === 'rejected' && r.reason ? <AppText variant="small" color="danger">{r.reason}</AppText> : null}
                    </View>
                    <Badge label={String(r.status)} tone={TONE[r.status] || 'neutral'} />
                  </View>
                  {r.status === 'pending' ? <Button title="Cancel request" variant="ghost" size="md" full={false} style={{ marginTop: space.sm, alignSelf: 'flex-start' }} onPress={() => cancel(r.id || r._id)} /> : null}
                </Card>
              ))}
            </>
          ) : null}

          <AppText variant="h3" style={{ marginTop: space.md, marginBottom: space.sm }}>Recent activity</AppText>
          {(data.transactions || []).length === 0 ? <EmptyState icon={ArrowDownLeft} title="No activity yet" message="Your earnings, commission and payouts will show up here." /> : null}
          {(data.transactions || []).map(t => {
            const credit = t.kind === 'credit';
            const Icon = credit ? ArrowDownLeft : ArrowUpRight;
            return (
              <View key={t.id || t._id} style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: space.md, borderBottomWidth: 1, borderBottomColor: colors.borderLight }}>
                <View style={{ width: 40, height: 40, borderRadius: radius.md, backgroundColor: credit ? colors.successLight : colors.dangerLight, alignItems: 'center', justifyContent: 'center', marginRight: space.md }}><Icon size={20} color={credit ? colors.success : colors.danger} /></View>
                <View style={{ flex: 1 }}>
                  <AppText variant="bodyStrong" numberOfLines={2}>{t.title || t.description || 'Wallet movement'}</AppText>
                  <AppText variant="small" color="textSecondary">{dateTimeLabel(t.createdAt)}</AppText>
                </View>
                <AppText variant="bodyStrong" color={credit ? 'success' : 'danger'}>{credit ? '+' : '-'}{rupees(t.amount)}</AppText>
              </View>
            );
          })}
        </>
      ) : null}

      <Sheet visible={open} onClose={() => !busy && setOpen(false)} title="Request a payout" subtitle={`Available ${rupees(balance)}`} footer={<Button title="Send request" loading={busy} loadingTitle="Sending…" onPress={submit} />}>
        {formError ? <AppText variant="small" color="danger" style={{ marginBottom: space.md }}>{formError}</AppText> : null}
        <Field label="Amount" kind="amount" prefix="₹" value={form.amount} onChangeText={t => setForm(f => ({ ...f, amount: t }))} editable={!busy} />
        <Field label="Account holder" value={form.holder} onChangeText={t => setForm(f => ({ ...f, holder: t }))} editable={!busy} autoCapitalize="words" />
        <Field label="Account number" kind="account" value={form.number} onChangeText={t => setForm(f => ({ ...f, number: t }))} editable={!busy} />
        <Field label="IFSC" kind="ifsc" value={form.ifsc} onChangeText={t => setForm(f => ({ ...f, ifsc: t }))} editable={!busy} />
        <Field label="Bank name" value={form.bank} onChangeText={t => setForm(f => ({ ...f, bank: t }))} editable={!busy} />
      </Sheet>
    </Screen>
  );
}
