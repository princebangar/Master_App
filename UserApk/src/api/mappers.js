import { MEDIA_API } from '../config';

/** The origin photos are loaded from (see MEDIA_API in config.js). Photos come back as paths like /api/v1/files/... */
const ORIGIN = MEDIA_API.replace(/\/api\/v1\/?$/, '');

/** A full image URL, or '' when the server has no usable photo (paths outside /api are website assets the phone cannot load). */
export const assetUrl = p => {
  if (!p || typeof p !== 'string') return '';
  if (/^https?:\/\//i.test(p)) return p;
  return p.startsWith('/api/') ? `${ORIGIN}${p}` : '';
};

const firstImage = (...c) => {
  for (const x of c) {
    const u = assetUrl(Array.isArray(x) ? x[0] : x);
    if (u) return u;
  }
  return '';
};

/** A restaurant (Food) or the store (QC) in the shape the listing cards use. */
export const mapStore = r => ({
  id: String(r._id || r.id),
  name: r.restaurantName || r.name || 'Store',
  tags: (r.cuisines || []).join(' • '),
  cuisine: r.cuisines || [],
  rating: r.rating ? Number(r.rating).toFixed(1) : null, // null = not rated yet (the card hides the chip)
  count: r.totalRatings ? String(r.totalRatings) : '',
  time: r.estimatedDeliveryTime || (r.estimatedDeliveryTimeMinutes ? `${r.estimatedDeliveryTimeMinutes} mins` : ''),
  image: firstImage(r.coverImage, r.coverImages, r.galleryImages, r.profileImage, r.menuImages),
  logo: firstImage(r.profileImage), // the restaurant's own logo (the page falls back to the cover photo)
  veg: !!r.pureVegRestaurant,
  open: r.isOpen !== false && r.isAcceptingOrders !== false,
  badge: r.isOpen === false || r.isAcceptingOrders === false ? 'CLOSED' : undefined,
  area: r.area || '',
  // the seller's full address line and daily hours (shown on the seller card of Dailyneeds)
  address: [r.addressLine1, r.addressLine2, r.area, r.city, r.pincode].filter(Boolean).join(', '),
  hours: r.openingTime && r.closingTime ? `${r.openingTime} - ${r.closingTime}` : '',
  distanceKm: Number.isFinite(Number(r.distanceKm)) ? Number(r.distanceKm) : null,
  opensAt: r.opensAt || '',
  offer: typeof r.offer === 'string' ? r.offer.trim() : '', // the restaurant's own offer line, shown only when it has one
  location: r.location?.coordinates ? { lng: r.location.coordinates[0], lat: r.location.coordinates[1] } : null,
});

/** One menu item. `price` is what the customer pays; `mrp` is shown struck through when there is a discount. */
export const mapDish = (d, shop) => ({
  id: String(d._id || d.id),
  category: d.categoryName || 'Menu',
  name: d.name,
  desc: d.description || '',
  price: Number(d.price) || 0,
  mrp: Number(d.basePrice) > Number(d.price) ? Number(d.basePrice) : 0,
  veg: String(d.foodType || '').toLowerCase() !== 'non-veg' && String(d.foodType || '').toLowerCase() !== 'non veg',
  // every photo the partner added (cover first); an older item with one photo has just that one
  images: (Array.isArray(d.images) && d.images.length ? d.images : [d.image]).filter(Boolean).map(assetUrl),
  image: assetUrl(Array.isArray(d.images) && d.images.length ? d.images[0] : d.image),
  recommended: d.isRecommended === true, // the seller's own "recommended" pick
  // in stock, switched on, and inside its serving window (the menu folds the window into isAvailable; the feed sends it as isAvailableNow)
  available: d.isAvailable !== false && d.isActive !== false && d.isAvailableNow !== false,
  servingLabel: d.servingLabel || d.availabilityWindowLabel || '',
  variants: d.variantsEnabled
    ? (d.variants || []).map(v => ({ id: String(v._id || v.id), name: v.name, price: Number(v.price) || 0 }))
    : [],
  addonIds: (d.addonIds || []).map(String),
  stockQty: typeof d.stockQty === 'number' ? d.stockQty : null,
  unit: d.unitLabel || '',
  returnDays: d.isReturnable === true ? Number(d.returnDays) || 0 : 0, // 0 = the seller takes no returns
  brandId: d.brandId ? String(d.brandId) : '',
  brandName: d.brandName || d.brand || '', // Food items carry a brand master; grocery products carry the brand as plain text
  offerLabel: d.bogo?.label || '', // "Buy 1 Get 1 Free" while the store runs it on this dish
  minQty: Math.max(1, Number(d.minOrderQuantity) || 1),
  maxQty: Number(d.maxOrderQuantity) || 0,
  shop,
});

export const mapMenu = (menu, shop) =>
  (menu?.sections || []).flatMap(sec => (sec.items || []).map(i => mapDish({ ...i, categoryName: i.categoryName || sec.name }, shop)));

export const mapAddon = a => ({ id: String(a._id || a.id), name: a.name, price: Number(a.price) || 0, image: assetUrl(a.image) });

export const mapCoupon = o => ({
  code: o.couponCode,
  title:
    o.discountType === 'percentage'
      ? `${o.discountValue}% OFF${o.maxDiscount ? ` up to ₹${o.maxDiscount}` : ''}`
      : o.discountType === 'free_delivery'
        ? 'Free delivery'
        : `Flat ₹${o.discountValue} OFF`,
  desc: (() => {
    const first = o.customerScope === 'first-time' || o.isFirstOrderOnly === true;
    if (o.minOrderValue) return `On orders above ₹${o.minOrderValue}${first ? ', first order only' : ''}`;
    return first ? 'First order only' : 'On any order';
  })(),
  min: Number(o.minOrderValue) || 0,
  pct: o.discountType === 'percentage' ? Number(o.discountValue) : undefined,
  flat: o.discountType === 'flat' || o.discountType === 'fixed' ? Number(o.discountValue) : undefined,
  max: Number(o.maxDiscount) || undefined,
  freeDelivery: o.discountType === 'free_delivery',
  storeId: o.restaurantScope === 'selected' && o.restaurantId ? String(o.restaurantId) : null,
});

/** A saved address as the address screens use it. */
export const mapAddress = a => ({
  id: String(a._id || a.id),
  label: a.label === 'Office' ? 'Work' : a.label || 'Home',
  line1: a.street || '',
  landmark: a.additionalDetails || '',
  area: '',
  city: a.city || '',
  state: a.state || '',
  pincode: a.zipCode || '',
  phone: a.phone || '',
  isDefault: !!a.isDefault,
  lat: a.location?.coordinates?.[1],
  lng: a.location?.coordinates?.[0],
});

/** What the server wants for an address on a quote or an order. */
export const addressForServer = a => ({
  label: a.label,
  street: a.line1,
  additionalDetails: a.landmark,
  city: a.city,
  state: a.state,
  zipCode: a.pincode,
  phone: a.phone,
  location: { type: 'Point', coordinates: [a.lng, a.lat] },
});

// ---- orders ----------------------------------------------------------------------------------------------------------------

/** Steps the customer sees, mapped from the server's order status. The last step means finished. */
export const FOOD_STAGE = {
  pending_payment: 0,
  created: 0,
  confirmed: 1,
  preparing: 2,
  ready_for_pickup: 2,
  reached_pickup: 2,
  picked_up: 3,
  reached_drop: 3,
  delivered: 4,
};
const GROCERY_STAGE = {
  pending_payment: 0,
  created: 0,
  confirmed: 1,
  preparing: 1,
  ready_for_pickup: 1,
  reached_pickup: 1,
  picked_up: 2,
  reached_drop: 2,
  delivered: 3,
};

const PAY_KEY = { cash: 'cod', wallet: 'wallet', razorpay: 'upi' };

/** An order from the server in the shape the order screens read. `vertical` is 'food' or 'qc'. */
export const mapOrder = (o, vertical) => {
  const type = vertical === 'qc' ? 'grocery' : 'food';
  const st = String(o.orderStatus || '').toLowerCase();
  const cancelled = st.startsWith('cancelled');
  const delivered = st === 'delivered';
  const table = type === 'grocery' ? GROCERY_STAGE : FOOD_STAGE;
  const last = type === 'grocery' ? 3 : 4;
  const stage = delivered ? last : table[st] ?? 0;
  const p = o.pricing || {};
  const bill = {
    subtotal: Number(p.subtotal ?? p.bill?.itemAmount) || 0,
    delivery: Number(p.deliveryFee) || 0,
    discount: Number(p.discount) || 0,
    tax: Math.round(((Number(p.tax ?? p.bill?.gstOnItems) || 0) + (Number(p.platformFeeGst) || 0)) * 100) / 100,
    roundOff: Number(p.roundOff) || 0,
    packaging: Number(p.packagingFee) || 0,
    platformFee: Number(p.platformFee) || 0,
    tip: Number(p.tip) || 0,
    total: Number(p.total ?? p.bill?.grandTotal) || 0,
    coupon: p.couponCode || p.appliedCoupon?.code || null,
  };
  const store = o.restaurantId && typeof o.restaurantId === 'object' ? o.restaurantId : null; // the list and detail populate the restaurant / store
  const shop = store?.restaurantName || (type === 'grocery' ? 'Store' : 'Restaurant');
  const riderName = o.deliveryPartnerName || '';
  return {
    id: String(o._id || o.id),
    code: o.order_id || o.orderId || '',
    vertical,
    type,
    title: shop,
    items: (o.items || []).map(i => ({
      id: String(i.itemId),
      itemId: String(i.itemId),
      variantId: i.variantId || '',
      addonIds: (i.addons || []).map(a => String(a.addonId || a.id || a._id)).filter(Boolean),
      name: i.name + (i.variantName ? ` (${i.variantName})` : ''),
      // the server keeps add-ons priced per unit (like the item price), so the unit price here is item + add-ons
      price: Number(i.price) + (Number(i.addonsTotal) || 0),
      qty: Number(i.quantity) || 1,
      // a unit the restaurant gave for nothing: 'bogo' (buy one get one) or 'gift' (the free item above an order amount)
      free: i.isBogoFree ? 'bogo' : i.isFreebie ? 'gift' : '',
      image: assetUrl(i.image),
      source: type,
      shop,
    })),
    bill,
    payment: PAY_KEY[o.payment?.method] || 'cod',
    // money was taken: paid, or taken and since given back (a refunded order WAS paid; the screens say so and show the refund)
    paid: o.payment?.status === 'paid' || o.payment?.status === 'refunded' || o.payment?.status === 'partially_refunded',
    paymentStatus: o.payment?.status || '',
    refund: o.payment?.refund ? { status: String(o.payment.refund.status || ''), amount: Number(o.payment.refund.amount) || 0 } : null,
    address: o.address || o.deliveryAddress || null,
    note: o.note || '',
    stage,
    status: cancelled ? 'cancelled' : delivered ? 'completed' : 'active',
    createdAt: o.createdAt ? new Date(o.createdAt).getTime() : Date.now(),
    rating: Number(o.ratings?.restaurant?.rating) || 0,
    partner: o.deliveryPartnerId
      ? { name: riderName || 'Delivery partner', phone: o.deliveryPartnerPhone || '', vehicle: 'Bike' }
      : null,
    otp: o.deliveryOtp ? String(o.deliveryOtp) : '',
    cancellation: o.cancellation || null,
    cancelReason: o.cancellationReason || '',
    cancelledBy: o.cancelledBy || '',
    // A bulk order the store has to confirm first: `approval` is pending / accepted / rejected / timeout / none, `deadline` (ms) is when the store's time runs out.
    bulk: o.orderType === 'bulk' ? { approval: String(o.bulk?.approvalStatus || 'none'), deadline: o.bulk?.approvalDeadline ? new Date(o.bulk.approvalDeadline).getTime() : 0 } : null,
    serverStatus: st,
    storeId: String(store?._id || o.restaurantId || ''),
    storeImage: assetUrl(store?.coverImage || store?.profileImage),
    storeLocation: store?.location?.coordinates ? { lng: store.location.coordinates[0], lat: store.location.coordinates[1] } : null,
    dropLocation: (o.address || o.deliveryAddress)?.location?.coordinates ? { lng: (o.address || o.deliveryAddress).location.coordinates[0], lat: (o.address || o.deliveryAddress).location.coordinates[1] } : null,
    raw: o,
  };
};

export const canCancelServer = o => !!o && o.status === 'active' && o.cancellation?.allowed !== false;
