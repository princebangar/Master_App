import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, BackHandler, KeyboardAvoidingView, Platform, ScrollView, StatusBar, TouchableOpacity, View } from 'react-native';
import useKeyboardHeight from '../../utils/useKeyboardHeight';
import AppText from '../../components/AppText';
import { CircleAlert, FileText, Landmark, User, WifiOff, Wrench } from 'lucide-react-native';
import { radius, useTheme } from '../../theme';
import { fs, fw, lh } from '../../theme/typography';
import { FastPhotoPick as PhotoPick } from '../../components/PhotoPick';
import { pickPhoto } from '../../utils/pickPhoto';
import { saveDraft } from '../../api/draft';
import { assetFromDraft, useDraftPhotos } from '../../utils/registerDraft';
import * as worker from '../../api/worker';
import { pushTokenForSignIn } from '../../utils/push';
import { Button, Chip, FastField as Field, useAuthStyles } from './ui';
import { FormSection as Section, StepHeader } from './FormKit';

const STEPS = ['Your details', 'Services you give', 'Documents & bank'];
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
// the same rules as the server (`bank.schema.js`) and the wallet's "Add bank" form
const ACCOUNT = /^\d{9,18}$/;
const IFSC = /^[A-Z]{4}0[A-Z0-9]{6}$/;
const UPI = /^[\w.-]{2,64}@[\w.-]{2,32}$/;

/**
 * Home-services worker sign-up (and "send again"). The phone is already proven by the code, so the server lets this form through once.
 *
 *   mode 'register'  a new worker: details, profile photo, the documents the admin asks for, and the services they give.
 *   mode 'resend'    an application that was turned away, or one whose documents were: the documents named in `rejected` MUST be
 *                    sent again (each with the admin's reason); the details are filled in from `initial` and may be corrected.
 *
 * What is asked for (the documents, and the list of services to choose from) comes from the server, so the admin controls both.
 */
