const DEFAULT_BACKEND_ORIGIN = 'https://k9rides.onrender.com';

const trimTrailingSlash = (value = '') => value.replace(/\/+$/, '');

const rawApiBase = (import.meta.env.VITE_API_BASE_URL || `${DEFAULT_BACKEND_ORIGIN}/api/v1`).replace(/\/+$/, '');
export const API_BASE_URL = rawApiBase.endsWith('/taxi') ? rawApiBase : `${rawApiBase}/taxi`;

export const BACKEND_ORIGIN = trimTrailingSlash(
  import.meta.env.VITE_BACKEND_ORIGIN ||
    import.meta.env.VITE_SOCKET_URL ||
    import.meta.env.VITE_ASSET_BASE_URL ||
    API_BASE_URL.replace(/\/api(?:\/v1)?(?:\/taxi)?$/, ''),
);

export const BACKEND_LABEL = BACKEND_ORIGIN || DEFAULT_BACKEND_ORIGIN;

// A few admin pages call the API with a raw fetch (not the axios client) and build their URL from this global. Nothing else sets
// it (only the old backend shim did, and it is no longer installed), so those URLs read `undefined/api/v1/taxi/...` and every call failed.
if (typeof globalThis !== 'undefined' && globalThis.__LEGACY_BACKEND_ORIGIN__ === undefined) {
  globalThis.__LEGACY_BACKEND_ORIGIN__ = BACKEND_ORIGIN;
}
