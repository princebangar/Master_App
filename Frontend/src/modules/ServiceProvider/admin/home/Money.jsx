import { useCallback, useEffect, useRef, useState } from "react"
import { useNavigate, useParams } from "react-router-dom"
import { Loader2 } from "lucide-react"
import { toast } from "sonner"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@food/components/ui/dialog"
import { svAdmin, apiError } from "./api"
import { Card, Field, ListState, PageHeader, btnGhost, btnPrimary, inputCls } from "./common"

/*
 * Money: what the platform earned from home services, the workers' withdrawal requests (approve, pay with the bank reference, or turn
 * down with a reason), and the workers who owe commission on cash jobs (record the cash they hand in). Every action is one request that
 * locks its button while it runs.
 */
const rupees = (n) => `₹${Number(n || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`
const day = (d) => (d ? new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "—")
const TABS = [{ key: "pending", label: "Waiting" }, { key: "approved", label: "Approved" }, { key: "processed", label: "Paid" }, { key: "rejected", label: "Turned down" }, { key: "", label: "All" }]
const BADGE = { pending: "bg-amber-50 text-amber-700", approved: "bg-blue-50 text-blue-700", processed: "bg-emerald-50 text-emerald-700", rejected: "bg-slate-200 text-slate-700" }

function Stat({ label, value, hint }) {
  return (
    <div className="bg-white border border-slate-200 rounded-xl p-4">
      <div className="text-xs font-medium text-slate-500">{label}</div>
      <div className="text-xl font-semibold text-slate-900 mt-1">{value}</div>
      {hint ? <div className="text-xs text-slate-500 mt-1">{hint}</div> : null}
    </div>
  )
}

