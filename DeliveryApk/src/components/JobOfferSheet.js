import React, { useEffect, useState } from 'react';
import { View } from 'react-native';
import { Banknote, CreditCard, MapPin, Navigation, Package, Timer, User } from 'lucide-react-native';
import { radius, space, useTheme, verticalColor } from '../theme';
import { kmLabel } from '../utils/geo';
import { rupees, durationLabel, dateTimeLabel } from '../utils/format';
import AppText from './AppText';
import Badge from './Badge';
import Button from './Button';
import Sheet from './Sheet';

const OFFER_SECONDS_FALLBACK = 15;

const secondsLeft = offer => (offer.expiresAt ? Math.max(0, Math.ceil((offer.expiresAt - Date.now()) / 1000)) : OFFER_SECONDS_FALLBACK);

/**
 * "New ride / parcel request" for a driver. Shows what they need to decide: the fare, where from and to, how far the pickup is, what the
 * parcel is and who pays. The countdown mirrors the server's offer window; at zero the offer is dropped (`onExpire`).
 */
export default function JobOfferSheet({ offer, busy, onAccept, onReject, onCounter, onExpire }) {
  const { colors } = useTheme();
  const [left, setLeft] = useState(() => (offer ? secondsLeft(offer) : 0));
  useEffect(() => {
    if (!offer) return undefined;
    setLeft(secondsLeft(offer));
    const t = setInterval(() => setLeft(secondsLeft(offer)), 1000);
    return () => clearInterval(t);
  }, [offer]);
  useEffect(() => { if (offer && left <= 0) onExpire?.(offer); }, [left, offer, onExpire]);
  if (!offer) return null;

  const isParcel = offer.kind === 'parcel';
  const vc = verticalColor(colors, offer.kind);
  const urgent = left <= 5;
  const PayIcon = offer.payment.isCod ? Banknote : CreditCard;
  const p = offer.parcel;

  return (
    <Sheet visible locked title={isParcel ? 'New parcel request' : offer.isOutstation ? 'New outstation trip' : 'New ride request'} subtitle={offer.code ? `Request ${offer.code}` : undefined}
      footer={(
        <View>
          <Button title="Accept" loadingTitle="Accepting…" loading={busy === 'accept'} disabled={Boolean(busy) || left <= 0} onPress={() => onAccept(offer)} />
          {offer.counterChoices?.length && onCounter ? (
            <View style={{ marginTop: space.sm }}>
              <AppText variant="smallStrong" color="textSecondary" style={{ marginBottom: space.xs }}>Or ask for a higher price</AppText>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
                {offer.counterChoices.map(amt => (
                  <Button key={amt} title={rupees(amt)} variant="outline" size="sm" full={false} loading={busy === 'counter'} disabled={Boolean(busy) || left <= 0} onPress={() => onCounter(offer, amt)} />
                ))}
              </View>
            </View>
          ) : null}
          <Button title="Reject" variant="outline" disabled={Boolean(busy)} onPress={() => onReject(offer)} style={{ marginTop: space.sm }} />
        </View>
      )}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: space.sm }}>
        <Badge label={isParcel ? 'Parcel' : offer.isOutstation ? 'Outstation' : 'Ride'} tone={offer.kind} icon={isParcel ? Package : User} />
        <View accessibilityLabel={`${left} seconds left to respond`} style={{ flexDirection: 'row', alignItems: 'center', backgroundColor: urgent ? colors.dangerLight : colors.borderLight, borderRadius: radius.pill, paddingHorizontal: space.md, paddingVertical: space.xs }}>
          <Timer size={14} color={urgent ? colors.danger : colors.textSecondary} />
          <AppText variant="smallStrong" color={urgent ? 'danger' : 'textSecondary'} style={{ marginLeft: space.xs, minWidth: 28, textAlign: 'right' }}>{left}s</AppText>
        </View>
      </View>

      <View style={{ alignItems: 'center', marginVertical: space.lg }}>
        <AppText variant="display" style={{ color: vc.fg }}>{rupees(offer.fare)}</AppText>
        <AppText variant="small" color="textSecondary">trip fare</AppText>
        <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: space.sm }}>
          <PayIcon size={14} color={colors.textSecondary} />
          <AppText variant="smallStrong" color="textSecondary" style={{ marginLeft: space.xs }}>
            {isParcel && p?.payer === 'receiver' ? 'Receiver pays cash on delivery' : offer.payment.isCod ? 'Collect cash' : 'Paid online'}
          </AppText>
        </View>
      </View>

      {offer.scheduledFor ? (
        <View style={{ marginBottom: space.md, backgroundColor: vc.bg, borderRadius: radius.md, padding: space.md }}>
          <AppText variant="smallStrong" style={{ color: vc.fg }}>{`Booked for later: pickup at ${dateTimeLabel(new Date(offer.scheduledFor))}`}</AppText>
        </View>
      ) : null}
      <Place icon={Navigation} color={colors.success} label={`Pickup · ${kmLabel(offer.km.toPickup)} away`} address={offer.pickup.address} />
      <Place icon={MapPin} color={colors.danger} label={`Drop · ${kmLabel(offer.km.trip)} trip${offer.minutes ? `, about ${durationLabel(offer.minutes)}` : ''}${(offer.stops || []).length ? ` · via ${offer.stops.length} stop${offer.stops.length > 1 ? 's' : ''}` : ''}`} address={offer.drop.address} />

      {offer.isOutstation && offer.outstation ? (
        <View style={{ marginTop: space.md, backgroundColor: vc.bg, borderRadius: radius.md, padding: space.md }}>
          <AppText variant="smallStrong" style={{ color: vc.fg }}>
            {offer.outstation.tripType === 'round_trip' ? `Round trip · ${offer.outstation.days} ${offer.outstation.days === 1 ? 'day' : 'days'} away` : 'One way'}
            {` · ${offer.outstation.passengers} ${offer.outstation.passengers === 1 ? 'passenger' : 'passengers'}`}
          </AppText>
          {offer.outstation.returnAt ? (
            <AppText variant="small" style={{ color: vc.fg, marginTop: space.xs }}>
              {`Comes back ${new Date(offer.outstation.returnAt).toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true })}`}
            </AppText>
          ) : null}
          <AppText variant="small" style={{ color: vc.fg, marginTop: space.xs }}>Plan to be away from home for the whole trip.</AppText>
        </View>
      ) : null}

      {isParcel && p ? (
        <View style={{ marginTop: space.md, backgroundColor: vc.bg, borderRadius: radius.md, padding: space.md }}>
          <AppText variant="smallStrong" style={{ color: vc.fg }}>{[p.category, p.weight].filter(Boolean).join(' · ') || 'Parcel'}</AppText>
        </View>
      ) : null}
    </Sheet>
  );
}

function Place({ icon: Icon, color, label, address }) {
  return (
    <View style={{ flexDirection: 'row', marginTop: space.md }}>
      <View style={{ marginTop: 2 }}><Icon size={18} color={color} /></View>
      <View style={{ flex: 1, marginLeft: space.md }}>
        <AppText variant="smallStrong" color="textSecondary">{label}</AppText>
        <AppText variant="bodyStrong" numberOfLines={2}>{address}</AppText>
      </View>
    </View>
  );
}
