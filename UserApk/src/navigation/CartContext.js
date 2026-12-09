import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { loadPref, savePref } from '../utils/storage';
import { useActiveService } from './activeService';
import { useToast } from '../components/Kit';
import { useAuth } from './AuthContext';

const CartCtx = createContext({
  items: [],
  count: 0,
  total: 0,
  coupon: null,
  source: 'food',
  vertical: 'food',
  lastVertical: 'food',
  storeId: '',
  shop: '',
  qtyOf: () => 0,
  qtyOfItem: () => 0,
  add: () => {},
  dec: () => {},
  remove: () => {},
  clear: () => {},
  reprice: () => {},
  setCoupon: () => {},
  claimFreebie: false,
  setClaimFreebie: () => {},
});

const CartVerticalCtx = createContext(null);

const CART_KEY = 'user.cart.v2';

// the service of the last cart that had something in it: an emptied cart has no lines, but "Browse" must still lead back to that service
let lastVertical = 'food';

/** The key of one cart line: the same dish with another size or other add-ons is a separate line. */
export const lineId = ({ itemId, variantId = '', addonIds = [], store99 = false }) =>
  [itemId, variantId, [...addonIds].sort().join('+'), store99 ? '99' : ''].join('|');

/**
 * The cart's unit prices brought up to date with the lines the server just priced (`lines`: { itemId, variantId, price, addonsTotal, isFreebie }).
 * A price that changed while the item sat in the cart (the restaurant edited it, a discount started) is shown at its new value, so the line,
 * the bar and the bill agree. Returns the SAME array when nothing changed, so nothing re-renders for nothing.
 */
export function repriceItems(items, lines) {
  const priced = (lines || []).filter(l => l && !l.isFreebie && l.itemId);
  if (!priced.length) return items;
  let changed = false;
  const next = items.map(i => {
    const hit = priced.find(l => String(l.itemId) === String(i.itemId) && String(l.variantId || '') === String(i.variantId || ''));
    if (!hit) return i;
    const unit = (Number(hit.price) || 0) + (Number(hit.addonsTotal) || 0);
    if (!(unit > 0) || Math.abs(unit - i.price) < 0.005) return i;
    changed = true;
    return { ...i, price: unit };
  });
  return changed ? next : items;
}

/**
 * Cart lines carry what the server needs (`itemId`, `variantId`, `addonIds`) and what the screens show (`name`, `price`, `image`).
 * `price` is the unit price including the chosen size and add-ons, for display only: the server prices the order itself.
 * There is one cart PER SERVICE: Food ('food') and Dailyneeds ('qc') each keep their own, side by side. Rides has no cart.
 * Inside one service a cart holds ONE store at a time (`storeId`); adding from another store of the same service starts a new cart straight away.
 * The context shows the cart of the service the customer is in (the one Home is on), so the Food cart appears only in Food and the
 * Dailyneeds cart only in Dailyneeds; the other one waits untouched until they go back.
 */
const CART_OF_SERVICE = { food: 'food', grocery: 'qc' };
const vOf = item => item.vertical || 'food';

