import { useEffect } from 'react';
import { AppState } from 'react-native';
import { locationToken } from '../api/worker';
import { API_URL } from '../config';
import { orderAlert } from './orderAlert';

const RETRY_MS = 30_000; // the token could not be fetched (no connection): ask again
const REFRESH_MS = 6 * 3600_000; // a token lasts days; a fresh one is handed over well before that
const IDLE_MS = 60_000; // how often a worker standing still says "still here" (the server drops a position after 3 minutes)

/**
 * Runs the phone's background location service while a home-services worker is on duty. `wanted`: true = share, false = stop,
 * null = not known yet (leave it as it is). It is asked again each time the app comes to the front, in case Android stopped it.
 */
export function useShareLocation(wanted) {
  useEffect(() => {
    if (wanted === null) return undefined;
    if (!wanted) { orderAlert.stopSharing(); return undefined; }
    let live = true;
    let timer = null;
    const start = async () => {
      clearTimeout(timer);
      let token = '';
      try { token = (await locationToken())?.token || ''; } catch { /* tried again below */ }
      if (!live) return;
      if (token) orderAlert.startSharing([token], API_URL, IDLE_MS);
      timer = setTimeout(start, token ? REFRESH_MS : RETRY_MS);
    };
    start();
    const sub = AppState.addEventListener('change', s => { if (s === 'active') start(); });
    return () => { live = false; clearTimeout(timer); sub.remove(); };
  }, [wanted]);
}
