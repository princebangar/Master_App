import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Vibration } from 'react-native';
import * as R from '../api/rider';
import { mapOrder, withDistances } from '../api/mappers';
import { sessionVerticals } from '../api/client';
import { getCurrentCoords, watchCoords } from '../utils/location';
import { startPush, onPushOpened } from '../utils/push';
import { navigationRef } from '../navigation/navRef';
import { deliveryAlert } from '../utils/deliveryAlert';
import { useOnline } from '../utils/network';
import { useAuth } from './AuthContext';
import { useToast } from './ToastContext';
import { errorText } from '../utils/errorText';
import { jobLock } from '../utils/jobLock';
import { Alert } from '../components/AppAlert';

/**
 * Everything about being ON DUTY, for both businesses at once:
 *   online / goOnline / goOffline     availability (location permission + GPS first; blocked while a delivery is active)
 *   position                          the rider's last GPS fix { lat, lng } (shared with the map and the distance labels)
 *   offers                            delivery requests offered to this rider now (Food + QC merged, newest first)
 *   active                            the delivery in progress, or null  (a rider holds ONE delivery at a time)
 *   accept / reject / advance...      the order actions; each one is single-flight (`busy`) so a double tap cannot fire twice
 *   today                             { earnings, orders, loaded, byVertical: { food?, qc?: { earnings, orders, loaded } } } for today; the first two are both businesses together
 *   finished                          the delivery just completed ({ order, earning }) until the app dismisses it
 * While online the app asks each enabled business for offers every few seconds (and at once when a push arrives), and sends the
 * GPS position to the server so dispatch can find the nearest rider and the customer can follow the order.
 */
const Ctx = createContext(null);
export const useDuty = () => useContext(Ctx);

const OFFER_POLL_MS = 5000;
const ACTIVE_POLL_MS = 15000;
const LOCATION_PUSH_MS = 8000;
// A rider waiting in one place gets no new GPS fixes (they come after 25 m of movement), and the server asks riders with a recent
// position first: so the last known place is sent again now and then.
const HEARTBEAT_MS = 60000;

/**
 * The server's answer to accept / reached-pickup / confirm-pickup carries the restaurant (or store) as a bare id, not its name,
 * address and location, so mapping it alone blanks the pickup card ("Restaurant", "Address not available", no map pin) until the next
 * refresh. Keep what is already known (the offer, or the order on screen) whenever the new answer has no pickup details.
 */
const keepPickup = (next, known) => {
  const bare = !next?.pickup?.point && (!next?.pickup?.address || /not available/i.test(next.pickup.address));
  return bare && known?.pickup ? { ...next, pickup: known.pickup } : next;
};

