import { useCallback, useEffect, useMemo, useState } from "react"
import { Link, useNavigate, useParams } from "react-router-dom"
import { ArrowLeft, Copy, Loader2, Pencil, Percent, Plus, Power, RefreshCw, Search, Store, Trash2, X } from "lucide-react"
import { toast } from "sonner"
import { adminAPI } from "@food/api"
import { confirmDialog } from "@/core/components/confirm/confirmDialog"

/*
 * One brand: its outlets with their own figures, and the actions that run across outlets. Every action names the
 * outlets it touched; the server refuses anything outside the brand (or outside a zone-limited admin's zones).
 */

const apiError = (err, fallback) => err?.response?.data?.message || fallback
const inr = (n) => `₹${Number(n || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`

function Modal({ title, onClose, children, footer, wide = false }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4" role="dialog" aria-modal="true" aria-label={title}>
      <div className={`w-full ${wide ? "max-w-2xl" : "max-w-lg"} max-h-[90vh] overflow-hidden rounded-2xl bg-white shadow-xl flex flex-col`}>
        <div className="flex items-center justify-between border-b border-slate-100 px-6 py-4">
          <h2 className="text-base font-semibold text-slate-900">{title}</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"><X className="h-4 w-4" /></button>
        </div>
        <div className="flex-1 overflow-y-auto px-6 py-5">{children}</div>
        {footer && <div className="flex justify-end gap-2 border-t border-slate-100 px-6 py-4">{footer}</div>}
      </div>
    </div>
  )
}

const btn = "inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium disabled:opacity-60"
const primary = `${btn} bg-slate-900 text-white hover:bg-slate-800`
const ghost = `${btn} border border-slate-300 bg-white text-slate-700 hover:bg-slate-50`

