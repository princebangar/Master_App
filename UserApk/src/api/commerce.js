import { api, publicApi, qs, newIdempotencyKey } from './client';
import {
  mapStore,
  mapMenu,
  mapDish,
  mapAddon,
  mapCoupon,
  mapAddress,
  assetUrl,
  mapOrder,
  addressForServer,
} from './mappers';
import { bogoSummary } from '../utils/bogo';
import { freebieSummary } from '../utils/freebie';

/**
 * Food and Quick Commerce speak the same endpoints, one under /food and one under /qc. `vertical` is 'food' or 'qc'.
 * Account things that are shared (addresses, wallet, profile) live under /food/user for both.
 */
import { prefetch } from '../hooks/useAsync';
import { Image } from 'react-native';
import { featureOn } from '../navigation/AppConfigContext';

// Photos are fetched the moment a list answer arrives, so by the time its cards are drawn (a few at a time) each photo is already in
// the image cache and shows at once instead of fading in late. Each address is warmed once.
const warmed = new Set();
const warmImages = (rows, pick, max = 12) => {
  (rows || []).slice(0, max).forEach(r => {
    const u = pick(r);
    if (typeof u === 'string' && u && !warmed.has(u)) {
      warmed.add(u);
      Image.prefetch(u).catch(() => warmed.delete(u));
    }
  });
};
const base = vertical => (vertical === 'qc' ? '/qc' : '/food');

// ---- browsing (no sign-in) ------------------------------------------------------------------------------------------------

const pointParams = point => (point && Number.isFinite(point.lat) && Number.isFinite(point.lng) ? { lat: point.lat, lng: point.lng } : {});

/**
 * Restaurants for a delivery point. With `point` only restaurants that serve it come back (zone and delivery radius are judged by
 * the server), open ones first and nearest first. Returns { stores, serviceable, message }: serviceable is false when the point is
 * outside every service zone.
 */
export async function listStoresNear(vertical, { search, page, limit = 40, point, open, pureVeg } = {}) {
  const d = await publicApi(`${base(vertical)}/restaurant/restaurants${qs({ search, page, limit, open, pureVeg, ...pointParams(point) })}`);
  const pg = d?.pagination || {};
  const mapped = (d?.restaurants || []).map(mapStore);
  warmImages(mapped, r => r.image, 10);
  return {
    stores: mapped,
    serviceable: d?.serviceable !== false,
    message: d?.message || '',
    hasMore: (pg.page || 1) < (pg.pages || 1),
    total: pg.total ?? 0,
    cuisines: Array.isArray(d?.cuisines) ? d.cuisines.map(c => ({ name: c.name, image: c.image ? assetUrl(c.image) : '' })) : null, // every cuisine over all pages (null = ask the loaded list)
  };
}

export async function listStores(vertical, opts = {}) {
  return (await listStoresNear(vertical, opts)).stores;
}

export async function getStore(vertical, id) {
  const d = await publicApi(`${base(vertical)}/restaurant/restaurants/${id}`);
  return mapStore(d?.restaurant || d);
}

/** { store, dishes } where each dish has `category`, `price`, `variants`, `addonIds`. */
export async function getMenu(vertical, id) {
  const d = await publicApi(`${base(vertical)}/restaurant/restaurants/${id}/menu`);
  const name = d?.restaurant?.name || '';
  return { name, dishes: mapMenu(d?.menu, name) };
}

export async function getAddons(vertical, storeId) {
  const d = await publicApi(`${base(vertical)}/restaurant/restaurants/${storeId}/item-extras`);
  return (d?.addons || []).map(mapAddon);
}

export async function listOffers(vertical) {
  const d = await publicApi(`${base(vertical)}/restaurant/offers`);
  return (d?.allOffers || []).filter(o => o.couponCode).map(mapCoupon);
}

const plainText = v => String(v || '')
  .replace(/<br\s*\/?>|<\/p>/gi, '\n')
  .replace(/<[a-zA-Z/][^>]*>/g, '')
  .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
  .trim();

