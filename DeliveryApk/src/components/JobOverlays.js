import React, { useEffect, useRef } from 'react';
import { View } from 'react-native';
import { AlertTriangle, CheckCircle2 } from 'lucide-react-native';
import { navigationRef } from '../navigation/navRef';
import { space, useTheme } from '../theme';
import { rupees } from '../utils/format';
import { useDuty } from '../context/DutyContext';
import { useJobs } from '../context/JobContext';
import AppText from './AppText';
import Badge from './Badge';
import Button from './Button';
import JobOfferSheet from './JobOfferSheet';
import Sheet from './Sheet';

/**
 * The Rides & Parcels layer that sits over the whole app, like DutyOverlays does for food and QC:
 *  - a new ride / parcel request (JobOfferSheet),
 *  - "completed" with the fare,
 *  - "this trip was cancelled" when the customer or support called it off while the driver had it.
 * A trip in progress (just accepted, or found after a restart) opens its screen once.
 */
export default function JobOverlays() {
  const { offers, active, busy, accept, reject, counter, expireOffer, finished, dismissFinished, cancelledNote, dismissCancelled } = useJobs();
  const offer = !active && !finished ? offers[0] : null;

  // A job in hand makes the "called off" note about an earlier job old news, whichever kind either one is (a delivery over a cancelled ride, or the reverse).
  const { active: delivery, dismissCancelled: dismissDeliveryCancelled } = useDuty();
  useEffect(() => { if (delivery?.key) dismissCancelled(); }, [delivery?.key, dismissCancelled]);
  useEffect(() => { if (active?.key) dismissDeliveryCancelled(); }, [active?.key]); // eslint-disable-line react-hooks/exhaustive-deps

  const opened = useRef('');
  useEffect(() => {
    if (!active) { opened.current = ''; return; }
    if (opened.current !== active.key && navigationRef.isReady()) {
      opened.current = active.key;
      navigationRef.navigate('ActiveJob');
    }
  }, [active]);

  return (
    <>
      <JobOfferSheet offer={offer} busy={busy} onAccept={accept} onReject={reject} onCounter={counter} onExpire={expireOffer} />
      <FinishedSheet finished={finished} onClose={dismissFinished} />
      <CancelledSheet note={cancelledNote} onClose={dismissCancelled} />
    </>
  );
}

function FinishedSheet({ finished, onClose }) {
  const { colors } = useTheme();
  if (!finished) return null;
  const j = finished.job;
  const isParcel = j.kind === 'parcel';
  return (
    <Sheet visible onClose={onClose} title={isParcel ? 'Parcel delivered!' : 'Trip completed!'} subtitle={j.code ? `Request ${j.code}` : undefined}>
      <View style={{ alignItems: 'center', paddingVertical: space.lg }}>
        <View style={{ width: 84, height: 84, borderRadius: 42, backgroundColor: colors.successLight, alignItems: 'center', justifyContent: 'center' }}>
          <CheckCircle2 size={44} color={colors.success} />
        </View>
        <AppText variant="display" color="success" style={{ marginTop: space.lg }}>{rupees(j.fare)}</AppText>
        <AppText variant="small" color="textSecondary">trip fare</AppText>
        <View style={{ marginTop: space.sm }}><Badge label={isParcel ? 'Parcel' : j.isOutstation ? 'Outstation' : 'Ride'} tone={j.kind} /></View>
        {j.payment.isCod ? (
          <AppText variant="small" color="textSecondary" style={{ marginTop: space.md, textAlign: 'center' }}>
            Cash collected: {rupees(j.fare)}. The platform commission is taken from your wallet and your earnings are shown in Rides history.
          </AppText>
        ) : (
          <AppText variant="small" color="textSecondary" style={{ marginTop: space.md, textAlign: 'center' }}>Paid online. Your earnings are added to your wallet once the payment is confirmed.</AppText>
        )}
      </View>
      <Button title="Done" onPress={onClose} />
    </Sheet>
  );
}

function CancelledSheet({ note, onClose }) {
  const { colors } = useTheme();
  if (!note) return null;
  return (
    <Sheet visible onClose={onClose} title="Trip cancelled" subtitle={note.code ? `Request ${note.code}` : undefined}>
      <View style={{ alignItems: 'center', paddingVertical: space.lg }}>
        <View style={{ width: 84, height: 84, borderRadius: 42, backgroundColor: colors.warningLight, alignItems: 'center', justifyContent: 'center' }}>
          <AlertTriangle size={40} color={colors.warning} />
        </View>
        <AppText variant="body" color="textSecondary" style={{ textAlign: 'center', marginTop: space.lg }}>
          This {note.kind === 'parcel' ? 'parcel delivery' : 'ride'} was called off by the customer or support. You are free to take new requests.
        </AppText>
      </View>
      <Button title="OK" onPress={onClose} />
    </Sheet>
  );
}
