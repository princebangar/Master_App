import { useCallback, useEffect, useRef, useState } from "react"
import { Loader2, Pencil, Plus, RefreshCw, Search, Tags, Trash2, Upload, X } from "lucide-react"
import { toast } from "sonner"
import { adminAPI, uploadAPI } from "@food/api"
import { Switch } from "@food/components/ui/switch"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@food/components/ui/dialog"
import { confirmDialog } from "@/core/components/confirm/confirmDialog"
import { IMAGE_SIZES } from "@food/constants/imageSizes"

/*
 * Item brands: the make a dish is sold under ("Amul", "Coca-Cola", "Lay's"). The admin keeps the list here; every dish form (this panel
 * and the restaurant app) offers it as a Brand dropdown, and the customer app shows "Shop by brand". This is NOT the restaurant Brands page
 * (that groups outlets of one business).
 */

const apiError = (err, fallback) => err?.response?.data?.message || fallback
const STATUS = [
  { key: "", label: "All" },
  { key: "active", label: "Active" },
  { key: "inactive", label: "Inactive" },
]
const blank = () => ({ name: "", description: "", logo: "", sortOrder: "0", active: true })

function BrandDialog({ open, brand, onClose, onSaved }) {
  const [form, setForm] = useState(blank())
  const [saving, setSaving] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [error, setError] = useState("")
  const fileRef = useRef(null)
  useEffect(() => {
    if (!open) return
    setError("")
    setForm(brand ? {
      name: brand.name || "", description: brand.description || "", logo: brand.logo || "",
      sortOrder: String(brand.sortOrder ?? 0), active: brand.status !== "inactive",
    } : blank())
  }, [open, brand])

  const pickLogo = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ""
    if (!file) return
    setUploading(true)
    setError("")
    try {
      const res = await uploadAPI.uploadMedia(file, { folder: "item-brands" })
      const url = res?.data?.data?.url || res?.data?.url
      if (!url) throw new Error("no url")
      setForm((f) => ({ ...f, logo: url }))
    } catch (err) {
      setError(apiError(err, "Could not upload the logo. Try a smaller picture."))
    } finally {
      setUploading(false)
    }
  }

  const submit = async (e) => {
    e.preventDefault()
    if (saving || uploading) return
    const name = form.name.trim()
    if (name.length < 2) return setError("Enter the brand name (at least 2 characters).")
    const sortOrder = Number.parseInt(form.sortOrder, 10)
    if (!Number.isFinite(sortOrder)) return setError("Enter the order as a whole number (0 is first).")
    setSaving(true)
    setError("")
    const body = { name, description: form.description.trim(), logo: form.logo, sortOrder, status: form.active ? "active" : "inactive" }
    try {
      const res = brand ? await adminAPI.updateItemBrand(brand.id, body) : await adminAPI.createItemBrand(body)
      toast.success(brand ? "Brand updated" : "Brand created")
      onSaved(res?.data?.data?.brand)
    } catch (err) {
      setError(apiError(err, "Could not save the brand. Please try again."))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o && !saving) onClose() }}>
      <DialogContent className="max-w-md bg-white">
        <DialogHeader><DialogTitle>{brand ? "Edit brand" : "Add brand"}</DialogTitle></DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">Brand name</label>
            <input autoFocus type="text" maxLength={80} value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
              placeholder="e.g. Amul" className="w-full px-3 py-2.5 border border-slate-300 rounded-lg text-sm bg-white" />
          </div>
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">Logo (optional)</label>
            <div className="flex items-center gap-3">
              <div className="h-14 w-14 rounded-lg border border-slate-200 bg-slate-50 flex items-center justify-center overflow-hidden">
                {form.logo ? <img src={form.logo} alt="" className="h-full w-full object-contain" /> : <Tags className="h-6 w-6 text-slate-300" />}
              </div>
              <button type="button" onClick={() => fileRef.current?.click()} disabled={uploading}
                className="inline-flex items-center gap-2 px-3 py-2 border border-slate-300 rounded-lg text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-60">
                {uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
                {form.logo ? "Change" : "Upload"}
              </button>
              {form.logo ? (
                <button type="button" onClick={() => setForm((f) => ({ ...f, logo: "" }))} className="text-sm text-slate-500 hover:text-red-600">Remove</button>
              ) : null}
              <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={pickLogo} />
            </div>
            <p className="mt-1 text-xs text-slate-500">{IMAGE_SIZES.brandLogo}</p>
          </div>
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">Description (optional)</label>
            <input type="text" maxLength={300} value={form.description} onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
              className="w-full px-3 py-2.5 border border-slate-300 rounded-lg text-sm bg-white" />
          </div>
          <div className="grid grid-cols-2 gap-3 items-end">
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">Order (0 shows first)</label>
              <input type="number" step="1" value={form.sortOrder} onChange={(e) => setForm((f) => ({ ...f, sortOrder: e.target.value }))}
                className="w-full px-3 py-2.5 border border-slate-300 rounded-lg text-sm bg-white" />
            </div>
            <label className="flex items-center justify-between gap-3 px-3 py-2.5 border border-slate-200 rounded-lg text-sm text-slate-700">
              Active
              <Switch checked={form.active} onCheckedChange={(v) => setForm((f) => ({ ...f, active: v }))} />
            </label>
          </div>
          {error ? <p role="alert" className="text-sm text-red-600">{error}</p> : null}
          <div className="flex justify-end gap-2 pt-1">
            <button type="button" onClick={onClose} disabled={saving} className="px-4 py-2 rounded-lg border border-slate-300 text-sm text-slate-700 hover:bg-slate-50">Cancel</button>
            <button type="submit" disabled={saving || uploading} className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-slate-900 text-white text-sm font-medium hover:bg-slate-800 disabled:opacity-60">
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              {brand ? "Save changes" : "Add brand"}
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export default function ItemBrands() {
  const [brands, setBrands] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const [search, setSearch] = useState("")
  const [status, setStatus] = useState("")
  const [dialog, setDialog] = useState({ open: false, brand: null })
  const [busyId, setBusyId] = useState("")

  const load = useCallback(async () => {
    setLoading(true)
    setError("")
    try {
      const res = await adminAPI.getItemBrands({ search: search.trim() || undefined, status: status || undefined, limit: 200 })
      setBrands(res?.data?.data?.brands || [])
    } catch (err) {
      setError(apiError(err, "Could not load the brands."))
    } finally {
      setLoading(false)
    }
  }, [search, status])

  useEffect(() => {
    const t = setTimeout(load, 250)
    return () => clearTimeout(t)
  }, [load])

  const toggle = async (b, next) => {
    if (busyId) return
    setBusyId(b.id)
    try {
      await adminAPI.updateItemBrand(b.id, { status: next ? "active" : "inactive" })
      setBrands((list) => list.map((x) => (x.id === b.id ? { ...x, status: next ? "active" : "inactive" } : x)))
    } catch (err) {
      toast.error(apiError(err, "Could not change the brand."))
    } finally {
      setBusyId("")
    }
  }

  const remove = async (b) => {
    if (busyId) return
    if (!(await confirmDialog(`Remove the brand "${b.name}"? This cannot be undone.`))) return
    setBusyId(b.id)
    try {
      await adminAPI.deleteItemBrand(b.id)
      toast.success("Brand removed")
      setBrands((list) => list.filter((x) => x.id !== b.id))
    } catch (err) {
      // a brand that dishes still use is refused with how many; the message says to switch it off instead
      toast.error(apiError(err, "Could not remove the brand."))
    } finally {
      setBusyId("")
    }
  }

  return (
    <div className="p-4 lg:p-6 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">Item brands</h1>
          <p className="text-sm text-slate-500">The makes a dish is sold under. They appear in the Brand dropdown of every dish form and in "Shop by brand" on the customer app.</p>
        </div>
        <button type="button" onClick={() => setDialog({ open: true, brand: null })}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-slate-900 text-white text-sm font-medium hover:bg-slate-800">
          <Plus className="h-4 w-4" /> Add brand
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <div className="relative">
          <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input type="text" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search brands"
            className="pl-9 pr-3 py-2 w-64 border border-slate-300 rounded-lg text-sm bg-white" />
        </div>
        <div className="inline-flex rounded-lg border border-slate-200 overflow-hidden">
          {STATUS.map((s) => (
            <button key={s.key} type="button" onClick={() => setStatus(s.key)}
              className={`px-3 py-2 text-sm ${status === s.key ? "bg-slate-900 text-white" : "bg-white text-slate-700 hover:bg-slate-50"}`}>{s.label}</button>
          ))}
        </div>
        <button type="button" onClick={load} className="p-2 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50" aria-label="Refresh">
          <RefreshCw className="h-4 w-4" />
        </button>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {loading ? (
          <div className="p-10 flex justify-center"><Loader2 className="h-6 w-6 animate-spin text-slate-400" /></div>
        ) : error ? (
          <div className="p-10 text-center">
            <p className="text-sm text-red-600 mb-3">{error}</p>
            <button type="button" onClick={load} className="px-4 py-2 rounded-lg border border-slate-300 text-sm">Try again</button>
          </div>
        ) : brands.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500">
            {search || status ? "No brand matches." : "No brands yet. Add the first one, then pick it on a dish."}
          </div>
        ) : (
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-slate-500">
              <tr>
                <th className="text-left font-medium px-4 py-3">Brand</th>
                <th className="text-left font-medium px-4 py-3">Dishes</th>
                <th className="text-left font-medium px-4 py-3">Order</th>
                <th className="text-left font-medium px-4 py-3">Active</th>
                <th className="text-right font-medium px-4 py-3">Actions</th>
              </tr>
            </thead>
            <tbody>
              {brands.map((b) => (
                <tr key={b.id} className="border-t border-slate-100">
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-3">
                      <div className="h-10 w-10 rounded-lg border border-slate-200 bg-slate-50 flex items-center justify-center overflow-hidden shrink-0">
                        {b.logo ? <img src={b.logo} alt="" className="h-full w-full object-contain" /> : <Tags className="h-5 w-5 text-slate-300" />}
                      </div>
                      <div className="min-w-0">
                        <div className="font-medium text-slate-900 truncate">{b.name}</div>
                        {b.description ? <div className="text-xs text-slate-500 truncate max-w-xs">{b.description}</div> : null}
                      </div>
                    </div>
                  </td>
                  <td className="px-4 py-3 text-slate-700">{b.dishCount ?? 0}</td>
                  <td className="px-4 py-3 text-slate-700">{b.sortOrder ?? 0}</td>
                  <td className="px-4 py-3"><Switch checked={b.status !== "inactive"} disabled={busyId === b.id} onCheckedChange={(v) => toggle(b, v)} /></td>
                  <td className="px-4 py-3">
                    <div className="flex justify-end gap-1">
                      <button type="button" onClick={() => setDialog({ open: true, brand: b })} className="p-2 rounded-lg text-slate-600 hover:bg-slate-100" aria-label={`Edit ${b.name}`}><Pencil className="h-4 w-4" /></button>
                      <button type="button" onClick={() => remove(b)} disabled={busyId === b.id} className="p-2 rounded-lg text-red-600 hover:bg-red-50 disabled:opacity-50" aria-label={`Remove ${b.name}`}><Trash2 className="h-4 w-4" /></button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <BrandDialog open={dialog.open} brand={dialog.brand} onClose={() => setDialog({ open: false, brand: null })}
        onSaved={() => { setDialog({ open: false, brand: null }); load() }} />
    </div>
  )
}
