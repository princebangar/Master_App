import React, { useState } from 'react';
import { View, Text, ScrollView, StyleSheet } from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CheckCircle2, Clock, MapPinOff, Minus, Plus, Star, Wrench } from 'lucide-react-native';
import { radius, useTheme, useThemedStyles } from '../theme';
import { ScreenHeader } from '../components/Common';
import Press from '../components/Pressable';
import ImageCarousel from '../components/ImageCarousel';
import { Btn, ErrorState, Skeleton } from '../components/Kit';
import { useAuth } from '../navigation/AuthContext';
import { useAsync } from '../hooks/useAsync';
import { getService } from '../api/services';
import { formatMoney } from '../utils/money';
import { durationLabel } from '../utils/duration';

/**
 * One home service: picture, what it is, the fixed price and how long it takes, and how many units the customer wants (the total
 * is price x units). Whether it is offered at the customer's place is the server's answer, not a guess here.
 * "Book" asks the customer to sign in first, then opens the booking screen with the chosen number of units.
 */
export default function ServiceDetailScreen() {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const { params } = useRoute();
  const nav = useNavigation();
  const { requireAuth } = useAuth();
  const at = params?.at;
  const key = at ? `${at.lat.toFixed(3)},${at.lng.toFixed(3)}` : 'none';
  const one = useAsync(`services:one:${params?.id}:${key}`, () => getService(params.id, at), { enabled: !!params?.id });
  const [units, setUnits] = useState(1);
  const sv = one.data?.service;
  const max = sv?.maxQuantity || 1;
  const qty = Math.min(Math.max(units, 1), max);
  const brand = colors.verticals.services;

  let content;
  if (one.loading && !one.data) {
    content = (
      <View style={{ padding: 16 }}>
        <Skeleton height={200} rounded={radius.md} />
        <Skeleton height={24} width="70%" style={{ marginTop: 16 }} />
        <Skeleton height={16} width="40%" style={{ marginTop: 10 }} />
        <Skeleton height={80} style={{ marginTop: 16 }} />
      </View>
    );
  } else if (!sv) {
    content = (
      <ErrorState
        title={one.error && /not available/i.test(one.error) ? 'This service is not available' : 'Could not load this service'}
        body={one.error || 'Please try again.'}
        actionLabel={/not available/i.test(one.error || '') ? undefined : 'Try again'}
        onAction={/not available/i.test(one.error || '') ? undefined : one.reload}
      />
    );
  } else {
    const offered = one.data.serviceable;
    const hasDiscount = Number(sv.originalPrice) > Number(sv.price);
    const discountPct = hasDiscount ? Math.round(((sv.originalPrice - sv.price) / sv.originalPrice) * 100) : 0;
    const inclusions = Array.isArray(sv.inclusions) ? sv.inclusions.filter(Boolean) : [];
    content = (
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: (offered ? 96 : 24) + insets.bottom }}>
        {sv.images?.length || sv.image ? (
          // several admin pictures slide sideways with dots; one picture is just the photo
          <ImageCarousel images={sv.images?.length ? sv.images : [sv.image]} style={s.hero} />
        ) : (
          <View style={[s.hero, s.noImg]}><Wrench size={44} color={brand.ink} /></View>
        )}
        <View style={s.pad}>
          <View style={s.badgeRow}>
            {sv.categoryName ? <Text style={[s.chip, { color: brand.ink, backgroundColor: brand.tint }]}>{sv.categoryName}</Text> : null}
            {Number(sv.rating) > 0 ? (
              <View style={s.ratingPill}>
                <Star size={12} color="#F59E0B" fill="#F59E0B" />
                <Text style={s.ratingVal}>{Number(sv.rating).toFixed(1)}</Text>
                {sv.ratingCount > 0 ? <Text style={s.ratingCnt}>({sv.ratingCount})</Text> : null}
              </View>
            ) : null}
          </View>

          <Text style={s.name}>{sv.name}</Text>

          <View style={s.metaRow}>
            <Text style={s.price}>₹{formatMoney(sv.price)}</Text>
            {hasDiscount ? (
              <>
                <Text style={s.strikePrice}>₹{formatMoney(sv.originalPrice)}</Text>
                <View style={[s.offPill, { backgroundColor: brand.tint }]}>
                  <Text style={[s.offPillText, { color: brand.ink }]}>{discountPct}% OFF</Text>
                </View>
              </>
            ) : null}
            <View style={s.durGroup}>
              <Clock size={14} color={colors.muted} />
              <Text style={[s.per, { marginLeft: 4 }]}>{durationLabel(sv.durationMinutes)}</Text>
            </View>
          </View>

          {sv.description ? <Text style={s.desc}>{sv.description}</Text> : null}

          {inclusions.length > 0 ? (
            <View style={s.inclCard}>
              <Text style={s.inclTitle}>What&apos;s included</Text>
              {inclusions.map((item, idx) => (
                <View key={idx} style={s.inclRow}>
                  <CheckCircle2 size={16} color={brand.color} strokeWidth={2.2} />
                  <Text style={s.inclText}>{item}</Text>
                </View>
              ))}
            </View>
          ) : null}

          {!offered ? (
            <View style={[s.note, { backgroundColor: colors.dangerLight }]}>
              <MapPinOff size={20} color={colors.danger} />
              <Text style={[s.noteText, { color: colors.danger }]}>{one.data.message || 'This service is not offered at your location.'}</Text>
            </View>
          ) : (
            <>
              {max > 1 ? (
                <View style={s.qtyRow}>
                  <Text style={s.qtyLabel}>How many?</Text>
                  <View style={s.stepper}>
                    <Press onPress={() => setUnits(qty - 1)} disabled={qty <= 1} accessibilityRole="button" accessibilityLabel="One less" style={[s.stepBtn, qty <= 1 && s.off]}>
                      <Minus size={18} color={colors.text} />
                    </Press>
                    <Text style={s.qty} accessibilityLiveRegion="polite">{qty}</Text>
                    <Press onPress={() => setUnits(qty + 1)} disabled={qty >= max} accessibilityRole="button" accessibilityLabel="One more" style={[s.stepBtn, qty >= max && s.off]}>
                      <Plus size={18} color={colors.text} />
                    </Press>
                  </View>
                </View>
              ) : null}
            </>
          )}
        </View>
      </ScrollView>
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <ScreenHeader title={sv?.name || 'Service'} />
      {content}
      {sv && one.data.serviceable ? (
        // fixed at the bottom so Book is always on screen, however long the description or inclusions are
        <View style={[s.bar, { paddingBottom: 12 + insets.bottom }]}>
          <View>
            <Text style={s.barLabel}>Total</Text>
            <Text style={s.total}>₹{formatMoney(sv.price * qty)}</Text>
          </View>
          <Btn title="Book this service" onPress={() => requireAuth(() => nav.navigate('ServiceBooking', { id: sv.id, qty, at }))} style={{ flex: 1, marginLeft: 20 }} />
        </View>
      ) : null}
    </View>
  );
}

