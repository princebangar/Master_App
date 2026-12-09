import React, { useCallback, useEffect, useRef, useState } from 'react';
import { BackHandler, KeyboardAvoidingView, Platform, ScrollView, StatusBar, View } from 'react-native';
import useKeyboardHeight from '../../utils/useKeyboardHeight';
import AppText from '../../components/AppText';
import { CreditCard, Landmark, Receipt, ShieldCheck, Store, User } from 'lucide-react-native';
import { pickPhoto } from '../../utils/pickPhoto';
import { useTheme } from '../../theme';
import { Button, Chip, FastField as Field, FieldLabel, useAuthStyles } from './ui';
import { FastPhotoPick as PhotoPick } from '../../components/PhotoPick';
import DateField from '../../components/DateField';
import { saveDraft } from '../../api/draft';
import { assetFromDraft, mergeDraft, plainFields, useDraftPhotos } from '../../utils/registerDraft';
import { FormSection as Section, StepHeader } from './FormKit';
import { usePartnerDocs } from '../../api/partnerDocs';
import { ExtraDocSections, checkExtraDocs, docRule, extraDocs, restoreExtraDocs } from './PartnerDocs';

// A restaurant / store is the business: identity, owner, tax documents and bank. Address, map pin, zone, cuisines and timings
// belong to the outlet and are filled in after sign-up. Restaurant and Grocery partners are asked for exactly the same things.
const stepsFor = noun => [`${noun === 'store' ? 'Store' : 'Restaurant'} & Owner`, 'Documents', 'Bank'];

const RX = {
  email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
  mobile: /^[6-9]\d{9}$/,
  pan: /^[A-Z]{5}[0-9]{4}[A-Z]$/,
  gst: /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/,
  fssai: /^\d{14}$/,
  ifsc: /^[A-Z]{4}0[A-Z0-9]{6}$/,
  acc: /^\d{9,18}$/,
  upi: /^[\w.-]{2,64}@[\w.-]{2,64}$/,
  date: /^\d{4}-\d{2}-\d{2}$/,
};

const EMPTY = {
  restaurantName: '', description: '', profileImage: null,
  ownerName: '', ownerEmail: '', primaryContactNumber: '',
  panNumber: '', nameOnPan: '', panImage: null, gstRegistered: false, gstNumber: '', gstImage: null,
  fssaiNumber: '', fssaiExpiry: '', fssaiImage: null,
  bankName: '', accountNumber: '', confirmAccount: '', ifscCode: '', accountType: 'savings', upiId: '', referralCode: '',
};

// Returns { field: message } for the step; empty object means the step is fine.
function check(step, f, noun, docs) {
  const e = {};
  if (step === 0) {
    if (f.restaurantName.trim().length < 2) e.restaurantName = 'Enter the name.';
    if (noun === 'restaurant' && f.referralCode && !/^[A-Z0-9]{3,8}$/.test(f.referralCode.trim().toUpperCase())) e.referralCode = 'Letters and numbers only.';
    if (!f.profileImage) e.profileImage = `Add the ${noun} logo.`;
    if (!f.description.trim()) e.description = `Write a line or two about your ${noun}.`;
    else if (f.description.length > 500) e.description = 'Keep the description under 500 characters.';
    if (f.ownerName.trim().length < 2) e.ownerName = 'Enter the owner name.';
    if (!RX.email.test(f.ownerEmail.trim())) e.ownerEmail = 'Enter a valid email.';
    if (!RX.mobile.test(f.primaryContactNumber.trim())) e.primaryContactNumber = 'Enter a valid 10-digit contact number.';
  } else if (step === 1) {
    // which documents, and which are required, is the admin's list; an optional one is checked once the partner starts filling it
    const pan = docRule(docs, 'pan');
    const gst = docRule(docs, 'gst');
    const fssai = docRule(docs, 'fssai');
    if (pan && (pan.required || f.panNumber.trim() || f.nameOnPan.trim() || f.panImage)) {
      if (!RX.pan.test(f.panNumber.trim().toUpperCase())) e.panNumber = 'PAN looks wrong (like ABCDE1234F).';
      if (f.nameOnPan.trim().length < 2) e.nameOnPan = 'Enter the name on the PAN card.';
      if (!f.panImage) e.panImage = `Add a photo of the ${pan.label}.`;
    }
    if (gst && (gst.required || f.gstRegistered)) {
      if (!RX.gst.test(f.gstNumber.trim().toUpperCase())) e.gstNumber = 'GST number looks wrong.';
      if (!f.gstImage) e.gstImage = `Add a photo of the ${gst.label}.`;
    }
    if (fssai && (fssai.required || f.fssaiNumber.trim() || f.fssaiExpiry.trim() || f.fssaiImage)) {
      if (!RX.fssai.test(f.fssaiNumber.trim())) e.fssaiNumber = 'FSSAI number is 14 digits.';
      if (fssai.askExpiry !== false && (!RX.date.test(f.fssaiExpiry.trim()) || !(Date.parse(f.fssaiExpiry.trim()) > Date.now()))) e.fssaiExpiry = 'Select the licence expiry date (a future date).';
      if (!f.fssaiImage) e.fssaiImage = `Add a photo of the ${fssai.label}.`;
    }
    checkExtraDocs(extraDocs(docs), f, e);
  } else if (step === 2) {
    if (f.bankName.trim().length < 2) e.bankName = 'Enter the bank name.';
    if (!RX.acc.test(f.accountNumber.replace(/[\s-]/g, ''))) e.accountNumber = 'Account number is 9 to 18 digits.';
    if (f.confirmAccount.replace(/[\s-]/g, '') !== f.accountNumber.replace(/[\s-]/g, '')) e.confirmAccount = 'Account numbers do not match.';
    if (!RX.ifsc.test(f.ifscCode.trim().toUpperCase())) e.ifscCode = 'IFSC looks wrong (like SBIN0001234).';
    if (f.upiId.trim() && !RX.upi.test(f.upiId.trim())) e.upiId = 'UPI ID looks wrong (like name@bank).';
  }
  return e;
}

