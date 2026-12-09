import { useCallback, useEffect, useMemo, useState } from "react"
import { useNavigate, useParams } from "react-router-dom"
import { Download } from "lucide-react"
import { svAdmin, apiError } from "./api"
import { Card, ListState, PageHeader, btnGhost } from "./common"

/*
 * Home-services reports for a date range (India time, both days included; at most 366 days). The report is the URL
 * (/admin/sp/reports/<bookings|revenue|workers|cancellations>), so the sidebar submenu and the tabs are the same thing.
 * "Export CSV" downloads exactly the rows on screen (built in the browser; cells that start with = + - @ are prefixed so
 * a spreadsheet does not run them as formulas).
 */
const rupees = (n) => `₹${Number(n || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`
const time = (d) => (d ? new Date(d).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "numeric", minute: "2-digit" }) : "—")
const istDay = (d) => new Date(d.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10)

// Each report: its columns (key, title, how to show it); `money` columns are rupees.
const REPORTS = {
  bookings: {
    label: "Booking report",
    cols: [["day", "Day"], ["total", "Bookings"], ["instant", "Instant"], ["scheduled", "Scheduled"], ["completed", "Completed"], ["ongoing", "Ongoing"], ["searching", "Searching"], ["cancelled", "Cancelled"], ["noWorker", "No worker"], ["bookedValue", "Booked value", "money"]],
    totals: (t) => [["Bookings", t.total], ["Completed", t.completed], ["Completion rate", `${t.completionRate}%`], ["Cancelled", t.cancelled], ["No worker found", t.noWorker], ["Booked value", rupees(t.bookedValue)]],
  },
  revenue: {
    label: "Revenue report",
    cols: [["day", "Day (paid)"], ["payments", "Payments"], ["jobs", "Jobs"], ["fees", "Cancel fees"], ["jobRevenue", "Job revenue", "money"], ["feeRevenue", "Fee revenue", "money"], ["online", "Online", "money"], ["cash", "Cash", "money"], ["gross", "Total", "money"], ["commission", "Commission", "money"], ["workerShare", "Worker share", "money"]],
    totals: (t) => [["Total received", rupees(t.gross)], ["Admin commission", rupees(t.commission)], ["Worker share", rupees(t.workerShare)], ["Online", rupees(t.online)], ["Cash", rupees(t.cash)], ["Paid jobs", t.jobs]],
  },
  workers: {
    label: "Worker performance",
    cols: [["name", "Worker"], ["phone", "Phone"], ["status", "Status"], ["asked", "Asked"], ["accepted", "Accepted"], ["declined", "Declined"], ["acceptRate", "Accept %"], ["completed", "Completed"], ["earnings", "Earnings", "money"], ["avgRating", "Rating"], ["ratings", "Ratings"], ["gaveBackAllTime", "Gave back (all time)"]],
  },
  cancellations: {
    label: "Cancellation report",
    cols: [["number", "Booking"], ["service", "Service"], ["customer", "Customer"], ["phone", "Phone"], ["by", "Cancelled by"], ["stage", "Stage"], ["reason", "Reason"], ["fee", "Fee", "money"], ["feeStatus", "Fee status"], ["at", "When", "time"]],
    totals: (t) => [["Cancelled", t.cancelled], ...Object.entries(t.byWho || {}).map(([k, v]) => [`By ${k}`, v]), ["Fees charged", rupees(t.feesCharged)], ["Fees paid", rupees(t.feesPaid)], ["Fees waived", t.feesWaived]],
  },
}
const KINDS = Object.keys(REPORTS)

