import React, { useRef, useState } from 'react';
import { View, Text, ScrollView, StyleSheet } from 'react-native';
import { CommonActions, useNavigation, useRoute } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CalendarClock, MapPin, Pencil, Wallet, Wrench } from 'lucide-react-native';
import { radius, useTheme, useThemedStyles } from '../theme';
import { ScreenHeader } from '../components/Common';
import Press from '../components/Pressable';
import NetImage from '../components/NetImage';
import { Btn, ErrorState } from '../components/Kit';
import { dropCache } from '../hooks/useAsync';
import { placeBooking } from '../api/services';
import { newIdempotencyKey } from '../api/client';
import { windowLabel } from '../utils/schedule';
import { formatMoney } from '../utils/money';
import { durationLabel } from '../utils/duration';

/**
 * Review a home-service booking before it is placed: the service, units, address, arrival window, payment and total, exactly as they
 * will be sent. "Edit" goes back to the booking form; "Confirm booking" places it and opens its status screen (the form and this
 * review leave the back stack, so Back from the status does not book again).
 *
 * Params (from ServiceBooking): { service: { id, name, categoryName, image, price, durationMinutes }, qty, address: { label, text, lat, lng }, slot: { start, end } | null }
 * `key` is made once per visit: a retry of the same tap (a slow network, a double tap) is ONE booking.
 */
export default function ServiceBookingReviewScreen() {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const nav = useNavigation();
  const insets = useSafeAreaInsets();
  const { params } = useRoute();
  const { service, qty = 1, address, slot = null } = params || {};
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [slotGone, setSlotGone] = useState(false);
  const key = useRef(newIdempotencyKey());
  const brand = colors.verticals.services;

  if (!service || !address) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg }}>
        <ScreenHeader title="Review booking" />
        <ErrorState title="Nothing to review" body="Go back and choose the service again." actionLabel="Go back" onAction={() => nav.goBack()} />
      </View>
    );
  }

  const total = service.price * qty;

  const confirm = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const b = await placeBooking({
        serviceId: service.id, quantity: qty,
        address: { text: address.text, lat: address.lat, lng: address.lng },
        scheduledFor: slot ? slot.start : undefined,
      }, key.current);
      dropCache('services:bookings:');
      // the status screen takes the place of the form and this review
      nav.dispatch(state => {
        const routes = state.routes.slice(0, -1).filter(r => r.name !== 'ServiceBooking');
        return CommonActions.reset({ ...state, routes: [...routes, { key: `ServiceBookingStatus-${b.id}`, name: 'ServiceBookingStatus', params: { id: b.id } }], index: routes.length });
      });
    } catch (e) {
      setError(e?.message || 'Could not place the booking. Please try again.');
      if (e?.status && e.status < 500) key.current = newIdempotencyKey(); // a refused booking is not retried as the same one
      if (slot && ['TOO_SOON', 'TOO_FAR'].includes(e?.code)) setSlotGone(true);
      setBusy(false);
    }
  };

  // back to the form; a window that has passed is cleared there and fresh ones are loaded
  const edit = () => (slotGone ? nav.navigate({ name: 'ServiceBooking', params: { slotExpired: Date.now() }, merge: true }) : nav.goBack());

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <ScreenHeader title="Review booking" />
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ padding: 16, paddingBottom: 120 + insets.bottom }}>
        <Text style={s.lead}>Check the details before you confirm.</Text>

        <View style={s.card}>
          <View style={s.svcRow}>
            {service.image ? <NetImage uri={service.image} style={s.pic} /> : <View style={[s.pic, s.picEmpty]}><Wrench size={22} color={brand.ink} /></View>}
            <View style={{ flex: 1, marginLeft: 12 }}>
              <Text style={s.cardName}>{service.name}</Text>
              <Text style={s.muted}>{[service.categoryName, durationLabel(service.durationMinutes * qty)].filter(Boolean).join(' · ')}</Text>
            </View>
          </View>
          <View style={s.divider} />
          <Line label={`₹${formatMoney(service.price)} x ${qty}`} value={`₹${formatMoney(total)}`} s={s} />
        </View>

        <Section title="Address" Icon={MapPin} onEdit={busy ? undefined : edit} s={s} colors={colors} ink={brand.ink}>
          <Text style={s.rowTitle}>{address.label || 'Your address'}</Text>
          <Text style={s.muted}>{address.text}</Text>
        </Section>

        <Section title="When" Icon={CalendarClock} onEdit={busy ? undefined : edit} s={s} colors={colors} ink={brand.ink}>
          <Text style={s.rowTitle}>{slot ? windowLabel(slot.start, slot.end) : 'Now'}</Text>
          <Text style={s.muted}>{slot ? 'The professional will arrive within this time.' : 'We will find the nearest available professional right away.'}</Text>
          {slotGone ? <Text style={[s.err, { marginTop: 6 }]}>This time is no longer open. Tap Edit and pick another.</Text> : null}
        </Section>

        <Section title="Payment" Icon={Wallet} s={s} colors={colors} ink={brand.ink}>
          <Text style={s.rowTitle}>Pay after the service</Text>
          <Text style={s.muted}>Give the amount to the professional when the work is done.</Text>
        </Section>

        <View style={[s.card, { marginTop: 16 }]}>
          <Line label="Item total" value={`₹${formatMoney(total)}`} s={s} />
          <View style={s.divider} />
          <Line label="To pay" value={`₹${formatMoney(total)}`} s={s} strong />
          <Text style={[s.muted, { marginTop: 6 }]}>Extra work, if any, is added only after you approve it.</Text>
        </View>

        {error ? <Text style={[s.err, { marginTop: 14 }]} accessibilityLiveRegion="polite">{error}</Text> : null}
      </ScrollView>

      <View style={[s.bar, { paddingBottom: 12 + insets.bottom }]}>
        <View>
          <Text style={s.muted}>Total</Text>
          <Text style={s.total}>₹{formatMoney(total)}</Text>
        </View>
        <Btn title="Confirm booking" onPress={confirm} loading={busy} disabled={busy || slotGone} style={{ flex: 1, marginLeft: 20 }} />
      </View>
    </View>
  );
}

