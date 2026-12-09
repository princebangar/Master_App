import { NativeEventEmitter, NativeModules, Platform } from 'react-native';

/**
 * The delivery-request alert's native side (android/.../DeliveryAlertModule.kt): the loud ring and full-screen alert for a request that arrives
 * while the app is closed, and the "full-screen alerts" permission. On a phone without it (iOS, a build made before it existed) every call quietly
 * does nothing, so the app never breaks for want of a ring.
 */
const M = Platform.OS === 'android' ? NativeModules.DeliveryAlert : null;
const emitter = M ? new NativeEventEmitter(M) : null;

const parse = s => {
  if (!s) return [];
  try {
    const v = JSON.parse(s);
    return (Array.isArray(v) ? v : [v]).filter(Boolean);
  } catch {
    return [];
  }
};

// Ride and parcel offers are answered by the Rides & Parcels part of the app (context/JobContext), not by the delivery part: it listens here.
const rideListeners = new Set();
// What the rider answered on the floating request card or in the notification ("Accept" / "Reject"). It can arrive before the ride screen's code is
// running (the app was closed), so it is kept here until that code has the open offers to apply it (`rideActions`, `doneRideAction`).
// One answer per ride: ride id -> { action, rideId, at }. It stays until the ride code says it has handled it, and the same answer told again
// (the phone hands it over twice: as an event and from its store) is ignored.
const rideActions = new Map();
const handledRide = new Set();
const ACTION_KEEP_MS = 60_000;
// The same for food and grocery deliveries (context/DutyContext applies them): order id -> { action, orderId, vertical, at }.
const orderActions = new Map();
const keepOrderActions = list => list.forEach(a => {
  if (a.kind === 'order' && a.orderMongoId && (a.action === 'accept' || a.action === 'reject')) {
    const id = String(a.orderMongoId);
    if (!orderActions.has(id)) orderActions.set(id, { action: a.action, orderId: id, vertical: a.vertical || '', at: Date.now() });
  }
});
const fireRide = list => {
  keepOrderActions(list);
  const rides = list.filter(a => a.kind === 'ride');
  if (!rides.length) return;
  rides.forEach(a => {
    if ((a.action !== 'accept' && a.action !== 'reject') || !a.rideId) return;
    const rideId = String(a.rideId);
    if (!rideActions.has(rideId) && !handledRide.has(`${rideId}:${a.action}`)) rideActions.set(rideId, { action: a.action, rideId, at: Date.now() });
  });
  rideListeners.forEach(cb => { try { cb(); } catch { /* a listener must not break the others */ } });
};
if (emitter) emitter.addListener('deliveryAlert', s => fireRide(parse(s)));
// How many ride offers are open now: the ring a ride started must not be cut off just because there is no delivery request.
let rideOffers = 0;