/** Pick standalone restaurants (or move ones from another brand) to add as outlets. */
function AddOutletsDialog({ brand, onClose, onDone }) {
  const [search, setSearch] = useState("")
  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(false)
  const [picked, setPicked] = useState({}) // id -> outletName
  const [includeOthers, setIncludeOthers] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")

  useEffect(() => {
    let alive = true
    const t = setTimeout(async () => {
      setLoading(true)
      try {
        const res = await adminAPI.getRestaurants({ limit: 50, ...(search.trim() ? { search: search.trim() } : {}), ...(includeOthers ? {} : { brandId: "none" }) })
        if (alive) setRows((res?.data?.data?.restaurants || []).filter((r) => String(r.brandId || "") !== String(brand.id)))
      } catch (err) {
        if (alive) setError(apiError(err, "Could not load restaurants"))
      }
      if (alive) setLoading(false)
    }, 300)
    return () => { alive = false; clearTimeout(t) }
  }, [search, includeOthers, brand.id])

  const toggle = (r) => setPicked((p) => {
    const next = { ...p }
    if (r.id in next) delete next[r.id]; else next[r.id] = ""
    return next
  })
  const chosen = Object.keys(picked)
  const movesOthers = rows.some((r) => r.id in picked && r.brandId)

  const save = async () => {
    if (!chosen.length || saving) return
    setSaving(true)
    setError("")
    try {
      const outlets = chosen.map((id) => ({ restaurantId: id, ...(picked[id].trim() ? { outletName: picked[id].trim() } : {}) }))
      await adminAPI.addBrandOutlets(brand.id, outlets, movesOthers)
      toast.success(`${chosen.length} outlet${chosen.length === 1 ? "" : "s"} added to ${brand.name}`)
      onDone()
    } catch (err) {
      setError(apiError(err, "Could not add the outlets"))
    }
    setSaving(false)
  }

  return (
    <Modal title={`Add outlets to ${brand.name}`} onClose={onClose} wide
      footer={<>
        <button onClick={onClose} className={ghost}>Cancel</button>
        <button onClick={save} disabled={!chosen.length || saving} className={primary}>{saving && <Loader2 className="h-4 w-4 animate-spin" />} Add {chosen.length || ""} outlet{chosen.length === 1 ? "" : "s"}</button>
      </>}>
      <div className="space-y-3">
        <label className="relative block">
          <span className="sr-only">Search restaurants</span>
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input value={search} onChange={(e) => setSearch(e.target.value)} autoFocus placeholder="Search restaurants by name, owner or phone" className="w-full rounded-lg border border-slate-300 py-2 pl-9 pr-3 text-sm focus:border-slate-900 focus:outline-none" />
        </label>
        <label className="flex items-center gap-2 text-sm text-slate-600">
          <input type="checkbox" checked={includeOthers} onChange={(e) => setIncludeOthers(e.target.checked)} />
          Also show restaurants that belong to another brand (they will be moved here)
        </label>
        <p className="text-xs text-slate-500">An outlet name (e.g. "Vijay Nagar") renames the restaurant for customers to "{brand.name} - Vijay Nagar". Leave it blank to keep its current name.</p>
        {loading ? (
          <div className="flex items-center justify-center py-10 text-sm text-slate-500"><Loader2 className="mr-2 h-4 w-4 animate-spin" /> Searching</div>
        ) : rows.length === 0 ? (
          <p className="py-10 text-center text-sm text-slate-500">{search ? "No restaurant matches that search." : "No standalone restaurants to add."}</p>
        ) : (
          <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200">
            {rows.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-3 px-3 py-2.5">
                <input type="checkbox" checked={r.id in picked} onChange={() => toggle(r)} aria-label={`Add ${r.restaurantName || r.name}`} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-slate-900">{r.restaurantName || r.name}</p>
                  <p className="text-xs text-slate-500">{[r.area, r.city].filter(Boolean).join(", ") || "—"} · {r.status}{r.brandName ? ` · now in ${r.brandName}` : ""}</p>
                </div>
                {r.id in picked && (
                  <input value={picked[r.id]} onChange={(e) => setPicked((p) => ({ ...p, [r.id]: e.target.value }))} maxLength={100} placeholder="Outlet name (optional)" className="w-48 rounded-lg border border-slate-300 px-2 py-1.5 text-sm focus:border-slate-900 focus:outline-none" />
                )}
              </li>
            ))}
          </ul>
        )}
        {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
      </div>
    </Modal>
  )
}

