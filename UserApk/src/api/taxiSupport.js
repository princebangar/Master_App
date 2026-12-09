import { api, publicApi } from './client';

/**
 * Support for Rides, Parcels, Outstation and Rental (/taxi/support). These tickets are not the Food ones (those live in api/commerce.js):
 * the Taxi team answers them. The server makes one ticket from a double tap, so a retry is safe.
 */

/** The topics the admin offers a passenger ("Driver behaviour", "Payment", ...). [] when none are set: the customer then types a short title. */
export async function listTaxiTopics() {
  try {
    const d = await publicApi('/taxi/support/titles?userType=user');
    return (d?.results || []).filter(t => t.active !== false);
  } catch { return []; }
}

export const createTaxiTicket = ({ titleId, title, description, rideId }) => api('/taxi/support/tickets', {
  method: 'POST',
  body: { ...(titleId ? { titleId } : {}), ...(title ? { title } : {}), description, ...(rideId ? { rideId } : {}) },
});

export async function listMyTaxiTickets() {
  const d = await api('/taxi/support/tickets/my?limit=50');
  return d?.results || [];
}
export const getTaxiTicket = code => api(`/taxi/support/tickets/${encodeURIComponent(code)}`);
export const replyTaxiTicket = (code, message) => api(`/taxi/support/tickets/${encodeURIComponent(code)}/reply`, { method: 'POST', body: { message } });
