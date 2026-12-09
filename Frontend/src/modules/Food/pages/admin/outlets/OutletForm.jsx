import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Link, useNavigate, useParams } from "react-router-dom"
import { ArrowLeft, Loader2, Plus, RefreshCw, Upload, X } from "lucide-react"
import { toast } from "sonner"
import { adminAPI, uploadAPI } from "@food/api"
import { useZoneForLocation, zoneOptionsFor, zoneIdOf } from "@food/hooks/useZoneForLocation"
import PlacePicker from "@food/components/admin/PlacePicker"
import { IMAGE_SIZES } from "@food/constants/imageSizes"

/*
 * The outlet form, for adding and editing. Same fields as the restaurant app's form (the backend validates both the same way).
 * "Restaurant" is the brand the outlet sits under. Active/Inactive is the admin's switch; Online/Offline is the owner's, shown on edit.
 */

const LIST = "/admin/food/outlets"
const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]
const MAX_IMAGES = 10
const PHONE = /^\+?\d{10,14}$/
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

const EMPTY = {
  brandId: "", outletName: "", latitude: "", longitude: "", formattedAddress: "", zoneId: "",
  addressLine1: "", city: "", state: "", area: "", pincode: "",
  ownerName: "", ownerEmail: "", ownerPhone: "", contactNumber: "",
  isVeg: false, openingTime: "09:00", closingTime: "22:00", openDays: [...DAYS],
  deliveryRadiusKm: "", estimatedDeliveryTimeMinutes: "", isActive: true, isAcceptingOrders: true,
}

const apiMessage = (err, fallback) => err?.response?.data?.message || err?.message || fallback

/** Check the form the way the backend does; the first message per field. */
function validate(f, { editing }) {
  const e = {}
  if (!editing && !f.brandId) e.brandId = "Choose the restaurant"
  if (f.outletName.trim().length < 2) e.outletName = "Enter the outlet name (at least 2 characters)"
  const lat = Number(f.latitude)
  const lng = Number(f.longitude)
  if (f.latitude === "" || f.longitude === "" || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) e.location = "Set the location on the map"
  if (!f.zoneId) e.zoneId = "Choose a zone"
  if (f.addressLine1.trim().length < 3) e.addressLine1 = "Enter the address"
  if (f.city.trim().length < 2) e.city = "Enter the city"
  if (f.pincode && !/^\d{4,10}$/.test(f.pincode)) e.pincode = "Pincode is 4 to 10 digits"
  if (f.ownerName.trim().length < 2) e.ownerName = "Enter the owner name"
  if (f.ownerEmail && !EMAIL.test(f.ownerEmail.trim())) e.ownerEmail = "Enter a valid email"
  if (!PHONE.test(f.ownerPhone.trim())) e.ownerPhone = "Enter a valid phone number (10 to 14 digits)"
  if (f.contactNumber && !PHONE.test(f.contactNumber.trim())) e.contactNumber = "Enter a valid phone number (10 to 14 digits)"
  if (!/^\d{2}:\d{2}$/.test(f.openingTime)) e.openingTime = "Set the opening time"
  if (!/^\d{2}:\d{2}$/.test(f.closingTime)) e.closingTime = "Set the closing time"
  if (!f.openDays.length) e.openDays = "Choose at least one open day"
  const radius = Number(f.deliveryRadiusKm)
  if (f.deliveryRadiusKm === "" || !Number.isFinite(radius) || radius < 0.5 || radius > 100) e.deliveryRadiusKm = "Radius must be between 0.5 and 100 km"
  const eta = Number(f.estimatedDeliveryTimeMinutes)
  if (f.estimatedDeliveryTimeMinutes === "" || !Number.isInteger(eta) || eta < 5 || eta > 180) e.estimatedDeliveryTimeMinutes = "Delivery time must be 5 to 180 minutes"
  return e
}

function Section({ title, children }) {
  return (
    <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
      <h2 className="text-base font-semibold text-slate-900">{title}</h2>
      {children}
    </section>
  )
}