/** A small dialog asking for one value, then doing one thing. */
function AskDialog({ open, title, label, placeholder, type = "text", confirmLabel, danger, onClose, onConfirm }) {
  const [value, setValue] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  useEffect(() => { if (open) { setValue(""); setError("") } }, [open])
  const go = async (e) => {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    setError("")
    try { await onConfirm(value.trim()) } catch (err) { setError(apiError(err, "Could not do that. Please try again.")) } finally { setBusy(false) }
  }
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o && !busy) onClose() }}>
      <DialogContent className="max-w-md bg-white p-6 sm:p-7">
        <DialogHeader className="mb-4 pr-8"><DialogTitle>{title}</DialogTitle></DialogHeader>
        <form onSubmit={go} className="space-y-4">
          <Field label={label}><input autoFocus type={type} inputMode={type === "number" ? "decimal" : undefined} value={value} onChange={(e) => setValue(e.target.value)} placeholder={placeholder} className={inputCls} /></Field>
          {error ? <p role="alert" className="text-sm text-red-600">{error}</p> : null}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={onClose} disabled={busy} className={btnGhost}>Cancel</button>
            <button type="submit" disabled={busy || !value.trim()} className={`inline-flex items-center gap-2 px-4 py-2 rounded-lg text-white text-sm font-medium disabled:opacity-60 ${danger ? "bg-red-600 hover:bg-red-700" : "bg-slate-900 hover:bg-slate-800"}`}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}{confirmLabel}
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export default function Money() {
  const [summary, setSummary] = useState(null)
  const [payouts, setPayouts] = useState([])
  const [counts, setCounts] = useState({})
  // the status tab is the URL (/admin/sp/money/<status>), so the sidebar submenu and the tabs are the same thing
  const { status } = useParams()
  const navigate = useNavigate()
  const tab = status === undefined ? "pending" : status === "all" ? "" : status
  const setTab = (k) => navigate(`/admin/sp/money/${k || "all"}`)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const [busyId, setBusyId] = useState("")
  const [ask, setAsk] = useState(null) // { kind: 'process' | 'reject' | 'deposit', item }
  const depositKey = useRef("") // one id per dialog, so a double click is one deposit

  const load = useCallback(async () => {
    setLoading(true)
    setError("")
    try {
      const [s, p] = await Promise.all([svAdmin.finance.summary(), svAdmin.finance.payouts({ status: tab || undefined, limit: 100 })])
      setSummary(s?.data?.data?.summary || null)
      setPayouts(p?.data?.data?.payouts || [])
      setCounts(p?.data?.data?.counts || {})
    } catch (err) { setError(apiError(err, "Could not load the money pages.")) } finally { setLoading(false) }
  }, [tab])
  useEffect(() => { load() }, [load])

  const approve = async (p) => {
    if (busyId) return
    setBusyId(p.id)
    try { await svAdmin.finance.approve(p.id); toast.success("Withdrawal approved"); await load() } catch (err) { toast.error(apiError(err, "Could not approve.")) } finally { setBusyId("") }
  }
  const openAsk = (kind, item) => { if (kind === "deposit") depositKey.current = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`; setAsk({ kind, item }) }

  const s = summary
  return (
    <div className="p-4 lg:p-6 space-y-6">
      <PageHeader title="Money" subtitle="Earnings, workers' withdrawals, and the commission workers owe on cash jobs." />
      {error ? <div className="text-center"><p className="text-sm text-red-600 mb-3">{error}</p><button type="button" onClick={load} className={btnGhost}>Try again</button></div> : null}

      {s ? (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <Stat label="Commission earned" value={rupees(s.commissionTotal)} hint={`${s.online.jobs + s.cash.jobs} paid jobs`} />
          <Stat label="Paid online" value={rupees(s.online.gross)} hint={`${s.online.jobs} jobs · commission ${rupees(s.online.commission)}`} />
          <Stat label="Paid in cash" value={rupees(s.cash.gross)} hint={`${s.cash.jobs} jobs · commission ${rupees(s.cash.commission)}`} />
          <Stat label="Workers' wallets" value={rupees(s.workerBalances)} hint="Earnings not yet withdrawn" />
        </div>
      ) : null}

      <section className="space-y-3">
        <h2 className="font-semibold text-slate-900">Withdrawals</h2>
        <div className="inline-flex rounded-lg border border-slate-200 overflow-hidden">
          {TABS.map((t) => (
            <button key={t.key} type="button" onClick={() => setTab(t.key)} className={`px-3 py-2 text-sm ${tab === t.key ? "bg-slate-900 text-white" : "bg-white text-slate-700 hover:bg-slate-50"}`}>
              {t.label}{t.key && counts[t.key]?.count ? <span className={`ml-1.5 text-xs ${tab === t.key ? "text-slate-300" : "text-slate-400"}`}>{counts[t.key].count}</span> : null}
            </button>
          ))}
        </div>
        <Card>
          <ListState loading={loading} error="" onRetry={load} empty={payouts.length === 0} emptyText={tab === "pending" ? "No withdrawal is waiting." : "Nothing here."}>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-slate-500">
                  <tr><th className="text-left font-medium px-4 py-3">Worker</th><th className="text-left font-medium px-4 py-3">Amount</th><th className="text-left font-medium px-4 py-3">Pay to</th><th className="text-left font-medium px-4 py-3">Asked</th><th className="text-left font-medium px-4 py-3">Status</th><th className="text-right font-medium px-4 py-3">Actions</th></tr>
                </thead>
                <tbody>
                  {payouts.map((p) => (
                    <tr key={p.id} className="border-t border-slate-100 align-top">
                      <td className="px-4 py-3"><div className="font-medium text-slate-900">{p.worker.name}</div><div className="text-xs text-slate-500">{p.worker.phone}</div></td>
                      <td className="px-4 py-3 font-medium text-slate-900">{rupees(p.amount)}</td>
                      <td className="px-4 py-3 text-slate-700 text-xs">{p.bank ? <>{p.bank.holderName}<br />{p.bank.accountNumber} · {p.bank.ifsc}{p.bank.upiId ? <><br />UPI {p.bank.upiId}</> : null}</> : "—"}</td>
                      <td className="px-4 py-3 text-slate-600">{day(p.requestedAt)}</td>
                      <td className="px-4 py-3"><span className={`px-2 py-0.5 rounded-full text-xs ${BADGE[p.status] || ""}`}>{p.status}</span>{p.reference ? <div className="text-xs text-slate-500 mt-1">Ref {p.reference}</div> : null}{p.rejectionReason ? <div className="text-xs text-slate-500 mt-1">{p.rejectionReason}</div> : null}</td>
                      <td className="px-4 py-3">
                        <div className="flex justify-end gap-1 flex-wrap">
                          {p.status === "pending" ? <button type="button" disabled={!!busyId} onClick={() => approve(p)} className="px-3 py-1.5 rounded-lg text-xs border border-slate-300 hover:bg-slate-50 disabled:opacity-50">Approve</button> : null}
                          {p.status === "pending" || p.status === "approved" ? <button type="button" disabled={!!busyId} onClick={() => openAsk("process", p)} className="px-3 py-1.5 rounded-lg text-xs bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-50">Mark paid</button> : null}
                          {p.status === "pending" || p.status === "approved" ? <button type="button" disabled={!!busyId} onClick={() => openAsk("reject", p)} className="px-3 py-1.5 rounded-lg text-xs text-red-600 border border-red-200 hover:bg-red-50 disabled:opacity-50">Turn down</button> : null}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </ListState>
        </Card>
      </section>

      <section className="space-y-3">
        <div>
          <h2 className="font-semibold text-slate-900">Workers who owe commission</h2>
          <p className="text-sm text-slate-500">The platform's share of jobs paid in cash. When a worker hands the cash in, record it here. {s?.cashLimit ? `Workers at or over ${rupees(s.cashLimit)} get no new jobs.` : "No cash limit is set (Settings)."}</p>
        </div>
        <Card>
          <ListState loading={loading && !s} error="" onRetry={load} empty={!s || s.owing.length === 0} emptyText="No worker owes anything.">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-slate-500"><tr><th className="text-left font-medium px-4 py-3">Worker</th><th className="text-left font-medium px-4 py-3">Owes</th><th className="text-left font-medium px-4 py-3">State</th><th className="text-right font-medium px-4 py-3">Action</th></tr></thead>
              <tbody>
                {(s?.owing || []).map((w) => (
                  <tr key={w.id} className="border-t border-slate-100">
                    <td className="px-4 py-3"><div className="font-medium text-slate-900">{w.name}</div><div className="text-xs text-slate-500">{w.phone}</div></td>
                    <td className="px-4 py-3 font-medium text-slate-900">{rupees(w.due)}</td>
                    <td className="px-4 py-3">{w.overLimit ? <span className="px-2 py-0.5 rounded-full text-xs bg-red-50 text-red-700">Over the limit, no new jobs</span> : <span className="text-slate-500 text-xs">Under the limit</span>}</td>
                    <td className="px-4 py-3 text-right"><button type="button" onClick={() => openAsk("deposit", w)} className={btnPrimary}>Record cash received</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ListState>
        </Card>
      </section>

      <AskDialog open={ask?.kind === "process"} title="Mark as paid" label="Bank or UPI reference" placeholder="e.g. UTR123456789" confirmLabel="Mark paid" onClose={() => setAsk(null)}
        onConfirm={async (v) => { await svAdmin.finance.process(ask.item.id, v); toast.success("Marked as paid"); setAsk(null); await load() }} />
      <AskDialog open={ask?.kind === "reject"} title="Turn down this withdrawal" label="Reason (the worker sees it)" placeholder="e.g. Bank details are wrong" danger confirmLabel="Turn down" onClose={() => setAsk(null)}
        onConfirm={async (v) => { await svAdmin.finance.reject(ask.item.id, v); toast.success("Withdrawal turned down; the money is back in the wallet"); setAsk(null); await load() }} />
      <AskDialog open={ask?.kind === "deposit"} title={ask?.item ? `Cash received from ${ask.item.name}` : "Cash received"} label={`Amount (₹), at most ${ask?.item ? rupees(ask.item.due) : ""}`} type="number" placeholder="e.g. 500" confirmLabel="Record" onClose={() => setAsk(null)}
        onConfirm={async (v) => { await svAdmin.finance.deposit(ask.item.id, { amount: v, requestId: depositKey.current }); toast.success("Cash deposit recorded"); setAsk(null); await load() }} />
    </div>
  )
}
