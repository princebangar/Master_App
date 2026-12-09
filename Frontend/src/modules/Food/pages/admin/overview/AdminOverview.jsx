import { useEffect, useMemo, useState } from "react"
import { Link, useLocation } from "react-router-dom"
import { Loader2, RefreshCw } from "lucide-react"
import { adminAPI } from "@food/api"
import { currentAdminBase } from "@food/components/admin/AdminSidebar"

/**
 * One overview screen for the sidebar's summary pages: orders, payments, finance,
 * and the four report summaries. Every figure comes from the live admin API
 * (dashboard-stats, the orders list totals, the ledger summary); nothing is invented.
 * A figure that failed to load shows "-" with a visible error, never a made-up 0.
 */

const inr = (n) => `₹${Number(n || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`
const num = (n) => Number(n || 0).toLocaleString("en-IN")
const PERIODS = [
  ["all", "All time"],
  ["today", "Today"],
  ["week", "7 days"],
  ["month", "30 days"],
  ["year", "This year"],
]

const unwrap = (res) => res?.data?.data ?? res?.data ?? {}
const totalOf = (res) => {
  const d = unwrap(res)
  return Number(d?.meta?.total ?? d?.total ?? d?.pagination?.total ?? 0)
}

const KINDS = {
  orders: { title: "Orders Overview", sub: "Where every order stands right now." },
  payments: { title: "Payments Overview", sub: "How orders were paid and what is still open." },
  finance: { title: "Finance Overview", sub: "Ledger balances across the platform." },
  reports: { title: "Business Overview", sub: "The whole marketplace at a glance." },
  revenue: { title: "Revenue & Commission", sub: "What orders earned and what the platform kept." },
  delivery: { title: "Delivery Performance", sub: "Delivery fees against rider pay." },
  customers: { title: "Customer Analytics", sub: "Who is ordering." },
}

function Card({ label, value, hint, to, tone = "slate" }) {
  const tones = {
    slate: "bg-white border-slate-200",
    green: "bg-emerald-50 border-emerald-200",
    amber: "bg-amber-50 border-amber-200",
    red: "bg-rose-50 border-rose-200",
    blue: "bg-sky-50 border-sky-200",
  }
  const body = (
    <div className={`rounded-xl border p-4 transition-shadow ${tones[tone]} ${to ? "hover:shadow-md" : ""}`}>
      <p className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</p>
      <p className="mt-1 text-2xl font-bold text-slate-900">{value}</p>
      {hint ? <p className="mt-1 text-xs text-slate-500">{hint}</p> : null}
    </div>
  )
  return to ? <Link to={to}>{body}</Link> : body
}