/** The Help screen's contacts and questions, as the admin wrote them (Master > Help & Support > FAQs). Nothing written yet = all empty. */
export async function getHelpContent() {
  let d;
  try {
    d = await publicApi('/food/pages/help_support');
  } catch (e) {
    if (e.status !== 404) throw e; // 404: the admin has never saved the page
  }
  const seen = new Set();
  const faqs = (d?.categories || [])
    .flatMap(c => c?.faqs || [])
    .map(f => ({ q: plainText(f?.question), a: plainText(f?.answer) }))
    .filter(f => f.q && f.a && !seen.has(f.q) && seen.add(f.q));
  return { email: plainText(d?.contactEmail), phone: plainText(d?.contactPhone), faqs };
}

export async function searchAll(vertical, q) {
  return publicApi(`${base(vertical)}/search/unified${qs({ q })}`);
}

/**
 * Search dishes, restaurants, categories and cuisines for a delivery point. Every typed word must match (partial words, any
 * case). Rows are { kind: 'dish', dish, store } or { kind: 'restaurant', store }; dishes are only ones that can be ordered now.
 * Returns { rows, hasMore, serviceable, message }. `signal` lets the caller drop a request that is no longer wanted.
 */
export async function searchFood({ q, point, diet, page = 1, limit = 20 } = {}) {
  const d = await publicApi(`/food/search/unified${qs({ q, page, limit, diet: diet && diet !== 'all' ? diet : undefined, ...pointParams(point) })}`);
  const rows = (d?.restaurants || []).map(r => {
    const store = mapStore(r);
    if (r.matchType === 'food' && r.dish) {
      return { key: `d:${r.dish.id}`, kind: 'dish', store, dish: { ...mapDish({ ...r.dish, categoryName: r.dish.categoryName }, store.name), storeId: store.id, storeName: store.name } };
    }
    return { key: `r:${store.id}`, kind: 'restaurant', store };
  });
  return { rows, hasMore: !!d?.pagination?.hasMore, serviceable: d?.serviceable !== false, message: d?.message || '' };
}

// ---- the signed-in customer -----------------------------------------------------------------------------------------------

export async function paymentMethods(vertical) {
  const d = await api(`${base(vertical)}/user/payment-methods`);
  return d?.methods || ['cash'];
}

export async function listAddresses() {
  const d = await api('/food/user/addresses');
  return (d?.addresses || []).map(mapAddress);
}
export async function saveAddress(a) {
  const body = {
    label: a.label,
    // the server keeps one street line: the area is part of it
    street: [a.line1, a.area].filter(Boolean).filter((x, i, arr) => arr.indexOf(x) === i && !(i === 0 ? false : arr[0].includes(x))).join(', '),
    additionalDetails: a.landmark || '',
    city: a.city,
    state: a.state,
    zipCode: a.pincode || '',
    phone: a.phone || '',
    latitude: a.lat,
    longitude: a.lng,
  };
  const d = a.id
    ? await api(`/food/user/addresses/${a.id}`, { method: 'PATCH', body })
    : await api('/food/user/addresses', { method: 'POST', body });
  return mapAddress(d?.address || d);
}
export const deleteAddress = id => api(`/food/user/addresses/${id}`, { method: 'DELETE' });
export const makeDefaultAddress = id => api(`/food/user/addresses/${id}/default`, { method: 'PATCH' });

export async function getWallet() {
  const d = await api('/food/user/wallet');
  return Number(d?.wallet?.balance ?? d?.balance) || 0;
}
export async function getWalletTransactions() {
  const d = await api('/food/user/wallet/transactions?limit=50');
  return d?.transactions || d?.data || d?.items || [];
}

/** Cart lines as the server wants them: only ids and quantities; the server prices everything. */
const lines = items =>
  items.map(i => ({
    itemId: i.itemId,
    quantity: i.qty,
    ...(i.variantId ? { variantId: i.variantId } : {}),
    ...(i.addonIds?.length ? { addonIds: i.addonIds } : {}),
    ...(i.store99 ? { store99: true } : {}),
  }));

