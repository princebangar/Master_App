import { useCallback, useEffect, useState } from "react"
import { Loader2, RefreshCw, Bike, Store, Phone } from "lucide-react"
import { adminAPI } from "@food/api"
import { toast } from "sonner"

/**
 * A rider who cannot take an order they already accepted (before pickup) asks support from the rider app ("Can't take this order").
 * This page is where support sees those requests, takes the order off the rider and offers it to others, or just answers/closes them.
 */
const TABS = [
  { id: "open", label: "Open" },
  { id: "in_progress", label: "In progress" },
  { id: "resolved", label: "Resolved" },
  { id: "closed", label: "Closed" },
  { id: "", label: "All" },
]

const reasonOf = (r) => r?.reason || r?.message || r?.description || "No reason given"
const when = (v) => (v ? new Date(v).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "")

export default function OrderHelpRequests() {
  const [tab, setTab] = useState("open")
  const [rows, setRows] = useState([])
  const [openCount, setOpenCount] = useState(0)
  const [loading, setLoading] = useState(true)
  const [busyId, setBusyId] = useState("")
  const [note, setNote] = useState({})

  const load = useCallback(async () => {
    try {
      setLoading(true)
      const res = await adminAPI.getOrderEmergencyRequests({ status: tab || undefined, limit: 100 })
      const data = res?.data?.data || {}
      setRows(data.requests || [])
      setOpenCount(Number(data.openCount) || 0)
    } catch (e) {
      toast.error(e?.response?.data?.message || "Could not load the requests")
    } finally {
      setLoading(false)
    }
  }, [tab])

  useEffect(() => { load() }, [load])

  const run = async (id, fn, okMsg) => {
    if (busyId) return
    setBusyId(id)
    try {
      await fn()
      toast.success(okMsg)
      await load()
    } catch (e) {
      toast.error(e?.response?.data?.message || "That did not work. Try again.")
    } finally {
      setBusyId("")
    }
  }

  const reassign = (r) => {
    if (!window.confirm(`Take order ${r.order?.order_id || ""} off ${r.deliveryPartner?.name || "this rider"} and offer it to other riders?`)) return
    run(r._id, () => adminAPI.reassignOrderEmergencyRequest(r._id), "Order taken off the rider and offered again")
  }
  const setStatus = (r, status) => run(r._id, () => adminAPI.updateOrderEmergencyRequest(r._id, { status, adminResponse: (note[r._id] || "").trim() || undefined }), status === "closed" ? "Request closed" : "Request updated")

  return (
    <div className="p-4 lg:p-6 bg-slate-50 min-h-screen">
      <div className="mb-4 flex items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Order help requests</h1>
          <p className="text-sm text-slate-500">Riders who asked to be released from an order they accepted. {openCount ? `${openCount} open.` : "Nothing open."}</p>
        </div>
        <button type="button" onClick={load} className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">
          <RefreshCw className="h-4 w-4" /> Refresh
        </button>
      </div>

      <div className="mb-4 flex flex-wrap gap-2">
        {TABS.map((t) => (
          <button key={t.id || "all"} type="button" onClick={() => setTab(t.id)} className={`rounded-full px-4 py-1.5 text-sm font-medium ${tab === t.id ? "bg-slate-900 text-white" : "bg-white text-slate-600 border border-slate-200"}`}>
            {t.label}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="flex items-center gap-2 text-slate-500"><Loader2 className="h-4 w-4 animate-spin" /> Loading...</div>
      ) : rows.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-300 bg-white p-10 text-center text-slate-500">No requests here.</div>
      ) : (
        <div className="space-y-3">
          {rows.map((r) => {
            const finished = r.status === "resolved" || r.status === "closed"
            const busy = busyId === r._id
            return (
              <div key={r._id} className="rounded-xl border border-slate-200 bg-white p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-base font-semibold text-slate-900">#{r.order?.order_id || "order"}</span>
                      <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${finished ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-700"}`}>{String(r.status || "").replace("_", " ")}</span>
                      <span className="text-xs text-slate-400">{when(r.createdAt)}</span>
                    </div>
                    <p className="mt-2 text-sm text-slate-800">{reasonOf(r)}</p>
                    <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-xs text-slate-500">
                      <span className="inline-flex items-center gap-1"><Bike className="h-3.5 w-3.5" /> {r.deliveryPartner?.name || "Rider"} {r.deliveryPartner?.vehicleNumber ? `(${r.deliveryPartner.vehicleNumber})` : ""}</span>
                      {r.deliveryPartner?.phone ? <span className="inline-flex items-center gap-1"><Phone className="h-3.5 w-3.5" /> {r.deliveryPartner.phone}</span> : null}
                      <span className="inline-flex items-center gap-1"><Store className="h-3.5 w-3.5" /> {r.restaurant?.restaurantName || "Restaurant"}</span>
                      <span>Order is {String(r.order?.orderStatus || "").replace(/_/g, " ")}</span>
                    </div>
                    {r.adminResponse ? <p className="mt-2 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">Support note: {r.adminResponse}</p> : null}
                  </div>
                  {!finished ? (
                    <div className="w-full sm:w-72 space-y-2">
                      <textarea value={note[r._id] || ""} onChange={(e) => setNote((n) => ({ ...n, [r._id]: e.target.value }))} rows={2} maxLength={1000} placeholder="Note for the rider (optional)" className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" />
                      <div className="flex flex-wrap gap-2">
                        <button type="button" disabled={busy} onClick={() => reassign(r)} className="rounded-lg bg-emerald-600 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">Take off rider and re-offer</button>
                        <button type="button" disabled={busy} onClick={() => setStatus(r, "in_progress")} className="rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium text-slate-700 disabled:opacity-50">Mark in progress</button>
                        <button type="button" disabled={busy} onClick={() => setStatus(r, "closed")} className="rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium text-slate-700 disabled:opacity-50">Close</button>
                      </div>
                    </div>
                  ) : null}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
