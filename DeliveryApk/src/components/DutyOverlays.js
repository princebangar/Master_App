import React, { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import { AlertTriangle, CheckCircle2, Star } from 'lucide-react-native';
import { radius, space, useTheme } from '../theme';
import { useDuty } from '../context/DutyContext';
import { useJobs } from '../context/JobContext';
import { useToast } from '../context/ToastContext';
import { rateCustomer } from '../api/rider';
import { rupees } from '../utils/format';
import { navigationRef } from '../navigation/navRef';
import OfferSheet from './OfferSheet';
import Sheet from './Sheet';
import AppText from './AppText';
import Button from './Button';
import Pressable from './Pressable';
import Badge from './Badge';
import AlertPermissionSheet from './AlertPermissions';

/**
 * Things that must appear on top of whatever screen the rider is on:
 *  - a new delivery request (OfferSheet),
 *  - "delivered" with the earning and an optional rating of the customer,
 *  - "this delivery was cancelled" when the restaurant/store/admin called it off while the rider carried it.
 */
export default function DutyOverlays() {
  const { offers, active, busy, accept, reject, expireOffer, finished, dismissFinished, cancelledNote, dismissCancelled } = useDuty();
  const { active: trip } = useJobs();
  // No food / QC request over a ride or parcel in hand. A request is shown even while the "Delivered!" sheet is open (its 60 s clock keeps
  // running; hidden behind the sheet it was missed). Both are Modals and the one mounted LAST sits on top, so the request is rendered last.
  const offer = !active && !trip ? offers[0] : null;

  // A delivery in progress (just accepted, or found after a restart) opens its screen once.
  const opened = useRef('');
  useEffect(() => {
    if (!active) { opened.current = ''; return; }
    if (opened.current !== active.key && navigationRef.isReady()) {
      opened.current = active.key;
      navigationRef.navigate('ActiveDelivery');
    }
  }, [active]);

  return (
    <>
      <FinishedSheet finished={finished} onClose={dismissFinished} />
      <CancelledSheet note={cancelledNote} onClose={dismissCancelled} />
      <AlertPermissionSheet />
      <OfferSheet offer={offer} busy={busy} onAccept={o => accept(o)} onReject={o => reject(o)} onExpire={expireOffer} onIgnore={expireOffer} extraCount={Math.max(0, offers.length - 1)} />
    </>
  );
}

function FinishedSheet({ finished, onClose }) {
  const { colors } = useTheme();
  const { toast } = useToast();
  const [stars, setStars] = useState(0);
  const [sending, setSending] = useState(false);
  useEffect(() => { setStars(0); setSending(false); }, [finished?.order?.key]);
  if (!finished) return null;
  const o = finished.order;

  const done = async () => {
    if (sending) return;
    if (stars > 0) {
      setSending(true);
      try { await rateCustomer(o.vertical, o.id, { rating: stars }); } catch (e) { if (e.code !== 'ALREADY_RATED') toast({ type: 'warning', title: 'Rating not saved', error: e }); }
      setSending(false);
    }
    onClose();
  };

  return (
    <Sheet visible onClose={done} locked={sending} title="Delivered!" subtitle={`Order ${o.displayId}`}>
      <View style={{ alignItems: 'center', paddingVertical: space.lg }}>
        <View style={{ width: 84, height: 84, borderRadius: 42, backgroundColor: colors.successLight, alignItems: 'center', justifyContent: 'center' }}>
          <CheckCircle2 size={44} color={colors.success} />
        </View>
        <AppText variant="display" color="success" style={{ marginTop: space.lg }}>{rupees(finished.earning)}</AppText>
        <AppText variant="small" color="textSecondary">earned from this delivery</AppText>
        <View style={{ marginTop: space.sm }}><Badge label={o.vertical === 'qc' ? 'Quick Commerce' : 'Food'} tone={o.vertical} /></View>
        {o.payment?.isCod ? <AppText variant="small" color="textSecondary" style={{ marginTop: space.md, textAlign: 'center' }}>Cash collected: {rupees(o.total)}. It is added to your cash in hand until you hand it in.</AppText> : null}

        <AppText variant="smallStrong" color="textSecondary" style={{ marginTop: space.xl }}>How was the customer?</AppText>
        <View style={{ flexDirection: 'row', marginTop: space.sm }}>
          {[1, 2, 3, 4, 5].map(n => (
            <Pressable key={n} accessibilityLabel={`${n} star${n > 1 ? 's' : ''}`} onPress={() => setStars(n === stars ? 0 : n)} style={{ padding: space.xs }}>
              <Star size={34} color={n <= stars ? colors.warning : colors.border} fill={n <= stars ? colors.warning : 'transparent'} />
            </Pressable>
          ))}
        </View>
      </View>
      <Button title="Done" loadingTitle="Saving…" loading={sending} onPress={done} />
    </Sheet>
  );
}

function CancelledSheet({ note, onClose }) {
  const { colors } = useTheme();
  if (!note) return null;
  return (
    <Sheet visible onClose={onClose} title="Delivery cancelled" subtitle={`Order ${note.displayId}`}>
      <View style={{ alignItems: 'center', paddingVertical: space.lg }}>
        <View style={{ width: 84, height: 84, borderRadius: 42, backgroundColor: colors.warningLight, alignItems: 'center', justifyContent: 'center' }}>
          <AlertTriangle size={40} color={colors.warning} />
        </View>
        <AppText variant="body" color="textSecondary" style={{ textAlign: 'center', marginTop: space.lg }}>
          This order was called off by {note.vertical === 'qc' ? 'the store or support' : 'the restaurant or support'} (or the customer). You are free to take new requests. If you already collected the order, contact support.
        </AppText>
      </View>
      <Button title="OK" onPress={onClose} />
    </Sheet>
  );
}
