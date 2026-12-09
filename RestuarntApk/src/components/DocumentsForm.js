import React, { useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, TouchableOpacity, View } from 'react-native';
import { fs, lh, fw } from '../theme/typography';
import AppText from './AppText';
import { CircleAlert, ShieldCheck } from 'lucide-react-native';
import { radius, useTheme } from '../theme';
import { pickPhoto } from '../utils/pickPhoto';
import { imageUri } from '../utils/imageUri';
import { Button, Chip, Field } from '../screens/auth/ui';
import PhotoPick from './PhotoPick';
import DateField from './DateField';

const RX = {
  pan: /^[A-Z]{5}[0-9]{4}[A-Z]$/,
  gst: /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/,
  fssai: /^\d{14}$/,
  date: /^\d{4}-\d{2}-\d{2}$/,
};
const TEXT_FIELDS = ['panNumber', 'nameOnPan', 'gstNumber', 'gstLegalName', 'fssaiNumber', 'fssaiExpiry'];
const IMAGE_FIELDS = ['panImage', 'gstImage', 'fssaiImage'];

/**
 * The PAN / GST / FSSAI form, used both after sign-in (documents of a live restaurant) and BEFORE sign-in (an applicant the admin turned down).
 *
 *   initial      { panNumber, nameOnPan, gstRegistered, gstNumber, gstLegalName, fssaiNumber, fssaiExpiry }  what the form starts with
 *   photoLinks   { panImage, gstImage, fssaiImage }  links of the photos already on file ('' = none). Only a photo picked here is sent again.
 *   groups       which documents to show: any of 'pan', 'gst', 'fssai' (default all). The others are not drawn, checked or sent.
 *   reasons      { pan, gst, fssai }  why the admin turned a document down, shown at the top of that document
 *   extras       documents the admin added to the sign-up list, to send (again): [{ key, label, askNumber, numberLabel, askExpiry, number, expiry, image, reason }].
 *                Each is sent as `doc_<key>` (photo), `doc_<key>_number`, `doc_<key>_expiry`.
 *   onSubmit     async ({ text, photos }) => void   `text` is clean strings (gstRegistered is a boolean), `photos` only the newly picked ones.
 *                Throw an Error to show its message under the form.
 * The parent gives the form a new `key` when fresh data arrives.
 */
