import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { isOnline } from '../utils/network';
import { Alert as AppAlert } from '../components/AppAlert';
import {
  fetchRestaurant,
  setAcceptingOrders,
  setRushMode,
  setPause,
  fetchFinance,
  fetchDailyEarnings,
  fetchWithdrawals,
  requestWithdrawalApi,
  fetchReviews,
  replyToReviewApi,
  fetchComplaints,
  fetchInvoices,
  fetchTickets,
  createTicket,
  fetchCoupons,
  createCouponApi,
  setCouponStatusApi,
  deleteCouponApi,
  fetchBogo,
  putBogo,
  fetchFreebie,
  putFreebie,
  fetchOrders,
  setOrderStatus,
  resendRiderRequest,
  fetchMenu,
  setFoodAvailable,
  fetchOutlet,
  fetchOutlets,
  fetchInsights,
  fetchOutletsSummary,
  switchOutlet,
  fetchCategories,
  fetchAddons,
  createAddon,
  updateAddon,
  deleteAddon,
  createCategory,
  updateCategory,
  deleteCategory,
  createFood,
  updateFood,
  deleteFood,
  createOutlet,
  removeOutlet,
  setOutletAccepting,
  savePreferences,
  fetchInbox,
  markInboxRead,
  markAllInboxRead,
  dismissInbox,
  clearInbox,
} from '../api/restaurant';
import { saveSession } from '../api/client';
import { startPush } from '../utils/push';
import { EMPTY_PROFILE, mapProfile, mapOrder, mapMenu, mapCategory, mapAddon, mapReview, mapComplaint, mapInvoice, mapTicket, mapCoupon, mapEarnings, mapNotification } from '../api/mappers';
import { useToast } from './ToastContext';
import { useTheme } from './ThemeContext';
import { useVocab } from '../utils/vertical';

const RestaurantContext = createContext();

const EMPTY_EARNINGS = {
  walletBalance: 0, todayEarnings: 0, todaySales: 0, todayCancelled: 0, todayOrders: 0, yesterdayEarnings: 0, yesterdayOrders: 0, dailySeries: [], thisWeekEarnings: 0, thisMonthEarnings: 0, pendingSettlement: 0, minimumWithdrawal: 0,
  bankAccount: { bankName: '', accountNumber: '', ifsc: '', holderName: '' }, recentWithdrawals: [], recentTransactions: [],
};

const POLL_MS = 20000;

// A poll that brings back the same data must not touch state: a new array (even an equal one) re-renders every screen that reads this context.
const same = (a, b) => { try { return JSON.stringify(a) === JSON.stringify(b); } catch { return false; } };
const keep = set => next => set(prev => (same(prev, next) ? prev : next));

/**
 * Live from the server: the restaurant profile, online/offline, orders, earnings and the menu.
 * Reports, analytics and timings are read from the server by their own screens (not kept here).
 */
