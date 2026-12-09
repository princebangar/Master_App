import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import { AlertTriangle, CheckCircle2, Landmark, Info } from 'lucide-react-native';
import { radius, space, useTheme } from '../../theme';
import { maskAccount, num, rupees } from '../../utils/format';
import { amountOnly } from '../../utils/inputRules';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import { fetchProfile, fetchWallet, withdraw } from '../../api/rider';
import { mapProfile } from '../../api/mappers';
import AppText from '../../components/AppText';
import Badge from '../../components/Badge';
import Button from '../../components/Button';
import Card from '../../components/Card';
import Field from '../../components/Field';
import OfflineBanner from '../../components/OfflineBanner';
import Pressable from '../../components/Pressable';
import Screen from '../../components/Screen';
import { ErrorState, Skeleton } from '../../components/States';
import { VLABEL, isOffline, markWalletStale, newKey } from './walletCache';
import { errorText } from '../../utils/errorText';

const CODE_TEXT = {
  BANK_REQUIRED: 'Add your bank details first, then try again.',
  BANK_RECENTLY_CHANGED: 'You changed your bank details recently. For your safety, withdrawals reopen 24 hours after a change.',
  PAYOUT_PENDING: 'You already have a withdrawal waiting for review. You can request another once it is done.',
};

export default function WithdrawScreen({ navigation }) {
  const { colors } = useTheme();
  const { verticals } = useAuth();
  const { toast } = useToast();
  const [info, setInfo] = useState({}); // { food: { wallet, bank } }
  const [loadErr, setLoadErr] = useState(null);
  const [loading, setLoading] = useState(true);
  const [vertical, setVertical] = useState(null);
  const [amount, setAmount] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null); // { message, code }
  const [done, setDone] = useState(null);
  const key = useRef({ sig: '', value: '' });
  const inFlight = useRef(false);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadErr(null);
    const res = await Promise.all(verticals.map(async v => {
      const [w, p] = await Promise.allSettled([fetchWallet(v, { limit: 1 }), fetchProfile(v)]);
      const prof = p.status === 'fulfilled' ? p.value?.profile || p.value : null;
      return [v, w.status === 'fulfilled' ? w.value?.wallet : null, prof ? mapProfile(prof, v).documents?.bankDetails || {} : null, w.status === 'rejected' ? w.reason : null];
    }));
    const next = {};
    res.forEach(([v, wallet, bank]) => { if (wallet) next[v] = { wallet, bank }; });
    setInfo(next);
    setLoadErr(Object.keys(next).length ? null : res.find(r => r[3])?.[3] || new Error('Could not load your wallet'));
    setVertical(cur => (cur && next[cur] ? cur : Object.keys(next).sort((a, b) => num(next[b].wallet.pocketBalance) - num(next[a].wallet.pocketBalance))[0] || null));
    setLoading(false);
  }, [verticals.join()]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { load(); }, [load]);

  const cur = vertical ? info[vertical] : null;
  const w = cur?.wallet;
  const bank = cur?.bank;
  const balance = num(w?.pocketBalance);
  const min = num(w?.deliveryWithdrawalLimit);
  const hasBank = Boolean(bank && bank.accountNumber && bank.ifscCode);
  const amt = parseFloat(amount);
  let fieldError = '';
  if (amount && Number.isNaN(amt)) fieldError = 'Enter a valid amount';
  else if (amount && amt <= 0) fieldError = 'Enter an amount above zero';
  else if (amount && amt < min) fieldError = `The smallest withdrawal is ${rupees(min)}`;
  else if (amount && amt > balance) fieldError = `You can withdraw up to ${rupees(balance)}`;
  const valid = amount !== '' && !fieldError && amt > 0;

  const chip = f => { setError(null); setAmount(f === 1 ? String(Math.floor(balance * 100) / 100) : String(Math.floor(balance * f * 100) / 100)); };

  const submit = async () => {
    if (inFlight.current || !valid || !hasBank) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    // One key per (business, amount): a retry after a lost connection re-sends the same key and can never pay twice.
    const sig = `${vertical}:${amt}`;
    if (key.current.sig !== sig) key.current = { sig, value: newKey() };
    try {
      const r = await withdraw(vertical, amt, key.current.value);
      key.current = { sig: '', value: '' };
      markWalletStale();
      setDone({ amount: num(r?.withdrawal?.amount, amt), vertical });
      toast({ type: 'success', title: 'Withdrawal requested', message: 'Waiting for approval.' });
    } catch (e) {
      if (e.status !== 0) key.current = { sig: '', value: '' }; // the server answered: a new attempt is a new request
      setError({ message: CODE_TEXT[e.code] || (isOffline(e) ? 'No connection. Your request was not confirmed. Tap Withdraw again to retry safely.' : errorText(e, 'Could not request the withdrawal.')), code: e.code });
      if (e.code === 'INSUFFICIENT_FUNDS' || e.code === 'PAYOUT_PENDING') load();
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  if (done) {
    return (
      <Screen title="Withdraw" onBack={() => navigation.goBack()} scroll={false}
        bottom={<Button title="Done" onPress={() => navigation.goBack()} />}>
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.xxl }}>
          <View style={{ width: 84, height: 84, borderRadius: 42, backgroundColor: colors.successLight, alignItems: 'center', justifyContent: 'center', marginBottom: space.xl }}>
            <CheckCircle2 size={44} color={colors.success} />
          </View>
          <AppText variant="display">{rupees(done.amount)}</AppText>
          <View style={{ marginTop: space.md }}><Badge label="Pending approval" tone="warning" /></View>
          <AppText color="textSecondary" style={{ textAlign: 'center', marginTop: space.lg }}>
            Your {VLABEL[done.vertical]} withdrawal request was sent. Once the team approves it, the money is transferred to your bank account. You can follow its status in your wallet transactions.
          </AppText>
        </View>
      </Screen>
    );
  }

  let content;
  if (loading) {
    content = <View><Skeleton height={110} r={radius.lg} /><Skeleton height={80} r={radius.lg} style={{ marginTop: space.lg }} /><Skeleton height={60} r={radius.md} style={{ marginTop: space.lg }} /></View>;
  } else if (loadErr) {
    content = <ErrorState offline={isOffline(loadErr)} message={errorText(loadErr)} onRetry={load} />;
  } else {
    const keys = Object.keys(info);
    content = (
      <View>
        {keys.length > 1 ? (
          <View style={{ marginBottom: space.lg }}>
            <AppText variant="smallStrong" color="textSecondary" style={{ marginBottom: space.sm }}>Withdraw from</AppText>
            <View style={{ flexDirection: 'row' }}>
              {keys.map((v, i) => {
                const on = v === vertical;
                const c = v === 'qc' ? colors.qc : colors.food;
                return (
                  <Pressable key={v} disabled={busy} accessibilityState={{ selected: on }} onPress={() => { setVertical(v); setAmount(''); setError(null); }}
                    style={{ flex: 1, marginRight: i === 0 ? space.md : 0, padding: space.md, borderRadius: radius.md, borderWidth: 2, borderColor: on ? c : colors.border, backgroundColor: colors.cardBg }}>
                    <Badge label={VLABEL[v]} tone={v} />
                    <AppText variant="h3" style={{ marginTop: space.sm }}>{rupees(info[v].wallet.pocketBalance)}</AppText>
                    <AppText variant="small" color="textSecondary">withdrawable</AppText>
                  </Pressable>
                );
              })}
            </View>
          </View>
        ) : (
          <Card style={{ marginBottom: space.lg }}>
            <Badge label={VLABEL[vertical]} tone={vertical} />
            <AppText variant="small" color="textSecondary" style={{ marginTop: space.sm }}>Available to withdraw</AppText>
            <AppText variant="h1">{rupees(balance)}</AppText>
          </Card>
        )}

        {num(w?.cashInHand) > 0 ? (
          <Card tone="info" flat style={{ marginBottom: space.lg }}>
            <View style={{ flexDirection: 'row' }}>
              <Info size={18} color={colors.info} style={{ marginTop: 2 }} />
              <AppText variant="small" style={{ flex: 1, marginLeft: space.sm }}>
                You hold {rupees(w.cashInHand)} in customer cash. It is kept out of your withdrawable balance until you hand it in.
              </AppText>
            </View>
          </Card>
        ) : null}
        {num(w?.pendingWithdrawal) > 0 ? (
          <Card tone="warning" flat style={{ marginBottom: space.lg }}>
            <AppText variant="small">A withdrawal of {rupees(w.pendingWithdrawal)} is already waiting. Only one request can wait at a time.</AppText>
          </Card>
        ) : null}

        {!hasBank ? (
          <Card style={{ marginBottom: space.lg }}>
            <View style={{ flexDirection: 'row', alignItems: 'center' }}>
              <AlertTriangle size={20} color={colors.warning} />
              <AppText variant="h3" style={{ marginLeft: space.sm }}>Add your bank account</AppText>
            </View>
            <AppText variant="small" color="textSecondary" style={{ marginVertical: space.sm }}>
              Withdrawals are paid to your bank account. Add it once to continue.
            </AppText>
            <Button title="Add bank details" variant="secondary" onPress={() => navigation.navigate('BankDetails')} />
          </Card>
        ) : (
          <View>
            <Field
              label="Amount" value={amount} onChangeText={t => { setAmount(t); setError(null); }} kind="amount" required
              placeholder="0" editable={!busy} error={fieldError}
              hint={`Minimum ${rupees(min)}. Up to ${rupees(balance)} now.`}
              prefix="₹"
            />
            <View style={{ flexDirection: 'row', marginBottom: space.lg }}>
              {[[0.25, '25%'], [0.5, '50%'], [1, 'Max']].map(([f, label], i) => (
                <Pressable key={label} disabled={busy || balance <= 0} onPress={() => chip(f)}
                  style={{ flex: 1, marginRight: i < 2 ? space.sm : 0, minHeight: 44, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.cardBg, alignItems: 'center', justifyContent: 'center' }}>
                  <AppText variant="smallStrong" color="textSecondary">{label}</AppText>
                </Pressable>
              ))}
            </View>
            <Card flat>
              <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                <View style={{ width: 40, height: 40, borderRadius: radius.md, backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center', marginRight: space.md }}>
                  <Landmark size={20} color={colors.primary} />
                </View>
                <View style={{ flex: 1 }}>
                  <AppText variant="small" color="textSecondary">Paid to</AppText>
                  <AppText variant="bodyStrong">{bank.bankName || 'Bank account'} {maskAccount(bank.accountNumber)}</AppText>
                  <AppText variant="small" color="textSecondary">{bank.accountHolderName}</AppText>
                </View>
              </View>
            </Card>
          </View>
        )}

        {error ? (
          <Card tone="danger" flat style={{ marginTop: space.lg }}>
            <AppText variant="smallStrong" color="danger">{error.message}</AppText>
            {error.code === 'BANK_REQUIRED' ? <Button title="Add bank details" size="sm" variant="outline" full={false} onPress={() => navigation.navigate('BankDetails')} style={{ marginTop: space.sm }} /> : null}
          </Card>
        ) : null}
      </View>
    );
  }

  return (
    <Screen title="Withdraw" onBack={() => navigation.goBack()}
      bottom={!loading && !loadErr && hasBank ? <Button title={valid ? `Withdraw ${rupees(amt)}` : 'Withdraw'} loadingTitle="Requesting…" loading={busy} disabled={!valid} onPress={submit} /> : null}>
      <OfflineBanner />
      {content}
    </Screen>
  );
}
