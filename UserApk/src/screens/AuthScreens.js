import React, { useEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  TextInput,
  StyleSheet,
  ScrollView,
  KeyboardAvoidingView,
  Platform,
  Keyboard,
  Dimensions,
  ImageBackground,
  ActivityIndicator,
} from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import Svg, { Path } from 'react-native-svg';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useNavigation } from '@react-navigation/native';
import { useHardwareBack } from '../hooks/useHardwareBack';
import { ArrowLeft, Phone, User, Mail, Check, AlertCircle, CheckCircle2, Info } from 'lucide-react-native';
import { radius, useTheme, useThemedStyles, ThemeOverride } from '../theme';
import { BottomSheet } from '../components/Kit';
import { useAppConfig } from '../navigation/AppConfigContext';
import { publicApi } from '../api/client';
import Press from '../components/Pressable';
import MaterialField from '../components/Field';
import { TextInput as PaperInput } from 'react-native-paper';
import { useAuth } from '../navigation/AuthContext';
import { requestOtp, verifyOtp } from '../api/auth';
import { updateProfile } from '../api/commerce';

const OTP_LEN = 4;
/** A message under a field or a step: error (red), info (brand) or success (green). Read out by screen readers when it appears. */
export function Notice({ kind = 'error', text, style }) {
  const s = useThemedStyles(makeAuthStyles);
  const { colors } = useTheme();
  if (!text) return null;
  const tone = kind === 'error' ? colors.danger : kind === 'success' ? colors.success : colors.primary;
  const Icon = kind === 'error' ? AlertCircle : kind === 'success' ? CheckCircle2 : Info;
  return (
    <View style={[s.notice, style]} accessibilityLiveRegion="polite" accessibilityRole={kind === 'error' ? 'alert' : undefined}>
      <Icon size={15} color={tone} style={{ marginTop: 1 }} />
      <Text style={[s.noticeText, { color: tone }]}>{text}</Text>
    </View>
  );
}

export function Field({ icon: Icon, prefix, label, placeholder, error, ...props }) {
  const { colors } = useTheme();
  return (
    <MaterialField
      label={label}
      placeholder={placeholder}
      error={error}
      prefix={prefix}
      left={Icon ? <PaperInput.Icon icon={() => <Icon size={20} color={error ? colors.danger : colors.muted} />} /> : undefined}
      containerStyle={{ marginTop: 6 }}
      {...props}
    />
  );
}