const orderBody = ({ storeId, items, address, coupon, note, tip, instructions, claimFreebie }) => ({
  restaurantId: storeId,
  items: lines(items),
  ...(address ? { address: addressForServer(address) } : {}),
  ...(coupon ? { couponCode: coupon } : {}),
  // the free item the order unlocked is added only when the customer chose to take it
  ...(claimFreebie ? { claimFreebie: true } : {}),
  ...(tip ? { tip } : {}),
  ...(note ? { note } : {}),
  ...(instructions?.length ? { deliveryInstructions: instructions } : {}),
});

/** The price the customer will pay, worked out by the server. */
export async function quote(vertical, args) {
  const d = await api(`${base(vertical)}/orders/calculate`, { method: 'POST', body: orderBody(args) });
  const p = d?.pricing || {};
  return {
    subtotal: Number(p.subtotal) || 0,
    delivery: Number(p.deliveryFee) || 0,
    // GST on the platform fee is tax too, and the server rounds the total to a whole rupee: both are shown, so the lines add up to the total
    tax: Math.round(((Number(p.tax) || 0) + (Number(p.platformFeeGst) || 0)) * 100) / 100,
    roundOff: Number(p.roundOff) || 0,
    packaging: Number(p.packagingFee) || 0,
    platformFee: Number(p.platformFee) || 0,
    discount: Number(p.discount) || 0,
    // buy one get one: the free units are already out of `subtotal`; this says what was given, so the screens can name it
    offer: bogoSummary(d?.items, p.bogo),
    // free item above an order amount: what this cart unlocked (and whether it was taken) or how far the next one is
    freebie: freebieSummary(p.freebie, d?.items),
    tip: Number(p.tip) || 0,
    total: Number(p.total) || 0,
    // The server echoes the code even when it refuses it: only a coupon it applied (or one that took money off) counts.
    coupon: p.appliedCoupon?.code || (Number(p.discount) > 0 ? p.couponCode || null : null),
    couponRejected: p.appliedCoupon ? '' : String(p.couponRejectedReason || ''),
    // A bulk order (the admin's size rule): the store confirms it first, so checkout says so before the customer pays.
    bulk: p.bulk?.orderType === 'bulk' ? { needsApproval: p.bulk.requiresApproval === true, timeoutMin: Number(p.bulk.approvalTimeoutMin) || 0 } : null,
    deliverable: p.serviceability?.deliverable !== false,
    serviceMessage: p.serviceability?.reason || '',
    distanceKm: p.distanceKm,
    raw: d,
  };
}

/** Places the order. `key` makes a retry of the same tap return the same order instead of a second one. */
export async function placeOrder(vertical, args, paymentMethod, key = newIdempotencyKey()) {
  const d = await api(`${base(vertical)}/orders`, {
    method: 'POST',
    headers: { 'Idempotency-Key': key },
    // The total the customer saw: the server refuses the order (PRICE_CHANGED) when the live price differs, instead of charging
    // a new amount nobody agreed to.
    body: {
      ...orderBody(args),
      paymentMethod,
      customerPhone: args.phone || undefined,
      ...(typeof args.expectedTotal === 'number' ? { pricing: { total: args.expectedTotal } } : {}),
    },
  });
  return { order: mapOrder(d.order, vertical), payment: d.payment || d.razorpay || null, raw: d };
}

export async function listOrders(vertical) {
  const d = await api(`${base(vertical)}/orders?limit=50`);
  return (d?.data || []).map(o => mapOrder(o, vertical));
}
export async function getOrder(vertical, id) {
  const d = await api(`${base(vertical)}/orders/${id}`);
  return mapOrder(d.order || d, vertical);
}
export async function cancelOrder(vertical, id, reason) {
  const d = await api(`${base(vertical)}/orders/${id}/cancel`, { method: 'PATCH', body: { reason } });
  return { order: mapOrder(d.order, vertical), refund: d.refund, charges: d.charges };
}
export const cancelQuote = async (vertical, id) => (await api(`${base(vertical)}/orders/${id}/cancel-quote`))?.quote;
export const rateOrder = (vertical, id, rating) =>
  api(`${base(vertical)}/orders/${id}/ratings`, {
    method: 'PATCH',
    body: { restaurantRating: rating, ...(rating ? { deliveryPartnerRating: rating } : {}) },
  });
