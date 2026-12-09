import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { Bike, Car, Check, CircleAlert, CircleCheck, Truck } from 'lucide-react-native';
import { checkVehicle, fetchOnboardingOptions, registerRider } from '../../api/rider';
import { removeDraftPhoto, saveDraft, uploadDraftPhoto } from '../../api/draft';
import { PHOTO_KEYS, draftData } from './registerDraft';
import { dateRules, isoDay, parseDmy, validate } from '../../utils/inputRules';
import { radius, space, useTheme } from '../../theme';
import AppText from '../../components/AppText';
import Button from '../../components/Button';
import Card from '../../components/Card';
import Field from '../../components/Field';
import DateField, { dobMax, todayUtcDate } from '../../components/DateField';
import Pressable from '../../components/Pressable';
import Segmented from '../../components/Segmented';
import { AuthScreen, ErrorBanner, Heading, ProgressBar } from './authKit';
import PhotoField from './PhotoField';
import { errorText } from '../../utils/errorText';
import { SERVICE_OPTIONS, deliveryTypeOf } from './ServicesScreen';

/**
 * Sign-up in three steps. The mobile number is already verified by the code step, so it is shown, never asked.
 *   1 Personal and address   2 Work, vehicle and licence   3 Identity, bank and consent
 * For two-wheelers only; the vehicle and the business(es) are chosen before the number.
 */
const STEPS = [
  { key: 'personal', title: 'Personal and address' },
  { key: 'work', title: 'Work, vehicle and licence' },
  { key: 'final', title: 'Identity, bank and consent' },
];
const LAST = STEPS.length - 1;

// Shown while the server list loads or when it cannot be reached; the server's own list (same keys) wins when it arrives.
const FALLBACK_VEHICLES = [
  { key: 'bike', label: 'Bike', wheels: 2 }, { key: 'bike_lite', label: 'Bike Lite', wheels: 2 }, { key: 'scooter', label: 'Scooter', wheels: 2 },
  { key: 'auto', label: 'Auto', wheels: 3 }, { key: 'auto_lite', label: 'Auto Lite', wheels: 3 }, { key: 'three_wheeler', label: 'Three-Wheeler', wheels: 3 },
  { key: 'cab', label: 'Cab', wheels: 4 },
];
const DELIVERY_TYPES = [{ key: 'food', label: 'Food' }, { key: 'qc', label: 'Quick Commerce' }, { key: 'both', label: 'Both' }];
const GENDERS = [{ key: 'male', label: 'Male' }, { key: 'female', label: 'Female' }, { key: 'other', label: 'Other' }];

export const EMPTY_BANK = { accountHolderName: '', bankName: '', accountNumber: '', accountNumber2: '', ifscCode: '', upiId: '' };
export const emptyForm = () => ({
  name: '', email: '', profilePhoto: null, dob: '', gender: '', state: '', city: '', address: '', emergencyName: '', emergencyPhone: '',
  deliveryType: 'both', vehicleType: '', vehicleNumber: '', vehicleName: '', vehicleColor: '', rcPhoto: null, vehicleFrontPhoto: null, vehicleBackPhoto: null,
  drivingLicenseNumber: '', licenceExpiry: '', drivingLicensePhoto: null,
  aadharNumber: '', aadharPhoto: null,
  bank: { ...EMPTY_BANK }, ref: '', acceptTerms: false, acceptBackground: false,
});

// ---- rules (the same ones the server applies in registerSchema)
const stripSpaces = s => String(s || '').replace(/[\s-]/g, '');
const aadhaarErr = v => (/^[2-9]\d{11}$/.test(String(v || '')) ? '' : 'Aadhaar is 12 digits and starts with 2 to 9');
const licenceErr = v => (/^[A-Z0-9]{8,20}$/.test(stripSpaces(v).toUpperCase()) ? '' : 'Licence number is 8 to 20 letters and digits');

