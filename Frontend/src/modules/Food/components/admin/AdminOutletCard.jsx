import { useEffect, useMemo, useRef, useState } from "react"
import { Loader2, Upload, X } from "lucide-react"
import { toast } from "sonner"
import { adminAPI, uploadAPI } from "@food/api"
import { useZoneForLocation } from "@food/hooks/useZoneForLocation"
import { Input } from "@food/components/ui/input"
import { Label } from "@food/components/ui/label"
import { Button } from "@food/components/ui/button"
import { IMAGE_SIZES } from "@food/constants/imageSizes"

/**
 * The outlet of a restaurant: where it cooks and how it serves. The same record the owner edits in the partner app.
 * The restaurant (identity, owner, papers, bank) is edited elsewhere on this page.
 */
const DAYS = [["Mon", "Monday"], ["Tue", "Tuesday"], ["Wed", "Wednesday"], ["Thu", "Thursday"], ["Fri", "Friday"], ["Sat", "Saturday"], ["Sun", "Sunday"]]
const CUISINES = ["North Indian", "South Indian", "Chinese", "Fast Food", "Pizza", "Biryani", "Desserts", "Beverages", "Street Food", "Healthy", "Bakery", "Cafe"]
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/
const MOBILE = /^[6-9]\d{9}$/
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

const s = (v) => (v === null || v === undefined ? "" : String(v))
const digits = (v, max) => String(v || "").replace(/\D/g, "").slice(0, max)
const maskTime = (v) => {
  const d = digits(v, 4)
  return d.length <= 2 ? d : `${d.slice(0, 2)}:${d.slice(2)}`
}
const srcOf = (v) => (typeof v === "string" ? v : v instanceof File ? URL.createObjectURL(v) : v?.url || "")

const fromOutlet = (o) => ({
  name: o?.name || "", logo: o?.logo || "", images: o?.images || [], description: o?.description || "",
  addressLine1: o?.addressLine1 || "", area: o?.area || "", city: o?.city || "", state: o?.state || "", pincode: o?.pincode || "",
  latitude: o?.latitude ?? "", longitude: o?.longitude ?? "",
  openingTime: o?.openingTime || "", closingTime: o?.closingTime || "", openDays: o?.openDays || [],
  isVeg: typeof o?.isVeg === "boolean" ? o.isVeg : null, cuisines: o?.cuisines || [], menuImages: o?.menuImages || [],
  estimatedDeliveryTimeMinutes: s(o?.estimatedDeliveryTimeMinutes), preparationTimeMinutes: s(o?.preparationTimeMinutes), deliveryRadiusKm: s(o?.deliveryRadiusKm),
  delivery: o?.fulfilment ? o.fulfilment.delivery !== false : true, pickup: o?.fulfilment ? o.fulfilment.pickup === true : false,
  contactNumber: o?.contactNumber || "", email: o?.email || "",
})

function check(f) {
  const e = []
  if (f.name.trim().length < 2) e.push("Outlet name is required")
  if (f.openingTime && !HHMM.test(f.openingTime)) e.push("Opening time must be like 09:30")
  if (f.closingTime && !HHMM.test(f.closingTime)) e.push("Closing time must be like 23:00")
  if (HHMM.test(f.openingTime) && f.openingTime === f.closingTime) e.push("Closing time cannot be the same as opening time")
  if (f.contactNumber && !MOBILE.test(f.contactNumber)) e.push("Outlet contact number must be a valid 10-digit number")
  if (f.email.trim() && !EMAIL.test(f.email.trim())) e.push("Outlet email looks wrong")
  const range = (k, lo, hi, label) => { if (f[k] !== "" && !(Number(f[k]) >= lo && Number(f[k]) <= hi)) e.push(`${label} must be between ${lo} and ${hi}`) }
  range("estimatedDeliveryTimeMinutes", 5, 240, "Delivery time")
  range("preparationTimeMinutes", 1, 180, "Preparation time")
  if (f.deliveryRadiusKm !== "" && !(Number(f.deliveryRadiusKm) > 0)) e.push("Delivery radius must be a number of km")
  if ((f.latitude === "") !== (f.longitude === "")) e.push("Enter both latitude and longitude")
  if (f.latitude !== "" && !(Math.abs(Number(f.latitude)) <= 90 && Math.abs(Number(f.longitude)) <= 180)) e.push("Latitude / longitude are not valid")
  if (!f.delivery && !f.pickup) e.push("Choose delivery, pickup or both")
  return e
}

