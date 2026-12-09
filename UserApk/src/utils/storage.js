import AsyncStorage from '@react-native-async-storage/async-storage';

/**
 * Small preferences store on the device (theme choice, guide seen, ...).
 * Reads and writes never throw: a broken store just means defaults.
 */
export async function loadPref(key, fallback = null) {
  try {
    const raw = await AsyncStorage.getItem(key);
    return raw == null ? fallback : JSON.parse(raw);
  } catch (_) {
    return fallback;
  }
}

export function savePref(key, value) {
  AsyncStorage.setItem(key, JSON.stringify(value)).catch(() => {});
}

export const PREF = {
  themeMode: 'pref.themeMode',
  guideSeen: 'pref.guideSeen',
};
