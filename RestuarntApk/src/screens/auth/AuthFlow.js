import React, { useCallback, useEffect, useRef, useState } from 'react';
import { BackHandler, Keyboard, KeyboardAvoidingView, Platform, ScrollView, StatusBar, TouchableOpacity, View, useWindowDimensions } from 'react-native';
import { fs, lh, fw } from '../../theme/typography';
import AppText from '../../components/AppText';
import { ArrowLeft, ArrowRight, Send, ShieldCheck, User } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../../theme';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import { requestOtp as restaurantRequestOtp } from '../../api/auth';
import * as grocery from '../../api/grocery';
import * as workerApi from '../../api/worker';
import { prefetchPartnerDocs } from '../../api/partnerDocs';
import { fetchDraft } from '../../api/draft';
import { preparePushTokenForSignIn, pushTokenForSignIn } from '../../utils/push';
import { useAppConfig } from '../../context/AppConfigContext';
import { Button, GhostButton, OtpBoxes, useAuthStyles } from './ui';
import Hero from './Hero';
import PhoneField from './PhoneField';
import { DragHandle, GradientButton, IconCircle, Waves } from './Decor';
import RegisterScreen from './RegisterScreen';
import GroceryRegisterScreen from './GroceryRegisterScreen';
import ResubmitDocumentsScreen from './ResubmitDocumentsScreen';
import WorkerRegisterScreen from './WorkerRegisterScreen';
import TermsAccept from './Terms';

const OTP_LENGTH = 6;
const SHEET_OVERLAP = 28;
const validPhone = p => /^[6-9]\d{9}$/.test(p);
const pretty = p => `${p.slice(0, 5)} ${p.slice(5)}`.trim();

/**
 * Everything a signed-out partner sees: phone, code, then sign-in, the sign-up form, or the review status.
 * The kind picked on the first screen is the account that opens: one number can hold a restaurant, a store and a worker account, each with its own
 * sign-in. A number with an account of that kind signs in; a number without one starts that kind's registration.
 */