function Photos({ label, items, max, onChange, hint }) {
  const ref = useRef(null)
  return (
    <div>
      <Label>{label}</Label>
      <div className="mt-2 flex flex-wrap gap-3">
        {items.map((it, i) => (
          <div key={`${i}-${typeof it === "string" ? it : it.name}`} className="relative">
            <img src={srcOf(it)} alt="" className="h-20 w-20 rounded-lg object-cover border border-slate-200" />
            <button
              type="button"
              onClick={() => onChange(items.filter((_, idx) => idx !== i))}
              className="absolute -top-2 -right-2 flex h-5 w-5 items-center justify-center rounded-full bg-rose-600 text-white"
              aria-label="Remove photo"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        ))}
        {items.length < max && (
          <button
            type="button"
            onClick={() => ref.current?.click()}
            className="flex h-20 w-20 items-center justify-center rounded-lg border border-dashed border-slate-300 bg-slate-50 text-slate-400 hover:border-indigo-400"
          >
            <Upload className="h-5 w-5" />
          </button>
        )}
      </div>
      <p className="mt-1 text-xs text-slate-500">{hint || `Up to ${max} photos`}</p>
      <input
        ref={ref}
        type="file"
        accept="image/*"
        multiple={max > 1}
        className="hidden"
        onChange={(e) => {
          const picked = Array.from(e.target.files || [])
          if (picked.length) onChange([...items, ...picked].slice(0, max))
          e.target.value = ""
        }}
      />
    </div>
  )
}

