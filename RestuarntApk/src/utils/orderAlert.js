import { NativeEventEmitter, NativeModules, Platform } from 'react-native';

/**
 * The new-order alert's native side (android/.../OrderAlertModule.kt): the loud ring, and the orders that arrived while the app was closed.
 * On a phone without it (iOS, a build made before it existed) every call quietly does nothing, so the app never breaks for want of a ring.
 */
const M = Platform.OS === 'android' ? NativeModules.OrderAlert : null;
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

export const orderAlert = {
  available: !!M,
  /** Alerts that arrived while the app was not running: [{ orderId, orderMongoId, itemCount, total, customerName, title, body }]. Handed over once. */
  async consume() {
    if (!M) return [];
    try { return parse(await M.consume()); } catch { return []; }
  },
  /** Calls `cb(alert)` for each new order while the app is running. Returns a function that stops listening. */
  subscribe(cb) {
    if (!emitter) return () => {};
    const sub = emitter.addListener('orderAlert', s => parse(s).forEach(cb));
    return () => sub.remove();
  },
  /** Tell the phone which ring the admin chose ('' = the phone's own alarm tone). */
  setSoundUrl(url) { try { M?.setSoundUrl(url || ''); } catch { /* keeps the current ring */ } },
  startRinging(ms = 60000) { try { M?.startRinging(ms); } catch { /* no ring */ } },
  /** Stops the ring and takes the new-order notification away. */
  stopRinging() { try { M?.stopRinging(); } catch { /* nothing ringing */ } },
  /** Tell the phone whether someone is signed in: a request push for a signed-out account does not ring. Signing out also stops any ring. */
  setSignedIn(on) { try { if (M?.setSignedIn) M.setSignedIn(!!on); else if (!on) M?.stopRinging(); } catch { /* older build: rings as before */ } },
  async isRinging() {
    if (!M) return false;
    try { return !!(await M.isRinging()); } catch { return false; }
  },
  /** Whether a new order should ring the phone (the Settings switch). Kept on the phone so it also holds when the app is closed. */
  setRingEnabled(on) { try { M?.setRingEnabled(!!on); } catch { /* ignore */ } },
  async getRingEnabled() {
    if (!M) return true;
    try { return !!(await M.getRingEnabled()); } catch { return true; }
  },
  /** A worker on duty: the phone's own service sends the position, whatever is on screen. */
  startSharing(tokens, apiBase, idleMs) { try { M?.startSharing?.(JSON.stringify(tokens), apiBase, idleMs); } catch { /* the app sends it while open */ } },
  stopSharing() { try { M?.stopSharing?.(); } catch { /* nothing running */ } },
  /** Whether the phone may stop the app with the screen off: { aggressive, frozenAt }. Phones without it say no. */
  async batteryState() {
    if (!M?.batteryState) return { aggressive: false, frozenAt: 0 };
    try { return await M.batteryState(); } catch { return { aggressive: false, frozenAt: 0 }; }
  },
  openBatterySettings() { try { M?.openBatterySettings?.(); } catch { /* no settings screen */ } },
  /** "Display over other apps": lets the request card float over whatever is on screen. Phones without it say yes. */
  async canDrawOverlays() {
    if (!M?.canDrawOverlays) return true;
    try { return !!(await M.canDrawOverlays()); } catch { return true; }
  },
  openOverlaySettings() { try { M?.openOverlaySettings?.(); } catch { /* no settings screen */ } },
  /** What the floating card needs with the app closed: 'food' | 'qc' | 'worker', and the API address. */
  setCardContext(business, apiBase) { try { M?.setCardContext?.(business || 'food', apiBase || ''); } catch { /* the card uses its defaults */ } },
  /** Android 14+ can switch full-screen alerts off for an app. */
  async canUseFullScreen() {
    if (!M) return true;
    try { return !!(await M.canUseFullScreenIntent()); } catch { return true; }
  },
  openFullScreenSettings() { try { M?.openFullScreenSettings(); } catch { /* ignore */ } },
};
