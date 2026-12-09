import { useEffect, useRef, useState } from "react"
import { Loader2, MapPin } from "lucide-react"
import { getGoogleMapsApiKey } from "@food/utils/googleMapsApiKey"

/*
 * Pick where something is: search an address, click the map or drag the pin. Reports { latitude, longitude, formattedAddress, area, city, state, pincode }.
 * If Google Maps cannot load (no key, offline) the two number boxes still work, so the form is never stuck behind a map.
 */

const DEFAULT_CENTER = { lat: 22.7196, lng: 75.8577 } // Indore

function loadGoogleMaps() {
  if (window.google?.maps?.places?.Autocomplete) return Promise.resolve(true)
  if (window.__adminGoogleMapsLoading) return window.__adminGoogleMapsLoading
  window.__adminGoogleMapsLoading = (async () => {
    const apiKey = await getGoogleMapsApiKey()
    if (!apiKey) return false
    window.gm_authFailure = () => {}
    const existing = document.getElementById("admin-google-maps-script")
    if (existing) {
      await new Promise((resolve) => {
        if (window.google?.maps?.places?.Autocomplete) return resolve()
        existing.addEventListener("load", resolve, { once: true })
        existing.addEventListener("error", resolve, { once: true })
      })
    } else {
      await new Promise((resolve) => {
        const script = document.createElement("script")
        script.id = "admin-google-maps-script"
        script.src = `https://maps.googleapis.com/maps/api/js?key=${apiKey}&libraries=places&v=weekly`
        script.async = true
        script.defer = true
        script.onload = resolve
        script.onerror = resolve
        document.head.appendChild(script)
      })
    }
    return !!window.google?.maps?.places?.Autocomplete
  })()
  return window.__adminGoogleMapsLoading.then((ok) => {
    if (!ok) window.__adminGoogleMapsLoading = null // let a later mount try again
    return ok
  })
}

const pick = (comps, types) => comps.find((c) => types.some((t) => c.types?.includes(t)))?.long_name || ""
const fromGeocode = (result) => {
  const comps = Array.isArray(result?.address_components) ? result.address_components : []
  return {
    formattedAddress: result?.formatted_address || "",
    area: pick(comps, ["sublocality_level_1", "sublocality", "neighborhood"]) || pick(comps, ["locality"]),
    city: pick(comps, ["locality"]) || pick(comps, ["administrative_area_level_2"]),
    state: pick(comps, ["administrative_area_level_1"]),
    pincode: pick(comps, ["postal_code"]),
  }
}
const round = (n) => Number(Number(n).toFixed(6))

export default function PlacePicker({ latitude, longitude, onChange, disabled = false }) {
  const mapEl = useRef(null)
  const searchEl = useRef(null)
  const map = useRef(null)
  const marker = useRef(null)
  const geocoder = useRef(null)
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange
  const [status, setStatus] = useState("loading") // loading | ready | unavailable

  const place = (lat, lng, extra = {}) => onChangeRef.current?.({ latitude: round(lat), longitude: round(lng), ...extra })

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      const ok = await loadGoogleMaps()
      if (cancelled) return
      if (!ok || !mapEl.current) return setStatus("unavailable")
      const g = window.google.maps
      const has = Number.isFinite(Number(latitude)) && Number.isFinite(Number(longitude)) && latitude !== "" && longitude !== ""
      const center = has ? { lat: Number(latitude), lng: Number(longitude) } : DEFAULT_CENTER
      map.current = new g.Map(mapEl.current, { center, zoom: has ? 16 : 12, streetViewControl: false, mapTypeControl: false, fullscreenControl: false })
      marker.current = new g.Marker({ map: map.current, position: center, draggable: !disabled, visible: has })
      geocoder.current = new g.Geocoder()
      const moveTo = (lat, lng) => {
        marker.current.setPosition({ lat, lng })
        marker.current.setVisible(true)
        geocoder.current.geocode({ location: { lat, lng } }, (results, st) => {
          place(lat, lng, st === "OK" && results?.[0] ? fromGeocode(results[0]) : {})
        })
      }
      if (!disabled) {
        map.current.addListener("click", (e) => moveTo(e.latLng.lat(), e.latLng.lng()))
        marker.current.addListener("dragend", (e) => moveTo(e.latLng.lat(), e.latLng.lng()))
        if (searchEl.current) {
          const ac = new g.places.Autocomplete(searchEl.current, { fields: ["formatted_address", "address_components", "geometry"], componentRestrictions: { country: "in" } })
          ac.addListener("place_changed", () => {
            const p = ac.getPlace()
            const loc = p?.geometry?.location
            if (!loc) return
            map.current.setCenter(loc)
            map.current.setZoom(17)
            marker.current.setPosition(loc)
            marker.current.setVisible(true)
            place(loc.lat(), loc.lng(), fromGeocode(p))
          })
        }
      }
      setStatus("ready")
    })()
    return () => { cancelled = true }
    // The map is built once; later position changes arrive through the effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Typing numbers (or loading an outlet) moves the pin.
  useEffect(() => {
    if (status !== "ready" || !marker.current) return
    const lat = Number(latitude)
    const lng = Number(longitude)
    if (latitude === "" || longitude === "" || !Number.isFinite(lat) || !Number.isFinite(lng)) return
    marker.current.setPosition({ lat, lng })
    marker.current.setVisible(true)
    map.current?.panTo({ lat, lng })
  }, [latitude, longitude, status])

  return (
    <div className="space-y-3">
      {status !== "unavailable" && (
        <>
          <input
            ref={searchEl}
            type="text"
            disabled={disabled || status !== "ready"}
            placeholder={status === "ready" ? "Search an address or place" : "Loading map…"}
            className="w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:bg-slate-50"
          />
          <div className="relative h-64 overflow-hidden rounded-xl border border-slate-200 bg-slate-100">
            <div ref={mapEl} className="h-full w-full" />
            {status === "loading" && (
              <div className="absolute inset-0 flex items-center justify-center bg-slate-100/80 text-sm text-slate-500">
                <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Loading map…
              </div>
            )}
          </div>
          <p className="flex items-center gap-1 text-xs text-slate-500"><MapPin className="h-3 w-3" /> Click the map or drag the pin to set the exact spot.</p>
        </>
      )}
      {status === "unavailable" && (
        <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">The map could not load (check the Google Maps key under Integrations). Enter the latitude and longitude below instead.</p>
      )}
      <div className="grid grid-cols-2 gap-3">
        <label className="block text-xs font-medium text-slate-600">Latitude
          <input type="number" step="any" disabled={disabled} value={latitude ?? ""} onChange={(e) => onChangeRef.current?.({ latitude: e.target.value, longitude })}
            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
        </label>
        <label className="block text-xs font-medium text-slate-600">Longitude
          <input type="number" step="any" disabled={disabled} value={longitude ?? ""} onChange={(e) => onChangeRef.current?.({ latitude, longitude: e.target.value })}
            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
        </label>
      </div>
    </div>
  )
}
