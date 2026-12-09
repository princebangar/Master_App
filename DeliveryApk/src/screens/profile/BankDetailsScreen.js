import React, { useMemo, useState } from 'react';
import { View } from 'react-native';
import { Clock, Landmark } from 'lucide-react-native';
import { space, useTheme } from '../../theme';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import { updateBank } from '../../api/rider';
import { maskAccount } from '../../utils/format';
import { alnumUpper, digitsOnly, LIMITS, validate } from '../../utils/inputRules';
import AppText from '../../components/AppText';
import Button from '../../components/Button';
import Card from '../../components/Card';
import Field from '../../components/Field';
import Screen from '../../components/Screen';
import Sheet from '../../components/Sheet';
import { Note, SectionTitle, buildForm, eachVertical, reportResults, useBusy } from './profileKit';

/**
 * PATCH /delivery/profile/bank-details (multipart) on every business, bracket fields:
 *   documents[bankDetails][accountHolderName | accountNumber | ifscCode | bankName | upiId]
 * A blank account number / IFSC / holder means "keep what is saved" on the server, so only changed fields are sent.
 * A change starts a 24-hour hold on withdrawals (server code BANK_RECENTLY_CHANGED).
 */
const K = n => `documents[bankDetails][${n}]`;

export default function BankDetailsScreen({ navigation }) {
  const { colors } = useTheme();
  const { toast } = useToast();
  const { profile, verticals, reloadProfiles } = useAuth();
  const saved = useMemo(() => {
    const b = profile?.documents?.bankDetails || {};
    return { holder: b.accountHolderName || '', account: String(b.accountNumber || ''), ifsc: b.ifscCode || '', bank: b.bankName || '', upi: b.upiId || '' };
  }, [profile]);
  const hasSaved = Boolean(saved.account);
  const [f, setF] = useState({ holder: saved.holder, account: '', ifsc: saved.ifsc, bank: saved.bank, upi: saved.upi });
  const [errors, setErrors] = useState({});
  const [confirm, setConfirm] = useState(false);
  const [busy, run] = useBusy();

  const set = k => t => { setF(p => ({ ...p, [k]: t })); setErrors(e => ({ ...e, [k]: '' })); };
  const diff = {
    accountHolderName: f.holder.trim() !== saved.holder,
    accountNumber: f.account !== '' && f.account !== saved.account,
    ifscCode: f.ifsc !== saved.ifsc,
    bankName: f.bank.trim() !== saved.bank,
    upiId: f.upi.trim() !== saved.upi,
  };
  const dirty = Object.values(diff).some(Boolean);

  const check = () => {
    const e = {
      holder: validate.required(f.holder, 'Account holder name') || (f.holder.trim().length < 2 ? 'Name is too short' : ''),
      account: !hasSaved || f.account ? validate.account(f.account) : '',
      ifsc: f.ifsc || !hasSaved ? validate.ifsc(f.ifsc) : '',
      upi: f.upi.trim() ? validate.upi(f.upi) : '',
    };
    setErrors(e);
    if (Object.values(e).some(Boolean)) return;
    setConfirm(true);
  };

  const save = () => run(async () => {
    const fields = {};
    if (diff.accountHolderName) fields[K('accountHolderName')] = f.holder.trim();
    if (diff.accountNumber) fields[K('accountNumber')] = f.account;
    if (diff.ifscCode) fields[K('ifscCode')] = f.ifsc;
    if (diff.bankName) fields[K('bankName')] = f.bank.trim();
    if (diff.upiId) fields[K('upiId')] = f.upi.trim();
    const rs = await eachVertical(verticals, v => updateBank(v, buildForm(fields)));
    setConfirm(false);
    if (reportResults(toast, rs, 'Bank details saved')) { await reloadProfiles(); navigation.goBack(); }
  });

  return (
    <Screen title="Bank details" onBack={() => navigation.goBack()} bottom={<Button title={hasSaved ? 'Save changes' : 'Save bank details'} onPress={check} disabled={!dirty || busy} />}>
      {hasSaved ? (
        <Card style={{ marginBottom: space.lg }}>
          <View style={{ flexDirection: 'row', alignItems: 'center' }}>
            <View style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center', marginRight: space.md }}>
              <Landmark size={22} color={colors.primary} />
            </View>
            <View style={{ flex: 1 }}>
              <AppText variant="caption" color="textMuted">SAVED ACCOUNT</AppText>
              <AppText variant="h3">{maskAccount(saved.account)}</AppText>
              <AppText variant="small" color="textSecondary">{[saved.holder, saved.bank, saved.ifsc].filter(Boolean).join('  |  ')}</AppText>
              {saved.upi ? <AppText variant="small" color="textSecondary">UPI {saved.upi}</AppText> : null}
            </View>
          </View>
        </Card>
      ) : (
        <Note tone="warning" title="No bank account saved">Add the account where you want your earnings paid.</Note>
      )}

      <Note tone="warning" title="24-hour withdrawal hold">
        When you change your bank details, withdrawals pause for 24 hours. This protects your money if someone else gets into your phone.
      </Note>

      <SectionTitle style={{ marginTop: 0 }}>{hasSaved ? 'Change details' : 'Account details'}</SectionTitle>
      <Field label="Account holder name" value={f.holder} onChangeText={set('holder')} error={errors.holder} kind="name" required editable={!busy} />
      <Field
        label="Account number" value={f.account} onChangeText={set('account')} error={errors.account}
        kind="account" required editable={!busy} placeholder={hasSaved ? maskAccount(saved.account) : ''}
        hint={hasSaved ? 'Leave empty to keep the saved account number.' : undefined}
      />
      <Field label="IFSC code" value={f.ifsc} onChangeText={set('ifsc')} error={errors.ifsc} kind="ifsc" required editable={!busy} placeholder="SBIN0001234" />
      <Field label="Bank name (optional)" value={f.bank} onChangeText={set('bank')} maxLength={80} editable={!busy} />
      <Field label="UPI ID (optional)" value={f.upi} onChangeText={set('upi')} error={errors.upi} kind="upi" editable={!busy} placeholder="name@bank" />
      {verticals.length > 1 ? <Note>Saved for both your Food and Quick Commerce accounts.</Note> : null}

      <Sheet visible={confirm} onClose={() => setConfirm(false)} locked={busy} title="Save these bank details?" subtitle="Withdrawals will pause for 24 hours after this change.">
        <View style={{ paddingVertical: space.md }}>
          <Note tone="warning" title="Check carefully">
            Money is paid to this account. Make sure the account number and IFSC are right.
          </Note>
          <Button title="Save and pause withdrawals for 24 hours" icon={Clock} loadingTitle="Saving…" loading={busy} onPress={save} style={{ marginBottom: space.sm }} />
          <Button title="Go back" variant="ghost" disabled={busy} onPress={() => setConfirm(false)} />
        </View>
      </Sheet>
    </Screen>
  );
}
