import { useCallback, useEffect, useState } from "react"
import { useNavigate, useParams } from "react-router-dom"
import { Loader2 } from "lucide-react"
import { toast } from "sonner"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@food/components/ui/dialog"
import { svAdmin, apiError } from "./api"
import { Card, Field, ListState, PageHeader, btnGhost, inputCls } from "./common"

/*
 * Bookings: every home-service booking, newest first. The admin can see who booked what, where, when, which worker holds it, and every
 * worker who was asked (nearest first, by wave) with what they answered. A booking that is still searching or just accepted can be cancelled
 * here with a reason the customer is told.
 */
const TABS = [
  { key: "", label: "All" },
  { key: "searching", label: "Searching" },
  { key: "ongoing", label: "Ongoing" },
  { key: "completed", label: "Completed" },
  { key: "cancelled", label: "Cancelled" },
  { key: "no_worker", label: "No worker" },
]
const ONGOING = ["accepted", "on_the_way", "arrived", "in_progress", "work_done"]
const BADGE = {
  searching: "bg-amber-50 text-amber-700", accepted: "bg-blue-50 text-blue-700", on_the_way: "bg-blue-50 text-blue-700", arrived: "bg-blue-50 text-blue-700",
  in_progress: "bg-indigo-50 text-indigo-700", work_done: "bg-indigo-50 text-indigo-700", completed: "bg-emerald-50 text-emerald-700",
  cancelled: "bg-slate-200 text-slate-700", no_worker: "bg-red-50 text-red-700",
}
const ASK_BADGE = { sent: "bg-amber-50 text-amber-700", accepted: "bg-emerald-50 text-emerald-700", declined: "bg-slate-100 text-slate-600", lost: "bg-slate-100 text-slate-500", cancelled: "bg-slate-100 text-slate-500" }
const label = (s) => String(s || "").replace(/_/g, " ")
const money = (n) => `₹${Number(n || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`
const time = (d) => (d ? new Date(d).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "numeric", minute: "2-digit" }) : "—")