function errorsFor(key, f, ctx) {
  const e = {};
  if (key === 'personal') {
    const name = f.name.trim();
    if (!name) e.name = 'Full name is required'; else if (name.length < 2) e.name = 'Name must be at least 2 letters';
    if (f.email.trim() && validate.email(f.email)) e.email = validate.email(f.email);
    if (!f.profilePhoto) e.profilePhoto = 'Add a clear photo of your face';
    const dob = dateRules.dob(f.dob); if (dob) e.dob = dob;
    if (!f.gender) e.gender = 'Choose your gender';
    if (f.state.trim().length < 2) e.state = 'Enter your state';
    if (f.city.trim().length < 2) e.city = 'Enter your city';
    if (f.address.trim().length < 3) e.address = 'Enter your address';
    if (f.emergencyName.trim().length < 2) e.emergencyName = 'Enter the emergency contact name';
    const ph = validate.phone(f.emergencyPhone); if (ph) e.emergencyPhone = ph; else if (f.emergencyPhone === ctx.phone) e.emergencyPhone = 'Use a different number from your own';
  } else if (key === 'work') {
    if (!ctx.vehicleType) e.vehicleType = 'Choose your vehicle type';
    const v = validate.vehicleNo(f.vehicleNumber);
    if (v) e.vehicleNumber = v; else if (ctx.check.state === 'taken') e.vehicleNumber = 'This vehicle number is already registered';
    if (f.vehicleName.trim().length < 2) e.vehicleName = 'Enter the make and model, e.g. Honda Shine';
    if (f.vehicleColor.trim().length < 2) e.vehicleColor = 'Enter the vehicle colour';
    if (!f.rcPhoto) e.rcPhoto = 'Add a photo of the vehicle RC';
    if (!f.vehicleFrontPhoto) e.vehicleFrontPhoto = 'Add a photo of the front of the vehicle';
    if (!f.vehicleBackPhoto) e.vehicleBackPhoto = 'Add a photo of the back of the vehicle';
    const lic = licenceErr(f.drivingLicenseNumber); if (lic) e.drivingLicenseNumber = lic;
    const exp = dateRules.licenceExpiry(f.licenceExpiry); if (exp) e.licenceExpiry = exp;
    if (!f.drivingLicensePhoto) e.drivingLicensePhoto = 'Add a photo of your driving licence';
  } else if (key === 'final') {
    const a = aadhaarErr(f.aadharNumber); if (a) e.aadharNumber = a;
    if (!f.aadharPhoto) e.aadharPhoto = 'Add a photo of your Aadhaar';
    const b = f.bank;
    if (b.accountHolderName.trim().length < 2) e.accountHolderName = 'Enter the account holder name';
    if (b.bankName.trim().length < 2) e.bankName = 'Enter the bank name';
    const acc = validate.account(b.accountNumber); if (acc) e.accountNumber = acc;
    else if (b.accountNumber2 !== b.accountNumber) e.accountNumber2 = 'The two account numbers do not match';
    const ifsc = validate.ifsc(b.ifscCode); if (ifsc) e.ifscCode = ifsc;
    if (b.upiId.trim() && validate.upi(b.upiId)) e.upiId = validate.upi(b.upiId);
    if (!f.acceptTerms) e.acceptTerms = 'Accept the terms to continue';
    if (!f.acceptBackground) e.acceptBackground = 'Agree to the background check to continue';
  }
  return e;
}

/** Which step a server message is about, so the rider lands on the field to fix. */
function stepForMessage(msg) {
  const m = String(msg || '').toLowerCase();
  if (/aadhaar|aadhar|bank|account|ifsc|upi|terms|background|consent|referral/.test(m)) return 2;
  if (/vehicle|plate|colou?r|licen[cs]e|delivery|\brc\b/.test(m)) return 1;
  if (/name|email|address|city|state|birth|18|gender|emergency|photo|selfie/.test(m)) return 0;
  return -1;
}

// ---- small pieces
function SectionTitle({ children }) {
  return <AppText variant="h3" style={{ marginBottom: space.md, marginTop: space.sm }}>{children}</AppText>;
}

