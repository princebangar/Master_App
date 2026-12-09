import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { AppState } from 'react-native';
import { useAuth } from './AuthContext';
import { featureOn } from './AppConfigContext';
import {
  listOrders,
  getOrder as fetchOrder,
  cancelOrder as cancelOnServer,
  rateOrder as rateOnServer,
} from '../api/commerce';
import { start as startRealtime, stop as stopRealtime, on as onRealtime, onStatus, isConnected } from '../api/realtime';
import {
  listRides,
  getRide,
  cancelRide as cancelRideOnServer,
  rateRide as rateRideOnServer,
  boostRide as boostRideOnServer,
} from '../api/taxi';

/** Stage labels per order type; the last stage means the order is finished. */
export const STAGES = {
  food: ['Order placed', 'Confirmed', 'Preparing', 'On the way', 'Delivered'],
  grocery: ['Order placed', 'Packed', 'On the way', 'Delivered'],
  service: ['Booked', 'Professional assigned', 'On the way', 'In progress', 'Completed'],
  ride: ['Finding driver', 'Driver assigned', 'Arriving', 'On trip', 'Completed'],
};

const POLL_MS = 8000; // no live connection: ask the server this often while something is active
const POLL_LIVE_MS = 45000; // live connection open: only a safety net
const EVENT_DELAY_MS = 250; // events for one order that arrive together are answered by one reload

const ORDER_EVENTS = ['order_status_update', 'delivery_drop_otp', 'payment_confirmed', 'refund_processed'];
const RIDE_EVENTS = ['rideSearchUpdate', 'rideAccepted', 'ride:status:updated', 'rideCancelled'];

const OrdersCtx = createContext({
  orders: [],
  loading: false,
  loaded: false,
  error: '',
  live: false,
  refresh: async () => {},
  addOrder: () => {},
  placeOrder: () => null,
  cancelOrder: async () => ({ ok: false }),
  rateOrder: async () => {},
  boostRide: async () => null,
  getOrder: () => null,
  loadOrder: async () => null,
});

/** True when one order holds items from more than one shop or source. */
export const isMixedOrder = o =>
  new Set((o?.items ?? []).map(i => `${i.source ?? ''}|${i.shop ?? ''}`)).size > 1;

export const isFinished = o => o.status !== 'active';
/** True while the server still allows cancelling. */
export const canCancel = o => !!o && o.status === 'active' && o.cancellation?.allowed !== false;

const byNewest = (a, b) => b.createdAt - a.createdAt;
const sameOrder = (a, b) => a.id === b.id && a.type === b.type;
const verticalOf = o => (o.type === 'grocery' ? 'qc' : 'food');

/**
 * Some answers (cancel) carry only the store's id, so the mapped order would be called just "Store" / "Restaurant". Keep the
 * name, picture and place we already had for that order.
 */
const keepShop = (o, prev) => {
  if (!prev || !o.vertical || !o.raw || typeof o.raw.restaurantId === 'object') return o;
  return {
    ...o,
    title: prev.title,
    storeImage: o.storeImage || prev.storeImage,
    storeLocation: o.storeLocation || prev.storeLocation,
    items: (o.items || []).map(item => ({ ...item, shop: prev.title })),
  };
};

/**
 * The customer's orders and rides, from the server. A list refresh runs at launch, when the app comes back to the front,
 * and every few seconds while something is still active, so tracking follows what the kitchen, the rider and the driver do.
 */
