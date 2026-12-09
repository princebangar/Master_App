import { useCallback, useEffect, useRef, useState } from "react"
import { Loader2, RefreshCw, Search, Upload, Undo2, Ban } from "lucide-react"
import { toast } from "sonner"
import { Card } from "@food/components/ui/card"
import { Switch } from "@food/components/ui/switch"
import { adminAPI, uploadAPI } from "@food/api"
import { confirmDialog } from "@/core/components/confirm/confirmDialog"
import { IMAGE_SIZES } from "@food/constants/imageSizes"

/*
 * 99 Store (value shelf). The admin sets the shelf (name, banner, price ceiling); each restaurant puts
 * its own dishes on it at its own special price. The ceiling is whatever the admin types, never fixed here.
 */

const LIMIT = 20
const money = (n) => (n == null ? "—" : `₹${Number(n).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`)
const apiMessage = (e, fallback) => e?.response?.data?.message || e?.response?.data?.error || fallback
const inputCls = "w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-blue-600 focus:ring-1 focus:ring-blue-600"
const EMPTY = { name: "", banner: "", description: "", active: false, maxPrice: "" }

const toForm = (s) => ({
  name: s?.name || "",
  banner: s?.banner || "",
  description: s?.description || "",
  active: Boolean(s?.active),
  maxPrice: s?.maxPrice == null ? "" : String(s.maxPrice),
})

