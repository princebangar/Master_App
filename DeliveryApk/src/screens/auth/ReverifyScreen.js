import React, { useRef, useState } from 'react';
import { View } from 'react-native';
import { CircleCheck } from 'lucide-react-native';
import { reverifyRider } from '../../api/rider';
import { dateRules, isoDay, parseDmy, toDmy } from '../../utils/inputRules';
import { radius, space, useTheme } from '../../theme';
import AppText from '../../components/AppText';
import Button from '../../components/Button';
import Card from '../../components/Card';
import DateField, { todayUtcDate } from '../../components/DateField';
import Field from '../../components/Field';
import { AuthScreen, ErrorBanner, Heading } from './authKit';
import PhotoField from './PhotoField';
import { errorText } from '../../utils/errorText';
import { imageUri } from '../../utils/imageUri';

// key -> [label, hint, circle]
export const DOC_INFO = {
  profilePhoto: ['Profile photo', 'A clear photo of your face', true],
  aadharPhoto: ['Aadhaar photo', 'All four corners visible, text readable'],
  drivingLicensePhoto: ['Driving licence', 'Front side, text readable'],
  rcPhoto: ['Vehicle RC', 'Registration certificate, text readable'],
  vehicleFrontPhoto: ['Vehicle front photo', 'Whole front of the vehicle'],
  vehicleBackPhoto: ['Vehicle back photo', 'Number plate clearly visible'],
};
export const docLabel = key => DOC_INFO[key]?.[0] || key;
const ALL_DOCS = Object.keys(DOC_INFO);

const onFile = url => (typeof url === 'string' && url ? { existing: true, uri: imageUri(url) || undefined } : null);
const last4 = v => (v ? `ending ${String(v).slice(-4)}` : '-');

function Line({ label, value }) {
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', paddingVertical: space.xs + 2 }}>
      <AppText variant="small" color="textSecondary">{label}</AppText>
      <AppText variant="smallStrong" style={{ flexShrink: 1, textAlign: 'right', marginLeft: space.md }}>{value || '-'}</AppText>
    </View>
  );
}

/**
 * A rejected rider fixes only what was turned away and sends the same application again (POST /reverify).
 *  - The admin named photos: only those are asked for again (each shows its reason); the accepted ones are listed as approved and stay as they are.
 *  - The admin named none (an older rejection): every photo may be replaced, as before.
 * If the licence photo was turned away, the licence number and expiry date can be corrected too. Everything else stays as submitted;
 * to change a name or another number, contact Aodo support.
 */
