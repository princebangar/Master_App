import React, { useCallback, useEffect, useRef, useState } from 'react';
import { BackHandler } from 'react-native';
import { useAuth } from '../../context/AuthContext';
import PhoneScreen from './PhoneScreen';
import OtpScreen from './OtpScreen';
import RegisterFlow, { emptyForm } from './RegisterFlow';
import TaxiAuthFlow from './TaxiAuthFlow';
import ServicesScreen, { DEFAULT_SERVICES, SERVICE_OPTIONS, hasDelivery, deliveryTypeOf } from './ServicesScreen';
import VehicleSelectScreen from './VehicleSelectScreen';
import { kindByKey } from './vehicleKinds';
import ReverifyScreen from './ReverifyScreen';
import { fetchDraft } from '../../api/draft';
import { formFromDraft } from './registerDraft';
import { RejectedScreen, UnderReviewScreen } from './StatusScreens';
import { deliveryOff, entryVertical, serviceOn } from '../../utils/features';

const SERVICE_KEYS = SERVICE_OPTIONS.map(o => o.key);

/**
 * Everything a signed-out rider sees. Steps live in local state (no navigator):
 *   phone (the first screen) -> otp -> one of:
 *     vehicle    unknown number: which vehicle, then `services` (the work it can do; skipped when there is only one), then
 *                  register   Food / QC chosen: the sign-up wizard (Rides / Parcel ticked ride along), then `review` (submitted)
 *                  taxi       only taxi work chosen: taxi sign-in / sign-up with its own 4-digit code (an existing taxi driver
 *                             also comes this way: the delivery code cannot tell that the number has a taxi account)
 *     register   unknown number with a half-filled sign-up: carries on where it stopped
 *     review     application waiting for the admin
 *     rejected   turned away: reason, then `reverify` (fix photos and send again)
 *     (tokens)   signIn('food', tokens) moves the app to the main tabs on its own
 * The Android back button walks one step back instead of closing the app (except on the first screen).
 */