/**
 * The sign-up form. `noun` is 'restaurant' or 'store' (wording only). `onSubmit(fields)` sends it to the right API and returns what to hand to `onSubmitted`.
 * `initial` prefills a resubmission.
 */
export default function PartnerRegisterForm({ noun = 'restaurant', phone, initial, draftToken = '', draft = null, onBack, onSubmit, onSubmitted }) {
  const STEPS = stepsFor(noun);
  const Noun = noun === 'store' ? 'Store' : 'Restaurant';
  const s = useAuthStyles();
  const kb = useKeyboardHeight(); // the keyboard overlays the screen (edge to edge): lift the form by its height so the last fields stay visible
  const { colors, isDark } = useTheme();
  const docs = usePartnerDocs('food'); // the admin's document list (shown at once, refreshed in the background)
  const pan = docRule(docs, 'pan');
  const gst = docRule(docs, 'gst');
  const fssai = docRule(docs, 'fssai');
  const extras = extraDocs(docs);
  // `draft` is the half-filled form saved on the server (the same number, after the app was closed or reinstalled): it opens at the step it had reached.
  const [step, setStep] = useState(draft ? Math.min(Math.max(Number(draft.step) || 0, 0), STEPS.length - 1) : 0);
  const [f, setF] = useState(() => {
    const start = { ...EMPTY, primaryContactNumber: phone || '', ...(initial || {}), confirmAccount: initial?.accountNumber || '' };
    if (!draft) return start;
    const out = mergeDraft(start, draft.data);
    ['profileImage', 'panImage', 'gstImage', 'fssaiImage'].forEach(k => { const a = assetFromDraft(draft, k); if (a) out[k] = a; });
    return restoreExtraDocs(draft, out);
  });
  const sendPhoto = useDraftPhotos('restaurant', draftToken);
  const [errors, setErrors] = useState({});
  const [submitting, setSubmitting] = useState(false);
  const [serverError, setServerError] = useState('');
  const sending = useRef(false);
  const scroller = useRef(null);
  // What is typed is kept on the server a moment after the last change (the step too), so signing in again carries on from here.
  const firstRender = useRef(true);
  useEffect(() => {
    if (firstRender.current) { firstRender.current = false; return undefined; }
    if (!draftToken) return undefined;
    const t = setTimeout(() => { saveDraft('restaurant', draftToken, step, plainFields(f)).catch(() => {}); }, 1200);
    return () => clearTimeout(t);
  }, [f, step, draftToken]);

  const set = useCallback((k, v) => {
    setF(p => ({ ...p, [k]: v }));
    setErrors(p => (p[k] ? { ...p, [k]: undefined } : p));
  }, []);

  const pick = async (key, source) => {
    const a = await pickPhoto(source);
    if (a?.uri) { set(key, a); sendPhoto(key, a, p => set(key, p)); }
  };

  const next = () => {
    const e = check(step, f, noun, docs);
    setErrors(e);
    if (Object.keys(e).length) return;
    setServerError('');
    // the finished step is kept on the server: after the app is closed or reinstalled the same number carries on from here
    if (draftToken) saveDraft('restaurant', draftToken, step + 1, plainFields(f)).catch(() => {});
    setStep(step + 1);
    scroller.current?.scrollTo({ y: 0, animated: false });
  };

  const submit = async () => {
    if (sending.current) return;
    const bad = [0, 1, 2].find(i => Object.keys(check(i, f, noun, docs)).length > 0);
    if (bad !== undefined) {
      setErrors(check(bad, f, noun, docs));
      if (bad !== step) { setStep(bad); scroller.current?.scrollTo({ y: 0, animated: false }); }
      return;
    }
    setErrors({});
    sending.current = true;
    setSubmitting(true);
    setServerError('');
    try {
      const result = await onSubmit(f, docs);
      onSubmitted(result);
    } catch (err) {
      const msg = err.message || 'Could not submit. Try again.';
      // An unknown referral code is fixed on the first step, so take the partner back to it with the server's message.
      if (/INVALID_REFERRAL/i.test(`${err.code || ''} ${JSON.stringify(err.data || {})}`) || /referral/i.test(msg)) {
        setErrors({ referralCode: msg });
        setStep(0);
        scroller.current?.scrollTo({ y: 0, animated: false });
      } else setServerError(msg);
    } finally {
      sending.current = false;
      setSubmitting(false);
    }
  };

  // Android back goes to the previous step; from the first step it leaves the form.
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (step === 0) onBack();
      else setStep(step - 1);
      return true;
    });
    return () => sub.remove();
  }, [step, onBack]);

  const last = step === STEPS.length - 1;

  return (
    <KeyboardAvoidingView style={[s.screen, { backgroundColor: colors.bg, paddingBottom: kb ? kb + 24 : 0 }]} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} backgroundColor="transparent" translucent />
      <StepHeader title={`${Noun} Partner Sign-up`} steps={STEPS} step={step} onBack={step === 0 ? onBack : () => setStep(step - 1)} />

      <ScrollView ref={scroller} keyboardShouldPersistTaps="handled" contentContainerStyle={[s.pad, { paddingTop: 16, paddingBottom: 48 }]}>
        {step === 0 && (
          <>
            <AppText style={s.title}>Your {Noun}</AppText>
            <AppText style={s.sub}>Tell us about the business. Address and timings come later, for each outlet.</AppText>
            <Section Icon={Store} title={`Your ${noun}`} sub="The name and logo customers will see.">
            <Field required label={`${Noun} name`} placeholder={noun === 'store' ? 'e.g. Fresh Mart' : 'e.g. Sharma Family Restaurant'} value={f.restaurantName} onChangeText={t => set('restaurantName', t)} error={errors.restaurantName} />
            <PhotoPick required label="Logo" value={f.profileImage} error={errors.profileImage} onPick={src => pick('profileImage', src)} />
            <Field
              required
              label="Description"
              placeholder={`Write a line or two about your ${noun}`}
              value={f.description}
              onChangeText={t => set('description', t.slice(0, 500))}
              multiline
              numberOfLines={3}
              style={{ height: 96, textAlignVertical: 'top', paddingTop: 12 }}
              error={errors.description}
            />
            </Section>
            <Section Icon={User} title="Owner" sub="Who runs the business. We contact this person.">
            <Field required label="Owner name" placeholder="Enter full name of the owner" value={f.ownerName} onChangeText={t => set('ownerName', t)} error={errors.ownerName} />
            <Field required label="Owner email" placeholder="name@example.com" value={f.ownerEmail} onChangeText={t => set('ownerEmail', t)} keyboardType="email-address" autoCapitalize="none" error={errors.ownerEmail} />
            <Field label="Owner mobile (verified)" value={`+91 ${phone}`} editable={false} onChangeText={() => {}} />
            <Field
              required
              label={`${Noun} contact number`}
              placeholder="Enter 10-digit number"
              value={f.primaryContactNumber}
              onChangeText={t => set('primaryContactNumber', t)}
              kind="phone"
              error={errors.primaryContactNumber}
            />
            {noun === 'restaurant' && (
              <Field
                label="Referral code (optional)"
                placeholder="Enter code from the partner who invited you"
                value={f.referralCode}
                onChangeText={t => set('referralCode', t.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8))}
                autoCapitalize="characters"
                autoCorrect={false}
                maxLength={20}
                error={errors.referralCode}
              />
            )}
            </Section>
          </>
        )}

        {step === 1 && (
          <>
            <AppText style={s.title}>Documents</AppText>
            <AppText style={s.sub}>Needed to verify your business. Photos are stored privately.</AppText>
            {!!pan && (
            <Section Icon={CreditCard} title={pan.label} sub={pan.required ? 'Of the business or its owner.' : 'Optional. Of the business or its owner.'}>
            <Field required={pan.required} label={pan.numberLabel || 'PAN number'} placeholder="ABCDE1234F" value={f.panNumber} onChangeText={t => set('panNumber', t)} kind="pan" error={errors.panNumber} />
            <Field required={pan.required} label="Name on PAN" placeholder="As printed on the PAN card" value={f.nameOnPan} onChangeText={t => set('nameOnPan', t)} error={errors.nameOnPan} />
            <PhotoPick required={pan.required} label={`${pan.label} photo`} value={f.panImage} error={errors.panImage} onPick={src => pick('panImage', src)} />
            </Section>
            )}
            {!!gst && (
            <Section Icon={Receipt} title={gst.label} sub={gst.required ? 'Required for every business.' : 'Only if the business is GST registered.'}>
            {!gst.required && (
            <View style={{ flexDirection: 'row', marginTop: 8 }}>
              <Chip label="GST registered" on={f.gstRegistered} onPress={() => set('gstRegistered', true)} />
              <Chip label="Not registered" on={!f.gstRegistered} onPress={() => set('gstRegistered', false)} />
            </View>
            )}
            {(gst.required || f.gstRegistered) && (
              <>
                <Field required label={gst.numberLabel || 'GST number'} placeholder="22ABCDE1234F1Z5" value={f.gstNumber} onChangeText={t => set('gstNumber', t)} kind="gst" error={errors.gstNumber} />
                <PhotoPick required label={`${gst.label} photo`} value={f.gstImage} error={errors.gstImage} onPick={src => pick('gstImage', src)} />
              </>
            )}
            </Section>
            )}
            {!!fssai && (
            <Section Icon={ShieldCheck} title={fssai.label} sub={fssai.required ? 'The food licence of the business.' : 'Optional. The food licence of the business.'}>
            <Field required={fssai.required} label={`${fssai.numberLabel || 'FSSAI licence number'} (14 digits)`} placeholder="Enter 14-digit licence number" value={f.fssaiNumber} onChangeText={t => set('fssaiNumber', t)} kind="fssai" error={errors.fssaiNumber} />
            {fssai.askExpiry !== false && <DateField required={fssai.required} label="Licence expiry date" placeholder="Select the expiry date" value={f.fssaiExpiry} onChange={d => set('fssaiExpiry', d)} error={errors.fssaiExpiry} />}
            <PhotoPick required={fssai.required} label={`${fssai.label} photo`} value={f.fssaiImage} error={errors.fssaiImage} onPick={src => pick('fssaiImage', src)} />
            </Section>
            )}
            <ExtraDocSections list={extras} f={f} errors={errors} set={set} pick={pick} />
            {!pan && !gst && !fssai && extras.length === 0 && <AppText style={[s.sub, { marginTop: 16 }]}>No documents are needed right now. Tap Continue.</AppText>}
          </>
        )}

        {step === 2 && (
          <>
            <AppText style={s.title}>Bank Account</AppText>
            <AppText style={s.sub}>Your earnings are paid out here. Double-check the numbers.</AppText>
            <Section Icon={Landmark} title="Where to send your earnings" sub="Paid to this account. Only our team can see it.">
            <Field required label="Bank name" placeholder="e.g. HDFC Bank" value={f.bankName} onChangeText={t => set('bankName', t)} error={errors.bankName} />
            <Field required label="IFSC code" placeholder="SBIN0001234" value={f.ifscCode} onChangeText={t => set('ifscCode', t)} kind="ifsc" error={errors.ifscCode} />
            <Field required label="Account number" placeholder="Enter 9 to 18 digit account number" value={f.accountNumber} onChangeText={t => set('accountNumber', t)} kind="account" error={errors.accountNumber} />
            <Field required label="Confirm account number" placeholder="Re-enter account number" value={f.confirmAccount} onChangeText={t => set('confirmAccount', t)} kind="account" error={errors.confirmAccount} />
            <FieldLabel required label="Account type" />
            <View style={{ flexDirection: 'row' }}>
              <Chip label="Savings" on={f.accountType === 'savings'} onPress={() => set('accountType', 'savings')} />
              <Chip label="Current" on={f.accountType === 'current'} onPress={() => set('accountType', 'current')} />
            </View>
            <Field label="UPI ID (optional)" placeholder="name@bank" value={f.upiId} onChangeText={t => set('upiId', t.trim())} autoCapitalize="none" error={errors.upiId} />
            </Section>
            {!!serverError && <AppText style={[s.err, { marginTop: 14 }]}>{serverError}</AppText>}
          </>
        )}

        <Button
          title={last ? 'Submit for approval' : 'Continue'}
          loadingTitle={last ? 'Submitting...' : 'Continuing...'}
          onPress={last ? submit : next}
          loading={submitting}
        />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
