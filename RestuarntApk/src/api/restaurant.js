import { api } from './client';

// The signed-in restaurant's own data. Every call is scoped by the access token on the server.
const BASE = '/food/restaurant';

export const fetchRestaurant = () => api(`${BASE}/current`); // { restaurant }
export const setAcceptingOrders = isAcceptingOrders => api(`${BASE}/availability`, { method: 'PATCH', body: { isAcceptingOrders } });
export const setPause = minutes => api(`${BASE}/pause`, { method: 'PATCH', body: { minutes } });
export const setRushMode = (active, extraMinutes) => api(`${BASE}/rush-mode`, { method: 'PATCH', body: extraMinutes ? { active, extraMinutes } : { active } });

// Closes the account for good. The server refuses (409) while orders are open or a balance / withdrawal remains.
export const deleteAccountApi = () => api(`${BASE}/profile/account`, { method: 'DELETE' });

export const fetchFinance = () => api(`${BASE}/finance`); // { wallet, currentCycle, commission }
export const fetchDailyEarnings = (days = 30) => api(`${BASE}/earnings/daily?days=${days}`); // { summary: { today, last7Days, thisMonth } }
export const requestWithdrawalApi = amount => api(`${BASE}/withdraw`, { method: 'POST', body: { amount } }); // { withdrawal }; the server checks the balance, the minimum, the bank details and the platform switch
export const fetchWithdrawals = () => api(`${BASE}/withdrawals`); // { withdrawals }

export const fetchOrders = (query = '') => api(`/food/restaurant/orders${query}`); // { orders }
export const setOrderStatus = (id, orderStatus, note) =>
  api(`/food/restaurant/orders/${id}/status`, { method: 'PATCH', body: { orderStatus, ...(note ? { note } : {}) } });

// "No delivery partner has taken it": ask the nearby ones again. The server answers { notifiedCount, noRidersNearby } and allows one ask per 30 s per order.
export const resendRiderRequest = id => api(`/food/restaurant/orders/${id}/resend-notification`, { method: 'POST', body: {} });

// The code (or QR text) the kitchen shows the delivery partner for pickup verification, as the admin set it. { pickup: { method, code | qr, expiresAt } }
export const fetchPickupCode = id => api(`/food/restaurant/orders/${id}/pickup-code`);

// Returns of delivered orders (a store only). { returns, actionNeeded, meta }
export const fetchReturns = (status = 'open') => api(`${BASE}/returns?status=${status}&limit=50`);
export const approveReturn = id => api(`${BASE}/returns/${id}/approve`, { method: 'PATCH', body: {} });
export const rejectReturn = (id, reason) => api(`${BASE}/returns/${id}/reject`, { method: 'PATCH', body: { reason } });
export const receiveReturn = (id, restock) => api(`${BASE}/returns/${id}/received`, { method: 'PATCH', body: { restock } });

export const fetchMenu = () => api(`${BASE}/menu`); // { sections }
export const setFoodAvailable = (id, isAvailable) => api(`${BASE}/foods/${id}`, { method: 'PATCH', body: { isAvailable } });