function FieldError({ children }) {
  return children ? <AppText variant="small" color="danger" style={{ marginTop: space.xs }}>{children}</AppText> : null;
}

/** One pick from a short list, wrapped over lines. */
function ChoiceGrid({ options, value, onChange, error }) {
  const { colors } = useTheme();
  return (
    <View style={{ marginBottom: space.md }}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
        {options.map(o => {
          const on = o.key === value;
          const Icon = o.wheels === 4 ? Car : o.wheels === 3 ? Truck : Bike;
          return (
            <Pressable
              key={o.key} onPress={() => onChange(o.key)} accessibilityLabel={o.label} accessibilityState={{ selected: on }}
              style={{ minHeight: 48, flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.md, borderRadius: radius.lg, borderWidth: 1.5, borderColor: on ? colors.primary : colors.border, backgroundColor: on ? colors.primaryLight : colors.cardBg }}
            >
              <Icon size={18} color={on ? colors.primary : colors.textSecondary} strokeWidth={2} />
              <AppText variant="smallStrong" color={on ? 'primary' : 'textSecondary'} style={{ marginLeft: space.sm }}>{o.label}</AppText>
              {on ? <Check size={16} color={colors.primary} strokeWidth={3} style={{ marginLeft: space.sm }} /> : null}
            </Pressable>
          );
        })}
      </View>
      <FieldError>{error}</FieldError>
    </View>
  );
}

function CheckRow({ checked, onChange, children, error }) {
  const { colors } = useTheme();
  return (
    <View style={{ marginBottom: space.md }}>
      <Pressable onPress={() => onChange(!checked)} accessibilityRole="checkbox" accessibilityState={{ checked }} style={{ flexDirection: 'row', alignItems: 'flex-start', minHeight: 48 }}>
        <View style={{ width: 24, height: 24, borderRadius: radius.sm, borderWidth: 1.5, borderColor: checked ? colors.primary : error ? colors.danger : colors.border, backgroundColor: checked ? colors.primary : colors.cardBg, alignItems: 'center', justifyContent: 'center', marginRight: space.md, marginTop: 2 }}>
          {checked ? <Check size={16} color={colors.white} strokeWidth={3} /> : null}
        </View>
        <AppText variant="small" color="textSecondary" style={{ flex: 1 }}>{children}</AppText>
      </Pressable>
      <FieldError>{error}</FieldError>
    </View>
  );
}

function Line({ label, value }) {
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', paddingVertical: space.xs + 1 }}>
      <AppText variant="small" color="textSecondary">{label}</AppText>
      <AppText variant="smallStrong" style={{ flexShrink: 1, textAlign: 'right', marginLeft: space.md }}>{value || '-'}</AppText>
    </View>
  );
}

/**
 * Sign-up wizard. All values live in `form` (owned by AuthFlow so going back to the code step keeps them).
 * `innerBack.current()` lets the Android back button walk one step back; it returns false at the first step.
 */
