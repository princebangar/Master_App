import React, { useCallback, useEffect, useRef, useState } from 'react';
import { BackHandler, Image, View } from 'react-native';
import { Camera, Check, ImageIcon, ShieldCheck } from 'lucide-react-native';
import * as T from '../../api/taxi';
import { useAppConfig } from '../../context/AppConfigContext';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import { radius, space, useTheme } from '../../theme';
import { LIMITS, validate } from '../../utils/inputRules';
import { errorText } from '../../utils/errorText';
import { pickPhotoDataUrl } from '../../utils/pickPhoto';
import AppText from '../../components/AppText';
import Button from '../../components/Button';
import CodeBoxes from '../../components/CodeBoxes';
import Field from '../../components/Field';
import Pressable from '../../components/Pressable';
import Screen from '../../components/Screen';
import { AuthScreen, ErrorBanner, Heading, ProgressBar } from './authKit';
import { UnderReviewScreen } from './StatusScreens';

/**
 * Taxi and parcel drivers who have no Food / QC account. One flow, one state machine:
 *   phone -> (known driver) code -> signed in
 *         -> (unknown number) register: code, personal, vehicle, documents -> "under review"
 * A driver still waiting for approval is not signed in: the review screen is shown instead.
 * The driver is never asked which of the two they are: an unknown number goes straight on to the registration code.
 * The server side is the same sign-up the web driver app uses (`/taxi/drivers/onboarding/*`), so an application made here shows up in
 * the admin panel's Join Requests like any other.
 */
const GENDERS = [['male', 'Male'], ['female', 'Female'], ['other', 'Other']];
const STEPS = ['personal', 'vehicle', 'documents'];

function Chips({ options, value, onChange, disabled }) {
  const { colors } = useTheme();
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginBottom: space.md }}>
      {options.map(([key, label]) => {
        const on = value === key;
        return (
          <Pressable key={key} accessibilityLabel={label} disabled={disabled} onPress={() => onChange(key)} style={{ paddingHorizontal: space.lg, minHeight: 44, borderRadius: radius.pill, borderWidth: 1.5, borderColor: on ? colors.primary : colors.border, backgroundColor: on ? colors.primaryLight : colors.cardBg, alignItems: 'center', justifyContent: 'center', marginRight: space.sm, marginBottom: space.sm }}>
            <AppText variant="smallStrong" color={on ? 'primary' : 'text'}>{label}</AppText>
          </Pressable>
        );
      })}
    </View>
  );
}

function PhotoSlot({ label, required, photo, onPick }) {
  const { colors } = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', backgroundColor: colors.cardBg, borderWidth: 1, borderColor: photo ? colors.success : colors.border, borderRadius: radius.md, padding: space.md, marginBottom: space.md }}>
      <View style={{ width: 64, height: 64, borderRadius: radius.sm, backgroundColor: colors.borderLight, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}>
        {photo ? <Image source={{ uri: photo.uri }} style={{ width: 64, height: 64 }} /> : <Camera size={24} color={colors.textMuted} />}
      </View>
      <View style={{ flex: 1, marginHorizontal: space.md }}>
        <AppText variant="bodyStrong">{label}{required ? ' *' : ''}</AppText>
        <AppText variant="small" color={photo ? 'success' : 'textSecondary'}>{photo ? 'Added' : 'Take a clear photo of the whole document'}</AppText>
      </View>
      <View>
        <Pressable accessibilityLabel={`Camera for ${label}`} onPress={() => onPick('camera')} style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}><Camera size={22} color={colors.primary} /></Pressable>
        <Pressable accessibilityLabel={`Gallery for ${label}`} onPress={() => onPick('gallery')} style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}><ImageIcon size={22} color={colors.primary} /></Pressable>
      </View>
    </View>
  );
}

