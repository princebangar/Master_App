import { useCallback, useEffect, useState } from 'react';
import { AppState } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { deliveryAlert } from './deliveryAlert';

const DONE_KEY = 'background_run_settings_opened_at';

/** The words every screen uses: the exact choice differs by phone maker. */
export const BACKGROUND_HOW = 'On the App info page tap "Battery usage" and choose "Allow background activity" (on some phones: Battery > No restrictions).';

/**
 * Does the owner still have to let this app run with the screen off? Needed when the phone's maker is known to freeze apps and the settings
 * were never opened from here, or when the app was caught frozen after the last time they were. `open` goes to the settings.
 */
export function useBackgroundRun() {
  const [needed, setNeeded] = useState(false);
  const check = useCallback(async () => {
    const [state, done] = await Promise.all([deliveryAlert.batteryState(), AsyncStorage.getItem(DONE_KEY).catch(() => null)]);
    const openedAt = Number(done) || 0;
    setNeeded(openedAt ? state.frozenAt > openedAt : Boolean(state.aggressive || state.frozenAt));
  }, []);
  useEffect(() => {
    check();
    const sub = AppState.addEventListener('change', s => { if (s === 'active') check(); });
    return () => sub.remove();
  }, [check]);
  const open = useCallback(() => {
    AsyncStorage.setItem(DONE_KEY, String(Date.now())).catch(() => {});
    deliveryAlert.openBatterySettings();
  }, []);
  return { needed, open };
}