export default function WorkerRegisterScreen({ phone, mode = 'register', rejected = [], initial, draftToken = '', draft = null, onBack, onSubmitted }) {
  // Signed-out screens are always light (ForceLight): following the phone's theme here only re-drew the whole app once as the form opened.
  const { colors, isDark } = useTheme();
  const s = useAuthStyles();
  const kb = useKeyboardHeight(); // the keyboard overlays the screen (edge to edge): lift the form by its height so the last fields stay visible
  const resend = mode === 'resend';
  const early = worker.peekOnboardingConfig(); // fetched while the partner was typing the number
  const [state, setState] = useState(early ? 'ready' : 'loading'); // loading | ready | error
  const [cfg, setCfg] = useState(early);
  const [loadError, setLoadError] = useState('');
  // `draft` is the half-filled form saved on the server (the same number, after the app was closed or reinstalled); only a first sign-up uses it.
  const saved = !resend && draft && draft.data ? draft.data : {};
  const savedText = k => (typeof saved[k] === 'string' ? saved[k] : '');
  const [f, setF] = useState({
    name: initial?.name || savedText('name'), email: initial?.email || savedText('email'), address: initial?.address || savedText('address'), city: initial?.city || savedText('city'),
  });
  const [serviceIds, setServiceIds] = useState(initial?.serviceIds || (Array.isArray(saved.serviceIds) ? saved.serviceIds.filter(x => typeof x === 'string') : []));
  const [photos, setPhotos] = useState(() => { // field -> the asset picked just now (or saved on the server earlier)
    const out = {};
    if (!resend && draft) Object.keys(draft.files || {}).forEach(k => { const a = assetFromDraft(draft, k); if (a) out[k] = a; });
    return out;
  });
  // where withdrawals go: asked at sign-up only (a turned-away application keeps what it had). A first sign-up keeps it in its saved draft like every other step.
  const savedBank = saved.bank && typeof saved.bank === 'object' ? saved.bank : {};
  const bankText = k => (typeof savedBank[k] === 'string' ? savedBank[k] : '');
  const [bank, setBank] = useState({ holderName: bankText('holderName'), accountNumber: bankText('accountNumber'), confirmAccount: bankText('confirmAccount'), ifsc: bankText('ifsc'), upiId: bankText('upiId') });
  const draftKey = resend ? '' : draftToken;
  const sendPhoto = useDraftPhotos('worker', draftKey);
  // A new sign-up is three steps; a "send again" is one page. The step the partner is on is kept with the draft, so signing in again carries on from there.
  const [step, setStep] = useState(!resend && draft ? Math.min(Math.max(Number(draft.step) || 0, 0), STEPS.length - 1) : 0);
  const scroller = useRef(null);
  // What is typed or chosen is saved a moment after the last change; a finished step is saved at once (see `next`), already pointing at the next step.
  useEffect(() => {
    if (!draftKey || (!f.name && !f.email && !f.address && !f.city && !serviceIds.length && !bank.holderName && !bank.accountNumber && !bank.ifsc && !bank.upiId)) return undefined;
    const t = setTimeout(() => { saveDraft('worker', draftKey, step, { ...f, serviceIds, bank }).catch(() => {}); }, 1200);
    return () => clearTimeout(t);
  }, [f, serviceIds, bank, step, draftKey]);
  const [errors, setErrors] = useState({});
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  const load = useCallback(async () => {
    try {
      const c = await worker.onboardingConfig();
      if (!alive.current) return;
      setCfg(c);
      setState('ready');
    } catch (e) {
      if (!alive.current) return;
      if (worker.peekOnboardingConfig()) return; // the form is already open with the earlier copy
      setLoadError(e?.message || 'Could not load the form.');
      setState('error');
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const back = useCallback(() => {
    if (!resend && step > 0) { setStep(step - 1); scroller.current?.scrollTo({ y: 0, animated: false }); } else onBack();
  }, [resend, step, onBack]);
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { back(); return true; });
    return () => sub.remove();
  }, [back]);

  const set = (k, v) => { setF(p => ({ ...p, [k]: v })); setErrors(p => (p[k] ? { ...p, [k]: undefined } : p)); setFormError(''); };
  const setB = (k, v) => { setBank(p => ({ ...p, [k]: v })); setErrors(p => (p[`bank_${k}`] ? { ...p, [`bank_${k}`]: undefined } : p)); setFormError(''); };
  const toggleService = id => { setServiceIds(p => (p.includes(id) ? p.filter(x => x !== id) : [...p, id])); setErrors(p => ({ ...p, serviceIds: undefined })); setFormError(''); };
  const choose = async (field, source) => {
    const a = await pickPhoto(source);
    if (a?.uri) {
      setPhotos(p => ({ ...p, [field]: a }));
      sendPhoto(field, a, pa => setPhotos(p => ({ ...p, [field]: pa })));
      setErrors(p => ({ ...p, [field]: undefined })); setFormError('');
    }
  };

  const rejectedKeys = rejected.map(r => r.key);
  // register: every document the admin asked for. resend: only the ones that were turned away.
  const docs = (cfg?.documents || []).filter(d => (resend ? rejectedKeys.includes(d.key) : true));
  const reasonOf = key => rejected.find(r => r.key === key)?.reason || '';

  // The problems of one step (0 your details + photo, 1 services, 2 documents + bank); -1 is every step at once (a "send again" is one page).
  const errorsFor = i => {
    const e = {};
    const all = resend || i < 0;
    if (all || i === 0) {
      if (f.name.trim().length < 2) e.name = 'Enter your name.';
      if (f.email.trim() && !EMAIL.test(f.email.trim())) e.email = 'Enter a valid email or leave it empty.';
      if (f.address.trim().length < 3) e.address = 'Enter your address.';
      if (f.city.trim().length < 2) e.city = 'Enter your city.';
      if (!resend && !photos.profilePhoto) e.profilePhoto = 'Add your profile photo.';
    }
    if (all || i === 1) {
      if (!serviceIds.length) e.serviceIds = 'Choose at least one service you give.';
    }
    if (!resend && (i === 2 || i < 0)) {
      const acc = bank.accountNumber.replace(/\s/g, '');
      if (bank.holderName.trim().length < 2) e.bank_holderName = 'Enter the account holder name.';
      if (!ACCOUNT.test(acc)) e.bank_accountNumber = 'The account number is 9 to 18 digits.';
      else if (bank.confirmAccount.replace(/\s/g, '') !== acc) e.bank_confirmAccount = 'The two account numbers do not match.';
      if (!IFSC.test(bank.ifsc.trim().toUpperCase())) e.bank_ifsc = 'The IFSC code looks wrong (like HDFC0001234).';
      if (bank.upiId.trim() && !UPI.test(bank.upiId.trim())) e.bank_upiId = 'The UPI ID looks wrong (like name@bank).';
    }
    if (all || i === 2) docs.forEach(d => { if ((resend || d.required) && !photos[`doc_${d.key}`]) e[`doc_${d.key}`] = resend ? 'Send this document again.' : 'This document is required.'; });
    return e;
  };
  const check = (i = -1) => {
    const e = errorsFor(i);
    setErrors(e);
    return Object.keys(e).length === 0;
  };

  const next = () => {
    if (!check(step)) { setFormError('Please fix the highlighted fields.'); return; }
    setFormError('');
    // the finished step is kept on the server: signing in again later carries on from the next one
    if (draftKey) saveDraft('worker', draftKey, step + 1, { ...f, serviceIds, bank }).catch(() => {});
    setStep(step + 1);
    scroller.current?.scrollTo({ y: 0, animated: false });
  };

  const submit = async () => {
    if (inFlight.current) return; // a second tap while sending must not send twice
    if (!check()) {
      setFormError('Please fix the highlighted fields.');
      if (!resend) { const bad = [0, 1, 2].find(i => Object.keys(errorsFor(i)).length > 0); if (bad !== undefined) setStep(bad); } // show the step that needs fixing
      return;
    }
    inFlight.current = true;
    setBusy(true);
    setFormError('');
    try {
      // the phone's push address goes with the application, so the decision (approved / turned away) reaches this phone
      const fcmToken = await pushTokenForSignIn();
      const values = { phone, fcmToken, name: f.name.trim(), email: f.email.trim(), address: f.address.trim(), city: f.city.trim(), serviceIds, acceptTerms: 'true' };
      if (!resend) Object.assign(values, { bankHolderName: bank.holderName.trim(), bankAccountNumber: bank.accountNumber.replace(/\s/g, ''), bankIfsc: bank.ifsc.trim().toUpperCase(), bankUpiId: bank.upiId.trim() });
      const form = worker.buildForm(values, photos);
      const d = resend ? await worker.reverify(form) : await worker.register(form);
      onSubmitted(d?.worker || null);
    } catch (e) {
      const field = e?.details?.field || e?.data?.details?.field;
      const key = { bankHolderName: 'bank_holderName', bankAccountNumber: 'bank_accountNumber', bankIfsc: 'bank_ifsc', bankUpiId: 'bank_upiId' }[field];
      if (key) setErrors(p => ({ ...p, [key]: e?.message }));
      setFormError(key ? 'Please fix the highlighted fields.' : (e?.message || 'Could not send your application. Try again.'));
    } finally {
      inFlight.current = false;
      if (alive.current) setBusy(false);
    }
  };

  return (
    <KeyboardAvoidingView style={[s.screen, { backgroundColor: colors.bg, paddingBottom: kb ? kb + 24 : 0 }]} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} backgroundColor="transparent" translucent />
      <StepHeader title={resend ? 'Application Update' : 'Service Partner Sign-up'} steps={resend ? null : STEPS} step={step} onBack={back} />

      {state === 'loading' && <ActivityIndicator color={colors.primary} style={{ marginTop: 60 }} />}

      {state === 'error' && (
        <View style={{ alignItems: 'center', padding: 28, gap: 8 }}>
          <WifiOff color={colors.textMuted} size={34} />
          <AppText style={{ color: colors.text, fontSize: fs.section, fontWeight: fw.semibold, marginTop: 6 }}>Could not open the form.</AppText>
          <AppText style={{ color: colors.textSecondary, fontSize: fs.secondary, textAlign: 'center' }}>{loadError}</AppText>
          <TouchableOpacity onPress={() => { setState('loading'); load(); }} activeOpacity={0.85} accessibilityRole="button"
            style={{ minHeight: 40, paddingHorizontal: 22, borderRadius: radius.pill, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center', marginTop: 8 }}>
            <AppText style={{ color: '#FFFFFF', fontSize: fs.body, fontWeight: fw.semibold }}>Try again</AppText>
          </TouchableOpacity>
        </View>
      )}

      {state === 'ready' && (
        <ScrollView ref={scroller} keyboardShouldPersistTaps="handled" contentContainerStyle={[s.pad, { paddingTop: 16, paddingBottom: 48 }]} showsVerticalScrollIndicator={false}>
          {(resend || step === 0) && <AppText style={s.title}>{resend ? 'Send Your Application Again' : 'Tell Us About You'}</AppText>}
          {(resend || step === 0) && (
            <AppText style={s.sub}>
              {resend
                ? 'Correct what the team asked for and send it again. You can sign in as soon as you are approved.'
                : `Fill this once. Our team checks it, usually within 1 to 2 working days. Your number is +91 ${phone}. What you finish is saved, so you can carry on later.`}
            </AppText>
          )}

          {resend && rejected.length > 0 && (
            <View style={{ flexDirection: 'row', gap: 10, borderRadius: radius.md, padding: 14, marginTop: 14, backgroundColor: colors.dangerLight }}>
              <CircleAlert color={colors.danger} size={20} />
              <View style={{ flex: 1 }}>
                <AppText style={{ color: colors.danger, fontSize: fs.cardTitle, fontWeight: fw.semibold }}>Documents to send again</AppText>
                {rejected.map(r => (
                  <AppText key={r.key} style={{ color: colors.danger, fontSize: fs.secondary, marginTop: 3, lineHeight: lh.secondary }}>{`${r.label}${r.reason ? `: ${r.reason}` : ''}`}</AppText>
                ))}
              </View>
            </View>
          )}

          {(resend || step === 0) && (
          <Section Icon={User} title="Your details" sub="As on your ID. Jobs and payments use this.">
            <Field required label="Full name" value={f.name} onChangeText={t => set('name', t)} maxLength={80} autoCapitalize="words" error={errors.name} />
            <Field label="Email (optional)" value={f.email} onChangeText={t => set('email', t)} keyboardType="email-address" autoCapitalize="none" error={errors.email} />
            <Field required label="Address" value={f.address} onChangeText={t => set('address', t)} maxLength={300} error={errors.address} />
            <Field required label="City" value={f.city} onChangeText={t => set('city', t)} maxLength={100} autoCapitalize="words" error={errors.city} />
            {!resend && (
              <PhotoPick label="Your photo" required value={photos.profilePhoto} error={errors.profilePhoto} onPick={src => choose('profilePhoto', src)} />
            )}
          </Section>
          )}

          {(resend || step === 1) && (
          <Section Icon={Wrench} title="Services you give" sub="Choose every service you can do. Jobs for these will reach you. You can change this later.">
            {(cfg?.categories || []).length === 0 && <AppText style={{ color: colors.textSecondary, fontSize: fs.secondary, marginTop: 10 }}>No services are available yet. Please try again later.</AppText>}
            {(cfg?.categories || []).map(c => (
              <View key={c.id} style={{ marginTop: 12 }}>
                <AppText style={{ color: colors.text, fontWeight: fw.semibold, fontSize: fs.secondary, marginBottom: 6 }}>{c.name}</AppText>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
                  {c.services.map(sv => <Chip key={sv.id} label={sv.name} on={serviceIds.includes(sv.id)} onPress={() => toggleService(sv.id)} />)}
                </View>
              </View>
            ))}
            {!!errors.serviceIds && <AppText style={s.err}>{errors.serviceIds}</AppText>}
          </Section>
          )}

          {(resend || step === 2) && docs.length > 0 && (
            <Section Icon={FileText} title={resend ? 'Documents' : 'Your documents'} sub="Photos are stored privately. Only our team can see them.">
              {docs.map(d => (
                <View key={d.key}>
                  {resend && !!reasonOf(d.key) && <AppText style={{ color: colors.danger, fontSize: fs.meta, marginTop: 10 }}>{`Turned away: ${reasonOf(d.key)}`}</AppText>}
                  <PhotoPick label={d.label} required={resend || d.required} value={photos[`doc_${d.key}`]} error={errors[`doc_${d.key}`]} onPick={src => choose(`doc_${d.key}`, src)} />
                </View>
              ))}
            </Section>
          )}
          {!resend && step === 2 && (
            <Section Icon={Landmark} title="Where to send your earnings" sub="Paid to this account, in your own name. Only our team can see it, and only the last 4 digits of the account number.">
              <Field required label="Account holder name" value={bank.holderName} onChangeText={t => setB('holderName', t)} maxLength={80} autoCapitalize="words" error={errors.bank_holderName} />
              <Field required label="Account number" value={bank.accountNumber} onChangeText={t => setB('accountNumber', t)} kind="account" error={errors.bank_accountNumber} />
              <Field required label="Confirm account number" value={bank.confirmAccount} onChangeText={t => setB('confirmAccount', t)} kind="account" error={errors.bank_confirmAccount} />
              <Field required label="IFSC code" value={bank.ifsc} onChangeText={t => setB('ifsc', t)} kind="ifsc" error={errors.bank_ifsc} />
              <Field label="UPI ID (optional)" value={bank.upiId} onChangeText={t => setB('upiId', t)} autoCapitalize="none" error={errors.bank_upiId} />
            </Section>
          )}

          {!!formError && <AppText style={[s.err, { marginTop: 14 }]} accessibilityLiveRegion="polite">{formError}</AppText>}
          {!resend && step < STEPS.length - 1
            ? <Button title="Continue" onPress={next} />
            : <Button title={resend ? 'Send again' : 'Send for review'} loadingTitle="Sending..." onPress={submit} loading={busy} />}
        </ScrollView>
      )}
    </KeyboardAvoidingView>
  );
}