export const orderRoute = (vertical, id) => api(`${base(vertical)}/orders/${id}/route`);

/** Dishes to show on Home ("Popular dishes"): the server's public food list, across open restaurants. */
/**
 * The dishes that can be ordered right now near a delivery point: open restaurants that serve it, dishes inside their serving
 * window and in stock. `diet` is 'veg' | 'nonveg' | undefined (all).
 */
export async function listPopularDishes(vertical = 'food', { limit = 20, point, diet, brandId } = {}) {
  // one brand's dishes can outnumber a rail's usual 20
  const d = await publicApi(`${base(vertical)}/restaurant/public/foods${qs({ limit: brandId ? Math.max(limit, 60) : limit, activeOnly: true, diet: diet && diet !== 'all' ? diet : undefined, brandId: brandId || undefined, ...pointParams(point) })}`);
  const out = (d?.foods || [])
    .filter(f => f.restaurantIsOpen !== false)
    .map(f => ({
      ...mapMenu({ sections: [{ name: f.categoryName || f.category, items: [f] }] }, f.restaurantName)[0],
      storeId: String(f.restaurantId),
      storeName: f.restaurantName,
    }));
  warmImages(out, x => x.image, 12);
  return out;
}

/**
 * What the store really sold lately (delivered orders only): item ids, best seller first, with how many were sold.
 * Returns [{ itemId, sold, orders }]; empty while nothing has been delivered yet.
 */
export async function getTopSellers(vertical, storeId, { days = 30, limit = 20 } = {}) {
  const d = await publicApi(`${base(vertical)}/restaurant/restaurants/${storeId}/top-sellers${qs({ days, limit })}`);
  return (d?.items || []).map(x => ({ itemId: String(x.itemId), sold: Number(x.sold) || 0, orders: Number(x.orders) || 0 }));
}

/**
 * "Shop by brand": the brands that have a dish this customer can order from near the delivery point, with how many (`dishes`).
 * Returns [{ id, name, logo, dishes }] (logo is a full URL or '').
 */
export async function listItemBrands(vertical = 'food', { point } = {}) {
  const d = await publicApi(`${base(vertical)}/restaurant/public/item-brands${qs({ ...pointParams(point) })}`);
  return (d?.brands || []).map(b => ({ id: String(b.id), name: b.name, logo: assetUrl(b.logo), dishes: Number(b.dishes) || 0 }));
}

/** The part of a cache key that changes with the delivery point, so another place never shows the last place's stores. */
export const pointKey = point => (point && Number.isFinite(point.lat) && Number.isFinite(point.lng) ? `${point.lat.toFixed(3)},${point.lng.toFixed(3)}` : 'none');

/**
 * Quick Commerce shows one store's shelf: { store, products, message }. Without a `storeId` it is the first open store that serves
 * the delivery `point` (the server judges zone and radius). `store` is null when there is none; `message` then says why, if the
 * server did (the point is outside every service zone).
 */
export async function getQcCatalog(storeId, point) {
  // a seller picked on Home ("Top Sellers") opens that seller; otherwise the first open store that serves the point
  const near = storeId ? null : await listStoresNear('qc', { limit: 5, point });
  const stores = near ? near.stores : [await getStore('qc', storeId)];
  const store = stores.find(s => s.open) || stores[0] || null;
  if (!store) return { store: null, products: [], message: near?.message || '' };
  const menu = await getMenu('qc', store.id);
  warmImages(menu.dishes, x => x.image, 12);
  return { store, products: menu.dishes };
}

// ---- saved items (wishlist) ---------------------------------------------------------------------------------------------

