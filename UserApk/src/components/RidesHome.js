import React, { useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, ScrollView, StyleSheet, Image, FlatList } from 'react-native';
import MapView, { Marker, AnimatedRegion, PROVIDER_GOOGLE } from 'react-native-maps';
import Svg, { Circle, Path } from 'react-native-svg';
import LinearGradient from 'react-native-linear-gradient';
import RIDE_ART from '../assets/rides';
import { Bike, Car, CarTaxiFront, ChevronRight, Clock, Home, Briefcase, MapPin, Navigation, Package, Pencil, Search, User, ArrowRight } from 'lucide-react-native';
import { radius, shadow, useTheme, useThemedStyles, useVertical } from '../theme';
import Press from './Pressable';
import NetImage from './NetImage';
import { Skeleton, EmptyState, ErrorState } from './Kit';
import { Reveal, Float } from './Premium';
import { PrimaryButton } from './Common';
import Later from './Later';
import { useAsync } from '../hooks/useAsync';
import { nearbyDrivers, listRides } from '../api/taxi';
import { useAuth } from '../navigation/AuthContext';
import { vehicleArt } from '../assets/vehicles';
import HomeBanners, { HomeBannerSkeleton } from './HomeBanners';

/** The icon for a vehicle type, from its name (lucide only). */
export const vehicleIcon = name => {
  const n = String(name || '').toLowerCase();
  if (/bike|moto|scooter|two/.test(n)) return Bike;
  if (/auto|rickshaw|tuk/.test(n)) return CarTaxiFront;
  return Car;
};

/** The picture of a ride type (a car, an auto, a bike) at the given size; the lucide icon only when the type has no picture yet. */
export function VehicleImage({ vehicle, width = 72, height = 48, tint }) {
  const { colors } = useTheme();
  const Icon = vehicleIcon(vehicle?.name);
  if (vehicle?.image) return <NetImage uri={vehicle.image} resizeMode="contain" style={{ width, height, backgroundColor: 'transparent' }} />;
  // No picture uploaded for this ride type: the app's own picture of it (a top view is turned to face sideways in the list row).
  const art = vehicleArt(vehicle?.icon);
  if (art) {
    return (
      <View style={{ width, height, alignItems: 'center', justifyContent: 'center' }}>
        {art.top ? (
          <Image source={art.src} resizeMode="contain" style={{ width: height, height: width, transform: [{ rotate: '90deg' }] }} />
        ) : (
          <Image source={art.src} resizeMode="contain" style={{ width, height }} />
        )}
      </View>
    );
  }
  return <Icon size={Math.round(height * 0.7)} color={tint || colors.text} />;
}

/** A nearby driver on the map, drawn as the picture of the ride type. The map takes one snapshot of it once the picture has loaded. */
export function DriverMarker({ coordinate, vehicle }) {
  const [track, setTrack] = useState(!!vehicle?.image || !!vehicleArt(vehicle?.icon));
  // the car glides to its new position over a few seconds instead of jumping when the list of near cars is refreshed
  const pos = useRef(new AnimatedRegion({ latitude: coordinate.latitude, longitude: coordinate.longitude, latitudeDelta: 0, longitudeDelta: 0 })).current;
  const placed = useRef(false);
  useEffect(() => {
    if (!placed.current) {
      placed.current = true;
      return;
    }
    pos.timing({ latitude: coordinate.latitude, longitude: coordinate.longitude, duration: 4500, useNativeDriver: false }).start();
  }, [coordinate.latitude, coordinate.longitude, pos]);
  return (
    <Marker.Animated coordinate={pos} anchor={{ x: 0.5, y: 0.5 }} tracksViewChanges={track}>
      {vehicle?.image ? (
        <NetImage uri={vehicle.image} resizeMode="contain" onLoad={() => setTimeout(() => setTrack(false), 300)} style={{ width: 52, height: 34, backgroundColor: 'transparent' }} />
      ) : vehicleArt(vehicle?.icon) ? (
        <Image source={vehicleArt(vehicle.icon).src} resizeMode="contain" onLoad={() => setTimeout(() => setTrack(false), 300)} style={vehicleArt(vehicle.icon).top ? { width: 26, height: 46 } : { width: 52, height: 34 }} />
      ) : (
        <VehicleImage vehicle={vehicle} height={34} />
      )}
    </Marker.Animated>
  );
}

/** A place on the booking map: a small label with the address above a dot. Tapping the label edits the place. */
export function LabelPin({ coordinate, label, color, onPress, variant = 'bubble' }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const [track, setTrack] = useState(true);
  useEffect(() => {
    setTrack(true);
    const t = setTimeout(() => setTrack(false), 600);
    return () => clearTimeout(t);
  }, [label, colors.surface]);
  return (
    <Marker coordinate={coordinate} anchor={{ x: 0.5, y: 1 }} tracksViewChanges={track} onPress={onPress}>
      <View style={s.pinWrap}>
        {variant === 'point' ? (
          <>
            <View style={[s.pointPill, { backgroundColor: color }]}>
              <Text style={s.pointText}>{label}</Text>
            </View>
            <View style={[s.pointTail, { borderTopColor: color }]} />
          </>
        ) : (
          <View style={s.pinBubble}>
            <Text style={s.pinText} numberOfLines={1}>
              {label}
            </Text>
            {onPress ? <Pencil size={12} color={colors.textSecondary} /> : null}
          </View>
        )}
        <View style={[s.pinDot, { backgroundColor: color }]} />
      </View>
    </Marker>
  );
}