export default function RegisterFlow({ phone, form, setForm, step, setStep, innerBack, services = ['food', 'qc'], draftToken = '', onExit, onNeedOtp, onSubmitted }) {
  const { colors } = useTheme();
  const [opts, setOpts] = useState({ vehicles: FALLBACK_VEHICLES, delivery: DELIVERY_TYPES });
  const [showErr, setShowErr] = useState(false);
  const [check, setCheck] = useState({ state: 'idle' });
  const [busy, setBusy] = useState(false);
  const [submitError, setSubmitError] = useState(null); // { message, step, already }
  const checkId = useRef(0);
  const lock = useRef(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const set = useCallback((k, v) => setForm(f => ({ ...f, [k]: v })), [setForm]);
  const setBank = useCallback((k, v) => setForm(f => ({ ...f, bank: { ...f.bank, [k]: v } })), [setForm]);

  // A picked photo goes up to the saved draft at once and keeps its `ref`; if that fails it stays on the phone and is sent with the form, as before.
  const photoSeq = useRef({});
  const setPhoto = useCallback((k, v) => {
    const seq = (photoSeq.current[k] || 0) + 1;
    photoSeq.current[k] = seq;
    set(k, v);
    if (!draftToken) return;
    if (!v) { removeDraftPhoto(draftToken, k).catch(() => {}); return; }
    uploadDraftPhoto(draftToken, k, v)
      .then(r => { if (alive.current && photoSeq.current[k] === seq && r?.ref) set(k, { ...v, ref: r.ref }); })
      .catch(() => { /* kept on the phone, sent with the form */ });
  }, [draftToken, set]);

  // ---- the server's lists (vehicle types, business choice); the built-in lists stand in until they arrive
  useEffect(() => {
    let cancelled = false;
    fetchOnboardingOptions().then(o => {
      if (cancelled || !alive.current) return;
      const vehicles = Array.isArray(o?.vehicleTypes) && o.vehicleTypes.length ? o.vehicleTypes : FALLBACK_VEHICLES;
      const delivery = Array.isArray(o?.deliveryTypes) && o.deliveryTypes.length ? o.deliveryTypes.map(d => ({ key: d.key, label: d.key === 'both' ? 'Both' : d.label })) : DELIVERY_TYPES;
      setOpts({ vehicles, delivery });
    }).catch(() => { /* the built-in lists are the same */ });
    return () => { cancelled = true; };
  }, []);
  const twoWheelers = opts.vehicles.filter(o => o.wheels === 2); // Food / QC sign-up is reached only with "Bike / Scooter"
  const vehicleType = twoWheelers.find(o => o.key === form.vehicleType)?.key || '';

  // ---- live vehicle-number availability
  const plate = stripSpaces(form.vehicleNumber).toUpperCase();
  const plateOk = !validate.vehicleNo(form.vehicleNumber);
  useEffect(() => {
    if (!plateOk) { setCheck({ state: 'idle' }); return undefined; }
    const id = ++checkId.current;
    setCheck({ state: 'checking' });
    const t = setTimeout(async () => {
      try {
        const r = await checkVehicle(plate);
        if (id === checkId.current) setCheck({ state: r?.isAvailable === false ? 'taken' : 'ok' });
      } catch {
        if (id === checkId.current) setCheck({ state: 'error' });
      }
    }, 500);
    return () => { clearTimeout(t); checkId.current += 1; };
  }, [plate, plateOk]);

  // ---- navigation
  const stepKey = STEPS[step]?.key || 'personal';
  const ctx = { check, phone, vehicleType };
  const goTo = useCallback(i => { setShowErr(false); setSubmitError(null); setStep(i); }, [setStep]);
  const back = useCallback(() => {
    if (busy) return;
    if (step > 0) goTo(step - 1); else onExit();
  }, [busy, step, goTo, onExit]);
  innerBack.current = () => {
    if (busy) return true;
    if (step > 0) { back(); return true; }
    return false;
  };

  const errs = errorsFor(stepKey, form, ctx);
  const next = () => {
    if (Object.keys(errs).length) { setShowErr(true); return; }
    // the finished step is kept on the server: after the app is closed or reinstalled the same number carries on from here
    if (draftToken) saveDraft(draftToken, step + 1, draftData(form, services)).catch(() => {});
    goTo(step + 1);
  };

  // ---- submit
  const submit = async () => {
    if (lock.current) return;
    for (let i = 0; i <= LAST; i += 1) {
      if (Object.keys(errorsFor(STEPS[i].key, form, ctx)).length) {
        if (i === step) { setShowErr(true); return; }
        setSubmitError({ message: `Please complete "${STEPS[i].title}" first.`, step: i }); return;
      }
    }
    lock.current = true; setBusy(true); setSubmitError(null);
    try {
      const fd = new FormData();
      const add = (k, v) => { if (v !== undefined && v !== null && String(v).trim() !== '') fd.append(k, String(v).trim()); };
      add('name', form.name); add('phone', phone); add('countryCode', '+91'); add('email', form.email);
      add('dob', isoDay(parseDmy(form.dob))); add('gender', form.gender);
      add('address', form.address); add('city', form.city); add('state', form.state);
      add('emergencyName', form.emergencyName); add('emergencyPhone', form.emergencyPhone);
      add('deliveryType', deliveryTypeOf(services) || 'both'); add('taxiServices', services.filter(k => k === 'rides' || k === 'parcel' || k === 'outstation').join(',')); add('vehicleType', vehicleType);
      add('vehicleName', form.vehicleName); add('vehicleColor', form.vehicleColor); add('vehicleNumber', plate);
      add('drivingLicenseNumber', stripSpaces(form.drivingLicenseNumber).toUpperCase()); add('drivingLicenseExpiry', isoDay(parseDmy(form.licenceExpiry)));
      add('aadharNumber', form.aadharNumber); add('ref', form.ref);
      add('acceptTerms', 'true'); add('acceptBackgroundCheck', 'true');
      ['accountHolderName', 'accountNumber', 'ifscCode', 'bankName', 'upiId'].forEach(k => add(`documents[bankDetails][${k}]`, form.bank[k]));
      PHOTO_KEYS.forEach(k => {
        const p = form[k];
        if (p?.ref) fd.append(k, p.ref); // already on the server (saved draft): send its reference, not the file again
        else if (p?.uri) fd.append(k, { uri: p.uri, name: p.name || `${k}.jpg`, type: p.type || 'image/jpeg' });
      });
      await registerRider(fd);
      onSubmitted(deliveryTypeOf(services) || 'both');
    } catch (e) {
      if (e?.code === 'PHONE_NOT_VERIFIED') { onNeedOtp(); return; }
      if (e?.code === 'ALREADY_REGISTERED') {
        if (alive.current) setSubmitError({ message: errorText(e, 'This number is already registered.'), already: true });
        return;
      }
      const s = e?.status === 0 ? -1 : stepForMessage(e?.message);
      if (alive.current) setSubmitError({ message: errorText(e, 'Could not submit your application. Please try again.'), step: s >= 0 ? s : undefined });
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  };

  // ---- step bodies
  const e = showErr ? errs : {};
  let body = null;
  if (stepKey === 'personal') {
    body = (
      <View>
        <Heading title="Your details" subtitle={`Verified number: +91 ${phone}`} />
        <Field label="Full name" value={form.name} onChangeText={v => set('name', v)} kind="name" required error={e.name} placeholder="As on your Aadhaar" />
        <Field label="Email (optional)" value={form.email} onChangeText={v => set('email', v)} kind="email" autoComplete="email" error={e.email} placeholder="name@gmail.com" />
        <PhotoField label="Profile photo" hint="Face clearly visible" circle value={form.profilePhoto} onChange={v => setPhoto('profilePhoto', v)} error={e.profilePhoto} />
        <DateField
          label="Date of birth" value={form.dob} onChange={v => set('dob', v)} required error={e.dob} hint="You must be 18 or older"
          maxDate={dobMax()} startDate={dobMax()}
        />
        <AppText variant="smallStrong" style={{ marginBottom: space.sm }}>Gender</AppText>
        <Segmented options={GENDERS} value={form.gender} onChange={v => set('gender', v)} />
        <FieldError>{e.gender}</FieldError>
        <View style={{ height: space.lg }} />
        <SectionTitle>Address</SectionTitle>
        <Field label="State" value={form.state} onChangeText={v => set('state', v)} format={t => t.slice(0, 100)} autoCapitalize="words" required error={e.state} />
        <Field label="City" value={form.city} onChangeText={v => set('city', v)} maxLength={100} autoCapitalize="words" required error={e.city} hint="Your delivery zone is set from your city and live location" />
        <Field label="Address" value={form.address} onChangeText={v => set('address', v)} maxLength={300} multiline required error={e.address} placeholder="House, street, area" />
        <SectionTitle>Emergency contact</SectionTitle>
        <Field label="Contact name" value={form.emergencyName} onChangeText={v => set('emergencyName', v)} kind="name" required error={e.emergencyName} />
        <Field label="Contact mobile" value={form.emergencyPhone} onChangeText={v => set('emergencyPhone', v)} kind="phone" prefix="+91" required error={e.emergencyPhone} />
      </View>
    );
  } else if (stepKey === 'work') {
    const hint = check.state === 'checking' ? 'Checking...' : check.state === 'ok' ? 'Available' : check.state === 'error' ? 'Could not check right now. We will check again when you submit.' : 'Example: MP09AB1234';
    const right = check.state === 'checking' ? <ActivityIndicator /> : check.state === 'ok' ? <CircleCheck size={20} color={colors.success} /> : check.state === 'taken' ? <CircleAlert size={20} color={colors.danger} /> : null;
    body = (
      <View>
        <Heading title="Work and vehicle" subtitle="What you will deliver and the vehicle you will use." />
        <SectionTitle>Your services</SectionTitle>
        <AppText variant="bodyStrong">{SERVICE_OPTIONS.filter(o => services.includes(o.key)).map(o => o.label).join(', ')}</AppText>
        <AppText variant="small" color="textMuted" style={{ marginTop: space.sm, marginBottom: space.lg }}>
          Each service approves on its own, so one may be approved before the other. To change this, go back to the vehicle screens.
        </AppText>
        <SectionTitle>Vehicle type</SectionTitle>
        <ChoiceGrid options={twoWheelers} value={vehicleType} onChange={v => set('vehicleType', v)} error={e.vehicleType} />
        <Field
          label="Vehicle number" value={form.vehicleNumber} onChangeText={v => set('vehicleNumber', v)} kind="vehicle" required
          placeholder="MP09AB1234" right={right}
          error={e.vehicleNumber || (check.state === 'taken' ? 'This vehicle number is already registered' : '')} hint={hint}
        />
        <Field label="Make and model" value={form.vehicleName} onChangeText={v => set('vehicleName', v)} format={t => t.slice(0, 60)} autoCapitalize="words" required error={e.vehicleName} placeholder="Honda Shine" />
        <Field label="Colour" value={form.vehicleColor} onChangeText={v => set('vehicleColor', v)} format={t => t.replace(/[^A-Za-z ]/g, '').slice(0, 30)} autoCapitalize="words" required error={e.vehicleColor} placeholder="Black" />
        <PhotoField label="Vehicle RC" hint="Registration certificate, text readable" value={form.rcPhoto} onChange={v => setPhoto('rcPhoto', v)} error={e.rcPhoto} />
        <PhotoField label="Vehicle front" hint="Whole front of the vehicle" value={form.vehicleFrontPhoto} onChange={v => setPhoto('vehicleFrontPhoto', v)} error={e.vehicleFrontPhoto} />
        <PhotoField label="Vehicle back" hint="Number plate clearly visible" value={form.vehicleBackPhoto} onChange={v => setPhoto('vehicleBackPhoto', v)} error={e.vehicleBackPhoto} />
        <SectionTitle>Driving licence</SectionTitle>
        <Field label="Licence number" value={form.drivingLicenseNumber} onChangeText={v => set('drivingLicenseNumber', v)} kind="licence" required error={e.drivingLicenseNumber} placeholder="MP0920160048123" />
        <DateField label="Licence expiry date" value={form.licenceExpiry} onChange={v => set('licenceExpiry', v)} required error={e.licenceExpiry} minDate={todayUtcDate()} />
        <PhotoField label="Upload licence" hint="Front side, text readable" value={form.drivingLicensePhoto} onChange={v => setPhoto('drivingLicensePhoto', v)} error={e.drivingLicensePhoto} />
      </View>
    );
  } else {
    const b = form.bank;
    body = (
      <View>
        <Heading title="Identity, bank and consent" subtitle="Your documents are stored privately." />
        {submitError ? (
          <ErrorBanner
            message={submitError.message}
            action={submitError.already ? { label: 'Go to sign in', onPress: onExit } : submitError.step !== undefined && submitError.step !== step ? { label: 'Fix this', onPress: () => goTo(submitError.step) } : null}
          />
        ) : null}
        <SectionTitle>Aadhaar</SectionTitle>
        <Field label="Aadhaar number" value={form.aadharNumber} onChangeText={v => set('aadharNumber', v)} kind="aadhaar" required error={e.aadharNumber} placeholder="12 digits" />
        <PhotoField label="Aadhaar photo" hint="Text readable, all corners visible" value={form.aadharPhoto} onChange={v => setPhoto('aadharPhoto', v)} error={e.aadharPhoto} />
        <SectionTitle>Bank details</SectionTitle>
        <Field label="Account holder name" value={b.accountHolderName} onChangeText={v => setBank('accountHolderName', v)} kind="name" required error={e.accountHolderName} />
        <Field label="Bank name" value={b.bankName} onChangeText={v => setBank('bankName', v)} format={t => t.slice(0, 80)} autoCapitalize="words" required error={e.bankName} />
        <Field label="Account number" value={b.accountNumber} onChangeText={v => setBank('accountNumber', v)} kind="account" required error={e.accountNumber} />
        <Field label="Confirm account number" value={b.accountNumber2} onChangeText={v => setBank('accountNumber2', v)} kind="account" required error={e.accountNumber2} />
        <Field label="IFSC code" value={b.ifscCode} onChangeText={v => setBank('ifscCode', v)} kind="ifsc" required error={e.ifscCode} placeholder="SBIN0001234" />
        <Field label="UPI ID (optional)" value={b.upiId} onChangeText={v => setBank('upiId', v)} kind="upi" error={e.upiId} placeholder="name@bank" />
        <Field label="Referral code (optional)" value={form.ref} onChangeText={v => set('ref', v)} format={t => t.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 8)} autoCapitalize="characters" hint="Enter it if a partner invited you" />
        <Card flat style={{ marginVertical: space.md }}>
          <Line label="Name" value={form.name} />
          <Line label="Vehicle" value={[opts.vehicles.find(o => o.key === vehicleType)?.label, plate].filter(Boolean).join(' ')} />
          <Line label="Services" value={SERVICE_OPTIONS.filter(o => services.includes(o.key)).map(o => o.label).join(', ')} />
        </Card>
        <CheckRow checked={form.acceptTerms} onChange={v => set('acceptTerms', v)} error={e.acceptTerms}>
          I confirm these details and documents are mine and correct, and I agree to the Aodo partner terms and privacy policy.
        </CheckRow>
        <CheckRow checked={form.acceptBackground} onChange={v => set('acceptBackground', v)} error={e.acceptBackground}>
          I agree to a background check and to Aodo using my data to verify and manage my partner account.
        </CheckRow>
      </View>
    );
  }

  // The first wrong field can be far above the button: say so right here, where the rider is looking (a failed tap used to look like nothing happened).
  const hasErr = showErr && Object.keys(errs).length > 0;
  const footer = (
    <View>
      {hasErr ? <View style={{ marginBottom: space.sm }}><ErrorBanner message="Some details are missing or wrong. Scroll up and fix the fields marked in red." /></View> : null}
      {stepKey === 'final'
        ? <Button title="Submit application" onPress={submit} loadingTitle="Submitting…" loading={busy} disabled={Boolean(submitError?.already)} />
        : <Button title="Continue" onPress={next} />}
    </View>
  );

  return (
    // key={step}: each step opens at its top (the scroll position of the previous step is not carried over)
    <AuthScreen key={step} title={`Step ${step + 1} of ${STEPS.length}`} subtitle={STEPS[step]?.title} onBack={back} bottom={footer}>
      <View style={{ marginBottom: space.xl }}><ProgressBar value={(step + 1) / STEPS.length} /></View>
      {body}
    </AuthScreen>
  );
}