/** The wishlist entry type -> which server list holds it. */
const favoritePath = (type, id) =>
  type === 'restaurant' ? `/food/user/favorites/restaurants/${id}` : type === 'seller' ? `/qc/user/favorites/restaurants/${id}` : type === 'grocery' ? `/qc/user/favorites/foods/${id}` : `/food/user/favorites/foods/${id}`;

/**
 * Everything this customer saved, from both lists, in the shape the Wishlist screen reads (newest first within each list).
 * Returns { items, ids }: `ids` are every saved id even when the dish or store can no longer be shown.
 */
export async function listFavorites() {
  // a module switched off (Master > Feature flags) keeps no saved items in view
  const none = { restaurants: [], foods: [] };
  const [food, qc] = await Promise.all([featureOn('food') ? api('/food/user/favorites') : none, featureOn('qc') ? api('/qc/user/favorites') : none]);
  const dish = (f, type, vertical) => {
    const d = mapDish(f, f.restaurantName || '');
    return {
      id: d.id,
      name: d.name,
      price: d.variants?.[0]?.price ?? d.price,
      oldPrice: d.mrp > d.price && !d.variants?.length ? d.mrp : undefined,
      image: d.image,
      shop: f.restaurantName || '',
      type,
      vertical,
      storeId: f.restaurantId ? String(f.restaurantId) : '',
      veg: d.veg,
      choose: d.variants.length > 0 || d.addonIds.length > 0,
    };
  };
  const items = [
    ...(food?.restaurants || []).map(r => {
      const s = mapStore(r);
      return { id: s.id, name: s.name, image: s.image, shop: s.tags || '', rating: s.rating, time: s.time, type: 'restaurant', vertical: 'food', storeId: s.id };
    }),
    ...(qc?.restaurants || []).map(r => {
      const s = mapStore(r);
      return { id: s.id, name: s.name, image: s.image || s.logo, shop: s.area || '', rating: s.rating, time: s.time, type: 'seller', vertical: 'qc', storeId: s.id };
    }),
    ...(food?.foods || []).map(f => dish(f, 'food', 'food')),
    ...(qc?.foods || []).map(f => dish(f, 'grocery', 'qc')),
  ];
  const ids = new Set([...(food?.restaurantIds || []), ...(food?.foodIds || []), ...(qc?.restaurantIds || []), ...(qc?.foodIds || [])].map(String));
  return { items, ids };
}

/** Saves (on) or removes (off) one entry on the server. Both are safe to repeat. */
export const setFavorite = (type, id, on) => api(favoritePath(type, id), { method: on ? 'POST' : 'DELETE' });

// ---- the account ------------------------------------------------------------------------------------------------------

/**
 * Deletes the signed-in customer's account (the server keeps nothing personal, frees the phone number and signs every device out).
 * It refuses with a plain message while an order is in progress or the wallet still holds money.
 */
export const deleteAccount = () => api('/food/user/profile', { method: 'DELETE' });

/** Uploads the customer's profile photo. `file` is { uri, type, fileName } from the picker. Returns the saved photo address. */
export async function uploadProfileImage(file) {
  const form = new FormData();
  form.append('file', { uri: file.uri, type: file.type || 'image/jpeg', name: file.fileName || 'profile.jpg' });
  const d = await api('/food/user/profile/profile-image', { method: 'POST', body: form });
  return d?.profileImage || d?.user?.profileImage || '';
}

/** The customer's referral numbers and the friends they invited: { code, count, earned, reward, friends: [{ id, name, phone, photo, status, earned }] }. */
export async function getReferralDetails() {
  const d = await api('/food/user/referrals/details');
  const st = d?.stats || {};
  return {
    code: st.referralCode || '',
    count: Number(st.referralCount) || 0,
    earned: Number(st.totalReferralEarnings) || 0,
    reward: Number(st.rewardAmount) || 0, // what the inviter earns
    friendReward: Number(st.friendRewardAmount) || 0, // what the invited friend gets
    friends: (d?.invitedFriends || []).map(f => ({
      id: String(f.id),
      name: f.name || 'Friend',
      phone: f.phone || '',
      photo: f.profileImage || '',
      status: f.status || 'pending',
      earned: Number(f.earnedAmount) || 0,
    })),
  };
}

