import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Keyboard, Modal, StatusBar, StyleSheet, TouchableOpacity, View } from 'react-native';
import AppText, { AppTextInput } from './AppText';
import { WebView } from 'react-native-webview';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, Check, ChevronRight, LocateFixed, MapPin, Search, X } from 'lucide-react-native';
import { useTheme } from '../theme';
import { useAppConfig } from '../context/AppConfigContext';
import { getCurrentCoords } from '../utils/location';
import { fs, fw } from '../theme/typography';
import { ToastOverlay } from '../context/ToastContext';

const NOMINATIM = 'https://nominatim.openstreetmap.org';
const HEADERS = { 'Accept-Language': 'en', 'User-Agent': 'SuperAppPartner/1.0' };
const INDIA = { latitude: 22.9734, longitude: 78.6569 };

const placeParts = a => ({
  city: a?.city || a?.town || a?.village || a?.municipality || a?.suburb || a?.county || a?.state_district || '',
  state: a?.state || '',
  pincode: (a?.postcode || '').replace(/\D/g, '').slice(0, 6),
});

/** Address of a point: { text, city, state, pincode }, or null when it cannot be looked up. */
export const reverseGeocode = async (latitude, longitude) => {
  try {
    const r = await fetch(`${NOMINATIM}/reverse?format=jsonv2&addressdetails=1&zoom=18&lat=${latitude}&lon=${longitude}`, { headers: HEADERS });
    const j = await r.json();
    return j?.address ? { text: j.display_name || '', ...placeParts(j.address) } : null;
  } catch (e) {
    return null;
  }
};

/** The chosen location shown on the form: map icon, address and coordinates; tap to change it. */
export function LocationSummary({ latitude, longitude, address, onPress }) {
  const { colors } = useTheme();
  if (latitude == null) return null;
  return (
    <TouchableOpacity
      onPress={onPress}
      activeOpacity={0.8}
      accessibilityRole="button"
      accessibilityLabel="Selected location, tap to change"
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        padding: 12,
        marginBottom: 12,
        borderRadius: 16,
        borderWidth: 1,
        borderColor: colors.primary,
        backgroundColor: colors.primaryLight,
      }}
    >
      <View style={{ width: 44, height: 44, borderRadius: 14, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' }}>
        <MapPin color="#FFFFFF" size={22} />
      </View>
      <View style={{ flex: 1, marginLeft: 12 }}>
        <AppText style={{ color: colors.text, fontSize: fs.body, fontWeight: fw.semibold }} numberOfLines={2}>
          {address || 'Location pinned on map'}
        </AppText>
        <AppText style={{ color: colors.textSecondary, fontSize: fs.label, marginTop: 3 }}>
          {Number(latitude).toFixed(5)}, {Number(longitude).toFixed(5)}
        </AppText>
      </View>
      <ChevronRight color={colors.textMuted} size={20} />
    </TouchableOpacity>
  );
}

/** OpenStreetMap page with a fixed pin in the middle: drag the map and the pin's position is reported back. */
const buildHtml = ({ latitude, longitude }, zoom, pin) => `<!doctype html><html><head>
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no">
<link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css"/>
<style>
html,body,#map{height:100%;margin:0;background:#e5e7eb}
.pin{position:absolute;left:50%;top:50%;width:0;height:0;z-index:1000;pointer-events:none}
.pin svg{position:absolute;left:-19px;top:-48px;filter:drop-shadow(0 3px 3px rgba(0,0,0,.35))}
.leaflet-control-attribution{font-size:9px}
</style></head><body><div id="map"></div>
<div class="pin"><svg width="38" height="48" viewBox="0 0 38 48"><path d="M19 0C8.5 0 0 8.3 0 18.6 0 32 19 48 19 48s19-16 19-29.4C38 8.3 29.5 0 19 0z" fill="${pin}"/><circle cx="19" cy="18" r="7" fill="#fff"/></svg></div>
<script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
<script>
var map=L.map('map',{zoomControl:false}).setView([${latitude},${longitude}],${zoom});
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,attribution:'&copy; OpenStreetMap'}).addTo(map);
function send(){var c=map.getCenter();window.ReactNativeWebView.postMessage(JSON.stringify({lat:c.lat,lng:c.lng}));}
map.on('moveend',send);send();
</script></body></html>`;

