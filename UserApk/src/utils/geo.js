import { Platform, PermissionsAndroid, Linking, Alert } from 'react-native';
import Geolocation from '@react-native-community/geolocation';
import { publicApi, qs } from '../api/client';
import { trackLocationAsk } from './startup';

const NOMINATIM = 'https://nominatim.openstreetmap.org';
const HEADERS = { 'Accept-Language': 'en', 'User-Agent': 'SuperAppCustomer/1.0' };

/** Where the map starts when there is no fix yet (centre of India, zoomed out). */
export const INDIA = { latitude: 22.9734, longitude: 78.6569 };

const getPosition = options =>
  new Promise((resolve, reject) => {
    Geolocation.getCurrentPosition(resolve, reject, options);
  });

/**
 * Current GPS fix as { lat, lng }. Throws an Error whose message the customer can act on.
 * `purpose` completes "Location permission is needed to ...".
 */
export async function getCurrentCoords(purpose = 'use your location', opts = {}) {
  if (!Geolocation || typeof Geolocation.getCurrentPosition !== 'function') {
    throw new Error('Location is not available in this build of the app.');
  }
  if (Platform.OS === 'android') {
    const g = await trackLocationAsk(PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION));
    if (g === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN) {
      throw new Error('Location permission is blocked. Open Settings > Apps > Aodo > Permissions and allow location.');
    }
    if (g !== PermissionsAndroid.RESULTS.GRANTED) {
      throw new Error(`Location permission is needed to ${purpose}.`);
    }
  }
  let pos;
  if (opts.fast) {
    // Network/last-known location comes back in 1-3 s; the precise GPS fix below is only the fallback.
    try {
      // at most 30 s old (a bike covers kilometres in minutes) and sharp enough to be a pickup; otherwise the precise fix below
      pos = await getPosition({ enableHighAccuracy: false, timeout: 4000, maximumAge: 30000 });
      if (!(pos.coords.accuracy > (opts.maxAccuracy || 100))) return { lat: pos.coords.latitude, lng: pos.coords.longitude };
      pos = undefined;
    } catch (_) {
      pos = undefined;
    }
  }
  try {
    pos = await getPosition({ enableHighAccuracy: true, timeout: 12000, maximumAge: 10000 });
  } catch (first) {
    // Indoors: a precise GPS fix can time out, so retry with network location.
    try {
      pos = await getPosition({ enableHighAccuracy: false, timeout: 15000, maximumAge: 60000 });
    } catch (e) {
      if (e?.code === 1) throw new Error(`Location permission is needed to ${purpose}.`);
      if (e?.code === 2) {
        if (Platform.OS === 'android') {
          Alert.alert('Turn on location', "Your phone's location (GPS) is switched off. Turn it on to use your position.", [
            { text: 'Cancel', style: 'cancel' },
            {
              text: 'Open settings',
              onPress: () =>
                Linking.sendIntent('android.settings.LOCATION_SOURCE_SETTINGS').catch(() => Linking.openSettings()),
            },
          ]);
        }
        throw new Error('Location is turned off. Switch on GPS and try again.');
      }
      throw new Error('Could not get your location. Go near a window or open area, make sure GPS is on, and try again.');
    }
  }
  return { lat: pos.coords.latitude, lng: pos.coords.longitude };
}

const parts = a => ({
  city: a?.city || a?.town || a?.village || a?.municipality || a?.suburb || a?.county || a?.state_district || '',
  state: a?.state || '',
  pincode: (a?.postcode || '').replace(/\D/g, '').slice(0, 6),
  area: a?.suburb || a?.neighbourhood || a?.city_district || a?.quarter || '',
  road: [a?.house_number, a?.road].filter(Boolean).join(' '),
});

/**
 * The address at a point: { text, city, state, pincode, area, road }, or null if it cannot be looked up.
 * The server asks Google (street level: "17C, New Palasia, Indore"); OpenStreetMap, which is thin on Indian streets, is the fallback.
 */
export async function reverseGeocode(lat, lng) {
  try {
    const d = await publicApi(`/geo/reverse${qs({ lat, lng })}`);
    if (d?.found) return { text: d.text, city: d.city, state: d.state, pincode: d.pincode, area: d.area, road: d.road };
  } catch (_) {
    // fall through to OpenStreetMap
  }
  try {
    const r = await fetch(`${NOMINATIM}/reverse?format=jsonv2&addressdetails=1&zoom=18&lat=${lat}&lon=${lng}`, { headers: HEADERS });
    const j = await r.json();
    return j?.address ? { text: j.display_name || '', ...parts(j.address) } : null;
  } catch (_) {
    return null;
  }
}

const NEAR_BOX = 0.4; // degrees, about 45 km each way: "near the customer" for a place search
const kmBetween = (a, b) => Math.hypot((a.lat - b.lat) * 111, (a.lng - b.lng) * 111 * Math.cos((a.lat * Math.PI) / 180));

/**
 * Places matching a typed text, in India: [{ id, title, text, lat, lng }].
 * With `near` ({ lat, lng }, the customer's pickup or position) the places around it come first, nearest first: "Vijay Nagar" typed
 * in Indore gives the Vijay Nagar of Indore, not Jabalpur's. Only if nothing is found around, places elsewhere in India are shown.
 */
export async function searchPlaces(q, near) {
  const text = String(q || '').trim();
  if (text.length < 2) return [];
  const has0 = !!near && Number.isFinite(near.lat) && Number.isFinite(near.lng);
  // the server asks Google (landmarks, shops, half-typed words, around the customer); OpenStreetMap below is the fallback
  try {
    const g = await publicApi(`/geo/search${qs({ q: text, lat: has0 ? near.lat : undefined, lng: has0 ? near.lng : undefined })}`);
    if (g?.ok && g.results?.length) return g.results.slice(0, 6);
    if (g?.ok && text.length < 3) return [];
  } catch (_) {
    // fall through to OpenStreetMap
  }
  if (text.length < 3) return [];
  const has = !!near && Number.isFinite(near.lat) && Number.isFinite(near.lng);
  const view = has ? `&viewbox=${near.lng - NEAR_BOX},${near.lat + NEAR_BOX},${near.lng + NEAR_BOX},${near.lat - NEAR_BOX}` : '';
  const ask = async extra => {
    try {
      const r = await fetch(`${NOMINATIM}/search?format=jsonv2&addressdetails=1&limit=6&countrycodes=in${view}${extra}&q=${encodeURIComponent(text)}`, { headers: HEADERS });
      const list = await r.json();
      return (Array.isArray(list) ? list : []).map(x => ({
        id: String(x.place_id),
        title: (x.display_name || '').split(',')[0],
        text: x.display_name || '',
        lat: Number(x.lat),
        lng: Number(x.lon),
      }));
    } catch (_) {
      return [];
    }
  };
  if (!has) return ask('');
  const byDistance = list => [...list].sort((x, y) => kmBetween(near, x) - kmBetween(near, y));
  const local = await ask('&bounded=1');
  if (local.length) return byDistance(local);
  return byDistance(await ask('')); // nothing around: the viewbox only prefers, so the rest of India follows, nearest first
}
