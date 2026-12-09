import { useCallback, useEffect, useState } from "react"
import { useNavigate, useParams } from "react-router-dom"
import { Loader2 } from "lucide-react"
import { toast } from "sonner"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@food/components/ui/dialog"
import { svAdmin, apiError } from "./api"
import { Card, Field, ListState, PageHeader, btnGhost, inputCls } from "./common"

/*
 * Customers: everyone who has booked a home service, with their bookings, what they paid, and a services-only block.
 * Blocking stops new home-service bookings; the person's Food / Rides use is untouched and they can still raise a ticket.
 * The tab is the URL (/admin/sp/customers/all | /blocked) so the sidebar submenu and the tabs are the same thing.
 */
const TABS = [{ key: "all", label: "All customers" }, { key: "blocked", label: "Blocked" }]
const rupees = (n) => `₹${Number(n || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`
const day = (d) => (d ? new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "—")
const time = (d) => (d ? new Date(d).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "numeric", minute: "2-digit" }) : "—")
const label = (s) => String(s || "").replace(/_/g, " ")

function CustomerDialog({ id, onClose, onChanged }) {
  const [data, setData] = useState(null)
  const [error, setError] = useState("")
  const [askBlock, setAskBlock] = useState(false)
  const [reason, setReason] = useState("")
  const [busy, setBusy] = useState(false)
  const load = useCallback(async () => {
    setError("")
    try { setData((await svAdmin.customers.get(id))?.data?.data) } catch (err) { setError(apiError(err, "Could not load this customer.")) }
  }, [id])
  useEffect(() => { setData(null); setAskBlock(false); setReason(""); if (id) load() }, [id, load])

  const act = async (fn, okText) => {
    if (busy) return
    setBusy(true)
    try { await fn(); toast.success(okText); setAskBlock(false); setReason(""); await load(); onChanged() } catch (err) { toast.error(apiError(err, "Could not do that.")) } finally { setBusy(false) }
  }
  const block = (e) => {
    e.preventDefault()
    if (reason.trim().length < 3) return toast.error("Write a reason (at least 3 characters).")
    return act(() => svAdmin.customers.block(id, reason.trim()), "Customer blocked from home services")
  }
  const c = data?.customer

  return (
    <Dialog open={Boolean(id)} onOpenChange={(o) => { if (!o && !busy) onClose() }}>
      <DialogContent className="max-w-3xl bg-white p-6 sm:p-7 max-h-[90vh] overflow-y-auto">
        <DialogHeader className="mb-2 pr-8"><DialogTitle>{c?.name || "Customer"}</DialogTitle></DialogHeader>
        {error ? <p role="alert" className="text-sm text-red-600">{error} <button type="button" onClick={load} className="underline">Try again</button></p> : null}
        {!c && !error ? <div className="p-8 flex justify-center"><Loader2 className="h-6 w-6 animate-spin text-slate-400" /></div> : null}
        {c ? (
          <div className="space-y-4 text-sm">
            <div className="grid sm:grid-cols-2 gap-x-6 gap-y-1 text-slate-700">
              <div>Phone: <span className="text-slate-900">{c.phone || "—"}</span></div>
              <div>Email: <span className="text-slate-900">{c.email || "—"}</span></div>
              <div>Account since: {day(c.joinedAt)}</div>
              <div>First booking: {day(c.firstBookingAt)}</div>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
              {[["Bookings", c.bookings], ["Completed", c.completed], ["Cancelled", c.cancelled], ["Paid", rupees(c.spent)], ["Tickets", c.tickets]].map(([k, v]) => (
                <div key={k} className="border border-slate-200 rounded-lg p-2"><div className="text-xs text-slate-500">{k}</div><div className="font-semibold text-slate-900">{v}</div></div>
              ))}
            </div>

            {c.blocked ? (
              <div className="rounded-lg bg-red-50 border border-red-200 p-3 flex flex-wrap items-center justify-between gap-2">
                <div><div className="font-medium text-red-700">Blocked from home services since {day(c.block?.at)}</div><div className="text-red-700">{c.block?.reason}</div></div>
                <button type="button" disabled={busy} onClick={() => act(() => svAdmin.customers.unblock(id), "Customer can book again")} className={btnGhost}>{busy ? "Working…" : "Unblock"}</button>
              </div>
            ) : askBlock ? (
              <form onSubmit={block} className="rounded-lg border border-red-200 p-3 space-y-3">
                <Field label="Why are you blocking this customer?" hint="They will not be able to book home services. Food and Rides are not affected.">
                  <input autoFocus value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} className={inputCls} placeholder="e.g. Abusive to workers" />
                </Field>
                <div className="flex justify-end gap-2">
                  <button type="button" onClick={() => setAskBlock(false)} disabled={busy} className={btnGhost}>Cancel</button>
                  <button type="submit" disabled={busy || reason.trim().length < 3} title={reason.trim().length < 3 ? "Write a reason first (at least 3 characters)" : undefined} className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-red-600 text-white text-sm font-medium hover:bg-red-700 disabled:opacity-60 disabled:cursor-not-allowed">{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}Block</button>
                </div>
              </form>
            ) : (
              <div className="flex justify-end"><button type="button" onClick={() => setAskBlock(true)} className="px-4 py-2 rounded-lg border border-red-200 text-red-600 text-sm hover:bg-red-50">Block from home services</button></div>
            )}

            <div>
              <div className="font-medium text-slate-900 mb-2">Latest bookings</div>
              {data.bookings?.length ? (
                <div className="border border-slate-200 rounded-lg overflow-x-auto">
                  <table className="w-full text-sm">
                    <tbody>
                      {data.bookings.map((b) => (
                        <tr key={b.id} className="border-t border-slate-100 first:border-t-0">
                          <td className="px-3 py-2 font-mono text-xs text-slate-700">{b.number}</td>
                          <td className="px-3 py-2 text-slate-900">{b.service?.name}</td>
                          <td className="px-3 py-2 text-slate-700">{b.instant ? "Instant" : time(b.scheduledFor)}</td>
                          <td className="px-3 py-2 text-slate-700">{rupees(b.total)}</td>
                          <td className="px-3 py-2 text-slate-600 capitalize">{label(b.status)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : <p className="text-slate-500">No bookings.</p>}
            </div>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

export default function Customers() {
  const { tab: param } = useParams()
  const tab = param === "blocked" ? "blocked" : "all"
  const navigate = useNavigate()
  const [rows, setRows] = useState([])
  const [total, setTotal] = useState(0)
  const [blockedCount, setBlockedCount] = useState(0)
  const [search, setSearch] = useState("")
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const [openId, setOpenId] = useState("")

  const load = useCallback(async () => {
    setLoading(true)
    setError("")
    try {
      const d = (await svAdmin.customers.list({ blocked: tab === "blocked" ? "1" : undefined, search: search.trim() || undefined, limit: 100 }))?.data?.data
      setRows(d?.customers || []); setTotal(d?.total || 0); setBlockedCount(d?.counts?.blocked || 0)
    } catch (err) { setError(apiError(err, "Could not load the customers.")) } finally { setLoading(false) }
  }, [tab, search])
  useEffect(() => { const t = setTimeout(load, 250); return () => clearTimeout(t) }, [load])

  return (
    <div className="p-4 lg:p-6 space-y-4">
      <PageHeader title="Customers" subtitle="Everyone who has booked a home service. Open one to see their bookings, or block them from booking services." />
      <div className="flex flex-wrap items-center gap-3">
        <div className="inline-flex rounded-lg border border-slate-200 overflow-hidden">
          {TABS.map((t) => (
            <button key={t.key} type="button" onClick={() => navigate(`/admin/sp/customers/${t.key}`)} className={`px-3 py-2 text-sm ${tab === t.key ? "bg-slate-900 text-white" : "bg-white text-slate-700 hover:bg-slate-50"}`}>
              {t.label}{t.key === "blocked" && blockedCount ? <span className={`ml-1.5 text-xs ${tab === t.key ? "text-slate-300" : "text-slate-400"}`}>{blockedCount}</span> : null}
            </button>
          ))}
        </div>
        <input type="text" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name or phone" className="px-3 py-2 w-64 border border-slate-300 rounded-lg text-sm bg-white" />
        <button type="button" onClick={load} className={btnGhost}>Refresh</button>
        {!loading && !error ? <span className="text-sm text-slate-500">{total} customer{total === 1 ? "" : "s"}</span> : null}
      </div>
      <Card>
        <ListState loading={loading} error={error} onRetry={load} empty={rows.length === 0} emptyText={search ? "No customer matches." : tab === "blocked" ? "No customer is blocked." : "No customer has booked a home service yet."}>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-slate-500">
                <tr>
                  <th className="text-left font-medium px-4 py-3">Customer</th>
                  <th className="text-right font-medium px-4 py-3">Bookings</th>
                  <th className="text-right font-medium px-4 py-3">Completed</th>
                  <th className="text-right font-medium px-4 py-3">Cancelled</th>
                  <th className="text-right font-medium px-4 py-3">Paid</th>
                  <th className="text-left font-medium px-4 py-3">Last booking</th>
                  <th className="text-left font-medium px-4 py-3">Status</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((c) => (
                  <tr key={c.id} onClick={() => setOpenId(c.id)} className="border-t border-slate-100 hover:bg-slate-50 cursor-pointer">
                    <td className="px-4 py-3 text-slate-900">{c.name || "—"}<div className="text-xs text-slate-500">{c.phone}</div></td>
                    <td className="px-4 py-3 text-right text-slate-700">{c.bookings}</td>
                    <td className="px-4 py-3 text-right text-slate-700">{c.completed}</td>
                    <td className="px-4 py-3 text-right text-slate-700">{c.cancelled}</td>
                    <td className="px-4 py-3 text-right text-slate-700">{rupees(c.spent)}</td>
                    <td className="px-4 py-3 text-slate-700">{day(c.lastBookingAt)}</td>
                    <td className="px-4 py-3">{c.blocked ? <span title={c.blockReason} className="px-2 py-0.5 rounded-full text-xs bg-red-50 text-red-700">Blocked</span> : <span className="px-2 py-0.5 rounded-full text-xs bg-emerald-50 text-emerald-700">Active</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </ListState>
      </Card>
      <CustomerDialog id={openId} onClose={() => setOpenId("")} onChanged={load} />
    </div>
  )
}