/** The same picker on Google Maps (the platform's key from Master settings > Map APIs). It answers to the same `map.setView` and reports the same messages. */
const buildGoogleHtml = ({ latitude, longitude }, zoom, pin, key) => `<!doctype html><html><head>
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no">
<style>
html,body,#g{height:100%;margin:0;background:#e5e7eb}
.pin{position:absolute;left:50%;top:50%;width:0;height:0;z-index:1000;pointer-events:none}
.pin svg{position:absolute;left:-19px;top:-48px;filter:drop-shadow(0 3px 3px rgba(0,0,0,.35))}
</style></head><body><div id="g"></div>
<div class="pin"><svg width="38" height="48" viewBox="0 0 38 48"><path d="M19 0C8.5 0 0 8.3 0 18.6 0 32 19 48 19 48s19-16 19-29.4C38 8.3 29.5 0 19 0z" fill="${pin}"/><circle cx="19" cy="18" r="7" fill="#fff"/></svg></div>
<script>
var map={setView:function(ll,z){if(window.gm){gm.setCenter({lat:ll[0],lng:ll[1]});gm.setZoom(z);}}};
function send(){if(!window.gm)return;var c=gm.getCenter();window.ReactNativeWebView.postMessage(JSON.stringify({lat:c.lat(),lng:c.lng()}));}
window.initMap=function(){window.gm=new google.maps.Map(document.getElementById('g'),{center:{lat:${latitude},lng:${longitude}},zoom:${zoom},disableDefaultUI:true,gestureHandling:'greedy',clickableIcons:false});
gm.addListener('idle',send);send();};
window.gm_authFailure=function(){window.ReactNativeWebView.postMessage(JSON.stringify({keyfail:true}));};
</script>
<script async src="https://maps.googleapis.com/maps/api/js?key=${key}&callback=initMap"></script>
</body></html>`;

/**
 * Full-screen map to place the store: search by typing an address, use the phone's GPS, or drag the map under the pin.
 * `onConfirm({ latitude, longitude, city, state, pincode })` is called with the pin position and its address.
 */
