import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Vibration } from 'react-native';
import { deliveryAlert } from '../utils/deliveryAlert';
import { registerTaxiPush } from '../utils/push';
import * as T from '../api/taxi';
import { mapJob, mapOffer } from '../api/jobMapper';
import { getCurrentCoords, watchCoords } from '../utils/location';
import { jobLock } from '../utils/jobLock';
import { API_URL } from '../config';
import { errorText } from '../utils/errorText';
import { useOnline } from '../utils/network';
import { useAuth } from './AuthContext';
import { useToast } from './ToastContext';

/**
 * Rides and parcels for a rider who is also an approved taxi / parcel driver (the 'taxi' session; see AuthContext `taxi`).
 *   online / goOnline / goOffline   availability for rides and parcels (GPS first; blocked while a delivery order is active)
 *   offers                          rides and parcels offered to this driver now
 *   active                          the ride / parcel in progress, or null (ONE job at a time, across food, QC, rides and parcels)
 *   accept / reject / advance ...   each action is single-flight (`busy`), so a double tap cannot fire twice
 *   finished                        the job just completed ({ job }) until the app dismisses it
 * While online the app asks for offers every few seconds and sends the GPS position, so dispatch can find the nearest driver.
 * Nothing money-like is ever sent: the server prices, checks the codes and settles.
 */
const Ctx = createContext(null);
export const useJobs = () => useContext(Ctx);

const OFFER_POLL_MS = 5000;
const ACTIVE_POLL_MS = 15000;
const LOCATION_PUSH_MS = 8000;
const HEARTBEAT_MS = 30000;

