/** Rental store staff: small pure helpers the screens share (and that can be tested alone). The server decides every status and charge. */
export const STATUS_LABEL = { pending: 'Waiting for you to confirm', confirmed: 'Confirmed: hand over the vehicle', assigned: 'Vehicle is out', end_requested: 'Customer is returning it', completed: 'Completed', cancelled: 'Cancelled' };
export const statusLabel = s => STATUS_LABEL[s] || 'Rental';

/** The tabs of the store list: which statuses each shows. */
export const TABS = [
  { key: 'new', label: 'New', statuses: ['pending'] },
  { key: 'ready', label: 'Hand over', statuses: ['confirmed'] },
  { key: 'out', label: 'Out', statuses: ['assigned', 'end_requested'] },
  { key: 'done', label: 'Done', statuses: ['completed', 'cancelled'] },
];
export const tabOf = status => (TABS.find(t => t.statuses.includes(status)) || TABS[3]).key;
export const inTab = (list, key) => { const t = TABS.find(x => x.key === key); return (list || []).filter(b => t.statuses.includes(b.status)); };

/** What the staff may do with a booking in this status. */
export const actionsOf = status => ({
  confirm: status === 'pending',
  cancel: status === 'pending' || status === 'confirmed',
  handover: status === 'confirmed',
  takeBack: status === 'assigned' || status === 'end_requested',
});

const numOrNull = v => { const t = String(v ?? '').trim(); if (!t) return null; const n = Number(t); return Number.isFinite(n) && n >= 0 ? n : NaN; };
/** The first thing wrong with the hand-over form, or ''. */
export const handoverProblem = ({ registration, meter }) => {
  if (!String(registration || '').trim()) return 'Enter the vehicle registration number.';
  const m = numOrNull(meter);
  if (m === null) return 'Enter the meter reading in km.';
  if (Number.isNaN(m)) return 'The meter reading must be a number.';
  return '';
};
/** The first thing wrong with the take-back form, or ''. `meterOut` is the reading when it went out. */
export const returnProblem = ({ meter, meterOut, collected }) => {
  const m = numOrNull(meter);
  if (m === null) return 'Enter the meter reading in km.';
  if (Number.isNaN(m)) return 'The meter reading must be a number.';
  if (Number.isFinite(Number(meterOut)) && meterOut !== null && meterOut !== undefined && m < Number(meterOut)) return `The meter cannot be below ${meterOut} km, where it was when the vehicle went out.`;
  const c = numOrNull(collected);
  if (Number.isNaN(c)) return 'The amount collected must be a number.';
  return '';
};

/**
 * What the store should know about the advance, as { text, tone, waiting }. `waiting` = an online advance has not arrived yet, so the
 * booking cannot be confirmed (the server refuses it). `money` formats rupees.
 */
export const paymentInfo = (b, money) => {
  const due = money(b?.payableNow || 0);
  const how = b?.paymentMethodLabel ? ` (${b.paymentMethodLabel})` : '';
  // a booking cancelled before any advance arrived keeps 'pending': there is nothing left to take
  if (b?.status === 'cancelled' && b.paymentStatus === 'pending') return { text: 'No advance was taken', tone: 'textSecondary', waiting: false };
  switch (b?.paymentStatus) {
    case 'paid': return { text: `Advance paid: ${money(b.advancePaid)}${how}`, tone: 'success', waiting: false };
    case 'pending':
      return b.paymentMethod === 'online'
        ? { text: `Advance ${due} not paid yet${how}. You can confirm once it arrives.`, tone: 'warning', waiting: true }
        : { text: `Advance ${due} to be taken at the store`, tone: 'warning', waiting: false };
    case 'refunded': return { text: `Advance returned to the customer: ${money(b.refundedAmount)}`, tone: 'textSecondary', waiting: false };
    case 'partly_refunded': return { text: `Returned ${money(b.refundedAmount)}, cancellation fee kept ${money(b.cancellationFee)}`, tone: 'textSecondary', waiting: false };
    case 'failed': return { text: 'The advance was not paid. Nothing was taken.', tone: 'danger', waiting: false };
    case 'not_required': return { text: 'No advance for this booking', tone: 'textSecondary', waiting: false };
    default: return { text: b?.advancePaid > 0 ? `Advance paid: ${money(b.advancePaid)}` : 'No advance paid', tone: 'textSecondary', waiting: false };
  }
};