export default function ReverifyScreen({ phone, applicant, reason, onBack, onSubmitted, onNeedOtp }) {
  const { colors } = useTheme();
  const a = applicant && typeof applicant === 'object' ? applicant : {};
  const named = Array.isArray(a.rejectedDocs) ? a.rejectedDocs.filter(d => DOC_INFO[d?.key]) : [];
  const targeted = named.length > 0;
  const asked = targeted ? named.map(d => d.key) : ALL_DOCS;
  const accepted = targeted ? ALL_DOCS.filter(k => !asked.includes(k)) : [];
  const docUrl = k => (a.docs && a.docs[k]) || a[k] || null;

  // A turned-away photo starts empty (a new one is required); with no photo named, the ones on file are shown and may be kept.
  const [photos, setPhotos] = useState(() => Object.fromEntries(asked.map(k => [k, targeted ? null : onFile(docUrl(k))])));
  const licenceAsked = asked.includes('drivingLicensePhoto');
  const [licence, setLicence] = useState(String(a.drivingLicenseNumber || ''));
  const [expiry, setExpiry] = useState(toDmy(a.drivingLicenseExpiry));
  const [showErr, setShowErr] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const lock = useRef(false);

  const reasonOf = k => named.find(d => d.key === k)?.reason || '';
  const missing = asked.filter(k => !photos[k]);
  const stale = targeted ? asked.filter(k => !photos[k] || photos[k].existing) : [];
  const expiryErr = licenceAsked && expiry && dateRules.licenceExpiry(expiry);
  const licenceChanged = licenceAsked && licence.trim() && licence.trim().toUpperCase() !== String(a.drivingLicenseNumber || '').toUpperCase();
  const expiryChanged = licenceAsked && expiry && expiry !== toDmy(a.drivingLicenseExpiry);

  const submit = async () => {
    if (lock.current) return;
    if (missing.length || stale.length || expiryErr) { setShowErr(true); setError(missing.length || stale.length ? 'Add the new photos to continue.' : ''); return; }
    lock.current = true; setBusy(true); setError('');
    try {
      const fd = new FormData();
      fd.append('phone', phone);
      asked.forEach(k => { const p = photos[k]; if (p && !p.existing) fd.append(k, { uri: p.uri, name: p.name || `${k}.jpg`, type: p.type || 'image/jpeg' }); });
      if (licenceChanged) fd.append('drivingLicenseNumber', licence.trim().toUpperCase().replace(/[\s-]/g, ''));
      if (expiryChanged) { const d = parseDmy(expiry); if (d) fd.append('drivingLicenseExpiry', isoDay(d)); }
      await reverifyRider(fd);
      onSubmitted();
    } catch (e) {
      if (e?.code === 'PHONE_NOT_VERIFIED') { onNeedOtp(); return; }
      if (e?.code === 'ALREADY_PENDING') { onSubmitted(); return; }
      setError(errorText(e, 'Could not send your application. Please try again.'));
    } finally {
      lock.current = false; setBusy(false);
    }
  };

  return (
    <AuthScreen
      title=""
      onBack={() => { if (!busy) onBack(); }}
      bottom={<Button title="Send for review again" onPress={submit} loadingTitle="Sending…" loading={busy} />}
    >
      <Heading
        title={targeted ? 'Upload again' : 'Fix and resubmit'}
        subtitle={targeted ? 'Only the documents below were not accepted. Upload a clear new photo of each.' : (reason ? `Our team said: ${reason}` : 'Replace the photos that were not clear, then send again.')}
      />
      <ErrorBanner message={error} />

      {asked.map(k => (
        <View key={k} style={{ marginBottom: space.sm }}>
          {targeted && reasonOf(k) ? (
            <Card flat tone="danger" style={{ marginBottom: space.sm }}>
              <AppText variant="smallStrong" color="danger">{docLabel(k)} was not accepted</AppText>
              <AppText variant="small" style={{ marginTop: space.xxs }}>{reasonOf(k)}</AppText>
            </Card>
          ) : null}
          <PhotoField
            label={DOC_INFO[k][0]} hint={DOC_INFO[k][1]} circle={DOC_INFO[k][2]} disabled={busy}
            value={photos[k]} error={showErr && targeted && (!photos[k] || photos[k].existing) ? 'Add a new photo' : undefined}
            onChange={v => { setPhotos(p => ({ ...p, [k]: v })); setError(''); }}
          />
          {k === 'drivingLicensePhoto' ? (
            <View>
              <Field label="Licence number" value={licence} onChangeText={setLicence} kind="licence" hint="Change it only if it was wrong" />
              <DateField label="Licence expiry date" value={expiry} onChange={setExpiry} minDate={todayUtcDate()} error={showErr ? expiryErr || undefined : undefined} />
            </View>
          ) : null}
        </View>
      ))}

      {accepted.length ? (
        <Card flat style={{ marginTop: space.md, marginBottom: space.lg }}>
          <AppText variant="smallStrong" style={{ marginBottom: space.sm }}>Already accepted</AppText>
          {accepted.map(k => (
            <View key={k} style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: space.xs }}>
              <CircleCheck size={18} color={colors.success} />
              <AppText variant="small" color="textSecondary" style={{ marginLeft: space.sm }}>{docLabel(k)}</AppText>
            </View>
          ))}
        </Card>
      ) : null}

      <Card flat style={{ marginBottom: space.xl, borderRadius: radius.md }}>
        <Line label="Name" value={a.name} />
        <Line label="Mobile" value={`+91 ${phone}`} />
        <Line label="Vehicle" value={[a.vehicleName, a.vehicleNumber].filter(Boolean).join(' ')} />
        <Line label="Aadhaar" value={last4(a.aadharNumber)} />
        {!licenceAsked ? <Line label="Licence" value={last4(a.drivingLicenseNumber)} /> : null}
        <AppText variant="small" color="textMuted" style={{ marginTop: space.sm }}>
          These details stay as they are. To change a name or a document number, contact Aodo support.
        </AppText>
      </Card>
    </AuthScreen>
  );
}