// what each field must look like; every message says what to fix
const phoneMsg = p => (!p ? 'Enter your mobile number' : p.length < 10 ? `Enter all 10 digits (${p.length} of 10 entered)` : !/^[6-9]/.test(p) ? 'A mobile number starts with 6, 7, 8 or 9' : '');
const nameMsg = n => {
  const t = (n || '').trim();
  if (!t) return 'Enter your full name';
  if (t.length < 2) return 'Your name is too short';
  if (!/^[A-Za-zऀ-ॿ][A-Za-zऀ-ॿ .'-]*$/.test(t)) return 'Use letters only in your name';
  return '';
};
// A friend's invite code: optional, letters and digits only (the server ignores one it does not know)
const refMsg = r => (r && !/^[A-Za-z0-9]{4,8}$/.test(r.trim()) ? 'An invite code has 4 to 8 letters or digits. Leave it empty if you have none' : '');
const emailMsg = e => (e && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e.trim()) ? 'Enter a valid email like name@example.com, or leave it empty' : '');
const HEX = /^#[0-9a-fA-F]{6}$/;
const rgba = (hex, a) => `rgba(${parseInt(hex.slice(1, 3), 16)}, ${parseInt(hex.slice(3, 5), 16)}, ${parseInt(hex.slice(5, 7), 16)}, ${a})`;
const darken = (hex, k = 0.82) => '#' + [1, 3, 5].map(i => Math.round(parseInt(hex.slice(i, i + 2), 16) * k).toString(16).padStart(2, '0')).join('');

/**
 * The log in / sign up screens wear the admin's colours (Master settings > Customer app): the brand colour for links, the active field and
 * highlights, and a gradient for the button. Nothing set = the app's own colours. Everything inside reads them through the usual theme.
 */
export function AuthThemeScope({ children }) {
  const { auth } = useAppConfig();
  const brand = React.useMemo(() => {
    const p = HEX.test(auth?.primaryColor || '') ? auth.primaryColor : '';
    const from = HEX.test(auth?.buttonFrom || '') ? auth.buttonFrom : '';
    const to = HEX.test(auth?.buttonTo || '') ? auth.buttonTo : '';
    if (!p && !from && !to) return null;
    const b = {};
    if (p) Object.assign(b, { primary: p, dark: darken(p), light: rgba(p, 0.12), glow: rgba(p, 0.25) });
    const g0 = from || to || p;
    const g1 = to || from || p;
    if (g0 && g1) b.gradient = [g0, g1];
    return b;
  }, [auth]);
  return <ThemeOverride brand={brand}>{children}</ThemeOverride>;
}

/** The mandatory Terms / Privacy tick. The pages open in a sheet; a page the admin has not written is plain text, not a link. */
function LegalCheck({ checked, onChange, error }) {
  const s = useThemedStyles(makeAuthStyles);
  const { colors } = useTheme();
  const { legal } = useAppConfig();
  const [open, setOpen] = useState(null); // 'terms' | 'privacy'
  const [page, setPage] = useState({ loading: false, text: '', error: '' });
  const load = async kind => {
    setPage({ loading: true, text: '', error: '' });
    try {
      const d = await publicApi(`/partner-app/legal/${kind}`);
      setPage({ loading: false, text: d?.text || '', error: '' });
    } catch (e) {
      setPage({ loading: false, text: '', error: e?.message || 'Could not load this page' });
    }
  };
  const show = kind => {
    setOpen(kind);
    load(kind);
  };
  const doc = (kind, label) =>
    legal?.[kind] ? (
      <Text style={s.legalLink} onPress={() => show(kind)} accessibilityRole="link">
        {label}
      </Text>
    ) : (
      <Text style={s.legalPlain}>{label}</Text>
    );
  return (
    <View style={{ marginTop: 18 }}>
      <View style={s.checkRow}>
        <Press
          onPress={() => onChange(!checked)}
          hitSlop={10}
          accessibilityRole="checkbox"
          accessibilityState={{ checked }}
          accessibilityLabel="I agree to the Terms and Conditions and the Privacy Policy"
          style={[s.checkBox, checked && s.checkBoxOn, !!error && !checked && s.checkBoxErr]}
        >
          {checked ? <Check size={15} color={colors.onPrimary} strokeWidth={3.2} /> : null}
        </Press>
        <Text style={s.checkText}>
          I agree to the {doc('terms', 'Terms & Conditions')} and the {doc('privacy', 'Privacy Policy')}
        </Text>
      </View>
      {!!error && !checked && <Notice kind="error" text={error} style={{ marginTop: 8 }} />}
      <BottomSheet
        visible={!!open}
        onClose={() => setOpen(null)}
        tall
        title={open === 'privacy' ? 'Privacy Policy' : 'Terms & Conditions'}
      >
        {page.loading ? (
          <ActivityIndicator color={colors.primary} style={{ marginVertical: 24 }} />
        ) : page.error ? (
          <View style={{ paddingVertical: 16 }}>
            <Text style={s.err}>{page.error}</Text>
            <Press onPress={() => load(open)} style={{ marginTop: 10 }}>
              <Text style={s.link}>Try again</Text>
            </Press>
          </View>
        ) : (
          <Text style={s.legalBody}>{page.text || 'This page is not available yet.'}</Text>
        )}
      </BottomSheet>
    </View>
  );
}

export function Shell({ title, sub, back, children, mode = 'login', verify = false }) {
  const s = useThemedStyles(makeAuthStyles);
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const { auth } = useAppConfig();
  // the enter-the-code screen has its own picture; without one it keeps the picture of the screen it came from
  const image = (verify && auth?.verifyImage) || (mode === 'signup' ? auth?.signupImage || auth?.loginImage : auth?.loginImage) || '';
  const scrollRef = useRef(null);
  // the keyboard covers the lower half: lift the page above it and bring the button into view
  const kbOpen = useRef(Keyboard.isVisible());
  const toEnd = () => setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 60);
  useEffect(() => {
    const show = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow', () => {
      kbOpen.current = true;
      toEnd();
    });
    const hide = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide', () => {
      kbOpen.current = false;
    });
    if (kbOpen.current) toEnd();
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: colors.bg }}
      behavior="padding"
    >
      <ScrollView
        ref={scrollRef}
        onContentSizeChange={() => kbOpen.current && toEnd()}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ flexGrow: 1 }}
      >
        <ImageBackground
          source={image ? { uri: image } : undefined}
          resizeMode="cover"
          resizeMethod="resize"
          style={[s.hero, { paddingTop: insets.top + 10, backgroundColor: '#111317', minHeight: Math.round(Dimensions.get('window').height * 0.3) }]}
        >
          {/* the admin's picture gets a dark wash so the title stays readable; without one, the dark gradient with soft glows */}
          <LinearGradient
            colors={image ? ['rgba(0,0,0,0.3)', 'rgba(0,0,0,0)', 'rgba(0,0,0,0)'] : ['#1A1C23', '#111317', '#0A0B0E']}
            locations={image ? [0, 0.4, 1] : undefined}
            style={StyleSheet.absoluteFill}
            pointerEvents="none"
          />
          {!image ? <View style={s.glowTopRight} pointerEvents="none" /> : null}
          {!image ? <View style={s.glowBottomLeft} pointerEvents="none" /> : null}

          {/* the back button on top; no logo or badge, so the picture is what you see */}
          <View style={s.topBar}>
            {back ? (
              <Press onPress={back} style={s.back} accessibilityRole="button" accessibilityLabel="Back">
                <ArrowLeft size={20} color="#fff" />
              </Press>
            ) : (
              <View style={s.topBarSpacer} />
            )}
          </View>

          {/* the picture ends in a wavy edge that the page colour flows into */}
          <Svg style={s.wave} width={Dimensions.get('window').width} height={56} viewBox="0 0 100 40" preserveAspectRatio="none" pointerEvents="none">
            <Path d="M0,10 C10,10 10,32 24,32 C38,32 38,6 52,6 C66,6 66,32 80,32 C92,32 92,12 100,12 L100,40 L0,40 Z" fill={colors.bg} />
          </Svg>
        </ImageBackground>
        <View style={[s.sheet, { paddingBottom: insets.bottom + 24 }]}>
          {/* the enter-the-code step has its own heading, so the page title is not repeated above it */}
          {verify ? null : <Text style={[s.title, { marginTop: 16 }]}>{title}</Text>}
          {verify ? null : <Text style={s.sub}>{sub}</Text>}
          {children}
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
export function OtpStep({ phone, onVerify, onResend, onBack, onEdit, busy, error }) {
  const s = useThemedStyles(makeAuthStyles);
  const { colors } = useTheme();
  const [code, setCode] = useState('');
  const [left, setLeft] = useState(30);
  const [local, setLocal] = useState('');
  const [info, setInfo] = useState('');
  const ref = useRef(null);
  useEffect(() => {
    if (left <= 0) return;
    const t = setTimeout(() => setLeft(l => l - 1), 1000);
    return () => clearTimeout(t);
  }, [left]);
  // a code the server turned down: empty the boxes and put the cursor back, the message says why
  useEffect(() => {
    if (error) {
      setCode('');
      setInfo('');
      ref.current?.focus();
    }
  }, [error]);
  const shown = local || error;
  const submit = () => {
    if (busy) return;
    if (code.length < OTP_LEN) {
      setLocal(code.length ? `Enter all ${OTP_LEN} digits of the code (${code.length} of ${OTP_LEN} entered)` : `Enter the ${OTP_LEN}-digit code we sent you`);
      ref.current?.focus();
      return;
    }
    onVerify(code);
  };
  const resend = async () => {
    if (busy) return;
    setCode('');
    setLocal('');
    setLeft(30);
    const ok = onResend ? await onResend() : false;
    if (ok) setInfo(`A new code was sent to +91 ${phone}`);
  };
  return (
    <>
      <Text style={[s.h2, { marginTop: 20 }]}>Verify your number</Text>
      <Text style={s.hint}>
        We sent a {OTP_LEN}-digit code to +91 {phone}
      </Text>
      <Press onPress={() => ref.current?.focus()} style={s.otpRow}>
        {Array.from({ length: OTP_LEN }).map((_, i) => (
          <View key={i} style={[s.otpBox, code.length === i && s.otpBoxOn, !!shown && s.otpBoxErr]}>
            <Text style={s.otpText}>{code[i] ?? ''}</Text>
          </View>
        ))}
      </Press>
      <TextInput
        ref={ref}
        value={code}
        onChangeText={t => {
          setCode(t.replace(/\D/g, '').slice(0, OTP_LEN));
          setLocal('');
          setInfo('');
          if (error) onEdit?.();
        }}
        keyboardType="number-pad"
        maxLength={OTP_LEN}
        autoFocus
        accessibilityLabel={`${OTP_LEN}-digit verification code`}
        style={s.hiddenInput}
      />
      <Notice kind="error" text={shown} style={{ justifyContent: 'center' }} />
      {!shown && <Notice kind="success" text={info} style={{ justifyContent: 'center' }} />}
      <Press
        disabled={busy}
        onPress={submit}
        style={[s.cta, busy && s.ctaOff]}
      >
        <LinearGradient
          colors={colors.primaryGradient}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 0 }}
          style={s.ctaGradient}
        >
          <Text style={s.ctaText}>{busy ? 'Verifying...' : 'Verify & Continue'}</Text>
        </LinearGradient>
      </Press>
      <View style={s.rowCenter}>
        {left > 0 ? (
          <Text style={s.hint}>
            Resend code in 0:{String(left).padStart(2, '0')}
          </Text>
        ) : (
          <Press onPress={resend} disabled={busy}>
            <Text style={s.link}>Resend code</Text>
          </Press>
        )}
      </View>
      <Press
        onPress={onBack}
        disabled={busy}
        style={{ alignSelf: 'center', marginTop: 12 }}
      >
        <Text style={s.link}>Change number</Text>
      </Press>
    </>
  );
}
export const validPhone = p => /^[6-9]\d{9}$/.test(p);

