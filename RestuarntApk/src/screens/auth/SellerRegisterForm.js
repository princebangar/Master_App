import React, { useCallback, useEffect, useRef, useState } from 'react';
import { BackHandler, KeyboardAvoidingView, Platform, ScrollView, StatusBar, View } from 'react-native';
import useKeyboardHeight from '../../utils/useKeyboardHeight';
import { HelperText, Switch, TouchableRipple } from 'react-native-paper';
import { Camera, Clock, CreditCard, Landmark, MapPin, Receipt, ShieldCheck, Store, User } from 'lucide-react-native';
import AppText from '../../components/AppText';
import { FastPhotoPick as PhotoPick } from '../../components/PhotoPick';
import DateField from '../../components/DateField';
import TimeField from '../../components/TimeField';
import MapPicker, { LocationSummary } from '../../components/MapPicker';
import { pickPhoto } from '../../utils/pickPhoto';
import { saveDraft } from '../../api/draft';
import { assetFromDraft, mergeDraft, plainFields, useDraftPhotos } from '../../utils/registerDraft';
import { fs, fw } from '../../theme/typography';
import { useTheme } from '../../theme';
import { Button, Chip, FastField as Field, REQUIRED_RED, useAuthStyles } from './ui';
import { FormSection as Section, StepHeader } from './FormKit';
import { usePartnerDocs } from '../../api/partnerDocs';
import { ExtraDocSections, checkExtraDocs, docRule, extraDocs, restoreExtraDocs } from './PartnerDocs';

/**
 * Sign-up for a Quick Commerce SELLER. The seller is one person running one store, so there is no "restaurant and outlet" split here:
 * the seller, the business, the pickup address, the documents and the bank account are all asked for once, in three Material steps.
 * `onSubmit(fields)` sends it and returns what to hand to `onSubmitted`; `initial` prefills a resubmission.
 */
export const STORE_TYPES = [
  { id: 'grocery', label: 'Grocery', food: true },
  { id: 'kirana', label: 'Kirana', food: true },
  { id: 'supermarket', label: 'Supermarket', food: true },
  { id: 'pet', label: 'Pet supplies', food: false },
  { id: 'electronics', label: 'Electronics', food: false },
  { id: 'stationery', label: 'Stationery', food: false },
  { id: 'general', label: 'General store', food: false },
];
const sellsFood = id => !!STORE_TYPES.find(t => t.id === id)?.food;

const STEPS = ['You & your shop', 'Documents', 'Bank'];
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const MAX_GALLERY = 4;

const RX = {
  email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
  mobile: /^[6-9]\d{9}$/,
  pin: /^\d{6}$/,
  pan: /^[A-Z]{5}[0-9]{4}[A-Z]$/,
  gst: /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/,
  fssai: /^\d{14}$/,
  ifsc: /^[A-Z]{4}0[A-Z0-9]{6}$/,
  acc: /^\d{9,18}$/,
  upi: /^[\w.-]{2,64}@[\w.-]{2,64}$/,
  date: /^\d{4}-\d{2}-\d{2}$/,
};

const EMPTY = {
  ownerName: '', ownerEmail: '', primaryContactNumber: '', referralCode: '',
  ownerImage: null, restaurantName: '', storeType: 'grocery', description: '', profileImage: null,
  pureVegRestaurant: false, openingTime: '', closingTime: '', deliveryMinutes: '', coverImage: null, galleryImages: [],
  addressLine1: '', area: '', landmark: '', city: '', state: '', pincode: '', latitude: null, longitude: null, formattedAddress: '',
  panNumber: '', nameOnPan: '', panImage: null, gstRegistered: false, gstNumber: '', gstImage: null,
  fssaiNumber: '', fssaiExpiry: '', fssaiImage: null,
  storeFrontImage: null, storeInsideImage: null, storeSignboardImage: null,
  bankName: '', accountHolderName: '', accountNumber: '', confirmAccount: '', ifscCode: '', accountType: 'savings', upiId: '',
};

