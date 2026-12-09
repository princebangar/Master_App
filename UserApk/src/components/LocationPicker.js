import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, StyleSheet, ActivityIndicator, FlatList, TextInput, Keyboard, BackHandler } from 'react-native';
import { Portal } from 'react-native-paper';
import MapView, { PROVIDER_GOOGLE } from 'react-native-maps';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, LocateFixed, MapPin, Search } from 'lucide-react-native';
import { radius, shadow, useTheme, useThemedStyles } from '../theme';
import { useMapStyle } from '../theme/mapStyle';
import Press from './Pressable';
import { Btn } from './Kit';
import { getCurrentCoords, reverseGeocode, searchPlaces, INDIA } from '../utils/geo';

/**
 * Full-screen map to choose a place: drag the map under the centre pin, search a place, or jump to the current location.
 * `onPick({ lat, lng, address })` gets the point and the street address found for it (`address` may be null offline).
 * `initial` is { lat, lng } to start on; without it the map opens on the phone's location when allowed.
 *
 * Drawn in the app's own window (Paper Portal, above every screen) and not in a <Modal>: on Android the Google map inside a
 * Modal's separate window let the screen behind show through it.
 */
export default function LocationPicker({ visible, title = 'Choose location', confirmLabel = 'Confirm location', initial, onPick, onClose }) {
  const { colors } = useTheme();
  const mapStyle = useMapStyle();
  const s = useThemedStyles(makeStyles);
  const insets = useSafeAreaInsets();
  const map = useRef(null);
  const [point, setPoint] = useState(initial || null);
  const [address, setAddress] = useState(null);
  const [looking, setLooking] = useState(false);
  const [locating, setLocating] = useState(false);
  const [error, setError] = useState('');
  const [q, setQ] = useState('');
  const [results, setResults] = useState([]);
  const lookSeq = useRef(0);
  // false until the map has been put on a real place (the given one, a search result, the phone's position) or the customer moves it by hand.
  // Before that the map sits on all of India, and its centre must never be offered as "the selected location".
  const placed = useRef(Boolean(initial));

  const lookup = useCallback(async (lat, lng) => {
    const mine = ++lookSeq.current;
    setLooking(true);
    const a = await reverseGeocode(lat, lng);
    if (mine !== lookSeq.current) return;
    setAddress(a);
    setLooking(false);
  }, []);

  const goTo = useCallback(
    (lat, lng) => {
      placed.current = true;
      setPoint({ lat, lng });
      map.current?.animateToRegion({ latitude: lat, longitude: lng, latitudeDelta: 0.005, longitudeDelta: 0.005 }, 400);
      lookup(lat, lng);
    },
    [lookup],
  );

  const locate = useCallback(async () => {
    setLocating(true);
    setError('');
    try {
      const c = await getCurrentCoords('show where you are');
      goTo(c.lat, c.lng);
    } catch (e) {
      placed.current = true; // no position to start from: the customer places the pin by hand
      setError(e.message);
    } finally {
      setLocating(false);
    }
  }, [goTo]);

  useEffect(() => {
    if (!visible) return;
    placed.current = Boolean(initial);
    setQ('');
    setResults([]);
    setError('');
    if (initial) {
      setPoint(initial);
      lookup(initial.lat, initial.lng);
    } else {
      setPoint(null);
      setAddress(null);
      locate();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  // search as the customer types, after a short pause
  useEffect(() => {
    const text = q.trim();
    if (text.length < 3) {
      setResults([]);
      return undefined;
    }
    const t = setTimeout(async () => setResults(await searchPlaces(text, point)), 450);
    return () => clearTimeout(t);
  }, [q, point]);

  // the phone's Back button closes the map, as it did with the Modal
  useEffect(() => {
    if (!visible) return undefined;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      onClose?.();
      return true;
    });
    return () => sub.remove();
  }, [visible, onClose]);

  const region = point
    ? { latitude: point.lat, longitude: point.lng, latitudeDelta: 0.005, longitudeDelta: 0.005 }
    : { ...INDIA, latitudeDelta: 20, longitudeDelta: 20 };

  if (!visible) return null;
  return (
    <Portal>
      <View style={s.root}>
        <MapView
          ref={map}
          provider={PROVIDER_GOOGLE}
          style={StyleSheet.absoluteFill}
          initialRegion={region}
          customMapStyle={mapStyle}
          showsUserLocation
          showsMyLocationButton={false}
          toolbarEnabled={false}
          onRegionChangeComplete={(r, g) => {
            if (!placed.current && !g?.isGesture) return; // the map's own first frame over India is not a choice
            placed.current = true;
            setPoint({ lat: r.latitude, lng: r.longitude });
            lookup(r.latitude, r.longitude);
          }}
        />
        <View pointerEvents="none" style={s.pinWrap}>
          <MapPin size={40} color={colors.primary} fill={colors.primaryLight} />
        </View>

        <View style={[s.top, { paddingTop: insets.top + 8 }]}>
          <View style={s.topRow}>
            <Press onPress={onClose} accessibilityLabel="Close map" style={s.back}>
              <ArrowLeft size={22} color={colors.text} />
            </Press>
            <Text style={s.title} accessibilityRole="header">
              {title}
            </Text>
          </View>
          <View style={s.search}>
            <Search size={18} color={colors.muted} />
            <TextInput
              value={q}
              onChangeText={setQ}
              placeholder="Search area, street or landmark"
              placeholderTextColor={colors.muted}
              returnKeyType="search"
              style={s.searchInput}
              accessibilityLabel="Search for a place"
            />
          </View>
          {results.length > 0 ? (
            <FlatList
              keyboardShouldPersistTaps="handled"
              data={results}
              keyExtractor={r => r.id}
              style={s.results}
              renderItem={({ item }) => (
                <Press
                  onPress={() => {
                    setQ('');
                    setResults([]);
                    Keyboard.dismiss(); // the keyboard would hide the Confirm button
                    goTo(item.lat, item.lng);
                  }}
                  accessibilityLabel={item.text}
                  style={s.result}
                >
                  <MapPin size={18} color={colors.textSecondary} />
                  <View style={{ flex: 1 }}>
                    <Text style={s.resultTitle} numberOfLines={1}>
                      {item.title}
                    </Text>
                    <Text style={s.resultText} numberOfLines={2}>
                      {item.text}
                    </Text>
                  </View>
                </Press>
              )}
            />
          ) : null}
        </View>

        <Press onPress={locate} disabled={locating} accessibilityLabel="Use my current location" style={[s.locate, { bottom: insets.bottom + 210 }]}>
          {locating ? <ActivityIndicator color={colors.primary} /> : <LocateFixed size={22} color={colors.primary} />}
        </Press>

        <View style={[s.sheet, { paddingBottom: insets.bottom + 14 }]}>
          <Text style={s.sheetLabel}>Selected location</Text>
          {looking ? (
            <Text style={s.sheetText}>Finding the address…</Text>
          ) : address ? (
            <Text style={s.sheetText} numberOfLines={3}>
              {address.text}
            </Text>
          ) : (
            <Text style={s.sheetText}>{point ? 'Address not found for this spot. You can still use it.' : 'Move the map to choose a spot.'}</Text>
          )}
          {error ? (
            <Text style={s.error} accessibilityLiveRegion="polite">
              {error}
            </Text>
          ) : null}
          <Btn title={confirmLabel} disabled={!point || looking} onPress={() => point && onPick({ lat: point.lat, lng: point.lng, address })} style={{ marginTop: 14 }} />
        </View>
      </View>
    </Portal>
  );
}

const makeStyles = colors => StyleSheet.create({
  root: { ...StyleSheet.absoluteFill, backgroundColor: colors.bg },
  pinWrap: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center', paddingBottom: 40 },
  top: { position: 'absolute', top: 0, left: 0, right: 0, paddingHorizontal: 12 },
  topRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  back: { width: 44, height: 44, borderRadius: 22, backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center', ...shadow },
  title: { fontSize: 18, fontWeight: '600', color: colors.text, flex: 1 },
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 8,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: 14,
    height: 46,
  },
  searchInput: { flex: 1, paddingVertical: 0, fontSize: 14, color: colors.text },
  results: { maxHeight: 260, marginTop: 4, backgroundColor: colors.surface, borderRadius: radius.md, ...shadow },
  result: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12, minHeight: 56 },
  resultTitle: { fontSize: 14, fontWeight: '600', color: colors.text },
  resultText: { fontSize: 12, color: colors.textSecondary },
  locate: { position: 'absolute', right: 16, width: 48, height: 48, borderRadius: 24, backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center', ...shadow },
  sheet: { position: 'absolute', left: 0, right: 0, bottom: 0, backgroundColor: colors.surface, borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl, padding: 16, ...shadow },
  sheetLabel: { fontSize: 12, color: colors.textSecondary },
  sheetText: { fontSize: 14, fontWeight: '600', color: colors.text, marginTop: 4, minHeight: 40 },
  error: { fontSize: 12, color: colors.danger, marginTop: 8 },
});
