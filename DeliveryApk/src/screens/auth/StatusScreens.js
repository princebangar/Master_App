import React, { useRef, useState } from 'react';
import { View } from 'react-native';
import { CircleCheck, CircleX, Hourglass } from 'lucide-react-native';
import { requestOtp } from '../../api/auth';
import { entryVertical } from '../../utils/features';
import { radius, space, useTheme } from '../../theme';
import AppText from '../../components/AppText';
import Badge from '../../components/Badge';
import Button from '../../components/Button';
import Card from '../../components/Card';
import { useAppConfig } from '../../context/AppConfigContext';
import { AuthScreen, ErrorBanner } from './authKit';
import { errorText } from '../../utils/errorText';
import { docLabel } from './ReverifyScreen';

function Step({ n, text }) {
  const { colors } = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-start', marginBottom: space.md }}>
      <View style={{ width: 24, height: 24, borderRadius: radius.pill, backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center', marginRight: space.md }}>
        <AppText variant="caption" color="primary">{n}</AppText>
      </View>
      <AppText variant="small" color="textSecondary" style={{ flex: 1 }}>{text}</AppText>
    </View>
  );
}

/** Asks for a fresh login code and opens the OTP step (the way to re-check an application: sign-in answers with its state). */
function useCheckStatus(phone, onCheck, sendCode) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const lock = useRef(false);
  const run = async () => {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError('');
    try { await (sendCode ? sendCode() : requestOtp(phone, entryVertical())); onCheck(); } catch (e) { setError(errorText(e, 'Could not send a code. Please try again.')); } finally { lock.current = false; setBusy(false); }
  };
  return { busy, error, run };
}

/**
 * Application waiting for the admin: the partner is NOT signed in. `justSubmitted` words it for right after sign-up. A taxi /
 * parcel application passes `taxi` and its own `sendCode` (the default asks for the delivery login code).
 */
export function UnderReviewScreen({ phone, justSubmitted, deliveryType, taxiServices = [], taxi = false, sendCode, onCheck, onLeave }) {
  const { busy, error, run } = useCheckStatus(phone, onCheck, sendCode);
  const { verifyImageUrl, welcomeImageUrl } = useAppConfig();
  return (
    <AuthScreen
      hero={{
        imageUrl: verifyImageUrl || welcomeImageUrl,
        icon: justSubmitted ? CircleCheck : Hourglass,
        title: 'Your account is under review',
        subtitle: justSubmitted ? 'Application submitted. You can log in once our team approves your account.' : 'You cannot log in yet. Please wait until our team approves your account.',
        compact: true,
      }}
      bottom={(
        <View>
          <Button title="Check status" onPress={run} loadingTitle="Checking…" loading={busy} />
          <Button title="Use a different number" variant="ghost" onPress={onLeave} disabled={busy} />
        </View>
      )}
    >
      <ErrorBanner message={error} />
      <Card flat>
        <AppText variant="smallStrong" style={{ marginBottom: space.sm }}>
          {taxi ? 'Reviewed for Rides and Parcel' : deliveryType === 'food' ? 'Reviewed for Food' : deliveryType === 'qc' ? 'Reviewed for Quick Commerce' : deliveryType === 'both' ? 'Reviewed for both businesses' : 'Reviewed by each business you applied to'}
        </AppText>
        {deliveryType ? (
          <View style={{ flexDirection: 'row', marginBottom: space.md }}>
            {deliveryType !== 'qc' ? <Badge label="Food" tone="food" style={{ marginRight: space.sm }} /> : null}
            {deliveryType !== 'food' ? <Badge label="Quick Commerce" tone="qc" style={{ marginRight: space.sm }} /> : null}
            {taxiServices.includes('rides') ? <Badge label="Rides" tone="taxi" style={{ marginRight: space.sm }} /> : null}
            {taxiServices.includes('parcel') ? <Badge label="Parcel" tone="parcel" /> : null}
          </View>
        ) : null}
        <AppText variant="small" color="textSecondary">
          {taxi ? 'Our team checks your vehicle and documents before you can take trips.' : 'Each business approves on its own, so one may be approved before the other.'}
        </AppText>
      </Card>
      <AppText variant="h3" style={{ marginTop: space.xl, marginBottom: space.md }}>What happens next</AppText>
      <Step n="1" text="We verify your documents and vehicle details." />
      <Step n="2" text="Once approved, sign in with this number and the code we send." />
      <Step n="3" text="Go online and start taking orders." />
      <AppText variant="small" color="textMuted" style={{ marginTop: space.md }}>
        Taking longer than expected? Contact Aodo support and mention +91 {phone || 'your number'}.
      </AppText>
    </AuthScreen>
  );
}

/** The admin turned the application away. Shows the reason and offers to fix and resubmit. */
export function RejectedScreen({ reason, applicant, onFix, onLeave }) {
  const docs = Array.isArray(applicant?.rejectedDocs) ? applicant.rejectedDocs.filter(d => d?.key) : [];
  const { verifyImageUrl, welcomeImageUrl } = useAppConfig();
  return (
    <AuthScreen
      hero={{ imageUrl: verifyImageUrl || welcomeImageUrl, icon: CircleX, title: 'Application not approved', subtitle: 'You can correct the problem and send it again for review.', compact: true }}
      bottom={(
        <View>
          <Button title="Fix and resubmit" onPress={onFix} />
          <Button title="Use a different number" variant="ghost" onPress={onLeave} />
        </View>
      )}
    >
      {docs.length ? (
        <Card flat tone="danger">
          <AppText variant="smallStrong" color="danger" style={{ marginBottom: space.sm }}>Please upload these again</AppText>
          {docs.map(d => (
            <View key={d.key} style={{ marginBottom: space.sm }}>
              <AppText variant="smallStrong">{docLabel(d.key)}</AppText>
              <AppText variant="small" color="textSecondary">{d.reason || 'Not clear enough'}</AppText>
            </View>
          ))}
          <AppText variant="small" color="textMuted">Your other documents were accepted and stay as they are.</AppText>
        </Card>
      ) : (
        <Card flat tone="danger">
          <AppText variant="smallStrong" color="danger" style={{ marginBottom: space.xs }}>Reason from our team</AppText>
          <AppText variant="body">{reason ? String(reason) : 'No reason was given. Please check your photos and details, then resubmit.'}</AppText>
        </Card>
      )}
    </AuthScreen>
  );
}
