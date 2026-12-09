import React, { useMemo, useState } from 'react';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import { updateProfile } from '../../api/rider';
import { plateOnly, validate } from '../../utils/inputRules';
import Button from '../../components/Button';
import Field from '../../components/Field';
import Screen from '../../components/Screen';
import { Note, buildForm, eachVertical, reportResults, useBusy } from './profileKit';

/** PATCH /delivery/profile (multipart) on every business: vehicle[brand], vehicle[number]. vehicle[type] is shown but not editable. */
const norm = s => String(s || '').replace(/[\s-]/g, '').toUpperCase();
// 'auto_lite' -> 'Auto Lite', 'three_wheeler' -> 'Three Wheeler'
const typeLabel = t => String(t || 'bike').split('_').filter(Boolean).map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');

export default function VehicleScreen({ navigation }) {
  const { toast } = useToast();
  const { profile, verticals, reloadProfiles } = useAuth();
  const saved = useMemo(() => ({ brand: profile?.vehicle?.brand || '', number: profile?.vehicle?.number || '' }), [profile]);
  const [brand, setBrand] = useState(saved.brand);
  const [number, setNumber] = useState(saved.number);
  const [errors, setErrors] = useState({});
  const [busy, run] = useBusy();

  const brandChanged = brand.trim() !== saved.brand;
  const numberChanged = norm(number) !== norm(saved.number);

  const save = () => {
    const e = {
      brand: brandChanged && !brand.trim() ? 'Vehicle brand cannot be empty' : '',
      number: numberChanged ? validate.vehicleNo(number) : '',
    };
    setErrors(e);
    if (Object.values(e).some(Boolean)) return;
    run(async () => {
      const fields = {};
      if (brandChanged) fields['vehicle[brand]'] = brand.trim();
      if (numberChanged) fields['vehicle[number]'] = norm(number);
      const rs = await eachVertical(verticals, v => updateProfile(v, buildForm(fields)));
      if (reportResults(toast, rs, 'Vehicle details saved')) { await reloadProfiles(); navigation.goBack(); }
    });
  };

  return (
    <Screen title="Vehicle details" onBack={() => navigation.goBack()} bottom={<Button title="Save changes" onPress={save} loadingTitle="Saving…" loading={busy} disabled={!brandChanged && !numberChanged} />}>
      <Field label="Vehicle type" value={typeLabel(profile?.vehicle?.type)} editable={false} hint="To change the type of your vehicle, contact support." />
      {profile?.vehicleExtra?.color ? <Field label="Colour" value={profile.vehicleExtra.color} editable={false} /> : null}
      <Field label="Brand and model" value={brand} onChangeText={t => { setBrand(t); setErrors(x => ({ ...x, brand: '' })); }} error={errors.brand} placeholder="For example Honda Activa" maxLength={60} editable={!busy} />
      <Field
        label="Registration number" value={number} onChangeText={t => { setNumber(t); setErrors(x => ({ ...x, number: '' })); }} kind="vehicle" required
        error={errors.number} placeholder="MP09AB1234" editable={!busy}
      />
      <Note>Use the number on your registration certificate. A wrong number can stop your deliveries.</Note>
      {verticals.length > 1 ? <Note>Saved for both your Food and Quick Commerce accounts.</Note> : null}
    </Screen>
  );
}
