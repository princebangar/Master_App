// One place that decides how a status is written on screen: "Pending", "Accepted",
// "Preparing", "Ready", "Delivered", "Cancelled". Pass the raw backend/app value in,
// show the result. Never changes the stored value, only what the user reads.
const LABELS = {
  new: 'New',
  pending: 'Pending',
  accepted: 'Accepted',
  confirmed: 'Accepted',
  preparing: 'Preparing',
  ready: 'Ready',
  ready_for_pickup: 'Ready',
  picked_up: 'Picked up',
  out_for_delivery: 'Out for delivery',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
  canceled: 'Cancelled',
  rejected: 'Rejected',
  approved: 'Approved',
  active: 'Active',
  inactive: 'Inactive',
  expired: 'Expired',
  open: 'Open',
  closed: 'Closed',
  resolved: 'Resolved',
  in_progress: 'In progress',
  paid: 'Paid',
  unpaid: 'Unpaid',
  failed: 'Failed',
  refunded: 'Refunded',
  completed: 'Completed',
  processing: 'Processing',
}

const humanize = s => {
  const t = String(s || '').replace(/[_-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').trim().toLowerCase()
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : ''
}

export const statusLabel = s => {
  const key = String(s || '').trim().toLowerCase().replace(/[\s-]+/g, '_')
  if (LABELS[key]) return LABELS[key]
  if (key.startsWith('cancelled') || key.startsWith('canceled')) return 'Cancelled'
  return humanize(s)
}

export default statusLabel
