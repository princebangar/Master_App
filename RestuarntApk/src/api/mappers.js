// Turns what the backend sends into the shapes the screens already read.

import statusLabel from '../utils/statusLabel'
import { mapBulk } from '../utils/bulkOrder';

const num = v => (Number.isFinite(Number(v)) ? Number(v) : 0);
const round2 = v => Math.round(num(v) * 100) / 100;

export const timeAgo = iso => {
  const t = new Date(iso).getTime();
  if (!t) return '';
  const m = Math.max(0, Math.round((Date.now() - t) / 60000));
  if (m < 1) return 'Just now';
  if (m < 60) return `${m} min${m === 1 ? '' : 's'} ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} hr${h === 1 ? '' : 's'} ago`;
  return new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
};

const firstNumber = text => {
  const m = String(text || '').match(/\d+/);
  return m ? Number(m[0]) : 0;
};

export const EMPTY_PROFILE = {
  id: '', name: '', ownerName: '', phone: '', email: '', address: '', cuisine: [], isOnline: false, isRushMode: false,
  prepTimeBufferMinutes: 0, rating: 0, totalReviews: 0, serviceRadiusKm: 0, minOrderValue: 0, packagingCharge: 0, commissionRate: 0,
  fssaiNumber: '', fssaiExpiry: '', gstNumber: '', logo: '', coverImage: '', city: '', status: '', themeMode: 'light', documentReview: null,
};

export const mapProfile = (r = {}, commissionRate = 0) => ({
  id: r._id || r.id || '',
  name: r.restaurantName || r.name || '',
  ownerName: r.ownerName || '',
  phone: r.ownerPhone ? `+91 ${r.ownerPhone}` : '',
  email: r.ownerEmail || '',
  address: [r.addressLine1, r.area, r.city, r.state].filter(Boolean).join(', '),
  cuisine: r.cuisines || [],
  isOnline: r.isAcceptingOrders !== false,
  // A timed break the owner started: an ISO time while it lasts, else null.
  pausedUntil: r.pausedUntil || null,
  isRushMode: r.isRushMode === true,
  rushExtraMinutes: Number(r.rushExtraMinutes) || 15,
  // The stored time plus the rush extra while rush mode is on, so the number shown matches what customers are told.
  prepTimeBufferMinutes: firstNumber(r.estimatedDeliveryTime) + (r.isRushMode === true ? Number(r.rushExtraMinutes) || 15 : 0),
  rating: num(r.rating),
  totalReviews: num(r.totalRatings),
  serviceRadiusKm: num(r.serviceRadiusKm),
  minOrderValue: 0,
  packagingCharge: 0,
  commissionRate: num(commissionRate),
  fssaiNumber: r.fssaiNumber || '',
  gstNumber: r.gstNumber || '',
  fssaiExpiry: r.fssaiExpiry || '',
  logo: r.profileImage?.url || (typeof r.profileImage === 'string' ? r.profileImage : ''),
  // The wide picture behind the name on the home screen, and the town in the top bar.
  coverImage: r.coverImage || (Array.isArray(r.coverImages) ? r.coverImages[0] : '') || '',
  city: r.city || r.area || '',
  status: r.status || '',
  // Customers only see an approved outlet (the customer list filters on status 'approved').
  hiddenReason: r.status && r.status !== 'approved' ? 'Awaiting approval: hidden from customers' : '',
  themeMode: ['light', 'dark', 'system'].includes(r.themeMode) ? r.themeMode : 'light',
  // Where a change to the PAN / GST / FSSAI documents stands: { status: 'pending' | 'approved' | 'rejected', reason }.
  documentReview: r.documentReview?.status ? { status: r.documentReview.status, reason: r.documentReview.rejectionReason || '' } : null,
  bank: { bankName: r.bankName || '', accountNumber: r.accountNumber || '', ifsc: r.ifscCode || '', holderName: r.accountHolderName || '' },
});

// Backend statuses -> the five the app shows.
const STATUS = {
  created: 'new',
  confirmed: 'preparing',
  preparing: 'preparing',
  ready_for_pickup: 'ready',
  reached_pickup: 'ready',
  picked_up: 'ready',
  reached_drop: 'ready',
  delivered: 'delivered',
};
export const appStatus = s => STATUS[s] || (String(s).startsWith('cancelled') ? 'cancelled' : 'new');

