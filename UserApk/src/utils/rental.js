/**
 * Self-drive rental: what the app works out for itself and what it only shows. The server decides every price, the advance, the final charge
 * and every status; these are the small pure helpers the screens share (and that can be tested alone). `advanceFor` mirrors the server's rule
 * so the customer sees the advance before booking; the server's own figure is the one charged.
 */
const nonNeg = v => Math.max(0, Number(v) || 0);
const r2 = n => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

/** What is paid at booking, from the vehicle's advance setting and the package price. Never above the price. */
export const advanceFor = (advancePayment, price) => {
  const p = nonNeg(price);
  if (!advancePayment || advancePayment.enabled !== true) return 0;
  const amount = nonNeg(advancePayment.amount);
  if (advancePayment.paymentMode === 'full') return r2(p);
  if (advancePayment.paymentMode === 'fixed') return r2(Math.min(amount, p));
  return r2(Math.min((p * Math.min(amount, 100)) / 100, p));
};

/** The cheapest active package of a vehicle, for "from ₹800". null when it has none. */
export const lowestPackage = vehicle => {
  const list = (vehicle?.pricing || []).filter(p => Number(p.price) >= 0);
  return list.length ? list.reduce((a, b) => (Number(b.price) < Number(a.price) ? b : a)) : null;
};

/** "4 hours · 40 km included" */
export const packageLine = p => {
  if (!p) return '';
  const hours = `${p.durationHours} ${p.durationHours === 1 ? 'hour' : 'hours'}`;
  return p.includedKm > 0 ? `${hours} · ${p.includedKm} km included` : hours;
};

/** What extra costs, in a sentence the customer reads before booking. */
export const extrasLine = p => {
  if (!p) return '';
  const parts = [];
  if (p.extraHourPrice > 0) parts.push(`₹${p.extraHourPrice} for every extra hour`);
  if (p.extraKmPrice > 0 && p.includedKm > 0) parts.push(`₹${p.extraKmPrice} for every extra km`);
  return parts.length ? `Beyond the package: ${parts.join(' and ')}.` : '';
};

export const STATUS_TEXT = {
  pending: 'Waiting for the store to confirm',
  confirmed: 'Confirmed. Collect it from the store',
  assigned: 'The vehicle is with you',
  end_requested: 'Return the vehicle to the store',
  completed: 'Completed',
  cancelled: 'Cancelled',
};
export const statusText = status => STATUS_TEXT[status] || 'Rental';

/** The steps shown on the trip screen, with where a status stands: -1 for a cancelled rental (shown on its own). */
export const STEPS = ['Booked', 'Confirmed', 'Vehicle with you', 'Returned'];
export const stepOf = status => ({ pending: 0, confirmed: 1, assigned: 2, end_requested: 2, completed: 3 }[status] ?? -1);

/** The customer may cancel until the vehicle goes out; may end it only while it is out and not yet ended. */
export const canCancel = b => !!b && (b.status === 'pending' || b.status === 'confirmed');
export const canEnd = b => !!b && b.status === 'assigned';
/** The phone sends its position while the vehicle is out. */
export const sharesLocation = b => !!b && (b.status === 'assigned' || b.status === 'end_requested');

/** The first thing wrong with a booking form, or '' when it can be sent. */
export const bookingProblem = ({ pkg, store, pickupMs, returnMs, licenceKey, aadhaarKey, now = Date.now() }) => {
  if (!pkg) return 'Choose a package.';
  if (!store) return 'Choose where to collect the vehicle.';
  if (!pickupMs) return 'Choose when you pick it up.';
  if (pickupMs < now + 30 * 60_000) return 'Choose a pickup time at least 30 minutes from now.';
  if (!returnMs) return 'Choose when you return it.';
  if (returnMs <= pickupMs) return 'The return time must be after the pickup time.';
  if (returnMs - pickupMs > 30 * 24 * 3600_000) return 'A rental can be at most 30 days.';
  if (!licenceKey) return 'Add a photo of your driving licence.';
  if (!aadhaarKey) return 'Add a photo of your Aadhaar card.';
  return '';
};

/** The summary rows of a finished rental from the server's breakdown: only the lines that exist. */
export const finalLines = b => {
  const f = b?.finalBreakdown;
  if (!f) return [];
  const rows = [{ label: 'Package', amount: Number(f.base) || 0 }];
  if (f.extraHours > 0) rows.push({ label: `${f.extraHours} extra ${f.extraHours === 1 ? 'hour' : 'hours'}`, amount: Number(f.extraHourCharge) || 0 });
  if (f.extraKm > 0) rows.push({ label: `${f.extraKm} extra km`, amount: Number(f.extraKmCharge) || 0 });
  return rows;
};

/** An online advance that has not been paid yet: the customer can pay it (the store cannot confirm before). */
export const advanceDue = b => !!b && b.paymentMethod === 'online' && b.paymentStatus === 'pending' && b.status === 'pending' && b.payableNow > 0;
