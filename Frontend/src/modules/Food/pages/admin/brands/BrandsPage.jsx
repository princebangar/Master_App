import { useCallback, useEffect, useState } from "react"
import { Link, useNavigate } from "react-router-dom"
import { Building2, ChevronRight, Loader2, Plus, RefreshCw, Search, Store, X } from "lucide-react"
import { toast } from "sonner"
import { adminAPI } from "@food/api"

/*
 * Brands: a business with several outlets ("Spice Garden" in Vijay Nagar and Palasia). Each outlet is an ordinary
 * restaurant with its own menu, wallet and orders; the brand groups them so the admin can run them together
 * (open/close all, one commission, copy a menu, compare outlets). A restaurant with no brand is standalone.
 */

const apiError = (err, fallback) => err?.response?.data?.message || fallback

const STATUS = [
  { key: "", label: "All" },
  { key: "active", label: "Active" },
  { key: "inactive", label: "Inactive" },
]

function CreateBrandDialog({ open, onClose, onCreated }) {
  const [form, setForm] = useState({ name: "", ownerName: "", ownerPhone: "", ownerEmail: "", description: "" })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")
  useEffect(() => {
    if (open) {
      setForm({ name: "", ownerName: "", ownerPhone: "", ownerEmail: "", description: "" })
      setError("")
    }
  }, [open])
  if (!open) return null

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }))
  const submit = async (e) => {
    e.preventDefault()
    if (saving) return
    if (form.name.trim().length < 2) return setError("Enter the brand name (at least 2 characters).")
    if (form.ownerPhone && !/^[0-9+\-\s()]{6,20}$/.test(form.ownerPhone)) return setError("Enter a valid phone number, or leave it blank.")
    setSaving(true)
    setError("")
    try {
      const body = Object.fromEntries(Object.entries(form).map(([k, v]) => [k, v.trim()]).filter(([, v]) => v !== ""))
      const res = await adminAPI.createBrand(body)
      toast.success(`Brand "${form.name.trim()}" created`)
      onCreated?.(res?.data?.data?.brand)
    } catch (err) {
      setError(apiError(err, "Could not create the brand"))
    }
    setSaving(false)
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4" role="dialog" aria-modal="true" aria-labelledby="new-brand-title">
      <form onSubmit={submit} className="w-full max-w-lg rounded-2xl bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-100 px-6 py-4">
          <h2 id="new-brand-title" className="text-base font-semibold text-slate-900">New brand</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"><X className="h-4 w-4" /></button>
        </div>
        <div className="space-y-4 px-6 py-5">
          <label className="block">
            <span className="text-sm font-medium text-slate-700">Brand name*</span>
            <input value={form.name} onChange={set("name")} maxLength={100} autoFocus placeholder="e.g. Spice Garden" className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none" />
          </label>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <label className="block">
              <span className="text-sm font-medium text-slate-700">Owner name</span>
              <input value={form.ownerName} onChange={set("ownerName")} maxLength={100} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none" />
            </label>
            <label className="block">
              <span className="text-sm font-medium text-slate-700">Owner phone</span>
              <input value={form.ownerPhone} onChange={set("ownerPhone")} maxLength={20} inputMode="tel" className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none" />
            </label>
          </div>
          <label className="block">
            <span className="text-sm font-medium text-slate-700">Owner email</span>
            <input value={form.ownerEmail} onChange={set("ownerEmail")} type="email" maxLength={254} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none" />
          </label>
          <label className="block">
            <span className="text-sm font-medium text-slate-700">Description</span>
            <textarea value={form.description} onChange={set("description")} rows={2} maxLength={500} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none" />
          </label>
          {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
          <p className="text-xs text-slate-500">After creating it, open the brand to add its outlets.</p>
        </div>
        <div className="flex justify-end gap-2 border-t border-slate-100 px-6 py-4">
          <button type="button" onClick={onClose} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">Cancel</button>
          <button type="submit" disabled={saving} className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-60">
            {saving && <Loader2 className="h-4 w-4 animate-spin" />} Create brand
          </button>
        </div>
      </form>
    </div>
  )
}

