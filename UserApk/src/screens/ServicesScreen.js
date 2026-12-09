import React, { useMemo, useState } from 'react';
import { View, Text, ScrollView, StyleSheet } from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import LinearGradient from 'react-native-linear-gradient';
import { ArrowRight, ClipboardList, Clock, MapPinOff, Search, Star, Wrench } from 'lucide-react-native';
import { radius, shadow, useTheme, useThemedStyles } from '../theme';
import { ScreenHeader, SearchBox } from '../components/Common';
import Press from '../components/Pressable';
import NetImage from '../components/NetImage';
import { EmptyState, ErrorState, Skeleton } from '../components/Kit';
import { useAsync } from '../hooks/useAsync';
import { useDeliveryPoint } from '../hooks/useDeliveryPoint';
import { useAuth } from '../navigation/AuthContext';
import { listCatalog } from '../api/services';
import { formatMoney } from '../utils/money';
import { durationLabel } from '../utils/duration';

/**
 * Home services: what the admin has listed for the customer's place. Categories on top, the services under them. Prices are fixed
 * (workers set none), so a card shows the price, not "from". A place with no service zone says so instead of an empty list.
 */
const keyOf = point => (point ? `${point.lat.toFixed(3)},${point.lng.toFixed(3)}` : 'none');

export function ServiceCard({ service, onPress }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const sv = colors.verticals.services;
  const hasDiscount = Number(service.originalPrice) > Number(service.price);
  const discountPct = hasDiscount ? Math.round(((service.originalPrice - service.price) / service.originalPrice) * 100) : 0;
  return (
    <Press
      feel
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${service.name}, ${formatMoney(service.price)} rupees, ${durationLabel(service.durationMinutes)}`}
      style={s.card}
    >
      {service.image ? (
        <NetImage uri={service.image} style={s.cardImg} />
      ) : (
        <View style={[s.cardImg, s.noImg]}>
          <Wrench size={28} color={sv.ink} />
        </View>
      )}
      <View style={s.cardBody}>
        <View style={s.cardTopRow}>
          <Text style={s.cardName} numberOfLines={2}>{service.name}</Text>
          {Number(service.rating) > 0 ? (
            <View style={s.ratingBadge}>
              <Star size={11} color="#F59E0B" fill="#F59E0B" />
              <Text style={s.ratingText}>{Number(service.rating).toFixed(1)}</Text>
            </View>
          ) : null}
        </View>
        <View style={s.cardMetaLine}>
          <Clock size={12} color={colors.muted} />
          <Text style={s.mutedInline}>{durationLabel(service.durationMinutes)}</Text>
          {service.categoryName ? <Text style={s.dotSep}>· {service.categoryName}</Text> : null}
        </View>
        <View style={s.cardBottomRow}>
          <View style={s.priceGroup}>
            <Text style={[s.price, { color: sv.ink }]}>₹{formatMoney(service.price)}</Text>
            {hasDiscount ? (
              <>
                <Text style={s.strikePrice}>₹{formatMoney(service.originalPrice)}</Text>
                <View style={[s.offBadge, { backgroundColor: sv.tint }]}>
                  <Text style={[s.offText, { color: sv.ink }]}>{discountPct}% OFF</Text>
                </View>
              </>
            ) : null}
          </View>
          <View style={[s.bookBtn, { backgroundColor: sv.color }]}>
            <Text style={[s.bookBtnText, { color: sv.onColor }]}>Book</Text>
          </View>
        </View>
      </View>
    </Press>
  );
}

/**
 * A card for the Home Services grid (three to a row): a rounded card with the picture on top (a tinted tile with the icon when the
 * service has none), the name on two lines, and the price with the duration under it.
 */
export function ServiceTile({ service, onPress }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  return (
    <View style={s.tile}>
      <Press feel onPress={onPress} accessibilityRole="button" accessibilityLabel={`${service.name}, ${formatMoney(service.price)} rupees, ${durationLabel(service.durationMinutes)}`} style={s.tileCard}>
        {service.image ? (
          <NetImage uri={service.image} style={s.tileImg} />
        ) : (
          <View style={[s.tileImg, s.tileNoImg]}>
            <View style={s.tileIconCircle}>
              <Wrench size={22} color={colors.verticals.services.ink} />
            </View>
          </View>
        )}
        <View style={s.tileBody}>
          <Text style={s.tileName} numberOfLines={2}>{service.name}</Text>
          <Text style={s.tilePrice}>₹{formatMoney(service.price)}</Text>
          <View style={s.tileMeta}>
            <Clock size={10} color={colors.muted} />
            <Text style={s.tileMetaText} numberOfLines={1}>{durationLabel(service.durationMinutes)}</Text>
          </View>
        </View>
      </Press>
    </View>
  );
}

/**
 * Popular Services card (two to a row): big picture on top, name, duration and the price, with a round arrow button at the corner.
 */
export function ServicePopularCard({ service, onPress }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const sv = colors.verticals.services;
  return (
    <View style={s.popWrap}>
      <Press feel onPress={onPress} accessibilityRole="button" accessibilityLabel={`${service.name}, ${formatMoney(service.price)} rupees, ${durationLabel(service.durationMinutes)}`} style={s.popCard}>
        <View style={s.popMedia}>
          {service.image ? (
            <NetImage uri={service.image} style={s.popImg} />
          ) : (
            <View style={[s.popImg, s.tileNoImg]}><Wrench size={30} color={sv.ink} /></View>
          )}
          <LinearGradient colors={['rgba(0,0,0,0)', 'rgba(0,0,0,0.62)']} style={s.popScrim} pointerEvents="none" />
          {service.categoryName ? (
            <View style={s.popCatBadge}>
              <Text style={s.popCatText} numberOfLines={1}>{service.categoryName}</Text>
            </View>
          ) : null}
          {service.durationMinutes ? (
            <View style={s.popDurBadge}>
              <Clock size={10} color="#FFFFFF" strokeWidth={2.5} />
              <Text style={s.popDurText} numberOfLines={1}>{durationLabel(service.durationMinutes)}</Text>
            </View>
          ) : null}
        </View>
        <View style={s.popBody}>
          <Text style={s.popName} numberOfLines={2}>{service.name}</Text>
          {service.description ? (
            <Text style={s.popDesc} numberOfLines={1}>{service.description}</Text>
          ) : null}
          <View style={s.popFoot}>
            <Text style={[s.popPrice, { color: colors.text }]}>₹{formatMoney(service.price)}</Text>
            <View style={[s.popBookBtn, { backgroundColor: sv.color }]}>
              <Text style={[s.popBookText, { color: sv.onColor }]}>Book</Text>
              <ArrowRight size={13} color={sv.onColor} strokeWidth={2.6} />
            </View>
          </View>
        </View>
      </Press>
    </View>
  );
}

export default function ServicesScreen() {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const nav = useNavigation();
  const route = useRoute();
  const insets = useSafeAreaInsets();
  const { requireAuth } = useAuth();
  const where = useDeliveryPoint(true);
  const [q, setQ] = useState('');
  const [categoryId, setCategoryId] = useState(route.params?.categoryId || '');
  // wait for the first fix (so the list is asked for once, for the right place); with no place at all the whole catalogue shows
  const ready = !!where.point || where.status !== 'detecting';
  const pkey = keyOf(where.point);
  const search = q.trim();
  const catalog = useAsync(`services:catalog:${pkey}:${categoryId}:${search}`, () => listCatalog({ at: where.point, search, categoryId }), { enabled: ready });
  // the category chips are asked for once per place (the list below narrows by search and category, the chips stay)
  const chips = useAsync(`services:chips:${pkey}`, () => listCatalog({ at: where.point }), { enabled: ready });
  const categories = chips.data?.categories || [];
  const data = catalog.data;
  const notServed = data && data.serviceable === false;
  const open = useMemo(() => service => nav.navigate('ServiceDetail', { id: service.id, at: where.point || undefined }), [nav, where.point]);

  const body = () => {
    if (!ready || (catalog.loading && !data)) {
      return [0, 1, 2, 3].map(i => <Skeleton key={i} height={96} rounded={radius.md} style={{ marginBottom: 12 }} />);
    }
    if (catalog.error && !data) return <ErrorState title="Could not load services" body={catalog.error} onAction={catalog.reload} />;
    if (notServed) return <EmptyState icon={MapPinOff} title="Not available here yet" body={data.message || 'We do not offer home services at this location yet.'} />;
    if (!data?.services.length) {
      return <EmptyState icon={search ? Search : Wrench} title={search ? 'No service matches' : 'No services yet'} body={search ? 'Try another word, or clear the search.' : 'Services for your area will appear here soon.'} />;
    }
    return data.services.map(sv => <ServiceCard key={sv.id} service={sv} onPress={() => open(sv)} />);
  };

  const activeCatName = categories.find(c => c.id === categoryId)?.name;

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <ScreenHeader
        title={activeCatName || route.params?.categoryName || 'Home services'}
        right={(
          <Press onPress={() => requireAuth(() => nav.navigate('ServiceBookings'))} accessibilityRole="button" accessibilityLabel="My bookings" style={{ width: 40, height: 40, alignItems: 'center', justifyContent: 'center' }}>
            <ClipboardList size={22} color={colors.text} />
          </Press>
        )}
      />
      <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 32 + insets.bottom }}>
        <SearchBox placeholder="Search for a service" value={q} onChangeText={setQ} />
        {categories.length > 0 && !notServed ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={s.chipsWrap} contentContainerStyle={{ paddingRight: 8 }}>
            {[{ id: '', name: 'All' }, ...categories].map(c => {
              const on = categoryId === c.id;
              return (
                <Press key={c.id || 'all'} onPress={() => setCategoryId(c.id)} accessibilityRole="button" accessibilityState={{ selected: on }} accessibilityLabel={c.name}
                  style={[s.chip, on && { backgroundColor: colors.verticals.services.color, borderColor: colors.verticals.services.color }]}>
                  <Text style={[s.chipText, on && { color: colors.verticals.services.onColor }]}>{c.name}</Text>
                </Press>
              );
            })}
          </ScrollView>
        ) : null}
        <View style={{ marginTop: 14 }}>{body()}</View>
      </ScrollView>
    </View>
  );
}

const makeStyles = colors => StyleSheet.create({
  chipsWrap: { marginTop: 12, flexGrow: 0 },
  chip: { minHeight: 44, paddingHorizontal: 16, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.cardBg, alignItems: 'center', justifyContent: 'center', marginRight: 8 },
  chipText: { fontSize: 14, fontWeight: '600', color: colors.text },
  card: { flexDirection: 'row', backgroundColor: colors.cardBg, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, overflow: 'hidden', marginBottom: 12, ...shadow },
  cardImg: { width: 108, height: 112 },
  noImg: { alignItems: 'center', justifyContent: 'center', backgroundColor: colors.verticals.services.tint },
  cardBody: { flex: 1, paddingHorizontal: 12, paddingVertical: 10, justifyContent: 'space-between' },
  cardTopRow: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 6 },
  cardName: { flex: 1, fontSize: 15, lineHeight: 20, fontWeight: '700', color: colors.text },
  ratingBadge: { flexDirection: 'row', alignItems: 'center', gap: 3, backgroundColor: colors.chipBg, paddingHorizontal: 6, paddingVertical: 2, borderRadius: radius.pill },
  ratingText: { fontSize: 11, fontWeight: '700', color: colors.text },
  cardMetaLine: { flexDirection: 'row', alignItems: 'center', marginTop: 4 },
  mutedInline: { fontSize: 12, color: colors.textSecondary, marginLeft: 4 },
  dotSep: { fontSize: 12, color: colors.muted, marginLeft: 6, flexShrink: 1 },
  cardBottomRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 8, gap: 8 },
  priceGroup: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 5, flex: 1 },
  muted: { fontSize: 12, color: colors.textSecondary, marginTop: 2 },
  metaRow: { flexDirection: 'row', alignItems: 'center', marginTop: 6 },
  price: { fontSize: 16, fontWeight: '800', color: colors.verticals.services.ink },
  strikePrice: { fontSize: 12, color: colors.muted, textDecorationLine: 'line-through' },
  offBadge: { borderRadius: radius.pill, paddingHorizontal: 6, paddingVertical: 2 },
  offText: { fontSize: 10, fontWeight: '700' },
  bookBtn: { paddingHorizontal: 14, paddingVertical: 7, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center' },
  bookBtnText: { fontSize: 12.5, fontWeight: '700' },
  tile: { width: '33.3333%', paddingHorizontal: 5, marginBottom: 10 },
  tileCard: { backgroundColor: colors.cardBg, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, overflow: 'hidden', ...shadow },
  tileImg: { width: '100%', aspectRatio: 1.05 },
  tileNoImg: { alignItems: 'center', justifyContent: 'center', backgroundColor: colors.verticals.services.tint },
  tileIconCircle: { width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.cardBg },
  tileBody: { paddingHorizontal: 8, paddingTop: 8, paddingBottom: 10 },
  tileName: { fontSize: 12, lineHeight: 16, fontWeight: '600', color: colors.text, minHeight: 32 },
  tilePrice: { fontSize: 14, fontWeight: '700', color: colors.verticals.services.ink, marginTop: 4 },
  tileMeta: { flexDirection: 'row', alignItems: 'center', marginTop: 2 },
  tileMetaText: { fontSize: 11, color: colors.textSecondary, marginLeft: 3, flexShrink: 1 },
  popWrap: { width: '50%', paddingHorizontal: 6, marginBottom: 12 },
  popCard: { backgroundColor: colors.cardBg, borderRadius: radius.lg || 18, borderWidth: 1, borderColor: colors.border, overflow: 'hidden', ...shadow },
  popMedia: { position: 'relative', width: '100%', aspectRatio: 1.38 },
  popImg: { width: '100%', height: '100%' },
  popScrim: { position: 'absolute', left: 0, right: 0, bottom: 0, height: 42 },
  popCatBadge: {
    position: 'absolute',
    top: 8,
    left: 8,
    backgroundColor: 'rgba(17, 24, 39, 0.72)',
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 3,
    maxWidth: '82%',
  },
  popCatText: { color: '#FFFFFF', fontSize: 10, fontWeight: '700', letterSpacing: 0.2 },
  popDurBadge: {
    position: 'absolute',
    left: 8,
    bottom: 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    backgroundColor: 'rgba(17, 24, 39, 0.78)',
    borderRadius: 999,
    paddingHorizontal: 7,
    paddingVertical: 3,
  },
  popDurText: { color: '#FFFFFF', fontSize: 10, fontWeight: '700' },
  popBody: { paddingHorizontal: 11, paddingTop: 10, paddingBottom: 12 },
  popName: { fontSize: 14.5, lineHeight: 19, fontWeight: '700', color: colors.text, minHeight: 38 },
  popDesc: { fontSize: 11.5, lineHeight: 15, color: colors.textSecondary, marginTop: 3 },
  popFoot: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 10 },
  popPrice: { fontSize: 17, fontWeight: '800' },
  popBookBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, borderRadius: 999, paddingHorizontal: 11, paddingVertical: 6 },
  popBookText: { fontSize: 12, fontWeight: '700' },
});