export function OrdersProvider({ children }) {
  const { user } = useAuth();
  const uid = user ? String(user.id ?? user._id ?? 'u') : ''; // reload for another account, not for a new object of the same one
  const [orders, setOrders] = useState([]);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false); // `loaded`: the first load has finished (ok or failed). Skeleton placeholders belong to that first load only; a pull or a background reload must not bring them back (that was the second loader after the pull spinner).
  const [error, setError] = useState('');
  const local = useRef([]); // service bookings made on this device (there is no service backend yet)
  const ordersRef = useRef(orders);
  ordersRef.current = orders;

  const refresh = useCallback(async () => {
    if (!user) {
      setOrders([]);
      setLoaded(false);
      return;
    }
    setLoading(true);
    try {
      const [food, qc, rides] = await Promise.all([
        // a module switched off (Master > Feature flags) has no orders to show and its API answers 404: not asked for
        featureOn('food') ? listOrders('food').catch(e => e) : [],
        featureOn('qc') ? listOrders('qc').catch(e => e) : [],
        featureOn('taxi') ? listRides().catch(e => e) : [],
      ]);
      const failed = [food, qc, rides].find(r => r instanceof Error);
      // A list that failed keeps what we already had for that type, so one slow endpoint does not blank the tab.
      const keepType = t => ordersRef.current.filter(o => o.type === t);
      // The list is a thinner copy than the full order: do not let it wipe the delivery code and rider already loaded.
      const known = new Map(ordersRef.current.map(o => [o.id, o]));
      const enrich = o => {
        const prev = known.get(o.id);
        if (!prev || o.status !== 'active') return o;
        return {
          ...o,
          otp: o.otp || prev.otp || '',
          partner: o.partner && o.partner.name !== 'Delivery partner' ? o.partner : prev.partner || o.partner,
          cancellation: o.cancellation || prev.cancellation || null,
        };
      };
      setOrders(
        [
          ...(food instanceof Error ? keepType('food') : food.map(enrich)),
          ...(qc instanceof Error ? keepType('grocery') : qc.map(enrich)),
          ...(rides instanceof Error ? keepType('ride') : rides),
          ...local.current,
        ].sort(byNewest),
      );
      setError(failed ? failed.message : '');
    } finally {
      setLoading(false);
      setLoaded(true);
    }
  }, [uid]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    refresh();
  }, [refresh]);

  // The live connection: open while signed in, closed at sign-out.
  const [live, setLive] = useState(isConnected());
  useEffect(() => onStatus(setLive), []);
  useEffect(() => {
    if (uid) startRealtime();
    else stopRealtime();
    return undefined;
  }, [uid]);
  useEffect(() => stopRealtime, []);

  // With the live connection open the list is refreshed by the server's events, so the timer is only a slow safety net.
  const hasActive = orders.some(o => o.status === 'active' && o.type !== 'service');
  useEffect(() => {
    if (!user || !hasActive) return undefined;
    const timer = setInterval(() => {
      if (AppState.currentState === 'active') refresh();
    }, live ? POLL_LIVE_MS : POLL_MS);
    return () => clearInterval(timer);
  }, [user, hasActive, live, refresh]);
  useEffect(() => {
    const sub = AppState.addEventListener('change', st => {
      if (st === 'active') refresh();
    });
    return () => sub.remove();
  }, [refresh]);

  /** Puts a just-placed order (or a changed one) into the list. */
  const addOrder = useCallback(o => {
    setOrders(cur => [keepShop(o, cur.find(x => sameOrder(x, o))), ...cur.filter(x => !sameOrder(x, o))].sort(byNewest));
  }, []);

  /** A booking that only exists on this device (home services have no server yet). */
  const placeOrder = useCallback(
    o => {
      const order = {
        ...o,
        id: `S${Date.now()}`,
        stage: 0,
        status: 'active',
        createdAt: Date.now(),
        rating: 0,
        partner: null,
        otp: '',
      };
      local.current = [order, ...local.current];
      addOrder(order);
      return order;
    },
    [addOrder],
  );

  const loadOrder = useCallback(
    async (id, type) => {
      const known = ordersRef.current.find(o => o.id === id);
      const t = type || known?.type;
      if (!t || t === 'service') return known || null;
      try {
        const fresh = t === 'ride' ? await getRide(id) : await fetchOrder(verticalOf({ type: t }), id);
        addOrder(fresh);
        return fresh;
      } catch (e) {
        return known || null;
      }
    },
    [addOrder],
  );

  // The server says something changed: reload that order (or the whole list when it is not one we know), a moment later so a burst is one reload.
  useEffect(() => {
    if (!uid) return undefined;
    const timers = new Map();
    const reload = (id, type) => {
      const key = id ? `${type}:${id}` : '*';
      clearTimeout(timers.get(key));
      timers.set(
        key,
        setTimeout(() => {
          timers.delete(key);
          if (id) loadOrder(id, type);
          else refresh();
        }, EVENT_DELAY_MS),
      );
    };
    const aboutOrder = p => {
      const id = String(p?.orderMongoId || p?._id || '');
      const known = ordersRef.current.find(o => o.id === id && o.type !== 'ride');
      known ? reload(id, known.type) : reload('', '');
    };
    const aboutRide = p => {
      const id = String(p?.rideId || '');
      ordersRef.current.some(o => o.id === id && o.type === 'ride') ? reload(id, 'ride') : reload('', '');
    };
    const offs = [
      ...ORDER_EVENTS.map(e => onRealtime(e, aboutOrder)),
      ...RIDE_EVENTS.map(e => onRealtime(e, aboutRide)),
      onRealtime('realtime-ready', () => refresh()), // first connect and every reconnect: catch up on what was missed
    ];
    return () => {
      offs.forEach(off => off());
      timers.forEach(t => clearTimeout(t));
    };
  }, [uid, loadOrder, refresh]);

  /** Cancels on the server. Resolves { ok, message, order }. The server decides whether it is still allowed and what is refunded. */
  const cancelOrder = useCallback(
    async (id, reason = '') => {
      const o = ordersRef.current.find(x => x.id === id);
      if (!o) return { ok: false, message: 'Order not found.' };
      try {
        const r =
          o.type === 'ride'
            ? await cancelRideOnServer(id, reason)
            : await cancelOnServer(verticalOf(o), id, reason);
        addOrder(r.order);
        return { ok: true, order: r.order, refund: r.refund, charges: r.charges };
      } catch (e) {
        await loadOrder(id, o.type);
        return { ok: false, message: e.message };
      }
    },
    [addOrder, loadOrder],
  );

  /** Adds a step to a searching ride's fare; the ride in the list becomes the answer (new fare, steps still allowed). */
  const boostRide = useCallback(
    async (id, amount) => {
      const r = await boostRideOnServer(id, amount);
      addOrder(r);
      return r;
    },
    [addOrder],
  );

  const rateOrder = useCallback(async (id, rating) => {
    const o = ordersRef.current.find(x => x.id === id);
    if (!o) return;
    setOrders(cur => cur.map(x => (x.id === id ? { ...x, rating } : x)));
    try {
      if (o.type === 'ride') await rateRideOnServer(id, rating);
      else if (o.type !== 'service') await rateOnServer(verticalOf(o), id, rating);
    } catch (e) {
      setOrders(cur => cur.map(x => (x.id === id ? { ...x, rating: o.rating } : x)));
      throw e;
    }
  }, []);

  const value = useMemo(
    () => ({
      orders,
      loading,
      loaded,
      error,
      live,
      refresh,
      addOrder,
      placeOrder,
      cancelOrder,
      rateOrder,
      boostRide,
      loadOrder,
      getOrder: id => orders.find(o => o.id === id) ?? null,
    }),
    [orders, loading, loaded, error, live, refresh, addOrder, placeOrder, cancelOrder, rateOrder, boostRide, loadOrder],
  );
  return <OrdersCtx.Provider value={value}>{children}</OrdersCtx.Provider>;
}
export const useOrders = () => useContext(OrdersCtx);
