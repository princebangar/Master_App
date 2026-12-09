import { useEffect, useSyncExternalStore } from "react"
import apiClient from "@/services/api/axios"

/**
 * Feature flags: which whole modules this deployment offers, set in the developer panel
 * (/developer/feature-flags) and served to everyone by GET /v1/app-config (`features`).
 *
 *   { food, taxi, qc, services }   all true until switched off
 *
 * A module that is off is gone from the whole platform: its API answers 404, and the panel and the
 * site hide every way in. Read at RUN time, so no rebuild is needed.
 *
 * The last known flags are kept in localStorage so a reload does not flash a hidden module; they are
 * fetched fresh once per page load. Fails open: if the server cannot be reached, the stored (or all-on)
 * flags stay, and the server still refuses a switched-off module.
 */

const STORAGE_KEY = "feature_flags"
const ALL_ON = Object.freeze({ food: true, taxi: true, qc: true, services: true })
const KEYS = Object.keys(ALL_ON)

const shape = (f) => Object.fromEntries(KEYS.map((k) => [k, f?.[k] !== false]))

const listeners = new Set()
let state = readStored()
let loaded = false
let inflight = null

function readStored() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    return raw ? shape(JSON.parse(raw)) : ALL_ON
  } catch {
    return ALL_ON
  }
}

/** Replace the flags everywhere in this tab (the developer panel calls it after a save). */
export function setFeatureFlagsLocal(next) {
  state = shape(next)
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
  } catch {
    /* storage unavailable: the in-memory copy still works for this tab */
  }
  listeners.forEach((fn) => fn())
}

/** Fetch the flags from /app-config (public, no sign-in needed). */
export function refreshFeatureFlags() {
  if (inflight) return inflight
  inflight = apiClient
    .get("/app-config")
    .then((res) => {
      const features = res?.data?.data?.features
      if (features) setFeatureFlagsLocal(features)
      return state
    })
    .catch(() => state)
    .finally(() => {
      loaded = true
      inflight = null
    })
  return inflight
}

const subscribe = (fn) => {
  listeners.add(fn)
  return () => listeners.delete(fn)
}
const snapshot = () => state

/** The flags as last known, for code outside a component. */
export const getFeatureFlags = snapshot

/** The current flags; fetched once per page load by the first component that asks. */
export function useFeatureFlags() {
  const flags = useSyncExternalStore(subscribe, snapshot, snapshot)
  useEffect(() => {
    if (!loaded) refreshFeatureFlags()
  }, [])
  return flags
}

/**
 * Is the module behind a service / option key on (runtime flag only)? For lists and choices that name a
 * module: rides, parcel and the other taxi kinds follow Taxi; Medical and Dailyneeds follow Quick
 * Commerce; an unknown key stays shown.
 */
const MODULE_OF = {
  food: "food",
  taxi: "taxi", rides: "taxi", ride: "taxi", parcel: "taxi", biketaxi: "taxi", outstation: "taxi", rental: "taxi", cab: "taxi", car: "taxi",
  porter: "taxi",
  qc: "qc", quick: "qc", quickcommerce: "qc", quick_commerce: "qc", medical: "qc", dailyneeds: "qc",
  services: "services", serviceprovider: "services", service_provider: "services", sp: "services",
}
export const moduleOn = (flags, key) => {
  const module = MODULE_OF[String(key || "").replace(/^app:/, "").toLowerCase()]
  return module ? flags?.[module] !== false : true
}

/**
 * Is an admin panel on?
 *   module: food | taxi | quickCommerce | serviceProvider
 */
export const adminModuleOn = (flags, module) => {
  switch (module) {
    case "food": return flags.food !== false
    case "taxi": return flags.taxi !== false
    case "quickCommerce": return flags.qc !== false
    case "serviceProvider": return flags.services !== false
    default: return true
  }
}