// Returns { field: message } for the step; empty object means the step is fine.
function check(step, f, docs) {
  const e = {};
  if (step === 0) {
    if (f.ownerName.trim().length < 2) e.ownerName = 'Enter your full name.';
    if (!RX.email.test(f.ownerEmail.trim())) e.ownerEmail = 'Enter a valid email.';
    if (!RX.mobile.test(f.primaryContactNumber.trim())) e.primaryContactNumber = 'Enter a valid 10-digit contact number.';
    if (f.referralCode && !/^[A-Z0-9]{3,8}$/.test(f.referralCode.trim().toUpperCase())) e.referralCode = 'Letters and numbers only.';
    if (!f.ownerImage) e.ownerImage = 'Add your own photo.';
    if (f.restaurantName.trim().length < 2) e.restaurantName = 'Enter your shop name.';
    if (!HHMM.test(f.openingTime)) e.openingTime = 'Use 24-hour time like 09:00.';
    if (!HHMM.test(f.closingTime)) e.closingTime = 'Use 24-hour time like 22:00.';
    else if (f.openingTime === f.closingTime) e.closingTime = 'Closing cannot equal opening time.';
    if (!/^\d{1,3}$/.test(f.deliveryMinutes) || Number(f.deliveryMinutes) < 5 || Number(f.deliveryMinutes) > 180) e.deliveryMinutes = 'Enter minutes between 5 and 180.';
    if (!f.profileImage) e.profileImage = 'Add your shop logo.';
    if (!f.description.trim()) e.description = 'Write a line or two about what you sell.';
    else if (f.description.length > 500) e.description = 'Keep it under 500 characters.';
    if (f.latitude === null) e.location = 'Pin your pickup location on the map.';
    if (f.addressLine1.trim().length < 3) e.addressLine1 = 'Enter the shop or godown address.';
    if (f.city.trim().length < 2) e.city = 'Enter the city.';
    if (!RX.pin.test(f.pincode.trim())) e.pincode = 'Pincode is 6 digits.';
  } else if (step === 1) {
    // which documents, and which are required, is the admin's list; an optional one is checked once the partner starts filling it
    const food = sellsFood(f.storeType);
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
    if (fssai && (food || !fssai.foodOnly) && (fssai.required || f.fssaiNumber.trim() || f.fssaiExpiry.trim() || f.fssaiImage)) {
      if (!RX.fssai.test(f.fssaiNumber.trim())) e.fssaiNumber = 'FSSAI number is 14 digits.';
      if (fssai.askExpiry !== false && (!RX.date.test(f.fssaiExpiry.trim()) || !(Date.parse(f.fssaiExpiry.trim()) > Date.now()))) e.fssaiExpiry = 'Select the licence expiry date (a future date).';
      if (!f.fssaiImage) e.fssaiImage = `Add a photo of the ${fssai.label}.`;
    }
    checkExtraDocs(extraDocs(docs, { sellsFood: food }), f, e);
    if (!f.storeFrontImage) e.storeFrontImage = 'Add a photo of the shop front.';
  } else if (step === 2) {
    if (f.accountHolderName.trim().length < 2) e.accountHolderName = 'Enter the account holder name.';
    if (f.bankName.trim().length < 2) e.bankName = 'Enter the bank name.';
    if (!RX.ifsc.test(f.ifscCode.trim().toUpperCase())) e.ifscCode = 'IFSC looks wrong (like SBIN0001234).';
    if (!RX.acc.test(f.accountNumber.replace(/[\s-]/g, ''))) e.accountNumber = 'Account number is 9 to 18 digits.';
    if (f.confirmAccount.replace(/[\s-]/g, '') !== f.accountNumber.replace(/[\s-]/g, '')) e.confirmAccount = 'Account numbers do not match.';
    if (f.upiId.trim() && !RX.upi.test(f.upiId.trim())) e.upiId = 'UPI ID looks wrong (like name@bank).';
  }
  return e;
}

