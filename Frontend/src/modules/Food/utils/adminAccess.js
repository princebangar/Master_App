import { useEffect, useSyncExternalStore } from "react"
import { adminAccountsAPI } from "@food/api"

/**
 * What the signed-in admin may open, shared by every admin panel.
 *
 * The server is the gate (core/admin/adminAccessPolicy.js refuses anything not
 * granted). This decides what the panel SHOWS, so a sub-admin is not offered
 * sections that would only answer "no access". It is fetched fresh from
 * /platform/admins/me rather than read off the login response, so a change made
 * by a superadmin shows on the sub-admin's next page load, not their next login.
 */

const STORAGE_KEY = "admin_access"
const listeners = new Set()
let state = readStored()
let inflight = null

function readStored() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

function setState(next) {
  state = next
  try {
    if (next) localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
    else localStorage.removeItem(STORAGE_KEY)
  } catch {
    /* storage unavailable: the in-memory copy still works for this tab */
  }
  listeners.forEach((fn) => fn())
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Fetches the access record, retrying a few times: until it arrives the panels
 * show nothing (see hasAdminSession), so a busy server (429) or a blip must not
 * leave a sub-admin on an empty or, worse, unfiltered panel.
 */
export function refreshAdminAccess() {
  if (inflight) return inflight
  inflight = (async () => {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        const res = await adminAccountsAPI.me()
        const data = res?.data?.data || null
        if (data) setState(data)
        return data
      } catch (err) {
        const status = err?.response?.status
        if (status === 401 || status === 403) return state
        await wait(800 * 2 ** attempt)
      }
    }
    return state
  })().finally(() => {
    inflight = null
  })
  return inflight
}

export const clearAdminAccess = () => setState(null)

