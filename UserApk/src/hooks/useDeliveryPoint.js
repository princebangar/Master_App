import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, PermissionsAndroid, Platform } from 'react-native';
import { useAddresses } from '../navigation/AddressContext';
import { getCurrentCoords, searchPlaces } from '../utils/geo';
import { getPickedLocation, loadPickedLocation, onPickedLocation } from '../utils/pickedLocation';
import { loadPref, savePref } from '../utils/storage';

// Where the phone was the last time, kept on the device: the next launch shows restaurants for it at once while the GPS looks again.
const LAST_KEY = 'pref.lastDevicePoint';
const kmBetween = (a, b) => {
  const rad = x => (x * Math.PI) / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
};
const LOOK_AGAIN_MS = 2 * 60_000;
const NEAR_KM = 0.25; // GPS wobble: a fix this close to the remembered one is the same place, so the lists are not fetched again

// an address saved without a map pin is placed once from its text and remembered for the session
const geocoded = new Map(); // address id -> { lat, lng } | null

async function placeOf(a) {
  if (geocoded.has(a.id)) return geocoded.get(a.id);
  let found = null;
  for (const text of [[a.line1, a.area, a.city, a.pincode], [a.area, a.city, a.pincode], [a.city, a.pincode]].map(p => p.filter(Boolean).join(' '))) {
    if (!text) continue;
    const hit = (await searchPlaces(text))[0];
    if (hit && Number.isFinite(hit.lat)) {
      found = { lat: hit.lat, lng: hit.lng };
      break;
    }
  }
  geocoded.set(a.id, found);
  return found;
}

const PURPOSE = 'show restaurants near you';
// a list of restaurants does not need a precise fix: the network location (1-3 s) is enough, the slow GPS is only the fallback
const askPhone = () => getCurrentCoords(PURPOSE, { fast: true, maxAccuracy: 3000 });

/**
 * One look at the phone's location shared by everyone who asks within 15 s: the splash starts it (startEarlyLocation) and Home's
 * hooks take the same answer instead of asking again. A failed look is forgotten at once, so "Use my location" asks afresh.
 */
const SHARE_MS = 15_000; // covers the splash and Home's first frames; a later look (back to the app, "Use my location") asks again
let shared = null; // { promise, at, pending }
const lookOnce = () => {
  if (shared && Date.now() - shared.at < SHARE_MS) return shared.promise;
  const mine = { at: Date.now(), pending: true, promise: null };
  mine.promise = askPhone().then(
    p => {
      mine.pending = false;
      return p;
    },
    e => {
      mine.pending = false;
      if (shared === mine) shared = null;
      throw e;
    },
  );
  mine.promise.catch(() => {}); // the caller handles the error; this only keeps an unanswered look from being reported
  shared = mine;
  return mine.promise;
};
/** Forget the shared look (tests start each case from a clean phone). */
export const forgetSharedLook = () => {
  shared = null;
};
const lookRunning = () => !!(shared && shared.pending);
const validPoint = p => !!p && Number.isFinite(p.lat) && Number.isFinite(p.lng);

/**
 * Called while the splash plays: where Home will show food, worked out the same way the hook does, so the lists can be fetched for it
 * before Home is drawn. A place picked on the map wins; otherwise the phone is asked (and the last place is used until it answers).
 * `onPoint(point)` may be called twice: the last place at once, then the phone's answer if it is somewhere else.
 * `askIfNotAllowed` false: never show the permission question from here (a signed-in customer may have a saved address).
 */
export async function startEarlyLocation(onPoint, { askIfNotAllowed = true } = {}) {
  const picked = await loadPref('pref.pickedLocation', null);
  if (validPoint(picked)) {
    onPoint({ lat: picked.lat, lng: picked.lng });
    return;
  }
  const was = await loadPref(LAST_KEY, null);
  if (validPoint(was)) onPoint(was);
  if (!askIfNotAllowed && Platform.OS === 'android') {
    const allowed = await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION).catch(() => false);
    if (!allowed) return;
  }
  try {
    const p = await lookOnce();
    // the hook keeps the remembered place when the new fix is this close (same rule as detect below), so the cache keys match
    onPoint(validPoint(was) && kmBetween(was, p) < NEAR_KM ? was : { lat: p.lat, lng: p.lng });
  } catch (_) {
    // Home shows why (denied, off, failed) when it asks
  }
}

const kindOfError = msg => (/blocked|settings > apps/i.test(msg) ? 'blocked' : /permission/i.test(msg) ? 'denied' : /turned off|gps/i.test(msg) ? 'off' : 'failed');

