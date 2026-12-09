import { AppState, Platform } from 'react-native';
import SpInAppUpdates, { IAUUpdateKind } from 'sp-react-native-in-app-updates';

/**
 * Google Play in-app updates. When a newer version is on the Play Store the app offers it without sending the person to the store.
 *
 *   priority 0-3 (Play Console "update priority")  FLEXIBLE: downloads in the background, installs on the next restart
 *   priority 4-5                                    IMMEDIATE: full-screen update the person must finish (use for a must-have fix)
 *
 * Works only for an app installed from Google Play. A side-loaded APK (a debug build, a file sent over chat) gets "no update" and
 * nothing happens. It never throws: an update check must never break the app. Checked at start and when the app comes back to the
 * front, at most once every 6 hours.
 */
const EVERY_MS = 6 * 3600_000;
let lastCheck = 0;
let running = false;

export async function checkForAppUpdate() {
  if (Platform.OS !== 'android' || running || Date.now() - lastCheck < EVERY_MS) return;
  running = true;
  lastCheck = Date.now();
  try {
    const updates = new SpInAppUpdates(false);
    // Play already says whether a newer version exists (updateAvailability); the library's own version compare would set a Play
    // versionCode against this app's versionName, so it is skipped.
    const r = await updates.checkNeedsUpdate({ customVersionComparator: () => 1 });
    if (!r?.shouldUpdate) return;
    const must = Number(r.other?.updatePriority) >= 4;
    if (must ? r.other?.isImmediateUpdateAllowed : r.other?.isFlexibleUpdateAllowed) {
      await updates.startUpdate({ updateType: must ? IAUUpdateKind.IMMEDIATE : IAUUpdateKind.FLEXIBLE });
    }
  } catch {
    lastCheck = 0; // could not ask Play (offline, not from Play): try again next time
  } finally {
    running = false;
  }
}

/** Call once from the root component; returns the cleanup. */
export function startAppUpdateChecks() {
  checkForAppUpdate();
  const sub = AppState.addEventListener('change', s => { if (s === 'active') checkForAppUpdate(); });
  return () => sub.remove();
}