export default function MapPicker({ visible, initial, title = 'Set Location', onClose, onConfirm }) {
  const { colors, isDark } = useTheme();
  const insets = useSafeAreaInsets();
  const { mapsApiKey } = useAppConfig();
  const [keyRejected, setKeyRejected] = useState(false);
  const gKey = /^[A-Za-z0-9_-]{20,80}$/.test(mapsApiKey || '') && !keyRejected ? mapsApiKey : '';
  const web = useRef(null);
  const [center, setCenter] = useState(initial || INDIA);
  const [place, setPlace] = useState(null); // reverse-geocoded address of the pin
  const [placeBusy, setPlaceBusy] = useState(false);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState(null); // null = no search yet
  const [searching, setSearching] = useState(false);
  const [locating, setLocating] = useState(false);
  const [error, setError] = useState('');
  const [confirming, setConfirming] = useState(false);
  const reqId = useRef(0);

  // The page is built once per opening; later moves go through injectJavaScript so the map never reloads.
  const html = useMemo(
    () => (visible ? (gKey ? buildGoogleHtml(initial || INDIA, initial ? 17 : 5, colors.primary, gKey) : buildHtml(initial || INDIA, initial ? 17 : 5, colors.primary)) : ''),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [visible, colors.primary, gKey],
  );

  useEffect(() => {
    if (!visible) return;
    setCenter(initial || INDIA);
    setPlace(null);
    setQuery('');
    setResults(null);
    setError('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  const moveTo = useCallback((latitude, longitude, zoom = 17) => {
    web.current?.injectJavaScript(`map.setView([${latitude},${longitude}],${zoom});true;`);
  }, []);

  // Look up the address once the pin has rested (Nominatim allows about one request a second).
  useEffect(() => {
    if (!visible) return undefined;
    const id = ++reqId.current;
    setPlaceBusy(true);
    const t = setTimeout(async () => {
      const p = await reverseGeocode(center.latitude, center.longitude);
      if (id === reqId.current) {
        setPlace(p);
        setPlaceBusy(false);
      }
    }, 700);
    return () => clearTimeout(t);
  }, [center, visible]);

  const search = async () => {
    const q = query.trim();
    if (q.length < 2) return;
    Keyboard.dismiss();
    setSearching(true);
    setError('');
    try {
      const r = await fetch(`${NOMINATIM}/search?format=jsonv2&addressdetails=1&limit=6&countrycodes=in&q=${encodeURIComponent(q)}`, { headers: HEADERS });
      const j = await r.json();
      setResults(Array.isArray(j) ? j : []);
    } catch (e) {
      setResults(null);
      setError('Could not search right now. Check your internet and try again.');
    } finally {
      setSearching(false);
    }
  };

  const pickResult = item => {
    setResults(null);
    setQuery(item.display_name.split(',').slice(0, 2).join(','));
    moveTo(parseFloat(item.lat), parseFloat(item.lon));
  };

  const useMyLocation = async () => {
    setLocating(true);
    setError('');
    try {
      const c = await getCurrentCoords('show your position on the map');
      moveTo(c.latitude, c.longitude);
    } catch (e) {
      setError(e.message);
    } finally {
      setLocating(false);
    }
  };

  const confirm = async () => {
    setConfirming(true);
    const p = place || (await reverseGeocode(center.latitude, center.longitude));
    setConfirming(false);
    onConfirm({
      latitude: Number(center.latitude.toFixed(6)),
      longitude: Number(center.longitude.toFixed(6)),
      address: p?.text || '',
      city: p?.city || '',
      state: p?.state || '',
      pincode: p?.pincode || '',
    });
  };

  const onMessage = e => {
    try {
      const m = JSON.parse(e.nativeEvent.data);
      if (m.keyfail) { setKeyRejected(true); return; } // Google refused the key: the free map below keeps the screen usable
      if (typeof m.lat === 'number' && typeof m.lng === 'number') setCenter({ latitude: m.lat, longitude: m.lng });
    } catch (err) {}
  };

  return (
    <Modal visible={visible} animationType="slide" statusBarTranslucent navigationBarTranslucent onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: colors.bg }}>
        <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} backgroundColor="transparent" translucent />

        {/* Map fills the screen; the controls float over it */}
        {!!html && (
          <WebView
            ref={web}
            originWhitelist={['*']}
            source={{ html, baseUrl: 'https://localhost' }}
            onMessage={onMessage}
            style={StyleSheet.absoluteFill}
            javaScriptEnabled
            domStorageEnabled
            setSupportMultipleWindows={false}
            overScrollMode="never"
            androidLayerType="hardware"
          />
        )}

        {/* Top: back + search */}
        <View style={{ position: 'absolute', top: 0, left: 0, right: 0, paddingTop: insets.top + 8, paddingHorizontal: 12 }}>
          <View style={[styles.searchRow, { backgroundColor: colors.cardBg, borderColor: colors.cardBorder }]}>
            <TouchableOpacity onPress={onClose} hitSlop={10} style={styles.iconBtn} accessibilityLabel="Close map">
              <ArrowLeft color={colors.text} size={22} />
            </TouchableOpacity>
            <AppTextInput
              value={query}
              onChangeText={t => {
                setQuery(t);
                if (results) setResults(null);
              }}
              onSubmitEditing={search}
              placeholder="Search area, street or landmark"
              placeholderTextColor={colors.textMuted}
              returnKeyType="search"
              style={{ flex: 1, color: colors.text, fontSize: fs.cardTitle, paddingVertical: 12 }}
            />
            {!!query && (
              <TouchableOpacity onPress={() => { setQuery(''); setResults(null); }} hitSlop={10} style={styles.iconBtn}>
                <X color={colors.textMuted} size={18} />
              </TouchableOpacity>
            )}
            <TouchableOpacity onPress={search} style={[styles.searchBtn, { backgroundColor: colors.primary }]} accessibilityLabel="Search">
              {searching ? <ActivityIndicator size="small" color="#FFFFFF" /> : <Search color="#FFFFFF" size={18} />}
            </TouchableOpacity>
          </View>

          {results && (
            <View style={[styles.results, { backgroundColor: colors.cardBg, borderColor: colors.cardBorder }]}>
              {results.length === 0 ? (
                <AppText style={{ color: colors.textSecondary, padding: 14, fontSize: fs.body }}>No places found. Try a nearby area or landmark.</AppText>
              ) : (
                <FlatList
                  data={results}
                  keyboardShouldPersistTaps="handled"
                  keyExtractor={i => String(i.place_id)}
                  ItemSeparatorComponent={() => <View style={{ height: 1, backgroundColor: colors.border }} />}
                  renderItem={({ item }) => (
                    <TouchableOpacity onPress={() => pickResult(item)} style={styles.resultRow} activeOpacity={0.7}>
                      <MapPin color={colors.primary} size={18} />
                      <AppText style={{ flex: 1, color: colors.text, fontSize: fs.body, marginLeft: 10 }} numberOfLines={2}>{item.display_name}</AppText>
                    </TouchableOpacity>
                  )}
                />
              )}
            </View>
          )}
        </View>

        {/* Bottom: my location + address + confirm */}
        <View style={{ position: 'absolute', left: 0, right: 0, bottom: 0, paddingHorizontal: 12, paddingBottom: insets.bottom + 12 }}>
          <TouchableOpacity
            onPress={useMyLocation}
            disabled={locating}
            style={[styles.fab, { backgroundColor: colors.cardBg, borderColor: colors.cardBorder }]}
            accessibilityLabel="Use my current location"
          >
            {locating ? <ActivityIndicator size="small" color={colors.primary} /> : <LocateFixed color={colors.primary} size={22} />}
          </TouchableOpacity>

          <View style={[styles.sheet, { backgroundColor: colors.cardBg, borderColor: colors.cardBorder }]}>
            <AppText style={{ color: colors.textMuted, fontSize: fs.label, fontWeight: fw.semibold, letterSpacing: 0.6 }}>{title}</AppText>
            <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 6, minHeight: 38 }}>
              <MapPin color={colors.primary} size={20} />
              {placeBusy && !place ? (
                <AppText style={{ flex: 1, color: colors.textSecondary, fontSize: fs.body, marginLeft: 8 }}>Finding address…</AppText>
              ) : (
                <AppText style={{ flex: 1, color: colors.text, fontSize: fs.body, fontWeight: fw.semibold, marginLeft: 8 }} numberOfLines={2}>
                  {place?.text || `${center.latitude.toFixed(5)}, ${center.longitude.toFixed(5)}`}
                </AppText>
              )}
            </View>
            {!!error && <AppText style={{ color: colors.danger, fontSize: fs.secondary, marginTop: 6 }}>{error}</AppText>}
            <AppText style={{ color: colors.textMuted, fontSize: fs.label, marginTop: 6 }}>Drag the map so the pin sits exactly on your entrance.</AppText>
            <TouchableOpacity
              onPress={confirm}
              disabled={confirming}
              activeOpacity={0.85}
              style={[styles.confirm, { backgroundColor: colors.primary }]}
            >
              {confirming ? <ActivityIndicator color="#FFFFFF" /> : (
                <>
                  <Check color="#FFFFFF" size={18} />
                  <AppText style={{ color: '#FFFFFF', fontSize: fs.section, fontWeight: fw.semibold, marginLeft: 8 }}>Confirm location</AppText>
                </>
              )}
            </TouchableOpacity>
          </View>
        </View>
      </View>
      <ToastOverlay />
    </Modal>
  );
}

