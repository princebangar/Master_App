import { useCallback, useEffect, useRef, useState } from "react"
import { Wallet, Search, Loader2, X } from "lucide-react"
import { toast } from "sonner"
import { adminAPI } from "@food/api"

const MAX_RUPEES = 10000
const dataOf = (res) => res?.data?.data || {}
const errOf = (err, fallback) => err?.response?.data?.message || fallback
const newRequestId = () => (globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2, 10)}`)

/**
 * Add money to a customer's wallet (a goodwill credit). The platform pays it; it is recorded in the ledger and the audit
 * log. Each form has its own request id, so a double click or a retried request adds the money only once.
 */
export default function AddFund() {
  const [query, setQuery] = useState("")
  const [results, setResults] = useState([])
  const [searching, setSearching] = useState(false)
  const [customer, setCustomer] = useState(null)
  const [amount, setAmount] = useState("")
  const [reference, setReference] = useState("")
  const [requestId, setRequestId] = useState(newRequestId)
  const [saving, setSaving] = useState(false)
  const [funds, setFunds] = useState([])
  const timer = useRef(null)

  const loadFunds = useCallback(async () => {
    try { setFunds(dataOf(await adminAPI.getCustomerFunds({ limit: 20 })).funds || []) } catch { /* the list is secondary */ }
  }, [])
  useEffect(() => { loadFunds() }, [loadFunds])

  useEffect(() => {
    clearTimeout(timer.current)
    const q = query.trim()
    if (customer || q.length < 2) { setResults([]); return undefined }
    timer.current = setTimeout(async () => {
      setSearching(true)
      try {
        setResults(dataOf(await adminAPI.getCustomers({ search: q, limit: 10 })).customers || [])
      } catch (err) {
        toast.error(errOf(err, "Could not search customers"))
      } finally {
        setSearching(false)
      }
    }, 300)
    return () => clearTimeout(timer.current)
  }, [query, customer])

  const reset = () => {
    setCustomer(null); setQuery(""); setAmount(""); setReference(""); setRequestId(newRequestId())
  }

  const submit = async (e) => {
    e.preventDefault()
    if (!customer) return toast.error("Choose a customer")
    const n = Number(amount)
    if (!(n > 0) || n > MAX_RUPEES) return toast.error(`Enter an amount between ₹1 and ₹${MAX_RUPEES}`)
    if (reference.trim().length < 3) return toast.error("Say why the money is added")
    setSaving(true)
    try {
      const r = dataOf(await adminAPI.addCustomerFund({ customerId: customer.id || customer._id, amount: n, reference: reference.trim(), requestId }))
      toast.success(r.alreadyAdded ? "This fund was already added" : `₹${r.amount} added. New balance ₹${r.balance}`)
      reset()
      loadFunds()
    } catch (err) {
      toast.error(errOf(err, "Could not add the fund"))
    } finally {
      setSaving(false)
    }
  }

  const input = "w-full px-4 py-2.5 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm"
  const label = "block text-sm font-semibold text-slate-700 mb-2"

  return (
    <div className="p-4 lg:p-6 bg-slate-50 min-h-screen">
      <div className="max-w-3xl mx-auto space-y-6">
        <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-6">
          <div className="flex items-center gap-3 mb-2">
            <div className="w-10 h-10 rounded-lg bg-green-500 flex items-center justify-center"><Wallet className="w-5 h-5 text-white" /></div>
            <h1 className="text-2xl font-bold text-slate-900">Add Fund</h1>
          </div>
          <p className="text-sm text-slate-500 mb-6">Adds money to a customer's wallet, paid by the platform. At most ₹{MAX_RUPEES} at a time.</p>
          <form onSubmit={submit} className="space-y-6">
            <div className="relative">
              <label className={label}>Customer <span className="text-red-500">*</span></label>
              {customer ? (
                <div className="flex items-center justify-between px-4 py-2.5 border border-slate-300 rounded-lg bg-slate-50 text-sm">
                  <span><span className="font-medium text-slate-900">{customer.name || "Customer"}</span> <span className="text-slate-500">{customer.phone}</span></span>
                  <button type="button" onClick={() => setCustomer(null)} className="p-1 text-slate-500 hover:text-slate-800" aria-label="Change customer"><X className="w-4 h-4" /></button>
                </div>
              ) : (
                <div className="relative">
                  <input className={`${input} pl-10`} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search by name or phone" />
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                  {searching && <Loader2 className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 animate-spin text-slate-400" />}
                </div>
              )}
              {!customer && results.length > 0 && (
                <div className="absolute z-10 mt-1 w-full bg-white border border-slate-200 rounded-lg shadow-lg max-h-64 overflow-auto">
                  {results.map((c) => (
                    <button type="button" key={c.id || c._id} onClick={() => { setCustomer(c); setResults([]) }} className="w-full text-left px-4 py-2 text-sm hover:bg-slate-50">
                      <span className="font-medium text-slate-900">{c.name || "Customer"}</span> <span className="text-slate-500">{c.phone}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div>
              <label className={label}>Amount (₹) <span className="text-red-500">*</span></label>
              <input type="number" min="1" max={MAX_RUPEES} step="0.01" className={input} value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="Ex: 100" />
            </div>
            <div>
              <label className={label}>Reason <span className="text-red-500">*</span></label>
              <input className={input} maxLength={200} value={reference} onChange={(e) => setReference(e.target.value)} placeholder="Ex: Goodwill for a late delivery" />
            </div>
            <div className="flex justify-end gap-3">
              <button type="button" onClick={reset} className="px-6 py-2.5 text-sm font-medium rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50">Reset</button>
              <button type="submit" disabled={saving} className="px-6 py-2.5 text-sm font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-60 flex items-center gap-2">
                {saving && <Loader2 className="w-4 h-4 animate-spin" />}Submit
              </button>
            </div>
          </form>
        </div>

        <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-6">
          <h2 className="text-lg font-bold text-slate-900 mb-4">Recent funds</h2>
          {funds.length === 0 ? <p className="text-sm text-slate-500">No funds added yet</p> : (
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead className="bg-slate-50 border-b border-slate-200">
                  <tr>{["Customer", "Amount", "Reason", "Date"].map((h) => <th key={h} className="px-4 py-3 text-left text-[10px] font-bold text-slate-700 uppercase tracking-wider">{h}</th>)}</tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {funds.map((f) => (
                    <tr key={f.id}>
                      <td className="px-4 py-3 text-sm"><span className="font-medium text-slate-900">{f.customerName || "-"}</span> <span className="text-slate-500">{f.customerPhone}</span></td>
                      <td className="px-4 py-3 text-sm text-slate-700">₹{f.amount}</td>
                      <td className="px-4 py-3 text-sm text-slate-700">{f.reference}</td>
                      <td className="px-4 py-3 text-sm text-slate-500">{new Date(f.createdAt).toLocaleString("en-IN")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