// Categories and dishes. A new one, and a change to a live one, waits for the admin (`review` / `approvalStatus` say where it stands).
// `outletIds` ('all' or a list) on a create makes the same category / dish in the owner's other approved outlets too (each is approved on its own).
export const fetchCategories = () => api(`${BASE}/categories?withCounts=true&includeInactive=true`); // { categories }
export const createCategory = body => api(`${BASE}/categories`, { method: 'POST', body });
export const updateCategory = (id, body) => api(`${BASE}/categories/${id}`, { method: 'PATCH', body });
export const deleteCategory = id => api(`${BASE}/categories/${id}`, { method: 'DELETE' });
export const fetchItemBrands = () => api(`${BASE}/item-brands`); // { brands: [{ id, name, logo }] }: the dish form's Brand dropdown
export const createFood = body => api(`${BASE}/foods`, { method: 'POST', body });
export const updateFood = (id, body) => api(`${BASE}/foods/${id}`, { method: 'PATCH', body });
export const deleteFood = id => api(`${BASE}/foods/${id}`, { method: 'DELETE' });
// Add-ons (extras a customer can add to a dish). A new one, and a change to an approved one, waits for the admin; the approved one keeps selling meanwhile.
export const fetchAddons = () => api(`${BASE}/item-extras`); // { addons }
export const createAddon = body => api(`${BASE}/item-extras`, { method: 'POST', body });
export const updateAddon = (id, body) => api(`${BASE}/item-extras/${id}`, { method: 'PATCH', body });
export const deleteAddon = id => api(`${BASE}/item-extras/${id}`, { method: 'DELETE' });
// Reviews, complaints, monthly statements, help tickets and coupons / offers: what the owner sees comes from the server.
export const fetchReviews = (limit = 50) => api(`${BASE}/reviews?limit=${limit}`); // { reviews, summary: { rating, totalRatings, breakdown }, meta }
export const replyToReviewApi = (id, reply) => api(`${BASE}/reviews/${id}/reply`, { method: 'POST', body: { reply } }); // { reply, repliedAt }
export const fetchComplaints = (limit = 50) => api(`${BASE}/complaints?limit=${limit}`); // { complaints } (customers' 1 and 2 star ratings)
export const fetchInvoices = (months = 6) => api(`${BASE}/invoices?months=${months}`); // { invoices: [{ id, month, status, orders, sales, commission, earnings }] }
export const fetchTickets = () => api(`${BASE}/support/tickets?limit=50`); // { tickets }
export const createTicket = body => api(`${BASE}/support/tickets`, { method: 'POST', body }); // { ticket }
export const fetchCoupons = () => api(`${BASE}/my-deals`); // { offers }
export const createCouponApi = body => api(`${BASE}/my-deals`, { method: 'POST', body }); // { offer }
export const setCouponStatusApi = (id, status) => api(`${BASE}/my-deals/${id}/status`, { method: 'PATCH', body: { status } }); // active | paused
export const deleteCouponApi = id => api(`${BASE}/my-deals/${id}`, { method: 'DELETE' });
export const fetchBogo = () => api(`${BASE}/bogo-offer`); // { offer: { isActive, offers } }
export const putBogo = body => api(`${BASE}/bogo-offer`, { method: 'PUT', body });
export const fetchFreebie = () => api(`${BASE}/freebie-offer`); // { offer: { isActive, tiers } }
export const putFreebie = body => api(`${BASE}/freebie-offer`, { method: 'PUT', body });
// Delivery zones (a circle on the map: a centre and a radius). A new zone, and a change to a live one, waits for the admin; outlets can only be placed in a live zone.
export const fetchZones = () => api(`${BASE}/zones`); // { zones: [{ id, name, serviceLocation, latitude, longitude, radiusKm, approvalStatus, isActive, rejectionReason, review, canEdit, canDelete, outlets }] }
export const createZoneApi = body => api(`${BASE}/zones`, { method: 'POST', body }); // { name, serviceLocation, latitude, longitude, radiusKm }
export const updateZoneApi = (id, body) => api(`${BASE}/zones/${id}`, { method: 'PATCH', body });
export const deleteZoneApi = id => api(`${BASE}/zones/${id}`, { method: 'DELETE' });
// Earnings and sales for any period, for one outlet or all of them. range: today | week | month | year | custom (with from / to as YYYY-MM-DD); outlet: 'all' or an outlet id.
export const fetchReport = ({ range = 'week', from, to, outlet = 'all' } = {}) => {
  const q = [`range=${range}`, `outlet=${encodeURIComponent(outlet)}`, ...(range === 'custom' ? [`from=${from}`, `to=${to}`] : [])].join('&');
  return api(`${BASE}/report?${q}`); // { period, outlet, outlets, totals, previous, change, series, topItems, peakHours, paymentMix, byOutlet }
};
export const fetchReferral = () => api(`${BASE}/referral`); // { code, reward, limit, stats: { invited, approved, earned }, referrals }
export const fetchRules = () => api(`${BASE}/rules`); // { commission, delivery, tax, payouts }: what the platform charges and how payouts work
export const fetchTimings = () => api(`${BASE}/outlet-timings`); // { outletTimings: { Monday: { isOpen, openingTime, closingTime }, ... }, isAcceptingOrders }
export const saveTimingsApi = outletTimings => api(`${BASE}/outlet-timings`, { method: 'PUT', body: { outletTimings } });
export const fetchOrdersAcross = (outlet = 'all', status = '') => api(`/food/restaurant/orders?outlet=${encodeURIComponent(outlet)}${status ? `&status=${status}` : ''}&limit=100`); // read only: every outlet of the owner
// The 99 Store (a shelf of dishes at a special price): the admin sets the shelf and the price ceiling, the restaurant puts its own dishes on it at a special price
// (send showIn99Store + store99Price with a dish save; the price may not be above the ceiling or the dish's normal price).
export const fetchStore99 = () => api(`${BASE}/store99`); // { store: { name, banner, description, active, maxPrice } }
// Combos: several of the outlet's own dishes sold together at one price. A save goes to the admin for approval; on / off does not.
export const fetchCombos = () => api(`${BASE}/combos`); // { combos: [{ id, name, description, image, price, formulationStrikePrice (the dishes bought separately), comboComponents, comboStartDate, comboEndDate, comboStock, comboStockTotal, isActive, approvalStatus, comboState }] }
export const saveComboApi = (id, body) => (id ? api(`${BASE}/combos/${id}`, { method: 'PUT', body }) : api(`${BASE}/combos`, { method: 'POST', body })); // body: { name, description, image, comboPrice, components: [{ itemId, variantId?, quantity }], startDate, endDate, availableQuantity, isActive }
export const setComboActiveApi = (id, isActive) => api(`${BASE}/combos/${id}/status`, { method: 'PATCH', body: { isActive } });
export const deleteComboApi = id => api(`${BASE}/combos/${id}`, { method: 'DELETE' });
// Stock (Quick Commerce sellers only: /qc/restaurant/stock, reached through the same path as the restaurant's because the client rewrites /food to /qc for a QC session).
export const fetchStock = (query = '') => api(`/food/restaurant/stock${query}`); // GET ?q=&status=&categoryId=&page=&limit= -> { rows, summary, ... }
export const adjustStockApi = body => api('/food/restaurant/stock', { method: 'PATCH', body }); // { itemId, variantId, mode: 'set'|'add', value, lowStockThreshold }
export const bulkStockApi = body => api('/food/restaurant/stock/bulk', { method: 'POST', body }); // { rows: [...], source }
export const fetchStockHistory = (itemId, variantId = '') => api(`/food/restaurant/stock/history?itemId=${encodeURIComponent(itemId)}&variantId=${encodeURIComponent(variantId)}`);
export const fetchMenuOutlets = () => api(`${BASE}/menu/outlets`); // { outlets: [{ id, name, outletName }] }: the owner's other approved outlets