export function JobProvider({ children }) {
  const { taxi } = useAuth();
  const { toast } = useToast();
  const netOnline = useOnline();
  const enabled = taxi === 'linked';

  const [driver, setDriver] = useState(null);
  const [isOnline, setIsOnline] = useState(false);
  const [toggling, setToggling] = useState(false);
  const [gps, setGps] = useState('idle');
  const [offers, setOffers] = useState([]);
  const [active, setActive] = useState(null);
  const [finished, setFinished] = useState(null);
  const [cancelledNote, setCancelledNote] = useState(null);
  const [busy, setBusy] = useState('');

  const live = useRef(true);
  const busyRef = useRef('');
  const activeRef = useRef(null);
  const onlineRef = useRef(false);
  const dismissed = useRef(new Map()); // offer key -> expiresAt of the offer that was answered or ran out
  const lastSent = useRef(0);
  const stopWatch = useRef(null);
  const applyActionsRef = useRef(null); // set below, once accept / reject exist: applies what the rider answered on the floating card or in the notification
  const offersRef = useRef([]); // the offers as last fetched (an answer from the card does not wait for them)
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  useEffect(() => { activeRef.current = active; if (active) jobLock.claim('trip'); else jobLock.release('trip'); }, [active]);
  useEffect(() => { onlineRef.current = isOnline; }, [isOnline]);

  /** One action at a time: a second tap while one is running does nothing. */
  const guard = useCallback((name, fn) => async (...args) => {
    if (busyRef.current) return null;
    busyRef.current = name; setBusy(name);
    try { return await fn(...args); } finally { busyRef.current = ''; if (live.current) setBusy(''); }
  }, []);

  // ------------------------------------------------------------------------------------------- the driver and the job in hand
  const loadActive = useCallback(async () => {
    try {
      const r = await T.fetchActiveJob();
      if (!live.current) return null;
      if (r) { const j = mapJob(r.ride || r); setActive(prev => (prev && prev.id === j.id && prev.live === j.live ? prev : j)); return j; }
      const gone = activeRef.current;
      if (gone) { // it was ours a moment ago and the server no longer has it open: called off while we carried it
        if (gone.step !== 'done') setCancelledNote(gone);
        setActive(null);
      }
    } catch { /* keep what we have; the next poll tries again */ }
    return null;
  }, []);

  const reloadDriver = useCallback(async () => {
    try { const me = await T.fetchDriver(); if (live.current) { setDriver(me); setIsOnline(Boolean(me?.isOnline)); } } catch { /* keep what we have */ }
  }, []);

  useEffect(() => {
    if (!enabled) { setDriver(null); setIsOnline(false); setOffers([]); setActive(null); return undefined; }
    let alive = true;
    (async () => {
      try { const me = await T.fetchDriver(); if (alive && live.current) { setDriver(me); setIsOnline(Boolean(me?.isOnline)); } } catch { /* shown as "not available" until the next try */ }
      loadActive();
    })();
    return () => { alive = false; };
  }, [enabled, loadActive]);

  // ------------------------------------------------------------------------------------------- location
  const lastPos = useRef(null);
  const [position, setPosition] = useState(null);
  const pushLocation = useCallback((pos, force) => {
    if (!pos.at) pos.at = Date.now(); // when the fix was taken: a repeated one must not look new
    lastPos.current = pos;
    setPosition(pos);
    const now = Date.now();
    if (!force && now - lastSent.current < LOCATION_PUSH_MS) return;
    lastSent.current = now;
    T.sendJobLocation({ lat: pos.latitude, lng: pos.longitude, heading: pos.heading, accuracy: pos.accuracy, ageMs: now - pos.at }).catch(() => { /* the next fix tries again */ });
  }, []);
  useEffect(() => {
    if (!enabled || !isOnline) { stopWatch.current?.(); stopWatch.current = null; return undefined; }
    stopWatch.current = watchCoords(pos => { setGps('ok'); pushLocation(pos); }, () => setGps('off'));
    return () => { stopWatch.current?.(); stopWatch.current = null; };
  }, [enabled, isOnline, pushLocation]);
  // The map on Home shows where the driver is even before going online.
  useEffect(() => {
    if (!enabled || isOnline || lastPos.current) return;
    getCurrentCoords('show where you are').then(c => { lastPos.current = c; setPosition(c); }).catch(() => { /* no map position until location is allowed */ });
  }, [enabled, isOnline]);
  // The phone only reports a new fix after it has moved 25 m, but the server stops offering rides to a driver whose position is older than two
  // minutes: a driver waiting at a stand would go quiet. Say "still here" every 30 seconds with the last position.
  useEffect(() => {
    if (!enabled || !isOnline) return undefined;
    const t = setInterval(() => {
      const p = lastPos.current;
      if (p) pushLocation(p, true);
      else getCurrentCoords('receive ride requests').then(c => pushLocation(c, true)).catch(() => {});
    }, HEARTBEAT_MS);
    return () => clearInterval(t);
  }, [enabled, isOnline, pushLocation]);
  // With the app in the background or the screen off these timers stop: the phone's own service sends the position then (components/LocationSharing.js).

  // ------------------------------------------------------------------------------------------- offers
  const loadOffers = useCallback(async () => {
    if (!onlineRef.current || activeRef.current || jobLock.holder() === 'order') return;
    try {
      const d = await T.fetchOffers();
      if (!live.current) return;
      const fresh = (d?.results || []).map(mapOffer).filter(o => {
        const gone = dismissed.current.get(o.key);
        return !(gone && gone >= o.expiresAt) && o.expiresAt > Date.now();
      });
      setOffers(prev => {
        const same = prev.length === fresh.length && prev.every((p, i) => p.key === fresh[i].key);
        if (!same && fresh.length > prev.length) Vibration.vibrate([0, 400, 200, 400]);
        deliveryAlert.setRideOffers(fresh.length);
        if (prev.length > 0 && fresh.length === 0) deliveryAlert.dismissRides(); // answered, taken, or timed out: nothing left to ring for
        return same ? prev : fresh;
      });
      offersRef.current = fresh;
    } catch { /* offline or a blip: the next poll tries again */ }
  }, []);
  useEffect(() => {
    if (!enabled || !isOnline || !netOnline) return undefined;
    loadOffers();
    const t = setInterval(loadOffers, OFFER_POLL_MS);
    return () => clearInterval(t);
  }, [enabled, isOnline, netOnline, loadOffers]);
  // "Accept" / "Reject" tapped on the floating card or in the notification: applied at once, also when the app is only just starting.
  useEffect(() => {
    if (!enabled) return undefined;
    const apply = () => applyActionsRef.current?.(offersRef.current);
    apply();
    const stop = deliveryAlert.onRide(apply);
    const sub = AppState.addEventListener('change', s => { if (s === 'active') apply(); });
    return () => { stop(); sub.remove(); };
  }, [enabled]);
  // A ride request that rang the phone (app closed or open), and coming back from the background: look for offers now, do not wait for the next poll.
  useEffect(() => {
    if (!enabled || !isOnline) return undefined;
    const stopRide = deliveryAlert.onRide(loadOffers);
    const sub = AppState.addEventListener('change', s => { if (s === 'active') loadOffers(); });
    return () => { stopRide(); sub.remove(); };
  }, [enabled, isOnline, loadOffers]);
  // The ride & parcel account needs this phone's push token to be sent requests.
  useEffect(() => { if (enabled) { registerTaxiPush(); deliveryAlert.setApiBase(API_URL); } }, [enabled]);
  useEffect(() => {
    if (!enabled || !active || !netOnline) return undefined;
    const t = setInterval(loadActive, ACTIVE_POLL_MS);
    return () => clearInterval(t);
  }, [enabled, active, netOnline, loadActive]);

  // ------------------------------------------------------------------------------------------- availability
  const goOnline = useCallback(guard('online', async () => {
    if (jobLock.holder() === 'order') { toast({ type: 'warning', title: 'Finish your delivery first', message: 'You have a food or quick commerce order in hand.' }); return false; }
    setToggling(true);
    try {
      const c = await getCurrentCoords('take rides and parcels');
      await T.goTaxiOnline({ lat: c.latitude, lng: c.longitude, accuracy: c.accuracy });
      setGps('ok'); setIsOnline(true);
      return true;
    } catch (e) {
      toast({ type: 'error', title: 'Could not go online', message: errorText(e) });
      return false;
    } finally { if (live.current) setToggling(false); }
  }), [guard, toast]);

  const goOffline = useCallback(guard('offline', async () => {
    if (activeRef.current) { toast({ type: 'warning', title: 'Finish your current trip first' }); return false; }
    setToggling(true);
    try { await T.goTaxiOffline(); setIsOnline(false); setOffers([]); return true; } catch (e) { toast({ type: 'error', title: 'Could not go offline', message: errorText(e) }); return false; } finally { if (live.current) setToggling(false); }
  }), [guard, toast]);

  // ------------------------------------------------------------------------------------------- answering an offer
  // Take one offer off the list; when none is left the ring (and its notification) stops. Answering, refusing or letting an offer lapse used to leave it ringing.
  const dropOffer = useCallback(offer => {
    setOffers(list => {
      const next = list.filter(x => x.key !== offer.key);
      if (!next.length) { deliveryAlert.setRideOffers(0); deliveryAlert.dismissRides(); }
      return next;
    });
  }, []);

  const accept = useCallback(offer => guard('accept', async () => {
    if (jobLock.holder() === 'order') { toast({ type: 'warning', title: 'Finish your delivery first' }); return null; }
    try {
      const r = await T.acceptJob(offer.id);
      const j = mapJob(r.ride || r);
      dismissed.current.set(offer.key, offer.expiresAt); setOffers([]); setActive(j);
      deliveryAlert.setRideOffers(0); deliveryAlert.stopRinging(); // the request is answered: the ring and its notification stop
      return j;
    } catch (e) {
      if (e.status === 0) { toast({ type: 'warning', title: 'No connection', message: 'Could not accept. Check your internet and tap Accept again.' }); return null; }
      dismissed.current.set(offer.key, offer.expiresAt); dropOffer(offer);
      toast({ type: 'warning', title: 'Could not accept', message: e.status === 409 || e.status === 404 ? 'This request was just taken by someone else.' : errorText(e) });
      return null;
    }
  })(), [guard, toast, dropOffer]);

  const reject = useCallback(offer => guard('reject', async () => {
    dismissed.current.set(offer.key, offer.expiresAt); dropOffer(offer);
    try { await T.rejectJob(offer.id); } catch { /* the offer lapses by itself */ }
  })(), [guard, dropOffer]);

  // Bidding: the driver asks for a higher price. The offer leaves the list; the ride comes to the driver (as an active job) only if the passenger picks them.
  const counter = useCallback((offer, amount) => guard('counter', async () => {
    try {
      await T.counterJob(offer.id, amount);
      dismissed.current.set(offer.key, offer.expiresAt); dropOffer(offer);
      deliveryAlert.setRideOffers(0); deliveryAlert.stopRinging(); // the floating request card (and its ring) goes too
      toast({ type: 'success', title: `Asked for ₹${amount}`, message: 'If the passenger picks you, the ride opens here.' });
    } catch (e) {
      if (e.status === 0) { toast({ type: 'warning', title: 'No connection', message: 'Could not send your price. Try again.' }); return; }
      dismissed.current.set(offer.key, offer.expiresAt); dropOffer(offer);
      toast({ type: 'warning', title: 'Could not send your price', message: errorText(e) });
    }
  })(), [guard, toast, dropOffer]);

  const expireOffer = useCallback(offer => { dismissed.current.set(offer.key, offer.expiresAt); dropOffer(offer); }, [dropOffer]);

  // What the rider answered on the floating request card or in the notification: Accept takes the offer (when it is still open), Reject refuses it.
  // An Accept goes straight to the server with the ride's id: it must not depend on the offer list having been fetched, or being up to date
  // (an older list, still on its way when the app came back, used to swallow the tap). The server says if the request is gone.
  applyActionsRef.current = list => {
    deliveryAlert.rideActions().forEach(a => {
      const offer = list.find(o => o.id === a.rideId) || { id: a.rideId, key: `taxi:${a.rideId}`, expiresAt: a.at + 60_000 };
      if (busyRef.current) { setTimeout(() => applyActionsRef.current?.(offersRef.current), 500); return; } // another action is running: right after it
      deliveryAlert.doneRideAction(a.rideId);
      if (a.action === 'reject') { reject(offer); return; }
      if (activeRef.current) { if (activeRef.current.id !== a.rideId) toast({ type: 'warning', title: 'Finish your current trip first' }); return; }
      accept(offer);
    });
  };

  // ------------------------------------------------------------------------------------------- the steps of a job
  /**
   * 'arriving' (reached the pickup) | 'started' (needs the pickup code) | 'arrived' (reached the drop) | 'completed' (a parcel needs the delivery code).
   * Resolves { ok: true } or { ok: false, message } so the screen can show the server's reason next to the code box.
   */
  const advance = useCallback((status, code) => guard(`status:${status}`, async () => {
    const a = activeRef.current; if (!a) return { ok: false, message: 'There is no trip in hand.' };
    try {
      const r = await T.setJobStatus(a.id, status, code);
      const j = mapJob(r?.ride || r);
      setActive(status === 'completed' ? null : j);
      if (status === 'completed') setFinished({ job: j });
      return { ok: true };
    } catch (e) {
      return { ok: false, message: e.status === 0 ? 'No connection. Check your internet and try again.' : errorText(e), status: e.status };
    }
  })(), [guard]);

  const cancelTrip = useCallback(reason => guard('cancel', async () => {
    const a = activeRef.current; if (!a) return false;
    try { await T.cancelJob(a.id, reason); setActive(null); return true; } catch (e) { toast({ type: 'error', title: 'Could not cancel', message: errorText(e) }); return false; }
  })(), [guard, toast]);

  const dismissFinished = useCallback(() => setFinished(null), []);
  const dismissCancelled = useCallback(() => setCancelledNote(null), []);

  const value = useMemo(() => ({
    enabled, driver, reloadDriver, isOnline, toggling, gps, position, offers, active, finished, cancelledNote, busy,
    goOnline, goOffline, accept, reject, counter, expireOffer, advance, cancelTrip, reload: loadActive, dismissFinished, dismissCancelled,
  }), [enabled, driver, reloadDriver, isOnline, toggling, gps, position, offers, active, finished, cancelledNote, busy, goOnline, goOffline, accept, reject, counter, expireOffer, advance, cancelTrip, loadActive, dismissFinished, dismissCancelled]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