export default function SellerRegisterForm({ phone, initial, draftToken = '', draft = null, onBack, onSubmit, onSubmitted }) {
  const s = useAuthStyles();
  const kb = useKeyboardHeight(); // the keyboard overlays the screen (edge to edge): lift the form by its height so the last fields stay visible
  const { colors, isDark } = useTheme();
  const docs = usePartnerDocs('qc'); // the admin's document list (shown at once, refreshed in the background)
  const pan = docRule(docs, 'pan');
  const gst = docRule(docs, 'gst');
  const fssai = docRule(docs, 'fssai');
  // `draft` is the half-filled form saved on the server (the same number, after the app was closed or reinstalled): it opens at the step it had reached.
  const [step, setStep] = useState(draft ? Math.min(Math.max(Number(draft.step) || 0, 0), STEPS.length - 1) : 0);
  const [f, setF] = useState(() => {
    const start = { ...EMPTY, primaryContactNumber: phone || '', ...(initial || {}), confirmAccount: initial?.accountNumber || '' };
    if (!draft) return start;
    const out = mergeDraft(start, draft.data);
    ['ownerImage', 'profileImage', 'coverImage', 'storeFrontImage', 'storeInsideImage', 'storeSignboardImage', 'panImage', 'gstImage', 'fssaiImage'].forEach(k => { const a = assetFromDraft(draft, k); if (a) out[k] = a; });
    out.galleryImages = [0, 1, 2, 3].map(i => assetFromDraft(draft, `gallery${i}`)).filter(Boolean);
    return restoreExtraDocs(draft, out);
  });
  const sendPhoto = useDraftPhotos('seller', draftToken);
  const [errors, setErrors] = useState({});
  const [submitting, setSubmitting] = useState(false);
  const [serverError, setServerError] = useState('');
  const [mapOpen, setMapOpen] = useState(false);
  const sending = useRef(false);
  const scroller = useRef(null);
  // What is typed is kept on the server a moment after the last change (the step too), so signing in again carries on from here.
  const firstRender = useRef(true);
  useEffect(() => {
    if (firstRender.current) { firstRender.current = false; return undefined; }
    if (!draftToken) return undefined;
    const t = setTimeout(() => { saveDraft('seller', draftToken, step, plainFields(f)).catch(() => {}); }, 1200);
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
  const pickGallery = async (i, source) => {
    const a = await pickPhoto(source);
    if (!a?.uri) return;
    setF(p => { const g = [...p.galleryImages]; g[i] = a; return { ...p, galleryImages: g }; });
    sendPhoto(`gallery${i}`, a, pa => setF(p => { const g = [...p.galleryImages]; g[i] = pa; return { ...p, galleryImages: g }; }));
  };
  const goTo = n => {
    setStep(n);
    scroller.current?.scrollTo({ y: 0, animated: false });
  };

  const onMapConfirm = p => {
    setMapOpen(false);
    setF(prev => ({
      ...prev,
      latitude: p.latitude, longitude: p.longitude, formattedAddress: p.address || '',
      city: p.city || prev.city, state: p.state || prev.state, pincode: p.pincode || prev.pincode,
    }));
    setErrors(prev => ({ ...prev, location: undefined, city: undefined, pincode: undefined }));
  };

  const next = () => {
    const e = check(step, f, docs);
    setErrors(e);
    if (Object.keys(e).length) return;
    setServerError('');
    // the finished step is kept on the server: after the app is closed or reinstalled the same number carries on from here
    if (draftToken) saveDraft('seller', draftToken, step + 1, plainFields(f)).catch(() => {});
    goTo(step + 1);
  };

  const submit = async () => {
    if (sending.current) return;
    const bad = [0, 1, 2].find(i => Object.keys(check(i, f, docs)).length > 0);
    if (bad !== undefined) {
      setErrors(check(bad, f, docs));
      if (bad !== step) goTo(bad);
      return;
    }
    setErrors({});
    sending.current = true;
    setSubmitting(true);
    setServerError('');
    try {
      onSubmitted(await onSubmit(f, docs));
    } catch (err) {
      const msg = err.message || 'Could not submit. Try again.';
      // A bad referral code, or a pin outside every service area, is fixed on the first step.
      if (/INVALID_REFERRAL/i.test(`${err.code || ''} ${JSON.stringify(err.data || {})}`) || /referral/i.test(msg)) {
        setErrors({ referralCode: msg });
        goTo(0);
      } else if (/zone|service area/i.test(msg)) {
        setErrors({ location: msg });
        goTo(0);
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
      else goTo(step - 1);
      return true;
    });
    return () => sub.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, onBack]);

  const last = step === STEPS.length - 1;

  return (
    <KeyboardAvoidingView style={[s.screen, { backgroundColor: colors.bg, paddingBottom: kb ? kb + 24 : 0 }]} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} backgroundColor="transparent" translucent />
      <StepHeader title="Grocery Partner Sign-up" steps={STEPS} step={step} onBack={step === 0 ? onBack : () => goTo(step - 1)} />

      <ScrollView ref={scroller} keyboardShouldPersistTaps="handled" contentContainerStyle={[s.pad, { paddingTop: 16, paddingBottom: 48 }]}>
        {step === 0 && (
          <>
            <AppText style={s.title}>Become a seller</AppText>
            <AppText style={s.sub}>You sell everything yourself, so tell us about you and your shop in one go.</AppText>

            <Section Icon={User} title="About you" sub="The person who runs the shop.">
            <Field required label="Your full name" value={f.ownerName} onChangeText={t => set('ownerName', t)} error={errors.ownerName} autoCapitalize="words" />
            <Field required label="Email" value={f.ownerEmail} onChangeText={t => set('ownerEmail', t)} keyboardType="email-address" autoCapitalize="none" error={errors.ownerEmail} />
            <PhotoPick required label="Your photo" value={f.ownerImage} error={errors.ownerImage} onPick={src => pick('ownerImage', src)} />
            <Field label="Mobile (verified)" value={`+91 ${phone}`} editable={false} onChangeText={() => {}} />
            <Field required label="Shop contact number" value={f.primaryContactNumber} onChangeText={t => set('primaryContactNumber', t)} kind="phone" error={errors.primaryContactNumber} />
            <Field
              label="Referral code (optional)"
              value={f.referralCode}
              onChangeText={t => set('referralCode', t.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8))}
              autoCapitalize="characters"
              maxLength={20}
              error={errors.referralCode}
            />

            </Section>

            <Section Icon={Store} title="Your shop" sub="What customers see in the app.">
            <Field required label="Shop name" value={f.restaurantName} onChangeText={t => set('restaurantName', t)} error={errors.restaurantName} autoCapitalize="words" />
            <AppText style={{ color: colors.textSecondary, fontSize: fs.meta, fontWeight: fw.semibold, marginTop: 16, marginBottom: 8 }}>What do you sell?<AppText style={{ color: REQUIRED_RED }}> *</AppText></AppText>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
              {STORE_TYPES.map(t => (
                <Chip key={t.id} label={t.label} on={f.storeType === t.id} onPress={() => set('storeType', t.id)} />
              ))}
            </View>
            <Field
              required
              label="About your shop"
              value={f.description}
              onChangeText={t => set('description', t.slice(0, 500))}
              multiline
              numberOfLines={3}
              error={errors.description}
            />
            <HelperText type="info" visible padding="none" style={{ marginTop: 2 }}>{f.description.length}/500</HelperText>
            <PhotoPick required label="Shop logo" value={f.profileImage} error={errors.profileImage} onPick={src => pick('profileImage', src)} />
            <PhotoPick label="Main shop image (optional)" value={f.coverImage} onPick={src => pick('coverImage', src)} />
            {f.galleryImages.map((g, i) => (
              <PhotoPick key={i} label={`Shop image ${i + 1}`} value={g} onPick={src => pickGallery(i, src)} />
            ))}
            {f.galleryImages.length < MAX_GALLERY && (
              <Button title="Add a shop image" mode="outlined" onPress={() => pickGallery(f.galleryImages.length)} />
            )}

            {sellsFood(f.storeType) && (
              <TouchableRipple onPress={() => set('pureVegRestaurant', !f.pureVegRestaurant)} accessibilityRole="switch" accessibilityState={{ checked: f.pureVegRestaurant }} style={{ borderRadius: 12, marginTop: 12 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 8 }}>
                  <AppText style={{ color: colors.text, fontSize: fs.cardTitle }}>Pure veg shop (no non-veg items)</AppText>
                  <Switch value={f.pureVegRestaurant} onValueChange={v => set('pureVegRestaurant', v)} color={colors.primary} />
                </View>
              </TouchableRipple>
            )}

            </Section>

            <Section Icon={Clock} title="Timings" sub="When you take orders.">
            <View style={{ flexDirection: 'row', gap: 12 }}>
              <View style={{ flex: 1 }}><TimeField required label="Opening time" value={f.openingTime} onChange={t => set('openingTime', t)} fallback="09:00" error={errors.openingTime} /></View>
              <View style={{ flex: 1 }}><TimeField required label="Closing time" value={f.closingTime} onChange={t => set('closingTime', t)} fallback="22:00" error={errors.closingTime} /></View>
            </View>
            <Field required label="Delivery time (minutes)" placeholder="30" value={f.deliveryMinutes} onChangeText={t => set('deliveryMinutes', t.replace(/\D/g, '').slice(0, 3))} keyboardType="number-pad" maxLength={3} error={errors.deliveryMinutes} />

            </Section>

            <Section Icon={MapPin} title="Pickup address" sub="Where our rider collects the orders.">
            <View style={{ marginTop: 12 }}>
              {f.latitude !== null ? (
                <LocationSummary latitude={f.latitude} longitude={f.longitude} address={f.formattedAddress} onPress={() => setMapOpen(true)} />
              ) : (
                <TouchableRipple
                  onPress={() => setMapOpen(true)}
                  accessibilityRole="button"
                  style={{ flexDirection: 'row', alignItems: 'center', minHeight: 52, paddingHorizontal: 14, borderRadius: 12, borderWidth: 1, borderColor: errors.location ? colors.danger : colors.cardBorder, backgroundColor: colors.cardBg }}
                >
                  <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                    <MapPin color={colors.primary} size={18} />
                    <AppText style={{ color: colors.primary, fontSize: fs.cardTitle, fontWeight: fw.semibold, marginLeft: 8 }}>Pin on the map<AppText style={{ color: REQUIRED_RED }}> *</AppText></AppText>
                  </View>
                </TouchableRipple>
              )}
              {!!errors.location && <HelperText type="error" visible padding="none" style={{ marginTop: 4 }}>{errors.location}</HelperText>}
            </View>
            <Field required label="Shop / godown address" value={f.addressLine1} onChangeText={t => set('addressLine1', t)} error={errors.addressLine1} />
            <Field label="Area (optional)" value={f.area} onChangeText={t => set('area', t)} />
            <Field label="Landmark (optional)" value={f.landmark} onChangeText={t => set('landmark', t)} />
            <View style={{ flexDirection: 'row', gap: 12 }}>
              <View style={{ flex: 1 }}><Field required label="City" value={f.city} onChangeText={t => set('city', t)} error={errors.city} /></View>
              <View style={{ flex: 1 }}><Field required label="Pincode" value={f.pincode} onChangeText={t => set('pincode', t)} kind="pin" error={errors.pincode} /></View>
            </View>
            </Section>
          </>
        )}

        {step === 1 && (
          <>
            <AppText style={s.title}>Documents</AppText>
            <AppText style={s.sub}>Needed to verify you. Photos are stored privately.</AppText>

            {!!pan && (
            <Section Icon={CreditCard} title={pan.label} sub={pan.required ? 'Of the shop or its owner.' : 'Optional. Of the shop or its owner.'}>
            <Field required={pan.required} label={pan.numberLabel || 'PAN number'} value={f.panNumber} onChangeText={t => set('panNumber', t)} kind="pan" error={errors.panNumber} />
            <Field required={pan.required} label="Name on PAN" value={f.nameOnPan} onChangeText={t => set('nameOnPan', t)} error={errors.nameOnPan} />
            <PhotoPick required={pan.required} label={`${pan.label} photo`} value={f.panImage} error={errors.panImage} onPick={src => pick('panImage', src)} />
            </Section>
            )}

            {!!gst && (
            <Section Icon={Receipt} title={gst.label} sub={gst.required ? 'Required for every shop.' : 'Only if the shop is GST registered.'}>
            {!gst.required && (
            <TouchableRipple onPress={() => set('gstRegistered', !f.gstRegistered)} accessibilityRole="switch" accessibilityState={{ checked: f.gstRegistered }} style={{ borderRadius: 12, marginTop: 8 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 8 }}>
                <AppText style={{ color: colors.text, fontSize: fs.cardTitle }}>I have a GST number</AppText>
                <Switch value={f.gstRegistered} onValueChange={v => set('gstRegistered', v)} color={colors.primary} />
              </View>
            </TouchableRipple>
            )}
            {(gst.required || f.gstRegistered) && (
              <>
                <Field required label={gst.numberLabel || 'GST number'} value={f.gstNumber} onChangeText={t => set('gstNumber', t)} kind="gst" error={errors.gstNumber} />
                <PhotoPick required label={`${gst.label} photo`} value={f.gstImage} error={errors.gstImage} onPick={src => pick('gstImage', src)} />
              </>
            )}
            </Section>
            )}

            {!!fssai && (sellsFood(f.storeType) || !fssai.foodOnly) && (
              <Section Icon={ShieldCheck} title={fssai.label} sub={fssai.required ? (fssai.foodOnly ? 'Required because you sell food items.' : 'Required for every shop.') : 'Optional. Add it if you have it.'}>
                <Field required={fssai.required} label={fssai.numberLabel || 'FSSAI licence number'} value={f.fssaiNumber} onChangeText={t => set('fssaiNumber', t)} kind="fssai" error={errors.fssaiNumber} />
                {fssai.askExpiry !== false && <DateField required={fssai.required} label="Licence expiry date" value={f.fssaiExpiry} onChange={d => set('fssaiExpiry', d)} error={errors.fssaiExpiry} />}
                <PhotoPick required={fssai.required} label={`${fssai.label} photo`} value={f.fssaiImage} error={errors.fssaiImage} onPick={src => pick('fssaiImage', src)} />
              </Section>
            )}

            <ExtraDocSections list={extraDocs(docs, { sellsFood: sellsFood(f.storeType) })} f={f} errors={errors} set={set} pick={pick} />

            <Section Icon={Camera} title="Shop photos" sub="Helps us and the rider recognise your shop.">
            <PhotoPick required label="Shop front" value={f.storeFrontImage} error={errors.storeFrontImage} onPick={src => pick('storeFrontImage', src)} />
            <PhotoPick label="Inside the shop (optional)" value={f.storeInsideImage} onPick={src => pick('storeInsideImage', src)} />
            <PhotoPick label="Signboard (optional)" value={f.storeSignboardImage} onPick={src => pick('storeSignboardImage', src)} />
            </Section>
          </>
        )}

        {step === 2 && (
          <>
            <AppText style={s.title}>Bank account</AppText>
            <AppText style={s.sub}>Your earnings are paid out here. Double-check the numbers.</AppText>
            <Section Icon={Landmark} title="Where to send your earnings" sub="Paid to this account. Only our team can see it.">
            <Field required label="Account holder name" value={f.accountHolderName} onChangeText={t => set('accountHolderName', t)} error={errors.accountHolderName} autoCapitalize="words" />
            <Field required label="Bank name" value={f.bankName} onChangeText={t => set('bankName', t)} error={errors.bankName} autoCapitalize="words" />
            <Field required label="IFSC code" value={f.ifscCode} onChangeText={t => set('ifscCode', t)} kind="ifsc" error={errors.ifscCode} />
            <Field required label="Account number" value={f.accountNumber} onChangeText={t => set('accountNumber', t)} kind="account" error={errors.accountNumber} />
            <Field required label="Confirm account number" value={f.confirmAccount} onChangeText={t => set('confirmAccount', t)} kind="account" error={errors.confirmAccount} />
            <AppText style={{ color: colors.textSecondary, fontSize: fs.meta, fontWeight: fw.semibold, marginTop: 16, marginBottom: 8 }}>Account type<AppText style={{ color: REQUIRED_RED }}> *</AppText></AppText>
            <View style={{ flexDirection: 'row' }}>
              <Chip label="Savings" on={f.accountType === 'savings'} onPress={() => set('accountType', 'savings')} />
              <Chip label="Current" on={f.accountType === 'current'} onPress={() => set('accountType', 'current')} />
            </View>
            <Field label="UPI ID (optional)" value={f.upiId} onChangeText={t => set('upiId', t.trim())} autoCapitalize="none" error={errors.upiId} />
            </Section>
            {!!serverError && <HelperText type="error" visible padding="none" style={{ marginTop: 12, fontSize: fs.secondary }}>{serverError}</HelperText>}
          </>
        )}

        <Button
          title={last ? 'Submit for approval' : 'Continue'}
          loadingTitle="Submitting..."
          onPress={last ? submit : next}
          loading={submitting}
        />
      </ScrollView>

      <MapPicker
        visible={mapOpen}
        title="Pickup location"
        initial={f.latitude !== null ? { latitude: f.latitude, longitude: f.longitude } : null}
        onClose={() => setMapOpen(false)}
        onConfirm={onMapConfirm}
      />
    </KeyboardAvoidingView>
  );
}
