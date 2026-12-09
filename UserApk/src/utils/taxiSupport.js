/** Rides / Rental support: the small pure helpers the screens share (and that can be tested alone). The server owns the ticket and its status. */
export const STATUS = {
  pending: { label: 'Waiting for us', tone: 'blue' },
  assigned: { label: 'We are on it', tone: 'primary' },
  closed: { label: 'Closed', tone: 'muted' },
};
export const statusOf = s => STATUS[s] || { label: String(s || 'Open'), tone: 'muted' };

/** A ticket can be answered until it is closed. */
export const canReply = t => !!t && t.status !== 'closed';

/** The first thing wrong with a new ticket, or ''. A topic or a title of your own, and what happened. */
export const ticketProblem = ({ topicId, title, description }) => {
  if (!topicId && String(title || '').trim().length < 3) return 'Choose a topic or write a short title.';
  if (String(description || '').trim().length < 10) return 'Tell us a little more (at least 10 letters).';
  return '';
};
export const replyProblem = text => (String(text || '').trim() ? '' : 'Write your reply first.');

/** What the customer asked a quote for and how it stands, in one line for the list. */
export const quoteLine = q => {
  if (!q) return '';
  if (q.status === 'quoted' && q.adminQuotedAmount > 0) return `Our quote: ₹${q.adminQuotedAmount}`;
  if (q.status === 'rejected') return 'We could not quote this one';
  if (q.status === 'closed') return 'Closed';
  if (q.status === 'reviewing') return 'We are looking at it';
  return 'Waiting for our quote';
};

/** The first thing wrong with a quote request, or ''. */
export const quoteProblem = ({ hours, phone, pickupMs, returnMs, now = Date.now() }) => {
  const h = Number(hours);
  if (!Number.isFinite(h) || h < 1) return 'Say for how many hours you need it.';
  if (h > 24 * 30) return 'A rental can be at most 30 days.';
  if (pickupMs && pickupMs < now) return 'The pickup time is in the past.';
  if (pickupMs && returnMs && returnMs <= pickupMs) return 'The return time must be after the pickup time.';
  if (String(phone || '').replace(/\D/g, '').length < 10) return 'Enter a 10-digit phone number we can reach you on.';
  return '';
};