export default function AdminOverview({ kind = "reports" }) {
  const meta = KINDS[kind] || KINDS.reports
  const location = useLocation()
  const base = currentAdminBase(location.pathname)
  const [period, setPeriod] = useState("all")
  const [state, setState] = useState({ loading: true, error: "", stats: null, extra: {} })
  const [tick, setTick] = useState(0)

  useEffect(() => {
    let alive = true
    setState((s) => ({ ...s, loading: true, error: "" }))
    ;(async () => {
      try {
        const statsRes = kind === "finance" ? null : await adminAPI.getDashboardStats({ period })
        const stats = statsRes ? unwrap(statsRes) : null
        const extra = {}
        if (kind === "finance") {
          extra.finance = unwrap(await adminAPI.getFinanceSummary())
        }
        if (kind === "payments") {
          const count = async (status) => totalOf(await adminAPI.getOrders({ status, page: 1, limit: 1 }))
          const [all, successful, pending, failed, offline, refundPending, refunded] = await Promise.all(
            ["payments-all", "successful-payments", "payment-pending", "payment-failed", "offline-payments", "refund-pending", "refunded"].map(count),
          )
          extra.payments = { all, successful, pending, failed, offline, refundPending, refunded }
        }
        if (kind === "customers") {
          const count = async (params) => totalOf(await adminAPI.getCustomers({ page: 1, limit: 1, ...params }))
          const [active, blocked, codBlocked] = await Promise.all([
            count({ status: "active" }),
            count({ status: "blocked" }),
            count({ isBlockedFromCOD: true }),
          ])
          extra.customers = { active, blocked, codBlocked }
        }
        if (alive) setState({ loading: false, error: "", stats, extra })
      } catch (e) {
        if (alive) setState({ loading: false, error: e?.response?.data?.message || e?.message || "Could not load this overview", stats: null, extra: {} })
      }
    })()
    return () => {
      alive = false
    }
  }, [kind, period, tick])

  const { stats, extra, loading, error } = state
  const to = (p) => `${base}${p}`
  const by = stats?.orders?.byStatus || {}

  const cards = useMemo(() => {
    if (!stats && kind !== "finance") return []
    switch (kind) {
      case "orders":
        return [
          { label: "Total orders", value: num(stats.orders?.total), to: to("/orders/all"), tone: "blue" },
          { label: "Pending", value: num(by.pending), hint: "Waiting on the restaurant", to: to("/orders/pending"), tone: "amber" },
          { label: "Delivered", value: num(by.delivered), to: to("/orders/delivered"), tone: "green" },
          { label: "Cancelled", value: num(by.cancelled), to: to("/orders/canceled"), tone: "red" },
          { label: "Accepted", value: num(by.confirmed), to: to("/orders/accepted") },
          { label: "Preparing", value: num(by.preparing), to: to("/orders/preparing") },
          { label: "Ready for pickup", value: num(by.ready_for_pickup), to: to("/orders/ready-for-pickup") },
          { label: "Out for delivery", value: num((by.reached_pickup || 0) + (by.picked_up || 0) + (by.reached_drop || 0)), to: to("/orders/out-for-delivery") },
        ]
      case "payments": {
        const p = extra.payments
        if (!p) return []
        return [
          { label: "All payments", value: num(p.all), to: to("/payments/all"), tone: "blue" },
          { label: "Successful", value: num(p.successful), to: to("/payments/successful"), tone: "green" },
          { label: "Pending", value: num(p.pending), to: to("/payments/pending"), tone: "amber" },
          { label: "Failed", value: num(p.failed), to: to("/payments/failed"), tone: "red" },
          { label: "Offline (cash)", value: num(p.offline), to: to("/payments/offline") },
          { label: "Refund pending", value: num(p.refundPending), to: to("/payments/refund-pending"), tone: "amber" },
          { label: "Refunded", value: num(p.refunded), to: to("/payments/refunded") },
        ]
      }
      case "finance": {
        const b = extra.finance?.balances
        if (!b) return []
        const label = { escrow: "Held in escrow", platform: "Platform", restaurant: "Restaurants", rider: "Riders", cod_cash: "Cash with riders", payout_pending: "Payouts pending", bank: "Bank", gateway: "Gateway", customer: "Customer wallets" }
        return Object.entries(b).map(([k, v]) => ({ label: label[k] || k, value: inr(v.balance) }))
      }
      case "revenue":
        return [
          { label: "Order revenue", value: inr(stats.revenue?.total), hint: "Delivered orders", tone: "green" },
          { label: "Restaurant commission", value: inr(stats.commission?.total) },
          { label: "Platform fees", value: inr(stats.platformFee?.total) },
          { label: "Delivery fees", value: inr(stats.deliveryFee?.total) },
          { label: "GST collected", value: inr(stats.gst?.total) },
          { label: "Admin earnings", value: inr(stats.totalAdminEarnings), tone: "blue", to: to("/transaction-report") },
        ]
      case "delivery":
        return [
          { label: "Delivery fees collected", value: inr(stats.deliveryFee?.total) },
          { label: "Delivery profit", value: inr(stats.deliveryProfit), hint: "Fees minus rider pay", tone: "green" },
          { label: "Active riders", value: num(stats.deliveryBoys?.total), to: to("/delivery-partners") },
          { label: "Rider requests", value: num(stats.deliveryBoys?.pendingRequests), to: to("/delivery-partners/join-request"), tone: "amber" },
          { label: "Delivered orders", value: num(by.delivered), to: to("/orders/delivered") },
          { label: "Rider earnings", value: "Open", to: to("/delivery-partners/earnings") },
        ]
      case "customers": {
        const c = extra.customers
        return [
          { label: "Total customers", value: num(stats.customers?.total), to: to("/customers"), tone: "blue" },
          { label: "Active", value: c ? num(c.active) : "-", to: to("/customers?status=active"), tone: "green" },
          { label: "Blocked", value: c ? num(c.blocked) : "-", to: to("/customers?status=blocked"), tone: "red" },
          { label: "Cash on delivery blocked", value: c ? num(c.codBlocked) : "-", to: to("/customers") },
          { label: "Orders placed", value: num(stats.orders?.total), to: to("/orders/all") },
          { label: "Feedback report", value: "Open", to: to("/customer-report/feedback-experience") },
        ]
      }
      default:
        return [
          { label: "Orders", value: num(stats.orders?.total), to: to("/orders/all"), tone: "blue" },
          { label: "Revenue", value: inr(stats.revenue?.total), tone: "green" },
          { label: "Admin earnings", value: inr(stats.totalAdminEarnings) },
          { label: "Restaurants", value: num(stats.restaurants?.total), hint: `${num(stats.restaurants?.pendingRequests)} waiting`, to: to("/restaurants") },
          { label: "Riders", value: num(stats.deliveryBoys?.total), hint: `${num(stats.deliveryBoys?.pendingRequests)} waiting`, to: to("/delivery-partners") },
          { label: "Customers", value: num(stats.customers?.total), to: to("/customers") },
          { label: "Menu items", value: num(stats.foods?.total), hint: `${num(stats.foods?.pendingApprovals)} to approve`, to: to("/food-approval") },
          { label: "Add-ons", value: num(stats.addons?.total), to: to("/addons") },
        ]
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stats, extra, kind, base])

  const monthly = stats?.monthlyData || []
  const maxRevenue = Math.max(1, ...monthly.map((m) => Number(m.revenue) || 0))
  const showMonthly = ["revenue", "reports", "orders"].includes(kind) && monthly.some((m) => m.orders || m.revenue)

  return (
    <div className="space-y-5 p-4 lg:p-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900">{meta.title}</h1>
          <p className="text-sm text-slate-500">{meta.sub}</p>
        </div>
        <div className="flex items-center gap-2">
          {kind !== "finance" && (
            <select
              value={period}
              onChange={(e) => setPeriod(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              aria-label="Period"
            >
              {PERIODS.map(([v, l]) => (
                <option key={v} value={v}>{l}</option>
              ))}
            </select>
          )}
          <button
            type="button"
            onClick={() => setTick((t) => t + 1)}
            disabled={loading}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} /> Refresh
          </button>
        </div>
      </div>

      {error ? (
        <div className="rounded-lg border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700">
          {error}{" "}
          <button type="button" className="font-semibold underline" onClick={() => setTick((t) => t + 1)}>Try again</button>
        </div>
      ) : loading && cards.length === 0 ? (
        <div className="flex items-center justify-center gap-2 py-16 text-slate-500"><Loader2 className="h-5 w-5 animate-spin" /> Loading</div>
      ) : cards.length === 0 ? (
        <div className="rounded-lg border border-dashed border-slate-300 p-10 text-center text-sm text-slate-500">Nothing to show yet.</div>
      ) : (
        <div className={`grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-4 ${loading ? "opacity-60" : ""}`}>
          {cards.map((c) => <Card key={c.label} {...c} />)}
        </div>
      )}

      {kind === "finance" && extra.finance && (
        <div className={`rounded-lg border p-3 text-sm ${extra.finance.ledgerBalanced ? "border-emerald-200 bg-emerald-50 text-emerald-800" : "border-rose-200 bg-rose-50 text-rose-800"}`}>
          {extra.finance.ledgerBalanced ? "Ledger is balanced: total debits equal total credits." : "Ledger is NOT balanced. Debits and credits differ; investigate before paying out."}
        </div>
      )}

      {showMonthly && (
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <h2 className="mb-3 text-sm font-semibold text-slate-800">This year, month by month</h2>
          <div className="space-y-2">
            {monthly.map((m) => (
              <div key={m.month} className="flex items-center gap-3 text-xs">
                <span className="w-8 text-slate-500">{m.month}</span>
                <div className="h-3 flex-1 rounded bg-slate-100">
                  <div className="h-3 rounded bg-sky-500" style={{ width: `${((Number(m.revenue) || 0) / maxRevenue) * 100}%` }} />
                </div>
                <span className="w-20 text-right font-medium text-slate-700">{inr(m.revenue)}</span>
                <span className="w-16 text-right text-slate-500">{num(m.orders)} orders</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