const makeStyles = colors => StyleSheet.create({
  hero: { width: '100%', height: 200 },
  noImg: { alignItems: 'center', justifyContent: 'center', backgroundColor: colors.verticals.services.tint },
  pad: { padding: 16 },
  badgeRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  chip: { alignSelf: 'flex-start', fontSize: 12, fontWeight: '600', paddingHorizontal: 10, paddingVertical: 4, borderRadius: radius.pill, overflow: 'hidden' },
  ratingPill: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, paddingVertical: 4, borderRadius: radius.pill, backgroundColor: colors.cardBg, borderWidth: 1, borderColor: colors.border },
  ratingVal: { fontSize: 12, fontWeight: '700', color: colors.text },
  ratingCnt: { fontSize: 11.5, color: colors.textSecondary },
  name: { fontSize: 22, fontWeight: '700', color: colors.text, marginTop: 10 },
  metaRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginTop: 8 },
  price: { fontSize: 22, fontWeight: '800', color: colors.verticals.services.ink },
  strikePrice: { fontSize: 15, color: colors.muted, textDecorationLine: 'line-through', fontWeight: '500' },
  offPill: { borderRadius: radius.pill, paddingHorizontal: 8, paddingVertical: 3 },
  offPillText: { fontSize: 11, fontWeight: '700' },
  durGroup: { flexDirection: 'row', alignItems: 'center', marginLeft: 'auto' },
  per: { fontSize: 13, color: colors.textSecondary, fontWeight: '500' },
  desc: { fontSize: 14, lineHeight: 21, color: colors.textSecondary, marginTop: 14 },
  inclCard: { marginTop: 18, padding: 14, borderRadius: radius.md, backgroundColor: colors.cardBg, borderWidth: 1, borderColor: colors.border, gap: 10 },
  inclTitle: { fontSize: 15, fontWeight: '700', color: colors.text },
  inclRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 9 },
  inclText: { flex: 1, fontSize: 13.5, lineHeight: 19, color: colors.textSecondary },
  qtyRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 18 },
  qtyLabel: { fontSize: 15, fontWeight: '600', color: colors.text },
  stepper: { flexDirection: 'row', alignItems: 'center' },
  stepBtn: { width: 44, height: 44, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.cardBg, alignItems: 'center', justifyContent: 'center' },
  off: { opacity: 0.4 },
  qty: { minWidth: 44, textAlign: 'center', fontSize: 18, fontWeight: '700', color: colors.text },
  bar: { position: 'absolute', left: 0, right: 0, bottom: 0, flexDirection: 'row', alignItems: 'center', paddingTop: 12, paddingHorizontal: 16, backgroundColor: colors.cardBg, borderTopWidth: 1, borderTopColor: colors.border },
  barLabel: { fontSize: 13, color: colors.textSecondary },
  total: { fontSize: 20, fontWeight: '700', color: colors.text },
  note: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 14, borderRadius: radius.md, marginTop: 20 },
  noteText: { flex: 1, fontSize: 13, lineHeight: 19, fontWeight: '500' },
});
