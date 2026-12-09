/** Home-services support: the small pure helpers the screens share (and that can be tested alone). The server owns the ticket and its status. */

/** What a customer can raise a ticket about (the server's categories, minus the worker-side ones). */
export const TOPICS = [
  { id: 'booking', label: 'A booking' },
  { id: 'worker', label: 'The professional' },
  { id: 'payment', label: 'Payment' },
  { id: 'refund', label: 'Refund' },
  { id: 'app', label: 'App problem' },
  { id: 'other', label: 'Something else' },
];
export const topicLabel = id => TOPICS.find(t => t.id === id)?.label || 'Something else';

export const STATUS = {
  open: { label: 'Waiting for us', tone: 'blue' },
  in_progress: { label: 'We are on it', tone: 'primary' },
  closed: { label: 'Closed', tone: 'muted' },
};
export const statusOf = s => STATUS[s] || { label: String(s || 'Open'), tone: 'muted' };

/** A ticket can be answered until it is closed. */
export const canReply = t => !!t && t.status !== 'closed';

/** Support wrote last and the ticket is still open: the customer has something to read. */
export const hasNewReply = t => !!t && t.status !== 'closed' && t.lastBy === 'admin';

/** The first thing wrong with a new ticket, or ''. The limits are the server's (subject 3-150, message 10-2000). */
export const ticketProblem = ({ topic, subject, message }) => {
  if (!TOPICS.some(t => t.id === topic)) return 'Choose what it is about.';
  if (String(subject || '').trim().length < 3) return 'Write a short subject (at least 3 letters).';
  if (String(message || '').trim().length < 10) return 'Tell us a little more (at least 10 letters).';
  return '';
};
export const MAX_PHOTOS = 3;
/** A saved photo address can be relative to the API host (/api/v1/files/public/...): `origin` is that host. */
export const photoUrl = (u, origin = '') => (/^\//.test(String(u || '')) ? `${String(origin).replace(/\/$/, '')}${u}` : u);
export const replyProblem = (text, photoCount = 0) => (String(text || '').trim() || photoCount > 0 ? '' : 'Write your reply or add a photo first.');

/** A live ticket event ({ kind, ticket, message? }) applied to the ticket on screen: the new message once, and the fresh status. */
export const applyLive = (cur, ev) => {
  if (!cur || !ev?.ticket || ev.ticket.id !== cur.id) return cur;
  const msgs = cur.messages || [];
  const messages = ev.message && !msgs.some(m => m.id === ev.message.id) ? [...msgs, ev.message] : msgs;
  const { preview, messageCount, ...fields } = ev.ticket;
  return { ...cur, ...fields, messages };
};

/** A suggested subject when the customer comes from a booking and picks a topic (they can change it). */
export const suggestSubject = (topic, serviceName) => {
  const what = serviceName ? ` for ${serviceName}` : '';
  switch (topic) {
    case 'refund': return `Refund${what}`;
    case 'payment': return `Payment problem${what}`;
    case 'worker': return `About the professional${what}`;
    case 'booking': return `Problem with my booking${what}`;
    default: return '';
  }
};