// The outlet: where this restaurant cooks (address, pin, zone, hours, food type, delivery). See the Outlet details screen.
// A grocery seller's server calls the same record `store`; the screens read `outlet`.
const asOutlet = d => (d && !d.outlet && d.store ? { ...d, outlet: d.store } : d);
export const fetchOutlet = () => api(`${BASE}/outlet`).then(asOutlet); // { outlet | null, complete, missing }
export const saveOutlet = body => api(`${BASE}/outlet`, { method: 'PUT', body }).then(asOutlet);
// The same, for any one of the owner's outlets without switching to it. `review` says a change to a live outlet is waiting for the admin.
export const fetchOutletById = id => api(`${BASE}/outlets/${id}/details`).then(asOutlet); // { outlet, complete, missing, review: { status, submittedAt, rejectionReason, fields } | null }
export const saveOutletById = (id, body) => api(`${BASE}/outlets/${id}/details`, { method: 'PUT', body }).then(asOutlet);

/** One photo -> the link the server stores it under (public). Sent back with saveOutlet. */
export const uploadOutletImage = async asset => {
  const fd = new FormData();
  fd.append('file', { uri: asset.uri, name: asset.fileName || 'photo.jpg', type: asset.type || 'image/jpeg' });
  const d = await api(`${BASE}/profile/menu-image`, { method: 'POST', body: fd, form: true });
  return d.url;
};