/** Places the customer can pick again: their saved addresses and where their earlier rides went. Real data only. */
export function usePlaceChips({ addresses }) {
  const { user } = useAuth();
  const rides = useAsync(user ? `taxi:rides:recent:${user.id || user.phone || 'me'}` : null, listRides, { enabled: !!user });
  return useMemo(() => {
    const saved = (addresses || [])
      .filter(a => a.lat != null && a.lng != null)
      .map(a => ({ key: `a-${a.id}`, kind: 'saved', label: a.label || 'Saved', text: [a.line1, a.city].filter(Boolean).join(', '), lat: a.lat, lng: a.lng }));
    const seen = new Set(saved.map(p => p.text.toLowerCase()));
    const recent = [];
    for (const r of rides.data || []) {
      const text = (r.extra?.drop || '').trim();
      if (!text || !r.dropLocation || seen.has(text.toLowerCase())) continue;
      seen.add(text.toLowerCase());
      recent.push({ key: `r-${r.id}`, kind: 'recent', label: text.split(',')[0], text, lat: r.dropLocation.lat, lng: r.dropLocation.lng });
      if (recent.length >= 4) break;
    }
    return [...saved, ...recent];
  }, [addresses, rides.data]);
}

/** Saved and recent places as chips; each one fills the destination. */
export function PlaceChips({ places, onPick }) {
  const s = useThemedStyles(makeStyles);
  const v = useVertical('taxi');
  if (!places.length) return null;
  return (
    <View style={s.chips}>
      {places.map(p => {
        const Icon = p.kind === 'recent' ? Clock : /work|office/i.test(p.label) ? Briefcase : /home/i.test(p.label) ? Home : MapPin;
        return (
          <Press key={p.key} feel onPress={() => onPick(p)} style={[s.chip, { backgroundColor: v.tint }]} accessibilityLabel={`Go to ${p.label}`}>
            <Icon size={15} color={v.ink} />
            <Text style={[s.chipText, { color: v.ink }]} numberOfLines={1}>
              {p.label}
            </Text>
          </Press>
        );
      })}
    </View>
  );
}

/** Saved and recent places as a list, one per row with a dashed line between them. Each one fills the destination. */
export function PlaceList({ places, onPick }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  if (!places.length) return null;
  return (
    <View>
      {places.map((p, i) => {
        const Icon = p.kind === 'recent' ? Clock : /work|office/i.test(p.label) ? Briefcase : /home/i.test(p.label) ? Home : MapPin;
        return (
          <Press key={p.key} feel onPress={() => onPick(p)} style={[s.placeRow, i > 0 && { borderTopWidth: 1, borderTopColor: colors.border, borderStyle: 'dashed' }]} accessibilityLabel={`Go to ${p.label}`}>
            <Icon size={20} color={colors.textSecondary} />
            <View style={{ flex: 1 }}>
              <Text style={s.placeLabel} numberOfLines={1}>
                {p.label}
              </Text>
              {p.text ? (
                <Text style={s.placeText} numberOfLines={1}>
                  {p.text}
                </Text>
              ) : null}
            </View>
          </Press>
        );
      })}
    </View>
  );
}

/** One vehicle as a row: its picture, name, how far the nearest one is and when you would arrive, seats, and the fare once the trip is priced. */
export function VehicleListItem({ vehicle, eta, dropAt, fare, tag, available = true, selected = false, onPress }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const sub = [eta != null ? `${eta} min${eta === 1 ? '' : 's'} away` : '', dropAt ? `Drop ${dropAt}` : ''].filter(Boolean).join(' • ');
  return (
    <Press
      feel
      disabled={!available}
      onPress={onPress}
      accessibilityRole="radio"
      accessibilityState={{ checked: selected, disabled: !available }}
      accessibilityLabel={`${vehicle.name}${eta != null ? `, ${eta} minutes away` : ''}${dropAt ? `, drop ${dropAt}` : ''}${fare != null ? `, ${fare} rupees` : ''}${available ? '' : ', not available'}`}
      style={[s.vItem, selected && s.vItemOn, selected && { borderColor: colors.text }, !available && { opacity: 0.5 }]}
    >
      <View style={s.vItemIcon}>
        <VehicleImage vehicle={vehicle} width={64} height={42} />
      </View>
      <View style={{ flex: 1 }}>
        <View style={s.vItemNameRow}>
          <Text style={s.vItemName} numberOfLines={1}>
            {vehicle.name}
          </Text>
          {tag && available ? (
            <View style={[s.vItemTag, { backgroundColor: colors.success + '1F' }]}>
              <Text style={[s.vItemTagText, { color: colors.success }]}>{tag}</Text>
            </View>
          ) : null}
        </View>
        {selected && available && vehicle.desc ? (
          <Text style={s.vItemDesc} numberOfLines={1}>
            {vehicle.desc}
          </Text>
        ) : null}
        <View style={s.vItemSubRow}>
          <Text style={s.vItemSub} numberOfLines={1}>
            {available ? sub || 'Available' : 'Not available for this trip'}
          </Text>
          {available && vehicle.seats ? (
            <>
              <User size={12} color={colors.textSecondary} />
              <Text style={s.vItemSub}>{vehicle.seats}</Text>
            </>
          ) : null}
        </View>
      </View>
      {fare != null ? <Text style={s.vItemFare}>₹{fare}</Text> : null}
    </Press>
  );
}

/** "Explore rides": the ride types as picture tiles; picking one starts a booking with that ride chosen. */
export function ExploreRides({ list, loading, onPick }) {
  const s = useThemedStyles(makeStyles);
  if (!loading && !list.length) return null;
  return (
    <View style={s.explore}>
      <Text style={s.exploreTitle}>Explore rides</Text>
      <View style={s.exploreRow}>
        {loading
          ? [0, 1, 2, 3].map(i => <Skeleton key={i} height={96} rounded={radius.md} style={s.exploreTile} />)
          : list.map(v => (
              <Press key={v.id} feel onPress={() => onPick(v.id)} accessibilityLabel={`Book a ${v.name}`} style={s.exploreTile}>
                <VehicleImage vehicle={v} width={60} height={40} />
                <Text style={s.exploreName} numberOfLines={2}>
                  {v.name}
                </Text>
              </Press>
            ))}
      </View>
    </View>
  );
}

