import { useCallback, useEffect, useState } from "react"
import { Link } from "react-router-dom"
import { svAdmin, apiError } from "./api"
import { Card, ListState, PageHeader, btnGhost } from "./common"

/*
 * Finance: a read-only view of home-services money from GET /finance/summary: what paid jobs brought in (online and cash), the
 * platform's commission, what sits in workers' wallets and what workers owe on cash jobs. Actions (pay a withdrawal, record a cash
 * deposit) stay on the Payouts page, so there is one place that changes money.
 */
const rupees = (n) => `₹${Number(n || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`

function Stat({ label, value, hint }) {
  return (
    <div className="bg-white border border-slate-200 rounded-xl p-4">
      <div className="text-xs font-medium text-slate-500">{label}</div>
      <div className="text-xl font-semibold text-slate-900 mt-1">{value}</div>
      {hint ? <div className="text-xs text-slate-500 mt-1">{hint}</div> : null}
    </div>
  )
}

export default function Finance() {
  const [s, setS] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")

  const load = useCallback(async () => {
    setLoading(true)
    setError("")
    try { setS((await svAdmin.finance.summary())?.data?.data?.summary || null) } catch (err) { setError(apiError(err, "Could not load the money summary.")) } finally { setLoading(false) }
  }, [])
  useEffect(() => { load() }, [load])

  const gross = s ? Number(s.online?.gross || 0) + Number(s.cash?.gross || 0) : 0
  const jobs = s ? Number(s.online?.jobs || 0) + Number(s.cash?.jobs || 0) : 0

  return (
    <div className="p-4 lg:p-6 space-y-4">
      <PageHeader title="Finance" subtitle="Paid home-service jobs, the platform's commission and what workers hold or owe. All time."
        action={<button type="button" onClick={load} className={btnGhost}>Refresh</button>} />
      <ListState loading={loading} error={error} onRetry={load} empty={!s} emptyText="No money data yet.">
        {s ? (
          <div className="space-y-4">
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <Stat label="Revenue (paid jobs)" value={rupees(gross)} hint={`${jobs} paid job${jobs === 1 ? "" : "s"}`} />
              <Stat label="Admin commission" value={rupees(s.commissionTotal)} />
              <Stat label="Worker wallets (total)" value={rupees(s.workerBalances)} hint="What workers can still withdraw" />
              <Stat label="Workers owe (cash jobs)" value={rupees(s.owed)} hint={s.cashLimit ? `Cash limit ${rupees(s.cashLimit)} per worker` : "No cash limit set"} />
            </div>

            <Card>
              <div className="px-4 py-3 border-b border-slate-100 font-medium text-slate-900">By payment method</div>
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-slate-500">
                  <tr><th className="text-left font-medium px-4 py-2">Method</th><th className="text-right font-medium px-4 py-2">Jobs</th><th className="text-right font-medium px-4 py-2">Revenue</th><th className="text-right font-medium px-4 py-2">Commission</th><th className="text-right font-medium px-4 py-2">Worker earnings</th></tr>
                </thead>
                <tbody>
                  {[["Online", s.online], ["Cash", s.cash]].map(([name, m]) => (
                    <tr key={name} className="border-t border-slate-100">
                      <td className="px-4 py-2 text-slate-900">{name}</td>
                      <td className="px-4 py-2 text-right text-slate-700">{m?.jobs || 0}</td>
                      <td className="px-4 py-2 text-right text-slate-700">{rupees(m?.gross)}</td>
                      <td className="px-4 py-2 text-right text-slate-700">{rupees(m?.commission)}</td>
                      <td className="px-4 py-2 text-right text-slate-700">{rupees(Number(m?.gross || 0) - Number(m?.commission || 0))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>

            <Card>
              <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between">
                <span className="font-medium text-slate-900">Workers who owe commission on cash jobs</span>
                <Link to="/admin/sp/money/pending" className="text-sm text-blue-600 hover:underline">Record a cash deposit on Payouts</Link>
              </div>
              {s.owing?.length ? (
                <table className="w-full text-sm">
                  <tbody>
                    {s.owing.map((w) => (
                      <tr key={w.id} className="border-t border-slate-100 first:border-t-0">
                        <td className="px-4 py-2 text-slate-900">{w.name}<div className="text-xs text-slate-500">{w.phone}</div></td>
                        <td className="px-4 py-2 text-right text-slate-900 font-medium">{rupees(w.due)}</td>
                        <td className="px-4 py-2 text-right">{w.overLimit ? <span className="px-2 py-0.5 rounded-full text-xs bg-red-50 text-red-700">Over limit</span> : null}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : <div className="p-6 text-center text-sm text-slate-500">No worker owes anything.</div>}
            </Card>
          </div>
        ) : null}
      </ListState>
    </div>
  )
}
