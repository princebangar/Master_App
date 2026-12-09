import React, { useEffect, useState } from 'react';
import { View, Text, ScrollView, StyleSheet } from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CalendarClock, ChevronRight, MapPin, Wallet, Zap } from 'lucide-react-native';
import { radius, useTheme, useThemedStyles } from '../theme';
import { ScreenHeader } from '../components/Common';
import Press from '../components/Pressable';
import { Btn, ErrorState, Skeleton } from '../components/Kit';
import { useAsync } from '../hooks/useAsync';
import { useDeliveryPoint } from '../hooks/useDeliveryPoint';
import { useAddresses, formatAddress } from '../navigation/AddressContext';
import { getBookingSlots, getService } from '../api/services';
import { windowLabel } from '../utils/schedule';
import { formatMoney } from '../utils/money';
import { durationLabel } from '../utils/duration';

/**
 * Book a home service: where, when (now, or a day and an arrival window such as "1:00 pm - 3:00 pm"), then on to the review screen
 * (ServiceBookingReview), which shows every detail and places the booking. The server decides everything
 * that matters (is it offered here, the price, the time rules); this screen only collects the choices and shows its answer.
 * The days and windows come from the server (the admin sets how many days and which windows).
 * Payment is "pay the professional after the service" for now.
 */
export default function ServiceBookingScreen() {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const nav = useNavigation();
  const insets = useSafeAreaInsets();
  const { params } = useRoute();
  const { selected } = useAddresses();
  const where = useDeliveryPoint(true);
  const sv = useAsync(`services:one:${params?.id}:book`, () => getService(params.id, where.point || undefined), { enabled: !!params?.id });
  const qty = Math.max(1, Number(params?.qty) || 1);
  const [mode, setMode] = useState('now'); // 'now' | 'later'
  const [day, setDay] = useState(''); // 'YYYY-MM-DD' of the chosen day chip ('' = the first one)
  const [slot, setSlot] = useState(null); // { start, end, label } of the chosen window
  const brand = colors.verticals.services;

  const sl = useAsync('services:booking-slots', getBookingSlots, { enabled: mode === 'later' });
  const days = sl.data?.days || [];
  const current = days.find(d => d.date === day) || days[0] || null;
  const slots = current?.windows || [];
  const service = sv.data?.service;
  const addressText = selected ? formatAddress(selected) : '';
  const hasPlace = !!selected && !!where.point;
  const needsTime = mode === 'later' && !slot;
  const canReview = !!service && sv.data?.serviceable !== false && hasPlace && !needsTime;

  // the review screen found the chosen window closed: clear it and load fresh ones
  const expired = params?.slotExpired;
  useEffect(() => {
    if (!expired) return;
    setSlot(null);
    sl.reload();
  }, [expired]); // eslint-disable-line react-hooks/exhaustive-deps

  const review = () => {
    if (!canReview) return;
    nav.navigate('ServiceBookingReview', {
      service: { id: service.id, name: service.name, categoryName: service.categoryName || '', image: service.image || '', price: service.price, durationMinutes: service.durationMinutes },
      qty,
      address: { label: selected.label || '', text: addressText, lat: where.point.lat, lng: where.point.lng },
      slot: mode === 'later' ? { start: slot.start, end: slot.end } : null,
    });
  };

  let body;
  if (sv.loading && !sv.data) {
    body = <View style={{ padding: 16 }}><Skeleton height={90} /><Skeleton height={90} style={{ marginTop: 12 }} /><Skeleton height={120} style={{ marginTop: 12 }} /></View>;
  } else if (!service) {
    body = <ErrorState title="Could not open this service" body={sv.error || 'Please try again.'} onAction={sv.reload} />;
  } else {
    body = (
      <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 16, paddingBottom: 120 + insets.bottom }}>
        <View style={s.card}>
          <Text style={s.cardName}>{service.name}{qty > 1 ? ` x${qty}` : ''}</Text>
          <Text style={s.muted}>{service.categoryName} · {durationLabel(service.durationMinutes * qty)}</Text>
        </View>

        <Text style={s.h}>Where</Text>
        <Press feel onPress={() => nav.navigate(selected ? 'Addresses' : 'AddAddress')} accessibilityRole="button" accessibilityLabel={selected ? 'Change address' : 'Add an address'} style={s.row}>
          <MapPin size={20} color={brand.ink} />
          <View style={{ flex: 1, marginLeft: 12 }}>
            <Text style={s.rowTitle}>{selected ? (selected.label || 'Your address') : 'Add your address'}</Text>
            <Text style={s.muted} numberOfLines={2}>{selected ? addressText : 'The professional needs to know where to come.'}</Text>
          </View>
          <ChevronRight size={18} color={colors.muted} />
        </Press>
        {selected && !where.point ? <Text style={[s.muted, { color: colors.danger, marginTop: 6 }]}>We could not place this address on the map. Edit it and pin the location.</Text> : null}

        <Text style={s.h}>When</Text>
        <View style={s.seg}>
          {[['now', 'Now', Zap], ['later', 'Schedule', CalendarClock]].map(([k, label, Icon]) => {
            const on = mode === k;
            return (
              <Press key={k} onPress={() => setMode(k)} accessibilityRole="button" accessibilityState={{ selected: on }} style={[s.segBtn, on && { backgroundColor: brand.color }]}>
                <Icon size={16} color={on ? brand.onColor : colors.text} />
                <Text style={[s.segText, on && { color: brand.onColor }]}>{label}</Text>
              </Press>
            );
          })}
        </View>
        {mode === 'now' ? (
          <Text style={[s.muted, { marginTop: 8 }]}>We will find the nearest available professional right away.</Text>
        ) : sl.loading && !sl.data ? (
          <View style={{ marginTop: 12 }}><Skeleton height={44} /><Skeleton height={44} style={{ marginTop: 8 }} /></View>
        ) : !sl.data ? (
          <View style={{ marginTop: 12 }}>
            <Text style={s.err}>{sl.error || 'Could not load the time slots.'}</Text>
            <Btn title="Try again" outline small onPress={sl.reload} style={{ marginTop: 8, alignSelf: 'flex-start' }} />
          </View>
        ) : !days.length ? (
          <Text style={[s.muted, { marginTop: 8 }]}>No time slots are open right now. Book now, or try again later.</Text>
        ) : (
          <>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginTop: 12, flexGrow: 0 }}>
              {days.map(d => {
                const on = current?.date === d.date;
                return (
                  <Press key={d.date} onPress={() => { if (!on) { setDay(d.date); setSlot(null); } }} accessibilityRole="button" accessibilityState={{ selected: on }} style={[s.chip, on && { backgroundColor: brand.color, borderColor: brand.color }]}>
                    <Text style={[s.chipText, on && { color: brand.onColor }]}>{d.label}</Text>
                  </Press>
                );
              })}
            </ScrollView>
            <View style={s.slots}>
              {slots.map(w => {
                const on = slot?.start === w.start;
                return (
                  <Press key={w.start} onPress={() => setSlot(w)} accessibilityRole="button" accessibilityLabel={`Arrive between ${w.label}`} accessibilityState={{ selected: on }} style={[s.chip, on && { backgroundColor: brand.color, borderColor: brand.color }]}>
                    <Text style={[s.chipText, on && { color: brand.onColor }]}>{w.label}</Text>
                  </Press>
                );
              })}
            </View>
            <Text style={[s.muted, { marginTop: 8 }]}>{needsTime ? 'Pick a time slot. The professional will arrive within it.' : `Arriving ${windowLabel(slot.start, slot.end)}`}</Text>
          </>
        )}

        <Text style={s.h}>Payment</Text>
        <View style={s.row}>
          <Wallet size={20} color={brand.ink} />
          <View style={{ flex: 1, marginLeft: 12 }}>
            <Text style={s.rowTitle}>Pay after the service</Text>
            <Text style={s.muted}>Give the amount to the professional when the work is done.</Text>
          </View>
        </View>

        {sv.data?.serviceable === false ? <Text style={[s.err, { marginTop: 14 }]}>{sv.data.message || 'This service is not offered at your location.'}</Text> : null}
      </ScrollView>
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <ScreenHeader title="Book service" />
      {body}
      {service ? (
        <View style={[s.bar, { paddingBottom: 12 + insets.bottom }]}>
          <View>
            <Text style={s.muted}>Total</Text>
            <Text style={s.total}>₹{formatMoney(service.price * qty)}</Text>
          </View>
          <Btn title="Review booking" onPress={review} disabled={!canReview} style={{ flex: 1, marginLeft: 20 }} />
        </View>
      ) : null}
    </View>
  );
}

