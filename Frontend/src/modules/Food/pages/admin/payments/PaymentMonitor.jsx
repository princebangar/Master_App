import { useCallback, useEffect, useState } from "react"
import { Loader2, RefreshCw, Search, X } from "lucide-react"
import { toast } from "sonner"
import { adminAPI } from "@food/api"

const dataOf = (res) => res?.data?.data || {}
const metaOf = (res) => res?.data?.meta || { total: 0, page: 1, totalPages: 1 }
const errOf = (err, fallback) => err?.response?.data?.message || fallback
const money = (n) => (n == null ? "-" : `₹${Number(n).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`)
const when = (d) => (d ? new Date(d).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "-")

const TABS = [
  { key: "overview", label: "Overview" },
  { key: "payments", label: "Payments" },
  { key: "webhooks", label: "Webhooks" },
  { key: "reconciliation", label: "Reconciliation" },
  { key: "alerts", label: "Alerts" },
]

const TONE = {
  paid: "bg-green-100 text-green-700", processed: "bg-green-100 text-green-700", resolved: "bg-green-100 text-green-700",
  pending: "bg-amber-100 text-amber-700", cod_pending: "bg-amber-100 text-amber-700", received: "bg-amber-100 text-amber-700", warning: "bg-amber-100 text-amber-700",
  failed: "bg-red-100 text-red-700", critical: "bg-red-100 text-red-700", open: "bg-red-100 text-red-700",
  partially_refunded: "bg-blue-100 text-blue-700", refunded: "bg-blue-100 text-blue-700", ignored: "bg-slate-100 text-slate-600", info: "bg-slate-100 text-slate-600",
}
const Badge = ({ value }) => <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${TONE[value] || "bg-slate-100 text-slate-600"}`}>{String(value || "-").replace(/_/g, " ")}</span>

function Pager({ meta, page, setPage }) {
  if (!meta || meta.totalPages <= 1) return null
  return (
    <div className="mt-3 flex items-center justify-between text-sm text-slate-600">
      <span>{meta.total} total</span>
      <div className="flex items-center gap-2">
        <button disabled={page <= 1} onClick={() => setPage(page - 1)} className="rounded border px-3 py-1 disabled:opacity-40">Prev</button>
        <span>{page} / {meta.totalPages}</span>
        <button disabled={page >= meta.totalPages} onClick={() => setPage(page + 1)} className="rounded border px-3 py-1 disabled:opacity-40">Next</button>
      </div>
    </div>
  )
}

function Table({ head, rows, empty = "Nothing here" }) {
  return (
    <div className="overflow-x-auto rounded-lg border bg-white">
      <table className="w-full text-left text-sm">
        <thead className="bg-slate-50 text-xs uppercase text-slate-500"><tr>{head.map((h) => <th key={h} className="px-3 py-2 font-medium">{h}</th>)}</tr></thead>
        <tbody>
          {rows.length === 0 ? <tr><td colSpan={head.length} className="px-3 py-8 text-center text-slate-500">{empty}</td></tr> : rows}
        </tbody>
      </table>
    </div>
  )
}

/** Runs a list request whenever its filters or page change. */
function useList(fetcher, key, filters, page) {
  const [rows, setRows] = useState([])
  const [meta, setMeta] = useState(null)
  const [loading, setLoading] = useState(true)
  const filterKey = JSON.stringify(filters)
  const load = useCallback(async () => {
    setLoading(true)
    try {
      const res = await fetcher({ ...JSON.parse(filterKey), page, limit: 25 })
      setRows(dataOf(res)[key] || [])
      setMeta(metaOf(res))
    } catch (err) {
      toast.error(errOf(err, "Could not load"))
    } finally {
      setLoading(false)
    }
  }, [fetcher, key, filterKey, page])
  useEffect(() => { load() }, [load])
  return { rows, meta, loading, reload: load }
}

const Filters = ({ children, onReload }) => (
  <div className="mb-3 flex flex-wrap items-center gap-2">
    {children}
    <button onClick={onReload} className="ml-auto flex items-center gap-1 rounded border bg-white px-3 py-1.5 text-sm"><RefreshCw className="h-4 w-4" />Refresh</button>
  </div>
)
const SearchBox = ({ value, onChange, placeholder }) => (
  <div className="flex items-center gap-2 rounded border bg-white px-2">
    <Search className="h-4 w-4 text-slate-400" />
    <input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} className="w-64 py-1.5 text-sm outline-none" />
  </div>
)
const Select = ({ value, onChange, options, all = "All" }) => (
  <select value={value} onChange={(e) => onChange(e.target.value)} className="rounded border bg-white px-2 py-1.5 text-sm">
    <option value="">{all}</option>
    {options.map((o) => <option key={o} value={o}>{o.replace(/_/g, " ")}</option>)}
  </select>
)

function Overview() {
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const load = useCallback(async () => {
    setLoading(true)
    try { setData(dataOf(await adminAPI.getPaymentsOverview())) } catch (err) { toast.error(errOf(err, "Could not load overview")) } finally { setLoading(false) }
  }, [])
  useEffect(() => { load() }, [load])
  if (loading && !data) return <Loader2 className="mx-auto mt-10 h-6 w-6 animate-spin text-slate-400" />
  if (!data) return null
  const open = data.openAlerts || {}
  const card = (label, value, sub, tone = "") => (
    <div className="rounded-lg border bg-white p-4"><div className="text-xs uppercase text-slate-500">{label}</div><div className={`mt-1 text-2xl font-semibold ${tone}`}>{value}</div>{sub ? <div className="mt-1 text-xs text-slate-500">{sub}</div> : null}</div>
  )
  const openTotal = Object.values(open).reduce((a, b) => a + b, 0)
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {card("Open alerts", openTotal, `${open.critical || 0} critical, ${open.warning || 0} warning`, open.critical ? "text-red-600" : "")}
        {card("Failed webhooks", data.failedWebhooks, "need a look or a retry from the gateway", data.failedWebhooks ? "text-red-600" : "")}
        {card("Customer wallets", money(data.customerWallets?.balance), `${data.customerWallets?.holders || 0} wallets`)}
        {card("Payouts waiting", money((data.payoutsWaiting || []).reduce((a, p) => a + p.amount, 0)), `${(data.payoutsWaiting || []).reduce((a, p) => a + p.count, 0)} requests`)}
      </div>
      <div>
        <h3 className="mb-2 text-sm font-semibold text-slate-700">Payments, last {data.windowDays} days</h3>
        <Table head={["Status", "Count", "Paid", "Refunded"]} rows={(data.payments || []).map((p) => (
          <tr key={p.status} className="border-t"><td className="px-3 py-2"><Badge value={p.status} /></td><td className="px-3 py-2">{p.count}</td><td className="px-3 py-2">{money(p.paid)}</td><td className="px-3 py-2">{money(p.refunded)}</td></tr>
        ))} />
      </div>
      <div>
        <h3 className="mb-2 text-sm font-semibold text-slate-700">Last reconciliation sweep</h3>
        <Table head={["Vertical", "Ran at", "Checked", "Recovered", "Mismatches", "Problems"]} empty="No sweep has run yet" rows={(data.lastReconciliation || []).map((s) => (
          <tr key={s.vertical} className="border-t"><td className="px-3 py-2">{s.vertical}</td><td className="px-3 py-2">{when(s.ranAt)}</td><td className="px-3 py-2">{s.checked}</td><td className="px-3 py-2">{s.recovered}</td><td className="px-3 py-2">{s.mismatches}</td><td className="px-3 py-2">{s.problems}</td></tr>
        ))} />
      </div>
      <div>
        <h3 className="mb-2 text-sm font-semibold text-slate-700">Earnings wallets</h3>
        <Table head={["Owner", "Wallets", "Balance"]} empty="No earnings wallets" rows={(data.earningsWallets || []).map((w) => (
          <tr key={w.ownerType} className="border-t"><td className="px-3 py-2">{w.ownerType}</td><td className="px-3 py-2">{w.holders}</td><td className="px-3 py-2">{money(w.balance)}</td></tr>
        ))} />
      </div>
    </div>
  )
}

function PaymentDetail({ orderId, onClose }) {
  const [p, setP] = useState(null)
  useEffect(() => {
    let live = true
    adminAPI.getPaymentRecord(orderId).then((res) => live && setP(dataOf(res).payment)).catch((err) => { toast.error(errOf(err, "Could not load payment")); onClose() })
    return () => { live = false }
  }, [orderId, onClose])
  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/30" onClick={onClose}>
      <div className="h-full w-full max-w-lg overflow-y-auto bg-white p-5 shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="mb-4 flex items-center justify-between"><h3 className="text-lg font-semibold">Payment record</h3><button onClick={onClose}><X className="h-5 w-5" /></button></div>
        {!p ? <Loader2 className="mx-auto mt-10 h-6 w-6 animate-spin text-slate-400" /> : (
          <div className="space-y-4 text-sm">
            <div className="grid grid-cols-2 gap-2">
              <div><div className="text-xs text-slate-500">Order</div><div className="break-all">{p.orderId}</div></div>
              <div><div className="text-xs text-slate-500">Status</div><Badge value={p.status} /></div>
              <div><div className="text-xs text-slate-500">Method</div>{p.method}</div>
              <div><div className="text-xs text-slate-500">Vertical</div>{p.vertical}</div>
              <div><div className="text-xs text-slate-500">Amount</div>{money(p.amount)}</div>
              <div><div className="text-xs text-slate-500">Paid / refunded</div>{money(p.paid)} / {money(p.refunded)}</div>
              <div className="col-span-2"><div className="text-xs text-slate-500">Gateway order / payment</div><div className="break-all">{p.gateway?.orderId || "-"} / {p.gateway?.paymentId || "-"}</div></div>
            </div>
            <div>
              <h4 className="mb-1 font-semibold">Refunds</h4>
              {(p.refunds || []).length === 0 ? <div className="text-slate-500">None</div> : p.refunds.map((r, i) => (
                <div key={r.key || i} className="mb-1 flex items-center justify-between rounded border p-2"><span>{money(r.amount)} to {r.destination || "-"}</span><Badge value={r.status} /></div>
              ))}
            </div>
            <div>
              <h4 className="mb-1 font-semibold">History</h4>
              {(p.history || []).map((h, i) => (
                <div key={h.ref || i} className="mb-1 rounded border p-2"><div className="flex justify-between"><span className="font-medium">{String(h.kind || "").replace(/_/g, " ")}{h.amount ? ` · ${money(h.amount)}` : ""}</span><span className="text-slate-500">{when(h.at)}</span></div>{h.source ? <div className="text-xs text-slate-500">via {h.source}{h.note ? ` · ${h.note}` : ""}</div> : null}</div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

const PAY_STATUS = ["pending", "cod_pending", "paid", "failed", "partially_refunded", "refunded"]
function Payments() {
  const [status, setStatus] = useState(""); const [vertical, setVertical] = useState(""); const [method, setMethod] = useState("")
  const [search, setSearch] = useState(""); const [q, setQ] = useState(""); const [page, setPage] = useState(1); const [open, setOpen] = useState(null)
  useEffect(() => { const t = setTimeout(() => { setQ(search.trim()); setPage(1) }, 400); return () => clearTimeout(t) }, [search])
  const { rows, meta, loading, reload } = useList(adminAPI.getPaymentRecords, "payments", { status, vertical, method, search: q }, page)
  const close = useCallback(() => setOpen(null), [])
  return (
    <div>
      <Filters onReload={reload}>
        <SearchBox value={search} onChange={setSearch} placeholder="Order, user or gateway id" />
        <Select value={status} onChange={(v) => { setStatus(v); setPage(1) }} options={PAY_STATUS} all="Any status" />
        <Select value={vertical} onChange={(v) => { setVertical(v); setPage(1) }} options={["food", "quickCommerce"]} all="Any vertical" />
        <Select value={method} onChange={(v) => { setMethod(v); setPage(1) }} options={["cash", "razorpay", "razorpay_qr", "wallet"]} all="Any method" />
      </Filters>
      {loading ? <Loader2 className="mx-auto mt-10 h-6 w-6 animate-spin text-slate-400" /> : (
        <Table head={["Created", "Order", "Vertical", "Method", "Status", "Amount", "Paid", "Refunded"]} rows={rows.map((p) => (
          <tr key={p.id} className="cursor-pointer border-t hover:bg-slate-50" onClick={() => setOpen(p.orderId)}>
            <td className="px-3 py-2">{when(p.createdAt)}</td><td className="px-3 py-2 font-mono text-xs">{String(p.orderId).slice(-8)}</td><td className="px-3 py-2">{p.vertical}</td><td className="px-3 py-2">{p.method}</td>
            <td className="px-3 py-2"><Badge value={p.status} /></td><td className="px-3 py-2">{money(p.amount)}</td><td className="px-3 py-2">{money(p.paid)}</td><td className="px-3 py-2">{money(p.refunded)}</td>
          </tr>
        ))} />
      )}
      <Pager meta={meta} page={page} setPage={setPage} />
      {open ? <PaymentDetail orderId={open} onClose={close} /> : null}
    </div>
  )
}

function Webhooks() {
  const [status, setStatus] = useState(""); const [search, setSearch] = useState(""); const [q, setQ] = useState(""); const [page, setPage] = useState(1); const [open, setOpen] = useState(null)
  useEffect(() => { const t = setTimeout(() => { setQ(search.trim()); setPage(1) }, 400); return () => clearTimeout(t) }, [search])
  const { rows, meta, loading, reload } = useList(adminAPI.getPaymentWebhooks, "events", { status, search: q }, page)
  const show = async (e) => {
    try { setOpen(dataOf(await adminAPI.getPaymentWebhook(e.eventId)).event) } catch (err) { toast.error(errOf(err, "Could not load event")) }
  }
  return (
    <div>
      <Filters onReload={reload}>
        <SearchBox value={search} onChange={setSearch} placeholder="Event, payment or gateway order id" />
        <Select value={status} onChange={(v) => { setStatus(v); setPage(1) }} options={["received", "processed", "ignored", "failed"]} all="Any status" />
      </Filters>
      {loading ? <Loader2 className="mx-auto mt-10 h-6 w-6 animate-spin text-slate-400" /> : (
        <Table head={["Received", "Event", "Status", "Amount", "Payment id", "Error"]} rows={rows.map((e) => (
          <tr key={e.id} className="cursor-pointer border-t hover:bg-slate-50" onClick={() => show(e)}>
            <td className="px-3 py-2">{when(e.receivedAt)}</td><td className="px-3 py-2">{e.event}</td><td className="px-3 py-2"><Badge value={e.status} /></td>
            <td className="px-3 py-2">{money(e.amount)}</td><td className="px-3 py-2 font-mono text-xs">{e.gatewayPaymentId || "-"}</td><td className="max-w-xs truncate px-3 py-2 text-red-600">{e.error || ""}</td>
          </tr>
        ))} />
      )}
      <Pager meta={meta} page={page} setPage={setPage} />
      {open ? (
        <div className="fixed inset-0 z-50 flex justify-end bg-black/30" onClick={() => setOpen(null)}>
          <div className="h-full w-full max-w-lg overflow-y-auto bg-white p-5 shadow-xl" onClick={(e) => e.stopPropagation()}>
            <div className="mb-3 flex items-center justify-between"><h3 className="text-lg font-semibold">Webhook event</h3><button onClick={() => setOpen(null)}><X className="h-5 w-5" /></button></div>
            <pre className="whitespace-pre-wrap break-all rounded bg-slate-50 p-3 text-xs">{JSON.stringify(open, null, 2)}</pre>
          </div>
        </div>
      ) : null}
    </div>
  )
}

function Reconciliation() {
  const [vertical, setVertical] = useState(""); const [page, setPage] = useState(1)
  const { rows, meta, loading, reload } = useList(adminAPI.getPaymentReconciliation, "reports", { vertical }, page)
  return (
    <div>
      <Filters onReload={reload}><Select value={vertical} onChange={(v) => { setVertical(v); setPage(1) }} options={["food", "quickCommerce"]} all="Any vertical" /></Filters>
      {loading ? <Loader2 className="mx-auto mt-10 h-6 w-6 animate-spin text-slate-400" /> : (
        <Table head={["Ran at", "Vertical", "Checked", "Recovered", "Mismatches", "Problems"]} empty="No sweeps yet" rows={rows.map((r) => (
          <tr key={r.id} className="border-t align-top">
            <td className="px-3 py-2">{when(r.ranAt)}</td><td className="px-3 py-2">{r.vertical}</td><td className="px-3 py-2">{r.checked}</td><td className="px-3 py-2">{r.recovered}</td>
            <td className="px-3 py-2">{(r.mismatches || []).length}</td>
            <td className="px-3 py-2 text-red-600">{(r.problems || []).length ? (r.problems || []).map((p) => p).join("; ") : "0"}</td>
          </tr>
        ))} />
      )}
      <Pager meta={meta} page={page} setPage={setPage} />
    </div>
  )
}

function Alerts() {
  const [status, setStatus] = useState("open"); const [severity, setSeverity] = useState(""); const [page, setPage] = useState(1)
  const { rows, meta, loading, reload } = useList(adminAPI.getPaymentAlerts, "alerts", { status, severity }, page)
  const resolve = async (a) => {
    const note = window.prompt("Note (optional): what did you do about it?", "")
    if (note === null) return
    try { await adminAPI.resolvePaymentAlert(a.id, note); toast.success("Alert resolved"); reload() } catch (err) { toast.error(errOf(err, "Could not resolve")) }
  }
  return (
    <div>
      <Filters onReload={reload}>
        <select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1) }} className="rounded border bg-white px-2 py-1.5 text-sm"><option value="open">Open</option><option value="resolved">Resolved</option></select>
        <Select value={severity} onChange={(v) => { setSeverity(v); setPage(1) }} options={["critical", "warning", "info"]} all="Any severity" />
      </Filters>
      {loading ? <Loader2 className="mx-auto mt-10 h-6 w-6 animate-spin text-slate-400" /> : (
        <Table head={["Last seen", "Severity", "Kind", "Message", "Count", ""]} empty={status === "open" ? "No open alerts" : "Nothing resolved yet"} rows={rows.map((a) => (
          <tr key={a.id} className="border-t align-top">
            <td className="px-3 py-2">{when(a.lastAt)}</td><td className="px-3 py-2"><Badge value={a.severity} /></td><td className="px-3 py-2">{String(a.kind).replace(/_/g, " ")}</td>
            <td className="max-w-md px-3 py-2"><div className="font-medium">{a.title}</div>{a.detail ? <div className="text-xs text-slate-500">{a.detail}</div> : null}{a.resolvedNote ? <div className="text-xs text-green-700">Note: {a.resolvedNote}</div> : null}</td><td className="px-3 py-2">{a.count}</td>
            <td className="px-3 py-2">{a.status === "open" ? <button onClick={() => resolve(a)} className="rounded border px-2 py-1 text-xs hover:bg-slate-50">Resolve</button> : <span className="text-xs text-slate-500">{a.resolvedBy || ""}</span>}</td>
          </tr>
        ))} />
      )}
      <Pager meta={meta} page={page} setPage={setPage} />
    </div>
  )
}

/** Payments monitor: what was paid, what the gateway told us, whether the nightly-ish sweep found drift, and what needs a human. */
export default function PaymentMonitor() {
  const [tab, setTab] = useState("overview")
  return (
    <div className="p-4 lg:p-6">
      <h1 className="mb-4 text-xl font-semibold text-slate-900">Payment Monitor</h1>
      <div className="mb-4 flex gap-1 border-b">
        {TABS.map((t) => (
          <button key={t.key} onClick={() => setTab(t.key)} className={`-mb-px border-b-2 px-4 py-2 text-sm ${tab === t.key ? "border-slate-900 font-semibold text-slate-900" : "border-transparent text-slate-500"}`}>{t.label}</button>
        ))}
      </div>
      {tab === "overview" ? <Overview /> : tab === "payments" ? <Payments /> : tab === "webhooks" ? <Webhooks /> : tab === "reconciliation" ? <Reconciliation /> : <Alerts />}
    </div>
  )
}