const subscribe = (fn) => {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

/** The signed-in admin's id, read from the admin token. */
function tokenAdminId() {
  try {
    const token = localStorage.getItem("admin_accessToken")
    if (!token) return null
    const payload = JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")))
    return String(payload.userId || payload.sub || payload.id || "") || null
  } catch {
    return null
  }
}

/** Is an admin signed in at all? (Then access unknown means "still loading", not "everything".) */
export const hasAdminSession = () => {
  try {
    return Boolean(localStorage.getItem("admin_accessToken"))
  } catch {
    return false
  }
}

// Signing out (or in as someone else) removes the stored copy; drop the
// in-memory one with it so the next admin never sees the last one's menu. A
// copy that belongs to a different account than the token is dropped too.
const snapshot = () => {
  try {
    if (state && !localStorage.getItem(STORAGE_KEY)) state = null
    const who = tokenAdminId()
    if (state && who && state.id && String(state.id) !== who) {
      state = null
      localStorage.removeItem(STORAGE_KEY)
    }
  } catch {
    /* keep the in-memory copy */
  }
  return state
}

/** The access record, refreshed once per mount of the panel. Null until known. */
export function useAdminAccess() {
  const access = useSyncExternalStore(subscribe, snapshot, snapshot)
  useEffect(() => {
    refreshAdminAccess()
  }, [])
  return access
}

/* ------------------------------------------------------------ permissions */

export const isRestricted = (access) =>
  access ? access.isSuperAdmin === false : hasAdminSession()

export function can(access, resource, action = "read") {
  if (!isRestricted(access)) return true
  if (!access) return false
  const perms = access.permissions || []
  // The server sends "*" for every super admin level; a Taxi super admin's "*" covers the Taxi resources only (a Food
  // page, or Admin Accounts, would otherwise show for them and answer 403).
  if (perms.includes("*")) return access.adminLevel === "taxi_superadmin" && resource ? String(resource).startsWith("taxi_") : true
  if (!resource) return true
  return perms.includes(`${resource}.write`) || (action === "read" && perms.includes(`${resource}.read`))
}

export function hasPanel(access, service) {
  if (!isRestricted(access)) return true
  if (!access) return false
  return (access.servicesAccess || []).includes(service)
}

/* ---------------------------------------------------------------- pages */

const PANEL_BASES = [
  { base: "/admin/quick-commerce", service: "quickCommerce" },
  { base: "/admin/food", service: "food" },
]

export const panelOfPath = (pathname = "") =>
  PANEL_BASES.find((p) => pathname === p.base || pathname.startsWith(`${p.base}/`)) || null

/*
 * Screen paths (after the panel base) to the permission they need. Ordered:
 * the first matching prefix wins, so specific entries sit above general ones.
 * Mirrors the server's API table closely enough that a screen shown here does
 * not immediately 403 on its own data.
 */
const PAGE_RULES = [
  ["/management/admins", "subadmins"],
  // Support & Feedback: each screen asks for the permission its own API needs.
  ["/support/reviews", "restaurants"],
  ["/support/emergency", "delivery"],
  ["/support/faqs", "cms"],
  ["/support", "support"],
  // Brand, payment keys and money rules: the owner's.
  ["/platform-settings", "__owner__"],
  ["/stock", "foods"],
  ["/point-of-sale", "pos"],
  ["/status-monitor", "dashboard"],
  ["/food-approval", "foods"],
  ["/store-99", "foods"],
  ["/combos", "foods"],
  ["/foods", "foods"],
  ["/item-brands", "foods"],
  ["/products", "foods"],
  ["/price-adjustment", "foods"],
  ["/addons", "foods"],
  ["/categories", "categories"],
  ["/zone-setup", "zones"],
  ["/restaurants/complaints", "support"],
  ["/restaurants", "restaurants"],
  ["/brands", "restaurants"],
  ["/outlets", "restaurants"],
  // Quick and Medical show the same seller pages under /stores.
  ["/stores/complaints", "support"],
  ["/stores", "restaurants"],
  ["/free-delivery", "restaurants"],
  ["/delivery-radius", "restaurants"],
  ["/verification", "restaurants"],
  ["/drug-licences", "restaurants"],
  ["/prescriptions", "orders"],
  ["/requests", "orders"],
  ["/orders", "orders"],
  ["/payment-monitor", "payments"],
  ["/payments", "orders"],
  ["/order-detect-delivery", "orders"],
  ["/order-refunds", "orders"],
  ["/coupons", "promotions"],
  ["/99-store", "promotions"],
  ["/cashback", "promotions"],
  ["/referral-settings", "referrals"],
  ["/customers", "customers"],
  ["/support-tickets", "support"],
  ["/delivery-support-tickets", "support"],
  ["/contact-messages", "support"],
  ["/safety-emergency-reports", "support"],
  ["/fee-settings", "fee_settings"],
  ["/packaging-charges", "fee_settings"],
  ["/delivery-withdrawal", "wallet"],
  ["/delivery-boy-wallet", "wallet"],
  ["/restaurant-withdraws", "wallet"],
  ["/delivery-cash-limit", "delivery"],
  ["/cash-limit-settlement", "delivery"],
  ["/delivery-emergency-help", "delivery"],
  ["/delivery-partners", "delivery"],
  ["/transaction-report", "reports"],
  ["/order-report", "reports"],
  ["/tax-report", "reports"],
  ["/restaurant-report", "reports"],
  ["/customer-report", "reports"],
  ["/reports", "reports"],
  ["/finance", "wallet"],
  ["/hero-banner-management", "cms"],
  ["/promotional-banner", "cms"],
  ["/banners", "cms"],
  ["/broadcast-notification", "cms"],
  ["/pages-social-media", "cms"],
  ["/cms/", "cms"],
  ["/dining", "dining"],
  ["/business-setup", "settings"],
  ["/map-settings", "settings"],
  ["/order-cancellation", "settings"],
]

export function resourceForPath(pathname = "") {
  // Admin accounts sit under Master but are open to anyone given "Admin accounts".
  if (pathname.startsWith("/admin/master/admins")) return "subadmins"
  // Help & Support inbox, safety reports and contact messages.
  // Each of these calls an API with its own permission, so the menu must ask for the same one.
  if (pathname.startsWith("/admin/master/support/reviews")) return "restaurants"
  if (pathname.startsWith("/admin/master/support/emergency")) return "delivery"
  if (pathname.startsWith("/admin/master/support/faqs")) return "cms"
  if (pathname.startsWith("/admin/master/support")) return "support"
  // Zone settings: a sub-admin sets these for their own zones only (the server
  // refuses anything wider -- core/admin/zoneAdminSettings.js).
  if (pathname.startsWith("/admin/master/delivery-earnings")) return "zone_earnings"
  // Master's rider and driver pages: the same permission as in the Food and Taxi panels.
  if (pathname.startsWith("/admin/master/delivery-partners")) return "delivery"
  if (pathname.startsWith("/admin/master/taxi-drivers")) return "delivery"
  if (pathname.startsWith("/admin/master/partner-documents")) return "delivery"
  if (pathname.startsWith("/admin/master")) return "__owner__"
  const panel = panelOfPath(pathname)
  if (!panel) return null
  const rest = pathname.slice(panel.base.length) || "/"
  if (rest === "/" || rest === "") return "dashboard"
  const hit = PAGE_RULES.find(([prefix]) => rest === prefix || rest.startsWith(`${prefix}/`) || rest.startsWith(prefix))
  return hit ? hit[1] : null
}

/*
 * Taxi screens to the taxi permission they need (the server's `taxi_*` resources, core/identity/permissions.js).
 * Ordered: the first matching prefix wins, so specific entries sit above general ones. A taxi super admin has "*".
 */
const TAXI_PAGE_RULES = [
  ["/taxi/admin/dashboard", "taxi_dashboard"],
  ["/taxi/admin/geo", "taxi_rides"],
  ["/taxi/admin/trips", "taxi_rides"],
  ["/taxi/admin/ongoing", "taxi_rides"],
  ["/taxi/admin/deliveries", "taxi_rides"],
  ["/taxi/admin/chat", "taxi_support"],
  ["/taxi/admin/earnings", "taxi_finance"],
  ["/taxi/admin/wallet", "taxi_finance"],
  ["/taxi/admin/finance", "taxi_finance"],
  ["/taxi/admin/drivers/wallet", "taxi_finance"],
  ["/taxi/admin/drivers/payment-methods", "taxi_finance"],
  ["/taxi/admin/drivers", "taxi_drivers"],
  ["/taxi/admin/owners", "taxi_fleet"],
  ["/taxi/admin/fleet", "taxi_fleet"],
  ["/taxi/admin/users", "taxi_users"],
  ["/taxi/admin/pricing", "taxi_pricing"],
  ["/taxi/admin/promotions/send-notification", "taxi_cms"],
  ["/taxi/admin/promotions", "taxi_promotions"],
  ["/taxi/admin/referrals", "taxi_promotions"],
  ["/taxi/admin/reports", "taxi_reports"],
  ["/taxi/admin/support", "taxi_support"],
  ["/taxi/admin/safety", "taxi_safety"],
  ["/taxi/admin/settings/cms", "taxi_cms"],
  ["/taxi/admin/settings/app/onboard", "taxi_cms"],
  ["/taxi/admin/settings/app/wallet", "taxi_finance"],
  ["/taxi/admin/settings/app/tip", "taxi_finance"],
  ["/taxi/admin/masters", "taxi_cms"],
  ["/taxi/admin/settings", "taxi_settings"],
]

/** Can this admin open the screen at `pathname`? */
export function canOpenPath(access, pathname) {
  if (!isRestricted(access)) return true
  // The Services admin is for superadmins only (its own isSuperAdmin guard).
  if (pathname.startsWith("/admin/sp")) return false
  if (pathname.startsWith("/taxi/admin")) {
    if (!hasPanel(access, "taxi")) return false
    const hit = TAXI_PAGE_RULES.find(([prefix]) => pathname === prefix || pathname.startsWith(`${prefix}/`))
    return can(access, hit ? hit[1] : "taxi_settings", "read")
  }
  const resource = resourceForPath(pathname)
  if (resource === "__owner__") return false
  const panel = panelOfPath(pathname)
  if (panel && !hasPanel(access, panel.service)) return false
  return can(access, resource, "read")
}

/** Drop every menu entry the admin cannot open; sections left empty go too. */
export function filterMenuForAccess(nodes = [], access) {
  if (!isRestricted(access)) return nodes
  return nodes
    .map((node) => {
      const children = node.items || node.subItems
      if (Array.isArray(children)) {
        const kept = filterMenuForAccess(children, access)
        if (!kept.length) return null
        return node.items ? { ...node, items: kept } : { ...node, subItems: kept }
      }
      if (node.path) return canOpenPath(access, node.path) ? node : null
      return node
    })
    .filter(Boolean)
}

/** The first screen a restricted admin can open in this menu, for redirects. */
export function firstOpenPath(nodes = [], access) {
  for (const node of filterMenuForAccess(nodes, access)) {
    if (node.path) return node.path
    const children = node.items || node.subItems || []
    const inner = firstOpenPath(children, access)
    if (inner) return inner
  }
  return null
}