function MenuCopyDialog({ brand, outlets, onClose }) {
  const approved = outlets.filter((o) => o.status === "approved")
  const [from, setFrom] = useState(approved[0]?.id || "")
  const [to, setTo] = useState([])
  const [mode, setMode] = useState("skip")
  const [saving, setSaving] = useState(false)
  const [result, setResult] = useState(null)
  const [error, setError] = useState("")
  const nameOf = (id) => outlets.find((o) => o.id === id)?.outletName || outlets.find((o) => o.id === id)?.name || id

  const run = async () => {
    if (!from || !to.length || saving) return
    if (!await confirmDialog(`Copy the menu of ${nameOf(from)} to ${to.length} outlet${to.length === 1 ? "" : "s"}?${mode === "update" ? " Dishes they already have will get the source's price and details." : ""}`)) return
    setSaving(true)
    setError("")
    try {
      const res = await adminAPI.copyBrandMenu(brand.id, { fromRestaurantId: from, toRestaurantIds: to, mode })
      setResult(res?.data?.data)
      toast.success("Menu copied")
    } catch (err) {
      setError(apiError(err, "Could not copy the menu"))
    }
    setSaving(false)
  }

  return (
    <Modal title="Copy a menu between outlets" onClose={onClose} wide
      footer={result ? <button onClick={onClose} className={primary}>Done</button> : <>
        <button onClick={onClose} className={ghost}>Cancel</button>
        <button onClick={run} disabled={!from || !to.length || saving} className={primary}>{saving && <Loader2 className="h-4 w-4 animate-spin" />} Copy menu</button>
      </>}>
      {result ? (
        <div className="space-y-3">
          <p className="text-sm text-slate-600">From <b>{nameOf(result.from)}</b> ({result.sourceDishes} approved dishes):</p>
          <table className="w-full text-sm">
            <thead className="text-left text-xs uppercase text-slate-500"><tr><th className="py-1">Outlet</th><th>Copied</th><th>Updated</th><th>Already there</th><th>Add-ons</th></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {result.targets.map((t) => (
                <tr key={t.restaurantId}><td className="py-1.5 font-medium">{nameOf(t.restaurantId)}</td><td>{t.copied}</td><td>{t.updated}</td><td>{t.skipped}</td><td>{t.addonsCopied}</td></tr>
              ))}
            </tbody>
          </table>
          {result.targets[0]?.skippedCombos > 0 && <p className="text-xs text-slate-500">Combos are not copied (they point at specific dishes): recreate them on each outlet.</p>}
        </div>
      ) : approved.length < 2 ? (
        <p className="text-sm text-slate-500">A brand needs at least two approved outlets to copy a menu.</p>
      ) : (
        <div className="space-y-4">
          <label className="block">
            <span className="text-sm font-medium text-slate-700">Copy from</span>
            <select value={from} onChange={(e) => { setFrom(e.target.value); setTo((t) => t.filter((x) => x !== e.target.value)) }} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm">
              {approved.map((o) => <option key={o.id} value={o.id}>{o.outletName || o.name}</option>)}
            </select>
          </label>
          <fieldset>
            <legend className="text-sm font-medium text-slate-700">Copy to</legend>
            <div className="mt-1 grid grid-cols-1 gap-1 sm:grid-cols-2">
              {outlets.filter((o) => o.id !== from).map((o) => (
                <label key={o.id} className="flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm">
                  <input type="checkbox" checked={to.includes(o.id)} onChange={(e) => setTo((t) => (e.target.checked ? [...t, o.id] : t.filter((x) => x !== o.id)))} />
                  {o.outletName || o.name} {o.status !== "approved" && <span className="text-xs text-amber-600">({o.status})</span>}
                </label>
              ))}
            </div>
          </fieldset>
          <fieldset className="space-y-1 text-sm">
            <legend className="font-medium text-slate-700">Dishes the outlet already has (same name)</legend>
            <label className="flex items-center gap-2"><input type="radio" checked={mode === "skip"} onChange={() => setMode("skip")} /> Leave them as they are</label>
            <label className="flex items-center gap-2"><input type="radio" checked={mode === "update"} onChange={() => setMode("update")} /> Update their price, description, photo and diet type from the source</label>
          </fieldset>
          <p className="text-xs text-slate-500">Approved dishes are copied with their sizes and the add-ons they use. Nothing on the target outlet is deleted.</p>
          {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
        </div>
      )}
    </Modal>
  )
}

export default function BrandDetail() {
  const { id } = useParams()
  const navigate = useNavigate()
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const [busy, setBusy] = useState("")
  const [selected, setSelected] = useState([])
  const [dialog, setDialog] = useState("") // add | copy | edit | commission
  const [edit, setEdit] = useState({})
  const [commission, setCommission] = useState("")
  const [report, setReport] = useState(null)
  const [range, setRange] = useState({ fromDate: "", toDate: "" })

  const load = useCallback(async () => {
    setLoading(true)
    setError("")
    try {
      const res = await adminAPI.getBrand(id)
      setData(res?.data?.data || null)
    } catch (err) {
      setError(err?.response?.status === 404 ? "This brand was not found (it may have been removed)." : apiError(err, "Could not load the brand"))
    }
    setLoading(false)
  }, [id])
  useEffect(() => { load() }, [load])

  const loadReport = useCallback(async () => {
    try {
      const params = Object.fromEntries(Object.entries(range).filter(([, v]) => v))
      const res = await adminAPI.getBrandReport(id, params)
      setReport(res?.data?.data || null)
    } catch (err) {
      toast.error(apiError(err, "Could not load the report"))
    }
  }, [id, range])
  useEffect(() => { loadReport() }, [loadReport])

  const brand = data?.brand
  const outlets = useMemo(() => data?.outlets || [], [data])
  const targets = selected.length ? selected : undefined
  const scopeLabel = selected.length ? `${selected.length} selected outlet${selected.length === 1 ? "" : "s"}` : "every outlet"

  const act = async (key, fn, success) => {
    if (busy) return
    setBusy(key)
    try {
      const res = await fn()
      toast.success(typeof success === "function" ? success(res?.data?.data) : success)
      await load()
      loadReport()
    } catch (err) {
      toast.error(apiError(err, "That did not work"))
    }
    setBusy("")
  }

  const setOpen = async (open) => {
    if (!await confirmDialog(`${open ? "Open" : "Close"} ${scopeLabel} for orders?`)) return
    act(open ? "open" : "close", () => adminAPI.setBrandAvailability(id, open, targets), (d) => `${d?.outlets ?? 0} outlet${d?.outlets === 1 ? "" : "s"} ${open ? "opened" : "closed"}`)
  }
  const saveCommission = () => {
    const n = Number(commission)
    if (commission === "" || !Number.isFinite(n) || n < 0 || n > 100) return toast.error("Enter a commission between 0 and 100")
    act("commission", () => adminAPI.setBrandCommission(id, n, targets), (d) => `Commission ${n}% set on ${d?.outlets ?? 0} outlet${d?.outlets === 1 ? "" : "s"}`).then(() => setDialog(""))
  }
  const renameOutlet = (o) => {
    const name = window.prompt(`Outlet name for ${o.name} (customers will see "${brand.name} - <name>")`, o.outletName || "")
    if (name === null) return
    if (!name.trim()) return toast.error("Enter a name")
    act(`rename-${o.id}`, () => adminAPI.renameBrandOutlet(id, o.id, name.trim()), "Outlet renamed")
  }
  const removeOutlet = async (o) => {
    if (!await confirmDialog(`Take ${o.name} out of ${brand.name}? It keeps its menu, orders and wallet and becomes a standalone restaurant.`)) return
    act(`remove-${o.id}`, () => adminAPI.removeBrandOutlet(id, o.id), "Outlet taken out of the brand")
  }
  const saveBrand = () => {
    const body = Object.fromEntries(Object.entries(edit).map(([k, v]) => [k, typeof v === "string" ? v.trim() : v]))
    if (!body.name || body.name.length < 2) return toast.error("Enter the brand name")
    act("edit", () => adminAPI.updateBrand(id, body), (d) => (d?.outletsRenamed ? `Brand saved; ${d.outletsRenamed} outlet name${d.outletsRenamed === 1 ? "" : "s"} updated` : "Brand saved")).then(() => setDialog(""))
  }
  const removeBrand = async () => {
    if (!await confirmDialog(`Remove the brand ${brand.name}?`)) return
    setBusy("delete")
    try {
      await adminAPI.deleteBrand(id)
      toast.success("Brand removed")
      navigate("/admin/food/brands")
    } catch (err) {
      toast.error(apiError(err, "Could not remove the brand"))
    }
    setBusy("")
  }

  if (loading && !data) return <div className="flex items-center justify-center p-16 text-sm text-slate-500"><Loader2 className="mr-2 h-4 w-4 animate-spin" /> Loading brand</div>
  if (error) {
    return (
      <div className="p-6">
        <Link to="/admin/food/brands" className="inline-flex items-center gap-1 text-sm text-slate-600 hover:underline"><ArrowLeft className="h-4 w-4" /> Brands</Link>
        <div className="mt-6 rounded-2xl border border-slate-200 bg-white py-16 text-center">
          <p className="text-sm text-red-600">{error}</p>
          <button onClick={load} className="mt-3 rounded-lg border border-slate-300 px-3 py-1.5 text-sm hover:bg-slate-50">Try again</button>
        </div>
      </div>
    )
  }

  const t = data.totals || {}
  const allChecked = outlets.length > 0 && selected.length === outlets.length

  return (
    <div className="space-y-5 p-4 sm:p-6">
      <Link to="/admin/food/brands" className="inline-flex items-center gap-1 text-sm text-slate-600 hover:underline"><ArrowLeft className="h-4 w-4" /> Brands</Link>

      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-center gap-4">
          {brand.logo ? <img src={brand.logo} alt="" className="h-14 w-14 rounded-xl border border-slate-200 object-cover" /> : <span className="flex h-14 w-14 items-center justify-center rounded-xl bg-slate-100 text-slate-500"><Store className="h-6 w-6" /></span>}
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-2xl font-semibold text-slate-900">{brand.name}</h1>
              <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${brand.status === "active" ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-600"}`}>{brand.status === "active" ? "Active" : "Inactive"}</span>
            </div>
            <p className="text-sm text-slate-500">{[brand.ownerName, brand.ownerPhone, brand.ownerEmail].filter(Boolean).join(" · ") || "No owner details"}</p>
          </div>
        </div>
        {!data.limitedView && (
          <div className="flex flex-wrap gap-2">
            <button onClick={() => { setEdit({ name: brand.name, description: brand.description || "", logo: brand.logo || "", ownerName: brand.ownerName || "", ownerPhone: brand.ownerPhone || "", ownerEmail: brand.ownerEmail || "", status: brand.status }); setDialog("edit") }} className={ghost}><Pencil className="h-4 w-4" /> Edit brand</button>
            <button onClick={removeBrand} disabled={busy === "delete" || outlets.length > 0} title={outlets.length ? "Take the outlets out first" : "Remove this brand"} className={`${ghost} text-red-600`}><Trash2 className="h-4 w-4" /> Remove</button>
          </div>
        )}
      </div>
      {data.limitedView && <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">You see only the outlets in your zones. Changing the brand itself is for admins without a zone limit.</p>}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        {[["Outlets", t.outlets], ["Open now", t.open], ["Orders (all time)", t.orders], ["Revenue (30 days)", inr(t.revenue30)], ["Revenue (all time)", inr(t.revenue)]].map(([label, value]) => (
          <div key={label} className="rounded-xl border border-slate-200 bg-white px-4 py-3">
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</p>
            <p className="mt-1 text-xl font-semibold text-slate-900">{value ?? 0}</p>
          </div>
        ))}
      </div>

      <div className="rounded-2xl border border-slate-200 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-3">
          <h2 className="text-base font-semibold text-slate-900">Outlets</h2>
          <div className="flex flex-wrap gap-2">
            <button onClick={() => setOpen(true)} disabled={!!busy || !outlets.length} className={ghost}><Power className="h-4 w-4 text-emerald-600" /> Open {selected.length ? "selected" : "all"}</button>
            <button onClick={() => setOpen(false)} disabled={!!busy || !outlets.length} className={ghost}><Power className="h-4 w-4 text-red-600" /> Close {selected.length ? "selected" : "all"}</button>
            <button onClick={() => { setCommission(""); setDialog("commission") }} disabled={!outlets.length} className={ghost}><Percent className="h-4 w-4" /> Commission</button>
            <button onClick={() => setDialog("copy")} disabled={outlets.length < 2} className={ghost}><Copy className="h-4 w-4" /> Copy menu</button>
            <button onClick={() => setDialog("add")} disabled={brand.status !== "active"} title={brand.status !== "active" ? "Activate the brand first" : ""} className={primary}><Plus className="h-4 w-4" /> Add outlets</button>
          </div>
        </div>
        {outlets.length === 0 ? (
          <div className="py-14 text-center">
            <Store className="mx-auto h-8 w-8 text-slate-300" />
            <p className="mt-2 text-sm font-medium text-slate-800">No outlets yet</p>
            <p className="mt-1 text-sm text-slate-500">Add existing restaurants to this brand, or create one and choose this brand on its form.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-4 py-3"><input type="checkbox" checked={allChecked} onChange={(e) => setSelected(e.target.checked ? outlets.map((o) => o.id) : [])} aria-label="Select all outlets" /></th>
                  <th className="px-4 py-3">Outlet</th>
                  <th className="px-4 py-3">Area / zone</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Orders</th>
                  <th className="px-4 py-3 text-right">Revenue 30d</th>
                  <th className="px-4 py-3 text-right">Commission</th>
                  <th className="px-4 py-3" />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {outlets.map((o) => (
                  <tr key={o.id} className={selected.includes(o.id) ? "bg-indigo-50/40" : ""}>
                    <td className="px-4 py-3"><input type="checkbox" checked={selected.includes(o.id)} onChange={(e) => setSelected((s) => (e.target.checked ? [...s, o.id] : s.filter((x) => x !== o.id)))} aria-label={`Select ${o.name}`} /></td>
                    <td className="px-4 py-3">
                      <Link to={`/admin/food/restaurants/edit/${o.id}`} className="font-medium text-slate-900 hover:underline">{o.name}</Link>
                      <div className="text-xs text-slate-500">{o.outletName ? `Outlet: ${o.outletName}` : "No outlet name"}</div>
                    </td>
                    <td className="px-4 py-3 text-slate-600">{[o.area, o.city].filter(Boolean).join(", ") || "—"}<div className="text-xs text-slate-400">{o.zone}</div></td>
                    <td className="px-4 py-3">
                      {o.status !== "approved" ? <span className="rounded-full bg-amber-50 px-2 py-0.5 text-xs font-semibold text-amber-700 capitalize">{o.status}</span>
                        : o.isAcceptingOrders ? <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-700">Open</span>
                          : <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-600">Closed</span>}
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums">{o.orders}<div className="text-xs text-slate-400">{o.orders30} in 30d</div></td>
                    <td className="px-4 py-3 text-right tabular-nums">{inr(o.revenue30)}</td>
                    <td className="px-4 py-3 text-right tabular-nums">{o.commissionPercent == null ? "Default" : `${o.commissionPercent}%`}</td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      <button onClick={() => renameOutlet(o)} disabled={!!busy} className="rounded-md px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100">Rename</button>
                      <button onClick={() => removeOutlet(o)} disabled={!!busy} className="rounded-md px-2 py-1 text-xs font-medium text-red-600 hover:bg-red-50">Remove</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="rounded-2xl border border-slate-200 bg-white">
        <div className="flex flex-wrap items-end justify-between gap-3 border-b border-slate-100 px-5 py-3">
          <h2 className="text-base font-semibold text-slate-900">Outlet comparison</h2>
          <div className="flex flex-wrap items-end gap-2 text-sm">
            <label>From <input type="date" value={range.fromDate} onChange={(e) => setRange((r) => ({ ...r, fromDate: e.target.value }))} className="ml-1 rounded-lg border border-slate-300 px-2 py-1" /></label>
            <label>To <input type="date" value={range.toDate} onChange={(e) => setRange((r) => ({ ...r, toDate: e.target.value }))} className="ml-1 rounded-lg border border-slate-300 px-2 py-1" /></label>
            <button onClick={loadReport} aria-label="Refresh report" className="rounded-lg border border-slate-300 p-1.5 hover:bg-slate-50"><RefreshCw className="h-4 w-4" /></button>
          </div>
        </div>
        {!report ? (
          <div className="flex items-center justify-center py-10 text-sm text-slate-500"><Loader2 className="mr-2 h-4 w-4 animate-spin" /> Loading</div>
        ) : report.outlets.length === 0 ? (
          <p className="py-10 text-center text-sm text-slate-500">No outlets to compare.</p>
        ) : (
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
              <tr><th className="px-4 py-3">Outlet</th><th className="px-4 py-3 text-right">Orders</th><th className="px-4 py-3 text-right">Delivered</th><th className="px-4 py-3 text-right">Cancelled</th><th className="px-4 py-3 text-right">Revenue</th><th className="px-4 py-3 text-right">Avg order</th><th className="px-4 py-3 text-right">Rating</th></tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {report.outlets.map((o) => (
                <tr key={o.id}>
                  <td className="px-4 py-2.5 font-medium text-slate-900">{o.outletName || o.name}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{o.orders}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{o.delivered}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{o.cancelled}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{inr(o.revenue)}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{inr(o.avgOrderValue)}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{o.rating ? o.rating.toFixed(1) : "—"}</td>
                </tr>
              ))}
              <tr className="bg-slate-50 font-semibold">
                <td className="px-4 py-2.5">All outlets</td>
                <td className="px-4 py-2.5 text-right tabular-nums">{report.totals.orders}</td>
                <td className="px-4 py-2.5 text-right tabular-nums">{report.totals.delivered}</td>
                <td className="px-4 py-2.5 text-right tabular-nums">{report.totals.cancelled}</td>
                <td className="px-4 py-2.5 text-right tabular-nums">{inr(report.totals.revenue)}</td>
                <td colSpan={2} />
              </tr>
            </tbody>
          </table>
        )}
      </div>

      {dialog === "add" && <AddOutletsDialog brand={brand} onClose={() => setDialog("")} onDone={() => { setDialog(""); load(); loadReport() }} />}
      {dialog === "copy" && <MenuCopyDialog brand={brand} outlets={outlets} onClose={() => setDialog("")} />}
      {dialog === "commission" && (
        <Modal title="Set commission" onClose={() => setDialog("")}
          footer={<><button onClick={() => setDialog("")} className={ghost}>Cancel</button><button onClick={saveCommission} disabled={busy === "commission"} className={primary}>{busy === "commission" && <Loader2 className="h-4 w-4 animate-spin" />} Save</button></>}>
          <label className="block">
            <span className="text-sm font-medium text-slate-700">Commission on {scopeLabel} (%)</span>
            <input value={commission} onChange={(e) => setCommission(e.target.value)} type="number" min="0" max="100" step="0.5" autoFocus className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none" />
          </label>
          <p className="mt-2 text-xs text-slate-500">Applies to orders settled from now on. Each outlet keeps its own wallet and payouts.</p>
        </Modal>
      )}
      {dialog === "edit" && (
        <Modal title="Edit brand" onClose={() => setDialog("")}
          footer={<><button onClick={() => setDialog("")} className={ghost}>Cancel</button><button onClick={saveBrand} disabled={busy === "edit"} className={primary}>{busy === "edit" && <Loader2 className="h-4 w-4 animate-spin" />} Save</button></>}>
          <div className="space-y-3">
            {[["name", "Brand name*"], ["ownerName", "Owner name"], ["ownerPhone", "Owner phone"], ["ownerEmail", "Owner email"], ["logo", "Logo URL"], ["description", "Description"]].map(([k, label]) => (
              <label key={k} className="block">
                <span className="text-sm font-medium text-slate-700">{label}</span>
                <input value={edit[k] || ""} onChange={(e) => setEdit((x) => ({ ...x, [k]: e.target.value }))} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none" />
              </label>
            ))}
            <label className="block">
              <span className="text-sm font-medium text-slate-700">Status</span>
              <select value={edit.status} onChange={(e) => setEdit((x) => ({ ...x, status: e.target.value }))} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm">
                <option value="active">Active</option>
                <option value="inactive">Inactive (no new outlets can join)</option>
              </select>
            </label>
            <p className="text-xs text-slate-500">Renaming the brand also renames its named outlets for customers ("{edit.name || brand.name} - Outlet").</p>
          </div>
        </Modal>
      )}
    </div>
  )
}
