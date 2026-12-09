import React, { useEffect, useMemo, useRef } from 'react';
import { View, Text, StyleSheet, Modal } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import MapView, { Marker, Polyline, PROVIDER_GOOGLE } from 'react-native-maps';
import { MapPin, Store, House, Maximize2, ArrowLeft, LocateFixed } from 'lucide-react-native';
import { radius, shadow, useTheme, useThemedStyles } from '../theme';
import Press from './Pressable';
import { useMapStyle, ROUTE_LINE, ROUTE_EDGE } from '../theme/mapStyle';
import { DriverMarker } from './RidesHome';
import GlidingPoint from './GlidingPoint';

/** Decodes a Google encoded polyline into [{ latitude, longitude }]. */
export const decodePolyline = str => {
  if (!str) return [];
  const out = [];
  let i = 0;
  let lat = 0;
  let lng = 0;
  while (i < str.length) {
    let shift = 0;
    let result = 0;
    let b;
    do {
      b = str.charCodeAt(i++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    lat += result & 1 ? ~(result >> 1) : result >> 1;
    shift = 0;
    result = 0;
    do {
      b = str.charCodeAt(i++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    lng += result & 1 ? ~(result >> 1) : result >> 1;
    out.push({ latitude: lat / 1e5, longitude: lng / 1e5 });
  }
  return out;
};

const toCoord = p => (p && Number.isFinite(p.lat) && Number.isFinite(p.lng) ? { latitude: p.lat, longitude: p.lng } : null);

/** A round badge with an icon on the map (the restaurant, the customer's door). The map takes its picture once, shortly after it draws. */
const Badge = ({ color, Icon }) => {
  const s = useThemedStyles(makeStyles);
  return (
    <View style={[s.badge, { backgroundColor: color }]}>
      <Icon size={16} color="#fff" strokeWidth={2.4} />
    </View>
  );
};

function useSnapshot(key) {
  const [track, setTrack] = React.useState(true);
  useEffect(() => {
    setTrack(true);
    const t = setTimeout(() => setTrack(false), 700);
    return () => clearTimeout(t);
  }, [key]);
  return track;
}

function BadgeMarker({ coordinate, color, Icon }) {
  const track = useSnapshot(color);
  return (
    <Marker coordinate={coordinate} anchor={{ x: 0.5, y: 0.5 }} tracksViewChanges={track}>
      <Badge color={color} Icon={Icon} />
    </Marker>
  );
}

const Pin = ({ color }) => {
  const s = useThemedStyles(makeStyles);
  return <View style={[s.pin, { backgroundColor: color }]} />;
};

/**
 * Map for tracking an order or a ride: where it starts (`from`), where it is going (`to`), the courier (`rider`) and,
 * when the server has one, the road between them (`polyline`, encoded). It frames all of them and re-frames as they move.
 * Points are { lat, lng }. With nothing to show it renders a short note instead of an empty map.
 */
export default function LiveMap(props) {
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <TrackMap {...props} onExpand={() => setOpen(true)} />
      {open ? (
        <Modal visible animationType="fade" onRequestClose={() => setOpen(false)} statusBarTranslucent>
          <TrackMap {...props} full onClose={() => setOpen(false)} />
        </Modal>
      ) : null}
    </>
  );
}

function TrackMap({ from, to, rider, riderVehicle, polyline, stops, cars, carVehicle, delivery, height = 200, style, full, onExpand, onClose }) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  // follow: the map re-frames itself as the courier moves; dragging or zooming it by hand pauses that until Recenter
  const [follow, setFollow] = React.useState(true);
  const mapStyle = useMapStyle();
  const s = useThemedStyles(makeStyles);
  const ref = useRef(null);
  const a = toCoord(from);
  const b = toCoord(to);
  const r = toCoord(rider);
  const path = useMemo(() => decodePolyline(polyline), [polyline]);
  const coords = useMemo(() => [a, b, r].filter(Boolean), [a, b, r]);
  const stopCoords = useMemo(() => (stops || []).map(toCoord).filter(Boolean), [stops]);
  // the frame always holds every pin (pickup, drop, stops, courier) and the whole road when there is one
  const frame = useMemo(() => [...path, ...coords, ...stopCoords], [path, coords, stopCoords]);
  // Re-frame only when the box around everything changes (about 1 m). A courier moving inside the box needs no new frame, so the map does not twitch on every GPS update.
  const key = useMemo(() => {
    if (frame.length === 0) return 'none';
    const lats = frame.map(c => c.latitude);
    const lngs = frame.map(c => c.longitude);
    const box = [Math.min(...lats), Math.max(...lats), Math.min(...lngs), Math.max(...lngs)].map(n => n.toFixed(5)).join(',');
    return `${box}#${frame.length}`;
  }, [frame]);

  // Frame everything tightly. The first fit waits for the map to be ready (a fit sent before that is dropped and the map stays zoomed out).
  const fit = useRef(() => {});
  fit.current = () => {
    if (frame.length > 0 && ref.current) {
      const edgePadding = full ? { top: insets.top + 80, right: 48, bottom: insets.bottom + 120, left: 48 } : { top: 40, right: 40, bottom: 32, left: 40 };
      ref.current.fitToCoordinates(frame, { edgePadding, animated: true });
    }
  };
  useEffect(() => {
    if (!follow) return undefined;
    const t = setTimeout(() => fit.current(), 350);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, follow]);
  const recenter = () => setFollow(true);
  const empty = coords.length === 0;

  if (empty) {
    return (
      <View style={full ? [s.empty, s.full] : [s.empty, { height }, style]}>
        <MapPin size={24} color={colors.muted} />
        <Text style={s.emptyText}>The map appears once the location is known.</Text>
        {full ? (
          <Press feel onPress={onClose} accessibilityLabel="Close map" accessibilityRole="button" style={[s.fab, { top: insets.top + 12, left: 16 }]}>
            <ArrowLeft size={22} color={colors.text} />
          </Press>
        ) : null}
      </View>
    );
  }
  const first = coords[0];
  return (
    <View style={full ? s.full : [s.wrap, { height }, style]}>
      <MapView
        ref={ref}
        provider={PROVIDER_GOOGLE}
        style={StyleSheet.absoluteFill}
        initialRegion={{ latitude: first.latitude, longitude: first.longitude, latitudeDelta: 0.01, longitudeDelta: 0.01 }}
        customMapStyle={mapStyle}
        toolbarEnabled={false}
        moveOnMarkerPress={false}
        onMapReady={() => setTimeout(() => fit.current(), 150)}
        onPanDrag={() => follow && setFollow(false)}
        onRegionChangeComplete={(_, d) => { if (d?.isGesture && follow) setFollow(false); }} // pinch-zoom does not fire onPanDrag
        showsCompass={false}
        accessibilityLabel="Live map"
      >
        {/* separate keys: a reused native line keeps its old dash pattern, so the road would be drawn dotted */}
        {path.length > 1 ? (
          <>
            <Polyline key="road-edge" coordinates={path} strokeWidth={9} strokeColor={ROUTE_EDGE} lineJoin="round" lineCap="round" zIndex={1} />
            <Polyline key="road" coordinates={path} strokeWidth={5} strokeColor={ROUTE_LINE} lineJoin="round" lineCap="round" zIndex={2} />
          </>
        ) : delivery && a && b ? (
          // no road from the server yet: a dashed line between the two ends, so the trip still reads as a trip
          <>
            <Polyline key="dash-edge" coordinates={[a, b]} strokeWidth={6} strokeColor={ROUTE_EDGE} lineDashPattern={[10, 10]} zIndex={1} />
            <Polyline key="dash" coordinates={[a, b]} strokeWidth={3} strokeColor={ROUTE_LINE} lineDashPattern={[10, 10]} zIndex={2} />
          </>
        ) : null}
        {a ? (delivery ? <BadgeMarker coordinate={a} color={colors.green} Icon={Store} /> : (
          <Marker coordinate={a} anchor={{ x: 0.5, y: 0.5 }} tracksViewChanges={false}>
            <Pin color={colors.green} />
          </Marker>
        )) : null}
        {b ? (delivery ? <BadgeMarker coordinate={b} color={colors.danger} Icon={House} /> : (
          <Marker coordinate={b} anchor={{ x: 0.5, y: 0.5 }} tracksViewChanges={false}>
            <Pin color={colors.danger} />
          </Marker>
        )) : null}
        {stopCoords.map((c, i) => (
          <Marker key={`stop-${i}`} coordinate={c} anchor={{ x: 0.5, y: 0.5 }} tracksViewChanges={false}>
            <Pin color={colors.text} />
          </Marker>
        ))}
        {(cars || []).map(c => (
          <DriverMarker key={c.id} coordinate={{ latitude: c.lat, longitude: c.lng }} vehicle={carVehicle} />
        ))}
        {r ? (
          riderVehicle ? (
            <DriverMarker coordinate={r} vehicle={riderVehicle} /> // glides by itself
          ) : (
            <GlidingPoint to={r}>
              {at => (
                <Marker coordinate={at} anchor={{ x: 0.5, y: 0.5 }}>
                  <Pin color={colors.primary} />
                </Marker>
              )}
            </GlidingPoint>
          )
        ) : null}
      </MapView>
      {full ? (
        <Press feel onPress={onClose} accessibilityLabel="Close map" accessibilityRole="button" style={[s.fab, { top: insets.top + 12, left: 16 }]}>
          <ArrowLeft size={22} color={colors.text} />
        </Press>
      ) : onExpand ? (
        <Press feel onPress={onExpand} accessibilityLabel="Open full screen map" accessibilityRole="button" style={[s.fabSmall, { top: 8, right: 8 }]}>
          <Maximize2 size={18} color={colors.text} />
        </Press>
      ) : null}
      {!follow ? (
        <Press
          feel
          onPress={recenter}
          accessibilityLabel="Recenter map"
          accessibilityRole="button"
          style={full ? [s.fab, { bottom: insets.bottom + 24, right: 16 }] : [s.fabSmall, { bottom: 8, right: 8 }]}
        >
          <LocateFixed size={full ? 22 : 18} color={colors.primary} />
        </Press>
      ) : null}
    </View>
  );
}

const makeStyles = colors => StyleSheet.create({
  full: { flex: 1, backgroundColor: colors.borderLight },
  fab: { position: 'absolute', width: 48, height: 48, borderRadius: 24, backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center', ...shadow },
  fabSmall: { position: 'absolute', width: 44, height: 44, borderRadius: 22, backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center', ...shadow },
  wrap: { borderRadius: radius.md, overflow: 'hidden', backgroundColor: colors.borderLight },
  badge: { width: 34, height: 34, borderRadius: 17, borderWidth: 3, borderColor: '#fff', alignItems: 'center', justifyContent: 'center' },
  pin: { width: 20, height: 20, borderRadius: 10, borderWidth: 3, borderColor: '#fff' },
  empty: { borderRadius: radius.md, backgroundColor: colors.borderLight, alignItems: 'center', justifyContent: 'center', gap: 8, padding: 16 },
  emptyText: { fontSize: 12, color: colors.textSecondary, textAlign: 'center' },
});
