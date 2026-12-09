import { masterSidebarMenu } from "./masterSidebarMenu"

/*
 * Some Master entries are screens that live under a module's URL (Customers is /admin/food/customers, Google Maps Key is
 * /admin/food/map-settings, ...). The panel used to pick its menu from the URL alone, so opening one of them from Master
 * flipped the sidebar and header to Food and it looked like a redirect.
 *
 * Now the panel remembers where the admin came from: a Master-hosted screen opened from Master stays in Master; the same
 * screen opened from the Food menu stays in Food. Taxi screens (/taxi/admin/...) have their own layout and are left alone.
 */
const KEY = "aodo-admin-panel"

const hosted = []
const collect = (nodes) => {
  for (const node of nodes || []) {
    const p = node.path
    if (typeof p === "string" && !p.startsWith("/admin/master") && !p.startsWith("/taxi")) hosted.push(p.replace(/\/+$/, ""))
    collect(node.items)
    collect(node.subItems)
  }
}
collect(masterSidebarMenu)

const clean = (pathname) => String(pathname || "").replace(/\/+$/, "")

/** True for a screen that the Master menu links to but that lives under a module's URL. */
export const isMasterHosted = (pathname) => {
  const p = clean(pathname)
  return hosted.some((h) => p === h || p.startsWith(`${h}/`))
}

const read = () => {
  try {
    return sessionStorage.getItem(KEY)
  } catch {
    return null
  }
}

/** Whether the admin is in Master: on a /admin/master URL, or on a Master-hosted screen they opened from Master. */
export const inMasterContext = (pathname) => {
  const p = clean(pathname)
  if (p.startsWith("/admin/master")) return true
  return isMasterHosted(p) && read() === "master"
}

/** Call on every route change: remembers Master vs a module, so a shared screen keeps the panel it was opened from. */
export const rememberPanel = (pathname) => {
  const p = clean(pathname)
  let next = null
  if (p.startsWith("/admin/master")) next = "master"
  else if (!isMasterHosted(p)) next = "module"
  if (!next) return
  try {
    sessionStorage.setItem(KEY, next)
  } catch {
    /* private mode: fall back to the URL alone */
  }
}
