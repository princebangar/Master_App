import { Linking, Platform, PermissionsAndroid } from 'react-native';
import { Alert } from '../components/AppAlert';
import Geolocation from '@react-native-community/geolocation';

const getPosition = options =>
  new Promise((resolve, reject) => {
    Geolocation.getCurrentPosition(resolve, reject, options);
  });

/**
 * Current GPS fix as { latitude, longitude }. Throws an Error with a message the user can act on.
 * `purpose` fills the permission message, e.g. "place your restaurant on the map".
 */
export async function getCurrentCoords(purpose = 'use your location') {
  if (!Geolocation || typeof Geolocation.getCurrentPosition !== 'function') {
    throw new Error('Location module is not installed in this app build. Rebuild the app and try again.');
  }

  if (Platform.OS === 'android') {
    const g = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION);
    if (g === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN) {
      throw new Error('Location permission is blocked. Open Settings > Apps > this app > Permissions and allow location.');
    }
    if (g !== PermissionsAndroid.RESULTS.GRANTED) {
      throw new Error(`Location permission is needed to ${purpose}.`);
    }
  }

  let pos;
  try {
    pos = await getPosition({ enableHighAccuracy: true, timeout: 12000, maximumAge: 10000 });
  } catch (first) {
    // Indoors / emulator: a precise GPS fix can time out, so retry with network location.
    try {
      pos = await getPosition({ enableHighAccuracy: false, timeout: 15000, maximumAge: 60000 });
    } catch (e) {
      // 1 = denied, 2 = unavailable (GPS off), 3 = timeout
      if (e?.code === 1) throw new Error(`Location permission is needed to ${purpose}.`);
      if (e?.code === 2) {
        if (Platform.OS === 'android') {
          Alert.alert(
            'Turn on Location',
            'Your phone\'s Location (GPS) is switched off. Turn it on to capture your exact position.',
            [
              { text: 'Cancel', style: 'cancel' },
              { text: 'Open Settings', onPress: () => Linking.sendIntent('android.settings.LOCATION_SOURCE_SETTINGS').catch(() => Linking.openSettings()) },
            ],
          );
        }
        throw new Error('Location is turned off. Switch on GPS in your phone and try again.');
      }
      throw new Error('Could not get your location. Go near a window or open area, make sure GPS is on, and try again.');
    }
  }
  return { latitude: pos.coords.latitude, longitude: pos.coords.longitude, accuracy: pos.coords.accuracy };
}

/**
 * Follow the rider's position while they are on duty. Calls `onFix({ latitude, longitude, heading, speed, accuracy })` on every fix
 * and `onError(err)` when GPS stops giving fixes (permission pulled, GPS switched off). Returns a function that stops watching.
 * Call `getCurrentCoords` first so the permission has been asked.
 */
export function watchCoords(onFix, onError, { distanceFilter = 25, interval = 8000 } = {}) {
  if (!Geolocation || typeof Geolocation.watchPosition !== 'function') { onError?.(new Error('Location module is not installed.')); return () => {}; }
  const id = Geolocation.watchPosition(
    pos => onFix({ latitude: pos.coords.latitude, longitude: pos.coords.longitude, heading: pos.coords.heading, speed: pos.coords.speed, accuracy: pos.coords.accuracy }),
    err => onError?.(err),
    { enableHighAccuracy: true, distanceFilter, interval, fastestInterval: 4000, maximumAge: 10000, timeout: 20000 },
  );
  return () => { try { Geolocation.clearWatch(id); } catch { /* already stopped */ } };
}
