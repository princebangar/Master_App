import { useCallback, useEffect, useState } from "react"
import { Link } from "react-router-dom"
import { svAdmin, apiError } from "./api"
import { Card, PageHeader, btnGhost } from "./common"
import { Loader2 } from "lucide-react"

/*
 * Home-services dashboard: one look at what needs attention. Built only from APIs that exist: booking counts + latest bookings
 * (GET /bookings), worker counts (GET /workers), withdrawal requests (GET /payouts), the money summary (GET /finance/summary) and
 * support tickets waiting for an answer (GET /support/tickets?waiting=1).
 * Each part loads on its own, so an admin without money permission still sees bookings and workers.
 */
const ONGOING = ["accepted", "on_the_way", "arrived", "in_progress", "work_done"]
const rupees = (n) => `₹${Number(n || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`
const time = (d) => (d ? new Date(d).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "numeric", minute: "2-digit" }) : "—")
const label = (s) => String(s || "").replace(/_/g, " ")

function Tile({ label: name, value, to, tone = "text-slate-900" }) {
  const body = (
    <div className="bg-white border border-slate-200 rounded-xl p-4 h-full hover:border-slate-300">
      <div className="text-xs font-medium text-slate-500">{name}</div>
      <div className={`text-2xl font-semibold mt-1 ${tone}`}>{value}</div>
    </div>
  )
  return to ? <Link to={to}>{body}</Link> : body
}

export default function Dashboard() {
  const [d, setD] = useState(null)
  const [loading, setLoading] = useState(true)

  const load = useCallback(async () => {
    setLoading(true)
    const [b, w, p, f, t] = await Promise.allSettled([
      svAdmin.bookings.list({ limit: 8 }),
      svAdmin.workers.list({ limit: 1 }),
      svAdmin.finance.payouts({ status: "pending", limit: 1 }),
      svAdmin.finance.summary(),
      svAdmin.tickets.list({ waiting: "1", limit: 1 }),
    ])
    const val = (r) => (r.status === "fulfilled" ? r.value?.data?.data : null)
    setD({
      bookings: val(b), workers: val(w), payouts: val(p), money: val(f)?.summary || null, tickets: val(t),
      errors: [b, w, p, f, t].filter((r) => r.status === "rejected").map((r) => apiError(r.reason, "")).filter(Boolean),
    })
    setLoading(false)
  }, [])
  useEffect(() => { load() }, [load])

  if (loading && !d) return <div className="p-10 flex justify-center"><Loader2 className="h-6 w-6 animate-spin text-slate-400" /></div>

  const bc = d?.bookings?.counts || {}
  const wc = d?.workers?.counts || {}
  const all = Object.values(bc).reduce((n, x) => n + x, 0)
  const ongoing = ONGOING.reduce((n, k) => n + (bc[k] || 0), 0)
  const pendingPay = d?.payouts?.counts?.pending
  const m = d?.money

  return (
    <div className="p-4 lg:p-6 space-y-5">
      <PageHeader title="Dashboard" subtitle="Home services at a glance. Click a number to open that list."
        action={<button type="button" onClick={load} disabled={loading} className={btnGhost}>{loading ? "Refreshing…" : "Refresh"}</button>} />
      {d?.errors?.length ? <p role="alert" className="text-sm text-red-600">Some parts could not load: {[...new Set(d.errors)].join(" · ")}</p> : null}

      {d?.bookings ? (
        <section className="space-y-2">
          <h2 className="text-sm font-semibold text-slate-700">Bookings</h2>
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
            <Tile label="All bookings" value={all} to="/admin/sp/bookings/all" />
            <Tile label="Searching" value={bc.searching || 0} to="/admin/sp/bookings/searching" tone="text-amber-600" />
            <Tile label="Ongoing" value={ongoing} to="/admin/sp/bookings/ongoing" tone="text-blue-600" />
            <Tile label="Completed" value={bc.completed || 0} to="/admin/sp/bookings/completed" tone="text-emerald-600" />
            <Tile label="Cancelled" value={bc.cancelled || 0} to="/admin/sp/bookings/cancelled" />
            <Tile label="No worker found" value={bc.no_worker || 0} to="/admin/sp/bookings/no_worker" tone="text-red-600" />
          </div>
        </section>
      ) : null}

      {d?.workers || d?.payouts || d?.tickets ? (
        <section className="space-y-2">
          <h2 className="text-sm font-semibold text-slate-700">Needs attention</h2>
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
            {d?.workers ? <Tile label="Workers waiting for approval" value={wc.pending || 0} to="/admin/sp/workers/pending" tone={wc.pending ? "text-amber-600" : "text-slate-900"} /> : null}
            {d?.workers ? <Tile label="Approved workers" value={wc.approved || 0} to="/admin/sp/workers/approved" /> : null}
            {d?.workers ? <Tile label="Suspended workers" value={wc.suspended || 0} to="/admin/sp/workers/suspended" /> : null}
            {d?.tickets ? <Tile label="Tickets waiting for an answer" value={d.tickets.total || 0} to="/admin/sp/support/open" tone={d.tickets.total ? "text-amber-600" : "text-slate-900"} /> : null}
            {d?.tickets ? <Tile label="Refund requests open" value={d.tickets.counts?.refundOpen || 0} to="/admin/sp/support/refund" tone={d.tickets.counts?.refundOpen ? "text-red-600" : "text-slate-900"} /> : null}
            {d?.payouts ? <Tile label="Withdrawal requests waiting" value={pendingPay ? `${pendingPay.count} · ${rupees(pendingPay.amount)}` : 0} to="/admin/sp/money/pending" tone={pendingPay?.count ? "text-amber-600" : "text-slate-900"} /> : null}
          </div>
        </section>
      ) : null}

      {m ? (
        <section className="space-y-2">
          <h2 className="text-sm font-semibold text-slate-700">Money (all time)</h2>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <Tile label="Revenue (paid jobs)" value={rupees(Number(m.online?.gross || 0) + Number(m.cash?.gross || 0))} to="/admin/sp/finance" />
            <Tile label="Admin commission" value={rupees(m.commissionTotal)} to="/admin/sp/finance" tone="text-emerald-600" />
            <Tile label="Worker wallets" value={rupees(m.workerBalances)} to="/admin/sp/finance" />
            <Tile label="Workers owe (cash)" value={rupees(m.owed)} to="/admin/sp/finance" tone={m.owed ? "text-red-600" : "text-slate-900"} />
          </div>
        </section>
      ) : null}

      {d?.bookings ? (
        <Card>
          <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between">
            <span className="font-medium text-slate-900">Latest bookings</span>
            <Link to="/admin/sp/bookings/all" className="text-sm text-blue-600 hover:underline">View all</Link>
          </div>
          {d.bookings.bookings?.length ? (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <tbody>
                  {d.bookings.bookings.map((b) => (
                    <tr key={b.id} className="border-t border-slate-100 first:border-t-0">
                      <td className="px-4 py-2 font-mono text-xs text-slate-700">{b.number}</td>
                      <td className="px-4 py-2 text-slate-900">{b.service?.name}</td>
                      <td className="px-4 py-2 text-slate-700">{b.customer?.name || "—"}</td>
                      <td className="px-4 py-2 text-slate-700">{b.instant ? "Instant" : time(b.scheduledFor)}</td>
                      <td className="px-4 py-2 text-slate-700">{rupees(b.total)}</td>
                      <td className="px-4 py-2 text-slate-600 capitalize">{label(b.status)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <div className="p-6 text-center text-sm text-slate-500">No bookings yet.</div>}
        </Card>
      ) : null}
    </div>
  )
}