/** Takes the profile photo away. */
export const removeProfileImage = () => api('/food/user/profile', { method: 'PATCH', body: { profileImage: null } });

export async function updateProfile(patch) {
  const d = await api('/food/user/profile', { method: 'PATCH', body: patch });
  return d?.user || d;
}

/** The notification inbox: [{ id, title, body, kind, at, read }]. */
export async function listInbox() {
  const d = await api('/food/notifications/inbox?limit=50');
  return (d?.items || []).map(n => ({
    id: String(n._id),
    title: n.title,
    body: n.message,
    kind: n.category === 'wallet' ? 'wallet' : n.category === 'offer' || n.category === 'promo' ? 'offer' : 'order',
    at: n.createdAt,
    read: !!n.isRead,
    link: n.link || '',
  }));
}
export const clearInbox = () => api('/food/notifications/inbox/all', { method: 'DELETE' });
export const markInboxRead = () => api('/food/notifications/inbox/read-all', { method: 'PATCH' });

/** Starts a wallet top-up: the server creates the Razorpay order. */
export async function startTopUp(amount) {
  const d = await api('/food/user/wallet/topup/order', { method: 'POST', body: { amount } });
  return d.razorpay;
}
/** Tells the server what Razorpay returned; the server checks the signature and credits the wallet. */
export const verifyTopUp = payload => api('/food/user/wallet/topup/verify', { method: 'POST', body: payload });

/**
 * The 99 Store shelf: { active, name, maxPrice, banner, description, dishes }. The admin sets the name, the price ceiling and whether the shelf is open;
 * each restaurant puts dishes on it at a special price. Dishes carry store99: true so the order is charged the shelf price (the server re-checks it).
 */
export async function get99Store(limit = 60, { point } = {}) {
  // with a delivery point only the restaurants that serve it are listed (same rule as the Food tab)
  const d = await publicApi(`${base('food')}/restaurant/public/foods${qs({ promo: '99-store', limit, ...pointParams(point) })}`);
  const store = d?.store || {};
  return {
    active: store.active !== false,
    name: store.name || '99 Store',
    maxPrice: Number(store.maxPrice) || 99,
    banner: assetUrl(store.banner),
    description: store.description || '',
    dishes: (d?.foods || []).map(f => ({
      ...mapMenu({ sections: [{ name: f.categoryName || f.category, items: [f] }] }, f.restaurantName)[0],
      price: Number(f.store99Price ?? f.price) || 0,
      mrp: Number(f.normalPrice ?? f.basePrice) > Number(f.store99Price ?? f.price) ? Number(f.normalPrice ?? f.basePrice) : 0,
      store99: true,
      storeId: String(f.restaurantId),
      storeName: f.restaurantName,
      storeOpen: f.restaurantIsOpen !== false,
    })),
  };
}

/** The finger is on a restaurant card: ask for its details and menu now, so the screen opens with them already in. */
export const prefetchRestaurant = id => {
  if (!id) return;
  prefetch(`store:food:${id}`, () => getStore('food', id));
  prefetch(`menu:food:${id}`, () => getMenu('food', id));
};


/** The finger is on a Dailyneeds seller card: load that seller's page data now (same key as the page), so it opens with products in. */
export const prefetchQcSeller = id => {
  if (!id) return;
  prefetch(`qc:catalog:${id}`, () => getQcCatalog(id));
};

const POSITIONS = ['top-left', 'top-center', 'top-right', 'center-left', 'center', 'center-right', 'bottom-left', 'bottom-center', 'bottom-right'];
const leftOnly = pos => (pos === 'center' ? 'center-left' : pos.replace(/-(right|center)$/, '-left'));
const OVERLAYS = ['none', 'dark', 'gradient', 'light'];
const HEX = /^#[0-9a-fA-F]{6}$/;
// the app screens a banner's link may open (ctaLink "app:<name>"): anything else is not a place the app can go
const APP_LINKS = { store99: 'Store99', refer: 'Refer', coupons: 'Coupons', wallet: 'AddMoney', grocery: 'Grocery', parcel: 'Parcel', rides: 'Taxi', services: 'Services' };
// a Rides banner (ctaLink "app:bike" ...) opens one of the four service tiles of the Rides tab
const RIDE_SERVICE_LINKS = { bike: 'bikeTaxi', parcel: 'parcel', outstation: 'outstation', rental: 'rental' };

