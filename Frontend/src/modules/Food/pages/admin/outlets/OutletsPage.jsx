import { useCallback, useEffect, useRef, useState } from "react"
import { Link, useNavigate } from "react-router-dom"
import { Loader2, Pencil, Plus, RefreshCw, Search, Store } from "lucide-react"
import { toast } from "sonner"
import { adminAPI } from "@food/api"
import { confirmDialog } from "@/core/components/confirm/confirmDialog"

/*
 * Every outlet (a restaurant under a brand), one row each. Two switches per row:
 *   Active  the admin's: an inactive outlet is closed and cannot go online;
 *   Online  the owner's "open now", which the admin can also flip (needs an approved, active outlet).
 */

const PAGE_SIZE = 20
const apiMessage = (err, fallback) => err?.response?.data?.message || err?.message || fallback

const STATUS_STYLE = {
  approved: "bg-emerald-50 text-emerald-700",
  pending: "bg-amber-50 text-amber-700",
  rejected: "bg-red-50 text-red-700",
}

function Toggle({ checked, onChange, disabled, label, title }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      title={title}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${checked ? "bg-emerald-500" : "bg-slate-300"}`}
    >
      <span className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${checked ? "translate-x-5" : "translate-x-0.5"}`} />
    </button>
  )
}

const selectCls = "rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"