export default function AdminOutletCard({ restaurantId, onSaved }) {
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")
  const [f, setF] = useState(() => fromOutlet(null))
  const [meta, setMeta] = useState({ saved: false, complete: false, missing: [], zoneName: "" })

  const load = async () => {
    setLoading(true)
    setError("")
    try {
      const res = await adminAPI.getRestaurantOutlet(restaurantId)
      const d = res?.data?.data || {}
      setF(fromOutlet(d.outlet))
      setMeta({ saved: !!d.saved, complete: !!d.complete, missing: d.missing || [], zoneName: d.outlet?.zoneName || "" })
    } catch (e) {
      setError(e?.response?.data?.message || "Could not load the outlet")
    } finally {
      setLoading(false)
    }
  }
  useEffect(() => { if (restaurantId) load() /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [restaurantId])

  const set = (k, v) => setF((p) => ({ ...p, [k]: v }))
  const toggle = (k, v) => set(k, f[k].includes(v) ? f[k].filter((x) => x !== v) : [...f[k], v])
  const zoneCheck = useZoneForLocation(f.latitude, f.longitude)
  const zoneLabel = useMemo(() => {
    if (zoneCheck.status === "found") return `Zone: ${zoneCheck.zone?.name || zoneCheck.zone?.zoneName || "found"} (from the pin)`
    if (zoneCheck.status === "none") return "This pin is outside every service zone: it cannot be saved"
    if (zoneCheck.status === "checking") return "Checking the zone…"
    return meta.zoneName ? `Zone: ${meta.zoneName}` : "Zone is set automatically from the pin"
  }, [zoneCheck, meta.zoneName])

  const upload = async (file, folder) => {
    const res = await uploadAPI.uploadMedia(file, { folder })
    const d = res?.data?.data || res?.data
    return d.url
  }
  const resolve = async (items, folder) => Promise.all(items.map((it) => (it instanceof File ? upload(it, folder) : srcOf(it))))

  const save = async () => {
    const errors = check(f)
    if (errors.length) {
      errors.forEach((m) => toast.error(m))
      return
    }
    setSaving(true)
    try {
      const [logo] = f.logo ? await resolve([f.logo], "restaurant/outlet") : [""]
      const [images, menuImages] = await Promise.all([resolve(f.images, "restaurant/outlet"), resolve(f.menuImages, "restaurant/menu")])
      const t = (v) => String(v || "").trim()
      const body = {
        name: t(f.name), description: t(f.description), logo, images, menuImages,
        addressLine1: t(f.addressLine1), area: t(f.area), city: t(f.city), state: t(f.state), pincode: t(f.pincode),
        ...(f.latitude !== "" ? { latitude: Number(f.latitude), longitude: Number(f.longitude) } : {}),
        ...(f.openingTime ? { openingTime: f.openingTime } : {}), ...(f.closingTime ? { closingTime: f.closingTime } : {}),
        ...(f.openDays.length ? { openDays: f.openDays } : {}),
        ...(f.isVeg !== null ? { isVeg: f.isVeg } : {}), ...(f.cuisines.length ? { cuisines: f.cuisines } : {}),
        ...(f.estimatedDeliveryTimeMinutes !== "" ? { estimatedDeliveryTimeMinutes: Number(f.estimatedDeliveryTimeMinutes) } : {}),
        ...(f.preparationTimeMinutes !== "" ? { preparationTimeMinutes: Number(f.preparationTimeMinutes) } : {}),
        ...(f.deliveryRadiusKm !== "" ? { deliveryRadiusKm: Number(f.deliveryRadiusKm) } : {}),
        ...(f.contactNumber ? { contactNumber: f.contactNumber } : {}), email: t(f.email),
        fulfilment: { delivery: f.delivery, pickup: f.pickup },
      }
      const res = await adminAPI.saveRestaurantOutlet(restaurantId, body)
      const d = res?.data?.data || {}
      setF(fromOutlet(d.outlet))
      setMeta({ saved: true, complete: !!d.complete, missing: d.missing || [], zoneName: d.outlet?.zoneName || "" })
      toast.success(d.complete ? "Outlet saved. It is ready for customers." : `Outlet saved. Still needed: ${(d.missing || []).slice(0, 3).join(", ")}`)
      onSaved?.(d)
    } catch (e) {
      toast.error(e?.response?.data?.message || e?.message || "Could not save the outlet")
    } finally {
      setSaving(false)
    }
  }

  const chip = (on) => `px-3 py-1.5 text-xs rounded-full border ${on ? "bg-slate-900 text-white border-slate-900" : "bg-white text-slate-700 border-slate-300"}`
  const extraCuisines = f.cuisines.filter((c) => !CUISINES.includes(c))

  return (
    <section className="bg-white rounded-xl border border-slate-200 p-6" id="outlet">
      <div className="flex items-center justify-between gap-3 mb-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">Outlet details</h2>
          <p className="text-xs text-slate-500 mt-1">Where this restaurant cooks and how it serves customers.</p>
        </div>
        <Button onClick={save} disabled={saving || loading}>
          {saving ? <span className="inline-flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" />Saving...</span> : "Save Outlet"}
        </Button>
      </div>

      {loading ? (
        <div className="flex items-center gap-2 py-6 text-sm text-slate-500"><Loader2 className="w-4 h-4 animate-spin" /> Loading outlet</div>
      ) : error ? (
        <div className="py-4 text-sm text-rose-600">{error} <button onClick={load} className="underline ml-2">Try again</button></div>
      ) : (
        <div className="space-y-6">
          {!meta.complete && (
            <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-800">
              Customers cannot order from this restaurant until the outlet has: {meta.missing.join(", ")}.
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="md:col-span-2">
              <Label>Outlet Name</Label>
              <Input value={f.name} onChange={(e) => set("name", e.target.value)} placeholder="e.g. Sharma Restaurant, Vijay Nagar" />
            </div>
            <div className="md:col-span-2">
              <Photos label="Outlet Logo" items={f.logo ? [f.logo] : []} max={1} onChange={(v) => set("logo", v[0] || "")} hint={IMAGE_SIZES.restaurantLogo} />
            </div>
            <div className="md:col-span-2">
              <Photos label="Outlet Images" items={f.images} max={10} onChange={(v) => set("images", v)} hint={`Up to 10 photos. ${IMAGE_SIZES.restaurantCover}`} />
            </div>
            <div className="md:col-span-2">
              <Label>Outlet Description</Label>
              <textarea value={f.description} onChange={(e) => set("description", e.target.value.slice(0, 500))} rows={3} className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm" />
            </div>
          </div>

          <div>
            <h3 className="text-sm font-semibold text-slate-800 mb-3">Location &amp; address</h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="md:col-span-2">
                <Label>Address</Label>
                <Input value={f.addressLine1} onChange={(e) => set("addressLine1", e.target.value)} placeholder="Shop no., building, street" />
              </div>
              <div><Label>Area</Label><Input value={f.area} onChange={(e) => set("area", e.target.value)} /></div>
              <div><Label>City</Label><Input value={f.city} onChange={(e) => set("city", e.target.value)} /></div>
              <div><Label>State</Label><Input value={f.state} onChange={(e) => set("state", e.target.value)} /></div>
              <div><Label>Pincode</Label><Input value={f.pincode} inputMode="numeric" maxLength={6} onChange={(e) => set("pincode", digits(e.target.value, 6))} /></div>
              <div><Label>Latitude</Label><Input value={f.latitude} onChange={(e) => set("latitude", e.target.value.replace(/[^0-9.\-]/g, ""))} placeholder="22.7196" /></div>
              <div><Label>Longitude</Label><Input value={f.longitude} onChange={(e) => set("longitude", e.target.value.replace(/[^0-9.\-]/g, ""))} placeholder="75.8577" /></div>
              <p className={`md:col-span-2 text-xs ${zoneCheck.status === "none" ? "text-rose-600" : zoneCheck.status === "found" || meta.zoneName ? "text-emerald-700" : "text-slate-500"}`}>{zoneLabel}</p>
            </div>
          </div>

          <div>
            <h3 className="text-sm font-semibold text-slate-800 mb-3">Timings</h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div><Label>Opening Time (24h)</Label><Input value={f.openingTime} maxLength={5} placeholder="09:00" onChange={(e) => set("openingTime", maskTime(e.target.value))} /></div>
              <div><Label>Closing Time (24h)</Label><Input value={f.closingTime} maxLength={5} placeholder="23:00" onChange={(e) => set("closingTime", maskTime(e.target.value))} /></div>
            </div>
            <Label className="mt-4 block">Open Days</Label>
            <div className="mt-2 flex flex-wrap gap-2">
              {DAYS.map(([short, full]) => <button key={full} type="button" onClick={() => toggle("openDays", full)} className={chip(f.openDays.includes(full))}>{short}</button>)}
              <button type="button" onClick={() => set("openDays", f.openDays.length === 7 ? [] : DAYS.map((d) => d[1]))} className={chip(f.openDays.length === 7)}>All days</button>
            </div>
          </div>

          <div>
            <h3 className="text-sm font-semibold text-slate-800 mb-3">Food</h3>
            <Label>Food Type</Label>
            <div className="mt-2 flex gap-2">
              <button type="button" onClick={() => set("isVeg", true)} className={chip(f.isVeg === true)}>Pure veg</button>
              <button type="button" onClick={() => set("isVeg", false)} className={chip(f.isVeg === false)}>Veg &amp; non-veg</button>
            </div>
            <Label className="mt-4 block">Cuisine Type</Label>
            <div className="mt-2 flex flex-wrap gap-2">
              {[...CUISINES, ...extraCuisines].map((c) => <button key={c} type="button" onClick={() => toggle("cuisines", c)} className={chip(f.cuisines.includes(c))}>{c}</button>)}
            </div>
            <div className="mt-4"><Photos label="Menu Images" items={f.menuImages} max={10} onChange={(v) => set("menuImages", v)} /></div>
          </div>

          <div>
            <h3 className="text-sm font-semibold text-slate-800 mb-3">Delivery</h3>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div><Label>Delivery Time (min)</Label><Input value={f.estimatedDeliveryTimeMinutes} inputMode="numeric" onChange={(e) => set("estimatedDeliveryTimeMinutes", digits(e.target.value, 3))} placeholder="35" /></div>
              <div><Label>Preparation Time (min)</Label><Input value={f.preparationTimeMinutes} inputMode="numeric" onChange={(e) => set("preparationTimeMinutes", digits(e.target.value, 3))} placeholder="20" /></div>
              <div><Label>Delivery Radius (km)</Label><Input value={f.deliveryRadiusKm} inputMode="decimal" onChange={(e) => set("deliveryRadiusKm", e.target.value.replace(/[^0-9.]/g, "").slice(0, 5))} placeholder="6" /></div>
            </div>
            <Label className="mt-4 block">Order Types</Label>
            <div className="mt-2 flex gap-2">
              <button type="button" onClick={() => set("delivery", !f.delivery)} className={chip(f.delivery)}>Delivery</button>
              <button type="button" onClick={() => set("pickup", !f.pickup)} className={chip(f.pickup)}>Pickup</button>
            </div>
            {f.pickup && <p className="mt-1 text-xs text-slate-500">Pickup is saved for this outlet. Customers can place delivery orders for now.</p>}
          </div>

          <div>
            <h3 className="text-sm font-semibold text-slate-800 mb-3">Contact</h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div><Label>Outlet Contact Number</Label><Input value={f.contactNumber} inputMode="numeric" maxLength={10} onChange={(e) => set("contactNumber", digits(e.target.value, 10))} /></div>
              <div><Label>Outlet Email</Label><Input value={f.email} onChange={(e) => set("email", e.target.value)} placeholder="outlet@example.com" /></div>
            </div>
          </div>
        </div>
      )}
    </section>
  )
}
