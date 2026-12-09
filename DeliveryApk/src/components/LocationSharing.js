import { useEffect } from 'react';
import { AppState } from 'react-native';
import * as R from '../api/rider';
import * as T from '../api/taxi';
import { sessionVerticals, hasSession } from '../api/client';
import { API_URL } from '../config';
import { useDuty } from '../context/DutyContext';
import { useJobs } from '../context/JobContext';
import { deliveryAlert } from '../utils/deliveryAlert';

const RETRY_MS = 30_000; // the tokens could not be fetched (no connection): ask again
const REFRESH_MS = 6 * 3600_000; // tokens last days; fresh ones are handed over well before that
const IDLE_MS = 25_000; // how often a rider standing still says "still here" (the server drops a position after 90 s)

/**
 * Keeps the phone's background location service in step with duty: running (with the signed-in accounts' location tokens) while the rider is
 * online or has a delivery or a trip in hand, stopped otherwise. The service does the sending; see android/.../LocationShareService.kt.
 * It is asked again each time the app comes to the front, in case Android stopped it.
 */
export default function LocationSharing() {
  const duty = useDuty();
  const jobs = useJobs();
  const delivery = Boolean(duty?.isOnline || duty?.active);
  const trips = Boolean(jobs?.enabled && (jobs.isOnline || jobs.active));

  useEffect(() => {
    if (!delivery && !trips) { deliveryAlert.stopSharing(); return undefined; }
    let live = true;
    let timer = null;
    const start = async () => {
      clearTimeout(timer);
      const asks = [
        ...(delivery ? sessionVerticals().filter(v => v === 'food' || v === 'qc').map(v => R.locationToken(v)) : []),
        ...(trips && hasSession('taxi') ? [T.locationToken()] : []),
      ];
      const got = await Promise.allSettled(asks);
      if (!live) return;
      const tokens = got.map(r => r.value?.token).filter(Boolean);
      if (tokens.length) deliveryAlert.startSharing(tokens, API_URL, IDLE_MS);
      timer = setTimeout(start, tokens.length === asks.length ? REFRESH_MS : RETRY_MS);
    };
    start();
    const sub = AppState.addEventListener('change', s => { if (s === 'active') start(); });
    return () => { live = false; clearTimeout(timer); sub.remove(); };
  }, [delivery, trips]);

  return null;
}