export default function AuthFlow() {
  const { signIn } = useAuth();
  const [step, setStep] = useState('phone');
  const [phone, setPhone] = useState('');
  const [otpKey, setOtpKey] = useState(0);
  const [sendOnMount, setSendOnMount] = useState(false);
  const [applicant, setApplicant] = useState(null);
  const [reason, setReason] = useState('');
  const [justSubmitted, setJustSubmitted] = useState(false);
  const [submittedType, setSubmittedType] = useState('');
  const [vehicle, setVehicle] = useState(''); // key of VEHICLE_KINDS
  const [services, setServices] = useState(() => DEFAULT_SERVICES.filter(serviceOn)); // a module switched off (Master > Feature flags) is not offered // what the partner wants to do: food | qc | rides | parcel | outstation
  const [form, setForm] = useState(emptyForm);
  const [regStep, setRegStep] = useState(0);
  const [draftToken, setDraftToken] = useState(''); // opens this number's half-filled sign-up saved on the server
  const stepRef = useRef(step);
  stepRef.current = step;
  const formRef = useRef(form);
  formRef.current = form;
  const regStepRef = useRef(regStep);
  regStepRef.current = regStep;
  const innerBack = useRef(null);

  const openOtp = useCallback((resend) => { setSendOnMount(Boolean(resend)); setOtpKey(k => k + 1); setStep('otp'); }, []);

  const onSent = useCallback(p => {
    if (p !== phone) { setForm(emptyForm()); setRegStep(0); setDraftToken(''); }
    setPhone(p);
    // Food and Quick Commerce both switched off: there is no delivery account to sign in to, only rides: straight to the vehicle, then the taxi sign-in.
    if (deliveryOff()) { setStep('vehicle'); return; }
    openOtp(false);
  }, [openOtp, phone]);

  const onResult = useCallback(async r => {
    if (stepRef.current !== 'otp') return; // the rider left the code screen while it was checking
    if (r.accessToken) {
      await signIn(entryVertical(), { accessToken: r.accessToken, refreshToken: r.refreshToken });
      return;
    }
    if (r.needsRegistration) {
      const token = r.draftToken || '';
      setDraftToken(token);
      // What the rider typed on this phone just now is newer than what is saved; otherwise pick up the saved sign-up (an app closed or reinstalled).
      const typedHere = Boolean(formRef.current.name) || regStepRef.current > 0;
      let draft = null;
      if (token) { try { draft = await fetchDraft(token); } catch { /* no saved form: it starts empty */ } }
      if (stepRef.current !== 'otp') return;
      if (draft && !typedHere) {
        setForm(formFromDraft(emptyForm(), draft));
        setRegStep(Math.min(Math.max(Number(draft.step) || 0, 0), 2));
        const saved = (Array.isArray(draft.data?.services) ? draft.data.services : []).filter(k => SERVICE_KEYS.includes(k));
        if (hasDelivery(saved.filter(serviceOn))) { setServices(saved.filter(serviceOn)); setVehicle('bike'); }
      }
      // a sign-up already past its first step carries on; anyone else starts with the vehicle
      setStep(typedHere || Number(draft?.step) > 0 ? 'register' : 'vehicle');
      return;
    }
    if (r.pendingApproval) {
      if (r.isRejected) {
        setReason(r.rejectionReason || '');
        setApplicant(r.deliveryPartner && typeof r.deliveryPartner === 'object' ? r.deliveryPartner : null);
        setStep('rejected');
      } else {
        setJustSubmitted(false);
        setStep('review');
      }
      return;
    }
    throw new Error('Unexpected answer from the server. Please try again.');
  }, [signIn]);

  const leave = useCallback(() => { setPhone(''); setStep('phone'); }, []);

  const kind = kindByKey(vehicle);
  const afterServices = chosen => setStep(hasDelivery(chosen) ? 'register' : 'taxi');
  const pickVehicle = key => {
    const next = kindByKey(key);
    const chosen = key === vehicle ? services : next.start; // coming back to the same vehicle keeps the ticks
    setVehicle(key); setServices(chosen);
    if (next.services.length > 1) setStep('services'); else afterServices(chosen);
  };
  const beforeEntry = () => setStep(kind.services.length > 1 ? 'services' : 'vehicle');

  // ---- Android back: one step back, never straight out of the app (except on the first screen)
  const backRef = useRef(() => false);
  backRef.current = () => {
    const s = stepRef.current;
    if (s === 'phone') return false;
    if (s === 'taxi') return false; // the taxi flow handles its own back steps
    if (s === 'vehicle') { setStep('phone'); return true; }
    if (s === 'services') { setStep('vehicle'); return true; }
    if (s === 'register') { if (innerBack.current && innerBack.current()) return true; beforeEntry(); return true; }
    if (s === 'reverify') { setStep('rejected'); return true; }
    setStep('phone');
    return true;
  };
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => backRef.current());
    return () => sub.remove();
  }, []);

  switch (step) {
    case 'vehicle':
      return <VehicleSelectScreen selected={vehicle} onSelect={pickVehicle} onBack={() => setStep('phone')} />;
    case 'taxi':
      return <TaxiAuthFlow initialPhone={phone} services={services.filter(k => k === 'rides' || k === 'parcel' || k === 'outstation')} onBack={beforeEntry} kind={kind} autoSend />;
    case 'services':
      return (
        <ServicesScreen
          kind={kind} services={services} onChange={setServices} onBack={() => setStep('vehicle')}
          onContinue={() => afterServices(services)}
        />
      );
    case 'otp':
      return <OtpScreen key={`${phone}-${otpKey}`} phone={phone} sendOnMount={sendOnMount} onBack={() => setStep('phone')} onResult={onResult} />;
    case 'register':
      return (
        <RegisterFlow
          phone={phone} form={form} setForm={setForm} step={regStep} setStep={setRegStep} innerBack={innerBack} services={services} draftToken={draftToken}
          onExit={beforeEntry}
          onNeedOtp={() => openOtp(true)}
          onSubmitted={type => { setSubmittedType(type || deliveryTypeOf(services)); setJustSubmitted(true); setStep('review'); }}
        />
      );
    case 'review':
      return <UnderReviewScreen phone={phone} justSubmitted={justSubmitted} deliveryType={justSubmitted ? submittedType : ''} taxiServices={justSubmitted ? services.filter(k => k === 'rides' || k === 'parcel' || k === 'outstation') : []} onCheck={() => openOtp(false)} onLeave={leave} />;
    case 'rejected':
      return <RejectedScreen reason={reason} applicant={applicant} onFix={() => setStep('reverify')} onLeave={leave} />;
    case 'reverify':
      return (
        <ReverifyScreen
          phone={phone} applicant={applicant} reason={reason}
          onBack={() => setStep('rejected')}
          onNeedOtp={() => openOtp(true)}
          onSubmitted={() => { setJustSubmitted(true); setStep('review'); }}
        />
      );
    default:
      return <PhoneScreen initialPhone={phone} onSent={onSent} />;
  }
}
