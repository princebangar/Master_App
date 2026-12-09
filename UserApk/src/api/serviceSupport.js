import { api, newIdempotencyKey } from './client';

/**
 * Support for home services (/services/support). These tickets are not the Food ones (api/commerce.js) nor the Rides ones
 * (api/taxiSupport.js): the home-services team answers them. A ticket may point at one of the customer's own bookings.
 * The server makes one ticket from a double tap; `key` makes a retry of the same tap the same request.
 *
 * A ticket: { id, number, category, subject, status: open|in_progress|closed, bookingId, bookingNumber, lastBy, lastAt, createdAt,
 *             messages: [{ id, by: customer|admin, name, text, attachments: [url], at }] (one ticket) | preview, messageCount (the list) }
 */
export async function createServiceTicket({ category, subject, message, bookingId, attachments = [] }, key = newIdempotencyKey()) {
  const d = await api('/services/support/tickets', {
    method: 'POST',
    headers: { 'Idempotency-Key': key },
    body: { category, subject, message, attachments, ...(bookingId ? { bookingId } : {}) },
  });
  return d?.ticket;
}
export async function listMyServiceTickets() {
  const d = await api('/services/support/tickets');
  return d?.tickets || [];
}
export const getServiceTicket = async id => (await api(`/services/support/tickets/${encodeURIComponent(id)}`))?.ticket;
/** `attachments` are photo addresses from uploadSupportPhoto (up to MAX_PHOTOS); a reply may be only photos. */
export const replyServiceTicket = async (id, text, attachments = []) =>
  (await api(`/services/support/tickets/${encodeURIComponent(id)}/reply`, { method: 'POST', body: { text, attachments } }))?.ticket;

/** `file` is { uri, type, fileName } from the picker. Returns the saved photo address. */
export async function uploadSupportPhoto(file) {
  const form = new FormData();
  form.append('file', { uri: file.uri, type: file.type || 'image/jpeg', name: file.fileName || 'support.jpg' });
  form.append('folder', 'support');
  const d = await api('/uploads/image', { method: 'POST', body: form });
  return d.url;
}
