import { distanceKm } from '../utils/geo';
import { num } from '../utils/format';

/**
 * Raw order from /food/delivery or /qc/delivery  ->  the one shape every screen reads. Food and QC orders have the same fields
 * (QC's "restaurant" is the store), so one mapper serves both; `vertical` tells them apart on screen.
 *
 * Order (UI shape):
 *  { key, id, vertical, displayId, status, step, createdAt, offeredAt,
 *    pickup: { name, address, phone, point:{lat,lng}|null, image },   drop: { name, address, phone, point, instructions },
 *    items: [{ name, qty }], itemCount, instructions: [string], note,
 *    payment: { method, status, isCod, collect, label }, total, earning, billImage }
 * step (what the rider does next): 'accept' | 'to_pickup' | 'at_pickup' | 'to_drop' | 'at_drop' | 'done' | 'cancelled'
 */
const point = loc => {
  const c = loc?.coordinates;
  return Array.isArray(c) && c.length === 2 && Number.isFinite(c[0]) && Number.isFinite(c[1]) ? { lat: c[1], lng: c[0] } : null;
};

const STEP_BY_STATUS = {
  confirmed: 'to_pickup', preparing: 'to_pickup', ready_for_pickup: 'to_pickup', reached_pickup: 'at_pickup',
  picked_up: 'to_drop', reached_drop: 'at_drop', delivered: 'done',
  cancelled_by_user: 'cancelled', cancelled_by_restaurant: 'cancelled', cancelled_by_admin: 'cancelled',
};

export const mapOrder = (o, vertical) => {
  if (!o) return null;
  const r = o.restaurantId && typeof o.restaurantId === 'object' ? o.restaurantId : {};
  const a = o.deliveryAddress || {};
  const offered = o.dispatch?.status === 'unassigned';
  const method = o.payment?.method;
  const isCod = method === 'cash';
  const unpaidCod = isCod && o.payment?.status !== 'paid';
  const total = num(o.pricing?.total);
  const pickupAddress = [r.addressLine1, r.area, r.city].filter(Boolean).join(', ');
  const dropAddress = [a.street, a.additionalDetails, a.city, a.zipCode].filter(Boolean).join(', ');
  const items = (o.items || []).map(i => ({ name: i.name || 'Item', qty: num(i.quantity, 1) }));
  return {
    key: `${vertical}:${o._id}`,
    id: String(o._id),
    vertical,
    // a bulk order (the admin's size rule): the store confirmed it first and it may be a big pickup, so the rider is told
    isBulk: o.orderType === 'bulk',
    displayId: o.order_id || o.orderId || String(o._id).slice(-6).toUpperCase(),
    status: o.orderStatus,
    step: offered ? 'accept' : STEP_BY_STATUS[o.orderStatus] || 'to_pickup',
    createdAt: o.createdAt,
    offeredAt: o.dispatch?.offeredTo?.find(x => x.action === 'offered')?.at || o.createdAt,
    pickup: { name: r.restaurantName || (vertical === 'qc' ? 'Store' : 'Restaurant'), address: pickupAddress, phone: r.ownerPhone || '', point: point(r.location), image: r.profileImage || '' },
    drop: { name: o.customerName || a.fullName || a.name || 'Customer', address: dropAddress, phone: o.customerPhone || a.phone || '', point: point(a.location), label: a.label },
    items,
    itemCount: items.reduce((n, i) => n + i.qty, 0),
    instructions: Array.isArray(o.deliveryInstructions) ? o.deliveryInstructions : [],
    note: o.note || '',
    payment: {
      method, status: o.payment?.status, isCod, collect: unpaidCod ? total : 0, paid: o.payment?.status === 'paid',
      label: isCod ? (unpaidCod ? `Collect ₹${total}` : 'Cash collected') : 'Paid online',
    },
    total,
    earning: num(o.riderTotalPayout),
    billImage: o.deliveryState?.billImageUrl || '',
    // How the pickup is verified (otp | qr | image | direct), chosen by the admin when the order was placed. '' = an older order: type the order number from the bill.
    pickupMethod: o.pickupVerification?.method || '',
    rated: Boolean(o.ratings?.customer?.rating),
  };
};

/** Fill in the legs: rider -> pickup, pickup -> drop, total, from the rider's position. */
export const withDistances = (order, from) => {
  const toPickup = distanceKm(from, order.pickup.point);
  const pickupToDrop = distanceKm(order.pickup.point, order.drop.point);
  const toDrop = distanceKm(from, order.drop.point);
  return { ...order, km: { toPickup, pickupToDrop, toDrop, total: toPickup != null && pickupToDrop != null ? toPickup + pickupToDrop : pickupToDrop } };
};

export const mapTrip = (t, vertical) => ({
  key: `${vertical}:${t._id || t.id}`, id: String(t._id || t.id), vertical, displayId: t.orderId || '',
  status: t.cancelled ? 'cancelled' : 'completed', statusLabel: t.status, place: t.restaurantName || '', total: num(t.orderTotal ?? t.amount),
  earning: num(t.deliveryEarning), isCod: t.paymentMethod === 'cash', cod: num(t.codCollectedAmount),
  at: t.time || t.orderTime, items: (t.orderItems || []).map(i => ({ name: i.name, qty: num(i.quantity, 1) })), paymentMethod: t.paymentMethod,
});

export const mapProfile = (p, vertical) => ({
  vertical, id: String(p._id || p.id), name: p.name || '', phone: p.phone || '', email: p.email || '', status: p.status, isOnline: Boolean(p.isOnline),
  photo: p.profileImage?.url || '', deliveryId: p.deliveryId, address: p.location || {}, vehicle: p.vehicle || {}, documents: p.documents || {},
  referralCode: p.referralCode || '', rejectionReason: p.rejectionReason || '',
  // Sign-up details added later: the vehicle's colour and photos (RC, front, back), the licence expiry and the photos still turned away.
  vehicleExtra: p.vehicleExtra || {}, licenceExpiry: p.licenceExpiry || null, rejectedDocs: Array.isArray(p.rejectedDocs) ? p.rejectedDocs : [],
});

/** A return pickup from /qc/delivery/returns: where to collect (customer), where to drop (store), what, and the pay. step: 'to_customer' | 'to_store'. */
export const mapReturn = r => {
  if (!r) return null;
  const a = r.pickupAddress || {};
  const s = r.store || {};
  return {
    id: String(r.id),
    number: r.returnNumber || '',
    orderNumber: r.orderNumber || '',
    status: r.status,
    step: r.status === 'picked_up' ? 'to_store' : 'to_customer',
    earning: num(r.earning),
    items: (r.items || []).map(i => ({ name: [i.name, i.variantName].filter(Boolean).join(' · ') || 'Item', qty: num(i.quantity, 1) })),
    reason: r.reason || '',
    customer: { name: r.customerName || 'Customer', phone: r.customerPhone || '', address: [a.street, a.additionalDetails, a.city, a.zipCode].filter(Boolean).join(', '), point: point(a.location) },
    store: { name: s.name || 'Store', phone: s.phone || '', address: s.address || '', point: point(s.location) },
  };
};