/** `id` stays the human order number the screens print; `_id` is what the API needs. */
export const mapOrder = (o, commissionRate = 0) => {
  const subtotal = num(o.pricing?.subtotal);
  const commission = num(o.pricing?.restaurantCommission) || (subtotal * num(commissionRate)) / 100;
  const method = String(o.payment?.method || '').toUpperCase();
  return {
    _id: o._id || o.id,
    id: o.order_id || o.orderId || String(o._id || o.id),
    customerName: o.customerName || 'Customer',
    createdAt: timeAgo(o.createdAt),
    createdAtIso: o.createdAt,
    // The rider reached the counter before the kitchen tapped Ready: keep it in Preparing so the Ready button is still there.
    orderStatus: o.orderStatus === 'reached_pickup' && o.kitchenReady === false ? 'preparing' : appStatus(o.orderStatus),
    riderWaiting: o.orderStatus === 'reached_pickup' && o.kitchenReady === false,
    backendStatus: o.orderStatus,
    paymentMethod: method === 'COD' || method === 'CASH' ? 'Cash on delivery' : method ? `Online (${PAY_LABEL[String(method).toUpperCase()] || String(method).toLowerCase().replace(/_/g, ' ')})` : 'Online',
    // A cash order is "cod_pending" until the cash is taken, and stays so when it is cancelled.
    paymentStatus: o.payment?.status === 'cod_pending' ? (String(o.orderStatus).startsWith('cancelled') ? 'Not collected' : 'To collect') : statusLabel(o.payment?.status) || 'Pending',
    items: (o.items || []).map(i => ({
      name: i.name,
      variant: i.variantName || i.variant || '',
      qty: num(i.quantity),
      price: num(i.price),
      isVeg: i.isVeg !== false,
      image: i.image || '',
      // a unit given for nothing: 'bogo' (buy one get one) or 'gift' (the free item above an order amount); it is still cooked and packed
      free: i.isBogoFree ? 'bogo' : i.isFreebie ? 'gift' : '',
    })),
    customerNote: o.note || '',
    // Set only for a bulk order: how the approval stands and by when the store must answer (the server enforces it).
    bulk: mapBulk(o),
    totalAmount: round2(o.pricing?.total),
    // The server sends what the store is really paid (items + GST + own packaging - own discount - commission); the fallback is
    // for an older server and leaves the GST out.
    restaurantEarning: o.restaurantEarning != null ? round2(o.restaurantEarning) : round2(subtotal - commission),
    prepTimeMinutes: 0,
    cancelReason: o.cancellationReason || '',
    // How the delivery partner proves the pickup (otp | qr | image | direct), as the admin had set it when the order was placed.
    pickupVerification: o.pickupVerification?.method ? { method: o.pickupVerification.method, status: o.pickupVerification.status || 'pending', expiresAt: o.pickupVerification.expiresAt || null } : null,
    // The rider who collects the order (name, phone, vehicle come from the server once one has accepted).
    rider: o.rider
      ? { name: o.rider.name || 'Delivery partner', phone: o.rider.phone || '', vehicle: o.rider.vehicle || '', status: o.dispatch?.status || '' }
      : o.dispatch?.deliveryPartnerId
        ? { name: 'Delivery partner assigned', phone: '', vehicle: '', status: o.dispatch?.status || '' }
        : null,
  };
};

/** An add-on as the Inventory screen shows it. `published` is the approved version customers are charged; `price` is what the owner last typed. */
export const mapAddon = a => ({
  id: String(a._id || a.id),
  name: a.name,
  price: num(a.price),
  description: a.description || '',
  image: a.image || '',
  approvalStatus: a.approvalStatus || 'pending',
  rejectionReason: a.rejectionReason || '',
  isAvailable: a.isAvailable !== false,
  published: a.published ? { name: a.published.name, price: num(a.published.price) } : null,
});

/** A category as the Inventory screen shows it: the admin's (read only) and the owner's own, with where each stands. */
export const mapCategory = c => ({
  id: String(c._id || c.id),
  name: c.name,
  image: c.image || '',
  isGlobal: !!c.isGlobal,
  canEdit: !!c.canEdit,
  canDelete: !!c.canDelete,
  approvalStatus: c.approvalStatus || 'approved',
  rejectionReason: c.rejectionReason || '',
  review: c.review || null,
  itemCount: Number(c.itemCount) || 0,
  foodTypeScope: c.foodTypeScope || 'Both',
  isActive: c.isActive !== false,
});

const slabsOf = list => (Array.isArray(list) ? list.map(s => ({ minQty: Number(s.minQty), unitPrice: Number(s.unitPrice) })) : []);

