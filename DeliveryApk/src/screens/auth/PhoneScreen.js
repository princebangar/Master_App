import React, { useRef, useState } from 'react';
import { View } from 'react-native';
import { ShieldCheck } from 'lucide-react-native';
import { requestOtp } from '../../api/auth';
import { deliveryOff, entryVertical, featureOn } from '../../utils/features';
import { LIMITS, validate } from '../../utils/inputRules';
import AppText from '../../components/AppText';
import Button from '../../components/Button';
import Field from '../../components/Field';
import { space } from '../../theme';
import { useAppConfig } from '../../context/AppConfigContext';
import { useToast } from '../../context/ToastContext';
import { AuthScreen, ErrorBanner, Heading } from './authKit';
import { errorText } from '../../utils/errorText';

// The built-in line under the title names only the work this platform offers (Master > Feature flags).
const DEFAULT_TAGLINE = () => {
  const work = [featureOn('food') && 'Food', featureOn('qc') && 'Quick Commerce'].filter(Boolean);
  return work.length ? `Deliver ${work.join(' and ')} orders. Earn on every trip.` : 'Drive with us. Earn on every trip.';
};

export default function PhoneScreen({ initialPhone = '', onBack, onSent }) {
  const { loginImageUrl, tagline } = useAppConfig();
  const { toast } = useToast();
  const [phone, setPhone] = useState(initialPhone);
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const lock = useRef(false);
  const fieldError = touched ? validate.phone(phone) : '';

  const submit = async () => {
    if (lock.current) return;
    setTouched(true);
    if (validate.phone(phone)) return;
    lock.current = true; setBusy(true); setError('');
    try {
      // Food and Quick Commerce both off: the rides sign-in sends its own code later (AuthFlow goes to the vehicle)
      if (!deliveryOff()) await requestOtp(phone, entryVertical());
      onSent(phone);
    } catch (e) {
      setError(errorText(e, 'Could not send the code. Please try again.'));
      toast({ type: 'error', title: 'Code not sent', error: e, fallback: 'Could not send the code. Please try again.' });
    } finally {
      lock.current = false; setBusy(false);
    }
  };

  return (
    <AuthScreen
      hero={{ imageUrl: loginImageUrl, title: 'Delivery Partner', subtitle: tagline || DEFAULT_TAGLINE() }}
      onBack={onBack}
      bottom={<Button title="Send code" onPress={submit} loadingTitle="Sending…" loading={busy} disabled={phone.length < LIMITS.phone} />}
    >
      <Heading title="Log in or sign up" subtitle="Enter your mobile number. We will send a 6-digit code by SMS. New or existing partner, the steps are the same." style={{ marginBottom: space.lg }} />
      <ErrorBanner message={error} />
      <Field
        label="Mobile number"
        value={phone}
        onChangeText={t => { setPhone(t); if (error) setError(''); }}
        kind="phone"
        required
        prefix="+91"
        placeholder="10-digit mobile number"
        textContentType="telephoneNumber"
        autoComplete="tel"
        editable={!busy}
        error={fieldError}
        returnKeyType="done"
        onSubmitEditing={submit}
        style={{ marginBottom: space.md }}
      />
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        <ShieldCheck size={16} color="#9CA3AF" />
        <AppText variant="small" color="textMuted" style={{ flex: 1, marginLeft: space.sm }}>Standard SMS charges may apply. New rider? You will be guided through registration after verifying.</AppText>
      </View>
    </AuthScreen>
  );
}