function Section({ title, Icon, onEdit, children, s, colors, ink }) {
  return (
    <View style={[s.card, { marginTop: 16 }]}>
      <View style={s.secHead}>
        <Icon size={18} color={ink} />
        <Text style={s.secTitle}>{title}</Text>
        {onEdit ? (
          <Press onPress={onEdit} accessibilityRole="button" accessibilityLabel={`Edit ${title.toLowerCase()}`} style={s.editBtn}>
            <Pencil size={14} color={colors.text} />
            <Text style={s.editText}>Edit</Text>
          </Press>
        ) : null}
      </View>
      <View style={{ marginTop: 8 }}>{children}</View>
    </View>
  );
}

function Line({ label, value, s, strong }) {
  return (
    <View style={s.line}>
      <Text style={strong ? s.lineStrong : s.lineText}>{label}</Text>
      <Text style={strong ? s.lineStrong : s.lineText}>{value}</Text>
    </View>
  );
}

const makeStyles = colors => StyleSheet.create({
  lead: { fontSize: 14, color: colors.textSecondary, marginBottom: 12, lineHeight: 20 },
  card: { backgroundColor: colors.cardBg, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, padding: 16 },
  svcRow: { flexDirection: 'row', alignItems: 'center' },
  pic: { width: 56, height: 56, borderRadius: radius.sm },
  picEmpty: { backgroundColor: colors.bg, alignItems: 'center', justifyContent: 'center' },
  cardName: { fontSize: 17, fontWeight: '700', color: colors.text },
  muted: { fontSize: 13, color: colors.textSecondary, marginTop: 2, lineHeight: 19 },
  divider: { height: 1, backgroundColor: colors.border, marginVertical: 12 },
  line: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  lineText: { fontSize: 14, color: colors.text },
  lineStrong: { fontSize: 16, fontWeight: '700', color: colors.text },
  secHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  secTitle: { flex: 1, fontSize: 15, fontWeight: '700', color: colors.text },
  editBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 44, paddingHorizontal: 12, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.border },
  editText: { fontSize: 13, fontWeight: '600', color: colors.text },
  rowTitle: { fontSize: 14, fontWeight: '600', color: colors.text },
  err: { fontSize: 13, color: colors.danger, lineHeight: 19 },
  bar: { position: 'absolute', left: 0, right: 0, bottom: 0, flexDirection: 'row', alignItems: 'center', paddingTop: 12, paddingHorizontal: 16, backgroundColor: colors.cardBg, borderTopWidth: 1, borderTopColor: colors.border },
  total: { fontSize: 20, fontWeight: '700', color: colors.text },
});
