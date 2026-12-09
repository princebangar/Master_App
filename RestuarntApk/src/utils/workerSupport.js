/** Home-services worker support: small pure helpers for the support panel (tested alone). The server owns tickets and statuses. */

/** What a worker can raise a ticket about (the server's categories; "refund" is a customer topic). */
export const TOPICS = [
  { id: 'booking', label: 'A job' },
  { id: 'customer', label: 'The customer' },
  { id: 'payment', label: 'Payment or wallet' },
  { id: 'app', label: 'App problem' },
  { id: 'other', label: 'Something else' },
];
export const topicLabel = id => TOPICS.find(t => t.id === id)?.label || 'Something else';

/** tone: info | primary | muted (the panel maps them to theme colours) */
export const STATUS = {
  open: { label: 'Waiting for support', tone: 'info' },
  in_progress: { label: 'Support is on it', tone: 'primary' },
  closed: { label: 'Closed', tone: 'muted' },
};
export const statusOf = s => STATUS[s] || { label: String(s || 'Open'), tone: 'muted' };
export const canReply = t => !!t && t.status !== 'closed';
export const hasNewReply = t => !!t && t.status !== 'closed' && t.lastBy === 'admin';

/** The first thing wrong with a new ticket, or ''. Same limits as the server (subject 3-150, message 10-2000). */
export const ticketProblem = ({ topic, subject, message }) => {
  if (!TOPICS.some(t => t.id === topic)) return 'Choose what it is about.';
  if (String(subject || '').trim().length < 3) return 'Write a short subject (at least 3 letters).';
  if (String(message || '').trim().length < 10) return 'Tell us a little more (at least 10 letters).';
  return '';
};
export const MAX_PHOTOS = 3;

/** A live ticket event ({ kind, ticket, message? }) applied to the ticket on screen: the new message once, and the fresh status. */
export const applyLive = (cur, ev) => {
  if (!cur || !ev?.ticket || ev.ticket.id !== cur.id) return cur;
  const msgs = cur.messages || [];
  const messages = ev.message && !msgs.some(m => m.id === ev.message.id) ? [...msgs, ev.message] : msgs;
  const { preview, messageCount, ...fields } = ev.ticket;
  return { ...cur, ...fields, messages };
};
export const replyProblem = (text, photoCount = 0) => (String(text || '').trim() || photoCount > 0 ? '' : 'Write your reply or add a photo first.');

/** A saved photo address can be relative to the API host (/api/v1/files/public/...): `origin` is that host. */
export const photoUrl = (u, origin = '') => (/^\//.test(String(u || '')) ? `${String(origin).replace(/\/$/, '')}${u}` : u);

/** A suggested subject when the worker comes from a job and picks a topic (they can change it). */
export const suggestSubject = (topic, serviceName, number) => {
  const what = [serviceName, number].filter(Boolean).join(' ');
  const about = what ? ` (${what})` : '';
  switch (topic) {
    case 'booking': return `Problem with a job${about}`;
    case 'customer': return `About the customer${about}`;
    case 'payment': return `Payment for a job${about}`;
    default: return '';
  }
};

export const when = d => {
  const t = d ? new Date(d) : null;
  return t && !isNaN(t) ? t.toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }) : '';
};