const makeStyles = colors => StyleSheet.create({
  card: { backgroundColor: colors.cardBg, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, padding: 16 },
  cardName: { fontSize: 17, fontWeight: '700', color: colors.text },
  muted: { fontSize: 13, color: colors.textSecondary, marginTop: 2, lineHeight: 19 },
  h: { fontSize: 15, fontWeight: '700', color: colors.text, marginTop: 22, marginBottom: 10 },
  row: { flexDirection: 'row', alignItems: 'center', backgroundColor: colors.cardBg, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, padding: 14, minHeight: 64 },
  rowTitle: { fontSize: 14, fontWeight: '600', color: colors.text },
  seg: { flexDirection: 'row', gap: 10 },
  segBtn: { flex: 1, minHeight: 48, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.cardBg, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  segText: { fontSize: 14, fontWeight: '600', color: colors.text },
  chip: { minHeight: 44, paddingHorizontal: 16, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.cardBg, alignItems: 'center', justifyContent: 'center', marginRight: 8, marginBottom: 8 },
  chipText: { fontSize: 14, fontWeight: '600', color: colors.text },
  slots: { flexDirection: 'row', flexWrap: 'wrap', marginTop: 12 },
  err: { fontSize: 13, color: colors.danger, lineHeight: 19 },
  bar: { position: 'absolute', left: 0, right: 0, bottom: 0, flexDirection: 'row', alignItems: 'center', paddingTop: 12, paddingHorizontal: 16, backgroundColor: colors.cardBg, borderTopWidth: 1, borderTopColor: colors.border },
  total: { fontSize: 20, fontWeight: '700', color: colors.text },
});
