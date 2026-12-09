import { Fragment, useCallback, useEffect, useState } from "react"
import { CheckCircle2, ChevronDown, ChevronRight, Loader2, Power, RefreshCw, Search, XCircle } from "lucide-react"
import { toast } from "sonner"
import { Card } from "@food/components/ui/card"
import { adminAPI } from "@food/api"
import { EditBadge, EditDiff } from "@food/components/admin/EditDiff"
import { confirmDialog } from "@/core/components/confirm/confirmDialog"

/*
 * Combos: several dishes of one restaurant sold at one price. A new or edited combo waits for approval
 * (same approve / reject as the dish approval queue). Activate / deactivate is separate from approval.
 */

const LIMIT = 20
const money = (n) => (n == null ? "—" : `₹${Number(n).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`)
const day = (d) => (d ? new Date(d).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "")
const apiMessage = (e, fallback) => e?.response?.data?.message || e?.response?.data?.error || fallback
const inputCls = "rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-blue-600 focus:ring-1 focus:ring-blue-600"
const itemsText = (c) => (c.components || []).map((x) => `${x.name}${x.variantName ? ` (${x.variantName})` : ""} x${x.quantity}`).join(" + ")

function Chip({ children, cls, title }) {
  return <span title={title} className={`rounded-full px-2 py-0.5 text-xs font-medium ${cls}`}>{children}</span>
}

function scheduleChip(c) {
  const now = Date.now()
  const s = c.startDate ? new Date(c.startDate).getTime() : null
  const e = c.endDate ? new Date(c.endDate).getTime() : null
  if (s && s > now) return <Chip cls="bg-blue-50 text-blue-700" title={`Starts ${day(c.startDate)}`}>Scheduled {day(c.startDate)}</Chip>
  if (e && e < now) return <Chip cls="bg-slate-100 text-slate-600" title={`Ended ${day(c.endDate)}`}>Ended {day(c.endDate)}</Chip>
  if (s || e) return <Chip cls="bg-emerald-50 text-emerald-700" title={e ? `Until ${day(c.endDate)}` : ""}>Live{e ? ` until ${day(c.endDate)}` : ""}</Chip>
  return null
}

