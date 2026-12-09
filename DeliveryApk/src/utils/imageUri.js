import { API_URL } from '../config';

/** The server hands back a stored path like /api/v1/files/...; the phone needs the full address. Accepts a string or { url }. */
export const imageUri = v => {
  const u = typeof v === 'string' ? v : v?.url || '';
  return u.startsWith('/') ? `${API_URL.replace(/\/api\/v1\/?$/, '')}${u}` : u;
};
