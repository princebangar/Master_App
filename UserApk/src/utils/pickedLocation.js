import { loadPref, savePref } from './storage';

/**
 * A place the customer chose on the map for browsing (no account needed): { lat, lng, label }.
 * It is what a guest, or someone who denied the location permission, uses to see restaurants. A saved address still wins.
 * Kept on the phone and shared between screens.
 */
const KEY = 'pref.pickedLocation';
let current = null;
let loaded = false;
const listeners = new Set();

export const getPickedLocation = () => current;
export const onPickedLocation = fn => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};
export const setPickedLocation = place => {
  current = place && Number.isFinite(place.lat) && Number.isFinite(place.lng) ? { lat: place.lat, lng: place.lng, label: place.label || '' } : null;
  savePref(KEY, current);
  listeners.forEach(fn => fn(current));
};
export async function loadPickedLocation() {
  if (loaded) return current;
  loaded = true;
  const saved = await loadPref(KEY, null);
  if (saved && Number.isFinite(saved.lat) && Number.isFinite(saved.lng) && !current) {
    current = saved;
    listeners.forEach(fn => fn(current));
  }
  return current;
}