export default function Combos() {
  const [rows, setRows] = useState([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [search, setSearch] = useState("")
  const [query, setQuery] = useState("")
  const [approvalStatus, setApprovalStatus] = useState("")
  const [isActive, setIsActive] = useState("")
  const [windowSel, setWindowSel] = useState("")
  const [restaurantId, setRestaurantId] = useState("")
  const [restaurants, setRestaurants] = useState([])
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const [busyId, setBusyId] = useState("")
  const [open, setOpen] = useState("")
  const [rejecting, setRejecting] = useState(null)
  const [reason, setReason] = useState("")

  const load = useCallback(async () => {
    setLoading(true)
    setFailed(false)
    try {
      const res = await adminAPI.getCombos({
        page,
        limit: LIMIT,
        ...(query ? { search: query } : {}),
        ...(approvalStatus ? { approvalStatus } : {}),
        ...(isActive ? { isActive } : {}),
        ...(windowSel ? { window: windowSel } : {}),
        ...(restaurantId ? { restaurantId } : {}),
      })
      const d = res?.data?.data || {}
      setRows(d.combos || [])
      setTotal(d.total || 0)
    } catch {
      toast.error("Could not load combos")
      setRows([])
      setFailed(true)
    }
    setLoading(false)
  }, [page, query, approvalStatus, isActive, windowSel, restaurantId])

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

  const run = async (id, fn, okMsg, failMsg) => {
    if (busyId) return false
    setBusyId(id)
    try {
      await fn()
      toast.success(okMsg)
      await load()
      return true
    } catch (err) {
      toast.error(apiMessage(err, failMsg))
      return false
    } finally {
      setBusyId("")
    }
  }

  const toggleActive = async (c) => {
    const next = !c.isActive
    if (!await confirmDialog(next ? `Activate "${c.name}"?` : `Deactivate "${c.name}"? Customers will stop seeing it.`)) return
    run(c.id, () => adminAPI.setComboStatus(c.id, next), next ? "Combo activated" : "Combo deactivated", "Could not change the combo")
  }

  const approve = async (c) => {
    if (!await confirmDialog(c.isEdit ? `Approve the changes to "${c.name}"?` : `Approve "${c.name}"?`)) return
    run(c.id, () => adminAPI.approveFoodItem(c.id), c.isEdit ? "Changes approved" : "Combo approved", "Could not approve")
  }

  const reject = async (e) => {
    e.preventDefault()
    if (busyId) return
    if (reason.trim().length < 3) return toast.error("Give a reason (at least 3 characters) so the restaurant knows what to fix")
    const c = rejecting
    const ok = await run(c.id, () => adminAPI.rejectFoodItem(c.id, reason.trim()), "Combo rejected", "Could not reject")
    if (ok) { setRejecting(null); setReason("") }
  }

  const pages = Math.max(1, Math.ceil(total / LIMIT))
  const resetPage = (setter) => (e) => { setPage(1); setter(e.target.value) }

  return (
    <div className="space-y-4 p-4 lg:p-6 bg-slate-50 min-h-screen">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Combos</h1>
          <p className="text-sm text-slate-500">Dishes of one restaurant sold together at one price. New and edited combos wait for your approval.</p>
        </div>
        <button type="button" onClick={load} aria-label="Refresh" className="rounded-lg border border-slate-200 bg-white p-2 text-slate-600 hover:bg-slate-50">
          <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
        </button>
      </div>

      <div className="flex flex-col gap-2 lg:flex-row lg:items-center">
        <form onSubmit={(e) => { e.preventDefault(); setPage(1); setQuery(search.trim()) }} className="relative flex-1">
          <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search combos" className={`${inputCls} w-full pl-9`} />
        </form>
        <select value={approvalStatus} onChange={resetPage(setApprovalStatus)} className={inputCls} aria-label="Approval">
          <option value="">Any approval</option><option value="pending">Pending</option><option value="approved">Approved</option><option value="rejected">Rejected</option>
        </select>
        <select value={isActive} onChange={resetPage(setIsActive)} className={inputCls} aria-label="Active">
          <option value="">Active or not</option><option value="true">Active</option><option value="false">Inactive</option>
        </select>
        <select value={windowSel} onChange={resetPage(setWindowSel)} className={inputCls} aria-label="Schedule">
          <option value="">Any schedule</option><option value="scheduled">Scheduled</option><option value="live">Live</option><option value="ended">Ended</option>
        </select>
        <select value={restaurantId} onChange={resetPage(setRestaurantId)} className={`${inputCls} lg:w-52`} aria-label="Restaurant">
          <option value="">All restaurants</option>
          {restaurants.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
        </select>
      </div>

      {loading ? (
        <div className="flex justify-center py-16"><Loader2 className="h-7 w-7 animate-spin text-blue-600" /></div>
      ) : failed ? (
        <Card className="border border-red-200 p-10 text-center text-sm text-red-700">
          Could not load combos. <button type="button" onClick={load} className="font-semibold underline">Try again</button>
        </Card>
      ) : rows.length === 0 ? (
        <Card className="border border-slate-200 p-10 text-center text-sm text-slate-500">No combos match.</Card>
      ) : (
        <Card className="overflow-x-auto border border-slate-200">
          <table className="min-w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
              <tr>
                <th className="w-8 px-2 py-2" /><th className="px-4 py-2">Combo</th><th className="px-4 py-2">Restaurant</th><th className="px-4 py-2">Includes</th>
                <th className="px-4 py-2">Price</th><th className="px-4 py-2">Status</th><th className="px-4 py-2">Created</th><th className="px-4 py-2 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((c) => {
                const expanded = open === c.id
                const blocked = (c.state?.blockedBy || []).map((b) => `${b.name}: ${b.reason}`).join("\n")
                const busy = busyId === c.id
                return (
                  <Fragment key={c.id}>
                    <tr className="align-middle">
                      <td className="px-2 py-2">
                        <button type="button" aria-label={expanded ? "Hide items" : "Show items"} aria-expanded={expanded} onClick={() => setOpen(expanded ? "" : c.id)} className="rounded p-1 text-slate-500 hover:bg-slate-100">
                          {expanded ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                        </button>
                      </td>
                      <td className="px-4 py-2">
                        <div className="flex items-center gap-3">
                          {c.image ? <img src={c.image} alt="" className="h-10 w-10 rounded-md object-cover" /> : <div className="h-10 w-10 rounded-md bg-slate-100" />}
                          <div className="min-w-0">
                            <span className="font-medium text-slate-900">{c.name}</span>
                            {c.isEdit && (
                              <div className="mt-0.5">
                                <EditBadge noun="combo" />
                                <EditDiff edits={c.edits} />
                              </div>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-2 text-slate-600">
                        <div>{c.restaurant?.name || "—"}</div>
                        {c.restaurantName && c.restaurantName !== c.restaurant?.name && <div className="text-xs text-slate-400">{c.restaurantName}</div>}
                      </td>
                      <td className="max-w-xs px-4 py-2 text-slate-600">{itemsText(c) || "—"}</td>
                      <td className="whitespace-nowrap px-4 py-2">
                        <div className="font-semibold text-slate-900">{money(c.price)}</div>
                        {c.originalTotal > c.price && (
                          <div className="text-xs"><span className="text-slate-400 line-through">{money(c.originalTotal)}</span>{c.saving > 0 && <span className="ml-1 text-emerald-700">save {money(c.saving)}</span>}</div>
                        )}
                      </td>
                      <td className="px-4 py-2">
                        <div className="flex flex-wrap gap-1">
                          <Chip cls={c.approvalStatus === "pending" ? "bg-amber-50 text-amber-700" : c.approvalStatus === "rejected" ? "bg-red-50 text-red-700" : "bg-emerald-50 text-emerald-700"}>{c.approvalStatus}</Chip>
                          <Chip cls={c.isActive ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-600"}>{c.isActive ? "Active" : "Inactive"}</Chip>
                          {scheduleChip(c)}
                          {c.stock != null && (c.stock > 0 ? <Chip cls="bg-blue-50 text-blue-700">{c.stock} left</Chip> : <Chip cls="bg-red-50 text-red-700">Sold out</Chip>)}
                          {c.state && c.state.available === false && <Chip cls="bg-amber-100 text-amber-800" title={blocked || "Not available right now"}>Not available</Chip>}
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-4 py-2 text-slate-500">{day(c.createdAt)}</td>
                      <td className="px-4 py-2">
                        <div className="flex justify-end gap-2">
                          {c.approvalStatus === "pending" && (
                            <>
                              <button type="button" disabled={busy} onClick={() => { setRejecting(c); setReason("") }} className="inline-flex items-center gap-1 rounded-lg border border-red-200 px-3 py-1.5 text-sm font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50"><XCircle className="h-4 w-4" /> Reject</button>
                              <button type="button" disabled={busy} onClick={() => approve(c)} className="inline-flex items-center gap-1 rounded-lg bg-green-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-green-700 disabled:opacity-50">{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />} {c.isEdit ? "Approve changes" : "Approve"}</button>
                            </>
                          )}
                          <button type="button" disabled={busy} onClick={() => toggleActive(c)} className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"><Power className="h-4 w-4" /> {c.isActive ? "Deactivate" : "Activate"}</button>
                        </div>
                      </td>
                    </tr>
                    {expanded && (
                      <tr className="bg-slate-50">
                        <td />
                        <td colSpan={7} className="px-4 py-3">
                          {c.description && <p className="mb-2 text-sm text-slate-600">{c.description}</p>}
                          <table className="text-sm">
                            <thead className="text-left text-xs uppercase text-slate-500"><tr><th className="pr-6 py-1">Dish</th><th className="pr-6 py-1">Variant</th><th className="pr-6 py-1">Qty</th><th className="py-1">Normal price each</th></tr></thead>
                            <tbody>
                              {(c.components || []).map((x, i) => (
                                <tr key={i}><td className="pr-6 py-1 text-slate-800">{x.name}</td><td className="pr-6 py-1 text-slate-500">{x.variantName || "—"}</td><td className="pr-6 py-1">{x.quantity}</td><td className="py-1">{money(x.listUnitPrice)}</td></tr>
                              ))}
                            </tbody>
                          </table>
                          {blocked && <p className="mt-2 whitespace-pre-line text-xs text-amber-700">Not available because:{"\n"}{blocked}</p>}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                )
              })}
            </tbody>
          </table>
        </Card>
      )}

      {total > LIMIT && (
        <div className="flex items-center justify-between text-sm text-slate-600">
          <span>{total} combos</span>
          <div className="flex items-center gap-2">
            <button type="button" disabled={page <= 1} onClick={() => setPage((p) => p - 1)} className="rounded-lg border border-slate-300 px-3 py-1.5 disabled:opacity-40">Previous</button>
            <span>Page {page} of {pages}</span>
            <button type="button" disabled={page >= pages} onClick={() => setPage((p) => p + 1)} className="rounded-lg border border-slate-300 px-3 py-1.5 disabled:opacity-40">Next</button>
          </div>
        </div>
      )}

      {rejecting && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" role="dialog" aria-modal="true" aria-labelledby="combo-reject-title">
          <form onSubmit={reject} className="w-full max-w-md rounded-2xl bg-white p-5 shadow-xl">
            <h2 id="combo-reject-title" className="text-base font-semibold text-slate-900">Reject "{rejecting.name}"</h2>
            <p className="mt-1 text-sm text-slate-500">The restaurant sees this reason.</p>
            <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={4} maxLength={500} autoFocus placeholder="e.g. Combo price is higher than buying the dishes separately" className="mt-3 w-full rounded-lg border border-slate-300 p-3 text-sm outline-none focus:border-blue-600 focus:ring-1 focus:ring-blue-600" />
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" onClick={() => setRejecting(null)} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700">Cancel</button>
              <button type="submit" disabled={busyId === rejecting.id} className="rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">Reject combo</button>
            </div>
          </form>
        </div>
      )}
    </div>
  )
}