/** Shared sign-in steps: send code, verify, and (only if the account has no name) ask for one. */
function useSignIn({ name, ref }) {
  const { completeLogin } = useAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [fresh, setFresh] = useState(null);
  const working = useRef(false);
  const guarded = async fn => {
    if (working.current) return undefined;
    working.current = true;
    setBusy(true);
    setError('');
    try {
      return await fn();
    } catch (e) {
      const m = e?.message || '';
      setError(
        !m || /network request failed|failed to fetch|timeout|timed out|aborted/i.test(m)
          ? 'Could not reach the server. Check your internet connection and try again.'
          : m,
      );
      return undefined;
    } finally {
      working.current = false;
      setBusy(false);
    }
  };
  const sendCode = async phone =>
    !!(await guarded(async () => {
      await requestOtp(phone);
      return true;
    }));
  const verify = (phone, code) =>
    guarded(async () => {
      const d = await verifyOtp({ phone, otp: code, name, ref });
      if (d.needsNamePrompt) setFresh(d.user);
      else completeLogin(d.user);
    });
  const saveName = value =>
    guarded(async () => {
      const d = await updateProfile({ name: value });
      completeLogin({ ...fresh, ...(d?.user || d || {}), name: value });
    });
  return {
    busy,
    error,
    setError,
    fresh,
    sendCode,
    verify,
    saveName,
    skipName: () => completeLogin(fresh),
  };
}