export const RestaurantProvider = ({ children }) => {
  const { isQc } = useVocab();
  const { showToast } = useToast() || {};
  const fail = useCallback(
    (title, e) => showToast?.({ type: 'error', title, message: e?.message || 'Something went wrong. Please try again.', duration: 4000 }),
    [showToast],
  );

  // 'loading' until the first profile answer; 'error' if it never came (Dashboard offers a retry).
  const [loadStatus, setLoadStatus] = useState('loading');
  const [loadError, setLoadError] = useState('');
  const [profile, setProfile] = useState(EMPTY_PROFILE);
  const [orders, setOrders] = useState([]);
  const [categories, setCategories] = useState([]);
  // Every category the owner can use: the admin's (read only) and their own, with where each stands.
  const [categoryList, setCategoryList] = useState([]);
  const [addons, setAddons] = useState([]);
  const [menuItems, setMenuItems] = useState([]);
  const [bulkInfo, setBulkInfo] = useState({ enabled: false, maxDiscountPercent: null }); // bulk prices on for this store, and the admin's discount ceiling
  const [earnings, setEarnings] = useState(EMPTY_EARNINGS);
  // The outlet (address, zone, hours...): customers cannot order from this restaurant until it is complete.
  const [outlet, setOutlet] = useState({ data: null, complete: true, missing: [], review: null, loaded: false });
  // Orders, menu and earnings arrive after the profile. Until each has answered (well or badly) its screen shows placeholders, not an empty list.
  const [loaded, setLoaded] = useState({ orders: false, menu: false, earnings: false, insights: false });
  // Home screen extras: best sellers, busiest hours, cancellations, prep time (this outlet) and every outlet's day at a glance.
  const [insights, setInsights] = useState(null);
  const [outletsSummary, setOutletsSummary] = useState({ outlets: [], totals: null });
  const profileRef = useRef(null);
  const markLoaded = useCallback(key => { if (alive.current) setLoaded(l => (l[key] ? l : { ...l, [key]: true })); }, []);

  // Coupons, offers, reviews, complaints, statements and help tickets all come from the server. Each section has its own state
  // ('loading' | 'ready' | 'error') so its screen can show a skeleton, an empty message or a retry button.
  const [coupons, setCoupons] = useState([]);
  const [offers, setOffers] = useState({ bogo: { isActive: false, offers: [] }, freebie: { isActive: false, tiers: [] } });
  const [reviews, setReviews] = useState([]);
  const [reviewSummary, setReviewSummary] = useState({ rating: 0, totalRatings: 0, breakdown: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 } });
  const [sections, setSections] = useState({ reviews: 'loading', complaints: 'loading', invoices: 'loading', tickets: 'loading', promos: 'loading' });
  // The bell: the server inbox (this outlet's) and how many of it are unread.
  const [notifications, setNotifications] = useState([]);
  const [unreadNotificationsCount, setUnreadCount] = useState(0);
  // Every outlet on this owner's phone, for the switcher at the top.
  const [outlets, setOutlets] = useState([]);
  const [switchingOutlet, setSwitchingOutlet] = useState(false);
  // "All outlets": a read-only overview across the owner's outlets. The session stays on the open outlet; picking one clears it.
  const [viewAll, setViewAll] = useState(false);
  const { modePref, setThemeMode } = useTheme();
  const serverTheme = useRef(null); // what the server holds; null until the profile has been read
  const [supportTickets, setSupportTickets] = useState([]);
  const [complaints, setComplaints] = useState([]);
  const [invoices, setInvoices] = useState([]);

  const [isSoundAlertEnabled, setIsSoundAlertEnabled] = useState(true);

  const alive = useRef(true);
  const commission = useRef(0);
  const busy = useRef(new Set()); // ids with a request in flight: a second tap is ignored
  useEffect(() => () => { alive.current = false; }, []);

  const loadOrders = useCallback(async () => {
    const d = await fetchOrders('?limit=100');
    if (alive.current) keep(setOrders)((d?.orders || []).map(o => mapOrder(o, commission.current)));
  }, []);

  const loadEarnings = useCallback(async prof => {
    const [finance, daily, w] = await Promise.all([fetchFinance(), fetchDailyEarnings(30), fetchWithdrawals().catch(() => null)]);
    commission.current = finance?.commission?.value || 0;
    if (alive.current) {
      keep(setEarnings)(mapEarnings({ finance, daily, withdrawals: w?.withdrawals, profile: prof }));
      setProfile(p => ({ ...p, commissionRate: commission.current }));
    }
  }, []);

  const loadInsights = useCallback(async () => {
    const d = await fetchInsights(7);
    if (alive.current) keep(setInsights)(d || null);
  }, []);

  const loadOutletsSummary = useCallback(async () => {
    const d = await fetchOutletsSummary();
    if (alive.current) keep(setOutletsSummary)({ outlets: d?.outlets || [], totals: d?.totals || null });
  }, []);

  const loadMenu = useCallback(async () => {
    const { items, categories: cats, bulk } = mapMenu(await fetchMenu());
    if (alive.current) {
      keep(setMenuItems)(items);
      keep(setCategories)(cats);
      keep(setBulkInfo)(bulk);
    }
  }, []);

  const loadCategories = useCallback(async () => {
    const d = await fetchCategories();
    if (alive.current) keep(setCategoryList)((d?.categories || []).map(mapCategory));
  }, []);

  const loadAddons = useCallback(async () => {
    const d = await fetchAddons();
    if (alive.current) keep(setAddons)((d?.addons || []).map(mapAddon));
  }, []);

  /** Run one section's load and keep its state: a failure shows a retry on that screen only, and never blocks the rest of the app. */
  const section = useCallback(async (key, run) => {
    setSections(s => ({ ...s, [key]: 'loading' }));
    try {
      await run();
      if (alive.current) setSections(s => ({ ...s, [key]: 'ready' }));
    } catch (e) {
      if (alive.current) setSections(s => ({ ...s, [key]: 'error' }));
    }
  }, []);
  const loadReviews = useCallback(() => section('reviews', async () => {
    const d = await fetchReviews(50);
    if (!alive.current) return;
    setReviews((d?.reviews || []).map(mapReview));
    setReviewSummary({ rating: Number(d?.summary?.rating) || 0, totalRatings: Number(d?.summary?.totalRatings) || 0, breakdown: d?.summary?.breakdown || { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 } });
  }), [section]);
  const loadComplaints = useCallback(() => section('complaints', async () => {
    const d = await fetchComplaints(50);
    if (alive.current) setComplaints((d?.complaints || []).map(mapComplaint));
  }), [section]);
  const loadInvoices = useCallback(() => section('invoices', async () => {
    const d = await fetchInvoices(6);
    if (alive.current) setInvoices((d?.invoices || []).map(mapInvoice));
  }), [section]);
  const loadTickets = useCallback(() => section('tickets', async () => {
    const d = await fetchTickets();
    if (alive.current) setSupportTickets((d?.tickets || []).map(mapTicket));
  }), [section]);
  const loadPromos = useCallback(() => section('promos', async () => {
    const [c, b, f] = await Promise.all([fetchCoupons(), fetchBogo().catch(() => null), fetchFreebie().catch(() => null)]);
    if (!alive.current) return;
    setCoupons((c?.offers || []).map(mapCoupon));
    setOffers({ bogo: b?.offer || { isActive: false, offers: [] }, freebie: f?.offer || { isActive: false, tiers: [] } });
  }), [section]);

  const loadInbox = useCallback(async () => {
    const d = await fetchInbox(50);
    if (!alive.current) return;
    keep(setNotifications)((d?.items || []).map(mapNotification));
    setUnreadCount(Number(d?.unreadCount) || 0);
  }, []);

  const loadOutlets = useCallback(async () => {
    const d = await fetchOutlets();
    if (alive.current) keep(setOutlets)(d?.outlets || []);
  }, []);

  const loadOutlet = useCallback(async () => {
    try {
      const d = await fetchOutlet();
      if (alive.current) keep(setOutlet)({ data: d?.outlet || null, complete: !!d?.complete, missing: d?.missing || [], review: d?.review || null, loaded: true });
    } catch (e) {
      // Could not tell: show the form empty rather than a spinner forever, and no "set up" banner on a guess.
      if (alive.current) setOutlet(prev => ({ ...prev, complete: true, loaded: true }));
      throw e;
    }
  }, []);

  /** First load (and the Retry button): profile first, the rest alongside; a failed side-load never blocks the screen. */
  const loadAll = useCallback(async () => {
    setLoadStatus('loading');
    setLoadError('');
    setLoaded({ orders: false, menu: false, earnings: false, insights: false });
    try {
      const { restaurant } = await fetchRestaurant();
      const prof = mapProfile(restaurant);
      if (!alive.current) return;
      setProfile(prof);
      // The look the owner saved on the server wins over what this phone remembered.
      serverTheme.current = prof.themeMode;
      setThemeMode(prof.themeMode);
      setLoadStatus('ready');
      await Promise.allSettled([
        loadEarnings(prof).finally(() => markLoaded('earnings')),
        loadOrders().finally(() => markLoaded('orders')),
        loadMenu().finally(() => markLoaded('menu')),
        loadCategories(),
        loadAddons(),
        loadReviews(),
        loadComplaints(),
        loadInvoices(),
        loadTickets(),
        loadPromos(),
        loadInsights().finally(() => markLoaded('insights')),
        loadOutletsSummary(),
        loadOutlet(),
        loadInbox(),
        loadOutlets(),
      ]);
    } catch (e) {
      if (!alive.current) return;
      setLoadError(e?.message || 'Could not load your restaurant.');
      setLoadStatus('error');
    }
  }, [loadEarnings, loadOrders, loadMenu, loadCategories, loadAddons, loadReviews, loadComplaints, loadInvoices, loadTickets, loadPromos, loadInsights, loadOutletsSummary, loadOutlet, loadInbox, loadOutlets, markLoaded, setThemeMode]);

  useEffect(() => { loadAll(); }, [loadAll]);

  // New orders arrive while the app is open: poll quietly, and refresh when the app comes back to the front.
  useEffect(() => {
    if (loadStatus !== 'ready') return undefined;
    let n = 0;
    // Orders and the bell every 20 s; the money, the best sellers and the other outlets (they change slowly) every minute.
    // A tick is skipped while the app is in the background (nobody is looking, and a request there only wastes battery and data) and while the
    // previous one is still running (a slow connection must not stack requests); coming back to the front refreshes at once.
    let busy = false;
    const tick = (slow = false) => {
      if (AppState.currentState !== 'active' || busy || !isOnline()) return;
      busy = true;
      const calls = [loadOrders(), loadInbox()];
      if (slow) {
        calls.push(
          loadEarnings(profileRef.current || {}),
          loadInsights(),
          loadOutletsSummary(),
          // What the admin decides on (item, category and add-on approval, outlet changes, the outlet list) reaches the owner without a restart.
          loadMenu(), loadCategories(), loadAddons(), loadOutlet(), loadOutlets(),
        );
      }
      Promise.allSettled(calls).finally(() => { busy = false; });
    };
    const timer = setInterval(() => { n += 1; tick(n % 3 === 0); }, POLL_MS);
    const sub = AppState.addEventListener('change', st => { if (st === 'active') tick(true); });
    return () => { clearInterval(timer); sub.remove(); };
  }, [loadStatus, loadOrders, loadInbox, loadEarnings, loadInsights, loadOutletsSummary, loadMenu, loadCategories, loadAddons, loadOutlet, loadOutlets]);

  useEffect(() => { profileRef.current = profile; }, [profile]);

  /** Pull-to-refresh on the home screen: everything it shows, fresh. Never throws; a failed part keeps what it had. */
  const reloadDashboard = useCallback(async () => {
    await Promise.allSettled([
      loadEarnings(profileRef.current || {}), loadOrders(), loadMenu(), loadInsights(), loadOutletsSummary(), loadInbox(), loadOutlet(),
    ]);
  }, [loadEarnings, loadOrders, loadMenu, loadInsights, loadOutletsSummary, loadInbox, loadOutlet]);

  // Push: a message while the app is open refreshes the bell and the orders and tells the owner; with the app closed Android shows it.
  useEffect(() => {
    if (loadStatus !== 'ready' || !profile.id) return undefined;
    return startPush(msg => {
      loadInbox().catch(() => {});
      loadOrders().catch(() => {});
      const n = msg?.notification;
      if (n?.title) showToast?.({ type: 'info', title: n.title, message: n.body || '', duration: 4000 });
    });
  }, [loadStatus, profile.id, loadInbox, loadOrders, showToast]);

  // The light / dark choice is kept on the server (all of the owner's outlets), so it follows them to a new phone.
  useEffect(() => {
    if (serverTheme.current === null || modePref === serverTheme.current) return;
    const prev = serverTheme.current;
    serverTheme.current = modePref;
    savePreferences({ themeMode: modePref }).catch(e => {
      serverTheme.current = prev;
      fail('Could not save the theme', e);
    });
  }, [modePref, fail]);

  // Online / offline: instant on screen, undone if the server says no.
  const toggleOnline = async () => {
    if (busy.current.has('online')) return;
    busy.current.add('online');
    const next = !profile.isOnline;
    // Keep the outlets list (switcher) in step with the header switch.
    const put = v => {
      setProfile(p => ({ ...p, isOnline: v, ...(v ? { pausedUntil: null } : {}) }));
      setOutlets(list => list.map(o => (o.current ? { ...o, isAcceptingOrders: v } : o)));
    };
    put(next);
    try {
      await setAcceptingOrders(next);
    } catch (e) {
      put(!next);
      fail(next ? 'Could not go online' : 'Could not go offline', e);
      if (/inactive/i.test(e?.message || '')) loadOutlets?.().catch(() => {}); // the admin switched it off: show the list as it now is
    } finally {
      busy.current.delete('online');
    }
  };

  // Timed pause: no new orders for `minutes` (0 = resume now). Instant on screen, undone if the server says no.
  const pauseOrders = async minutes => {
    if (busy.current.has('pause')) return;
    busy.current.add('pause');
    const prev = profile.pausedUntil;
    setProfile(p => ({ ...p, pausedUntil: minutes ? new Date(Date.now() + minutes * 60000).toISOString() : null }));
    try {
      await setPause(minutes);
    } catch (e) {
      setProfile(p => ({ ...p, pausedUntil: prev }));
      fail(minutes ? 'Could not pause orders' : 'Could not resume orders', e);
    } finally {
      busy.current.delete('pause');
    }
  };

  // Rush mode: saved on the server, which tells customers the kitchen is busy (their time grows by the extra minutes).
  // The prep time shown here stretches by the same amount. Instant on screen, undone if the server says no.
  const toggleRushMode = async () => {
    if (busy.current.has('rush')) return;
    busy.current.add('rush');
    const next = !profile.isRushMode;
    const extra = profile.rushExtraMinutes || 15;
    const apply = on => setProfile(p => ({ ...p, isRushMode: on, prepTimeBufferMinutes: Math.max(0, (p.prepTimeBufferMinutes || (on ? 20 : 0)) + (on ? extra : -extra)) }));
    apply(next);
    try {
      await setRushMode(next);
    } catch (e) {
      apply(!next);
      fail(next ? 'Could not turn on rush mode' : 'Could not turn off rush mode', e);
    } finally {
      busy.current.delete('rush');
    }
  };

  const changeStatus = async (displayId, to, note, title, successNotification) => {
    const order = orders.find(o => o.id === displayId);
    if (!order || busy.current.has(order._id)) return false;
    busy.current.add(order._id);
    try {
      await setOrderStatus(order._id, to, note);
      // The server has done it. If only the refresh of the list fails (a dropped connection), say nothing wrong: the next refresh shows the new state.
      try { await loadOrders(); } catch { /* the poll or the reconnect refresh catches up */ }
      if (successNotification) addNotification(successNotification);
      return true;
    } catch (e) {
      fail(title, e);
      loadOrders().catch(() => {});
      return false;
    } finally {
      busy.current.delete(order._id);
    }
  };

  const acceptOrder = id =>
    changeStatus(id, 'preparing', '', 'Could not accept the order', {
      title: '👨‍🍳 Order in kitchen',
      message: `Order #${id} accepted. Cooking timer started.`,
      type: 'order',
    });

  // Nobody has taken the order yet: ask the delivery partners near the kitchen again. Says honestly how many were asked (or that none are near).
  const resendToRiders = async displayId => {
    const order = orders.find(o => o.id === displayId);
    if (!order || busy.current.has(order._id)) return false;
    busy.current.add(order._id);
    try {
      const r = await resendRiderRequest(order._id);
      try { await loadOrders(); } catch { /* the next refresh catches up */ }
      if (r?.noRidersNearby || !r?.notifiedCount) showToast?.({ type: 'warning', title: 'No delivery partner nearby', message: 'None are online close to you right now. We will keep looking, and you can ask again in a moment.', duration: 5000 });
      else showToast?.({ type: 'success', title: 'Request sent again', message: `${r.notifiedCount} delivery partner${r.notifiedCount === 1 ? '' : 's'} near you were asked.`, duration: 4000 });
      return true;
    } catch (e) {
      fail('Could not ask delivery partners again', e);
      return false;
    } finally {
      busy.current.delete(order._id);
    }
  };

  // Declining cancels the customer's order (and refunds a paid one), so one stray tap must not do it: the partner picks the reason first.
  const rejectOrder = (id, reason) => {
    if (reason) return changeStatus(id, 'cancelled_by_restaurant', reason, 'Could not reject the order');
    return new Promise(resolve => {
      const pick = why => () => resolve(changeStatus(id, 'cancelled_by_restaurant', why, 'Could not reject the order'));
      AppAlert.alert('Decline this order?', 'The customer is told and any online payment is refunded. Why are you declining?', [
        // a grocery store has no kitchen and is not a restaurant
        isQc
          ? { text: 'Too many orders', style: 'destructive', onPress: pick('Store is too busy') }
          : { text: 'Kitchen overloaded', style: 'destructive', onPress: pick('Kitchen Overloaded') },
        { text: 'Item out of stock', style: 'destructive', onPress: pick('Item out of stock') },
        { text: 'Closing soon', style: 'destructive', onPress: pick(isQc ? 'Store is closing soon' : 'Restaurant is closing soon') },
        { text: 'Keep the order', style: 'cancel', onPress: () => resolve(false) },
      ], { cancelable: false });
    });
  };

  const markOrderReady = id =>
    changeStatus(id, 'ready_for_pickup', '', 'Could not mark the order ready', {
      title: '📦 Order ready for handover',
      message: `Order #${id} is packed and ready for the rider.`,
      type: 'order',
    });

  // Stock on / off: instant, undone if the server refuses.
  const toggleItemStock = async itemId => {
    const item = menuItems.find(i => i.id === itemId);
    if (!item || busy.current.has(itemId)) return;
    busy.current.add(itemId);
    const next = !item.inStock;
    setMenuItems(prev => prev.map(i => (i.id === itemId ? { ...i, inStock: next } : i)));
    try {
      await setFoodAvailable(itemId, next);
    } catch (e) {
      setMenuItems(prev => prev.map(i => (i.id === itemId ? { ...i, inStock: !next } : i)));
      fail('Could not update stock', e);
    } finally {
      busy.current.delete(itemId);
    }
  };

  /**
   * Create or change a category / dish. `outletIds` (create only) also makes it in the owner's other outlets. Returns { ok, copies } so the
   * sheet can say which outlet could not get it; a live one that is edited keeps selling until the admin approves the change.
   */
  const saveMenuThing = async (key, run, failTitle, okMessage) => {
    if (busy.current.has(key)) return { ok: false };
    busy.current.add(key);
    try {
      const d = await run();
      await Promise.allSettled([loadMenu(), loadCategories()]);
      showToast?.({ type: 'success', title: 'Sent for approval', message: okMessage, duration: 4000 });
      return { ok: true, copies: d?.copies || [], food: d?.food || null, category: d?.category || null }; // the saved record, so a caller can use its id
    } catch (e) {
      fail(failTitle, e);
      return { ok: false };
    } finally {
      busy.current.delete(key);
    }
  };
  const saveCategory = (id, body, outletIds) => saveMenuThing(`cat-${id || 'new'}`,
    () => (id ? updateCategory(id, body) : createCategory({ ...body, ...(outletIds ? { outletIds } : {}) })),
    'Could not save the category', 'The admin will approve it before it shows to customers.');
  const saveDish = (id, body, outletIds) => saveMenuThing(`dish-${id || 'new'}`,
    () => (id ? updateFood(id, body) : createFood({ ...body, ...(outletIds ? { outletIds } : {}) })),
    'Could not save the item', id ? 'The live item keeps selling as it is until the admin approves your changes.' : 'The admin will approve it before it shows to customers.');
  const removeMenuThing = async (key, run, failTitle) => {
    if (busy.current.has(key)) return false;
    busy.current.add(key);
    try {
      await run();
      await Promise.allSettled([loadMenu(), loadCategories()]);
      return true;
    } catch (e) {
      fail(failTitle, e);
      return false;
    } finally {
      busy.current.delete(key);
    }
  };
  const saveAddon = (id, body, outletIds) => saveMenuThing(`addon-${id || 'new'}`,
    async () => { const d = await (id ? updateAddon(id, body) : createAddon({ ...body, ...(outletIds ? { outletIds } : {}) })); await loadAddons(); return d; },
    'Could not save the add-on', id ? 'The approved add-on keeps selling as it is until the admin approves your changes.' : 'The admin will approve it before customers can add it.');
  /** Add-on on / off applies at once (it is not a change to what the add-on is): instant on screen, undone if the server says no. */
  const toggleAddon = async (id, next) => {
    if (busy.current.has(`addon-on-${id}`)) return;
    busy.current.add(`addon-on-${id}`);
    const put = v => setAddons(list => list.map(a => (a.id === id ? { ...a, isAvailable: v } : a)));
    put(next);
    try { await updateAddon(id, { isAvailable: next }); } catch (e) { put(!next); fail('Could not update the add-on', e); } finally { busy.current.delete(`addon-on-${id}`); }
  };
  const removeAddon = id => removeMenuThing(`addon-${id}`, async () => { await deleteAddon(id); await loadAddons(); }, 'Could not delete the add-on');
  const removeCategory = id => removeMenuThing(`cat-${id}`, () => deleteCategory(id), 'Could not delete the category');
  /** Category on / off applies at once (running the store, not a change to the category): instant on screen, undone if the server says no. */
  const toggleCategory = async (id, next) => {
    if (busy.current.has(`cat-on-${id}`)) return;
    busy.current.add(`cat-on-${id}`);
    const put = v => setCategoryList(list => list.map(c => (c.id === id ? { ...c, isActive: v } : c)));
    put(next);
    try { await updateCategory(id, { isActive: next }); } catch (e) { put(!next); fail('Could not update the category', e); } finally { busy.current.delete(`cat-on-${id}`); }
  };
  const removeDish = id => removeMenuThing(`dish-${id}`, () => deleteFood(id), 'Could not delete the item');

  /** Pause or resume a coupon: instant on screen, undone if the server says no. */
  const toggleCoupon = async couponId => {
    const cur = coupons.find(c => c.id === couponId);
    if (!cur || cur.expired || busy.current.has(`coupon-${couponId}`)) return;
    busy.current.add(`coupon-${couponId}`);
    const next = cur.status === 'active' ? 'paused' : 'active';
    setCoupons(prev => prev.map(c => (c.id === couponId ? { ...c, status: next, isActive: next === 'active' } : c)));
    try {
      await setCouponStatusApi(couponId, next);
    } catch (e) {
      setCoupons(prev => prev.map(c => (c.id === couponId ? { ...c, status: cur.status, isActive: cur.isActive } : c)));
      fail(next === 'active' ? 'Could not resume the coupon' : 'Could not pause the coupon', e);
    } finally {
      busy.current.delete(`coupon-${couponId}`);
    }
  };
  const addCoupon = async body => {
    if (busy.current.has('coupon-new')) return false;
    busy.current.add('coupon-new');
    try {
      await createCouponApi(body);
      await loadPromos();
      showToast?.({ type: 'success', title: 'Coupon created', message: 'Customers can use it right away.', duration: 3500 });
      return true;
    } catch (e) {
      fail('Could not create the coupon', e);
      return false;
    } finally {
      busy.current.delete('coupon-new');
    }
  };
  const removeCoupon = async couponId => {
    if (busy.current.has(`coupon-${couponId}`)) return false;
    busy.current.add(`coupon-${couponId}`);
    try {
      await deleteCouponApi(couponId);
      setCoupons(prev => prev.filter(c => c.id !== couponId));
      return true;
    } catch (e) {
      fail('Could not delete the coupon', e);
      return false;
    } finally {
      busy.current.delete(`coupon-${couponId}`);
    }
  };
  /** Switch the owner's Buy 1 Get 1 or free-item promotion on or off. What it contains is set up in the web panel. */
  const setPromoActive = async (kind, isActive) => {
    if (busy.current.has(`promo-${kind}`)) return;
    busy.current.add(`promo-${kind}`);
    const prev = offers[kind];
    setOffers(o => ({ ...o, [kind]: { ...o[kind], isActive } }));
    try {
      const d = await (kind === 'bogo' ? putBogo({ isActive }) : putFreebie({ isActive }));
      if (alive.current && d?.offer) setOffers(o => ({ ...o, [kind]: d.offer }));
    } catch (e) {
      setOffers(o => ({ ...o, [kind]: prev }));
      fail('Could not update the offer', e);
    } finally {
      busy.current.delete(`promo-${kind}`);
    }
  };

  /** Raise a help ticket. The admin answers it in the panel; the answer shows on the ticket. */
  const raiseTicket = async body => {
    if (busy.current.has('ticket-new')) return false;
    busy.current.add('ticket-new');
    try {
      await createTicket(body);
      await loadTickets();
      showToast?.({ type: 'success', title: 'Ticket raised', message: 'We will reply here as soon as we can.', duration: 3500 });
      return true;
    } catch (e) {
      fail('Could not raise the ticket', e);
      return false;
    } finally {
      busy.current.delete('ticket-new');
    }
  };

  /**
   * Ask the server for a payout. The server decides (balance, the minimum, bank details, the 24-hour hold after a bank change, the platform
   * switch); nothing on screen changes until it says yes. Returns true when the request was accepted; a refusal shows its own message.
   */
  const requestWithdrawal = async amount => {
    const amt = Number(amount);
    if (!(amt > 0) || busy.current.has('withdraw')) return false;
    busy.current.add('withdraw');
    try {
      await requestWithdrawalApi(amt);
      await loadEarnings(profile).catch(() => {}); // the balance and the list now come from the server
      return true;
    } catch (e) {
      fail('Could not request the withdrawal', e);
      return false;
    } finally {
      busy.current.delete('withdraw');
    }
  };

  /** Answer a customer's review (public). The server saves it; the screen shows it once that has happened. */
  const replyToReview = async (reviewId, replyText) => {
    const text = String(replyText || '').trim();
    if (text.length < 2 || busy.current.has(`reply-${reviewId}`)) return false;
    busy.current.add(`reply-${reviewId}`);
    try {
      const d = await replyToReviewApi(reviewId, text);
      setReviews(prev => prev.map(r => (r.id === reviewId ? { ...r, restaurantReply: d?.reply || text } : r)));
      return true;
    } catch (e) {
      fail('Could not send the reply', e);
      return false;
    } finally {
      busy.current.delete(`reply-${reviewId}`);
    }
  };

  // Real notifications come from the server (orders, cancellations, support, chat...). What the app used to invent here is gone;
  // this stays so older callers keep working, and simply asks the server for the latest.
  const addNotification = () => { loadInbox().catch(() => {}); };

  const markAllNotificationsRead = async () => {
    setNotifications(prev => prev.map(n => ({ ...n, unread: false })));
    setUnreadCount(0);
    try { await markAllInboxRead(); } catch (e) { fail('Could not mark them read', e); loadInbox().catch(() => {}); }
  };

  const markNotificationRead = async id => {
    const was = notifications.find(n => n.id === id);
    if (!was?.unread) return;
    setNotifications(prev => prev.map(n => (n.id === id ? { ...n, unread: false } : n)));
    setUnreadCount(c => Math.max(0, c - 1));
    try { await markInboxRead(id); } catch { loadInbox().catch(() => {}); }
  };

  const dismissNotification = async id => {
    const was = notifications.find(n => n.id === id);
    setNotifications(prev => prev.filter(n => n.id !== id));
    if (was?.unread) setUnreadCount(c => Math.max(0, c - 1));
    try { await dismissInbox(id); } catch (e) { fail('Could not remove it', e); loadInbox().catch(() => {}); }
  };

  const clearNotifications = async () => {
    setNotifications([]);
    setUnreadCount(0);
    try { await clearInbox(); } catch (e) { fail('Could not clear them', e); loadInbox().catch(() => {}); }
  };

  /** Open another outlet of the same owner: a new session for it, then everything on screen reloads as that outlet. */
  const switchToOutlet = async id => {
    if (switchingOutlet || !id) return false;
    if (id === profile.id) { setViewAll(false); return true; }
    setSwitchingOutlet(true);
    try {
      const d = await switchOutlet(id);
      if (!d?.accessToken) return false;
      await saveSession({ accessToken: d.accessToken, refreshToken: d.refreshToken });
      setOrders([]);
      setMenuItems([]);
      setCategories([]);
      setEarnings(EMPTY_EARNINGS);
      setNotifications([]);
      setUnreadCount(0);
      setOutlet({ data: null, complete: true, missing: [], review: null, loaded: false });
      await loadAll();
      setViewAll(false);
      return true;
    } catch (e) {
      fail('Could not open that outlet', e);
      return false;
    } finally {
      if (alive.current) setSwitchingOutlet(false);
    }
  };
  /** Add an outlet: it goes to the admin and shows in the list as pending. Returns true when it was sent, else the server's message. */
  const addOutlet = async body => {
    if (busy.current.has('add-outlet')) return false;
    busy.current.add('add-outlet');
    try {
      const d = await createOutlet(body);
      if (alive.current) setOutlets(d?.outlets || []);
      showToast?.({ type: 'success', title: 'Sent for approval', message: 'We will tell you once the admin approves this outlet.', duration: 4000 });
      return true;
    } catch (e) {
      return e?.message || 'Could not add the outlet. Please try again.'; // the form shows this above its fields and stays filled
    } finally {
      busy.current.delete('add-outlet');
    }
  };

  /** Take an outlet off the account (not the one that is open). */
  const deleteOutlet = async id => {
    if (busy.current.has(`rm-${id}`)) return false;
    busy.current.add(`rm-${id}`);
    try {
      const d = await removeOutlet(id);
      if (alive.current) setOutlets(d?.outlets || []);
      return true;
    } catch (e) {
      fail('Could not remove the outlet', e);
      return false;
    } finally {
      busy.current.delete(`rm-${id}`);
    }
  };

  /** Online / offline for any approved outlet from the list: instant on screen, undone if the server says no. */
  const setOutletOnline = async (id, next) => {
    if (busy.current.has(`on-${id}`)) return;
    busy.current.add(`on-${id}`);
    const put = v => {
      setOutlets(list => list.map(o => (o.id === id ? { ...o, isAcceptingOrders: v } : o)));
      if (id === profile.id) setProfile(p => ({ ...p, isOnline: v }));
    };
    put(next);
    try {
      await setOutletAccepting(id, next);
    } catch (e) {
      put(!next);
      fail(next ? 'Could not go online' : 'Could not go offline', e);
    } finally {
      busy.current.delete(`on-${id}`);
    }
  };

  const activeOrdersCount = orders.filter(o => o.orderStatus === 'new' || o.orderStatus === 'preparing' || o.orderStatus === 'ready').length;

  return (
    <RestaurantContext.Provider
      value={{
        loadStatus,
        loadError,
        loaded,
        insights,
        outletsSummary,
        viewAll,
        setViewAll,
        reloadDashboard,
        reload: loadAll,
        outlet,
        reloadOutlet: loadOutlet,
        refreshOrders: loadOrders,
        profile,
        setProfile,
        toggleOnline,
        toggleRushMode,
        pauseOrders,
        orders,
        acceptOrder,
        rejectOrder,
        markOrderReady,
        resendToRiders,
        activeOrdersCount,
        categories,
        menuItems,
        // after a sheet upload: new dishes and new categories
        reloadMenu: () => Promise.all([loadMenu(), loadCategories()]),
        bulkInfo,
        toggleItemStock,
        categoryList,
        addons,
        saveAddon,
        toggleAddon,
        removeAddon,
        saveCategory,
        removeCategory,
        toggleCategory,
        saveDish,
        removeDish,
        earnings,
        requestWithdrawal,
        coupons,
        toggleCoupon,
        addCoupon,
        removeCoupon,
        setPromoActive,
        raiseTicket,
        reviewSummary,
        sections,
        reloadSection: { reviews: loadReviews, complaints: loadComplaints, invoices: loadInvoices, tickets: loadTickets, promos: loadPromos },
        offers,
        reviews,
        replyToReview,
        notifications,
        addNotification,
        markAllNotificationsRead,
        markNotificationRead,
        dismissNotification,
        clearNotifications,
        reloadNotifications: loadInbox,
        unreadNotificationsCount,
        outlets,
        reloadOutlets: loadOutlets,
        switchToOutlet,
        switchingOutlet,
        addOutlet,
        deleteOutlet,
        setOutletOnline,
        supportTickets,
        complaints,
        invoices,
        isSoundAlertEnabled,
        setIsSoundAlertEnabled,
      }}
    >
      {children}
    </RestaurantContext.Provider>
  );
};

export const useRestaurant = () => {
  const context = useContext(RestaurantContext);
  if (!context) {
    throw new Error('useRestaurant must be used within a RestaurantProvider');
  }
  return context;
};
