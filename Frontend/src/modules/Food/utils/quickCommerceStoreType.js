/**
 * Quick-commerce store types. The server is the authority (it revalidates every write); this list only fills the Add Store form.
 *
 * The food admin and the quick-commerce admin are the same screens on two routes,
 * so anything store-type related has to render only under /admin/quick-commerce.
 */

export const STORE_TYPES = [
  { value: 'grocery', label: 'Grocery' },
  { value: 'kirana', label: 'Kirana' },
  { value: 'supermarket', label: 'Supermarket' },
  { value: 'pet', label: 'Pet Supplies' },
  { value: 'electronics', label: 'Electronics' },
  { value: 'stationery', label: 'Stationery' },
  { value: 'general', label: 'General Store' },
]

export const DEFAULT_STORE_TYPE = 'grocery'

export const storeTypeLabel = (value) =>
  STORE_TYPES.find((t) => t.value === value)?.label || value || ''

/** True while the admin is in the quick-commerce vertical (the same signal the axios layer uses to point the screens at /v1/qc). */
export const isQuickCommerceAdminPath = (pathname) =>
  String(pathname || (typeof window !== 'undefined' ? window.location.pathname : ''))
    .startsWith('/admin/quick-commerce')