export function DutyProvider({ children }) {
  const { stage, verticals, enabledVerticals, profiles } = useAuth();
  const { toast } = useToast();
  const online = useOnline();

  const [isOnline, setIsOnline] = useState(false);
  const [toggling, setToggling] = useState(false);
  const [gps, setGps] = useState('idle'); // 'idle' | 'ok' | 'off' (no fix / permission)
  const [position, setPosition] = useState(null);
  const [offers, setOffers] = useState([]);
  const [active, setActive] = useState(null);
  const [today, setToday] = useState({ earnings: 0, orders: 0, loaded: false, byVertical: {} });
  const [finished, setFinished] = useState(null);
  const [cancelledNote, setCancelledNote] = useState(null);
  const [busy, setBusy] = useState('');

  const posRef = useRef(null);
  const activeRef = useRef(null);
  const finishing = useRef(''); // key of the order being completed: it leaving the server's open list is expected
  const onlineRef = useRef(false);
  // order key -> the `offeredAt` of the offer that was answered or ran out. A LATER offer for the same order (the restaurant asked riders
  // again) has a newer `offeredAt` and is shown; the same old offer, still listed by the server until it sweeps it, stays hidden.
  const dismissed = useRef(new Map());
  const seen = useRef(new Set());
  const lastSent = useRef(0);
  const stopWatch = useRef(null);
  const live = useRef(true);
  // Set true again on every mount: after a Fast Refresh (or a StrictMode re-run) the cleanup below has already made it false,
  // and without this every later state update (busy, active order, polls) would be silently dropped.
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  useEffect(() => { activeRef.current = active; }, [active]);
  useEffect(() => { if (active) jobLock.claim('order'); else jobLock.release('order'); }, [active]);
  useEffect(() => { onlineRef.current = isOnline; }, [isOnline]);

  const sessions = verticals.filter(v => sessionVerticals().includes(v));

  // ---------------------------------------------------------------------------------------------- stats
  const loadToday = useCallback(async () => {
    let earnings = 0; let orders = 0; let ok = false;
    const split = {}; // per business: only the ones that answered
    await Promise.all(sessionVerticals().map(async v => {
      try {
        const e = await R.fetchEarnings(v, 'today');
        const ve = Number(e?.summary?.totalEarnings) || 0; const vo = Number(e?.summary?.totalOrders) || 0;
        earnings += ve; orders += vo; ok = true;
        split[v] = { earnings: ve, orders: vo, loaded: true };
      } catch { /* a business that fails shows what the other has */ }
    }));
    // `earnings` / `orders` keep their meaning (all businesses together). `byVertical` is new: a business that failed keeps its last value.
    if (live.current && ok) setToday(prev => ({ earnings, orders, loaded: true, byVertical: { ...(prev.byVertical || {}), ...split } }));
  }, []);

  // ---------------------------------------------------------------------------------------------- active order
  /** Look for a delivery already in progress (after a restart, or one assigned by an admin). Returns the order or null. */
  const loadActive = useCallback(async () => {
    const held = activeRef.current; // what we carried when we asked
    const failed = new Set();
    for (const v of sessionVerticals()) {
      try {
        const r = await R.fetchCurrent(v);
        if (r?.order) {
          const o = withDistances(mapOrder(r.order, v), posRef.current);
          if (live.current) {
            setActive(prev => (prev && prev.key === o.key && prev.status === o.status ? { ...o, ...(prev.keepBill ? {} : {}) } : o));
            setCancelledNote(note => (note?.key === o.key ? null : note)); // still open: it was not called off
          }
          return o;
        }
      } catch { failed.add(v); /* keep what we have; the next poll retries */ }
    }
    // Only a clear "nothing open" from that order's business means it is gone. No connection is not a cancellation, and an answer to a
    // question asked before this order was accepted says nothing about it.
    const gone = activeRef.current;
    if (!gone || gone.key === finishing.current) return null;
    if (failed.has(gone.vertical) || held?.key !== gone.key) return gone;
    if (live.current) {
      // It was ours a moment ago and the server no longer has it open: called off (cancelled) while we carried it.
      if (gone.step !== 'done') setCancelledNote(gone);
      setActive(null);
    }
    return null;
  }, []);

  // ---------------------------------------------------------------------------------------------- location
  const sendLocation = useCallback((pos, force) => {
    const now = Date.now();
    if (!force && now - lastSent.current < LOCATION_PUSH_MS) return;
    lastSent.current = now;
    const a = activeRef.current;
    const targets = a ? [a.vertical] : sessionVerticals();
    const body = { latitude: pos.latitude, longitude: pos.longitude, ...(Number.isFinite(pos.accuracy) ? { accuracy: pos.accuracy } : {}), ...(pos.at ? { ageMs: Math.max(0, now - pos.at) } : {}) };
    targets.forEach(v => R.setAvailability(v, body).catch(() => {}));
  }, []);

  const startTracking = useCallback(() => {
    stopWatch.current?.();
    stopWatch.current = watchCoords(
      fix => {
        const p = { lat: fix.latitude, lng: fix.longitude, heading: fix.heading, accuracy: fix.accuracy, at: Date.now() };
        posRef.current = p; setPosition(p); setGps('ok');
        if (onlineRef.current) sendLocation(fix);
      },
      () => setGps('off'),
    );
  }, [sendLocation]);

  const stopTracking = useCallback(() => { stopWatch.current?.(); stopWatch.current = null; }, []);

  useEffect(() => {
    if (!isOnline || gps !== 'ok') return undefined;
    const beat = () => { const p = posRef.current; if (p) sendLocation({ latitude: p.lat, longitude: p.lng, accuracy: p.accuracy, at: p.at }, true); };
    const t = setInterval(beat, HEARTBEAT_MS);
    const sub = AppState.addEventListener('change', st => { if (st === 'active') beat(); });
    return () => { clearInterval(t); sub.remove(); };
  }, [isOnline, gps, sendLocation]);

  // ---------------------------------------------------------------------------------------------- going online / offline
  const applyAvailability = useCallback(async (on, coords) => {
    const results = await Promise.all(sessionVerticals().map(async v => {
      const want = on && enabledVerticals.includes(v);
      try { await R.setAvailability(v, want ? { status: 'online', latitude: coords.latitude, longitude: coords.longitude } : { status: 'offline' }); return { v, ok: true }; } catch (e) { return { v, ok: false, e }; }
    }));
    if (on && results.every(r => !r.ok)) throw results[0].e;
    return results;
  }, [enabledVerticals]);

  const goOnline = useCallback(async () => {
    if (toggling || isOnline) return;
    if (!enabledVerticals.length) { toast({ type: 'warning', title: 'No order type is on', message: 'Turn on Food or Quick Commerce in Profile > Order settings.' }); return; }
    setToggling(true);
    try {
      const coords = await getCurrentCoords('go online and receive delivery requests');
      posRef.current = { lat: coords.latitude, lng: coords.longitude, accuracy: coords.accuracy, at: Date.now() }; setPosition(posRef.current); setGps('ok');
      await applyAvailability(true, coords);
      setIsOnline(true); onlineRef.current = true;
      startTracking();
      toast({ type: 'success', title: 'You are online', message: 'Delivery requests will appear here.' });
    } catch (e) {
      setGps('off');
      toast({ type: 'error', title: 'Could not go online', error: e });
    } finally { if (live.current) setToggling(false); }
  }, [toggling, isOnline, enabledVerticals, applyAvailability, startTracking, toast]);

  const goOffline = useCallback(async () => {
    if (toggling || !isOnline) return;
    if (activeRef.current) { toast({ type: 'warning', title: 'Delivery in progress', message: 'Finish or hand over your current delivery before going offline.' }); return; }
    setToggling(true);
    try {
      await applyAvailability(false);
      setIsOnline(false); onlineRef.current = false; stopTracking(); setOffers([]);
      toast({ type: 'info', title: 'You are offline', message: 'You will not get new requests.' });
    } catch (e) {
      toast({ type: 'error', title: 'Could not go offline', error: e });
    } finally { if (live.current) setToggling(false); }
  }, [toggling, isOnline, applyAvailability, stopTracking, toast]);

  /** The rider changed which businesses they want requests from while online: tell the servers. */
  const syncAvailability = useCallback(async list => {
    if (!onlineRef.current || !posRef.current) return;
    const coords = { latitude: posRef.current.lat, longitude: posRef.current.lng };
    await Promise.all(sessionVerticals().map(v => R.setAvailability(v, list.includes(v) ? { status: 'online', ...coords } : { status: 'offline' }).catch(() => {})));
    setOffers(o => o.filter(x => list.includes(x.vertical)));
  }, []);

  // Resume after an app restart: the server remembers we were online; keep it that way only if GPS works again.
  const resumed = useRef(false);
  useEffect(() => {
    if (stage !== 'in' || resumed.current) return;
    resumed.current = true;
    (async () => {
      const act = await loadActive();
      loadToday();
      const wasOnline = verticals.some(v => profiles[v]?.isOnline);
      if (wasOnline || act) {
        setToggling(true); // the GPS fix can take a while: the switch says "Going online…" instead of showing OFFLINE
        try {
          const coords = await getCurrentCoords('keep receiving delivery requests');
          posRef.current = { lat: coords.latitude, lng: coords.longitude, accuracy: coords.accuracy, at: Date.now() }; setPosition(posRef.current); setGps('ok');
          if (!act) await applyAvailability(true, coords);
          setIsOnline(true); onlineRef.current = true; startTracking();
        } catch { if (wasOnline && !act) applyAvailability(false).catch(() => {}); } finally { if (live.current) setToggling(false); }
      }
    })();
  }, [stage]); // eslint-disable-line react-hooks/exhaustive-deps

  // Signed out: reset everything.
  useEffect(() => {
    if (stage === 'out') {
      resumed.current = false; stopTracking();
      setIsOnline(false); setOffers([]); setActive(null); setToday({ earnings: 0, orders: 0, loaded: false }); setFinished(null);
      dismissed.current.clear(); seen.current.clear();
    }
  }, [stage, stopTracking]);

  // ---------------------------------------------------------------------------------------------- offers polling
  const applyActionsRef = useRef(null);
  const pollOffers = useCallback(async () => {
    if (!onlineRef.current || activeRef.current) return null;
    const lists = await Promise.all(enabledVerticals.map(async v => {
      try { return ((await R.fetchAvailable(v, { limit: 5 }))?.orders || []).map(o => mapOrder(o, v)); } catch { return null; }
    }));
    if (lists.every(l => l === null)) return null; // all failed (no connection): keep showing what we had, and keep any ring going
    const merged = lists.flat().filter(Boolean).map(o => withDistances(o, posRef.current)).filter(o => !dismissed.current.has(o.key) || new Date(o.offeredAt) > new Date(dismissed.current.get(o.key) || 0));
    merged.sort((a, b) => new Date(b.offeredAt) - new Date(a.offeredAt));
    if (merged.some(o => !seen.current.has(o.key))) { Vibration.vibrate([0, 400, 200, 400]); }
    merged.forEach(o => seen.current.add(o.key));
    if (live.current) setOffers(merged);
    if (merged.length === 0) deliveryAlert.stopRingingUnlessRide(); // taken by someone else / withdrawn / timed out: nothing left to answer, stop the ring
    applyActionsRef.current?.(merged, lists.every(l => l !== null)); // "Accept" / "Reject" tapped outside the app
    return merged;
  }, [enabledVerticals]);

  useEffect(() => {
    if (!isOnline || active || !online) return undefined;
    pollOffers();
    const t = setInterval(pollOffers, OFFER_POLL_MS);
    return () => clearInterval(t);
  }, [isOnline, active, online, pollOffers]);

  // While carrying an order: keep it fresh (the restaurant may call it off) and keep sending the position.
  useEffect(() => {
    if (!active || !online) return undefined;
    const t = setInterval(loadActive, ACTIVE_POLL_MS);
    return () => clearInterval(t);
  }, [!!active, online, loadActive]); // eslint-disable-line react-hooks/exhaustive-deps

  // Back from the background / the connection returns: look again straight away.
  useEffect(() => {
    const sub = AppState.addEventListener('change', s => { if (s === 'active' && stage === 'in') { loadActive(); loadToday(); pollOffers(); } });
    return () => sub.remove();
  }, [stage, loadActive, loadToday, pollOffers]);
  useEffect(() => { if (online && stage === 'in') { loadActive(); pollOffers(); } }, [online]); // eslint-disable-line react-hooks/exhaustive-deps

  // A request that rang the phone (app closed, in the background, or open): show it now. Alerts that arrived while JavaScript was not running are
  // handed over here when the app opens, and later ones come as events.
  useEffect(() => {
    if (stage !== 'in') return undefined;
    const onAlert = () => { pollOffers(); };
    deliveryAlert.consume().then(list => { if (list.length) onAlert(); });
    const stop = deliveryAlert.subscribe(onAlert);
    const sub = AppState.addEventListener('change', s => { if (s === 'active') deliveryAlert.consume().then(list => { if (list.length) onAlert(); }); });
    return () => { stop(); sub.remove(); };
  }, [stage, pollOffers]);

  // A push (new request / admin notice) while the app is open: poll now.
  useEffect(() => {
    if (stage !== 'in') return undefined;
    return startPush(() => { pollOffers(); loadActive(); });
  }, [stage, pollOffers, loadActive]);

  // A tapped chat message opens the chat of that order (once signed in; the navigator may still be starting).
  useEffect(() => {
    if (stage !== 'in') return undefined;
    return onPushOpened(d => {
      if (d?.type !== 'chat_message' || !d.orderId) return;
      let tries = 0;
      const go = () => {
        // the push carries no name: take it (and the number) from the delivery in hand when it is this order
        const a = activeRef.current;
        const mine = a && String(a.id) === String(d.orderId);
        if (navigationRef.isReady()) navigationRef.navigate('Chat', { kind: 'order', orderId: String(d.orderId), vertical: d.vertical === 'qc' ? 'qc' : 'food', ...(mine ? { name: a.drop?.name, phone: a.drop?.phone } : {}) });
        else if ((tries += 1) < 40) setTimeout(go, 250);
      };
      go();
    });
  }, [stage]);

  // ---------------------------------------------------------------------------------------------- actions
  /** Run one order action single-flight; returns the result or throws. `busy` names what is running. */
  const guard = useCallback(async (name, fn) => {
    if (busy) return undefined;
    setBusy(name);
    try { return await fn(); } finally { if (live.current) setBusy(''); }
  }, [busy]);

  const accept = useCallback(order => guard('accept', async () => {
    if (jobLock.holder() === 'trip') {
      toast({ type: 'warning', title: 'Finish your current trip first', message: 'You are on a ride or a parcel delivery.' });
      return null;
    }
    try {
      const r = await R.acceptOrder(order.vertical, order.id);
      const o = withDistances(keepPickup(mapOrder(r.order, order.vertical), order), posRef.current);
      dismissed.current.set(order.key, order.offeredAt || ''); setOffers([]); setActive(o);
      setCancelledNote(null); // a new delivery: the note about the one called off before is old news
      setFinished(null); // and the "Delivered!" sheet of the one before (a request can now be taken while that sheet is open)
      deliveryAlert.stopRinging();
      return o;
    } catch (e) {
      // No connection: the request is still ours for its 60 seconds, so keep it on screen (and ringing) and let the rider tap Accept again.
      if (e.status === 0) { toast({ type: 'warning', title: 'No connection', message: 'Could not accept. Check your internet and tap Accept again.' }); return null; }
      dismissed.current.set(order.key, order.offeredAt || ''); setOffers(list => list.filter(x => x.key !== order.key));
      deliveryAlert.stopRinging();
      // The rider has to act on this (hand in cash), so it stays on screen until read; a toast was gone before it was seen.
      if (e.code === 'CASH_LIMIT_REACHED') { Alert.alert('Cash limit reached', errorText(e)); return null; }
      const msg = e.code === 'RIDER_BUSY' ? 'Finish your current delivery first.' : e.status === 409 || e.status === 404 ? 'This order was just taken by another rider.' : errorText(e, 'Could not accept this order. Try again.');
      toast({ type: 'warning', title: 'Could not accept', message: msg });
      return null;
    }
  }), [guard, toast]);

  const reject = useCallback((order, reason) => guard('reject', async () => {
    dismissed.current.set(order.key, order.offeredAt || ''); setOffers(list => list.filter(x => x.key !== order.key));
    deliveryAlert.stopRinging();
    try { await R.rejectOrder(order.vertical, order.id, reason); } catch { /* the offer will expire by itself */ }
  }), [guard]);

  // What the rider answered on the floating request card or in the notification. Each answer is handled once: Accept takes the offer when it is
  // still open (and says so when it is not), Reject refuses it (the phone may already have told the server; saying it again changes nothing).
  applyActionsRef.current = (list, complete) => {
    deliveryAlert.orderActions().forEach(a => {
      const offer = list.find(o => String(o.id) === a.orderId);
      if (a.action === 'accept') {
        if (offer) { if (!busy) { deliveryAlert.doneOrderAction(a.orderId); accept(offer); } } // busy: the next poll applies it
        else if (complete) { deliveryAlert.doneOrderAction(a.orderId); toast({ type: 'warning', title: 'Order not available', message: 'This request was taken or has run out.' }); }
      } else if (offer) { if (!busy) { deliveryAlert.doneOrderAction(a.orderId); reject(offer); } } else if (complete) deliveryAlert.doneOrderAction(a.orderId);
    });
  };

  /** Drop an offer locally when its 60 seconds are up (the server expires it too). */
  const expireOffer = useCallback(order => { dismissed.current.set(order.key, order.offeredAt || ''); setOffers(list => list.filter(x => x.key !== order.key)); deliveryAlert.stopRinging(); }, []);

  /** The next step of the delivery. `name`: 'reachedPickup' | 'confirmPickup' | 'reachedDrop'. */
  const advance = useCallback((name, body) => guard(name, async () => {
    const a = activeRef.current; if (!a) return null;
    const call = { reachedPickup: R.reachedPickup, confirmPickup: R.confirmPickup, reachedDrop: R.reachedDrop }[name];
    try {
      const r = await call(a.vertical, a.id, ...(name === 'confirmPickup' ? [{ ...body, latitude: posRef.current?.lat, longitude: posRef.current?.lng }] : []));
      const o = withDistances(keepPickup(mapOrder(r.order, a.vertical), a), posRef.current);
      setActive(prev => ({ ...o, billImage: o.billImage || prev?.billImage || '' }));
      return o;
    } catch (e) {
      // The pickup form shows these next to the field it is about (wrong order number / code / QR, missing photo, expired or locked code).
      if (['ORDER_NUMBER_MISMATCH', 'WRONG_PICKUP_OTP', 'WRONG_PICKUP_QR', 'PICKUP_PHOTO_REQUIRED', 'PICKUP_CODE_EXPIRED', 'PICKUP_LOCKED'].includes(e.code)) throw e;
      if (e.status === 404 || e.status === 409) { await loadActive(); }
      toast({ type: 'error', title: 'Could not update', error: e });
      return null;
    }
  }), [guard, toast, loadActive]);

  /** Delivery code from the customer -> verify -> complete (cash is collected by the server on complete). Returns true when delivered. */
  const deliver = useCallback((otp, rating) => guard('deliver', async () => {
    const a = activeRef.current; if (!a) return false;
    try {
      await R.verifyDropOtp(a.vertical, a.id, otp);
      finishing.current = a.key;
      const r = await R.completeOrder(a.vertical, a.id, rating ? { rating } : {});
      const done = mapOrder(r.order, a.vertical);
      setFinished({ order: { ...done, drop: a.drop, pickup: a.pickup }, earning: done.earning || a.earning });
      setActive(null); setOffers([]);
      loadToday();
      return true;
    } catch (e) {
      finishing.current = '';
      throw e; // the caller shows the exact reason (wrong code, payment pending...) next to the input
    }
  }), [guard, loadToday]);

  const releaseOrder = useCallback(async reason => {
    const a = activeRef.current; if (!a) return false;
    try {
      await R.requestReassign(a.vertical, { orderId: a.id, reason });
      toast({ type: 'success', title: 'Request sent', message: 'Support will reassign this order. Please wait for confirmation.' });
      return true;
    } catch (e) { toast({ type: 'error', title: 'Could not send request', error: e }); return false; }
  }, [toast]);

  const value = useMemo(() => ({
    isOnline, toggling, gps, position, offers, active, today, finished, cancelledNote, busy, online,
    goOnline, goOffline, syncAvailability, accept, reject, expireOffer, advance, deliver, releaseOrder, reloadActive: loadActive, reloadToday: loadToday, pollOffers,
    dismissFinished: () => setFinished(null), dismissCancelled: () => setCancelledNote(null), setActive,
  }), [isOnline, toggling, gps, position, offers, active, today, finished, cancelledNote, busy, online, goOnline, goOffline, syncAvailability, accept, reject, expireOffer, advance, deliver, releaseOrder, loadActive, loadToday, pollOffers]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