function Field({ label, error, hint, children, className = "" }) {
  return (
    <div className={className}>
      <label className="mb-1 block text-sm font-semibold text-slate-700">{label}</label>
      {children}
      {error ? <p className="mt-1 text-xs text-red-600">{error}</p> : hint ? <p className="mt-1 text-xs text-slate-500">{hint}</p> : null}
    </div>
  )
}

const inputCls = (error) =>
  `w-full rounded-lg border px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:bg-slate-50 disabled:text-slate-500 ${error ? "border-red-400" : "border-slate-300"}`

function Toggle({ checked, onChange, disabled, label }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${checked ? "bg-emerald-500" : "bg-slate-300"}`}
    >
      <span className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${checked ? "translate-x-5" : "translate-x-0.5"}`} />
    </button>
  )
}

/** A picture: either a link already saved, or a file picked now (uploaded when the form is saved). */
function Thumb({ item, onRemove, disabled }) {
  const src = useMemo(() => (item.file ? URL.createObjectURL(item.file) : item.url), [item])
  useEffect(() => () => { if (item.file) URL.revokeObjectURL(src) }, [item, src])
  return (
    <div className="relative h-20 w-20 overflow-hidden rounded-xl border border-slate-200">
      <img src={src} alt="" className="h-full w-full object-cover" />
      {!disabled && (
        <button type="button" onClick={onRemove} aria-label="Remove image" className="absolute right-1 top-1 rounded-full bg-black/60 p-0.5 text-white hover:bg-black/80">
          <X className="h-3 w-3" />
        </button>
      )}
    </div>
  )
}

function ImagePicker({ items, onChange, max, disabled }) {
  const input = useRef(null)
  const add = (files) => {
    const room = max - items.length
    const chosen = [...files].filter((f) => f.type.startsWith("image/")).slice(0, room)
    if (files.length > chosen.length) toast.error(room <= 0 ? `You can add up to ${max} images` : "Only image files are accepted, up to the limit")
    if (chosen.length) onChange([...items, ...chosen.map((file) => ({ file }))])
  }
  return (
    <div className="flex flex-wrap gap-3">
      {items.map((it, i) => <Thumb key={`${it.url || it.file?.name}-${i}`} item={it} disabled={disabled} onRemove={() => onChange(items.filter((_, j) => j !== i))} />)}
      {items.length < max && !disabled && (
        <button type="button" onClick={() => input.current?.click()} className="flex h-20 w-20 flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-slate-300 bg-slate-50 text-xs text-slate-500 hover:border-blue-400">
          <Upload className="h-5 w-5" /> Add
        </button>
      )}
      <input ref={input} type="file" accept="image/*" multiple={max > 1} className="hidden" onChange={(e) => { add(e.target.files || []); e.target.value = "" }} />
    </div>
  )
}