/**
 * Where to show food for. In order: the selected saved address (its pin, or placed from its text), a place the customer picked on
 * the map, then the phone's own location (asked for once, with permission). Returns
 *   { point: { lat, lng } | null, source: 'address' | 'picked' | 'device' | null, label,
 *     status: 'ready' | 'detecting' | 'denied' | 'blocked' | 'off' | 'failed' | 'none', message, detect }
 * so a screen can show restaurants, or say clearly why it cannot and offer the way out. A new point means a new list.
 */
export function useDeliveryPoint(enabled = true) {
  const { selected } = useAddresses();
  const [picked, setPicked] = useState(getPickedLocation());
  const [placed, setPlaced] = useState(null); // the selected address placed from its text
  const [device, setDevice] = useState({ status: 'idle', point: null, message: '' });
  const [remembered, setRemembered] = useState(null);
  const rememberedRef = useRef(null);
  const dropped = useRef(false); // the phone said no (or the location is off): a place read back from storage afterwards must not come back
  const asked = useRef(false);

  useEffect(() => {
    let alive = true;
    loadPref(LAST_KEY, null).then(p => {
      if (alive && !dropped.current && p && Number.isFinite(p.lat) && Number.isFinite(p.lng) && !rememberedRef.current) {
        rememberedRef.current = p;
        setRemembered(p);
      }
    });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    loadPickedLocation();
    return onPickedLocation(setPicked);
  }, []);

  const pinned = useMemo(
    () => (selected && Number.isFinite(selected.lat) && Number.isFinite(selected.lng) ? { lat: selected.lat, lng: selected.lng } : null),
    [selected],
  );
  useEffect(() => {
    let alive = true;
    setPlaced(null);
    if (selected && !pinned) {
      placeOf(selected).then(p => alive && setPlaced(p));
    }
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.id, pinned?.lat, pinned?.lng]);

  const detect = useCallback(async () => {
    setDevice(d => ({ ...d, status: 'detecting', message: '' }));
    try {
      const p = await lookOnce();
      const was = rememberedRef.current;
      const same = was && kmBetween(was, p) < NEAR_KM;
      const point = same ? was : { lat: p.lat, lng: p.lng };
      if (!same) {
        rememberedRef.current = point;
        savePref(LAST_KEY, point);
      }
      setDevice({ status: 'ready', point, message: '' });
    } catch (e) {
      const kind = kindOfError(e.message || '');
      // a failed look keeps the remembered place; a refused or switched-off location does not (it would show a place the customer cannot confirm)
      if (kind !== 'failed') {
        dropped.current = true;
        rememberedRef.current = null;
        setRemembered(null);
        savePref(LAST_KEY, null);
      }
      setDevice({ status: kind, point: null, message: e.message || 'Could not get your location.' });
    }
  }, []);

  const addressPoint = pinned || placed;
  // Back to the app after a while: when the list follows the phone's own place, look again (the customer may have travelled).
  const lookedAt = useRef(0);
  useEffect(() => { if (device.status === 'ready') lookedAt.current = Date.now(); }, [device]);
  const followsPhone = enabled && !addressPoint && !picked && device.status === 'ready';
  useEffect(() => {
    if (!followsPhone) return undefined;
    const sub = AppState.addEventListener('change', s => { if (s === 'active' && Date.now() - lookedAt.current > LOOK_AGAIN_MS) detect(); });
    return () => sub?.remove?.();
  }, [followsPhone, detect]);
  // ask the phone only when nothing else says where the customer is
  useEffect(() => {
    if (enabled && !addressPoint && !picked && !(selected && !pinned && placed === null && geocoded.get(selected.id) === undefined) && !asked.current && device.status === 'idle') {
      asked.current = true;
      detect();
    }
  }, [enabled, addressPoint, picked, selected, pinned, placed, device.status, detect]);

  return useMemo(() => {
    if (addressPoint) return { point: addressPoint, source: 'address', label: selected?.label || 'Delivery address', status: 'ready', message: '', detect };
    if (picked) return { point: { lat: picked.lat, lng: picked.lng }, source: 'picked', label: picked.label || 'Chosen location', status: 'ready', message: '', detect };
    const dp = device.point || remembered;
    if (dp) return { point: dp, source: 'device', label: 'Current location', status: 'ready', message: '', detect };
    const waitingForAddress = selected && !pinned && placed === null && geocoded.get(selected.id) === undefined;
    // a look started on the splash counts as detecting from the first frame, so the splash waits for the lists instead of leaving at once
    const idle = lookRunning() ? 'detecting' : 'none';
    return { point: null, source: null, label: '', status: waitingForAddress ? 'detecting' : device.status === 'idle' ? idle : device.status, message: device.message, detect };
  }, [addressPoint, picked, device, remembered, selected, pinned, placed, detect]);
}
