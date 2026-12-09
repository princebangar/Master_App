import React from 'react';
import { View, Text, StyleSheet, ActivityIndicator } from 'react-native';
import { Star, MapPinOff, MapPin, Navigation, SearchX } from 'lucide-react-native';
import { radius, shadow, useTheme, useThemedStyles } from '../theme';
import Press from './Pressable';
import NetImage from './NetImage';
import DishAdd from './DishAdd';
import { Skeleton, ErrorState } from './Kit';
import { formatDistance } from '../utils/distance';

/** All / Veg / Non-Veg: one choice, shown as three chips so the current one is always visible. */
export const DIETS = [
  { id: 'all', label: 'All' },
  { id: 'veg', label: 'Veg', dot: '#10B981' },
  { id: 'nonveg', label: 'Non-Veg', dot: '#EF4444' },
];

export function DietChips({ value, onChange }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  return (
    <View style={s.dietRow} accessibilityRole="radiogroup">
      {DIETS.map(d => {
        const on = value === d.id;
        return (
          <Press
            key={d.id}
            onPress={() => onChange(d.id)}
            style={[s.diet, on && { backgroundColor: colors.primary, borderColor: colors.primary }]}
            accessibilityRole="radio"
            accessibilityState={{ selected: on }}
            accessibilityLabel={d.label}
          >
            {d.dot ? <View style={[s.dietDot, { borderColor: d.dot }]}><View style={[s.dietDotIn, { backgroundColor: d.dot }]} /></View> : null}
            <Text style={[s.dietText, on && { color: colors.onPrimary }]}>{d.label}</Text>
          </Press>
        );
      })}
    </View>
  );
}

/**
 * Shown instead of restaurants when there is no delivery place to show them for: the phone's location is denied, switched off or
 * failed, or the place is outside every service zone. Always offers a way forward: try the phone's location, pick on the map,
 * or choose an address.
 */
export function LocationGate({ status, message, outOfService, onDetect, onOpenSettings, onPickOnMap, onChooseAddress }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const title = outOfService
    ? "We don't deliver here yet"
    : status === 'blocked'
    ? 'Location is blocked'
    : status === 'denied'
    ? 'We need your location'
    : status === 'off'
    ? 'Your location is switched off'
    : status === 'failed'
    ? 'Could not find you'
    : 'Where should we deliver?';
  const body = outOfService
    ? message || "We don't deliver to this location yet. Try another address."
    : message || 'Share your location, or choose where to deliver, to see restaurants that can reach you.';
  const Icon = outOfService ? MapPinOff : MapPin;
  return (
    <View style={s.gate} accessibilityLiveRegion="polite">
      <View style={[s.gateIcon, { backgroundColor: colors.primaryLight }]}>
        <Icon size={28} color={colors.primary} />
      </View>
      <Text style={s.gateTitle}>{title}</Text>
      <Text style={s.gateBody}>{body}</Text>
      <View style={s.gateActions}>
        {!outOfService ? (
          status === 'blocked' ? (
            <Press style={s.gatePrimary} onPress={onOpenSettings} accessibilityRole="button">
              <Text style={s.gatePrimaryText}>Open Settings</Text>
            </Press>
          ) : (
            <Press style={s.gatePrimary} onPress={onDetect} accessibilityRole="button">
              <Navigation size={16} color={colors.onPrimary} />
              <Text style={s.gatePrimaryText}>Use my location</Text>
            </Press>
          )
        ) : null}
        <Press style={outOfService ? s.gatePrimary : s.gateGhost} onPress={onPickOnMap} accessibilityRole="button">
          <Text style={outOfService ? s.gatePrimaryText : s.gateGhostText}>Choose on map</Text>
        </Press>
        <Press style={s.gateGhost} onPress={onChooseAddress} accessibilityRole="button">
          <Text style={s.gateGhostText}>Choose an address</Text>
        </Press>
      </View>
    </View>
  );
}

