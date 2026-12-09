// A bulk order as the store sees it. Pure helpers (no React), so they can be tested alone.
// The server decides whether an order is bulk and when the store's time runs out; the app only shows it and counts down.

/** The bulk part of an order from the server, or null for an ordinary order. */
export const mapBulk = o => {
  if (!o || o.orderType !== 'bulk') return null;
  const b = o.bulk || {};
  return {
    approvalStatus: b.approvalStatus || 'none', // pending | accepted | rejected | timeout | cancelled | none
    requiresApproval: b.approvalRequired === true,
    deadlineIso: b.approvalDeadline || null,
    reason: b.reason || '', // amount | quantity: which line the order crossed
    savings: Number(b.savings) || 0,
  };
};

/** Is this order waiting for the store to approve it? */
export const waitingForApproval = ord => !!ord?.bulk && ord.bulk.requiresApproval && ord.bulk.approvalStatus === 'pending' && ord.backendStatus === 'created';

/** Milliseconds left until the deadline, or null when there is none to count down to. */
export const msLeft = (deadlineIso, nowMs) => {
  if (!deadlineIso) return null;
  const t = Date.parse(deadlineIso);
  return Number.isFinite(t) ? t - nowMs : null;
};

/** "8:42" for the time left; "0:00" once it has run out. */
export const clock = ms => {
  const total = Math.max(0, Math.ceil((Number(ms) || 0) / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
};

/** What to say to the store about its approval, as { tone, text } (tone: 'urgent' | 'normal' | 'late'), or null when there is nothing to say. */
export const approvalNote = (ord, nowMs) => {
  if (!waitingForApproval(ord)) return null;
  const left = msLeft(ord.bulk.deadlineIso, nowMs);
  if (left === null) return { tone: 'normal', text: 'Bulk order: approve it to start packing.' };
  if (left <= 0) return { tone: 'late', text: 'Time is up. This order may be cancelled at any moment.' };
  return { tone: left <= 2 * 60 * 1000 ? 'urgent' : 'normal', text: `Bulk order: approve within ${clock(left)}, or it is cancelled and the customer is refunded.` };
};

/** One line about how a finished approval went, for the details screen. */
export const outcomeLine = bulk => {
  switch (bulk?.approvalStatus) {
    case 'accepted': return 'You approved this bulk order.';
    case 'rejected': return 'You declined this bulk order.';
    case 'timeout': return 'Not approved in time, so it was cancelled and the customer was refunded.';
    case 'cancelled': return 'The customer cancelled before you approved it.';
    default: return '';
  }
};

export const reasonLine = bulk => (bulk?.reason === 'quantity' ? 'Counted as bulk because of the quantity of one item.' : bulk?.reason === 'amount' ? 'Counted as bulk because of the order amount.' : '');