export const mapMenu = data => {
  const sections = data?.sections || data?.menu?.sections || [];
  const items = [];
  const categories = [];
  const push = (it, cat) => {
    const variants = (it.variants || []).map(v => ({ id: String(v._id || v.id || ''), name: v.name, price: num(v.basePrice ?? v.price), sellPrice: num(v.price ?? v.basePrice), bulkSlabs: slabsOf(v.bulkSlabs), sku: v.sku || '', stockQty: v.stockQty ?? null, lowStockThreshold: v.lowStockThreshold ?? null, addons: (v.addons || []).map(a => ({ addonId: String(a.addonId), price: a.price == null ? null : num(a.price) })) }));
    items.push({
      id: it._id || it.id,
      categoryId: cat.categoryId || cat.id,
      categoryName: cat.name,
      name: it.name,
      description: it.description || '',
      price: num(it.basePrice ?? it.price ?? variants[0]?.price),
      sellPrice: num(it.price ?? it.basePrice ?? variants[0]?.sellPrice), // what the customer pays (after the discount)
      isVeg: it.foodType ? it.foodType === 'Veg' : it.isVeg !== false,
      inStock: it.isAvailable !== false,
      rating: num(it.rating),
      ordersCount: num(it.ordersCount),
      variants,
      addOns: [],
      approvalStatus: it.approvalStatus || '',
      rejectionReason: it.rejectionReason || '',
      review: it.review || null,
      image: it.image || '',
      images: Array.isArray(it.images) && it.images.length ? it.images.filter(Boolean) : it.image ? [it.image] : [],
      basePrice: num(it.basePrice ?? it.price),
      discountPercent: num(it.discountPercent),
      preparationTime: it.preparationTime || '',
      variantsEnabled: !!it.variantsEnabled,
      rawCategoryId: it.categoryId ? String(it.categoryId) : '',
      itemBrandId: it.itemBrandId ? String(it.itemBrandId) : '',
      addonIds: (it.addonIds || []).map(String),
      brand: it.brand || '',
      unitLabel: it.unitLabel || '',
      isReturnable: it.isReturnable === true,
      returnDays: it.returnDays ?? 0,
      barcode: it.barcode || '',
      sku: it.sku || '',
      stockQty: it.stockQty ?? null,
      lowStockThreshold: it.lowStockThreshold ?? null,
      showIn99Store: it.showIn99Store === true,
      store99Price: it.store99Price ?? null,
      isCombo: it.isCombo === true,
      minOrderQuantity: it.minOrderQuantity ?? null,
      maxOrderQuantity: it.maxOrderQuantity ?? null,
      bulkSlabs: slabsOf(it.bulkSlabs),
      availabilitySchedule: it.availabilitySchedule || null,
      // When the dish is served: weekdays and meal-time keys (breakfast, lunch, snacks, dinner, late_night). Empty = every day / all day.
      availableDays: Array.isArray(it.availableDays) ? it.availableDays : [],
      mealTimes: Array.isArray(it.mealTimes) ? it.mealTimes : [],
    });
  };
  for (const s of sections) {
    const list = [...(s.items || []), ...(s.subsections || []).flatMap(x => x.items || [])];
    categories.push({ id: s.categoryId || s.id, name: s.name, itemCount: list.length, icon: 'UtensilsCrossed', isActive: true });
    list.forEach(it => push(it, s));
  }
  // Whether bulk prices apply to this store and the deepest discount the admin allows (absent for a restaurant: bulk is a store feature).
  const bulk = data?.bulk && typeof data.bulk === 'object' ? { enabled: data.bulk.enabled === true, maxDiscountPercent: data.bulk.maxDiscountPercent ?? null } : { enabled: false, maxDiscountPercent: null };
  return { items, categories, bulk };
};

export const mapEarnings = ({ finance, daily, withdrawals, profile }) => {
  const rows = finance?.currentCycle?.orders || [];
  return {
    walletBalance: num(finance?.wallet?.balance),
    todayEarnings: num(daily?.summary?.today?.earnings),
    todayOrders: num(daily?.summary?.today?.orders),
    todaySales: num(daily?.summary?.today?.sales),
    todayCancelled: num(daily?.summary?.today?.cancelled),
    yesterdayEarnings: num(daily?.summary?.yesterday?.earnings),
    yesterdayOrders: num(daily?.summary?.yesterday?.orders),
    // The last 7 days, oldest first, for the home screen chart.
    dailySeries: (daily?.daily || []).slice(-7).map(d => ({
      date: d.date,
      label: new Date(`${d.date}T00:00:00+05:30`).toLocaleDateString('en-IN', { weekday: 'short' }),
      earnings: num(d.earnings),
      orders: num(d.orders),
    })),
    thisWeekEarnings: num(daily?.summary?.last7Days?.earnings),
    thisMonthEarnings: num(daily?.summary?.thisMonth?.earnings),
    pendingSettlement: num(finance?.wallet?.pendingWithdrawal),
    minimumWithdrawal: num(finance?.currentCycle?.minimumWithdrawalAmount),
    bankAccount: {
      bankName: profile?.bank?.bankName || '',
      accountNumber: profile?.bank?.accountNumber ? `•••• ${String(profile.bank.accountNumber).slice(-4)}` : '',
      ifsc: profile?.bank?.ifsc || '',
      holderName: profile?.bank?.holderName || '',
    },
    recentWithdrawals: (withdrawals || []).map(w => ({
      id: String(w.id || w._id),
      date: new Date(w.requestedAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }),
      amount: num(w.amount),
      status: w.status,
      refId: w.reference || '',
    })),
    recentTransactions: rows.slice(0, 20).map(r => ({
      id: String(r._id),
      orderId: r.orderId,
      type: 'Credit',
      amount: num(r.payout),
      date: new Date(r.date).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }),
      note: 'Order settlement',
    })),
  };
};