export default function OutletForm() {
  const { id } = useParams()
  const editing = Boolean(id)
  const navigate = useNavigate()

  const [form, setForm] = useState(EMPTY)
  const [errors, setErrors] = useState({})
  const [brands, setBrands] = useState([])
  const [zones, setZones] = useState([])
  const [mainImage, setMainImage] = useState([]) // 0 or 1 items
  const [images, setImages] = useState([])
  const [outlet, setOutlet] = useState(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState("")
  const [saving, setSaving] = useState(false)
  const inFlight = useRef(false)
  const touchedOwner = useRef(false)

  const set = (patch) => setForm((f) => ({ ...f, ...patch }))
  const change = (key) => (e) => { set({ [key]: e.target.value }); setErrors((x) => ({ ...x, [key]: undefined })) }

  const load = useCallback(async () => {
    setLoading(true)
    setLoadError("")
    try {
      const [b, z, o] = await Promise.all([
        adminAPI.getBrands({ limit: 200 }),
        adminAPI.getZones({ limit: 1000 }),
        editing ? adminAPI.getOutletById(id) : Promise.resolve(null),
      ])
      setBrands(b?.data?.data?.brands || [])
      const zl = z?.data?.data?.zones || z?.data?.data || []
      setZones(Array.isArray(zl) ? zl : [])
      const ot = o?.data?.data?.outlet
      if (ot) {
        setOutlet(ot)
        touchedOwner.current = true
        setForm({
          ...EMPTY, brandId: ot.brandId || "", outletName: ot.outletName || "", latitude: ot.latitude ?? "", longitude: ot.longitude ?? "", formattedAddress: ot.formattedAddress || "",
          zoneId: ot.zoneId || "", addressLine1: ot.addressLine1 || "", city: ot.city || "", state: ot.state || "", area: ot.area || "", pincode: ot.pincode || "",
          ownerName: ot.ownerName || "", ownerEmail: ot.ownerEmail || "", ownerPhone: ot.ownerPhone || "", contactNumber: ot.contactNumber || "",
          isVeg: ot.isVeg === true, openingTime: ot.openingTime || "09:00", closingTime: ot.closingTime || "22:00", openDays: ot.openDays?.length ? ot.openDays : [],
          deliveryRadiusKm: ot.deliveryRadiusKm ?? "", estimatedDeliveryTimeMinutes: ot.estimatedDeliveryTimeMinutes ?? "", isActive: ot.isActive !== false, isAcceptingOrders: ot.isAcceptingOrders !== false,
        })
        setMainImage(ot.mainImage ? [{ url: ot.mainImage }] : [])
        setImages((ot.images || []).map((url) => ({ url })))
      }
    } catch (err) {
      setLoadError(apiMessage(err, "Could not load the form"))
    }
    setLoading(false)
  }, [editing, id])
  useEffect(() => { load() }, [load])

  // The zone follows the pin: only the zone that covers it is on offer.
  const zoneCheck = useZoneForLocation(form.latitude, form.longitude)
  const zoneOptions = useMemo(() => zoneOptionsFor(zoneCheck, zones), [zoneCheck, zones])
  useEffect(() => {
    if (zoneCheck.status === "found") {
      const zid = zoneIdOf(zoneCheck.zone)
      setForm((f) => (f.zoneId === zid ? f : { ...f, zoneId: zid }))
    }
  }, [zoneCheck.status, zoneCheck.zone])

  // Choosing the restaurant fills the owner from it, until the admin edits those boxes.
  const pickBrand = (brandId) => {
    const brand = brands.find((b) => b.id === brandId)
    setErrors((x) => ({ ...x, brandId: undefined }))
    if (brand && !touchedOwner.current) set({ brandId, ownerName: brand.ownerName || "", ownerEmail: brand.ownerEmail || "", ownerPhone: brand.ownerPhone || "" })
    else set({ brandId })
  }
  const ownerChange = (key) => (e) => { touchedOwner.current = true; change(key)(e) }

  const onPlace = (p) => {
    const patch = {}
    for (const k of ["latitude", "longitude"]) if (p[k] !== undefined) patch[k] = p[k]
    // A pin dropped on the map fills what the map knows; the admin's own typing is only replaced when that box is empty.
    setForm((f) => ({
      ...f, ...patch,
      formattedAddress: p.formattedAddress || f.formattedAddress,
      addressLine1: f.addressLine1 || p.formattedAddress || "",
      area: p.area || f.area, city: f.city || p.city || "", state: p.state || f.state, pincode: f.pincode || p.pincode || "",
    }))
    setErrors((x) => ({ ...x, location: undefined, addressLine1: undefined, city: undefined }))
  }

  const toggleDay = (day) => {
    set({ openDays: form.openDays.includes(day) ? form.openDays.filter((d) => d !== day) : DAYS.filter((d) => d === day || form.openDays.includes(d)) })
    setErrors((x) => ({ ...x, openDays: undefined }))
  }

  const uploadOne = async (item, folder) => {
    if (!item.file) return item.url
    try {
      const res = await uploadAPI.uploadMedia(item.file, { folder })
      const d = res?.data?.data || res?.data
      if (!d?.url) throw new Error("no link came back")
      return d.url
    } catch (err) {
      throw new Error(`Image upload failed: ${apiMessage(err, "try again")}`)
    }
  }

  const submit = async (e) => {
    e.preventDefault()
    if (inFlight.current) return
    const found = validate(form, { editing })
    setErrors(found)
    if (Object.keys(found).length) {
      toast.error(Object.values(found)[0])
      return
    }
    inFlight.current = true
    setSaving(true)
    try {
      // Photos first: a failed upload stops here, before anything is saved.
      const main = mainImage[0] ? await uploadOne(mainImage[0], "outlet/main") : undefined
      const gallery = await Promise.all(images.map((it) => uploadOne(it, "outlet/gallery")))
      const body = {
        outletName: form.outletName.trim(), addressLine1: form.addressLine1.trim(), city: form.city.trim(),
        ...(form.state ? { state: form.state.trim() } : {}), ...(form.area ? { area: form.area.trim() } : {}),
        ...(form.pincode ? { pincode: String(form.pincode).trim() } : {}), ...(form.formattedAddress ? { formattedAddress: form.formattedAddress } : {}),
        latitude: Number(form.latitude), longitude: Number(form.longitude), zoneId: form.zoneId,
        ownerName: form.ownerName.trim(), ownerEmail: form.ownerEmail.trim(), ownerPhone: form.ownerPhone.trim(),
        ...(form.contactNumber ? { contactNumber: form.contactNumber.trim() } : {}),
        mainImage: main || "", images: gallery, isVeg: form.isVeg,
        openingTime: form.openingTime, closingTime: form.closingTime, openDays: form.openDays,
        deliveryRadiusKm: Number(form.deliveryRadiusKm), estimatedDeliveryTimeMinutes: Number(form.estimatedDeliveryTimeMinutes),
      }
      if (!body.mainImage) delete body.mainImage
      let saved
      if (editing) {
        saved = (await adminAPI.updateOutlet(id, body))?.data?.data?.outlet
      } else {
        saved = (await adminAPI.createOutlet({ brandId: form.brandId, ...body }))?.data?.data?.outlet
      }
      // The two switches are their own calls; the outlet itself is already saved if one of them fails.
      const wantActive = form.isActive
      const wasActive = editing ? outlet?.isActive !== false : true
      const problems = []
      if (saved && wantActive !== wasActive) {
        try { await adminAPI.setOutletActive(saved.id, wantActive) } catch (err) { problems.push(`Status: ${apiMessage(err, "not changed")}`) }
      }
      if (saved && editing && wantActive && form.isAcceptingOrders !== (outlet?.isAcceptingOrders !== false) && saved.status === "approved") {
        try { await adminAPI.setOutletAvailability(saved.id, form.isAcceptingOrders) } catch (err) { problems.push(`Online/Offline: ${apiMessage(err, "not changed")}`) }
      }
      if (problems.length) toast.warning(`Outlet saved, but ${problems.join("; ")}`)
      else toast.success(editing ? "Outlet updated" : `Outlet created${saved?.outletCode ? ` (${saved.outletCode})` : ""}`)
      navigate(LIST)
    } catch (err) {
      toast.error(apiMessage(err, "Could not save the outlet"))
      inFlight.current = false
      setSaving(false)
    }
  }

  if (loading) {
    return <div className="flex min-h-[50vh] items-center justify-center text-slate-500"><Loader2 className="mr-2 h-5 w-5 animate-spin" /> Loading…</div>
  }
  if (loadError) {
    return (
      <div className="mx-auto max-w-md p-10 text-center">
        <p className="font-semibold text-red-600">{loadError}</p>
        <button type="button" onClick={load} className="mt-4 inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white"><RefreshCw className="h-4 w-4" /> Try again</button>
      </div>
    )
  }

  const err = (k) => errors[k]
  const locked = saving
  return (
    <form onSubmit={submit} noValidate className="h-full overflow-y-auto bg-slate-50 p-4 lg:p-6">
      <div className="mx-auto max-w-4xl space-y-5 pb-24">
        <div>
          <Link to={LIST} className="inline-flex items-center gap-1 text-sm text-slate-600 hover:underline"><ArrowLeft className="h-4 w-4" /> Outlets</Link>
          <h1 className="mt-1 text-2xl font-bold text-slate-900">{editing ? "Edit outlet" : "Add outlet"}</h1>
        </div>

        <Section title="Outlet">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Restaurant *" error={err("brandId")} hint={editing ? "An outlet cannot move to another restaurant" : brands.length ? "" : "No restaurant yet. Create one under Brands first."}>
              <select disabled={editing || locked} value={form.brandId} onChange={(e) => pickBrand(e.target.value)} className={inputCls(err("brandId"))}>
                <option value="">Select restaurant</option>
                {brands.map((b) => <option key={b.id} value={b.id}>{b.name}{b.status === "inactive" ? " (inactive)" : ""}</option>)}
              </select>
            </Field>
            <Field label="Outlet code" hint={editing ? "" : "Assigned when you save"}>
              <input disabled value={outlet?.outletCode || "Assigned on save"} className={inputCls(false)} />
            </Field>
            <Field label="Outlet name *" error={err("outletName")} className="sm:col-span-2">
              <input disabled={locked} value={form.outletName} onChange={change("outletName")} maxLength={100} placeholder="Ex: Vijay Nagar" className={inputCls(err("outletName"))} />
            </Field>
          </div>
        </Section>

        <Section title="Location">
          <Field label="Pin on the map *" error={err("location")}>
            <PlacePicker latitude={form.latitude} longitude={form.longitude} onChange={onPlace} disabled={locked} />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              label="Zone *"
              error={err("zoneId")}
              hint={zoneCheck.status === "checking" ? "Finding the zone…" : zoneCheck.status === "none" ? "No active zone covers this pin. Move it inside a zone." : ""}
            >
              <select disabled={locked} value={form.zoneId} onChange={change("zoneId")} className={inputCls(err("zoneId"))}>
                <option value="">Select zone</option>
                {zoneOptions.map((z) => <option key={zoneIdOf(z)} value={zoneIdOf(z)}>{z.name || z.zoneName}</option>)}
              </select>
            </Field>
            <Field label="City *" error={err("city")}>
              <input disabled={locked} value={form.city} onChange={change("city")} className={inputCls(err("city"))} />
            </Field>
            <Field label="Address *" error={err("addressLine1")} className="sm:col-span-2">
              <textarea disabled={locked} rows={2} value={form.addressLine1} onChange={change("addressLine1")} maxLength={200} className={inputCls(err("addressLine1"))} />
            </Field>
            <Field label="Pincode" error={err("pincode")}>
              <input disabled={locked} inputMode="numeric" value={form.pincode} onChange={(e) => { set({ pincode: e.target.value.replace(/\D/g, "").slice(0, 10) }); setErrors((x) => ({ ...x, pincode: undefined })) }} className={inputCls(err("pincode"))} />
            </Field>
          </div>
        </Section>

        <Section title="Owner and contact">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Owner name *" error={err("ownerName")}>
              <input disabled={locked} value={form.ownerName} onChange={ownerChange("ownerName")} className={inputCls(err("ownerName"))} />
            </Field>
            <Field label="Owner phone *" error={err("ownerPhone")} hint="The owner signs in to the app with this number">
              <input disabled={locked} inputMode="tel" value={form.ownerPhone} onChange={ownerChange("ownerPhone")} className={inputCls(err("ownerPhone"))} />
            </Field>
            <Field label="Owner email" error={err("ownerEmail")}>
              <input disabled={locked} type="email" value={form.ownerEmail} onChange={ownerChange("ownerEmail")} className={inputCls(err("ownerEmail"))} />
            </Field>
            <Field label="Outlet contact number" error={err("contactNumber")} hint="Customers and riders call this one">
              <input disabled={locked} inputMode="tel" value={form.contactNumber} onChange={change("contactNumber")} className={inputCls(err("contactNumber"))} />
            </Field>
          </div>
        </Section>

        <Section title="Photos">
          <Field label="Main image" hint={IMAGE_SIZES.restaurantCover}>
            <ImagePicker items={mainImage} onChange={setMainImage} max={1} disabled={locked} />
          </Field>
          <Field label={`Outlet images (up to ${MAX_IMAGES})`} hint={IMAGE_SIZES.restaurantCover}>
            <ImagePicker items={images} onChange={setImages} max={MAX_IMAGES} disabled={locked} />
          </Field>
        </Section>

        <Section title="Service">
          <div className="flex items-center justify-between rounded-xl bg-slate-50 px-4 py-3">
            <div><p className="text-sm font-semibold text-slate-800">Veg only</p><p className="text-xs text-slate-500">Everything this outlet sells is vegetarian</p></div>
            <Toggle checked={form.isVeg} onChange={(v) => set({ isVeg: v })} disabled={locked} label="Veg only" />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Opening time *" error={err("openingTime")}>
              <input disabled={locked} type="time" value={form.openingTime} onChange={change("openingTime")} className={inputCls(err("openingTime"))} />
            </Field>
            <Field label="Closing time *" error={err("closingTime")}>
              <input disabled={locked} type="time" value={form.closingTime} onChange={change("closingTime")} className={inputCls(err("closingTime"))} />
            </Field>
          </div>
          <Field label="Open days *" error={err("openDays")}>
            <div className="flex flex-wrap gap-2">
              {DAYS.map((d) => (
                <button key={d} type="button" disabled={locked} onClick={() => toggleDay(d)} aria-pressed={form.openDays.includes(d)}
                  className={`rounded-full border px-3 py-1.5 text-sm ${form.openDays.includes(d) ? "border-blue-600 bg-blue-600 text-white" : "border-slate-300 bg-white text-slate-600 hover:bg-slate-50"}`}>
                  {d.slice(0, 3)}
                </button>
              ))}
            </div>
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Delivery radius (km) *" error={err("deliveryRadiusKm")}>
              <input disabled={locked} type="number" step="0.5" min="0.5" max="100" value={form.deliveryRadiusKm} onChange={change("deliveryRadiusKm")} className={inputCls(err("deliveryRadiusKm"))} />
            </Field>
            <Field label="Estimated delivery time (minutes) *" error={err("estimatedDeliveryTimeMinutes")}>
              <input disabled={locked} type="number" step="1" min="5" max="180" value={form.estimatedDeliveryTimeMinutes} onChange={change("estimatedDeliveryTimeMinutes")} className={inputCls(err("estimatedDeliveryTimeMinutes"))} />
            </Field>
          </div>
        </Section>

        <Section title="Status">
          <div className="flex items-center justify-between rounded-xl bg-slate-50 px-4 py-3">
            <div>
              <p className="text-sm font-semibold text-slate-800">Active</p>
              <p className="text-xs text-slate-500">{form.isActive ? "Active: the owner can take orders" : "Inactive: closed for customers and the owner cannot go online"}</p>
            </div>
            <Toggle checked={form.isActive} onChange={(v) => set({ isActive: v, ...(v ? {} : { isAcceptingOrders: false }) })} disabled={locked} label="Active" />
          </div>
          {editing && (
            <div className="flex items-center justify-between rounded-xl bg-slate-50 px-4 py-3">
              <div>
                <p className="text-sm font-semibold text-slate-800">Online</p>
                <p className="text-xs text-slate-500">
                  {outlet?.status !== "approved" ? "Available once the outlet is approved" : !form.isActive ? "An inactive outlet is always offline" : form.isAcceptingOrders ? "Online: taking orders now" : "Offline: not taking orders now"}
                </p>
              </div>
              <Toggle checked={form.isActive && form.isAcceptingOrders} onChange={(v) => set({ isAcceptingOrders: v })} disabled={locked || !form.isActive || outlet?.status !== "approved"} label="Online" />
            </div>
          )}
        </Section>
      </div>

      <div className="fixed bottom-0 right-0 left-[var(--admin-sidebar,0px)] z-30 border-t border-slate-200 bg-white">
        <div className="mx-auto flex max-w-4xl items-center justify-end gap-3 px-4 py-3">
          <button type="button" onClick={() => navigate(LIST)} disabled={saving} className="rounded-lg border border-slate-300 px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50">Cancel</button>
          <button type="submit" disabled={saving} className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60">
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : editing ? null : <Plus className="h-4 w-4" />}
            {saving ? "Saving…" : editing ? "Save changes" : "Create outlet"}
          </button>
        </div>
      </div>
    </form>
  )
}