const styles = StyleSheet.create({
  searchRow: { flexDirection: 'row', alignItems: 'center', borderRadius: 16, borderWidth: 1, paddingLeft: 4, paddingRight: 6, elevation: 6, shadowColor: '#000', shadowOpacity: 0.15, shadowRadius: 10, shadowOffset: { width: 0, height: 4 } },
  iconBtn: { width: 36, height: 40, alignItems: 'center', justifyContent: 'center' },
  searchBtn: { width: 38, height: 38, borderRadius: 12, alignItems: 'center', justifyContent: 'center', marginLeft: 4 },
  results: { marginTop: 8, borderRadius: 16, borderWidth: 1, maxHeight: 260, overflow: 'hidden', elevation: 6 },
  resultRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 14, paddingVertical: 12 },
  fab: { alignSelf: 'flex-end', width: 48, height: 48, borderRadius: 24, borderWidth: 1, alignItems: 'center', justifyContent: 'center', marginBottom: 10, elevation: 6 },
  sheet: { borderRadius: 22, borderWidth: 1, padding: 16, elevation: 8, shadowColor: '#000', shadowOpacity: 0.18, shadowRadius: 14, shadowOffset: { width: 0, height: 6 } },
  confirm: { marginTop: 12, height: 50, borderRadius: 16, alignItems: 'center', justifyContent: 'center', flexDirection: 'row' },
});
