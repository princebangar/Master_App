import { Linking, Platform } from 'react-native';

/** Open turn-by-turn directions in the phone's maps app (Google Maps if installed, else a browser). */
/** `via` = stops to pass on the way, in order: [{ lat, lng }]. Google Maps' direction links carry them; the plain navigation link cannot. */
export async function openDirections(dest, label = '', via = []) {
  if (!dest || typeof dest.lat !== 'number' || typeof dest.lng !== 'number') return false;
  const q = `${dest.lat},${dest.lng}`;
  const stops = (via || []).filter(v => v && typeof v.lat === 'number' && typeof v.lng === 'number').map(v => `${v.lat},${v.lng}`).join('|');
  if (stops) {
    const u = `https://www.google.com/maps/dir/?api=1&destination=${q}&waypoints=${encodeURIComponent(stops)}&travelmode=driving`;
    try { await Linking.openURL(u); return true; } catch { /* fall through to the plain link */ }
  }
  const urls = Platform.OS === 'android'
    ? [`google.navigation:q=${q}&mode=l`, `geo:${q}?q=${q}(${encodeURIComponent(label)})`]
    : [`http://maps.apple.com/?daddr=${q}`];
  urls.push(`https://www.google.com/maps/dir/?api=1&destination=${q}&travelmode=two_wheeler`);
  for (const u of urls) {
    // Just try it: openURL fails when nothing can open the link. canOpenURL answers false on Android 11+ for every app not listed in the
    // manifest <queries>, which left the Navigate button doing nothing.
    try { await Linking.openURL(u); return true; } catch { /* try the next */ }
  }
  return false;
}
export const callNumber = phone => {
  const p = String(phone || '').replace(/[^\d+]/g, '');
  return p ? Linking.openURL(`tel:${p}`).catch(() => {}) : Promise.resolve();
};