function NameStep({ onSave, onSkip, busy, error }) {
  const s = useThemedStyles(makeAuthStyles);
  const { colors } = useTheme();
  const [name, setName] = useState('');
  const [bad, setBad] = useState('');
  const ok = !busy;
  const save = () => {
    const m = nameMsg(name);
    if (m) return setBad(m);
    onSave(name.trim());
  };
  return (
    <>
      <Text style={s.h2}>What should we call you?</Text>
      <Text style={[s.hint, { marginBottom: 18, marginTop: 4 }]}>
        Your name appears on orders and rides.
      </Text>
      <Field
        label="Full name"
        icon={User}
        value={name}
        onChangeText={t => {
          setName(t);
          setBad('');
        }}
        placeholder="Your name"
        autoCapitalize="words"
        maxLength={60}
        error={bad}
      />
      <Notice kind="error" text={error} style={{ marginTop: 12 }} />
      <Press
        disabled={!ok}
        onPress={save}
        style={[s.cta, !ok && s.ctaOff]}
      >
        <LinearGradient
          colors={colors.primaryGradient}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 0 }}
          style={s.ctaGradient}
        >
          <Text style={s.ctaText}>{busy ? 'Saving...' : 'Continue'}</Text>
        </LinearGradient>
      </Press>
      <Press
        onPress={onSkip}
        disabled={busy}
        style={{ alignSelf: 'center', marginTop: 14 }}
      >
        <Text style={s.link}>Skip for now</Text>
      </Press>
    </>
  );
}
function LoginBody() {
  const s = useThemedStyles(makeAuthStyles);
  const { colors } = useTheme();
  const nav = useNavigation();
  const { cancelPending } = useAuth();
  useEffect(() => cancelPending, [cancelPending]);
  const [phone, setPhone] = useState('');
  const [step, setStep] = useState('phone');
  const [err, setErr] = useState('');
  const [agreed, setAgreed] = useState(false);
  const [needAgree, setNeedAgree] = useState('');
  const flow = useSignIn({});
  const send = async () => {
    if (flow.busy) return;
    // every problem is shown at once, each next to what it is about
    const pm = phoneMsg(phone);
    setErr(pm);
    setNeedAgree(agreed ? '' : AGREE_MSG);
    if (pm || !agreed) return;
    if (await flow.sendCode(phone)) setStep('otp');
  };
  const toPhone = () => {
    flow.setError('');
    setStep('phone');
  };
  // leaving the screen (to Sign up, Terms ...) takes its messages away; they are not there when you come back
  useEffect(
    () =>
      nav.addListener('blur', () => {
        setErr('');
        setNeedAgree('');
        flow.setError('');
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [nav],
  );
  const inName = !!flow.fresh;
  // the back arrow on the first step closes the log in screen (it opens over whatever the customer was doing)
  const leave = () => {
    if (nav.canGoBack()) nav.goBack();
  };
  // on the code step the phone's back key goes back to the number, like the arrow does
  useHardwareBack(step === 'otp' && !inName, toPhone);
  return (
    <Shell
      mode="login"
      verify={step === 'otp'}
      title="Welcome back"
      sub="Log in to order food, book rides and more"
      back={inName ? undefined : step === 'otp' ? toPhone : leave}
    >
      {inName ? (
        <NameStep
          onSave={flow.saveName}
          onSkip={flow.skipName}
          busy={flow.busy}
          error={flow.error}
        />
      ) : step === 'phone' ? (
        <>
          <Field
            label="Mobile number"
            icon={Phone}
            prefix="+91"
            value={phone}
            onChangeText={t => {
              setPhone(t.replace(/\D/g, '').slice(0, 10));
              setErr('');
              if (flow.error) flow.setError('');
            }}
            onBlur={() => setErr(phone ? phoneMsg(phone) : '')}
            keyboardType="number-pad"
            placeholder="98765 43210"
            maxLength={10}
            error={err}
          />
          <LegalCheck checked={agreed} error={needAgree} onChange={v => { setAgreed(v); if (v) setNeedAgree(''); }} />
          <Notice kind="error" text={flow.error} style={{ marginTop: 14 }} />
          <Press
            onPress={send}
            disabled={flow.busy}
            style={[s.cta, flow.busy && s.ctaOff]}
          >
            <LinearGradient
              colors={colors.primaryGradient}
              start={{ x: 0, y: 0 }}
              end={{ x: 1, y: 0 }}
              style={s.ctaGradient}
            >
              <Text style={s.ctaText}>{flow.busy ? 'Sending...' : 'Send OTP'}</Text>
            </LinearGradient>
          </Press>
          <View style={s.rowCenter}>
            <Text style={s.hint}>New to Aodo? </Text>
            <Press onPress={() => nav.navigate('Signup')}>
              <Text style={s.link}>Create account</Text>
            </Press>
          </View>
        </>
      ) : (
        <OtpStep
          phone={phone}
          busy={flow.busy}
          error={flow.error}
          onEdit={() => flow.setError('')}
          onBack={toPhone}
          onResend={() => flow.sendCode(phone)}
          onVerify={code => flow.verify(phone, code)}
        />
      )}
    </Shell>
  );
}
function SignupBody() {
  const s = useThemedStyles(makeAuthStyles);
  const { colors } = useTheme();
  const nav = useNavigation();
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [invite, setInvite] = useState('');
  const [step, setStep] = useState('form');
  const [errs, setErrs] = useState({ name: '', phone: '', email: '', invite: '' });
  const [agreed, setAgreed] = useState(false);
  const [needAgree, setNeedAgree] = useState('');
  const flow = useSignIn({ name: name.trim(), ref: invite.trim().toUpperCase() });
  const inName = !!flow.fresh;
  const toForm = () => {
    flow.setError('');
    setStep('form');
  };
  useHardwareBack(step === 'otp' && !inName, toForm);
  const setErr = (k, v) => setErrs(e => ({ ...e, [k]: v }));
  // leaving the screen takes its messages away; they are not there when you come back
  useEffect(
    () =>
      nav.addListener('blur', () => {
        setErrs({ name: '', phone: '', email: '', invite: '' });
        setNeedAgree('');
        flow.setError('');
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [nav],
  );
  const edit = (k, set) => t => {
    set(t);
    setErr(k, '');
    if (flow.error) flow.setError('');
  };
  const next = async () => {
    if (flow.busy) return;
    // every problem is shown at once, each next to what it is about
    const e = { name: nameMsg(name), phone: phoneMsg(phone), email: emailMsg(email), invite: refMsg(invite) };
    setErrs(e);
    setNeedAgree(agreed ? '' : AGREE_MSG);
    if (e.name || e.phone || e.email || e.invite || !agreed) return;
    if (await flow.sendCode(phone)) setStep('otp');
  };
  return (
    <Shell
      mode="signup"
      verify={step === 'otp'}
      title="Create account"
      sub="Everyday needs, all in one place"
      back={() => (step === 'otp' && !inName ? toForm() : nav.goBack())}
    >
      {inName ? (
        <NameStep
          onSave={flow.saveName}
          onSkip={flow.skipName}
          busy={flow.busy}
          error={flow.error}
        />
      ) : step === 'form' ? (
        <>
          <Field
            label="Full name"
            icon={User}
            value={name}
            onChangeText={edit('name', setName)}
            onBlur={() => setErr('name', name ? nameMsg(name) : '')}
            placeholder="Aman Kuril"
            autoCapitalize="words"
            maxLength={60}
            error={errs.name}
          />
          <Field
            label="Mobile number"
            icon={Phone}
            prefix="+91"
            value={phone}
            onChangeText={t => edit('phone', setPhone)(t.replace(/\D/g, '').slice(0, 10))}
            onBlur={() => setErr('phone', phone ? phoneMsg(phone) : '')}
            keyboardType="number-pad"
            placeholder="98765 43210"
            maxLength={10}
            error={errs.phone}
          />
          <Field
            label="Email (optional)"
            icon={Mail}
            value={email}
            onChangeText={edit('email', setEmail)}
            onBlur={() => setErr('email', emailMsg(email))}
            placeholder="you@example.com"
            keyboardType="email-address"
            autoCapitalize="none"
            autoCorrect={false}
            error={errs.email}
          />
          <Field
            label="Invite code (optional)"
            icon={Check}
            value={invite}
            onChangeText={t => edit('invite', setInvite)(t.replace(/[^A-Za-z0-9]/g, '').slice(0, 8))}
            onBlur={() => setErr('invite', refMsg(invite))}
            placeholder="From a friend"
            autoCapitalize="characters"
            autoCorrect={false}
            error={errs.invite}
          />
          <LegalCheck checked={agreed} error={needAgree} onChange={v => { setAgreed(v); if (v) setNeedAgree(''); }} />
          <Notice kind="error" text={flow.error} style={{ marginTop: 14 }} />
          <Press
            onPress={next}
            disabled={flow.busy}
            style={[s.cta, flow.busy && s.ctaOff]}
          >
            <LinearGradient
              colors={colors.primaryGradient}
              start={{ x: 0, y: 0 }}
              end={{ x: 1, y: 0 }}
              style={s.ctaGradient}
            >
              <Text style={s.ctaText}>{flow.busy ? 'Sending...' : 'Continue'}</Text>
            </LinearGradient>
          </Press>
          <View style={s.rowCenter}>
            <Text style={s.hint}>Already have an account? </Text>
            <Press onPress={() => nav.goBack()}>
              <Text style={s.link}>Log in</Text>
            </Press>
          </View>
        </>
      ) : (
        <OtpStep
          phone={phone}
          busy={flow.busy}
          error={flow.error}
          onEdit={() => flow.setError('')}
          onBack={toForm}
          onResend={() => flow.sendCode(phone)}
          onVerify={code => flow.verify(phone, code)}
        />
      )}
    </Shell>
  );
}
const AGREE_MSG = 'Please accept the Terms & Conditions and the Privacy Policy to continue';
export const LoginScreen = () => (
  <AuthThemeScope>
    <LoginBody />
  </AuthThemeScope>
);
export const SignupScreen = () => (
  <AuthThemeScope>
    <SignupBody />
  </AuthThemeScope>
);
export const makeAuthStyles = colors => StyleSheet.create({
  heroText: { marginTop: 'auto', paddingTop: 24 },
  hero: {
    paddingHorizontal: 20,
    paddingBottom: 0,
    position: 'relative',
    overflow: 'hidden',
  },
  wave: { position: 'absolute', left: 0, bottom: -1 },
  badge: {
    alignSelf: 'center',
    width: 56,
    height: 56,
    borderRadius: 28,
    marginTop: 4,
    marginBottom: 16,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: colors.primary,
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.35,
    shadowRadius: 12,
    elevation: 8,
  },
  glowTopRight: {
    position: 'absolute',
    top: -50,
    right: -50,
    width: 200,
    height: 200,
    borderRadius: 100,
    backgroundColor: 'rgba(255, 107, 0, 0.14)',
  },
  glowBottomLeft: {
    position: 'absolute',
    bottom: -30,
    left: -40,
    width: 160,
    height: 160,
    borderRadius: 80,
    backgroundColor: 'rgba(255, 255, 255, 0.05)',
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  topBarSpacer: {
    width: 36,
    height: 36,
  },
  back: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#ffffff25',
    alignItems: 'center',
    justifyContent: 'center',
  },
  brandBadge: {
    paddingHorizontal: 12,
    paddingVertical: 4,
    borderRadius: 12,
    backgroundColor: 'rgba(255, 107, 0, 0.15)',
    borderWidth: 1,
    borderColor: 'rgba(255, 107, 0, 0.35)',
  },
  brand: { color: '#fff', fontSize: 26, fontWeight: '700', marginTop: 14 },
  brandSub: {
    color: colors.gold,
    fontSize: 10,
    fontWeight: '600',
    letterSpacing: 2,
  },
  logoWrap: {
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 6,
    marginBottom: 8,
  },
  logoCard: {
    width: 90,
    height: 90,
    borderRadius: 24,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 8,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.35,
    shadowRadius: 14,
    elevation: 8,
    borderWidth: 2,
    borderColor: 'rgba(255, 255, 255, 0.25)',
  },
  logoImg: {
    width: '100%',
    height: '100%',
  },
  title: {
    color: colors.text,
    fontSize: 26,
    fontWeight: '600',
    textAlign: 'center',
    marginTop: 6,
    letterSpacing: -0.3,
  },
  sub: {
    color: colors.muted,
    fontSize: 14,
    textAlign: 'center',
    marginTop: 8,
    marginBottom: 20,
    lineHeight: 20,
    paddingHorizontal: 16,
  },
  sheet: {
    flex: 1,
    backgroundColor: colors.bg,
    paddingHorizontal: 20,
    paddingTop: 0,
  },
  label: {
    fontSize: 13,
    fontWeight: '600',
    color: colors.text,
    marginBottom: 8,
  },
  field: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: colors.inputBg,
    borderRadius: radius.md,
    borderWidth: 1.5,
    borderColor: colors.border,
    paddingHorizontal: 14,
    height: 54,
  },
  fieldOn: {
    borderColor: colors.primary,
    backgroundColor: colors.inputBg,
  },
  prefix: { fontSize: 15, fontWeight: '600', color: colors.text },
  input: { flex: 1, fontSize: 15, color: colors.text, paddingVertical: 0 },
  err: { color: colors.danger, fontSize: 12, marginTop: 8 },
  notice: { flexDirection: 'row', alignItems: 'flex-start', gap: 6, marginTop: 8, paddingHorizontal: 2 },
  noticeText: { flex: 1, fontSize: 13, lineHeight: 18, fontWeight: '500' },
  fieldErr: { borderColor: colors.danger, backgroundColor: colors.dangerLight },
  otpBoxErr: { borderColor: colors.danger, backgroundColor: colors.dangerLight },
  cta: {
    borderRadius: radius.pill,
    overflow: 'hidden',
    marginTop: 22,
    shadowColor: colors.primary,
    shadowOpacity: 0.35,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
    elevation: 4,
  },
  ctaGradient: {
    height: 52,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 20,
  },
  ctaOff: { opacity: 0.45 },
  ctaText: { color: colors.onPrimary, fontSize: 16, fontWeight: '600' },
  legal: {
    fontSize: 11,
    color: colors.muted,
    textAlign: 'center',
    marginTop: 14,
  },
  checkRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  checkBox: { width: 24, height: 24, borderRadius: 7, borderWidth: 2, borderColor: colors.border, backgroundColor: colors.inputBg, alignItems: 'center', justifyContent: 'center', marginTop: 1 },
  checkBoxOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  checkBoxErr: { borderColor: colors.danger },
  checkText: { flex: 1, fontSize: 13, lineHeight: 20, color: colors.textSecondary },
  legalLink: { fontSize: 13, fontWeight: '600', color: colors.primary, textDecorationLine: 'underline' },
  legalPlain: { fontSize: 13, fontWeight: '600', color: colors.text },
  legalBody: { fontSize: 14, lineHeight: 22, color: colors.textSecondary, paddingVertical: 8 },
  rowCenter: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    marginTop: 18,
  },
  hint: { fontSize: 13, color: colors.muted, textAlign: 'center' },
  link: { fontSize: 13, fontWeight: '600', color: colors.primary },
  shield: {
    alignSelf: 'center',
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: colors.primaryLight,
    borderWidth: 1.5,
    borderColor: colors.primaryGlow,
    alignItems: 'center',
    justifyContent: 'center',
  },
  h2: {
    fontSize: 20,
    fontWeight: '600',
    color: colors.text,
    textAlign: 'center',
    marginTop: 14,
  },
  otpRow: {
    flexDirection: 'row',
    justifyContent: 'center',
    marginTop: 22,
    gap: 16,
  },
  otpBox: {
    width: 60,
    height: 56,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
    borderWidth: 1.5,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  otpBoxOn: {
    borderColor: colors.primary,
    backgroundColor: colors.inputBg,
  },
  otpText: { fontSize: 22, fontWeight: '600', color: colors.text },
  hiddenInput: { position: 'absolute', opacity: 0, height: 1, width: 1 },
});