export default function TaxiAuthFlow({ initialPhone = '', services = [], kind, autoSend = false, onBack }) {
  const { signInTaxi } = useAuth();
  const { toast } = useToast();
  const { colors } = useTheme();
  const { loginImageUrl, verifyImageUrl } = useAppConfig();
  const [step, setStep] = useState('phone'); // phone | login-otp | signup-otp | personal | vehicle | documents | review
  const [justSubmitted, setJustSubmitted] = useState(false);
  const [phone, setPhone] = useState(initialPhone);
  const [code, setCode] = useState('');
  const [registrationId, setRegistrationId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [personal, setPersonal] = useState({ fullName: '', email: '', gender: '' });
  const [vehicle, setVehicle] = useState({ locationId: '', vehicleTypeId: '', number: '', make: '', model: '', color: '' });
  const [cities, setCities] = useState([]);
  const [types, setTypes] = useState([]);
  const [templates, setTemplates] = useState([]);
  const [photos, setPhotos] = useState({}); // field key -> { uri, dataUrl }
  const [extras, setExtras] = useState({}); // template id -> { identifyNumber, expiryDate }
  const lock = useRef(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const run = useCallback(async fn => {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError('');
    try { await fn(); } catch (e) {
      if (alive.current) setError(errorText(e, 'Something went wrong. Please try again.'));
    } finally { lock.current = false; if (alive.current) setBusy(false); }
  }, []);

  // ------------------------------------------------------------------------------------------ phone and codes
  const beginSignup = async () => {
    const r = await T.taxiStartSignup(phone); setRegistrationId(r?.session?.registrationId || ''); setCode(''); setStep('signup-otp');
  };
  const startSignup = () => run(beginSignup);
  const sendLogin = () => {
    const bad = validate.phone(phone); if (bad) { setError(bad); return; }
    run(async () => {
      try { await T.taxiSendLoginOtp(phone); } catch (e) {
        if (e?.status !== 404) throw e;
        await beginSignup(); // no driver account yet: carry on as a new driver
        return;
      }
      setCode(''); setStep('login-otp');
    });
  };
  /** Signs in, unless the account still waits for approval: then the tokens are dropped and the review screen opens. */
  const enter = async (r, submitted) => {
    if (String(r?.driver?.status || '').toLowerCase() === 'pending') { setJustSubmitted(submitted); setStep('review'); return; }
    await signInTaxi({ accessToken: r.accessToken, refreshToken: r.refreshToken });
  };
  const verifyLogin = c => run(async () => enter(await T.taxiVerifyLogin(phone, c), false));
  const verifySignup = c => run(async () => {
    await T.taxiVerifySignup(registrationId, phone, c); setStep('personal');
  });
  const onCode = c => { setCode(c); if (error) setError(''); if (c.length === 4) (step === 'login-otp' ? verifyLogin : verifySignup)(c); };

  // the number was typed on the first screen: send the taxi code straight away (once)
  useEffect(() => { if (autoSend && initialPhone) sendLogin(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ------------------------------------------------------------------------------------------ registration steps
  const savePersonal = () => {
    const name = personal.fullName.trim();
    if (!/^[A-Za-z]+(?:[ .'-][A-Za-z]+)*$/.test(name)) { setError('Enter your full name using letters only.'); return; }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(personal.email.trim())) { setError('Enter a valid email address.'); return; }
    if (!personal.gender) { setError('Choose a gender.'); return; }
    run(async () => {
      await T.taxiSavePersonal({ registrationId, phone, fullName: name, email: personal.email.trim(), gender: personal.gender });
      const list = (await T.taxiServiceLocations())?.results || []; setCities(list.map(c => [String(c.id || c._id), c.service_location_name || c.name]));
      setStep('vehicle');
    });
  };
  const pickCity = id => {
    setVehicle(v => ({ ...v, locationId: id, vehicleTypeId: '' })); setTypes([]);
    T.taxiVehicleTypes(id).then(r => {
      const list = (r?.results || r?.vehicle_types || []).filter(v => !kind || kind.taxiIcon(v)).map(v => [String(v.id || v._id), v.name]);
      if (!alive.current) return;
      setTypes(list);
      if (list.length === 1) setVehicle(v => (v.locationId === id ? { ...v, vehicleTypeId: list[0][0] } : v));
    }).catch(() => setError('Could not load the vehicle types of this city.'));
  };
  const saveVehicle = () => {
    if (!vehicle.locationId) { setError('Choose your city.'); return; }
    if (!vehicle.vehicleTypeId) { setError('Choose your vehicle type.'); return; }
    if (!vehicle.number.trim()) { setError('Enter your vehicle number.'); return; }
    run(async () => {
      await T.taxiSaveVehicle({ registrationId, phone, locationId: vehicle.locationId, vehicleTypeId: vehicle.vehicleTypeId, number: vehicle.number, make: vehicle.make, model: vehicle.model, color: vehicle.color, registerFor: 'both', ...(services.length ? { services } : {}) });
      const r = await T.taxiDocumentTemplates(); setTemplates(r?.results || []); setStep('documents');
    });
  };
  const addPhoto = async (key, source) => { const p = await pickPhotoDataUrl(source); if (p) { setPhotos(x => ({ ...x, [key]: p })); if (error) setError(''); } };
  const submitDocs = () => {
    const documents = {};
    for (const t of templates) {
      const fields = t.fields || [];
      const needed = t.is_required;
      const have = fields.filter(f => photos[f.key]);
      if (needed && have.length < fields.length) { setError(`Add every photo of ${t.name}.`); return; }
      if (!have.length) continue;
      const ex = extras[t.id] || {};
      if (needed && t.has_identify_number && !String(ex.identifyNumber || '').trim()) { setError(`Enter the ${t.name} number.`); return; }
      if (needed && t.has_expiry_date && !/^\d{4}-\d{2}-\d{2}$/.test(String(ex.expiryDate || ''))) { setError(`Enter the ${t.name} expiry date as YYYY-MM-DD.`); return; }
      for (const f of have) documents[f.key] = { dataUrl: photos[f.key].dataUrl, ...(ex.identifyNumber ? { identifyNumber: ex.identifyNumber } : {}), ...(ex.expiryDate ? { expiryDate: ex.expiryDate } : {}) };
    }
    run(async () => {
      const r = await T.taxiCompleteSignup({ registrationId, phone, documents });
      toast({ type: 'success', title: 'Application sent', message: 'Your account is under review.' });
      await enter(r, true);
    });
  };

  // ------------------------------------------------------------------------------------------ screens
  const back = () => {
    if (busy) return;
    setError('');
    if (step === 'phone' || (autoSend && (step === 'login-otp' || step === 'signup-otp'))) onBack(); else if (step === 'login-otp' || step === 'signup-otp') setStep('phone'); else if (step === 'vehicle') setStep('personal'); else if (step === 'documents') setStep('vehicle'); else setStep('phone');
  };

  const backRef = useRef(back);
  backRef.current = back;
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { backRef.current(); return true; }); // one step back, never out of the app
    return () => sub.remove();
  }, []);

  if (step === 'review') {
    return (
      <UnderReviewScreen
        phone={phone} justSubmitted={justSubmitted} taxi
        sendCode={() => T.taxiSendLoginOtp(phone)}
        onCheck={() => { setCode(''); setError(''); setStep('login-otp'); }}
        onLeave={() => { setPhone(''); setCode(''); setError(''); setStep('phone'); }}
      />
    );
  }
  if (step === 'phone') {
    return (
      <AuthScreen
        hero={{ imageUrl: loginImageUrl, title: 'Taxi & Parcel Driver', subtitle: 'Drive passengers and deliver parcels. Earn on every trip.' }}
        onBack={back}
        bottom={<Button title="Send code" loading={busy} loadingTitle="Sending…" onPress={sendLogin} disabled={phone.length < LIMITS.phone} />}
      >
        <Heading title="Log in or sign up" subtitle="Enter your mobile number. We will send a 4-digit code by SMS. New or existing driver, the steps are the same." style={{ marginBottom: space.lg }} />
        <ErrorBanner message={error} />
        <Field label="Mobile number" kind="phone" required prefix="+91" value={phone} onChangeText={t => { setPhone(t); if (error) setError(''); }} placeholder="10-digit mobile number" textContentType="telephoneNumber" autoComplete="tel" editable={!busy} returnKeyType="done" onSubmitEditing={sendLogin} style={{ marginBottom: space.md }} />
        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
          <ShieldCheck size={16} color={colors.textMuted} />
          <AppText variant="small" color="textMuted" style={{ flex: 1, marginLeft: space.sm }}>Standard SMS charges may apply. New driver? You will be guided through registration after verifying.</AppText>
        </View>
      </AuthScreen>
    );
  }
  if (step === 'login-otp' || step === 'signup-otp') {
    const login = step === 'login-otp';
    return (
      <AuthScreen
        hero={{ imageUrl: verifyImageUrl, title: 'Verify Your Number', subtitle: login ? 'One quick step and you are in.' : 'One quick step, then your registration starts.', compact: true }}
        onBack={back}
        bottom={<Button title="Verify" loading={busy} loadingTitle="Checking…" onPress={() => (login ? verifyLogin : verifySignup)(code)} disabled={code.length !== 4} />}
      >
        <Heading title="Enter the 4-digit code" subtitle={`Sent to +91 ${phone.slice(0, 5)} ${phone.slice(5)}`} style={{ marginBottom: space.lg }} />
        <ErrorBanner message={error} />
        <CodeBoxes length={4} value={code} onChange={onCode} editable={!busy} error={Boolean(error)} autoFocus label="Enter the 4-digit code" />
        <View style={{ alignItems: 'center', marginTop: space.sm }}>
          <Button title="Resend code" variant="ghost" size="md" full={false} disabled={busy} onPress={login ? sendLogin : startSignup} />
          <Button title="Change number" variant="ghost" size="md" full={false} disabled={busy} onPress={back} style={{ marginTop: space.xs }} />
        </View>
      </AuthScreen>
    );
  }
  const idx = STEPS.indexOf(step);
  const frame = (title, subtitle, body, action) => (
    <Screen title={title} subtitle={`Step ${idx + 1} of 3 · ${subtitle}`} onBack={back} bottom={action}>
      <ProgressBar value={(idx + 1) / 3} />
      <View style={{ height: space.lg }} />
      <ErrorBanner message={error} />
      {body}
    </Screen>
  );
  if (step === 'personal') {
    return frame('About you', 'Personal details', (
      <>
        <Field label="Full name" required value={personal.fullName} onChangeText={t => setPersonal(p => ({ ...p, fullName: t }))} editable={!busy} placeholder="As on your driving licence" autoCapitalize="words" />
        <Field label="Email" required kind="email" value={personal.email} onChangeText={t => setPersonal(p => ({ ...p, email: t }))} editable={!busy} />
        <AppText variant="smallStrong" color="textSecondary" style={{ marginBottom: space.sm }}>Gender *</AppText>
        <Chips options={GENDERS} value={personal.gender} onChange={g => setPersonal(p => ({ ...p, gender: g }))} disabled={busy} />
      </>
    ), <Button title="Continue" loading={busy} loadingTitle="Saving…" onPress={savePersonal} />);
  }
  if (step === 'vehicle') {
    return frame('Your vehicle', 'Vehicle details', (
      <>
        <AppText variant="smallStrong" color="textSecondary" style={{ marginBottom: space.sm }}>City *</AppText>
        <Chips options={cities} value={vehicle.locationId} onChange={pickCity} disabled={busy} />
        {vehicle.locationId ? (
          <>
            <AppText variant="smallStrong" color="textSecondary" style={{ marginBottom: space.sm }}>Vehicle type *</AppText>
            {types.length ? <Chips options={types} value={vehicle.vehicleTypeId} onChange={id => setVehicle(v => ({ ...v, vehicleTypeId: id }))} disabled={busy} /> : <AppText variant="small" color="textSecondary" style={{ marginBottom: space.md }}>No vehicle types for your vehicle are open in this city yet.</AppText>}
          </>
        ) : null}
        <Field label="Vehicle number" required kind="vehicle" value={vehicle.number} onChangeText={t => setVehicle(v => ({ ...v, number: t }))} editable={!busy} placeholder="MP09AB1234" />
        <Field label="Make" value={vehicle.make} onChangeText={t => setVehicle(v => ({ ...v, make: t }))} editable={!busy} placeholder="Maruti, Honda…" />
        <Field label="Model" value={vehicle.model} onChangeText={t => setVehicle(v => ({ ...v, model: t }))} editable={!busy} />
        <Field label="Colour" value={vehicle.color} onChangeText={t => setVehicle(v => ({ ...v, color: t }))} editable={!busy} />
      </>
    ), <Button title="Continue" loading={busy} loadingTitle="Saving…" onPress={saveVehicle} />);
  }
  return frame('Documents', 'Upload your documents', (
    <>
      {templates.length === 0 ? <AppText variant="body" color="textSecondary" style={{ marginBottom: space.md }}>No documents are needed right now. Send your application.</AppText> : null}
      {templates.map(t => (
        <View key={t.id || t._id} style={{ marginBottom: space.md }}>
          <AppText variant="h3" style={{ marginBottom: space.sm }}>{t.name}{t.is_required ? ' *' : ''}</AppText>
          {(t.fields || []).map(f => <PhotoSlot key={f.key} label={f.label} required={t.is_required} photo={photos[f.key]} onPick={src => addPhoto(f.key, src)} />)}
          {t.has_identify_number ? <Field label={`${t.name} number`} required={t.is_required} value={extras[t.id]?.identifyNumber || ''} onChangeText={v => setExtras(x => ({ ...x, [t.id]: { ...x[t.id], identifyNumber: v } }))} editable={!busy} /> : null}
          {t.has_expiry_date ? <Field label="Expiry date (YYYY-MM-DD)" required={t.is_required} value={extras[t.id]?.expiryDate || ''} onChangeText={v => setExtras(x => ({ ...x, [t.id]: { ...x[t.id], expiryDate: v.replace(/[^0-9-]/g, '').slice(0, 10) } }))} editable={!busy} placeholder="2028-04-30" /> : null}
        </View>
      ))}
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        <Check size={16} color={colors.textMuted} />
        <AppText variant="small" color="textMuted" style={{ flex: 1, marginLeft: space.sm }}>Your documents are stored privately and checked by our team.</AppText>
      </View>
    </>
  ), <Button title="Send application" loading={busy} loadingTitle="Sending…" onPress={submitDocs} />);
}