export default function OutletsPage() {
  const navigate = useNavigate()
  const [rows, setRows] = useState([])
  const [counts, setCounts] = useState(null)
  const [meta, setMeta] = useState({ total: 0, totalPages: 1 })
  const [brands, setBrands] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const [page, setPage] = useState(1)
  const [brandId, setBrandId] = useState("")
  const [online, setOnline] = useState("")
  const [active, setActive] = useState("")
  const [searchText, setSearchText] = useState("")
  const [search, setSearch] = useState("")
  const [busy, setBusy] = useState({}) // outlet id -> true while one of its switches is saving
  const seq = useRef(0)

  useEffect(() => {
    const t = setTimeout(() => { setSearch(searchText.trim()); setPage(1) }, 350)
    return () => clearTimeout(t)
  }, [searchText])

  useEffect(() => {
    adminAPI.getBrands({ limit: 200 }).then((r) => setBrands(r?.data?.data?.brands || [])).catch(() => setBrands([]))
  }, [])

  const load = useCallback(async () => {
    const mine = ++seq.current // a slow, older answer must not replace a newer one
    setLoading(true)
    setError("")
    try {
      const res = await adminAPI.getOutlets({ page, limit: PAGE_SIZE, ...(brandId ? { brandId } : {}), ...(online ? { online } : {}), ...(active ? { active } : {}), ...(search ? { search } : {}) })
      if (mine !== seq.current) return
      const d = res?.data?.data || {}
      setRows(d.outlets || [])
      setCounts(d.counts || null)
      setMeta(d.meta || { total: d.total || 0, totalPages: 1 })
    } catch (err) {
      if (mine !== seq.current) return
      setError(apiMessage(err, "Could not load the outlets"))
    }
    if (mine === seq.current) setLoading(false)
  }, [page, brandId, online, active, search])
  useEffect(() => { load() }, [load])

  const patchRow = (outlet) => setRows((list) => list.map((r) => (r.id === outlet.id ? { ...r, ...outlet } : r)))

  const run = async (row, call, done) => {
    if (busy[row.id]) return
    setBusy((b) => ({ ...b, [row.id]: true }))
    try {
      const res = await call()
      patchRow(res?.data?.data?.outlet || {})
      toast.success(done)
      // Counts and an active filter change with the switch; refresh quietly.
      adminAPI.getOutlets({ page, limit: PAGE_SIZE, ...(brandId ? { brandId } : {}), ...(online ? { online } : {}), ...(active ? { active } : {}), ...(search ? { search } : {}) })
        .then((r) => { setCounts(r?.data?.data?.counts || null); if (online || active) { setRows(r?.data?.data?.outlets || []); setMeta(r?.data?.data?.meta || meta) } })
        .catch(() => {})
    } catch (err) {
      toast.error(apiMessage(err, "Could not change this outlet"))
    }
    setBusy((b) => { const n = { ...b }; delete n[row.id]; return n })
  }

  const setActiveFor = async (row, value) => {
    if (!value && !await confirmDialog(`Make ${row.name} inactive? It goes offline now and its owner cannot take orders until you activate it again.`)) return
    run(row, () => adminAPI.setOutletActive(row.id, value), value ? "Outlet activated" : "Outlet deactivated")
  }
  const setOnlineFor = (row, value) => run(row, () => adminAPI.setOutletAvailability(row.id, value), value ? "Outlet is online" : "Outlet is offline")

  const filtered = Boolean(brandId || online || active || search)
  const stat = (label, value, tone) => (
    <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <p className="text-xs font-medium text-slate-500">{label}</p>
      <p className={`text-2xl font-bold ${tone}`}>{counts ? value : "–"}</p>
    </div>
  )

  return (
    <div className="h-full overflow-y-auto bg-slate-50 p-4 lg:p-6">
      <div className="mx-auto max-w-7xl space-y-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <h1 className="text-2xl font-bold text-slate-900">Outlets</h1>
          <Link to="/admin/food/outlets/add" className="inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-700">
            <Plus className="h-4 w-4" /> Add outlet
          </Link>
        </div>

        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {stat("Online now", counts?.online, "text-emerald-600")}
          {stat("Offline", counts?.offline, "text-slate-700")}
          {stat("Active", counts?.active, "text-slate-900")}
          {stat("Inactive", counts?.inactive, "text-red-600")}
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <div className="relative min-w-[220px] flex-1">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input value={searchText} onChange={(e) => setSearchText(e.target.value)} placeholder="Search by name, code (OUT-001), phone or city"
                className="w-full rounded-lg border border-slate-300 py-2.5 pl-10 pr-3 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
            </div>
            <select value={brandId} onChange={(e) => { setBrandId(e.target.value); setPage(1) }} className={selectCls} aria-label="Restaurant">
              <option value="">All restaurants</option>
              {brands.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
            <select value={online} onChange={(e) => { setOnline(e.target.value); setPage(1) }} className={selectCls} aria-label="Online or offline">
              <option value="">Online and offline</option>
              <option value="online">Online</option>
              <option value="offline">Offline</option>
            </select>
            <select value={active} onChange={(e) => { setActive(e.target.value); setPage(1) }} className={selectCls} aria-label="Active or inactive">
              <option value="">Active and inactive</option>
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
            </select>
            {filtered && (
              <button type="button" onClick={() => { setBrandId(""); setOnline(""); setActive(""); setSearchText(""); setSearch(""); setPage(1) }} className="text-sm font-medium text-blue-600 hover:underline">Clear filters</button>
            )}
          </div>

          <div className="overflow-x-auto">
            {error ? (
              <div className="py-16 text-center">
                <p className="font-semibold text-red-600">{error}</p>
                <button type="button" onClick={load} className="mt-4 inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white"><RefreshCw className="h-4 w-4" /> Try again</button>
              </div>
            ) : loading && rows.length === 0 ? (
              <div className="space-y-3 py-2" aria-busy="true">
                {Array.from({ length: 6 }).map((_, i) => <div key={i} className="h-12 animate-pulse rounded-lg bg-slate-100" />)}
              </div>
            ) : rows.length === 0 ? (
              <div className="py-16 text-center text-slate-500">
                <Store className="mx-auto mb-3 h-10 w-10 text-slate-300" />
                <p className="font-medium text-slate-700">{filtered ? "No outlet matches these filters" : "No outlets yet"}</p>
                {!filtered && <Link to="/admin/food/outlets/add" className="mt-3 inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white"><Plus className="h-4 w-4" /> Add the first outlet</Link>}
              </div>
            ) : (
              <table className={`w-full text-left text-sm ${loading ? "opacity-60" : ""}`}>
                <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-bold uppercase tracking-wider text-slate-600">
                  <tr>
                    <th className="px-4 py-3">Code</th><th className="px-4 py-3">Outlet</th><th className="px-4 py-3">Restaurant</th><th className="px-4 py-3">Zone</th>
                    <th className="px-4 py-3">Owner</th><th className="px-4 py-3">Approval</th><th className="px-4 py-3">Active</th><th className="px-4 py-3">Online</th><th className="px-4 py-3" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {rows.map((r) => {
                    const saving = Boolean(busy[r.id])
                    const online_ = r.isActive && r.isAcceptingOrders
                    return (
                      <tr key={r.id} className="hover:bg-slate-50">
                        <td className="whitespace-nowrap px-4 py-3 font-mono text-xs text-slate-600">{r.outletCode || "–"}</td>
                        <td className="px-4 py-3"><button type="button" onClick={() => navigate(`/admin/food/outlets/edit/${r.id}`)} className="text-left font-semibold text-slate-900 hover:underline">{r.outletName || r.name}</button>
                          <div className="text-xs text-slate-500">{[r.area, r.city].filter(Boolean).join(", ")}</div></td>
                        <td className="px-4 py-3 text-slate-700">{r.brandName || "–"}</td>
                        <td className="px-4 py-3 text-slate-700">{r.zone || "–"}</td>
                        <td className="px-4 py-3 text-slate-700">{r.ownerName}<div className="text-xs text-slate-500">{r.ownerPhone}</div></td>
                        <td className="px-4 py-3"><span className={`rounded-full px-2.5 py-1 text-xs font-medium capitalize ${STATUS_STYLE[r.status] || "bg-slate-100 text-slate-700"}`}>{r.status}</span></td>
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2">
                            <Toggle checked={r.isActive} onChange={(v) => setActiveFor(r, v)} disabled={saving} label={`Active: ${r.name}`} />
                            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin text-slate-400" />}
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <Toggle checked={online_} onChange={(v) => setOnlineFor(r, v)} disabled={saving || !r.isActive || r.status !== "approved"} label={`Online: ${r.name}`}
                            title={r.status !== "approved" ? "Available once approved" : !r.isActive ? "Inactive outlets are always offline" : ""} />
                        </td>
                        <td className="px-4 py-3 text-right">
                          <Link to={`/admin/food/outlets/edit/${r.id}`} aria-label={`Edit ${r.name}`} className="inline-flex rounded-lg p-2 text-slate-500 hover:bg-slate-100"><Pencil className="h-4 w-4" /></Link>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            )}
          </div>

          {!error && meta.total > 0 && (
            <div className="mt-4 flex items-center justify-between text-sm text-slate-600">
              <span>{meta.total} outlet{meta.total === 1 ? "" : "s"}</span>
              <div className="flex items-center gap-2">
                <button type="button" disabled={page <= 1 || loading} onClick={() => setPage((p) => p - 1)} className="rounded-lg border border-slate-300 px-3 py-1.5 disabled:opacity-40">Previous</button>
                <span>Page {page} of {meta.totalPages || 1}</span>
                <button type="button" disabled={page >= (meta.totalPages || 1) || loading} onClick={() => setPage((p) => p + 1)} className="rounded-lg border border-slate-300 px-3 py-1.5 disabled:opacity-40">Next</button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