export const deliveryAlert = {
  available: !!M,
  /** Called when a ride request rang the phone (while the app was closed or open). Returns a function that stops listening. */
  onRide(cb) { rideListeners.add(cb); return () => rideListeners.delete(cb); },
  setRideOffers(n) { rideOffers = n; },
  /** The Accept / Reject answers given outside the app that are still fresh: [{ action, rideId }]. Kept until `doneRideAction`. */
  rideActions() {
    rideActions.forEach((a, id) => { if (Date.now() - a.at >= ACTION_KEEP_MS) rideActions.delete(id); });
    return [...rideActions.values()];
  },
  doneRideAction(rideId) {
    const a = rideActions.get(String(rideId));
    if (a) handledRide.add(`${a.rideId}:${a.action}`);
    rideActions.delete(String(rideId));
  },
  /** The delivery answers given outside the app that are still fresh. They stay until `doneOrderAction` says they were handled. */
  orderActions() {
    orderActions.forEach((a, id) => { if (Date.now() - a.at >= ACTION_KEEP_MS) orderActions.delete(id); });
    return [...orderActions.values()];
  },
  doneOrderAction(orderId) { orderActions.delete(String(orderId)); },
  /** Whether the phone may stop the app with the screen off: { aggressive, frozenAt }. Phones without it say no. */
  async batteryState() {
    if (!M?.batteryState) return { aggressive: false, frozenAt: 0 };
    try { return await M.batteryState(); } catch { return { aggressive: false, frozenAt: 0 }; }
  },
  openBatterySettings() { try { M?.openBatterySettings?.(); } catch { /* no settings screen */ } },
  /** "Display over other apps": lets the request card float over whatever is on screen. Phones without the module say yes. */
  async canDrawOverlays() {
    if (!M?.canDrawOverlays) return true;
    try { return !!(await M.canDrawOverlays()); } catch { return true; }
  },
  openOverlaySettings() { try { M?.openOverlaySettings?.(); } catch { /* no settings screen */ } },
  /** The delivery side found nothing to answer: its cards go, and the ring stops unless a ride request is still open. */
  stopRingingUnlessRide() {
    if (M?.dismissKind) { try { M.dismissKind('order', !rideOffers); } catch { /* nothing to take down */ } } else if (!rideOffers) this.stopRinging();
  },
  /** No ride request is left: its cards go, and the ring stops unless a delivery card is still waiting. */
  dismissRides() { if (M?.dismissKind) { try { M.dismissKind('ride', true); } catch { /* nothing to take down */ } } else this.stopRinging(); },
  /** Requests that arrived while the app was not running: [{ orderId, orderMongoId, restaurantName, total, title, body }]. Handed over once. */
  async consume() {
    if (!M) return [];
    try { const list = parse(await M.consume()); fireRide(list); return list; } catch { return []; }
  },
  /** Calls `cb(alert)` for each new request while the app is running. Returns a function that stops listening. */
  subscribe(cb) {
    if (!emitter) return () => {};
    const sub = emitter.addListener('deliveryAlert', s => parse(s).forEach(cb));
    return () => sub.remove();
  },
  /** Tell the phone which ring the admin chose ('' = the phone's alarm tone). It downloads its own copy. */
  /** The API address, so the floating request card can refuse an offer by itself while the app is closed. */
  setApiBase(url) { try { M?.setApiBase?.(url || ''); } catch { /* the app refuses it when it next opens */ } },
  setSoundUrl(url) { try { M?.setSoundUrl(url || ''); } catch { /* keeps the current ring */ } },
  /** On duty: the phone's own service sends the position, whatever is on screen (components/LocationSharing.js decides when). */
  startSharing(tokens, apiBase, idleMs) { try { M?.startSharing?.(JSON.stringify(tokens), apiBase, idleMs); } catch { /* the app sends it while open */ } },
  stopSharing() { try { M?.stopSharing?.(); } catch { /* nothing running */ } },
  setRideSoundUrl(url) { try { M?.setRideSoundUrl?.(url || ''); } catch { /* keeps the current ring */ } },
  startRinging(ms = 60000, ride = false) { try { M?.startRinging(ms, !!ride); } catch { /* no ring */ } },
  /** Stops the ring and takes the request notification away. Safe to call when nothing rings. */
  stopRinging() { try { M?.stopRinging(); } catch { /* nothing ringing */ } },
  /** Tell the phone whether a rider is signed in: a request push for a signed-out account does not ring. Signing out also stops any ring. */
  setSignedIn(on) { try { if (M?.setSignedIn) M.setSignedIn(!!on); else if (!on) M?.stopRinging(); } catch { /* older build: rings as before */ } },
  async isRinging() {
    if (!M) return false;
    try { return !!(await M.isRinging()); } catch { return false; }
  },
  /** Android 14+ lets the rider switch "full screen alerts" off for the app. Earlier versions (and a phone without the module) say yes. */
  async canUseFullScreen() {
    if (!M) return true;
    try { return !!(await M.canUseFullScreenIntent()); } catch { return true; }
  },
  openFullScreenSettings() { try { M?.openFullScreenSettings(); } catch { /* no settings screen */ } },
};
