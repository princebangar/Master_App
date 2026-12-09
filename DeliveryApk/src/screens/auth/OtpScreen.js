import React, { useCallback, useEffect, useRef, useState } from 'react';
import { TextInput, View } from 'react-native';
import { requestOtp, verifyOtp } from '../../api/auth';
import { entryVertical } from '../../utils/features';
import { digitsOnly, LIMITS } from '../../utils/inputRules';
import { radius, space, TOUCH, useTheme } from '../../theme';
import AppText from '../../components/AppText';
import Button from '../../components/Button';
import Pressable from '../../components/Pressable';
import { useAppConfig } from '../../context/AppConfigContext';
import { useToast } from '../../context/ToastContext';
import { AuthScreen, ErrorBanner, Heading } from './authKit';
import { errorText } from '../../utils/errorText';

const RESEND_SECONDS = 30;

/** Six boxes drawn over one hidden input, so paste, SMS autofill and the keyboard all just work. */
function CodeBoxes({ value, onChange, editable, hasError }) {
  const { colors } = useTheme();
  const ref = useRef(null);
  const digits = value.split('');
  return (
    <Pressable onPress={() => ref.current?.focus()} accessibilityLabel="Enter the 6-digit code" hitSlop={0} pressedOpacity={1} style={{ marginBottom: space.lg }}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
        {Array.from({ length: LIMITS.otp }).map((_, i) => {
          const active = editable && i === Math.min(digits.length, LIMITS.otp - 1);
          return (
            <View
              key={i}
              style={{
                width: '14.5%', minHeight: TOUCH + 12, borderRadius: radius.md, borderWidth: 1.5,
                borderColor: hasError ? colors.danger : active ? colors.primary : colors.border,
                backgroundColor: colors.cardBg, alignItems: 'center', justifyContent: 'center',
              }}
            >
              <AppText variant="h1">{digits[i] || ''}</AppText>
            </View>
          );
        })}
      </View>
      <TextInput
        ref={ref}
        value={value}
        onChangeText={t => onChange(digitsOnly(t, LIMITS.otp))}
        keyboardType="number-pad"
        maxLength={LIMITS.otp}
        autoFocus
        editable={editable}
        caretHidden
        textContentType="oneTimeCode"
        autoComplete="sms-otp"
        accessibilityLabel="Verification code"
        style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, opacity: 0.02, color: 'transparent' }}
      />
    </Pressable>
  );
}

/**
 * Step 2: the 6-digit code. `onResult(result)` receives the server answer (tokens / needsRegistration / pendingApproval) and may
 * return a promise; the screen stays busy until it settles. `sendOnMount` asks for a fresh code when the screen opens (used when
 * the sign-up proof ran out).
 */
export default function OtpScreen({ phone, sendOnMount, onBack, onResult }) {
  const { verifyImageUrl } = useAppConfig();
  const { toast } = useToast();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const [left, setLeft] = useState(RESEND_SECONDS);
  const [resending, setResending] = useState(false);
  const lock = useRef(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  useEffect(() => {
    if (left <= 0) return undefined;
    const t = setTimeout(() => setLeft(s => s - 1), 1000);
    return () => clearTimeout(t);
  }, [left]);

  const send = useCallback(async () => {
    setResending(true); setError(''); setInfo('');
    try {
      await requestOtp(phone, entryVertical());
      if (!alive.current) return;
      setCode(''); setLeft(RESEND_SECONDS); setInfo('A new code is on its way.');
    } catch (e) {
      if (alive.current) { setError(errorText(e, 'Could not send a new code.')); toast({ type: 'error', title: 'Code not sent', error: e, fallback: 'Could not send a new code.' }); }
    } finally {
      if (alive.current) setResending(false);
    }
  }, [phone]);

  useEffect(() => { if (sendOnMount) send(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const verify = useCallback(async c => {
    if (lock.current || c.length !== LIMITS.otp) return;
    lock.current = true; setBusy(true); setError(''); setInfo('');
    try {
      const result = await verifyOtp(phone, c, entryVertical());
      await onResult(result || {});
    } catch (e) {
      if (!alive.current) return;
      const wrong = e?.code === 'OTP_WRONG' || e?.code === 'OTP_EXPIRED' || e?.code === 'OTP_USED';
      setError(
        e?.code === 'OTP_ATTEMPTS' ? 'Too many wrong codes. Ask for a new code.'
          : wrong ? (e?.code === 'OTP_WRONG' ? 'That code is not right. Check it and try again.' : errorText(e))
            : errorText(e, 'Could not verify the code. Please try again.'),
      );
      toast({ type: 'error', title: wrong ? 'Invalid code' : 'Could not verify', message: e?.code === 'OTP_WRONG' ? 'That code is not right. Check it and try again.' : errorText(e, 'Could not verify the code. Please try again.') });
      if (wrong || e?.code === 'OTP_ATTEMPTS') setCode('');
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  }, [phone, onResult]);

  const onChange = t => {
    setCode(t); if (error) setError('');
    if (t.length === LIMITS.otp) verify(t);
  };

  return (
    <AuthScreen
      hero={{ imageUrl: verifyImageUrl, title: 'Verify Your Number', subtitle: 'One quick step and you are in.', compact: true }}
      onBack={() => { if (!busy) onBack(); }}
      bottom={<Button title="Verify" onPress={() => verify(code)} loading={busy} disabled={code.length !== LIMITS.otp} />}
    >
      <Heading title="Enter the 6-digit code" subtitle={`Sent to +91 ${phone.slice(0, 5)} ${phone.slice(5)}`} style={{ marginBottom: space.lg }} />
      <ErrorBanner message={error} />
      <CodeBoxes value={code} onChange={onChange} editable={!busy} hasError={Boolean(error)} />
      {info ? <AppText variant="small" color="success" style={{ marginBottom: space.md }}>{info}</AppText> : null}
      <View style={{ alignItems: 'center', marginTop: space.sm }}>
        {left > 0 ? (
          <AppText variant="small" color="textSecondary">Resend code in {left}s</AppText>
        ) : (
          <Button title="Resend code" variant="ghost" size="md" full={false} onPress={send} loadingTitle="Sending…" loading={resending} disabled={busy} />
        )}
        <Button title="Change number" variant="ghost" size="md" full={false} onPress={onBack} disabled={busy} style={{ marginTop: space.xs }} />
      </View>
    </AuthScreen>
  );
}