// A notification from the server inbox, as the bell list shows it. The server's category decides the icon and the filter chip.
const dayLabel = d => (d ? new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const inr = n => `₹${Math.round(Number(n) || 0).toLocaleString('en-IN')}`;

/** A customer's rating of this restaurant. `id` is the rated order: it is what a reply is sent against. */
export const mapReview = r => ({
  id: String(r._id || r.id),
  customerName: r.customerName || 'Customer',
  rating: Math.round(num(r.rating)),
  date: dayLabel(r.createdAt),
  dishTagged: (r.items || []).slice(0, 2).join(', '),
  comment: r.comment || '',
  restaurantReply: r.reply || '',
  orderId: r.orderId || '',
});

/** A complaint is a low (1 or 2 star) rating: the customer's words and the order it was about. */
export const mapComplaint = r => ({
  id: String(r._id || r.id),
  orderId: r.orderId || '',
  rating: Math.round(num(r.rating)),
  issue: r.comment || `${Math.round(num(r.rating))}-star rating with no comment`,
  items: (r.items || []).join(', '),
  customerName: r.customerName || 'Customer',
  date: dayLabel(r.createdAt),
});

/** One month's statement, with the money already written the way the screen shows it. */
export const mapInvoice = i => ({
  // what sits between "sales less commission" and the earnings (packaging, tax, discounts); worked from the whole rupees shown, so the card adds up
  ...(other => ({ other: other ? `${other > 0 ? '+' : '-'}${inr(Math.abs(other))}` : '' }))(Math.round(num(i.earnings)) - (Math.round(num(i.sales)) - Math.round(num(i.commission)))),
  id: i.id,
  month: i.month,
  status: i.status,
  orders: num(i.orders),
  grossSales: inr(i.sales),
  commission: inr(i.commission),
  netEarnings: inr(i.earnings),
});

// How the gateway's payment method is shown to the restaurant (never the raw enum such as RAZORPAY_QR).
const PAY_LABEL = { RAZORPAY: 'card / UPI', RAZORPAY_QR: 'QR at the door', WALLET: 'wallet', UPI: 'UPI', CARD: 'card' };
const TICKET_STATUS = { open: 'Open', 'in-progress': 'In review', resolved: 'Resolved', closed: 'Closed' };
export const mapTicket = t => ({
  id: String(t.ticketId || t._id || t.id),
  subject: t.subject || '',
  description: t.description || '',
  status: TICKET_STATUS[t.status] || 'Open',
  priority: t.priority || 'medium',
  date: dayLabel(t.createdAt),
  adminResponse: t.adminResponse || '',
  respondedAt: t.respondedAt ? dayLabel(t.respondedAt) : '',
});

/** A coupon of this restaurant. `active` / `paused` are the owner's switch; a coupon past its end date is shown as expired whatever the switch says. */
export const mapCoupon = c => {
  const expired = !!c.endDate && new Date(c.endDate).getTime() <= Date.now();
  return {
    id: String(c._id || c.id),
    code: c.couponCode,
    discountType: c.discountType,
    discountValue: num(c.discountValue),
    discount: c.discountType === 'percentage' ? `${num(c.discountValue)}% OFF` : `₹${num(c.discountValue)} OFF`,
    minOrder: num(c.minOrderValue),
    maxDiscount: c.maxDiscount == null ? null : num(c.maxDiscount),
    usageCount: num(c.usedCount),
    usageLimit: c.usageLimit == null ? null : num(c.usageLimit),
    restaurantIds: (c.restaurantIds || []).map(String),
    itemIds: (c.itemIds || []).map(String),
    outletNames: c.outletNames || [],
    customerScope: c.customerScope || 'all',
    expiry: c.endDate ? (expired ? 'Expired' : dayLabel(c.endDate)) : 'No end date',
    expired,
    status: c.status,
    isActive: c.status === 'active' && !expired,
  };
};

const NOTIFICATION_TYPE = { order: 'order', delivery: 'rider', rider: 'rider', payment: 'payment', payout: 'payment', wallet: 'payment', review: 'review', rating: 'review' };
export const mapNotification = n => ({
  id: String(n._id || n.id),
  title: n.title || '',
  message: n.message || '',
  time: timeAgo(n.createdAt),
  createdAt: n.createdAt,
  type: NOTIFICATION_TYPE[String(n.category || '').toLowerCase()] || 'system',
  unread: !n.isRead,
  link: n.link || '',
});