export default function BrandsPage() {
  const navigate = useNavigate()
  const [rows, setRows] = useState([])
  const [counts, setCounts] = useState({ active: 0, inactive: 0, all: 0 })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const [status, setStatus] = useState("")
  const [search, setSearch] = useState("")
  const [query, setQuery] = useState("")
  const [creating, setCreating] = useState(false)

  useEffect(() => {
    const t = setTimeout(() => setQuery(search.trim()), 300)
    return () => clearTimeout(t)
  }, [search])

  const load = useCallback(async () => {
    setLoading(true)
    setError("")
    try {
      const res = await adminAPI.getBrands({ limit: 200, ...(status ? { status } : {}), ...(query ? { search: query } : {}) })
      const d = res?.data?.data || {}
      setRows(d.brands || [])
      setCounts(d.counts || { active: 0, inactive: 0, all: 0 })
    } catch (err) {
      setError(apiError(err, "Could not load brands"))
      setRows([])
    }
    setLoading(false)
  }, [status, query])

  useEffect(() => {
    load()
  }, [load])

  return (
    <div className="space-y-5 p-4 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">Brands &amp; Outlets</h1>
          <p className="mt-1 max-w-2xl text-sm text-slate-500">
            A brand groups the outlets of one business. Each outlet keeps its own menu, orders and wallet; here you run them together.
          </p>
        </div>
        <button onClick={() => setCreating(true)} className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800">
          <Plus className="h-4 w-4" /> New brand
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <div className="flex rounded-lg border border-slate-200 bg-white p-1">
          {STATUS.map((s) => (
            <button key={s.key} onClick={() => setStatus(s.key)} aria-pressed={status === s.key}
              className={`rounded-md px-3 py-1.5 text-sm font-medium ${status === s.key ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-100"}`}>
              {s.label} <span className="ml-1 text-xs opacity-70">{s.key === "" ? counts.all : counts[s.key] ?? 0}</span>
            </button>
          ))}
        </div>
        <label className="relative min-w-[240px] flex-1">
          <span className="sr-only">Search brands</span>
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by brand, owner or phone" className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm focus:border-slate-900 focus:outline-none" />
        </label>
        <button onClick={load} aria-label="Refresh" className="rounded-lg border border-slate-300 bg-white p-2 text-slate-600 hover:bg-slate-50"><RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} /></button>
      </div>

      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
        {loading && rows.length === 0 ? (
          <div className="flex items-center justify-center py-16 text-sm text-slate-500"><Loader2 className="mr-2 h-4 w-4 animate-spin" /> Loading brands</div>
        ) : error ? (
          <div className="py-16 text-center">
            <p className="text-sm text-red-600">{error}</p>
            <button onClick={load} className="mt-3 rounded-lg border border-slate-300 px-3 py-1.5 text-sm hover:bg-slate-50">Try again</button>
          </div>
        ) : rows.length === 0 ? (
          <div className="py-16 text-center">
            <Building2 className="mx-auto h-8 w-8 text-slate-300" />
            <p className="mt-2 text-sm font-medium text-slate-800">{query || status ? "No brand matches these filters" : "No brands yet"}</p>
            <p className="mt-1 text-sm text-slate-500">{query || status ? "Clear the search or pick another status." : "Create a brand, then add its outlets."}</p>
          </div>
        ) : (
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-5 py-3">Brand</th>
                <th className="px-5 py-3">Owner</th>
                <th className="px-5 py-3">Outlets</th>
                <th className="px-5 py-3">Status</th>
                <th className="px-5 py-3" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((b) => (
                <tr key={b.id} className="cursor-pointer hover:bg-slate-50" onClick={() => navigate(`/admin/food/brands/${b.id}`)}>
                  <td className="px-5 py-3">
                    <div className="flex items-center gap-3">
                      {b.logo ? <img src={b.logo} alt="" className="h-9 w-9 rounded-lg border border-slate-200 object-cover" /> : <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-slate-100 text-slate-500"><Store className="h-4 w-4" /></span>}
                      <div>
                        <Link to={`/admin/food/brands/${b.id}`} onClick={(e) => e.stopPropagation()} className="font-semibold text-slate-900 hover:underline">{b.name}</Link>
                        {b.description && <p className="max-w-xs truncate text-xs text-slate-500">{b.description}</p>}
                      </div>
                    </div>
                  </td>
                  <td className="px-5 py-3 text-slate-600">{b.ownerName || "—"}<div className="text-xs text-slate-400">{b.ownerPhone}</div></td>
                  <td className="px-5 py-3">
                    <span className="font-semibold text-slate-900">{b.outlets?.total ?? 0}</span>
                    <span className="ml-2 text-xs text-slate-500">{b.outlets?.open ?? 0} open · {b.outlets?.pending ?? 0} waiting</span>
                  </td>
                  <td className="px-5 py-3">
                    <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${b.status === "active" ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-600"}`}>{b.status === "active" ? "Active" : "Inactive"}</span>
                  </td>
                  <td className="px-5 py-3 text-right text-slate-400"><ChevronRight className="inline h-4 w-4" /></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <CreateBrandDialog open={creating} onClose={() => setCreating(false)} onCreated={(b) => { setCreating(false); if (b?.id) navigate(`/admin/food/brands/${b.id}`); else load() }} />
    </div>
  )
}