export default function Store99() {
  const [saved, setSaved] = useState(EMPTY)
  const [form, setForm] = useState(EMPTY)
  const [onShelf, setOnShelf] = useState(0)
  const [items, setItems] = useState([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [search, setSearch] = useState("")
  const [query, setQuery] = useState("")
  const [restaurantId, setRestaurantId] = useState("")
  const [restaurants, setRestaurants] = useState([])
  const [showRemoved, setShowRemoved] = useState(false)
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const [saving, setSaving] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [busyId, setBusyId] = useState("")
  const fileRef = useRef(null)
  const formTouched = useRef(false)

  const dirty = JSON.stringify(form) !== JSON.stringify(saved)

  const load = useCallback(async () => {
    setLoading(true)
    setFailed(false)
    try {
      const res = await adminAPI.getStore99({
        page,
        limit: LIMIT,
        ...(query ? { search: query } : {}),
        ...(restaurantId ? { restaurantId } : {}),
        ...(showRemoved ? { excluded: true } : {}),
      })
      const d = res?.data?.data || {}
      const s = toForm(d.store)
      setSaved(s)
      if (!formTouched.current) setForm(s)
      setOnShelf(d.stats?.onShelf ?? 0)
      setItems(d.items || [])
      setTotal(d.total || 0)
    } catch {
      toast.error("Could not load the 99 Store")
      setItems([])
      setFailed(true)
    }
    setLoading(false)
  }, [page, query, restaurantId, showRemoved])

  useEffect(() => { load() }, [load])

  useEffect(() => {
    adminAPI
      .getRestaurants({ limit: 1000 })
      .then((res) =>
        setRestaurants(
          (res?.data?.data?.restaurants || [])
            .map((r) => ({ id: String(r._id || r.id), name: r.restaurantName || r.name || "Restaurant" }))
            .sort((a, b) => a.name.localeCompare(b.name)),
        ),
      )
      .catch(() => {})
  }, [])

  const setField = (k, v) => {
    formTouched.current = true
    setForm((f) => ({ ...f, [k]: v }))
  }

  const onPickBanner = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ""
    if (!file || uploading) return
    if (!file.type.startsWith("image/")) return toast.error("Choose an image file")
    setUploading(true)
    try {
      const res = await uploadAPI.uploadMedia(file, { folder: "store99" })
      const payload = res?.data?.data || res?.data
      if (!payload?.url) throw new Error("no url")
      setField("banner", payload.url)
    } catch (err) {
      toast.error(apiMessage(err, "Could not upload the banner"))
    }
    setUploading(false)
  }

  const save = async (e) => {
    e.preventDefault()
    if (saving) return
    const name = form.name.trim()
    const maxPrice = Number(form.maxPrice)
    if (name.length < 2 || name.length > 60) return toast.error("Name must be 2 to 60 characters")
    if (!Number.isInteger(maxPrice) || maxPrice < 1 || maxPrice > 10000) return toast.error("Price ceiling must be a whole number from 1 to 10000")
    if (form.description.length > 300) return toast.error("Description can be at most 300 characters")
    setSaving(true)
    try {
      await adminAPI.saveStore99({ name, banner: form.banner.trim(), description: form.description.trim(), active: form.active, maxPrice })
      toast.success("99 Store saved")
      formTouched.current = false
      await load()
    } catch (err) {
      toast.error(apiMessage(err, "Could not save"))
    }
    setSaving(false)
  }

  const toggleExclusion = async (item) => {
    if (busyId) return
    const next = !item.excluded
    const ok = await confirmDialog(next ? `Remove "${item.name}" from the shelf?` : `Put "${item.name}" back on the shelf?`)
    if (!ok) return
    setBusyId(item.id)
    try {
      await adminAPI.setStore99Exclusion(item.id, next)
      toast.success(next ? "Removed from the shelf" : "Put back on the shelf")
      await load()
    } catch (err) {
      toast.error(apiMessage(err, "Could not update the dish"))
    }
    setBusyId("")
  }

  const pages = Math.max(1, Math.ceil(total / LIMIT))
  const chip = (text, cls) => <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${cls}`}>{text}</span>

  return (
    <div className="space-y-4 p-4 lg:p-6 bg-slate-50 min-h-screen">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Store 99 / value shelf</h1>
          <p className="text-sm text-slate-500">A shelf of dishes at a special price. You set the shelf and the price ceiling; restaurants choose their own dishes and prices.</p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-right">
          <div className="text-2xl font-bold text-slate-900">{onShelf}</div>
          <div className="text-xs text-slate-500">dishes on the shelf</div>
        </div>
      </div>

      <Card className="border border-slate-200 p-4">
        <form onSubmit={save} className="grid gap-4 md:grid-cols-2">
          <div>
            <label className="mb-1 block text-sm font-medium text-slate-700" htmlFor="s99-name">Shelf name</label>
            <input id="s99-name" value={form.name} onChange={(e) => setField("name", e.target.value)} maxLength={60} className={inputCls} />
          </div>
          <div>
            <label className="mb-1 block text-sm font-medium text-slate-700" htmlFor="s99-max">Price ceiling (₹)</label>
            <input id="s99-max" type="number" min={1} max={10000} step={1} value={form.maxPrice} onChange={(e) => setField("maxPrice", e.target.value)} className={inputCls} />
            <p className="mt-1 text-xs text-slate-500">Restaurants can set a special price up to this amount</p>
          </div>
          <div className="md:col-span-2">
            <label className="mb-1 block text-sm font-medium text-slate-700" htmlFor="s99-desc">Description</label>
            <textarea id="s99-desc" value={form.description} onChange={(e) => setField("description", e.target.value)} rows={2} maxLength={300} className={inputCls} />
          </div>
          <div>
            <span className="mb-1 block text-sm font-medium text-slate-700">Banner</span>
            <div className="flex items-center gap-3">
              {form.banner ? (
                <img src={form.banner} alt="Banner preview" className="h-16 w-32 rounded-lg border border-slate-200 object-cover" />
              ) : (
                <div className="flex h-16 w-32 items-center justify-center rounded-lg border border-dashed border-slate-300 text-xs text-slate-400">No banner</div>
              )}
              <div className="flex flex-col gap-1">
                <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={onPickBanner} />
                <button type="button" disabled={uploading} onClick={() => fileRef.current?.click()} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50">
                  {uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />} {form.banner ? "Change" : "Upload"}
                </button>
                {form.banner && <button type="button" onClick={() => setField("banner", "")} className="text-left text-xs text-red-600 underline">Remove banner</button>}
              </div>
            </div>
            <p className="mt-1 text-xs text-slate-500">{IMAGE_SIZES.store99Banner}</p>
          </div>
          <div className="flex items-center gap-3">
            <Switch checked={form.active} onCheckedChange={(v) => setField("active", v)} aria-label="Shelf active" />
            <span className="text-sm text-slate-700">{form.active ? "Active: customers can see the shelf" : "Inactive: hidden from customers"}</span>
          </div>
          <div className="md:col-span-2 flex items-center justify-end gap-3">
            {dirty && <span className="text-xs text-amber-600">Unsaved changes</span>}
            {dirty && <button type="button" onClick={() => { formTouched.current = false; setForm(saved) }} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700">Discard</button>}
            <button type="submit" disabled={!dirty || saving || uploading} className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
              {saving && <Loader2 className="h-4 w-4 animate-spin" />} Save
            </button>
          </div>
        </form>
      </Card>

      <div className="flex flex-col gap-2 md:flex-row md:items-center">
        <form onSubmit={(e) => { e.preventDefault(); setPage(1); setQuery(search.trim()) }} className="relative flex-1">
          <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search dishes" className={`${inputCls} pl-9`} />
        </form>
        <select value={restaurantId} onChange={(e) => { setPage(1); setRestaurantId(e.target.value) }} className={`${inputCls} md:w-56`} aria-label="Restaurant">
          <option value="">All restaurants</option>
          {restaurants.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
        </select>
        <label className="inline-flex items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" checked={showRemoved} onChange={(e) => { setPage(1); setShowRemoved(e.target.checked) }} /> Removed by admin
        </label>
        <button type="button" onClick={load} aria-label="Refresh" className="rounded-lg border border-slate-200 bg-white p-2 text-slate-600 hover:bg-slate-50">
          <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
        </button>
      </div>

      {loading ? (
        <div className="flex justify-center py-16"><Loader2 className="h-7 w-7 animate-spin text-blue-600" /></div>
      ) : failed ? (
        <Card className="border border-red-200 p-10 text-center text-sm text-red-700">
          Could not load dishes. <button type="button" onClick={load} className="font-semibold underline">Try again</button>
        </Card>
      ) : items.length === 0 ? (
        <Card className="border border-slate-200 p-10 text-center text-sm text-slate-500">{showRemoved ? "No dishes removed from the shelf." : "No dishes on the shelf yet."}</Card>
      ) : (
        <Card className="overflow-x-auto border border-slate-200">
          <table className="min-w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-2">Photo</th><th className="px-4 py-2">Dish</th><th className="px-4 py-2">Restaurant</th>
                <th className="px-4 py-2">Normal price</th><th className="px-4 py-2">Special price</th><th className="px-4 py-2">Shelf price</th>
                <th className="px-4 py-2">Status</th><th className="px-4 py-2 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.map((it) => (
                <tr key={it.id} className="align-middle">
                  <td className="px-4 py-2">
                    {it.image ? <img src={it.image} alt="" className="h-10 w-10 rounded-md object-cover" /> : <div className="h-10 w-10 rounded-md bg-slate-100" />}
                  </td>
                  <td className="px-4 py-2 font-medium text-slate-900">{it.name}</td>
                  <td className="px-4 py-2 text-slate-600">{it.restaurantName || it.restaurant?.name || "—"}</td>
                  <td className="px-4 py-2 text-slate-600">{money(it.normalPrice)}</td>
                  <td className="px-4 py-2 text-slate-600">{it.store99Price == null ? "Set by admin" : money(it.store99Price)}</td>
                  <td className="px-4 py-2 font-semibold text-slate-900">{money(it.shelfPrice)}</td>
                  <td className="px-4 py-2">
                    <div className="flex flex-wrap gap-1">
                      {it.overCeiling && chip("Over ceiling", "bg-amber-100 text-amber-800")}
                      {it.excluded && chip("Removed", "bg-red-50 text-red-700")}
                      {chip(it.approvalStatus || "approved", it.approvalStatus === "pending" ? "bg-amber-50 text-amber-700" : it.approvalStatus === "rejected" ? "bg-red-50 text-red-700" : "bg-emerald-50 text-emerald-700")}
                      {chip(it.isActive ? "Active" : "Inactive", it.isActive ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-600")}
                      {!it.isAvailable && chip("Unavailable", "bg-slate-100 text-slate-600")}
                    </div>
                  </td>
                  <td className="px-4 py-2 text-right">
                    <button type="button" disabled={busyId === it.id} onClick={() => toggleExclusion(it)} className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm font-semibold disabled:opacity-50 ${it.excluded ? "border-green-200 text-green-700 hover:bg-green-50" : "border-red-200 text-red-700 hover:bg-red-50"}`}>
                      {busyId === it.id ? <Loader2 className="h-4 w-4 animate-spin" /> : it.excluded ? <Undo2 className="h-4 w-4" /> : <Ban className="h-4 w-4" />}
                      {it.excluded ? "Put back" : "Remove from shelf"}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      {total > LIMIT && (
        <div className="flex items-center justify-between text-sm text-slate-600">
          <span>{total} dishes</span>
          <div className="flex items-center gap-2">
            <button type="button" disabled={page <= 1} onClick={() => setPage((p) => p - 1)} className="rounded-lg border border-slate-300 px-3 py-1.5 disabled:opacity-40">Previous</button>
            <span>Page {page} of {pages}</span>
            <button type="button" disabled={page >= pages} onClick={() => setPage((p) => p + 1)} className="rounded-lg border border-slate-300 px-3 py-1.5 disabled:opacity-40">Next</button>
          </div>
        </div>
      )}
    </div>
  )
}
