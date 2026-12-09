import { useCallback, useEffect, useRef, useState } from "react"
import { Loader2, Pencil, Plus, Star, Trash2, Upload, Wrench, X } from "lucide-react"
import { toast } from "sonner"
import { uploadAPI } from "@food/api"
import { Switch } from "@food/components/ui/switch"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@food/components/ui/dialog"
import { confirmDialog } from "@/core/components/confirm/confirmDialog"
import { svAdmin, apiError } from "./api"
import { Card, Field, ListState, PageHeader, Toolbar, btnGhost, btnPrimary, inputCls } from "./common"
import { IMAGE_SIZES } from "@food/constants/imageSizes"

/*
 * The services a customer can book. The admin sets ONE fixed price per unit (workers never set a rate) and how long the job takes
 * (the booking uses it to keep a worker's time slot). Pick no zones to offer a service everywhere.
 */

const money = (n) => `₹${Number(n || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`
const MAX_IMAGES = 8 // the customer app shows them as a slider on Service Details; the first is the cover on cards
const blank = (categoryId = "") => ({ categoryId, name: "", description: "", images: [], price: "", durationMinutes: "60", maxQuantity: "10", zoneIds: [], sortOrder: "0", active: true, isPopular: false })

function ServiceDialog({ open, service, categories, zones, defaultCategoryId, onClose, onSaved }) {
  const [form, setForm] = useState(blank())
  const [saving, setSaving] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [error, setError] = useState("")
  const fileRef = useRef(null)
  useEffect(() => {
    if (!open) return
    setError("")
    setForm(service ? {
      categoryId: service.categoryId, name: service.name || "", description: service.description || "",
      images: Array.isArray(service.images) && service.images.length ? service.images : (service.image ? [service.image] : []),
      price: String(service.price ?? ""), durationMinutes: String(service.durationMinutes ?? 60), maxQuantity: String(service.maxQuantity ?? 10),
      zoneIds: service.zoneIds || [], sortOrder: String(service.sortOrder ?? 0), active: service.status !== "inactive", isPopular: service.isPopular === true,
    } : blank(defaultCategoryId || categories[0]?.id || ""))
  }, [open, service, categories, defaultCategoryId])

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }))
  const toggleZone = (id) => setForm((f) => ({ ...f, zoneIds: f.zoneIds.includes(id) ? f.zoneIds.filter((z) => z !== id) : [...f.zoneIds, id] }))

  // several files at once; each is uploaded in turn and added as soon as it is done, so one bad file does not lose the rest
  const pickImages = async (e) => {
    const files = Array.from(e.target.files || [])
    e.target.value = ""
    if (!files.length || uploading) return
    const room = MAX_IMAGES - form.images.length
    if (room <= 0) return setError(`At most ${MAX_IMAGES} pictures.`)
    setUploading(true)
    setError("")
    let failed = 0
    for (const file of files.slice(0, room)) {
      try {
        const res = await uploadAPI.uploadMedia(file, { folder: "services/items" })
        const url = res?.data?.data?.url || res?.data?.url
        if (!url) throw new Error("no url")
        setForm((f) => (f.images.length >= MAX_IMAGES || f.images.includes(url) ? f : { ...f, images: [...f.images, url] }))
      } catch {
        failed += 1
      }
    }
    setUploading(false)
    const skipped = Math.max(0, files.length - room)
    if (failed || skipped) {
      setError([
        failed ? `${failed} picture${failed > 1 ? "s" : ""} could not be uploaded. Try a smaller one.` : "",
        skipped ? `Only ${MAX_IMAGES} pictures are allowed, ${skipped} skipped.` : "",
      ].filter(Boolean).join(" "))
    }
  }
  const removeImage = (url) => setForm((f) => ({ ...f, images: f.images.filter((u) => u !== url) }))
  const makeCover = (url) => setForm((f) => ({ ...f, images: [url, ...f.images.filter((u) => u !== url)] }))

  const submit = async (e) => {
    e.preventDefault()
    if (saving || uploading) return
    const name = form.name.trim()
    if (!form.categoryId) return setError("Pick a category.")
    if (name.length < 2) return setError("Enter the service name (at least 2 characters).")
    if (!/^\d{1,9}(\.\d{1,2})?$/.test(form.price.trim())) return setError("Enter the price in rupees, with at most two decimals.")
    const durationMinutes = Number.parseInt(form.durationMinutes, 10)
    if (!Number.isInteger(durationMinutes) || durationMinutes < 5 || durationMinutes > 1440) return setError("Duration must be between 5 and 1440 minutes.")
    const maxQuantity = Number.parseInt(form.maxQuantity, 10)
    if (!Number.isInteger(maxQuantity) || maxQuantity < 1 || maxQuantity > 100) return setError("Most units per booking must be between 1 and 100.")
    const sortOrder = Number.parseInt(form.sortOrder, 10)
    if (!Number.isFinite(sortOrder)) return setError("Enter the order as a whole number (0 is first).")
    setSaving(true)
    setError("")
    const body = {
      categoryId: form.categoryId, name, description: form.description.trim(), images: form.images, price: form.price.trim(),
      durationMinutes, maxQuantity, zoneIds: form.zoneIds, sortOrder, status: form.active ? "active" : "inactive", isPopular: form.isPopular,
    }
    try {
      if (service) await svAdmin.services.update(service.id, body)
      else await svAdmin.services.create(body)
      toast.success(service ? "Service updated" : "Service created")
      onSaved()
    } catch (err) {
      setError(apiError(err, "Could not save the service. Please try again."))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o && !saving) onClose() }}>
      <DialogContent className="max-w-xl bg-white p-6 sm:p-7 max-h-[92vh] overflow-y-auto">
        <DialogHeader className="mb-4 pr-8"><DialogTitle>{service ? "Edit service" : "Add service"}</DialogTitle></DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Field label="Category">
              <select value={form.categoryId} onChange={set("categoryId")} className={inputCls}>
                {categories.length === 0 ? <option value="">Add a category first</option> : null}
                {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </Field>
            <Field label="Service name">
              <input autoFocus type="text" maxLength={100} value={form.name} onChange={set("name")} placeholder="e.g. AC Gas Refill" className={inputCls} />
            </Field>
          </div>
          <Field label="Description (optional)">
            <textarea rows={3} maxLength={1000} value={form.description} onChange={set("description")} className={inputCls} />
          </Field>
          <Field label={`Pictures (optional, up to ${MAX_IMAGES})`} hint={`The first picture is the cover on cards. Customers can slide through all of them on Service Details. ${IMAGE_SIZES.serviceImage}`}>
            <div className="flex flex-wrap items-center gap-3">
              {form.images.map((url, i) => (
                <div key={url} className="relative h-16 w-16 rounded-lg border border-slate-200 bg-slate-50 overflow-hidden group">
                  <img src={url} alt={`Picture ${i + 1}`} className="h-full w-full object-cover" />
                  {i === 0 ? (
                    <span className="absolute bottom-0 left-0 right-0 bg-black/60 text-[10px] font-semibold text-white text-center py-0.5">Cover</span>
                  ) : (
                    <button type="button" onClick={() => makeCover(url)} title="Make cover" aria-label={`Make picture ${i + 1} the cover`} className="absolute bottom-0.5 left-0.5 rounded bg-white/90 p-0.5 text-slate-600 hover:text-amber-500">
                      <Star className="h-3 w-3" />
                    </button>
                  )}
                  <button type="button" onClick={() => removeImage(url)} title="Remove" aria-label={`Remove picture ${i + 1}`} className="absolute top-0.5 right-0.5 rounded-full bg-white/90 p-0.5 text-slate-600 hover:text-red-600">
                    <X className="h-3 w-3" />
                  </button>
                </div>
              ))}
              {form.images.length === 0 ? (
                <div className="h-16 w-16 rounded-lg border border-slate-200 bg-slate-50 flex items-center justify-center"><Wrench className="h-6 w-6 text-slate-300" /></div>
              ) : null}
              {form.images.length < MAX_IMAGES ? (
                <button type="button" onClick={() => fileRef.current?.click()} disabled={uploading} className={`${btnGhost} inline-flex items-center gap-2`}>
                  {uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
                  {uploading ? "Uploading..." : form.images.length ? "Add more" : "Upload"}
                </button>
              ) : null}
              <input ref={fileRef} type="file" accept="image/*" multiple className="hidden" onChange={pickImages} />
            </div>
          </Field>
          <div className="grid grid-cols-3 gap-3">
            <Field label="Price (₹ per unit)"><input type="text" inputMode="decimal" value={form.price} onChange={set("price")} placeholder="1499" className={inputCls} /></Field>
            <Field label="Takes (minutes)"><input type="number" min={5} max={1440} value={form.durationMinutes} onChange={set("durationMinutes")} className={inputCls} /></Field>
            <Field label="Most units"><input type="number" min={1} max={100} value={form.maxQuantity} onChange={set("maxQuantity")} className={inputCls} /></Field>
          </div>
          <Field label="Offered in" hint="Leave all unticked to offer this service in every zone.">
            {zones.length === 0 ? <p className="text-sm text-slate-500">No zones yet, so it is offered everywhere.</p> : (
              <div className="flex flex-wrap gap-2">
                {zones.map((z) => (
                  <label key={z.id} className={`px-3 py-1.5 rounded-full border text-sm cursor-pointer ${form.zoneIds.includes(z.id) ? "bg-slate-900 text-white border-slate-900" : "bg-white text-slate-700 border-slate-300"}`}>
                    <input type="checkbox" className="sr-only" checked={form.zoneIds.includes(z.id)} onChange={() => toggleZone(z.id)} />{z.name}
                  </label>
                ))}
              </div>
            )}
          </Field>
          <div className="grid grid-cols-2 gap-3 items-end">
            <Field label="Order (0 shows first)"><input type="number" step="1" value={form.sortOrder} onChange={set("sortOrder")} className={inputCls} /></Field>
            <label className="flex items-center justify-between gap-3 px-3 py-2.5 border border-slate-200 rounded-lg text-sm text-slate-700">
              Active
              <Switch checked={form.active} onCheckedChange={(v) => setForm((f) => ({ ...f, active: v }))} />
            </label>
          </div>
          <label className="flex items-center justify-between gap-3 px-3 py-2.5 border border-slate-200 rounded-lg text-sm text-slate-700">
            <span>
              <span className="font-medium text-slate-900">Popular service</span>
              <span className="block text-xs text-slate-500">Shows under "Popular Services" on the customer app home, with a Book button.</span>
            </span>
            <Switch checked={form.isPopular} onCheckedChange={(v) => setForm((f) => ({ ...f, isPopular: v }))} />
          </label>
          {error ? <p role="alert" className="text-sm text-red-600">{error}</p> : null}
          <div className="flex justify-end gap-2 pt-1">
            <button type="button" onClick={onClose} disabled={saving} className={btnGhost}>Cancel</button>
            <button type="submit" disabled={saving || uploading || categories.length === 0} className={btnPrimary}>
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              {service ? "Save changes" : "Add service"}
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export default function Services() {
  const [rows, setRows] = useState([])
  const [categories, setCategories] = useState([])
  const [zones, setZones] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const [search, setSearch] = useState("")
  const [status, setStatus] = useState("")
  const [categoryId, setCategoryId] = useState("")
  const [dialog, setDialog] = useState({ open: false, service: null })
  const [busyId, setBusyId] = useState("")

  // categories and zones feed the filter and the form; a failure here must not hide the services list
  useEffect(() => {
    svAdmin.categories.list({ limit: 200 }).then((r) => setCategories(r?.data?.data?.categories || [])).catch(() => {})
    svAdmin.zones.list({ limit: 200 }).then((r) => setZones(r?.data?.data?.zones || [])).catch(() => {})
  }, [])

  const load = useCallback(async () => {
    setLoading(true)
    setError("")
    try {
      const res = await svAdmin.services.list({ search: search.trim() || undefined, status: status || undefined, categoryId: categoryId || undefined, limit: 200 })
      setRows(res?.data?.data?.services || [])
    } catch (err) {
      setError(apiError(err, "Could not load the services."))
    } finally {
      setLoading(false)
    }
  }, [search, status, categoryId])

  useEffect(() => {
    const t = setTimeout(load, 250)
    return () => clearTimeout(t)
  }, [load])

  const catName = (id) => categories.find((c) => c.id === id)?.name || "—"
  const zoneNames = (s) => (s.zoneIds?.length ? s.zoneIds.map((id) => zones.find((z) => z.id === id)?.name || "?").join(", ") : "Everywhere")

  const togglePopular = async (s, next) => {
    if (busyId) return
    setBusyId(s.id)
    try {
      await svAdmin.services.update(s.id, { isPopular: next })
      setRows((list) => list.map((x) => (x.id === s.id ? { ...x, isPopular: next } : x)))
    } catch (err) {
      toast.error(apiError(err, "Could not change the service."))
    } finally {
      setBusyId("")
    }
  }

  const toggle = async (s, next) => {
    if (busyId) return
    setBusyId(s.id)
    try {
      await svAdmin.services.update(s.id, { status: next ? "active" : "inactive" })
      setRows((list) => list.map((x) => (x.id === s.id ? { ...x, status: next ? "active" : "inactive" } : x)))
    } catch (err) {
      toast.error(apiError(err, "Could not change the service."))
    } finally {
      setBusyId("")
    }
  }

  const remove = async (s) => {
    if (busyId) return
    if (!(await confirmDialog(`Remove the service "${s.name}"? This cannot be undone.`))) return
    setBusyId(s.id)
    try {
      await svAdmin.services.remove(s.id)
      toast.success("Service removed")
      setRows((list) => list.filter((x) => x.id !== s.id))
    } catch (err) {
      toast.error(apiError(err, "Could not remove the service."))
    } finally {
      setBusyId("")
    }
  }

  return (
    <div className="p-4 lg:p-6 space-y-4">
      <PageHeader title="Services" subtitle="What customers can book. One fixed price per unit; workers choose which of these they give when they sign up."
        action={<button type="button" onClick={() => setDialog({ open: true, service: null })} className={btnPrimary}><Plus className="h-4 w-4" /> Add service</button>} />
      <Toolbar search={search} onSearch={setSearch} status={status} onStatus={setStatus} onRefresh={load} placeholder="Search services">
        <select value={categoryId} onChange={(e) => setCategoryId(e.target.value)} className="px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white" aria-label="Filter by category">
          <option value="">All categories</option>
          {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </Toolbar>
      <Card>
        <ListState loading={loading} error={error} onRetry={load} empty={rows.length === 0}
          emptyText={search || status || categoryId ? "No service matches." : categories.length === 0 ? "Add a category first, then add services in it." : "No services yet. Add the first one."}>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-slate-500">
                <tr>
                  <th className="text-left font-medium px-4 py-3">Service</th>
                  <th className="text-left font-medium px-4 py-3">Category</th>
                  <th className="text-left font-medium px-4 py-3">Price</th>
                  <th className="text-left font-medium px-4 py-3">Takes</th>
                  <th className="text-left font-medium px-4 py-3">Offered in</th>
                  <th className="text-left font-medium px-4 py-3">Popular</th>
                  <th className="text-left font-medium px-4 py-3">Active</th>
                  <th className="text-right font-medium px-4 py-3">Actions</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((s) => (
                  <tr key={s.id} className="border-t border-slate-100">
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-3">
                        <div className="h-10 w-10 rounded-lg border border-slate-200 bg-slate-50 flex items-center justify-center overflow-hidden shrink-0">
                          {s.image ? <img src={s.image} alt="" className="h-full w-full object-cover" /> : <Wrench className="h-5 w-5 text-slate-300" />}
                        </div>
                        <div className="font-medium text-slate-900 truncate max-w-[14rem]">{s.name}</div>
                      </div>
                    </td>
                    <td className="px-4 py-3 text-slate-700">{catName(s.categoryId)}</td>
                    <td className="px-4 py-3 text-slate-700">{money(s.price)}</td>
                    <td className="px-4 py-3 text-slate-700">{s.durationMinutes} min</td>
                    <td className="px-4 py-3 text-slate-700 max-w-[12rem] truncate">{zoneNames(s)}</td>
                    <td className="px-4 py-3"><Switch checked={s.isPopular === true} disabled={busyId === s.id} onCheckedChange={(v) => togglePopular(s, v)} /></td>
                    <td className="px-4 py-3"><Switch checked={s.status !== "inactive"} disabled={busyId === s.id} onCheckedChange={(v) => toggle(s, v)} /></td>
                    <td className="px-4 py-3">
                      <div className="flex justify-end gap-1">
                        <button type="button" onClick={() => setDialog({ open: true, service: s })} className="p-2 rounded-lg text-slate-600 hover:bg-slate-100" aria-label={`Edit ${s.name}`}><Pencil className="h-4 w-4" /></button>
                        <button type="button" onClick={() => remove(s)} disabled={busyId === s.id} className="p-2 rounded-lg text-red-600 hover:bg-red-50 disabled:opacity-50" aria-label={`Remove ${s.name}`}><Trash2 className="h-4 w-4" /></button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </ListState>
      </Card>
      <ServiceDialog open={dialog.open} service={dialog.service} categories={categories} zones={zones} defaultCategoryId={categoryId}
        onClose={() => setDialog({ open: false, service: null })} onSaved={() => { setDialog({ open: false, service: null }); load() }} />
    </div>
  )
}