const show = (v, kind) => (v === null || v === undefined || v === "" ? "—" : kind === "money" ? rupees(v) : kind === "time" ? time(v) : String(v))
const csvCell = (v) => {
  let s = v === null || v === undefined ? "" : String(v)
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

function Stat({ label, value }) {
  return <div className="bg-white border border-slate-200 rounded-xl p-4"><div className="text-xs font-medium text-slate-500">{label}</div><div className="text-lg font-semibold text-slate-900 mt-1">{value}</div></div>
}

export default function Reports() {
  const { kind: param } = useParams()
  const kind = KINDS.includes(param) ? param : "bookings"
  const def = REPORTS[kind]
  const navigate = useNavigate()
  const today = useMemo(() => istDay(new Date()), [])
  const [from, setFrom] = useState(() => istDay(new Date(Date.now() - 29 * 86_400_000)))
  const [to, setTo] = useState(today)
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")

  const load = useCallback(async () => {
    if (!from || !to) return
    setLoading(true)
    setError("")
    try { setData((await svAdmin.report(kind, { from, to }))?.data?.data || null) } catch (err) { setData(null); setError(apiError(err, "Could not load the report.")) } finally { setLoading(false) }
  }, [kind, from, to])
  useEffect(() => { const t = setTimeout(load, 250); return () => clearTimeout(t) }, [load])

  const rows = data?.rows || []
  const exportCsv = () => {
    const lines = [def.cols.map(([, title]) => csvCell(title)).join(","), ...rows.map((r) => def.cols.map(([k, , t]) => csvCell(t === "time" && r[k] ? new Date(r[k]).toISOString() : r[k])).join(","))]
    const blob = new Blob([`﻿${lines.join("\r\n")}`], { type: "text/csv;charset=utf-8" })
    const a = document.createElement("a")
    a.href = URL.createObjectURL(blob)
    a.download = `home-services-${kind}-${from}-to-${to}.csv`
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  }

  return (
    <div className="p-4 lg:p-6 space-y-4">
      <PageHeader title="Reports" subtitle="Home-services numbers for the days you pick (India time). Export any report as CSV." />
      <div className="flex flex-wrap items-center gap-3">
        <div className="inline-flex rounded-lg border border-slate-200 overflow-hidden">
          {KINDS.map((k) => (
            <button key={k} type="button" onClick={() => navigate(`/admin/sp/reports/${k}`)} className={`px-3 py-2 text-sm ${kind === k ? "bg-slate-900 text-white" : "bg-white text-slate-700 hover:bg-slate-50"}`}>{REPORTS[k].label}</button>
          ))}
        </div>
        <label className="text-sm text-slate-600">From <input type="date" value={from} max={to || today} onChange={(e) => setFrom(e.target.value)} className="ml-1 px-2 py-1.5 border border-slate-300 rounded-lg text-sm bg-white" /></label>
        <label className="text-sm text-slate-600">To <input type="date" value={to} min={from} max={today} onChange={(e) => setTo(e.target.value)} className="ml-1 px-2 py-1.5 border border-slate-300 rounded-lg text-sm bg-white" /></label>
        <button type="button" onClick={load} className={btnGhost}>Refresh</button>
        <button type="button" onClick={exportCsv} disabled={loading || !rows.length} className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-slate-300 text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-50"><Download className="h-4 w-4" />Export CSV</button>
      </div>

      {def.totals && data?.totals && !loading ? (
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">{def.totals(data.totals).map(([k, v]) => <Stat key={k} label={k} value={v} />)}</div>
      ) : null}

      {kind === "cancellations" && data?.reasons?.length && !loading ? (
        <Card>
          <div className="px-4 py-3 border-b border-slate-100 font-medium text-slate-900">Top reasons</div>
          <div className="p-4 flex flex-wrap gap-2">{data.reasons.map((r) => <span key={r.reason} className="px-3 py-1 rounded-full bg-slate-100 text-sm text-slate-700">{r.reason} · {r.count}</span>)}</div>
        </Card>
      ) : null}

      <Card>
        <ListState loading={loading} error={error} onRetry={load} empty={rows.length === 0} emptyText="Nothing in these days.">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-slate-500">
                <tr>{def.cols.map(([k, title]) => <th key={k} className="text-left font-medium px-4 py-3 whitespace-nowrap">{title}</th>)}</tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={r.id || r.day || i} className="border-t border-slate-100">
                    {def.cols.map(([k, , t]) => <td key={k} className="px-4 py-2 text-slate-700 whitespace-nowrap">{show(r[k], t)}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </ListState>
      </Card>
    </div>
  )
}