/**
 * The home banners for the customer's delivery place. The server picks them by the zone that place falls in (that zone's own banners
 * plus the ones set for every zone). Each carries its picture and the words laid over it (badge, heading, subtext, button), where they
 * sit, the wash behind them and its colours, and `action`: what a tap does ({ type: 'store', id } for a banner that points to exactly one
 * restaurant, { type: 'screen', name } for an "app:" link, none otherwise: such a banner is shown but not tappable, and has no button).
 */
export async function listBanners({ point, vertical = 'food' } = {}) {
  // Grocery has its own banners (module quick_commerce) and one store, so they carry no restaurant link and are not tied to a place
  // Rides has its own banners too (module taxi, set in the admin's Banners > Rides): no restaurant link, shown for every place
  const d = vertical === 'qc'
    ? await publicApi(`/qc/showcase-items/public${qs({ module: 'quick_commerce' })}`)
    : vertical === 'taxi' || vertical === 'services'
      ? await publicApi(`/food/showcase-items/public${qs({ module: vertical === 'services' ? 'services' : 'taxi' })}`)
      : await publicApi(`/food/showcase-items/public${qs({ ...pointParams(point) })}`);
  return (d?.banners || [])
    .map(b => {
      const linked = Array.isArray(b.linkedRestaurants) ? b.linkedRestaurants : [];
      const rawLink = String(b.ctaLink || b.link || '');
      const svcMatch = /^\/services\/([a-f\d]{24})$/i.exec(rawLink);
      const serviceId = b.serviceId ? String(b.serviceId) : svcMatch ? svcMatch[1] : '';
      const appLink = /^app:([a-z0-9]+)$/i.exec(rawLink);
      const screen = appLink ? APP_LINKS[appLink[1].toLowerCase()] : '';
      const rideService = vertical === 'taxi' && appLink ? RIDE_SERVICE_LINKS[appLink[1].toLowerCase()] : '';
      const action = rideService
        ? { type: 'ride', service: rideService }
        : vertical === 'services' && serviceId
          ? { type: 'service', id: serviceId }
          : vertical !== 'qc' && linked.length === 1
            ? { type: 'store', id: String(linked[0]._id || linked[0].id) }
            : screen
              ? { type: 'screen', name: screen }
              : null;
      const endsAt = b.endDate ? new Date(b.endDate).getTime() : 0;
      return {
        id: String(b.id || b._id),
        image: assetUrl(b.image || b.imageUrl),
        title: b.title || '',
        subtitle: b.label || '',
        badge: b.badge || '',
        ctaText: b.ctaText || '',
        textPosition: leftOnly(POSITIONS.includes(b.textPosition) ? b.textPosition : 'center-left'), // banner words always sit on the left
        textColor: HEX.test(b.textColor || '') ? b.textColor : '#FFFFFF',
        accentColor: HEX.test(b.accentColor || '') ? b.accentColor : '',
        overlay: OVERLAYS.includes(b.overlay) ? b.overlay : 'gradient',
        endsAt: b.showCountdown && endsAt > 0 ? endsAt : 0,
        action,
      };
    })
    .filter(b => b.id && b.image)
    .slice(0, 5);
}

/** Support tickets. The customer raises one (type 'order' needs orderId, 'other' does not); the admin's Support screen answers it. */
export async function createTicket({ type, orderId, issueType, description }) {
  const d = await api('/food/user/support/ticket', { method: 'POST', body: { type, orderId, issueType, description } });
  return d?.ticket;
}
export async function listMyTickets() {
  const d = await api('/food/user/support/my-tickets?limit=50');
  return d?.tickets || [];
}
