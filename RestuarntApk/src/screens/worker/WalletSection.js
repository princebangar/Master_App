import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import AppText from '../../components/AppText';
import { AlertTriangle, Landmark, Wallet } from 'lucide-react-native';
import { radius, useTheme } from '../../theme';
import { fs, fw } from '../../theme/typography';
import { useToast } from '../../context/ToastContext';
import * as worker from '../../api/worker';
import { Button, Field, GhostButton } from '../auth/ui';

// a whole amount stays whole (₹599); any other keeps both paise digits (₹119.80, never ₹119.8)
const rupees = n => { const v = Math.round((Number(n) || 0) * 100) / 100; return `₹${v.toLocaleString('en-IN', { minimumFractionDigits: Number.isInteger(v) ? 0 : 2, maximumFractionDigits: 2 })}`; };
const STATUS = { pending: 'Waiting for review', approved: 'Approved, payment on the way', processed: 'Paid', rejected: 'Turned down (money returned)', cancelled: 'Cancelled' };

/**
 * The worker's money: what they have earned and can withdraw, what they owe the platform (commission on jobs paid in cash) against the admin's
 * limit, where withdrawals go, a withdrawal, and the latest movements. Everything shown is the server's answer; a request that is running locks
 * its button so a double tap sends once.
 */
