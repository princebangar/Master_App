import React, { useState } from 'react';
import { View } from 'react-native';
import { Camera } from 'lucide-react-native';
import { space } from '../../theme';
import { VERTICAL_KEYS } from '../../config';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import { updateProfile } from '../../api/rider';
import AppText from '../../components/AppText';
import Badge from '../../components/Badge';
import Button from '../../components/Button';
import Card from '../../components/Card';
import Screen from '../../components/Screen';
import { DocThumb, Note, PhotoSheet, SectionTitle, buildForm, eachVertical, linkReason, pickImage, reportResults, useBusy, verticalLabel } from './profileKit';

/**
 * PATCH /delivery/profile (multipart) on every business: aadharPhoto | drivingLicensePhoto | rcPhoto | vehicleFrontPhoto | vehicleBackPhoto | panPhoto
 * (one file). `get(profile)` gives { number, document, note? } for each; PAN is no longer asked at sign-up, so it only appears for a rider
 * who already has one on file.
 */
const maskTail = n => (n.length > 4 ? `${'•'.repeat(n.length - 4)}${n.slice(-4)}` : n);
const dmy = v => { const d = v ? new Date(v) : null; return d && !Number.isNaN(d.getTime()) ? `${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${d.getUTCFullYear()}` : ''; };
const DOCS = [
  { key: 'aadhar', field: 'aadharPhoto', title: 'Aadhaar card', mask: n => (n.length > 4 ? `•••• •••• ${n.slice(-4)}` : n), get: p => p.documents?.aadhar || {} },
  { key: 'drivingLicense', field: 'drivingLicensePhoto', title: 'Driving licence', mask: maskTail, get: p => ({ ...(p.documents?.drivingLicense || {}), note: p.licenceExpiry ? `Valid until ${dmy(p.licenceExpiry)}` : '' }) },
  { key: 'rc', field: 'rcPhoto', title: 'Vehicle RC', mask: n => n, get: p => ({ number: p.vehicle?.number || '', document: p.vehicleExtra?.rc }) },
  { key: 'front', field: 'vehicleFrontPhoto', title: 'Vehicle front photo', mask: n => n, get: p => ({ document: p.vehicleExtra?.frontPhoto }) },
  { key: 'back', field: 'vehicleBackPhoto', title: 'Vehicle back photo', mask: n => n, get: p => ({ document: p.vehicleExtra?.backPhoto }) },
  { key: 'pan', field: 'panPhoto', title: 'PAN card', mask: maskTail, get: p => p.documents?.pan || {}, onlyIfOnFile: true },
];

export default function DocumentsScreen({ navigation }) {
  const { toast } = useToast();
  const { profile, profiles, verticals, linkNote, reloadProfiles, features } = useAuth();
  const [target, setTarget] = useState(null); // the DOCS entry whose photo is being replaced
  const [busyField, setBusyField] = useState('');
  const [busy, run] = useBusy();

  const choose = async source => {
    const doc = target; setTarget(null);
    if (!doc) return;
    const img = await pickImage(source, m => toast({ type: 'error', title: 'Photo', message: m }));
    if (!img) return;
    run(async () => {
      setBusyField(doc.field);
      try {
        const rs = await eachVertical(verticals, v => updateProfile(v, buildForm({}, { [doc.field]: img })));
        if (reportResults(toast, rs, `${doc.title} photo updated`)) await reloadProfiles();
      } finally { setBusyField(''); }
    });
  };

  return (
    <Screen title="Documents" onBack={() => navigation.goBack()}>
      <SectionTitle style={{ marginTop: 0 }}>Verification</SectionTitle>
      <Card>
        {VERTICAL_KEYS.filter(v => features[v] !== false).map((v, i) => {
          const p = profiles[v];
          const r = p ? null : linkReason(v, linkNote?.[v]);
          return (
            <View key={v} style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: space.sm }}>
              <AppText variant="bodyStrong">{verticalLabel(v)}</AppText>
              {p ? <Badge label={p.status === 'approved' ? 'Approved' : p.status || 'Pending'} tone={p.status === 'approved' ? 'success' : 'warning'} /> : <Badge label={r.chip.replace(`${verticalLabel(v)} `, '')} tone={r.tone} />}
            </View>
          );
        })}
        {profile?.rejectionReason ? <Note tone="danger" title="Reason given by the admin" style={{ marginTop: space.sm, marginBottom: 0 }}>{profile.rejectionReason}</Note> : null}
      </Card>

      <Note style={{ marginTop: space.lg }}>
        The numbers below were verified by our team, so they cannot be changed here. If one is wrong, contact support. You can replace the photo of a document, for example when it is blurry.
      </Note>

      {DOCS.map(d => {
        const info = d.get(profile || {});
        const number = String(info.number || '');
        if (d.onlyIfOnFile && !number && !info.document) return null;
        const turnedAway = (profile?.rejectedDocs || []).find(r => r.key === d.field);
        return (
          <Card key={d.key} style={{ marginBottom: space.md }}>
            <View style={{ flexDirection: 'row', alignItems: 'center' }}>
              <DocThumb uri={info.document} size={64} />
              <View style={{ flex: 1, marginLeft: space.md }}>
                <AppText variant="bodyStrong">{d.title}</AppText>
                {d.key === 'front' || d.key === 'back' ? null : <AppText variant="small" color="textSecondary">{number ? d.mask(number) : 'Number not on file'}</AppText>}
                {info.note ? <AppText variant="small" color="textSecondary">{info.note}</AppText> : null}
                <AppText variant="small" color={turnedAway ? 'danger' : info.document ? 'success' : 'warning'}>{turnedAway ? `Not accepted: ${turnedAway.reason || 'send a clearer photo'}` : info.document ? 'Photo uploaded' : 'No photo on file'}</AppText>
              </View>
            </View>
            <Button
              title={info.document ? 'Replace photo' : 'Add photo'} icon={Camera} variant="outline" size="md"
              loadingTitle="Uploading…" loading={busyField === d.field} disabled={busy && busyField !== d.field}
              onPress={() => setTarget(d)} style={{ marginTop: space.md }}
            />
          </Card>
        );
      })}

      {verticals.length > 1 ? <Note>A new photo is sent to both your Food and Quick Commerce accounts.</Note> : null}
      <PhotoSheet visible={Boolean(target)} onClose={() => setTarget(null)} onPick={choose} title={target ? `${target.title} photo` : ''} />
    </Screen>
  );
}