export function CartProvider({ children }) {
  const [all, setAll] = useState([]);
  const [coupons, setCoupons] = useState({});
  // whether the customer chose to take the free item their order unlocked, per service; not saved (asked again after a restart)
  const [claims, setClaims] = useState({});
  const toast = useToast(); // may be undefined where no ToastProvider is mounted (tests)
  const toastRef = useRef(toast);
  toastRef.current = toast;
  const service = useActiveService();
  const cartV = CART_OF_SERVICE[service] || null; // null on Rides (and Services): no cart there
  const loaded = useRef(false);
  const allRef = useRef(all);
  allRef.current = all;
  const cartVRef = useRef(cartV);
  cartVRef.current = cartV;

  // A cart belongs to the person who filled it: when a signed-in customer logs out, or another account signs in on this phone,
  // the carts are emptied. A guest who signs in keeps the cart they built (the usual "log in to check out" path).
  const { user } = useAuth();
  const uid = user ? String(user.id ?? user._id ?? 'u') : '';
  const lastUid = useRef(uid);
  useEffect(() => {
    const was = lastUid.current;
    lastUid.current = uid;
    if (!was || was === uid) return;
    setAll([]);
    setCoupons({});
    setClaims({});
    allRef.current = [];
  }, [uid]);

  useEffect(() => {
    loadPref(CART_KEY, null).then(saved => {
      if (saved?.items?.length && !allRef.current.length) {
        setAll(saved.items);
        // an older save had one coupon for its one cart
        setCoupons(saved.coupons || (saved.coupon ? { [saved.items[0].vertical || 'food']: saved.coupon } : {}));
      }
      loaded.current = true;
    });
  }, []);
  useEffect(() => {
    if (loaded.current) savePref(CART_KEY, { items: all, coupons });
  }, [all, coupons]);

  // A coupon belongs to a cart with items: when the last item of a cart goes (removed, decreased to zero or cleared), its coupon goes too.
  useEffect(() => {
    setCoupons(cur => {
      let changed = false;
      const next = { ...cur };
      Object.keys(cur).forEach(v => {
        if (cur[v] && !all.some(i => vOf(i) === v)) {
          next[v] = null;
          changed = true;
        }
      });
      return changed ? next : cur;
    });
    // the same for the free-item choice: an emptied cart starts without it
    setClaims(cur => {
      const gone = Object.keys(cur).filter(v => cur[v] && !all.some(i => vOf(i) === v));
      return gone.length ? { ...cur, ...Object.fromEntries(gone.map(v => [v, false])) } : cur;
    });
  }, [all]);

  const items = useMemo(() => (cartV ? all.filter(i => vOf(i) === cartV) : []), [all, cartV]);
  const coupon = cartV ? coupons[cartV] ?? null : null;
  const claimFreebie = cartV ? !!claims[cartV] : false;

  const put = useCallback(item => {
    const id = item.id || lineId(item);
    setAll(cur => {
      const hit = cur.find(i => i.id === id);
      return hit
        ? cur.map(i => (i.id === id ? { ...i, qty: i.qty + 1 } : i))
        : [...cur, { ...item, id, itemId: item.itemId || item.id, vertical: vOf(item), qty: 1 }];
    });
  }, []);

  /** Adds one. If this service's cart holds another store's items, that cart is replaced right away (no question); the other service's cart is not touched. Resolves true when the item went in. */
  const add = useCallback(
    async item => {
      const v = vOf(item);
      const mine = allRef.current.filter(i => vOf(i) === v);
      if (mine.length && mine[0].storeId && item.storeId && mine[0].storeId !== item.storeId) {
        const rest = allRef.current.filter(i => vOf(i) !== v);
        // the old cart is dropped without a question (by design); say so, or the customer wonders where their items went
        toastRef.current?.show?.(`Your cart now has items from ${item.shop || item.storeName || 'this restaurant'} only. The earlier ones were removed.`, { tone: 'info' });
        setAll(rest);
        setCoupons(c => ({ ...c, [v]: null }));
        setClaims(c => ({ ...c, [v]: false }));
        allRef.current = rest;
      }
      put(item);
      return true;
    },
    [put],
  );
  const reprice = useCallback(lines => setAll(cur => repriceItems(cur, lines)), []);
  const dec = useCallback(id => {
    setAll(cur =>
      cur.flatMap(i => (i.id !== id ? [i] : i.qty > 1 ? [{ ...i, qty: i.qty - 1 }] : [])),
    );
  }, []);
  const remove = useCallback(id => setAll(cur => cur.filter(i => i.id !== id)), []);
  /** Empties the cart of the service the customer is in (after its order is placed); the other service's cart stays. */
  const clear = useCallback(() => {
    const v = cartVRef.current;
    if (!v) return;
    setAll(cur => cur.filter(i => vOf(i) !== v));
    setCoupons(c => ({ ...c, [v]: null }));
    setClaims(c => ({ ...c, [v]: false }));
  }, []);
  const setCoupon = useCallback(c => {
    const v = cartVRef.current;
    if (v) setCoupons(cur => ({ ...cur, [v]: c }));
  }, []);
  const setClaimFreebie = useCallback(on => {
    const v = cartVRef.current;
    if (v) setClaims(cur => (!!cur[v] === !!on ? cur : { ...cur, [v]: !!on }));
  }, []);

  const value = useMemo(
    () => {
      if (cartV) lastVertical = cartV;
      return {
      items,
      count: items.reduce((n, i) => n + i.qty, 0),
      total: items.reduce((n, i) => n + i.qty * i.price, 0),
      coupon,
      source: items[0]?.source ?? (cartV === 'qc' ? 'grocery' : 'food'),
      vertical: items[0]?.vertical ?? cartV ?? 'food',
      lastVertical,
      storeId: items[0]?.storeId ?? '',
      shop: items[0]?.shop ?? '',
      qtyOf: id => items.find(i => i.id === id)?.qty ?? 0,
      /** Quantity of one dish across all its sizes / add-on combinations (the stepper on a menu row). */
      qtyOfItem: itemId => items.filter(i => i.itemId === itemId).reduce((n, i) => n + i.qty, 0),
      add,
      dec,
      remove,
      clear,
      reprice,
      setCoupon,
      claimFreebie,
      setClaimFreebie,
      };
    },
    [items, coupon, claimFreebie, cartV, add, dec, remove, clear, reprice, setCoupon, setClaimFreebie],
  );
  const verticalData = useMemo(() => {
    const build = v => {
      const list = all.filter(i => vOf(i) === v);
      const qtyMap = new Map();
      for (const i of list) qtyMap.set(i.itemId, (qtyMap.get(i.itemId) || 0) + i.qty);
      return {
        items: list,
        qtyOfItem: id => qtyMap.get(id) || 0,
        add,
        dec,
      };
    };
    return { food: build('food'), qc: build('qc') };
  }, [all, add, dec]);

  return (
    <CartVerticalCtx.Provider value={verticalData}>
      <CartCtx.Provider value={value}>{children}</CartCtx.Provider>
    </CartVerticalCtx.Provider>
  );
}
export const useCart = () => useContext(CartCtx);

const EMPTY_VERTICAL_CART = { items: [], qtyOfItem: () => 0, add: async () => false, dec: () => {} };
/** Cart slice for a single service ('food' | 'grocery' | 'qc'); never changes when switching Home tabs. */
export const useCartFor = service => {
  const ctx = useContext(CartVerticalCtx);
  if (!ctx) return EMPTY_VERTICAL_CART;
  return service === 'grocery' || service === 'qc' ? ctx.qc : ctx.food;
};