function BookingDialog({ id, onClose, onChanged }) {
  const [data, setData] = useState(null)
  const [error, setError] = useState("")
  const [reason, setReason] = useState("")
  const [askCancel, setAskCancel] = useState(false)
  const [waiveAsk, setWaiveAsk] = useState(false)
  const [busy, setBusy] = useState(false)
  const load = useCallback(async () => {
    setError("")
    try { setData((await svAdmin.bookings.get(id))?.data?.data) } catch (err) { setError(apiError(err, "Could not load this booking.")) }
  }, [id])
  useEffect(() => { setData(null); setAskCancel(false); setWaiveAsk(false); setReason(""); if (id) load() }, [id, load])

  const cancel = async (e) => {
    e.preventDefault()
    if (busy) return
    if (reason.trim().length < 3) return toast.error("Write a reason (at least 3 characters). The customer will see it.")
    setBusy(true)
    try {
      await svAdmin.bookings.cancel(id, reason.trim())
      toast.success("Booking cancelled")
      setAskCancel(false)
      await load()
      onChanged()
    } catch (err) { toast.error(apiError(err, "Could not cancel the booking.")) } finally { setBusy(false) }
  }

  const waive = async (e) => {
    e.preventDefault()
    if (busy) return
    if (reason.trim().length < 3) return toast.error("Write a reason (at least 3 characters).")
    setBusy(true)
    try {
      await svAdmin.bookings.waiveFee(id, reason.trim())
      toast.success("Fee waived")
      setWaiveAsk(false)
      setReason("")
      await load()
      onChanged()
    } catch (err) { toast.error(apiError(err, "Could not waive the fee.")) } finally { setBusy(false) }
  }

  const b = data?.booking
  const canCancel = b && (b.status === "searching" || b.status === "accepted")
  return (
    <Dialog open={Boolean(id)} onOpenChange={(o) => { if (!o && !busy) onClose() }}>
      <DialogContent className="max-w-3xl bg-white p-6 sm:p-7 max-h-[92vh] overflow-y-auto">
        <DialogHeader className="mb-4 pr-8"><DialogTitle>{b ? `Booking ${b.number}` : "Booking"}</DialogTitle></DialogHeader>
        {error ? <div className="py-6 text-center"><p className="text-sm text-red-600 mb-3">{error}</p><button type="button" onClick={load} className={btnGhost}>Try again</button></div>
          : !b ? <div className="py-10 flex justify-center"><Loader2 className="h-6 w-6 animate-spin text-slate-400" /></div> : (
          <div className="space-y-5 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <span className={`px-2 py-0.5 rounded-full text-xs ${BADGE[b.status] || ""}`}>{label(b.status)}</span>
              <span className="text-slate-500">{b.instant ? "Instant" : `Scheduled for ${time(b.scheduledFor)}`}</span>
              <span className="text-slate-500">· placed {time(b.createdAt)}</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="border border-slate-200 rounded-xl p-3 space-y-1">
                <div className="text-xs font-medium text-slate-500">Service</div>
                <div className="font-medium text-slate-900">{b.service.name}{b.quantity > 1 ? ` x${b.quantity}` : ""}</div>
                <div className="text-slate-600">{b.service.categoryName}</div>
                <div className="text-slate-600">{money(b.service.unitPrice)} per unit · {b.service.durationMinutes} min each</div>
                {b.cancelFee ? <div className="text-slate-700">Cancellation fee {money(b.cancelFee.amount)} ({b.cancelFee.stage}) · {b.payment?.status === "paid" ? (b.payment.method === "waived" ? "waived" : `paid ${b.payment.method === "online" ? "online" : "in cash"}`) : "not paid"}</div> : null}
                {(b.extras || []).map((e) => (
                  <div key={e.id} className={`flex justify-between gap-3 ${e.status === "approved" ? "text-slate-700" : "text-slate-400 line-through"}`}>
                    <span>{e.title}{e.status === "pending" ? " (waiting for customer)" : e.status === "rejected" ? " (declined)" : e.status === "withdrawn" ? " (taken back)" : ""}</span><span>{money(e.amount)}</span>
                  </div>
                ))}
                <div className="font-semibold text-slate-900">{b.status === "completed" ? "Final total" : "Total"} {money(b.finalTotal ?? b.total)} <span className="font-normal text-slate-500"></span></div>
                {b.status === "completed" ? <div className="text-slate-600">Payment: {b.payment?.status === "paid" ? `paid ${b.payment.method === "online" ? "online" : "in cash"}` : "not paid yet"}</div> : null}
              </div>
              <div className="border border-slate-200 rounded-xl p-3 space-y-1">
                <div className="text-xs font-medium text-slate-500">Customer</div>
                <div className="font-medium text-slate-900">{b.customer.name || "—"}</div>
                <div className="text-slate-600">{b.customer.phone || "—"}</div>
                <div className="text-slate-600">{b.address.text}</div>
              </div>
            </div>
            <div className="border border-slate-200 rounded-xl p-3 space-y-1">
              <div className="text-xs font-medium text-slate-500">Worker</div>
              {b.worker ? <div className="font-medium text-slate-900">{b.worker.name} <span className="font-normal text-slate-600">· {b.worker.phone}</span></div> : <div className="text-slate-500">Nobody has accepted yet.</div>}
              {b.workerLocation ? <a href={`https://www.google.com/maps?q=${b.workerLocation.lat},${b.workerLocation.lng}`} target="_blank" rel="noreferrer" className="text-blue-600 hover:underline">Last known place{b.workerLocation.at ? ` (${time(b.workerLocation.at)})` : ""}</a> : null}
            </div>
            {b.status === "cancelled" || b.status === "no_worker" ? (
              <p className="text-slate-600">{b.status === "no_worker" ? "No professional accepted in time." : `Cancelled by ${b.cancelledBy}${b.cancelReason ? `: ${b.cancelReason}` : ""}.`}</p>
            ) : null}

            <section>
              <h3 className="font-semibold text-slate-900 mb-2">Workers asked ({data.asked.length})</h3>
              {data.asked.length === 0 ? <p className="text-slate-500">No worker has been asked yet. Nobody eligible is online near this address.</p> : (
                <table className="w-full">
                  <thead className="text-slate-500 text-left"><tr><th className="py-1 font-medium">Worker</th><th className="font-medium">Wave</th><th className="font-medium">Distance</th><th className="font-medium">Asked</th><th className="font-medium">Answer</th></tr></thead>
                  <tbody>
                    {data.asked.map((a) => (
                      <tr key={a.workerId} className="border-t border-slate-100">
                        <td className="py-2">{a.name || a.workerId}<div className="text-xs text-slate-500">{a.phone}</div></td>
                        <td>{a.wave}{a.ring ? " · rang" : " · silent"}</td>
                        <td>{a.distanceKm != null ? `${a.distanceKm} km` : "—"}</td>
                        <td>{time(a.sentAt)}</td>
                        <td><span className={`px-2 py-0.5 rounded-full text-xs ${ASK_BADGE[a.status] || ""}`}>{a.status === "sent" ? "waiting" : a.status}</span></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>

            <section>
              <h3 className="font-semibold text-slate-900 mb-2">History</h3>
              <ul className="space-y-1 text-slate-600">
                {(b.history || []).map((h, i) => <li key={i}>{time(h.at)} · {label(h.status)}{h.by ? ` (${h.by})` : ""}{h.note ? ` · ${h.note}` : ""}</li>)}
              </ul>
            </section>

            {b.rating ? <p className="text-slate-600">Customer rating: {"★".repeat(b.rating.stars)}{"☆".repeat(5 - b.rating.stars)} {b.rating.comment ? `· ${b.rating.comment}` : ""}</p> : null}
            {b.status === "cancelled" && b.cancelFee && b.payment?.status === "pending" ? (
              waiveAsk ? (
                <form onSubmit={waive} className="space-y-3 pt-3 border-t border-slate-100">
                  <Field label="Why is the fee being waived?"><textarea autoFocus rows={2} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} className={inputCls} /></Field>
                  <div className="flex justify-end gap-2">
                    <button type="button" onClick={() => setWaiveAsk(false)} disabled={busy} className={btnGhost}>Keep the fee</button>
                    <button type="submit" disabled={busy} className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-slate-900 text-white text-sm font-medium hover:bg-slate-800 disabled:opacity-60">{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}Waive the fee</button>
                  </div>
                </form>
              ) : <div className="flex justify-end pt-3 border-t border-slate-100"><button type="button" onClick={() => setWaiveAsk(true)} className={btnGhost}>Waive the cancellation fee</button></div>
            ) : null}

            {canCancel ? (
              askCancel ? (
                <form onSubmit={cancel} className="space-y-3 pt-3 border-t border-slate-100">
                  <Field label="Why is it being cancelled?"><textarea autoFocus rows={2} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} className={inputCls} /></Field>
                  <div className="flex justify-end gap-2">
                    <button type="button" onClick={() => setAskCancel(false)} disabled={busy} className={btnGhost}>Keep booking</button>
                    <button type="submit" disabled={busy} className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-red-600 text-white text-sm font-medium hover:bg-red-700 disabled:opacity-60">{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}Cancel booking</button>
                  </div>
                </form>
              ) : (
                <div className="flex justify-end pt-3 border-t border-slate-100"><button type="button" onClick={() => setAskCancel(true)} className="px-4 py-2 rounded-lg border border-red-200 text-red-600 text-sm hover:bg-red-50">Cancel this booking</button></div>
              )
            ) : null}
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}

export default function Bookings() {
  const [rows, setRows] = useState([])
  const [counts, setCounts] = useState({})
  // the status tab is the URL (/admin/sp/bookings/<status>), so the sidebar submenu and the tabs are the same thing
  const { status } = useParams()
  const navigate = useNavigate()
  const tab = status === undefined ? "" : status === "all" ? "" : status
  const setTab = (k) => navigate(`/admin/sp/bookings/${k || "all"}`)
  const [search, setSearch] = useState("")
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const [openId, setOpenId] = useState("")

  const load = useCallback(async () => {
    setLoading(true)
    setError("")
    try {
      const res = await svAdmin.bookings.list({ status: tab || undefined, search: search.trim() || undefined, limit: 100 })
      setRows(res?.data?.data?.bookings || [])
      setCounts(res?.data?.data?.counts || {})
    } catch (err) { setError(apiError(err, "Could not load the bookings.")) } finally { setLoading(false) }
  }, [tab, search])
  useEffect(() => { const t = setTimeout(load, 250); return () => clearTimeout(t) }, [load])
  // "ongoing" is a group on the server (accepted .. work_done), so its count is the sum of those statuses
  const countOf = (k) => (k === "ongoing" ? ONGOING.reduce((n, s) => n + (counts[s] || 0), 0) : counts[k])

  return (
    <div className="p-4 lg:p-6 space-y-4">
      <PageHeader title="Bookings" subtitle="Every home-service booking. Open one to see the worker, everyone who was asked, and its history." />
      <div className="flex flex-wrap items-center gap-3">
        <div className="inline-flex rounded-lg border border-slate-200 overflow-hidden">
          {TABS.map((t) => (
            <button key={t.key} type="button" onClick={() => setTab(t.key)} className={`px-3 py-2 text-sm ${tab === t.key ? "bg-slate-900 text-white" : "bg-white text-slate-700 hover:bg-slate-50"}`}>
              {t.label}{t.key && countOf(t.key) ? <span className={`ml-1.5 text-xs ${tab === t.key ? "text-slate-300" : "text-slate-400"}`}>{countOf(t.key)}</span> : null}
            </button>
          ))}
        </div>
        <input type="text" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Booking no., customer name or phone" className="px-3 py-2 w-72 border border-slate-300 rounded-lg text-sm bg-white" />
        <button type="button" onClick={load} className={btnGhost}>Refresh</button>
      </div>
      <Card>
        <ListState loading={loading} error={error} onRetry={load} empty={rows.length === 0} emptyText={search ? "No booking matches." : "No bookings here yet."}>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-slate-500">
                <tr>
                  <th className="text-left font-medium px-4 py-3">Booking</th>
                  <th className="text-left font-medium px-4 py-3">Service</th>
                  <th className="text-left font-medium px-4 py-3">Customer</th>
                  <th className="text-left font-medium px-4 py-3">When</th>
                  <th className="text-left font-medium px-4 py-3">Worker</th>
                  <th className="text-left font-medium px-4 py-3">Total</th>
                  <th className="text-left font-medium px-4 py-3">Status</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((b) => (
                  <tr key={b.id} onClick={() => setOpenId(b.id)} className="border-t border-slate-100 hover:bg-slate-50 cursor-pointer">
                    <td className="px-4 py-3 font-mono text-xs text-slate-700">{b.number}</td>
                    <td className="px-4 py-3 text-slate-900">{b.service.name}{b.quantity > 1 ? ` x${b.quantity}` : ""}</td>
                    <td className="px-4 py-3 text-slate-700">{b.customer.name || "—"}<div className="text-xs text-slate-500">{b.customer.phone}</div></td>
                    <td className="px-4 py-3 text-slate-700">{b.instant ? "Instant" : time(b.scheduledFor)}</td>
                    <td className="px-4 py-3 text-slate-700">{b.worker?.name || "—"}</td>
                    <td className="px-4 py-3 text-slate-700">{money(b.total)}</td>
                    <td className="px-4 py-3"><span className={`px-2 py-0.5 rounded-full text-xs ${BADGE[b.status] || ""}`}>{label(b.status)}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </ListState>
      </Card>
      <BookingDialog id={openId} onClose={() => setOpenId("")} onChanged={load} />
    </div>
  )
}