/** The server's search answer as a list: loading, failed, no results, restaurants and dishes, load more. */
export function FoodSearchResults({ search, term, diet, onClear, onShowAll, onOpenStore, onOpenDish, onChoose }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const { rows, loading, error, searched, hasMore, loadingMore, loadMore, retry, serviceable, message } = search;

  if (!serviceable) {
    return <ErrorState title="We don't deliver here yet" body={message || 'Try another address.'} actionLabel="Clear search" onAction={onClear} compact />;
  }
  if (error && rows.length === 0) return <ErrorState title="Search did not work" body={error} onAction={retry} compact />;
  if (loading && rows.length === 0) {
    return (
      <View accessibilityRole="progressbar" accessibilityLabel="Searching" style={{ gap: 10, marginTop: 6 }}>
        {[0, 1, 2, 3].map(i => (
          <Skeleton key={i} height={84} rounded={radius.md} />
        ))}
      </View>
    );
  }
  if (searched && rows.length === 0) {
    return (
      <View style={s.none} accessibilityLiveRegion="polite">
        <SearchX size={40} color={colors.muted} />
        <Text style={s.noneTitle}>No results for “{term}”</Text>
        <Text style={s.noneBody}>
          {diet !== 'all' ? `Nothing ${diet === 'veg' ? 'vegetarian' : 'non-vegetarian'} matches. ` : ''}
          Check the spelling, or try a dish, restaurant or cuisine name. Only dishes you can order right now are listed.
        </Text>
        {diet !== 'all' ? (
          <Press style={s.gateGhost} onPress={onShowAll} accessibilityRole="button">
            <Text style={s.gateGhostText}>Show all food</Text>
          </Press>
        ) : null}
        <Press style={s.gateGhost} onPress={onClear} accessibilityRole="button">
          <Text style={s.gateGhostText}>Clear search</Text>
        </Press>
      </View>
    );
  }
  return (
    <View style={{ gap: 10, marginTop: 4, opacity: loading ? 0.6 : 1 }}>
      {rows.map(r =>
        r.kind === 'dish' ? (
          <View key={r.key} style={s.row}>
            <Press onPress={() => (onOpenDish ? onOpenDish(r.dish) : onOpenStore(r.store.id))} accessibilityLabel={`${r.dish.name}, from ${r.store.name}`}>
              <NetImage uri={r.dish.image} style={s.rowImg} />
            </Press>
            <View style={s.rowBody}>
              <View style={s.nameRow}>
                <View style={[s.vegSq, { borderColor: r.dish.veg ? '#10B981' : '#EF4444' }]}>
                  <View style={[s.vegSqIn, { backgroundColor: r.dish.veg ? '#10B981' : '#EF4444' }]} />
                </View>
                <Text style={s.rowTitle} numberOfLines={1}>{r.dish.name}</Text>
              </View>
              <Text style={s.rowSub} numberOfLines={1}>
                {r.store.name}
                {formatDistance(r.store.distanceKm) ? ` • ${formatDistance(r.store.distanceKm)}` : ''}
              </Text>
              <View style={s.priceRow}>
                <Text style={s.price}>{r.dish.variants?.length ? 'From ' : ''}₹{r.dish.variants?.[0]?.price ?? r.dish.price}</Text>
                <DishAdd dish={r.dish} store={{ id: r.store.id, name: r.store.name, vertical: 'food' }} closed={!r.store.open} onChoose={d => onChoose(d, { id: r.store.id, name: r.store.name, vertical: 'food' })} />
              </View>
            </View>
          </View>
        ) : (
          <Press key={r.key} style={[s.row, !r.store.open && { opacity: 0.7 }]} onPress={() => onOpenStore(r.store.id)} accessibilityLabel={`${r.store.name}, restaurant`}>
            <NetImage uri={r.store.image} style={s.rowImg} />
            <View style={s.rowBody}>
              <Text style={s.rowTitle} numberOfLines={1}>{r.store.name}</Text>
              <Text style={s.rowSub} numberOfLines={1}>{r.store.tags}</Text>
              <View style={s.priceRow}>
                {r.store.rating ? (
                  <View style={s.rate}>
                    <Star size={12} color={colors.gold} fill={colors.gold} />
                    <Text style={s.rateText}>{r.store.rating}</Text>
                  </View>
                ) : <Text style={s.rowSub}>New</Text>}
                {!r.store.open ? <Text style={s.closed}>CLOSED</Text> : <Text style={s.rowSub}>{[r.store.time, formatDistance(r.store.distanceKm)].filter(Boolean).join(' • ')}</Text>}
              </View>
            </View>
          </Press>
        ),
      )}
      {error ? <Text style={s.err}>{error}</Text> : null}
      {hasMore ? (
        <Press style={s.more} onPress={loadMore} disabled={loadingMore} accessibilityRole="button">
          {loadingMore ? <ActivityIndicator color={colors.primary} /> : <Text style={s.moreText}>Show more</Text>}
        </Press>
      ) : null}
    </View>
  );
}