const ALL = ['pan', 'gst', 'fssai'];
const NO_EXTRAS = [];
export default function DocumentsForm({ noun, isQc, initial = {}, photoLinks = {}, groups = ALL, reasons = {}, extras = NO_EXTRAS, submitLabel = 'Send for review', onSubmit, fine }) {
  const { colors } = useTheme();
  const s = makeStyles(colors);
  const [f, setF] = useState(() => ({
    ...Object.fromEntries(TEXT_FIELDS.map(k => [k, String(initial[k] ?? '')])),
    ...Object.fromEntries(extras.flatMap(d => [[`doc_${d.key}_number`, String(d.number || '')], [`doc_${d.key}_expiry`, String(d.expiry || '')]])),
  }));
  const [gst, setGst] = useState(Boolean(initial.gstRegistered));
  const [photos, setPhotos] = useState({}); // field -> the asset picked just now
  const [errors, setErrors] = useState({});
  const [sending, setSending] = useState(false);
  const [serverError, setServerError] = useState('');
  const busy = useRef(false);

  const set = (k, v) => { setF(p => ({ ...p, [k]: v })); setErrors(p => (p[k] ? { ...p, [k]: undefined } : p)); setServerError(''); };
  const choose = async (field, source) => {
    const a = await pickPhoto(source);
    if (a?.uri) { setPhotos(p => ({ ...p, [field]: a })); setErrors(p => ({ ...p, [field]: undefined })); setServerError(''); }
  };
  const links = { ...photoLinks, ...Object.fromEntries(extras.map(d => [`doc_${d.key}`, d.image || ''])) };
  const existing = field => (links[field] ? imageUri(links[field]) : '');
  const hasPhoto = field => !!photos[field] || !!links[field];
  const show = g => groups.includes(g);

  const check = () => {
    const e = {};
    if (show('pan')) {
      if (!RX.pan.test(f.panNumber.trim().toUpperCase())) e.panNumber = 'PAN looks wrong (like ABCDE1234F).';
      if (f.nameOnPan.trim().length < 2) e.nameOnPan = 'Enter the name on the PAN card.';
      if (!hasPhoto('panImage')) e.panImage = 'Add a photo of the PAN card.';
    }
    if (show('gst') && gst) {
      if (!RX.gst.test(f.gstNumber.trim().toUpperCase())) e.gstNumber = 'GST number looks wrong.';
      if (!hasPhoto('gstImage')) e.gstImage = 'Add a photo of the GST certificate.';
    }
    // A store may not need an FSSAI licence: only check it when something is filled in.
    if (show('fssai') && (!isQc || f.fssaiNumber.trim() || f.fssaiExpiry.trim() || hasPhoto('fssaiImage'))) {
      if (!RX.fssai.test(f.fssaiNumber.trim())) e.fssaiNumber = 'FSSAI number is 14 digits.';
      if (!RX.date.test(f.fssaiExpiry.trim()) || !(Date.parse(f.fssaiExpiry.trim()) > Date.now())) e.fssaiExpiry = 'Select the licence expiry date (a future date).';
      if (!hasPhoto('fssaiImage')) e.fssaiImage = 'Add a photo of the FSSAI certificate.';
    }
    extras.forEach(d => {
      const k = `doc_${d.key}`;
      if (!hasPhoto(k)) e[k] = `Add a photo of the ${d.label}.`;
      if (d.askNumber && (f[`${k}_number`] || '').trim().length < 2) e[`${k}_number`] = `Enter the ${d.numberLabel || `${d.label} number`}.`;
      if (d.askExpiry && (!RX.date.test((f[`${k}_expiry`] || '').trim()) || !(Date.parse((f[`${k}_expiry`] || '').trim()) > Date.now()))) e[`${k}_expiry`] = 'Select the expiry date (a future date).';
    });
    return e;
  };

  const submit = async () => {
    if (busy.current) return;
    const e = check();
    setErrors(e);
    if (Object.keys(e).length) return;
    busy.current = true;
    setSending(true);
    setServerError('');
    try {
      await onSubmit({
        // Only the documents on screen are sent: one that was accepted is not touched.
        text: {
          ...(show('pan') ? { panNumber: f.panNumber.trim().toUpperCase(), nameOnPan: f.nameOnPan.trim() } : {}),
          ...(show('gst') ? { gstRegistered: gst, gstNumber: gst ? f.gstNumber.trim().toUpperCase() : '', gstLegalName: gst ? f.gstLegalName.trim() : '' } : {}),
          ...(show('fssai') ? { fssaiNumber: f.fssaiNumber.trim(), fssaiExpiry: f.fssaiExpiry.trim() } : {}),
          ...Object.fromEntries(extras.flatMap(d => [
            ...(d.askNumber ? [[`doc_${d.key}_number`, (f[`doc_${d.key}_number`] || '').trim()]] : []),
            ...(d.askExpiry ? [[`doc_${d.key}_expiry`, (f[`doc_${d.key}_expiry`] || '').trim()]] : []),
          ])),
        },
        photos: {
          ...Object.fromEntries(IMAGE_FIELDS.filter(k => photos[k] && show({ panImage: 'pan', gstImage: 'gst', fssaiImage: 'fssai' }[k])).map(k => [k, photos[k]])),
          ...Object.fromEntries(extras.filter(d => photos[`doc_${d.key}`]).map(d => [`doc_${d.key}`, photos[`doc_${d.key}`]])),
        },
      });
    } catch (err) {
      setServerError(err?.message || 'Could not send your documents. Try again.');
    } finally {
      busy.current = false;
      setSending(false);
    }
  };

  return (
    <View>
      {show('pan') && (
        <>
      <AppText style={s.section}>PAN</AppText>
      <Reason text={reasons.pan} s={s} color={colors.danger} />
      <Field required label="PAN number" placeholder="ABCDE1234F" value={f.panNumber} onChangeText={t => set('panNumber', t)} kind="pan" error={errors.panNumber} />
      <Field required label="Name on PAN" placeholder="Enter name as printed on the PAN card" value={f.nameOnPan} onChangeText={t => set('nameOnPan', t)} error={errors.nameOnPan} />
      <PhotoPick required label="PAN card photo" value={photos.panImage} existing={existing('panImage')} error={errors.panImage} onPick={src => choose('panImage', src)} />
        </>
      )}

      {show('gst') && (
        <>
      <AppText style={s.section}>GST</AppText>
      <Reason text={reasons.gst} s={s} color={colors.danger} />
      <View style={{ flexDirection: 'row', marginTop: 8 }}>
        <Chip label="GST registered" on={gst} onPress={() => setGst(true)} />
        <Chip label="Not registered" on={!gst} onPress={() => setGst(false)} />
      </View>
      {gst && (
        <>
          <Field required label="GST number" placeholder="22ABCDE1234F1Z5" value={f.gstNumber} onChangeText={t => set('gstNumber', t)} kind="gst" error={errors.gstNumber} />
          <Field label="GST legal name" placeholder="Enter name on the GST certificate" value={f.gstLegalName} onChangeText={t => set('gstLegalName', t)} />
          <PhotoPick required label="GST certificate photo" value={photos.gstImage} existing={existing('gstImage')} error={errors.gstImage} onPick={src => choose('gstImage', src)} />
        </>
      )}

        </>
      )}

      {show('fssai') && (
        <>
      <AppText style={s.section}>FSSAI</AppText>
      <Reason text={reasons.fssai} s={s} color={colors.danger} />
      <Field required={!isQc} label="FSSAI licence number (14 digits)" placeholder="Enter 14-digit licence number" value={f.fssaiNumber} onChangeText={t => set('fssaiNumber', t)} kind="fssai" error={errors.fssaiNumber} />
      <DateField required={!isQc} label="Licence expiry date" placeholder="Select the expiry date" value={f.fssaiExpiry} onChange={d => set('fssaiExpiry', d)} error={errors.fssaiExpiry} />
      <PhotoPick required={!isQc} label="FSSAI certificate photo" value={photos.fssaiImage} existing={existing('fssaiImage')} error={errors.fssaiImage} onPick={src => choose('fssaiImage', src)} />
        </>
      )}

      {extras.map(d => {
        const k = `doc_${d.key}`;
        return (
          <View key={d.key}>
            <AppText style={s.section}>{d.label}</AppText>
            <Reason text={d.reason} s={s} color={colors.danger} />
            {d.askNumber && <Field required label={d.numberLabel || `${d.label} number`} value={f[`${k}_number`] || ''} onChangeText={t => set(`${k}_number`, t.slice(0, 60))} autoCapitalize="characters" error={errors[`${k}_number`]} />}
            {d.askExpiry && <DateField required label="Expiry date" placeholder="Select the expiry date" value={f[`${k}_expiry`] || ''} onChange={v => set(`${k}_expiry`, v)} error={errors[`${k}_expiry`]} />}
            <PhotoPick required label={`${d.label} photo`} value={photos[k]} existing={existing(k)} error={errors[k]} onPick={src => choose(k, src)} />
          </View>
        );
      })}

      {!!serverError && (
        <View style={s.errorRow}>
          <CircleAlert color={colors.danger} size={15} />
          <AppText style={s.errorText}>{serverError}</AppText>
        </View>
      )}
      {/* The first wrong field can be far above the button: say so here, where the partner is looking. */}
      {Object.values(errors).some(Boolean) && (
        <View style={s.errorRow}>
          <CircleAlert color={colors.danger} size={15} />
          <AppText style={s.errorText}>Some details are missing or wrong. Scroll up and fix the fields marked in red.</AppText>
        </View>
      )}

      <Button title={submitLabel} loadingTitle="Sending..." onPress={submit} loading={sending} icon={({ color, size }) => <ShieldCheck color={color} size={size} />} />
      {!!fine && <AppText style={s.fine}>{fine}</AppText>}
    </View>
  );
}

/** Why the admin turned this document down, right above it. */
function Reason({ text, s, color }) {
  if (!text) return null;
  return (
    <View style={s.reason}>
      <CircleAlert color={color} size={14} />
      <AppText style={s.reasonText}>{text}</AppText>
    </View>
  );
}

const makeStyles = colors => StyleSheet.create({
  reason: { flexDirection: 'row', alignItems: 'flex-start', gap: 6, marginTop: 8, backgroundColor: colors.dangerLight, borderRadius: radius.sm, padding: 10 },
  reasonText: { flex: 1, color: colors.danger, fontSize: fs.secondary, fontWeight: fw.semibold, lineHeight: lh.secondary },
  section: { fontSize: fs.cardTitle, fontWeight: fw.semibold, color: colors.text, marginTop: 24 },
  errorRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 6, marginTop: 16 },
  errorText: { flex: 1, color: colors.danger, fontSize: fs.secondary, lineHeight: lh.secondary },
  submit: { marginTop: 22, minHeight: 50, borderRadius: radius.md, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  btnRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  submitText: { color: '#FFFFFF', fontSize: fs.cardTitle, fontWeight: fw.semibold },
  fine: { color: colors.textMuted, fontSize: fs.label, textAlign: 'center', marginTop: 10 },
});