// Menu from a sheet. The sample sheet comes as a 10-minute signed link the phone's browser downloads (the app cannot save files);
// `path` is relative to the API root. The upload is all-or-nothing: { applied, created, updated, categoriesCreated, failed, errors: [{ row, name, error }], warnings }.
export const fetchTemplateLink = format => api(`${BASE}/bulk-upload/template-link?format=${format === 'csv' ? 'csv' : 'xlsx'}`); // { path, expiresAt, format }
export const uploadMenuSheet = file => {
  const fd = new FormData();
  fd.append('file', { uri: file.uri, name: file.name || 'menu.xlsx', type: file.type || 'application/octet-stream' });
  return api(`${BASE}/bulk-upload`, { method: 'POST', body: fd, form: true });
};

// One owner, several outlets: list them, and open another one (a normal session for it).
export const fetchOutlets = () => api(`${BASE}/outlets`); // { current, outlets: [{ id, name, outletName, outletCode, isActive, area, city, status, isAcceptingOrders, current, canSwitch }] }
export const switchOutlet = restaurantId => api(`${BASE}/outlets/switch`, { method: 'POST', body: { restaurantId } }); // { switched, accessToken, refreshToken, user }
// A new outlet waits for the admin (pending); removing one and online / offline are the owner's own call. Each answers with the fresh list.
export const createOutlet = body => api(`${BASE}/outlets`, { method: 'POST', body }); // { created, current, outlets }
export const removeOutlet = id => api(`${BASE}/outlets/${id}`, { method: 'DELETE' }); // { removed, current, outlets }
export const setOutletAccepting = (id, isAcceptingOrders) => api(`${BASE}/outlets/${id}/accepting`, { method: 'PATCH', body: { isAcceptingOrders } }); // { id, isAcceptingOrders }

// The owner's look (light / dark / system), kept on the server so it follows them to a new phone. Applies to every outlet.
export const savePreferences = body => api(`${BASE}/preferences`, { method: 'PATCH', body }); // { themeMode }

// PAN, GST and FSSAI documents. A change is held for the admin: `review` is { status: 'none' | 'pending' | 'approved' | 'rejected', reason, changes }.
// `values` is what is on file; the photos come back as signed private links. A photo is sent only when a new one was picked (blank text = unchanged).
export const fetchDocuments = () => api(`${BASE}/documents`); // { fields, labels, values, review }
export const saveDocuments = form => api(`${BASE}/documents`, { method: 'PUT', body: form, form: true }); // same shape

// How the owner rates this app (stars, a feature label and a note). Lands in the admin's Feedback Experience report.
export const submitFeedback = ({ rating, category, comment }) =>
  api(`${BASE}/feedback-experience`, { method: 'POST', body: { rating, category, comment } }); // { feedback: { id, rating, comment, category, module, createdAt } }

// The notification inbox the bell shows.
const INBOX = '/food/notifications';
export const fetchInbox = (limit = 50) => api(`${INBOX}/inbox?limit=${limit}`); // { items, unreadCount }
export const markInboxRead = id => api(`${INBOX}/${id}/read`, { method: 'PATCH' });
export const markAllInboxRead = () => api(`${INBOX}/inbox/read-all`, { method: 'PATCH' });
export const dismissInbox = id => api(`${INBOX}/${id}`, { method: 'DELETE' });
export const clearInbox = () => api(`${INBOX}/inbox/all`, { method: 'DELETE' });

// This phone's Firebase token, so the server can push new orders and updates to it.
export const savePushToken = token => api('/fcm-tokens/mobile/save', { method: 'POST', body: { token } });
export const removePushToken = token => api('/fcm-tokens/remove', { method: 'DELETE', body: { token } });

// The home screen: best sellers, busiest hours, cancellations, prep time and acceptance; and every outlet's day at a glance.
export const fetchInsights = (days = 7) => api(`${BASE}/insights?days=${days}`); // { topItems, peakHours, byHour, cancellations, avgPrepMinutes, acceptanceRate, orders }
export const fetchOutletsSummary = () => api(`${BASE}/outlets/summary`); // { outlets: [{ id, ordersToday, revenueToday, waiting, ... }], totals }
