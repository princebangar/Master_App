import { useCallback, useEffect, useRef, useState } from "react"
import { Loader2, Pencil, Plus, Shapes, Trash2, Upload } from "lucide-react"
import { toast } from "sonner"
import { uploadAPI } from "@food/api"
import { Switch } from "@food/components/ui/switch"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@food/components/ui/dialog"
import { confirmDialog } from "@/core/components/confirm/confirmDialog"
import { svAdmin, apiError } from "./api"
import { Card, Field, ListState, PageHeader, Toolbar, btnGhost, btnPrimary, inputCls } from "./common"
import { IMAGE_SIZES } from "@food/constants/imageSizes"

/* Service categories ("AC Repair", "Plumbing"). A category with services cannot be removed: switch it off instead. */

const blank = () => ({ name: "", description: "", image: "", sortOrder: "0", active: true })

function CategoryDialog({ open, category, onClose, onSaved }) {
  const [form, setForm] = useState(blank())
  const [saving, setSaving] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [error, setError] = useState("")
  const fileRef = useRef(null)
  useEffect(() => {
    if (!open) return
    setError("")
    setForm(category ? {
      name: category.name || "", description: category.description || "", image: category.image || "",
      sortOrder: String(category.sortOrder ?? 0), active: category.status !== "inactive",
    } : blank())
  }, [open, category])

  const pickImage = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ""
    if (!file) return
    setUploading(true)
    setError("")
    try {
      const res = await uploadAPI.uploadMedia(file, { folder: "services/categories" })
      const url = res?.data?.data?.url || res?.data?.url
      if (!url) throw new Error("no url")
      setForm((f) => ({ ...f, image: url }))
    } catch (err) {
      setError(apiError(err, "Could not upload the picture. Try a smaller one."))
    } finally {
      setUploading(false)
    }
  }

  const submit = async (e) => {
    e.preventDefault()
    if (saving || uploading) return
    const name = form.name.trim()
    if (name.length < 2) return setError("Enter the category name (at least 2 characters).")
    const sortOrder = Number.parseInt(form.sortOrder, 10)
    if (!Number.isFinite(sortOrder)) return setError("Enter the order as a whole number (0 is first).")
    setSaving(true)
    setError("")
    const body = { name, description: form.description.trim(), image: form.image, sortOrder, status: form.active ? "active" : "inactive" }
    try {
      if (category) await svAdmin.categories.update(category.id, body)
      else await svAdmin.categories.create(body)
      toast.success(category ? "Category updated" : "Category created")
      onSaved()
    } catch (err) {
      setError(apiError(err, "Could not save the category. Please try again."))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o && !saving) onClose() }}>
      <DialogContent className="max-w-md bg-white p-6 sm:p-7">
        <DialogHeader className="mb-4 pr-8"><DialogTitle>{category ? "Edit category" : "Add category"}</DialogTitle></DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <Field label="Name">
            <input autoFocus type="text" maxLength={80} value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} placeholder="e.g. AC Repair" className={inputCls} />
          </Field>
          <Field label="Picture (optional)" hint={IMAGE_SIZES.serviceCategory}>
            <div className="flex items-center gap-3">
              <div className="h-14 w-14 rounded-lg border border-slate-200 bg-slate-50 flex items-center justify-center overflow-hidden">
                {form.image ? <img src={form.image} alt="" className="h-full w-full object-cover" /> : <Shapes className="h-6 w-6 text-slate-300" />}
              </div>
              <button type="button" onClick={() => fileRef.current?.click()} disabled={uploading} className={`${btnGhost} inline-flex items-center gap-2`}>
                {uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
                {form.image ? "Change" : "Upload"}
              </button>
              {form.image ? <button type="button" onClick={() => setForm((f) => ({ ...f, image: "" }))} className="text-sm text-slate-500 hover:text-red-600">Remove</button> : null}
              <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={pickImage} />
            </div>
          </Field>
          <Field label="Description (optional)">
            <input type="text" maxLength={300} value={form.description} onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))} className={inputCls} />
          </Field>
          <div className="grid grid-cols-2 gap-3 items-end">
            <Field label="Order (0 shows first)">
              <input type="number" step="1" value={form.sortOrder} onChange={(e) => setForm((f) => ({ ...f, sortOrder: e.target.value }))} className={inputCls} />
            </Field>
            <label className="flex items-center justify-between gap-3 px-3 py-2.5 border border-slate-200 rounded-lg text-sm text-slate-700">
              Active
              <Switch checked={form.active} onCheckedChange={(v) => setForm((f) => ({ ...f, active: v }))} />
            </label>
          </div>
          {error ? <p role="alert" className="text-sm text-red-600">{error}</p> : null}
          <div className="flex justify-end gap-2 pt-1">
            <button type="button" onClick={onClose} disabled={saving} className={btnGhost}>Cancel</button>
            <button type="submit" disabled={saving || uploading} className={btnPrimary}>
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              {category ? "Save changes" : "Add category"}
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export default function Categories() {
  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const [search, setSearch] = useState("")
  const [status, setStatus] = useState("")
  const [dialog, setDialog] = useState({ open: false, category: null })
  const [busyId, setBusyId] = useState("")

  const load = useCallback(async () => {
    setLoading(true)
    setError("")
    try {
      const res = await svAdmin.categories.list({ search: search.trim() || undefined, status: status || undefined, limit: 200 })
      setRows(res?.data?.data?.categories || [])
    } catch (err) {
      setError(apiError(err, "Could not load the categories."))
    } finally {
      setLoading(false)
    }
  }, [search, status])

  useEffect(() => {
    const t = setTimeout(load, 250)
    return () => clearTimeout(t)
  }, [load])

  const toggle = async (c, next) => {
    if (busyId) return
    setBusyId(c.id)
    try {
      await svAdmin.categories.update(c.id, { status: next ? "active" : "inactive" })
      setRows((list) => list.map((x) => (x.id === c.id ? { ...x, status: next ? "active" : "inactive" } : x)))
    } catch (err) {
      toast.error(apiError(err, "Could not change the category."))
    } finally {
      setBusyId("")
    }
  }

  const remove = async (c) => {
    if (busyId) return
    if (!(await confirmDialog(`Remove the category "${c.name}"? This cannot be undone.`))) return
    setBusyId(c.id)
    try {
      await svAdmin.categories.remove(c.id)
      toast.success("Category removed")
      setRows((list) => list.filter((x) => x.id !== c.id))
    } catch (err) {
      toast.error(apiError(err, "Could not remove the category."))
    } finally {
      setBusyId("")
    }
  }

  return (
    <div className="p-4 lg:p-6 space-y-4">
      <PageHeader title="Categories" subtitle="Groups of services, like AC Repair or Plumbing. Customers pick a category first, then a service."
        action={<button type="button" onClick={() => setDialog({ open: true, category: null })} className={btnPrimary}><Plus className="h-4 w-4" /> Add category</button>} />
      <Toolbar search={search} onSearch={setSearch} status={status} onStatus={setStatus} onRefresh={load} placeholder="Search categories" />
      <Card>
        <ListState loading={loading} error={error} onRetry={load} empty={rows.length === 0} emptyText={search || status ? "No category matches." : "No categories yet. Add the first one, then add services in it."}>
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-slate-500">
              <tr>
                <th className="text-left font-medium px-4 py-3">Category</th>
                <th className="text-left font-medium px-4 py-3">Services</th>
                <th className="text-left font-medium px-4 py-3">Order</th>
                <th className="text-left font-medium px-4 py-3">Active</th>
                <th className="text-right font-medium px-4 py-3">Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((c) => (
                <tr key={c.id} className="border-t border-slate-100">
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-3">
                      <div className="h-10 w-10 rounded-lg border border-slate-200 bg-slate-50 flex items-center justify-center overflow-hidden shrink-0">
                        {c.image ? <img src={c.image} alt="" className="h-full w-full object-cover" /> : <Shapes className="h-5 w-5 text-slate-300" />}
                      </div>
                      <div className="min-w-0">
                        <div className="font-medium text-slate-900 truncate">{c.name}</div>
                        {c.description ? <div className="text-xs text-slate-500 truncate max-w-xs">{c.description}</div> : null}
                      </div>
                    </div>
                  </td>
                  <td className="px-4 py-3 text-slate-700">{c.serviceCount ?? 0}</td>
                  <td className="px-4 py-3 text-slate-700">{c.sortOrder ?? 0}</td>
                  <td className="px-4 py-3"><Switch checked={c.status !== "inactive"} disabled={busyId === c.id} onCheckedChange={(v) => toggle(c, v)} /></td>
                  <td className="px-4 py-3">
                    <div className="flex justify-end gap-1">
                      <button type="button" onClick={() => setDialog({ open: true, category: c })} className="p-2 rounded-lg text-slate-600 hover:bg-slate-100" aria-label={`Edit ${c.name}`}><Pencil className="h-4 w-4" /></button>
                      <button type="button" onClick={() => remove(c)} disabled={busyId === c.id} className="p-2 rounded-lg text-red-600 hover:bg-red-50 disabled:opacity-50" aria-label={`Remove ${c.name}`}><Trash2 className="h-4 w-4" /></button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ListState>
      </Card>
      <CategoryDialog open={dialog.open} category={dialog.category} onClose={() => setDialog({ open: false, category: null })}
        onSaved={() => { setDialog({ open: false, category: null }); load() }} />
    </div>
  )
}
