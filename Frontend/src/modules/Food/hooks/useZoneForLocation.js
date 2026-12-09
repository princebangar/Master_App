import { useEffect, useState } from "react"
import { adminAPI } from "@food/api"

/**
 * Which zone covers this position? A restaurant is served from inside its zone, so the forms do not offer every
 * zone: they find the one that covers the chosen location.
 *
 * status: "idle" (no position yet), "checking", "found" (zone), "none" (no zone covers it), or "unknown"
 * (the lookup could not be made, e.g. this admin has no zones permission: the form then falls back to the full list).
 */
export function useZoneForLocation(latitude, longitude) {
  const [state, setState] = useState({ status: "idle", zone: null })

  useEffect(() => {
    const lat = Number(latitude)
    const lng = Number(longitude)
    if (latitude === "" || longitude === "" || latitude == null || longitude == null || !Number.isFinite(lat) || !Number.isFinite(lng)) {
      setState({ status: "idle", zone: null })
      return undefined
    }
    let cancelled = false
    setState((prev) => ({ status: "checking", zone: prev.zone }))
    const timer = setTimeout(async () => {
      try {
        const res = await adminAPI.detectZone(lat, lng)
        const zone = res?.data?.data?.zone || null
        if (!cancelled) setState({ status: zone ? "found" : "none", zone })
      } catch {
        if (!cancelled) setState({ status: "unknown", zone: null })
      }
    }, 250)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [latitude, longitude])

  return state
}

export const zoneIdOf = (zone) => String(zone?._id || zone?.id || "")

/** The zones a form should offer for this position. */
export function zoneOptionsFor(check, zones = []) {
  if (check.status === "found") {
    const id = zoneIdOf(check.zone)
    const hit = zones.filter((z) => zoneIdOf(z) === id)
    return hit.length ? hit : [check.zone]
  }
  if (check.status === "none") return []
  return zones
}