export default function AuthFlow({ kind = 'restaurant', onChangeType }) {
  const isGrocery = kind === 'grocery';
  const loginPhoto = { restaurant: require('../../assets/partner/login_restaurant.webp'), grocery: require('../../assets/partner/login_grocery.webp'), worker: require('../../assets/partner/login_worker.webp') }[kind || 'restaurant'];
  const otpPhoto = require('../../assets/partner/otp_common.webp'); // the same picture for every kind on the code screen (and the status screens after it)
  const isWorker = kind === 'worker'; // a home-services worker: own sign-up (WorkerRegisterScreen) and own endpoints
  const requestOtp = isWorker ? workerApi.requestOtp : isGrocery ? grocery.requestOtp : restaurantRequestOtp;
  const config = useAppConfig();
  const s = useAuthStyles();
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const { width, height } = useWindowDimensions();
  const { verifyOtp, signInQc, signInWorker } = useAuth();
  const { showToast, hideToast } = useToast();

  const [step, setStep] = useState('phone'); // phone | otp | register | docs | pending | rejected | approved
  useEffect(() => { // the sign-up form opens at once after the code, with the admin's lists already here
    if (kind === 'worker') workerApi.prefetchOnboardingConfig();
    else prefetchPartnerDocs(kind === 'grocery' ? 'qc' : 'food');
  }, [kind]);
  const [accepted, setAccepted] = useState(false);
  const [token, setToken] = useState(''); // grocery: the onboarding token from the code step
  const [draftToken, setDraftToken] = useState(''); // opens this number's half-filled sign-up saved on the server
  const [draft, setDraft] = useState(null); // that saved sign-up { step, data, files }, loaded before the form opens
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [wait, setWait] = useState(0);
  const [info, setInfo] = useState(null);
  const inFlight = useRef(false);
  const scroller = useRef(null);
  const [kbHeight, setKbHeight] = useState(0);
  const stepRef = useRef('phone');
  stepRef.current = step;
  const changeTypeRef = useRef(onChangeType);
  changeTypeRef.current = onChangeType;

  // Android back steps back through the flow (phone -> partner type) instead of closing the app.
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (stepRef.current === 'phone') {
        if (!changeTypeRef.current) return false;
        changeTypeRef.current();
        return true;
      }
      setStep('phone');
      setCode('');
      setError('');
      hideToast();
      return true;
    });
    return () => sub.remove();
  }, [hideToast]);

  // The keyboard overlays the window instead of resizing it: pad the content by its height and scroll the form into view.
  useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', e => {
      setKbHeight(e.endCoordinates?.height || 0);
      if (stepRef.current === 'phone') {
        setTimeout(() => scroller.current?.scrollToEnd({ animated: true }), 80);
      }
    });
    const hide = Keyboard.addListener('keyboardDidHide', () => setKbHeight(0));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);

  useEffect(() => {
    if (wait <= 0) return undefined;
    const t = setTimeout(() => setWait(w => w - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);

  // A tap while a request is running is ignored (double-tap would otherwise send two codes / two verifications).
  const guarded = useCallback(
    async fn => {
      if (inFlight.current) return;
      inFlight.current = true;
      setBusy(true);
      setError('');
      try {
        await fn();
      } catch (e) {
        let msg = e.message || 'Something went wrong. Try again.';
        if (msg.toLowerCase().includes('not right') || msg.toLowerCase().includes('wrong') || msg.toLowerCase().includes('expired')) {
          msg = 'Invalid or expired code.';
        }
        setError(msg);
        showToast({
          type: 'error',
          title: stepRef.current === 'otp' ? 'Invalid code' : 'Verification error',
          message: msg,
          duration: 4000,
        });
      } finally {
        inFlight.current = false;
        setBusy(false);
      }
    },
    [showToast]
  );

  const sendCode = () =>
    guarded(async () => {
      if (!validPhone(phone)) throw new Error('Enter a valid 10-digit mobile number.');
      if (!accepted) throw new Error('Accept the Terms & Conditions and Privacy Policy to continue.');
      const d = await requestOtp(phone);
      preparePushTokenForSignIn(); // two Firebase trips: done while the partner reads the code, not after "Verify"
      setWait(d?.resendAfterSeconds ?? 30);
      setCode('');
      setStep('otp');
      showToast({
        type: 'info',
        title: 'OTP sent',
        message: `6-digit code sent to +91 ${pretty(phone)}.`,
        duration: 3500,
      });
    });

  const resend = () =>
    guarded(async () => {
      const d = await requestOtp(phone);
      setWait(d?.resendAfterSeconds ?? 30);
      setCode('');
      showToast({
        type: 'info',
        title: 'OTP resent',
        message: `New code sent to +91 ${pretty(phone)}.`,
        duration: 3500,
      });
    });

  // The saved half-filled sign-up of this number (app closed or reinstalled). Loaded BEFORE the form opens so it starts at the right step; a failure just means an empty form.
  const loadDraft = async (app, tk) => {
    setDraftToken(tk || '');
    if (!tk) return;
    try { setDraft(await fetchDraft(app, tk)); } catch { /* no saved form: it starts empty */ }
  };

  const verify = () =>
    guarded(async () => {
      if (code.length !== OTP_LENGTH) throw new Error('Enter the 6-digit code.');
      setDraft(null); setDraftToken('');
      if (isWorker) {
        const d = await workerApi.verifyOtp(phone, code, await pushTokenForSignIn());
        if (d?.accessToken) {
          await signInWorker(d);
          showToast({ type: 'success', title: 'Welcome back!', message: 'Signed in successfully.', duration: 2500 });
          return;
        }
        if (d?.needsRegistration) { setInfo(null); await loadDraft('worker', d.draftToken); setStep('register'); return; }
        // waiting, or turned away (the whole application, or some documents): the worker may be allowed to send it again
        const again = d?.isRejected || (d?.rejectedDocuments || []).length > 0;
        setInfo({ worker: d?.worker, reason: d?.rejectionReason, rejectedDocuments: d?.rejectedDocuments || [], restaurant: { restaurantName: d?.worker?.name } });
        setStep(again ? 'rejected' : 'pending');
        return;
      }
      if (isGrocery) {
        const d = await grocery.verifyOtp(phone, code, await pushTokenForSignIn());
        if (d?.state === 'approved' && d?.session?.accessToken) { await signInQc(d.session); return; } // an approved store goes straight in
        const app = d?.application || {};
        setToken(d?.onboardingToken || '');
        if (d?.draftToken) await loadDraft('seller', d.draftToken); // only a brand-new applicant is given one
        setInfo({ restaurant: { restaurantName: app.restaurantName }, reason: app.rejectionReason, application: d?.application });
        if (d?.state === 'approved') setStep('approved');
        else if (d?.state === 'pending' || d?.state === 'rejected') setStep(d.state);
        else setStep('register');
        return;
      }
      const r = await verifyOtp(phone, code);
      if (r.kind === 'session') {
        showToast({
          type: 'success',
          title: 'Welcome back!',
          message: 'Signed in successfully.',
          duration: 2500,
        });
        return;
      }
      if (r.kind === 'register') await loadDraft('restaurant', r.draftToken);
      setInfo(r);
      setStep(r.kind);
    });

  const toPhone = () => {
    setStep('phone');
    setCode('');
    setError('');
    hideToast();
  };

  // Applying again after a turn-down: the form starts with what the owner had written (the documents and photos are asked for again).
  const reapplyFrom = i => {
    if (i?.kind !== 'rejected' || !i.restaurant) return undefined;
    const a = i.restaurant;
    const out = {};
    ['restaurantName', 'description', 'ownerName', 'ownerEmail', 'primaryContactNumber'].forEach(k => { if (typeof a[k] === 'string' && a[k]) out[k] = a[k]; });
    return Object.keys(out).length ? out : undefined;
  };

  // An applicant the admin turned down cannot sign in, so BEFORE sign-in they get this screen: the reason, and the documents to send again.
  if (isWorker && (step === 'register' || step === 'docs')) {
    const resend = step === 'docs';
    return (
      <WorkerRegisterScreen
        phone={phone}
        mode={resend ? 'resend' : 'register'}
        rejected={resend ? info?.rejectedDocuments || [] : []}
        initial={resend ? info?.worker : undefined}
        draftToken={draftToken}
        draft={draft}
        onBack={() => (resend ? setStep('rejected') : toPhone())}
        onSubmitted={w => {
          setInfo({ worker: w, restaurant: { restaurantName: w?.name } });
          setStep('pending');
        }}
      />
    );
  }

  if (step === 'docs') {
    return (
      <ResubmitDocumentsScreen
        grocery={isGrocery}
        token={isGrocery ? token : info?.onboardingToken}
        application={info?.application}
        onBack={() => setStep('rejected')}
        onSent={name => {
          setInfo({ restaurant: { restaurantName: name || info?.restaurant?.restaurantName } });
          setStep('pending');
        }}
      />
    );
  }

  if (step === 'register' && isGrocery) {
    return (
      <GroceryRegisterScreen
        phone={phone}
        token={token}
        initial={info?.application}
        draftToken={draftToken}
        draft={draft}
        onBack={toPhone}
        onSubmitted={a => {
          setInfo({ restaurant: { restaurantName: a?.restaurantName } });
          setStep('pending');
        }}
      />
    );
  }

  if (step === 'register') {
    return (
      <RegisterScreen
        phone={phone}
        initial={reapplyFrom(info)}
        draftToken={draftToken}
        draft={draft}
        onBack={toPhone}
        onSubmitted={r => {
          setInfo({ restaurant: r });
          setStep('pending');
        }}
      />
    );
  }

  const heroProps = {
    phone: isWorker
      ? { title: 'Service Partner', subtitle: 'Get jobs near you and earn on your own time.' }
      : isGrocery
      ? { title: 'Grocery Partner', subtitle: 'Reach nearby customers and grow your store.' }
      : { title: 'Restaurant Partner', subtitle: 'Manage orders, menu and payouts, all in one place.' },
    otp: { title: 'Verify Your Number', subtitle: 'One quick step and you are in.' },
    pending: { title: 'Application Received', subtitle: isWorker ? 'We are checking your details.' : isGrocery ? 'We are reviewing your store.' : 'We are reviewing your restaurant.' },
    rejected: { title: 'Application Update', subtitle: 'Your application needs a few changes.' },
    approved: { title: 'You Are Approved', subtitle: 'Welcome aboard.' },
  }[step];

  const card = () => {
    if (step === 'approved') {
      return (
        <>
          <AppText style={s.cardTitle}>Your Store Is Approved</AppText>
          <AppText style={s.cardSub}>The grocery partner dashboard is coming soon. We will let you know as soon as you can start taking orders.</AppText>
          {!!info?.restaurant?.restaurantName && (
            <View style={s.banner}>
              <AppText style={[s.bannerText, { fontWeight: fw.bold }]}>{info.restaurant.restaurantName}</AppText>
            </View>
          )}
          <GhostButton title="Back to login" onPress={toPhone} />
        </>
      );
    }

    if (step === 'pending' || step === 'rejected') {
      const rejected = step === 'rejected';
      const canFixDocs = isWorker ? true : isGrocery ? !!token : !!info?.onboardingToken; // the code's token: with it the applicant can send the documents again, signed out
      return (
        <>
          <AppText style={s.cardTitle}>{rejected ? 'Not Approved Yet' : 'Under Review'}</AppText>
          <AppText style={s.cardSub}>
            {rejected && isWorker
              ? (info?.worker?.status === 'rejected' ? 'Your application was not approved. Correct what is needed and send it again; you can sign in once you are approved.' : 'Some of your documents need to be sent again. You can sign in once you are approved.')
              : rejected
              ? 'Your registration was not approved. Fix the documents and send them again; you can sign in once it is approved.'
              : 'Our team is checking your documents. This usually takes 1 to 2 working days. You can log in once it is approved.'}
          </AppText>
          {!!info?.restaurant?.restaurantName && (
            <View style={s.banner}>
              <AppText style={[s.bannerText, { fontWeight: fw.bold }]}>{info.restaurant.restaurantName}</AppText>
              {rejected && !!info.reason && <AppText style={[s.bannerText, { marginTop: 6 }]}>Reason: {info.reason}</AppText>}
            </View>
          )}
          {rejected && isWorker && !!info?.rejectedDocuments?.length && (
            <View style={s.banner}>
              {info.rejectedDocuments.map(d => <AppText key={d.key} style={[s.bannerText, { marginTop: 4 }]}>{`${d.label}${d.reason ? `: ${d.reason}` : ''}`}</AppText>)}
            </View>
          )}
          {rejected && canFixDocs && <Button title={isWorker ? 'Correct & send again' : 'Fix & send documents again'} onPress={() => setStep('docs')} />}
          {/* Only the documents the admin turned down can be sent again here; other details are changed after approval, inside the app. */}
          {rejected && !canFixDocs && <Button title="Apply again" onPress={() => setStep('register')} />}
          <GhostButton title="Back to login" onPress={toPhone} />
        </>
      );
    }

    if (step === 'otp') {
      return (
        <>
          <AppText style={s.cardTitle}>Enter the 6-digit Code</AppText>
          <AppText style={s.cardSub}>
            Sent to <AppText style={{ fontWeight: fw.bold, color: colors.text }}>+91 {pretty(phone)}</AppText>
          </AppText>
          <View style={{ marginTop: 26, marginBottom: 8 }}>
            <OtpBoxes
              length={OTP_LENGTH}
              value={code}
              onChange={t => {
                setCode(t);
                if (error) setError('');
              }}
              error={!!error}
            />
            {!!error && <AppText style={[s.err, { textAlign: 'center', marginTop: 10 }]} accessibilityLiveRegion="polite">{error}</AppText>}
          </View>
          <Button
            title="Verify & continue"
            onPress={verify}
            loading={busy}
            noSpinner
            disabled={code.length !== OTP_LENGTH}
          />
          <View style={{ alignItems: 'center', marginTop: 14 }}>
            {wait > 0 ? (
              <View style={s.timerPill}>
                <AppText style={s.timerText}>Resend code in 0:{String(wait).padStart(2, '0')}</AppText>
              </View>
            ) : (
              <GhostButton title="Resend code" onPress={resend} disabled={busy} />
            )}
          </View>
          <GhostButton title="Wrong number? Change it" onPress={toPhone} />
        </>
      );
    }

    return (
      <>
        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
          <IconCircle size={52} bg={colors.primaryLight}>
            <User color={colors.primary} fill={colors.primary} size={26} />
          </IconCircle>
          <View style={{ flex: 1, marginLeft: 14 }}>
            <AppText style={[s.cardTitle, { fontSize: fs.cardTitle, fontWeight: fw.bold }]}>Log In or Sign Up</AppText>
            <AppText style={[s.cardSub, { fontSize: fs.meta, lineHeight: lh.meta, marginTop: 3 }]}>Enter your mobile number. We will send you a 6-digit code by SMS.</AppText>
          </View>
        </View>
        <PhoneField
          value={phone}
          onChangeText={t => {
            setPhone(t);
            if (error) setError('');
          }}
          onSubmitEditing={phone.length === 10 ? sendCode : undefined}
          error={error}
        />
        <TermsAccept accepted={accepted} onChange={v => { setAccepted(v); if (error) setError(''); }} />
        <GradientButton title="Send OTP" loadingTitle="Sending..." icon={Send} color={colors.primary} onPress={sendCode} loading={busy} noSpinner disabled={phone.length !== 10 || !accepted} style={{ marginTop: 20 }} />
        <View style={[s.trust, { backgroundColor: colors.surfaceLight, borderRadius: 16, paddingHorizontal: 18, paddingVertical: 14 }]}>
          <ShieldCheck color={colors.textSecondary} size={24} />
          <AppText style={[s.trustText, { marginLeft: 14 }]}>
            {isWorker ? 'New here? You will be guided through sign-up after verifying.' : isGrocery ? 'New seller? You will be guided through registration after verifying.' : 'New restaurant? You will be guided through registration after verifying.'}
          </AppText>
        </View>
        {!!onChangeType && (
          <TouchableOpacity onPress={onChangeType} activeOpacity={0.7} accessibilityRole="button" style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingVertical: 14 }}>
            <AppText style={{ flexShrink: 1, textAlign: 'center', color: colors.primary, fontSize: fs.meta, fontWeight: fw.semibold }}>
              {isWorker ? 'Not a service partner? Change partner type' : isGrocery ? 'Not a grocery store? Change partner type' : 'Not a restaurant? Change partner type'}
            </AppText>
            <ArrowRight color={colors.primary} size={14} />
          </TouchableOpacity>
        )}
      </>
    );
  };

  const backTop = insets.top + (Platform.OS === 'android' ? 12 : 8);

  return (
    <KeyboardAvoidingView style={s.screen} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <StatusBar barStyle="light-content" backgroundColor="transparent" translucent />
      <ScrollView
        ref={scroller}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ flexGrow: 1, paddingBottom: kbHeight }}
        bounces={false}
      >
        <View>
          <Hero
            compact={step !== 'phone'}
            width={width}
            minHeight={Math.round(height * (step === 'phone' ? 0.46 : 0.32))}
            overlap={SHEET_OVERLAP}
            leaves
            imageUrl={step === 'phone' ? config.loginImageUrl : config.verifyImageUrl}
            localImage={step === 'phone' ? loginPhoto : otpPhoto}
            {...heroProps}
          />
          {(step !== 'phone' || !!onChangeType) && (
            <TouchableOpacity
              style={[s.back, { top: backTop }]}
              onPress={step === 'phone' ? onChangeType : toPhone}
              hitSlop={12}
              activeOpacity={0.8}
            >
              <ArrowLeft color="#fff" size={22} />
            </TouchableOpacity>
          )}
        </View>
        {/* the form sits on a full-width sheet that covers the bottom of the banner */}
        <View style={{ flexGrow: 1, marginTop: -SHEET_OVERLAP, backgroundColor: colors.cardBg, borderTopLeftRadius: 30, borderTopRightRadius: 30, overflow: 'hidden' }}>
          <Waves left={colors.primary} right={colors.primary} />
          <View style={{ paddingHorizontal: 24, paddingTop: 12, paddingBottom: insets.bottom + 24 }}>
            <DragHandle />
            <View style={{ marginTop: 18 }}>{card()}</View>
          </View>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
