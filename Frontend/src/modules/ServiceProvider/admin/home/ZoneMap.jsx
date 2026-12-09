import { useEffect, useRef, useState } from "react"
import { Loader2 } from "lucide-react"
import { getGoogleMapsApiKey } from "@food/utils/googleMapsApiKey"

/*
 * A small click-to-draw polygon editor. Click the map to add a corner; drag a corner to move it. `points` is
 * [{ latitude, longitude }]; `onChange` gets the new list. If the map cannot load (no key in Integration settings),
 * the parent still shows the points as text the admin can edit.
 */
const DEFAULT_CENTER = { lat: 22.7196, lng: 75.8577 } // Indore

const loadMaps = async () => {
  if (window.google?.maps) return window.google
  const key = await getGoogleMapsApiKey()
  if (!key) return null
  const existing = Array.from(document.getElementsByTagName("script")).find((s) => s.src?.includes("maps.googleapis.com/maps/api/js"))
  if (!existing) {
    await new Promise((resolve) => {
      const s = document.createElement("script")
      s.id = "google-maps-sdk"
      s.src = `https://maps.googleapis.com/maps/api/js?key=${key}&libraries=places,geometry&v=weekly`
      s.async = true
      s.onload = () => resolve(true)
      s.onerror = () => resolve(false)
      document.head.appendChild(s)
    })
  }
  for (let i = 0; i < 50 && !window.google?.maps; i += 1) await new Promise((r) => setTimeout(r, 100))
  return window.google?.maps ? window.google : null
}

export default function ZoneMap({ points, onChange }) {
  const box = useRef(null)
  const mapRef = useRef(null)
  const polyRef = useRef(null)
  const markersRef = useRef([])
  const pointsRef = useRef(points)
  const onChangeRef = useRef(onChange)
  const [state, setState] = useState("loading") // loading | ready | unavailable
  pointsRef.current = points
  onChangeRef.current = onChange

  useEffect(() => {
    let dead = false
    let listener = null
    ;(async () => {
      const google = await loadMaps().catch(() => null)
      if (dead) return
      if (!google || !box.current) return setState("unavailable")
      const first = pointsRef.current?.[0]
      const map = new google.maps.Map(box.current, {
        center: first ? { lat: first.latitude, lng: first.longitude } : DEFAULT_CENTER,
        zoom: first ? 12 : 11, mapTypeControl: false, streetViewControl: false, fullscreenControl: false,
      })
      mapRef.current = map
      polyRef.current = new google.maps.Polygon({ map, paths: [], strokeColor: "#0f172a", fillColor: "#0f172a", fillOpacity: 0.15, strokeWeight: 2, clickable: false })
      listener = map.addListener("click", (e) => {
        onChangeRef.current([...(pointsRef.current || []), { latitude: Number(e.latLng.lat().toFixed(6)), longitude: Number(e.latLng.lng().toFixed(6)) }])
      })
      setState("ready")
    })()
    return () => { dead = true; listener?.remove?.() }
  }, [])

  // Redraw the polygon and the draggable corners whenever the points change.
  useEffect(() => {
    const google = window.google
    if (state !== "ready" || !google?.maps || !polyRef.current) return
    const path = (points || []).map((p) => ({ lat: p.latitude, lng: p.longitude }))
    polyRef.current.setPath(path)
    markersRef.current.forEach((m) => m.setMap(null))
    markersRef.current = path.map((pos, i) => {
      const m = new google.maps.Marker({ position: pos, map: mapRef.current, draggable: true, label: { text: String(i + 1), color: "#fff", fontSize: "11px" } })
      m.addListener("dragend", (e) => {
        const next = [...(pointsRef.current || [])]
        next[i] = { latitude: Number(e.latLng.lat().toFixed(6)), longitude: Number(e.latLng.lng().toFixed(6)) }
        onChangeRef.current(next)
      })
      return m
    })
    if (path.length >= 3 && !mapRef.current.__fitted) {
      const b = new google.maps.LatLngBounds()
      path.forEach((p) => b.extend(p))
      mapRef.current.fitBounds(b)
      mapRef.current.__fitted = true
    }
  }, [points, state])

  useEffect(() => () => { markersRef.current.forEach((m) => m.setMap(null)); markersRef.current = [] }, [])

  if (state === "unavailable") {
    return <div className="h-64 rounded-lg border border-dashed border-slate-300 bg-slate-50 flex items-center justify-center text-sm text-slate-500 text-center px-4">
      The map could not load (is the Google Maps key set in Integration settings?). You can still type the corners below.
    </div>
  }
  return (
    <div className="relative">
      <div ref={box} className="h-72 w-full rounded-lg border border-slate-200 bg-slate-100" />
      {state === "loading" ? <div className="absolute inset-0 flex items-center justify-center"><Loader2 className="h-6 w-6 animate-spin text-slate-400" /></div> : null}
    </div>
  )
}
