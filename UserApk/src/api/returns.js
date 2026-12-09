import { api } from './client';

/** Returns of a delivered grocery order: what can go back, asking for it, and following it. */
const BASE = '/qc/orders';

export const getReturnOptions = orderId => api(`${BASE}/${orderId}/return-options`);

/** `file` is { uri, type, fileName } from the picker. Returns the saved photo address. */
export async function uploadReturnPhoto(orderId, file) {
  const form = new FormData();
  form.append('file', { uri: file.uri, type: file.type || 'image/jpeg', name: file.fileName || 'return.jpg' });
  const d = await api(`${BASE}/${orderId}/return-photos`, { method: 'POST', body: form });
  return d.url;
}

/** `items` is [{ lineIndex, quantity }]. */
export const requestReturn = (orderId, { items, reason, photos }) =>
  api(`${BASE}/${orderId}/returns`, { method: 'POST', body: { items, reason, photos } });

export const cancelReturn = returnId => api(`${BASE}/returns/${returnId}/cancel`, { method: 'PATCH' });