/** The loading state of the vehicle list: the same rows, in the same size, so the sheet does not jump when the fares arrive. */
export function VehicleListSkeleton({ count = 4 }) {
  const s = useThemedStyles(makeStyles);
  return (
    <View style={{ gap: 4 }} accessibilityRole="progressbar" accessibilityLabel="Loading rides">
      {Array.from({ length: count }, (_, i) => (
        <View key={i} style={s.vItem}>
          <View style={s.vItemIcon}>
            <Skeleton width={72} height={44} rounded={radius.sm} />
          </View>
          <View style={{ flex: 1, gap: 8 }}>
            <Skeleton width={110} height={14} rounded={7} />
            <Skeleton width={150} height={11} rounded={6} />
          </View>
          <Skeleton width={44} height={16} rounded={8} />
        </View>
      ))}
    </View>
  );
}

/** The vehicles of a priced trip, one per row. */
export function VehicleList({ list, etas, dropAt, selectedId, fares = {}, available = {}, onPick }) {
  // "Cheapest" is only said when there is a real choice: two or more rides are open and their fares differ.
  const open = list.filter(v => available[v.id] !== false && fares[v.id] != null);
  const lowest = open.length > 1 ? Math.min(...open.map(v => fares[v.id])) : null;
  const cheapest = lowest != null && open.some(v => fares[v.id] > lowest) ? open.find(v => fares[v.id] === lowest)?.id : null;
  return (
    <View style={{ gap: 2 }} accessibilityRole="radiogroup">
      {list.map(v => (
        <VehicleListItem
          key={v.id}
          vehicle={v}
          eta={etas[v.id] ?? null}
          dropAt={dropAt}
          fare={fares[v.id] ?? null}
          tag={v.id === cheapest ? 'Cheapest' : ''}
          available={available[v.id] !== false}
          selected={selectedId === v.id}
          onPress={() => onPick(v.id)}
        />
      ))}
    </View>
  );
}

/** Pickup and destination in two lines with a connector between the dots. The destination line opens the booking screen. */
export function WhereToCard({ pickupText, onOpen, children }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const v = useVertical('taxi');
  return (
    <View style={s.where}>
      <Text style={s.whereTitle}>Where to?</Text>
      <View style={s.route}>
        <View style={s.dots}>
          <View style={[s.dot, { backgroundColor: colors.success }]} />
          <View style={[s.connector, { backgroundColor: colors.border }]} />
          <View style={[s.dot, { backgroundColor: v.color, borderColor: v.dark, borderWidth: 2 }]} />
        </View>
        <View style={{ flex: 1 }}>
          <Press feel onPress={onOpen} style={s.line} accessibilityLabel={`Pickup ${pickupText}`}>
            <Text style={s.lineLabel}>Pickup</Text>
            <Text style={s.lineText} numberOfLines={1}>
              {pickupText}
            </Text>
          </Press>
          <View style={[s.sep, { backgroundColor: colors.borderLight }]} />
          <Press feel onPress={onOpen} style={s.line} accessibilityLabel="Choose your destination">
            <Text style={s.lineLabel}>Destination</Text>
            <View style={s.dest}>
              <Search size={16} color={colors.textSecondary} />
              <Text style={[s.lineText, { color: colors.textSecondary }]}>Search a destination</Text>
            </View>
          </Press>
        </View>
      </View>
      {children}
    </View>
  );
}

/** A small map with the customer's own position. Nothing is shown without a position. */
export function MapStrip({ point, height = 136 }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  if (!point) return null;
  return (
    <View style={[s.mapStrip, { height }]} pointerEvents="none" accessibilityLabel="Map of your location">
      {/* the native map is the heaviest thing on this tab: the tab paints first, the map follows */}
      <Later height={height} delay={250}>
        <MapView
          provider={PROVIDER_GOOGLE}
          style={StyleSheet.absoluteFill}
          initialRegion={{ latitude: point.lat, longitude: point.lng, latitudeDelta: 0.008, longitudeDelta: 0.008 }}
          liteMode
          toolbarEnabled={false}
          showsUserLocation
          showsMyLocationButton={false}
          scrollEnabled={false}
          zoomEnabled={false}
        />
      </Later>
      <View style={s.stripPin}>
        <Float amplitude={3} duration={1100} style={{ alignItems: 'center' }}>
          <View style={[s.pointPill, { backgroundColor: colors.success }]}>
            <Text style={s.pointText}>Pickup Point</Text>
          </View>
          <View style={[s.pointTail, { borderTopColor: colors.success }]} />
        </Float>
        <View style={[s.pinDot, { backgroundColor: colors.success }]} />
      </View>
    </View>
  );
}