const makeStyles = colors =>
  StyleSheet.create({
    dietRow: { flexDirection: 'row', gap: 8, paddingHorizontal: 16, paddingBottom: 6 },
    diet: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 14, minHeight: 34, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface },
    dietText: { fontSize: 13, fontWeight: '600', color: colors.text },
    dietDot: { width: 13, height: 13, borderWidth: 1.5, borderRadius: 3, alignItems: 'center', justifyContent: 'center' },
    dietDotIn: { width: 6, height: 6, borderRadius: 3 },
    gate: { alignItems: 'center', backgroundColor: colors.surface, borderRadius: radius.lg, padding: 22, marginTop: 10, ...shadow },
    gateIcon: { width: 60, height: 60, borderRadius: 30, alignItems: 'center', justifyContent: 'center' },
    gateTitle: { fontSize: 18, fontWeight: '600', color: colors.text, marginTop: 14, textAlign: 'center' },
    gateBody: { fontSize: 14, color: colors.textSecondary, textAlign: 'center', marginTop: 6, lineHeight: 20 },
    gateActions: { alignSelf: 'stretch', gap: 8, marginTop: 16 },
    gatePrimary: { minHeight: 46, borderRadius: radius.pill, backgroundColor: colors.primary, flexDirection: 'row', gap: 8, alignItems: 'center', justifyContent: 'center' },
    gatePrimaryText: { color: colors.onPrimary, fontWeight: '600', fontSize: 14 },
    gateGhost: { minHeight: 44, borderRadius: radius.pill, borderWidth: 1.5, borderColor: colors.primary, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 18, marginTop: 4 },
    gateGhostText: { color: colors.primary, fontWeight: '600', fontSize: 14 },
    none: { alignItems: 'center', paddingVertical: 28, paddingHorizontal: 8 },
    noneTitle: { fontSize: 17, fontWeight: '600', color: colors.text, marginTop: 12, textAlign: 'center' },
    noneBody: { fontSize: 13, color: colors.textSecondary, marginTop: 6, textAlign: 'center', lineHeight: 19, marginBottom: 8 },
    row: { flexDirection: 'row', gap: 12, backgroundColor: colors.surface, borderRadius: radius.md, padding: 10, ...shadow },
    rowImg: { width: 84, height: 84, borderRadius: radius.md, backgroundColor: colors.borderLight },
    rowBody: { flex: 1, justifyContent: 'space-between' },
    nameRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    rowTitle: { flexShrink: 1, fontSize: 15, fontWeight: '600', color: colors.text },
    rowSub: { fontSize: 12, color: colors.textSecondary },
    priceRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
    price: { fontSize: 15, fontWeight: '600', color: colors.primary },
    rate: { flexDirection: 'row', alignItems: 'center', gap: 3 },
    rateText: { fontSize: 12, fontWeight: '600', color: colors.text },
    closed: { fontSize: 11, fontWeight: '600', color: colors.danger },
    vegSq: { width: 14, height: 14, borderWidth: 1.5, borderRadius: 3, alignItems: 'center', justifyContent: 'center' },
    vegSqIn: { width: 6, height: 6, borderRadius: 3 },
    more: { minHeight: 46, alignItems: 'center', justifyContent: 'center', borderRadius: radius.pill, borderWidth: 1.5, borderColor: colors.primary },
    moreText: { color: colors.primary, fontWeight: '600', fontSize: 14 },
    err: { color: colors.danger, fontSize: 13, textAlign: 'center' },
  });