export default function WalletSection() {
  const { colors } = useTheme();
  const { showToast } = useToast();
  const [w, setW] = useState(null);
  const [error, setError] = useState('');
  const [mode, setMode] = useState(''); // '' | 'bank' | 'withdraw'
  const [bank, setBank] = useState({ holderName: '', accountNumber: '', ifsc: '', upiId: '' });
  const [amount, setAmount] = useState('');
  const [fieldError, setFieldError] = useState('');
  const [errorField, setErrorField] = useState(''); // which bank field the message belongs to ('' = not one field: shown above the button)
  const [busy, setBusy] = useState('');
  const inFlight = useRef(false);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  const load = useCallback(async () => {
    try {
      const d = await worker.getWallet();
      if (alive.current) { setW(d); setError(''); }
    } catch (e) {
      if (alive.current) setError(e?.message || 'Could not load your wallet.');
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const guarded = async (name, fn) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(name);
    setFieldError('');
    setErrorField('');
    try { await fn(); } catch (e) { setFieldError(e?.message || 'Please try again.'); setErrorField(e?.field || ''); } finally { inFlight.current = false; if (alive.current) setBusy(''); }
  };

  const bad = (field, message) => Object.assign(new Error(message), { field });
  const editBank = key => t => { setBank(b => ({ ...b, [key]: t })); setFieldError(''); setErrorField(''); };
  const saveBank = () => guarded('bank', async () => {
    const b = { holderName: bank.holderName.trim(), accountNumber: bank.accountNumber.replace(/\s/g, ''), ifsc: bank.ifsc.trim().toUpperCase(), upiId: bank.upiId.trim() };
    if (b.holderName.length < 2) throw bad('holderName', 'Enter the account holder name.');
    if (!/^\d{9,18}$/.test(b.accountNumber)) throw bad('accountNumber', 'The account number is 9 to 18 digits.');
    if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(b.ifsc)) throw bad('ifsc', 'The IFSC code looks wrong (like HDFC0001234).');
    setW(await worker.saveBank(b));
    setMode('');
    showToast({ type: 'success', title: 'Saved', message: 'Your bank details are saved.', duration: 2500 });
  });
  const withdraw = () => guarded('withdraw', async () => {
    if (!/^\d{1,9}(\.\d{1,2})?$/.test(amount.trim()) || Number(amount) <= 0) throw new Error('Enter the amount in rupees.');
    setW(await worker.withdraw(amount.trim()));
    setAmount('');
    setMode('');
    showToast({ type: 'success', title: 'Requested', message: 'Your withdrawal is waiting for review.', duration: 3000 });
  });

  const card = { backgroundColor: colors.cardBg, borderRadius: radius.md, borderWidth: 1, borderColor: colors.cardBorder, padding: 16, marginTop: 14 };
  const h = { color: colors.text, fontSize: fs.section, fontWeight: fw.semibold };
  const small = { color: colors.textSecondary, fontSize: fs.secondary, marginTop: 3 };

  if (!w) {
    return (
      <View style={card}>
        {error ? (<><AppText style={{ color: colors.danger, fontSize: fs.secondary }}>{error}</AppText><GhostButton title="Try again" onPress={load} /></>) : <ActivityIndicator color={colors.primary} />}
      </View>
    );
  }
  const pendingPayout = w.payouts.some(p => p.status === 'pending');

  return (
    <View>
      <View style={card}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}><Wallet color={colors.primary} size={18} /><AppText style={h}>Wallet</AppText></View>
        <AppText style={{ color: colors.text, fontSize: fs.title, fontWeight: fw.bold, marginTop: 8 }}>{rupees(w.balance)}</AppText>
        <AppText style={small}>{`Can withdraw ${rupees(w.withdrawable)}${w.due > 0 ? ' (you owe the platform, see below)' : ''}`}</AppText>

        {w.due > 0 && (
          <View style={{ flexDirection: 'row', gap: 10, borderRadius: radius.md, padding: 12, marginTop: 12, backgroundColor: w.overLimit ? colors.dangerLight : colors.warningLight }}>
            <AlertTriangle color={w.overLimit ? colors.danger : colors.warning} size={18} />
            <View style={{ flex: 1 }}>
              <AppText style={{ color: w.overLimit ? colors.danger : colors.text, fontSize: fs.cardTitle, fontWeight: fw.semibold }}>{`You owe ${rupees(w.due)}`}</AppText>
              <AppText style={{ color: colors.textSecondary, fontSize: fs.secondary, marginTop: 2 }}>
                {w.overLimit ? `This is over the ${rupees(w.cashLimit)} limit, so you will not get new jobs until you pay it. ` : 'This is the platform\'s commission on jobs you were paid for in cash. '}
                Give the amount to the company; it is taken from your earnings automatically when you have some.
              </AppText>
            </View>
          </View>
        )}

        <View style={{ flexDirection: 'row', gap: 10, marginTop: 4 }}>
          <View style={{ flex: 1 }}>
            <Button title="Withdraw" onPress={() => setMode(mode === 'withdraw' ? '' : 'withdraw')} disabled={!!busy || pendingPayout || w.withdrawable < w.minWithdrawal} />
          </View>
          <View style={{ flex: 1 }}>
            <Button mode="outlined" title={w.bank ? 'Bank details' : 'Add bank'} onPress={() => setMode(mode === 'bank' ? '' : 'bank')} disabled={!!busy} />
          </View>
        </View>
        {pendingPayout ? <AppText style={small}>A withdrawal is waiting for review. You can ask again once it is answered.</AppText> : w.withdrawable < w.minWithdrawal ? <AppText style={small}>{`The smallest withdrawal is ${rupees(w.minWithdrawal)}.`}</AppText> : null}

        {mode === 'withdraw' && (
          <View>
            {!w.bank ? <AppText style={[small, { color: colors.danger }]}>Add your bank details first.</AppText> : <AppText style={small}>{`To ${w.bank.holderName}, account ending ${w.bank.accountNumberLast4}`}</AppText>}
            <Field label="Amount (₹)" value={amount} onChangeText={t => { setAmount(t); setFieldError(''); }} kind="decimal" error={fieldError} />
            <Button title="Request withdrawal" loadingTitle="Sending..." onPress={withdraw} loading={busy === 'withdraw'} disabled={!!busy || !w.bank} />
          </View>
        )}
        {mode === 'bank' && (
          <View>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 14 }}><Landmark color={colors.primary} size={16} /><AppText style={{ color: colors.text, fontSize: fs.cardTitle, fontWeight: fw.semibold }}>Where to send your money</AppText></View>
            {/* what is saved now (the account number only by its last 4); the form below replaces all of it */}
            {w.bank ? (
              <View style={{ marginTop: 10, padding: 12, borderRadius: radius.md, backgroundColor: colors.successLight }}>
                <AppText style={{ color: colors.success, fontSize: fs.secondary, fontWeight: fw.semibold }}>Saved</AppText>
                <AppText style={{ color: colors.text, fontSize: fs.secondary, marginTop: 4 }}>{`${w.bank.holderName} · account •••• ${w.bank.accountNumberLast4}`}</AppText>
                <AppText style={{ color: colors.textSecondary, fontSize: fs.secondary, marginTop: 2 }}>{`IFSC ${w.bank.ifsc}${w.bank.upiId ? ` · UPI ${w.bank.upiId}` : ''}`}</AppText>
                <AppText style={{ color: colors.textMuted, fontSize: fs.meta, marginTop: 6 }}>To change it, fill all the fields below again (the full account number is never shown).</AppText>
              </View>
            ) : null}
            <Field label="Account holder name" value={bank.holderName} onChangeText={editBank('holderName')} maxLength={80} autoCapitalize="words" error={errorField === 'holderName' ? fieldError : ''} />
            <Field label="Account number" value={bank.accountNumber} onChangeText={editBank('accountNumber')} kind="account" error={errorField === 'accountNumber' ? fieldError : ''} />
            <Field label="IFSC code" value={bank.ifsc} onChangeText={editBank('ifsc')} kind="ifsc" error={errorField === 'ifsc' ? fieldError : ''} />
            <Field label="UPI ID (optional)" value={bank.upiId} onChangeText={editBank('upiId')} autoCapitalize="none" />
            {!!fieldError && !errorField && <AppText style={{ color: colors.danger, fontSize: fs.secondary, marginTop: 10 }}>{fieldError}</AppText>}
            <Button title="Save bank details" loadingTitle="Saving..." onPress={saveBank} loading={busy === 'bank'} disabled={!!busy} />
          </View>
        )}
      </View>

      {(w.payouts.length > 0 || w.transactions.length > 0) && (
        <View style={card}>
          {w.payouts.length > 0 && (
            <View>
              <AppText style={h}>Withdrawals</AppText>
              {w.payouts.map(p => (
                <View key={p.id} style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 8 }}>
                  <AppText style={{ color: colors.text, fontSize: fs.secondary, flex: 1 }}>{`${rupees(p.amount)} · ${STATUS[p.status] || p.status}`}</AppText>
                  <AppText style={{ color: colors.textSecondary, fontSize: fs.meta }}>{new Date(p.requestedAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}</AppText>
                </View>
              ))}
            </View>
          )}
          {w.transactions.length > 0 && (
            <View style={{ marginTop: w.payouts.length ? 16 : 0 }}>
              <AppText style={h}>Recent</AppText>
              {w.transactions.slice(0, 10).map(t => (
                <View key={t.id} style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 8 }}>
                  <AppText style={{ color: colors.text, fontSize: fs.secondary, flex: 1 }} numberOfLines={1}>{t.reason || (t.type === 'credit' ? 'Earned' : 'Paid out')}</AppText>
                  <AppText style={{ color: t.type === 'credit' ? colors.success : colors.textSecondary, fontSize: fs.secondary, fontWeight: fw.semibold }}>{`${t.type === 'credit' ? '+' : '-'}${rupees(t.amount)}`}</AppText>
                </View>
              ))}
            </View>
          )}
        </View>
      )}
    </View>
  );
}