/** One vehicle: big icon, its name, ETA (real, from drivers near the pickup) and the fare when a trip has been priced. */
export function VehicleCard({ vehicle, eta, fare, available = true, selected = false, onPress, index = 0, width }) {
  const s = useThemedStyles(makeStyles);
  const v = useVertical('taxi');
  return (
    <Reveal index={index} style={width ? { width } : { flex: 1, minWidth: 100 }}>
      <Press
        feel
        disabled={!available}
        onPress={onPress}
        accessibilityRole="radio"
        accessibilityState={{ checked: selected, disabled: !available }}
        accessibilityLabel={`${vehicle.name}${eta != null ? `, ${eta} minutes away` : ''}${fare != null ? `, ${fare} rupees` : ''}`}
        style={[s.vehicle, selected && { borderColor: v.color, backgroundColor: v.tint, transform: [{ scale: 1.03 }] }, !available && { opacity: 0.5 }]}
      >
        <View style={s.vehicleIcon}>
          <VehicleImage vehicle={vehicle} width={84} height={56} />
        </View>
        <Text style={s.vehicleName} numberOfLines={2}>
          {vehicle.name}
        </Text>
        {eta != null ? <Text style={[s.vehicleEta, { color: v.ink }]}>{eta} min</Text> : vehicle.seats ? <Text style={s.vehicleMeta}>{vehicle.seats} seats</Text> : null}
        {fare != null ? <Text style={s.vehiclePrice}>₹{fare}</Text> : null}
      </Press>
    </Reveal>
  );
}

/** The ETA of the nearest driver for each vehicle type around a point. */
export function useVehicleEtas(vehicles, point) {
  const key = point ? `${point.lat.toFixed(3)},${point.lng.toFixed(3)}:${vehicles.map(v => v.id).join(',')}` : null;
  const req = useAsync(key ? `taxi:etas:${key}` : null, async () => {
    const out = {};
    await Promise.all(vehicles.map(async v => {
      try {
        const n = await nearbyDrivers(point, v.id);
        out[v.id] = n.etaMinutes;
      } catch (_) {
        out[v.id] = null;
      }
    }));
    return out;
  }, { enabled: !!key && vehicles.length > 0 });
  return req.data || {};
}

/** Three or fewer vehicles share the row; more than that scroll sideways at a comfortable width. */
export function VehicleRow({ list, etas, selectedId, fares = {}, available = {}, onPick, onPress }) {
  const s = useThemedStyles(makeStyles);
  const cards = list.map((v, i) => (
    <VehicleCard
      key={v.id}
      index={i}
      vehicle={v}
      width={list.length > 3 ? 136 : undefined}
      eta={etas[v.id] ?? null}
      fare={fares[v.id] ?? null}
      available={available[v.id] !== false}
      selected={selectedId === v.id}
      onPress={onPick ? () => onPick(v.id) : onPress}
    />
  ));
  if (list.length > 3) {
    return (
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.vehicleRow} accessibilityRole="radiogroup">
        {cards}
      </ScrollView>
    );
  }
  return (
    <View style={s.vehicleRow} accessibilityRole="radiogroup">
      {cards}
    </View>
  );
}

/** The whole Rides tab of Home. */
/** The way into parcel delivery: the same pickup and drop, but the thing travelling is a parcel. */
export function ParcelCard({ onPress }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const v = useVertical('taxi');
  return (
    <Press onPress={onPress} accessibilityRole="button" accessibilityLabel="Send a parcel" style={s.parcelCard}>
      <View style={[s.parcelIcon, { backgroundColor: v.tint }]}>
        <Package size={24} color={v.ink} />
      </View>
      <View style={{ flex: 1 }}>
        <Text style={s.parcelTitle}>Send a parcel</Text>
        <Text style={s.parcelSub}>Documents, food, gifts. Picked up and delivered across the city.</Text>
      </View>
      <ChevronRight size={20} color={colors.textSecondary} />
    </Press>
  );
}

// The look of the Rides tab's service area: pastel cards with the picture of what they book. The colours belong to the pictures, so they
// stay the same in light and dark mode (the words on them use INK, never the theme's text colour).
const INK = '#14213D';
// In dark mode each tile is a dark glass card in its own colour (Bike stays the bright one), with a bar of that colour along the bottom.
const GLASS_EDGE = 'rgba(255,255,255,0.14)';
const SERVICE_TILES = [
  { key: 'bikeTaxi', label: 'Bike', art: 'bike', colors: ['#FFF4E5', '#FFE1BC'], edge: '#FFD6A0', dark: { colors: ['#FFD98A', '#F5A524'], edge: 'rgba(255,214,138,0.7)', bar: '#FACC15', ink: INK } },
  { key: 'parcel', label: 'Parcel', art: 'parcel', colors: ['#EEF4FF', '#D9E6FF'], edge: '#C6D8FF', dark: { colors: ['#2347A8', '#0F1838'], edge: 'rgba(96,165,250,0.5)', bar: '#3B82F6', ink: '#FFFFFF' } },
  { key: 'outstation', label: 'Outstation', art: 'car', colors: ['#E9F8EC', '#D2F0DA'], edge: '#BCE6C8', dark: { colors: ['#14604A', '#0A2420'], edge: 'rgba(52,211,153,0.45)', bar: '#10B981', ink: '#FFFFFF' } },
  { key: 'rental', label: 'Rental', art: 'car', colors: ['#F1EDFF', '#DFD8FB'], edge: '#D0C7F6', dark: { colors: ['#5B2BA8', '#1F103A'], edge: 'rgba(167,139,250,0.5)', bar: '#8B5CF6', ink: '#FFFFFF' } },
];

/**
 * The four service cards at the top of the Rides tab: Bike, Parcel, Outstation, Rental. Which are shown is the admin's choice
 * (`services`, from the app config); `onService(key)` does the opening. Outstation and Rental carry a "Soon" mark until they are built.
 */
