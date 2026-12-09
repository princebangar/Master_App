/**
 * Where an order stands, in the words the kitchen uses. The app's own status (orderStatus) lumps everything after "ready" together;
 * the backend status says whether the delivery partner has already picked it up, so "Out for delivery" is told apart here.
 */
export const STAGES = {
  new: { label: 'New', qcLabel: 'New', fg: '#DC2626', bg: '#FDECEC' },
  preparing: { label: 'Preparing', qcLabel: 'Packing', fg: '#B45309', bg: '#FEF3C7' },
  ready: { label: 'Ready', qcLabel: 'Ready for pickup', fg: '#047857', bg: '#DCFCE7' },
  out: { label: 'Out for delivery', qcLabel: 'Out for delivery', fg: '#1D4ED8', bg: '#DBEAFE' },
  delivered: { label: 'Completed', qcLabel: 'Completed', fg: '#0B5D3B', bg: '#E3F5EC' },
  cancelled: { label: 'Cancelled', qcLabel: 'Cancelled', fg: '#6B7280', bg: '#F1F5F9' },
};

const OUT_FOR_DELIVERY = ['picked_up', 'reached_drop'];

/** The colours of a stage. "Completed" is the brand's own tint (pass useMint()); the others keep their meaning colours. */
export const toneOf = (stage, mint) => (stage === 'delivered' && mint ? { ...STAGES.delivered, fg: mint.deep, bg: mint.soft } : STAGES[stage]);

export const stageOf = ord => {
  if (OUT_FOR_DELIVERY.includes(ord.backendStatus)) return 'out';
  return STAGES[ord.orderStatus] ? ord.orderStatus : 'new';
};

/** The filter chips, in the order an order moves through them. */
export const FILTERS = ['all', 'new', 'preparing', 'ready', 'out', 'delivered', 'cancelled'];

export const stageLabel = (stage, qc) => (stage === 'all' ? 'All' : qc ? STAGES[stage].qcLabel : STAGES[stage].label);

/** The five steps shown on the details screen. A cancelled order has its own banner instead. */
export const TIMELINE = [
  { stage: 'new', label: 'Order placed' },
  { stage: 'preparing', label: 'Preparing', qcLabel: 'Packing' },
  { stage: 'ready', label: 'Ready for pickup' },
  { stage: 'out', label: 'Out for delivery' },
  { stage: 'delivered', label: 'Delivered' },
];

/** Where the pickup stands, in words the kitchen can act on. The delivery partner marks each step on their own phone. */
export const pickupLine = ord => {
  switch (ord.backendStatus) {
    case 'reached_pickup': return 'Delivery partner is here. Hand over the order.';
    case 'picked_up': return 'Picked up. On the way to the customer.';
    case 'reached_drop': return 'Delivery partner has reached the customer.';
    default: return ord.rider ? 'Delivery partner assigned. Waiting for them to arrive.' : 'Waiting for a delivery partner to accept.';
  }
};

export const money = n => `₹${(Number(n) || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
export const itemCount = ord => (ord.items || []).reduce((n, it) => n + (it.qty || 0), 0);
export const itemsTotal = ord => (ord.items || []).reduce((n, it) => n + (it.price || 0) * (it.qty || 0), 0);
