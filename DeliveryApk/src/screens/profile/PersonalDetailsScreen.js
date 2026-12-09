import React, { useMemo, useState } from 'react';
import { View } from 'react-native';
import { Camera, Lock } from 'lucide-react-native';
import { space, useTheme } from '../../theme';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import { updateProfile } from '../../api/rider';
import { initials } from '../../utils/format';
import { validate } from '../../utils/inputRules';
import AppText from '../../components/AppText';
import Button from '../../components/Button';
import Field from '../../components/Field';
import Pressable from '../../components/Pressable';
import Screen from '../../components/Screen';
import { Avatar, Note, PhotoSheet, SectionTitle, buildForm, eachVertical, pickImage, reportResults, useBusy } from './profileKit';

/** PATCH /delivery/profile (multipart) on every business: name, email, address, city, state, profilePhoto (file). */
export default function PersonalDetailsScreen({ navigation }) {
  const { colors } = useTheme();
  const { toast } = useToast();
  const { profile, verticals, reloadProfiles } = useAuth();
  const saved = useMemo(() => ({
    name: profile?.name || '', email: profile?.email || '',
    address: profile?.address?.address || '', city: profile?.address?.city || '', state: profile?.address?.state || '',
  }), [profile]);
  const [f, setF] = useState(saved);
  const [photo, setPhoto] = useState(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [errors, setErrors] = useState({});
  const [busy, run] = useBusy();

  const set = k => t => { setF(p => ({ ...p, [k]: t })); setErrors(e => ({ ...e, [k]: '' })); };
  const changed = ['name', 'email', 'address', 'city', 'state'].filter(k => f[k].trim() !== saved[k]);
  const dirty = changed.length > 0 || Boolean(photo);

  const choose = async source => {
    setPickerOpen(false);
    const img = await pickImage(source, m => toast({ type: 'error', title: 'Photo', message: m }));
    if (img) setPhoto(img);
  };

  const save = () => {
    const e = {
      name: validate.name(f.name),
      email: f.email.trim() ? validate.email(f.email) : '',
      // Marked required: an address that was on file cannot be emptied (a rider who never gave one can still save the other fields)
      address: f.address.length > 300 ? 'Address is too long' : (saved.address && f.address.trim().length < 3 ? 'Enter your address' : ''),
    };
    setErrors(e);
    if (Object.values(e).some(Boolean)) return;
    run(async () => {
      const fields = {};
      changed.forEach(k => { fields[k] = f[k].trim(); });
      const rs = await eachVertical(verticals, v => updateProfile(v, buildForm(fields, photo ? { profilePhoto: photo } : null)));
      const ok = reportResults(toast, rs, 'Details saved');
      if (ok) { await reloadProfiles(); setPhoto(null); navigation.goBack(); }
    });
  };

  return (
    <Screen
      title="Personal details" onBack={() => navigation.goBack()}
      bottom={<Button title="Save changes" onPress={save} loadingTitle="Saving…" loading={busy} disabled={!dirty} />}
    >
      <View style={{ alignItems: 'center', marginBottom: space.xl }}>
        <Pressable onPress={() => setPickerOpen(true)} accessibilityLabel="Change profile photo" disabled={busy}>
          <Avatar uri={photo ? photo.uri : profile?.photo} label={initials(f.name)} size={96} />
          <View style={{ position: 'absolute', right: 0, bottom: 0, width: 34, height: 34, borderRadius: 17, backgroundColor: colors.primary, borderWidth: 2, borderColor: colors.bg, alignItems: 'center', justifyContent: 'center' }}>
            <Camera size={16} color={colors.white} />
          </View>
        </Pressable>
        <AppText variant="small" color="textSecondary" style={{ marginTop: space.sm }}>{photo ? 'New photo ready. Save to upload it.' : 'Tap to change your photo'}</AppText>
      </View>

      <Field label="Full name" value={f.name} onChangeText={set('name')} error={errors.name} kind="name" required editable={!busy} />
      <Field
        label="Phone number" value={profile?.phone ? `+91 ${profile.phone}` : ''} editable={false}
        right={<Lock size={16} color={colors.textMuted} />}
        hint="Your phone number is your sign-in. It cannot be changed here, contact support if it is wrong."
      />
      <Field label="Email (optional)" value={f.email} onChangeText={set('email')} error={errors.email} kind="email" editable={!busy} />

      <SectionTitle style={{ marginTop: 0 }}>Address</SectionTitle>
      <Field label="Address" required value={f.address} onChangeText={set('address')} error={errors.address} multiline maxLength={300} editable={!busy} />
      <Field label="City" value={f.city} onChangeText={set('city')} maxLength={100} editable={!busy} />
      <Field label="State" value={f.state} onChangeText={set('state')} maxLength={100} editable={!busy} />

      {verticals.length > 1 ? <Note>These details are shared. Saving updates both your Food and Quick Commerce accounts.</Note> : null}
      <PhotoSheet visible={pickerOpen} onClose={() => setPickerOpen(false)} onPick={choose} title="Profile photo" />
    </Screen>
  );
}