export function RideServiceTiles({ services, onService }) {
  const s = useThemedStyles(makeStyles);
  const { isDark } = useTheme();
  const on = SERVICE_TILES.filter(t => services?.[t.key] !== false);
  if (!on.length) return null;
  return (
    <View style={s.svcRow} accessibilityRole="menu">
      {on.map(t => {
        const d = isDark ? t.dark : null;
        return (
        <Press key={t.key} feel onPress={() => onService(t.key)} accessibilityRole="button" accessibilityLabel={t.soon ? `${t.label}, coming soon` : t.label} style={s.svcPress}>
          <LinearGradient colors={d ? d.colors : t.colors} start={{ x: 0.2, y: 0 }} end={{ x: 0.8, y: 1 }} style={[s.svcTile, { borderColor: d ? d.edge : t.edge }, d && { shadowColor: d.bar, shadowOpacity: 0.35, shadowRadius: 10 }]}>
            <Image source={RIDE_ART[t.art]} resizeMode="contain" style={s.svcImg} />
            <Text style={[s.svcLabel, d && { color: d.ink }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>{t.label}</Text>
            {d ? <View style={[s.svcBar, { backgroundColor: d.bar }]} /> : null}
            {t.soon ? (
              <View style={s.svcSoon}>
                <Text style={s.svcSoonText}>Soon</Text>
              </View>
            ) : null}
          </LinearGradient>
        </Press>
        );
      })}
    </View>
  );
}

/**
 * The banner shown when the admin has put none under Banners > Rides: the app's own promo, with the car, a route and the way into booking.
 * Admin banners replace it (and slide, with their own words).
 */
export function RidesPromoBanner({ onPress }) {
  const s = useThemedStyles(makeStyles);
  const { colors, isDark } = useTheme();
  const ink = isDark ? colors.text : INK;
  return (
    <LinearGradient colors={isDark ? ['#1B1F2E', '#0D0F18'] : ['#FFF6EA', '#FFE2C2']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={[s.promo, isDark && { borderColor: GLASS_EDGE }]}>
      <Svg style={StyleSheet.absoluteFill} viewBox="0 0 340 132" preserveAspectRatio="xMidYMid slice">
        <Path d="M214 128 L214 78 L226 78 L226 128 Z M228 128 L228 54 L244 54 L244 128 Z M246 128 L246 90 L258 90 L258 128 Z M260 128 L260 66 L276 66 L276 128 Z M278 128 L278 96 L292 96 L292 128 Z M294 128 L294 74 L308 74 L308 128 Z" fill="#7FA6DB" opacity="0.28" />
        <Path d="M170 92 C 196 40, 252 36, 276 52" stroke="#F26A1B" strokeWidth="1.6" strokeDasharray="5 5" fill="none" />
        <Circle cx="170" cy="92" r="3" fill="#F26A1B" />
        <Path d="M276 22 C268 22 262 28 262 36 C262 46 276 58 276 58 C276 58 290 46 290 36 C290 28 284 22 276 22 Z" fill="#F26A1B" />
        <Circle cx="276" cy="36" r="5" fill="#FFFFFF" />
      </Svg>
      <Image source={RIDE_ART.carBanner} resizeMode="contain" style={s.promoCar} />
      <View style={s.promoText}>
        <Text style={[s.promoTitle, { color: ink }]}>Ride Smart</Text>
        <Text style={[s.promoTitle, { color: isDark ? '#FACC15' : '#F26A1B' }]}>Travel More!</Text>
        <Text style={[s.promoSub, { color: ink }]}>From city rides to long trips, we have got you covered.</Text>
        <Press feel onPress={onPress} accessibilityRole="button" accessibilityLabel="Explore services. Plan a ride" style={[s.promoBtn, isDark && { backgroundColor: '#FACC15' }]}>
          <Text style={[s.promoBtnText, isDark && { color: INK }]}>Explore Services</Text>
          <ArrowRight size={14} color={isDark ? INK : '#FFFFFF'} strokeWidth={2.6} />
        </Press>
      </View>
    </LinearGradient>
  );
}

// The Rides banner slides: the app's own pictures on a light or a dark wash, so they follow the theme (an uploaded banner is one fixed picture).
const SLIDES = [
  { key: 'ride', service: null, title: 'Ride Smart', hot: 'Travel More!', sub: 'From city rides to long trips, we have got you covered.', cta: 'Explore Services', art: 'carBanner', light: ['#FFF6EA', '#FFE2C2'], dark: ['#1B1F2E', '#0D0F18'], accentL: '#F26A1B', accentD: '#FACC15' },
  { key: 'parcel', service: 'parcel', title: 'Send a parcel', hot: 'Across the city', sub: 'Pick-up and drop at your door, tracked live.', cta: 'Send now', art: 'parcelBig', light: ['#EDF3FF', '#D6E4FF'], dark: ['#1B2B63', '#0E1530'], accentL: '#1D4ED8', accentD: '#60A5FA' },
  { key: 'bike', service: 'bikeTaxi', title: 'Bike Taxi', hot: 'Beat the traffic', sub: 'Quick and affordable rides, a tap away.', cta: 'Book now', art: 'bikeBig', light: ['#FFF3E4', '#FFE0BB'], dark: ['#2E2813', '#141A2A'], accentL: '#E8590C', accentD: '#FACC15' },
];

function RidesBannerStrip({ services, onOpen, onService }) {
  const s = useThemedStyles(makeStyles);
  const { colors, isDark } = useTheme();
  const [w, setW] = useState(0);
  const [at, setAt] = useState(0);
  const listRef = useRef(null);
  const slides = SLIDES.filter(x => !x.service || services?.[x.service] !== false);
  const touching = useRef(false);
  useEffect(() => {
    if (!w || slides.length < 2) return undefined;
    const t = setInterval(() => {
      if (touching.current) return;
      setAt(cur => {
        const next = (cur + 1) % slides.length;
        listRef.current?.scrollToOffset({ offset: next * w, animated: true });
        return next;
      });
    }, 4500);
    return () => clearInterval(t);
  }, [w, slides.length]);
  const ink = isDark ? colors.text : INK;
  return (
    <View onLayout={e => setW(Math.round(e.nativeEvent.layout.width))}>
      {w ? (
        <FlatList
          ref={listRef}
          data={slides}
          horizontal
          pagingEnabled
          showsHorizontalScrollIndicator={false}
          keyExtractor={x => x.key}
          getItemLayout={(_, i) => ({ length: w, offset: w * i, index: i })}
          onScrollBeginDrag={() => { touching.current = true; }}
          onMomentumScrollEnd={e => { touching.current = false; setAt(Math.round(e.nativeEvent.contentOffset.x / w)); }}
          renderItem={({ item: x }) => {
            const accent = isDark ? x.accentD : x.accentL;
            return (
              <View style={{ width: w }}>
                <Press feel onPress={() => (x.service ? onService(x.service) : onOpen())} accessibilityRole="button" accessibilityLabel={`${x.title}. ${x.hot}. ${x.cta}`}>
                  <LinearGradient colors={isDark ? x.dark : x.light} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={[s.promo, { borderColor: isDark ? GLASS_EDGE : x.light[1] }]}>
                    <Image source={RIDE_ART[x.art]} resizeMode="contain" style={s.promoCar} />
                    <View style={s.promoText}>
                      <Text style={[s.promoTitle, { color: ink }]} numberOfLines={1}>{x.title}</Text>
                      <Text style={[s.promoTitle, { color: accent }]} numberOfLines={1}>{x.hot}</Text>
                      <Text style={[s.promoSub, { color: ink }]} numberOfLines={2}>{x.sub}</Text>
                      <View style={[s.promoBtn, { backgroundColor: isDark ? accent : INK }]}>
                        <Text style={[s.promoBtnText, isDark && { color: INK }]}>{x.cta}</Text>
                        <ArrowRight size={14} color={isDark ? INK : '#FFFFFF'} strokeWidth={2.6} />
                      </View>
                    </View>
                  </LinearGradient>
                </Press>
              </View>
            );
          }}
        />
      ) : <View style={s.promo} />}
      {slides.length > 1 ? (
        <View style={{ flexDirection: 'row', justifyContent: 'center', gap: 6, marginTop: 8 }} accessibilityElementsHidden>
          {slides.map((x, i) => (
            <View key={x.key} style={{ height: 6, width: i === at ? 18 : 6, borderRadius: 3, backgroundColor: i === at ? (isDark ? x.accentD : x.accentL) : colors.border, opacity: i === at ? 1 : 0.6 }} />
          ))}
        </View>
      ) : null}
    </View>
  );
}

const POPULAR = [
  { key: 'bikeTaxi', title: 'Bike Taxi', sub: 'Quick & affordable rides', art: 'bikeBig', colors: ['#FFF3E4', '#FFEACF', '#FFE0BB'], accent: '#E8590C', dark: { colors: ['#D9980F', '#2E2813', '#141A2A'], accent: '#FACC15' } },
  { key: 'parcel', title: 'Parcel', sub: 'Send your parcel anywhere', art: 'parcelBig', colors: ['#EDF3FF', '#E0EBFF', '#D6E4FF'], accent: '#1D4ED8', dark: { colors: ['#2F5BD8', '#1B2B63', '#121A38'], accent: '#60A5FA' } },
];

/** "Popular services": the two ways in that most customers use, as bigger cards with a Book Now button. */
export function PopularServices({ services, onService, onViewAll }) {
  const s = useThemedStyles(makeStyles);
  const { colors, isDark } = useTheme();
  const on = POPULAR.filter(c => services?.[c.key] !== false);
  if (!on.length) return null;
  return (
    <View>
      <View style={s.popHead}>
        <Text style={s.hTitle}>Popular Services</Text>
        <Press onPress={onViewAll} accessibilityRole="button" accessibilityLabel="View all rides" hitSlop={10} style={s.popAll}>
          <Text style={[s.popAllText, { color: colors.primary }]}>View all</Text>
        </Press>
      </View>
      <View style={s.popRow}>
        {on.map(c => {
          const d = isDark ? c.dark : null;
          const accent = d ? d.accent : c.accent;
          return (
          <Press key={c.key} feel onPress={() => onService(c.key)} accessibilityRole="button" accessibilityLabel={`${c.title}. Book now`} style={s.popPress}>
            <LinearGradient
              key={isDark ? 'dark' : 'light'}
              colors={d ? d.colors : c.colors}
              locations={[0, 0.55, 1]} /* same count of colours and stops in both themes: the native gradient ignores a switch from 3 colours to 2 */
              start={{ x: 0, y: 0 }}
              end={{ x: 1, y: 1 }}
              style={[s.popCard, d && { borderWidth: 1, borderColor: GLASS_EDGE, shadowColor: accent, shadowOpacity: 0.3, shadowRadius: 10 }]}
            >
              <View style={s.popArt}>
                <View style={[s.popDisc, d && { backgroundColor: 'rgba(255,255,255,0.08)' }]} />
                <Image source={RIDE_ART[c.art]} resizeMode="contain" style={s.popImg} />
              </View>
              <View style={s.popBody}>
                <Text style={[s.popTitle, d && { color: colors.text }]} numberOfLines={1}>{c.title}</Text>
                <Text style={[s.popSub, d && { color: colors.text, opacity: 0.78 }]} numberOfLines={3}>{c.sub}</Text>
                <View style={[s.popBtn, { borderColor: accent }, d && { backgroundColor: 'rgba(8,10,17,0.55)' }]}>
                  <Text style={[s.popBtnText, { color: accent }]}>Book Now</Text>
                </View>
              </View>
            </LinearGradient>
          </Press>
          );
        })}
      </View>
    </View>
  );
}

/** A suggestion tile (Uber style): flat grey, the ride's picture, its name and how far the nearest one is. */
function SuggestTile({ vehicle, eta, onPress, label, sub }) {
  const s = useThemedStyles(makeStyles);
  const name = label || vehicle?.name;
  return (
    <Press feel onPress={onPress} accessibilityRole="button" accessibilityLabel={`${name}${eta != null ? `, ${eta} minutes away` : ''}`} style={s.sTile}>
      <View style={s.sTileImg}><VehicleImage vehicle={vehicle} width={56} height={36} /></View>
      <Text style={s.sTileName} numberOfLines={2}>{name}</Text>
      <Text style={s.sTileSub} numberOfLines={1}>{eta != null ? `${eta} min` : sub || ' '}</Text>
    </Press>
  );
}

/**
 * The whole Rides tab of Home, laid out like Ola / Uber: a pickup line under the top "Where to?" search, ride suggestions as tiles,
 * recent and saved places as a list, and the map under them.
 */
export default function RidesHome({ pickupText, point, vehicles, places, services, banners, bannersLoading, onOpenBanner, onService, onViewAll, onOpen, onPlace, onPickVehicle }) {
  const s = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  return (
    <View style={{ paddingHorizontal: 16, marginTop: 0, gap: 10 }}>
      <View>
        <Press feel onPress={onOpen} accessibilityLabel={`Pickup ${pickupText}`} style={s.pickLine}>
          <View style={[s.pickDot, { backgroundColor: colors.success }]} />
          <Text style={s.pickText} numberOfLines={1}>Pickup: {pickupText}</Text>
          <ChevronRight size={16} color={colors.textSecondary} />
        </Press>
      </View>

      <RideServiceTiles services={services} onService={onService} />

      <RidesBannerStrip services={services} onOpen={onOpen} onService={onService} />

      <PopularServices services={services} onService={onService} onViewAll={onViewAll || onOpen} />
    </View>
  );
}

const makeStyles = colors =>
  StyleSheet.create({
    pickLine: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 34, paddingHorizontal: 4 },
    pickDot: { width: 10, height: 10, borderRadius: 5 },
    pickText: { flex: 1, fontSize: 13, fontWeight: '500', color: colors.textSecondary },
    whereBar: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, paddingHorizontal: 18, borderRadius: radius.pill, backgroundColor: colors.chipBg },
    whereBarText: { fontSize: 18, fontWeight: '600', color: colors.text },
    hTitle: { fontSize: 16, fontWeight: '600', color: colors.text, marginBottom: 6 },
    svcRow: { flexDirection: 'row', gap: 10 },
    svcPress: { flex: 1 },
    svcTile: { borderRadius: radius.lg, borderWidth: 1, paddingTop: 8, paddingBottom: 7, paddingHorizontal: 6, alignItems: 'center', justifyContent: 'center', gap: 4, height: 80, shadowColor: '#14213D', shadowOpacity: 0.08, shadowRadius: 6, shadowOffset: { width: 0, height: 2 }, elevation: 2 },
    svcImg: { width: '100%', height: 46 },
    svcLabel: { alignSelf: 'stretch', textAlign: 'center', fontSize: 12.5, fontWeight: '700', color: INK },
    svcBar: { position: 'absolute', bottom: 0, alignSelf: 'center', width: 40, height: 3, borderTopLeftRadius: 3, borderTopRightRadius: 3 },
    svcSoon: { position: 'absolute', top: 6, right: 6, paddingHorizontal: 6, paddingVertical: 1, borderRadius: radius.pill, backgroundColor: INK },
    svcSoonText: { fontSize: 9, fontWeight: '700', color: '#FFFFFF' },
    promo: { height: 132, borderRadius: radius.lg, overflow: 'hidden', borderWidth: 1, borderColor: '#FFD9AE' },
    promoCar: { position: 'absolute', right: 0, bottom: 4, width: '50%', height: 70 },
    promoText: { flex: 1, width: '60%', paddingLeft: 14, paddingTop: 12 },
    promoTitle: { fontSize: 20, fontWeight: '800', color: INK, lineHeight: 23 },
    promoSub: { fontSize: 11, color: INK, opacity: 0.8, lineHeight: 15, marginTop: 4 },
    promoBtn: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 6, height: 30, paddingHorizontal: 12, borderRadius: radius.pill, backgroundColor: INK, marginTop: 8 },
    promoBtnText: { fontSize: 12, fontWeight: '700', color: '#FFFFFF' },
    popHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 },
    popAll: { flexDirection: 'row', alignItems: 'center', minHeight: 32 },
    popAllText: { fontSize: 14, fontWeight: '600' },
    popRow: { flexDirection: 'row', gap: 12 },
    popPress: { flex: 1 },
    popCard: { borderRadius: radius.lg, padding: 8, shadowColor: '#14213D', shadowOpacity: 0.08, shadowRadius: 6, shadowOffset: { width: 0, height: 2 }, elevation: 2, flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 100 },
    popArt: { width: 58, height: 76, alignItems: 'center', justifyContent: 'center' },
    popDisc: { position: 'absolute', width: 56, height: 56, borderRadius: 28, backgroundColor: 'rgba(255,255,255,0.55)' },
    popImg: { width: 60, height: 64 },
    popBody: { flex: 1, gap: 3 },
    popTitle: { fontSize: 14, fontWeight: '800', color: INK },
    popSub: { fontSize: 10.5, color: INK, opacity: 0.75, lineHeight: 14 },
    popBtn: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 4, height: 26, paddingHorizontal: 12, borderRadius: radius.pill, borderWidth: 1.2, backgroundColor: 'rgba(255,255,255,0.7)', marginTop: 4 },
    popBtnText: { fontSize: 10.5, fontWeight: '700' },
    sScroll: { marginHorizontal: -16 },
    sRow: { flexDirection: 'row', gap: 10, paddingHorizontal: 16 },
    sTile: { width: 84, alignItems: 'center', gap: 2, paddingVertical: 8, paddingHorizontal: 6, borderRadius: radius.lg, backgroundColor: colors.chipBg },
    sTileImg: { width: 56, height: 38, alignItems: 'center', justifyContent: 'center' },
    sTileName: { fontSize: 12, fontWeight: '600', color: colors.text, textAlign: 'center', minHeight: 30 },
    sTileSub: { fontSize: 11, fontWeight: '400', color: colors.textSecondary },
    chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 },
    chip: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, paddingHorizontal: 14, borderRadius: radius.pill, maxWidth: 190 },
    chipText: { fontSize: 13, fontWeight: '500', flexShrink: 1 },
    where: { backgroundColor: colors.surface, borderRadius: radius.xl, padding: 16, ...shadow },
    whereTitle: { fontSize: 18, fontWeight: '500', color: colors.text, marginBottom: 12 },
    stripPin: { position: 'absolute', left: 0, right: 0, top: '50%', marginTop: -50, alignItems: 'center' },
    route: { flexDirection: 'row', gap: 12 },
    dots: { alignItems: 'center', paddingTop: 22, paddingBottom: 22 },
    dot: { width: 12, height: 12, borderRadius: 6 },
    connector: { width: 2, flex: 1, marginVertical: 3 },
    line: { minHeight: 56, justifyContent: 'center' },
    lineLabel: { fontSize: 12, fontWeight: '500', color: colors.textSecondary },
    lineText: { fontSize: 14, fontWeight: '500', color: colors.text, marginTop: 2 },
    dest: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 2 },
    sep: { height: 1 },
    mapStrip: { borderRadius: radius.xl, overflow: 'hidden', backgroundColor: colors.borderLight },
    vehicleRow: { flexDirection: 'row', gap: 10 },
    vehicle: { alignItems: 'center', gap: 6, padding: 12, borderRadius: radius.lg, borderWidth: 2, borderColor: colors.borderLight, backgroundColor: colors.surface, minHeight: 124 },
    vehicleIcon: { width: 84, height: 56, alignItems: 'center', justifyContent: 'center' },
    vehicleName: { fontSize: 13, fontWeight: '500', color: colors.text, textAlign: 'center' },
    vehicleEta: { fontSize: 12, fontWeight: '500' },
    vehicleMeta: { fontSize: 12, color: colors.textSecondary },
    vehiclePrice: { fontSize: 14, fontWeight: '600', color: colors.text },
    placeRow: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 56, paddingVertical: 8 },
    placeIcon: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
    placeLabel: { fontSize: 13, fontWeight: '500', color: colors.text },
    placeText: { fontSize: 11, fontWeight: '400', color: colors.textSecondary, marginTop: 1 },
    vItem: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 54, paddingVertical: 4, paddingHorizontal: 10, borderRadius: radius.md, borderWidth: 1.5, borderColor: 'transparent', backgroundColor: colors.surface },
    vItemIcon: { width: 64, height: 42, alignItems: 'center', justifyContent: 'center' },
    vItemName: { fontSize: 14, fontWeight: '500', color: colors.text },
    vItemSub: { fontSize: 11, fontWeight: '400', color: colors.textSecondary },
    vItemSubRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 2 },
    pinWrap: { alignItems: 'center' },
    pointPill: { paddingHorizontal: 14, paddingVertical: 7, borderRadius: radius.pill, ...shadow },
    pointText: { fontSize: 12, fontWeight: '500', color: colors.onPrimary },
    pointTail: { width: 0, height: 0, borderLeftWidth: 6, borderRightWidth: 6, borderTopWidth: 7, borderLeftColor: 'transparent', borderRightColor: 'transparent' },
    vItemOn: { ...shadow, paddingVertical: 8 },
    vItemDesc: { fontSize: 12, color: colors.textSecondary, marginTop: 2 },
    vItemNameRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    vItemTag: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: radius.pill },
    vItemTagText: { fontSize: 11, fontWeight: '500' },
    explore: { marginTop: 18 },
    exploreTitle: { fontSize: 15, fontWeight: '500', color: colors.text, marginBottom: 10 },
    exploreRow: { flexDirection: 'row', gap: 8 },
    exploreTile: { flex: 1, minHeight: 96, alignItems: 'center', justifyContent: 'center', gap: 6, paddingVertical: 10, paddingHorizontal: 4, borderRadius: radius.md, backgroundColor: colors.chipBg },
    exploreName: { fontSize: 12, fontWeight: '500', color: colors.text, textAlign: 'center' },
    pinBubble: { flexDirection: 'row', alignItems: 'center', gap: 6, maxWidth: 190, paddingHorizontal: 10, paddingVertical: 6, borderRadius: radius.sm, backgroundColor: colors.surface, ...shadow },
    pinText: { fontSize: 11, fontWeight: '500', color: colors.text, flexShrink: 1 },
    pinDot: { width: 14, height: 14, borderRadius: 7, borderWidth: 3, borderColor: colors.surface, marginTop: 4 },
    vItemFare: { fontSize: 15, fontWeight: '500', color: colors.text },
    parcelCard: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 72, padding: 14, borderRadius: radius.lg, backgroundColor: colors.surface, ...shadow },
    parcelIcon: { width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center' },
    parcelTitle: { fontSize: 16, fontWeight: '600', color: colors.text },
    parcelSub: { fontSize: 12, color: colors.textSecondary, marginTop: 2, lineHeight: 17 },
  });
