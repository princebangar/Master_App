import { useCallback, useEffect, useMemo, useState } from "react"
import { Search, Edit, Trash2, RefreshCw, Loader2 } from "lucide-react"
import { toast } from "sonner"
import { adminAPI } from "@food/api"
import { confirmDialog } from "@/core/components/confirm/confirmDialog"

const EMPTY = {
  title: "",
  cashbackType: "percentage",
  cashbackValue: "",
  minOrderValue: "",
  maxCashback: "",
  perUserLimit: "",
  firstOrderOnly: false,
  startDate: "",
  endDate: "",
}

const dataOf = (res) => res?.data?.data || {}
const errOf = (err, fallback) => err?.response?.data?.message || fallback
const day = (d) => (d ? new Date(d).toISOString().slice(0, 10) : "")
const showDate = (d) => (d ? new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "-")

/**
 * Cashback offers. The live offer (newest one that is on and in date when the order is placed) pays the customer's
 * wallet once, when the order is delivered: a percentage of the item total (capped) or a flat amount, in whole rupees.
 */
export default function Cashback() {
  const [offers, setOffers] = useState([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [form, setForm] = useState(EMPTY)
  const [editingId, setEditingId] = useState(null)
  const [searchQuery, setSearchQuery] = useState("")
  const [typeFilter, setTypeFilter] = useState("all")

  const load = useCallback(async () => {
    setLoading(true)
    try {
      setOffers(dataOf(await adminAPI.getCashbackOffers()).offers || [])
    } catch (err) {
      toast.error(errOf(err, "Could not load cashback offers"))
    } finally {
      setLoading(false)
    }
  }, [])
  useEffect(() => { load() }, [load])

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    return offers.filter((o) => (typeFilter === "all" || o.cashbackType === typeFilter) && (!q || (o.title || "").toLowerCase().includes(q)))
  }, [offers, searchQuery, typeFilter])

  const set = (field, value) => setForm((f) => ({ ...f, [field]: value }))
  const reset = () => { setForm(EMPTY); setEditingId(null) }

  const submit = async (e) => {
    e.preventDefault()
    if (!form.title.trim()) return toast.error("Give the offer a title")
    if (!(Number(form.cashbackValue) > 0)) return toast.error("Enter the cashback amount")
    const payload = {
      title: form.title.trim(),
      cashbackType: form.cashbackType,
      cashbackValue: Number(form.cashbackValue),
      minOrderValue: Number(form.minOrderValue || 0),
      maxCashback: form.cashbackType === "percentage" ? Number(form.maxCashback || 0) : 0,
      perUserLimit: Number(form.perUserLimit || 0),
      firstOrderOnly: Boolean(form.firstOrderOnly),
      startDate: form.startDate || null,
      endDate: form.endDate || null,
    }
    setSaving(true)
    try {
      if (editingId) await adminAPI.updateCashbackOffer(editingId, payload)
      else await adminAPI.createCashbackOffer(payload)
      toast.success(editingId ? "Cashback offer updated" : "Cashback offer created")
      reset()
      load()
    } catch (err) {
      toast.error(errOf(err, "Could not save the offer"))
    } finally {
      setSaving(false)
    }
  }

  const edit = (o) => {
    setEditingId(o.id)
    setForm({
      title: o.title || "", cashbackType: o.cashbackType, cashbackValue: String(o.cashbackValue ?? ""), minOrderValue: String(o.minOrderValue ?? ""),
      maxCashback: String(o.maxCashback ?? ""), perUserLimit: String(o.perUserLimit ?? ""), firstOrderOnly: Boolean(o.firstOrderOnly),
      startDate: day(o.startDate), endDate: day(o.endDate),
    })
    window.scrollTo({ top: 0, behavior: "smooth" })
  }

  const toggle = async (o) => {
    try {
      await adminAPI.setCashbackOfferStatus(o.id, !o.status)
      setOffers((list) => list.map((x) => (x.id === o.id ? { ...x, status: !o.status, isEnabled: !o.status } : x)))
    } catch (err) {
      toast.error(errOf(err, "Could not change the status"))
    }
  }

  const remove = async (o) => {
    if (!await confirmDialog(`Delete "${o.title}"? Cashback already paid stays with the customers.`)) return
    try {
      await adminAPI.deleteCashbackOffer(o.id)
      toast.success("Cashback offer deleted")
      if (editingId === o.id) reset()
      load()
    } catch (err) {
      toast.error(errOf(err, "Could not delete the offer"))
    }
  }

  const input = "w-full px-4 py-2.5 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm"
  const label = "block text-sm font-semibold text-slate-700 mb-2"

  return (
    <div className="p-4 lg:p-6 bg-slate-50 min-h-screen">
      <div className="max-w-7xl mx-auto">
        <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-6 mb-6">
          <div className="flex items-center gap-3 mb-2">
            <div className="w-10 h-10 rounded-lg bg-primary-orange/50 flex items-center justify-center">
              <RefreshCw className="w-5 h-5 text-white" />
            </div>
            <h1 className="text-2xl font-bold text-slate-900">{editingId ? "Edit Cashback Offer" : "Create Cashback Offer"}</h1>
          </div>
          <p className="text-sm text-slate-500 mb-6">Paid into the customer's wallet once, when the order is delivered. If several offers are live, the newest one applies.</p>

          <form onSubmit={submit}>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-6 mb-6">
              <div>
                <label className={label}>Title <span className="text-red-500">*</span></label>
                <input className={input} value={form.title} maxLength={120} onChange={(e) => set("title", e.target.value)} placeholder="Weekend cashback" />
              </div>
              <div>
                <label className={label}>Cashback type</label>
                <select className={`${input} bg-white`} value={form.cashbackType} onChange={(e) => set("cashbackType", e.target.value)}>
                  <option value="percentage">Percentage (%) of the item total</option>
                  <option value="flat">Flat amount (₹)</option>
                </select>
              </div>
              <div>
                <label className={label}>{form.cashbackType === "percentage" ? "Cashback (%)" : "Cashback (₹)"} <span className="text-red-500">*</span></label>
                <input type="number" min="0" step="0.01" max={form.cashbackType === "percentage" ? 100 : undefined} className={input} value={form.cashbackValue} onChange={(e) => set("cashbackValue", e.target.value)} />
              </div>
              <div>
                <label className={label}>Minimum order (₹)</label>
                <input type="number" min="0" step="0.01" className={input} value={form.minOrderValue} onChange={(e) => set("minOrderValue", e.target.value)} placeholder="0" />
              </div>
              <div>
                <label className={label}>Maximum cashback (₹)</label>
                <input type="number" min="0" step="0.01" className={input} disabled={form.cashbackType !== "percentage"} value={form.cashbackType === "percentage" ? form.maxCashback : ""} onChange={(e) => set("maxCashback", e.target.value)} placeholder="0 = no cap" />
              </div>
              <div>
                <label className={label}>Times per customer</label>
                <input type="number" min="0" step="1" className={input} value={form.perUserLimit} onChange={(e) => set("perUserLimit", e.target.value)} placeholder="0 = no limit" />
              </div>
              <div>
                <label className={label}>Start date</label>
                <input type="date" className={input} value={form.startDate} onChange={(e) => set("startDate", e.target.value)} />
              </div>
              <div>
                <label className={label}>End date</label>
                <input type="date" className={input} value={form.endDate} onChange={(e) => set("endDate", e.target.value)} />
              </div>
              <label className="flex items-center gap-3 mt-8 text-sm text-slate-700">
                <input type="checkbox" className="w-4 h-4" checked={form.firstOrderOnly} onChange={(e) => set("firstOrderOnly", e.target.checked)} />
                Only the customer's first delivered order
              </label>
            </div>
            <div className="flex justify-end gap-3">
              <button type="button" onClick={reset} className="px-6 py-2.5 text-sm font-medium rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50">
                {editingId ? "Cancel" : "Reset"}
              </button>
              <button type="submit" disabled={saving} className="px-6 py-2.5 text-sm font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-60 flex items-center gap-2">
                {saving && <Loader2 className="w-4 h-4 animate-spin" />}
                {editingId ? "Update" : "Submit"}
              </button>
            </div>
          </form>
        </div>

        <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-6">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-6">
            <div className="flex items-center gap-3">
              <h2 className="text-xl font-bold text-slate-900">Cashback Offers</h2>
              <span className="px-3 py-1 rounded-full text-sm font-semibold bg-slate-100 text-slate-700">{filtered.length}</span>
            </div>
            <div className="flex items-center gap-3">
              <select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)} className="px-4 py-2.5 text-sm rounded-lg border border-slate-300 bg-white">
                <option value="all">All types</option>
                <option value="percentage">Percentage</option>
                <option value="flat">Flat amount</option>
              </select>
              <div className="relative">
                <input type="text" placeholder="Search by title" value={searchQuery} onChange={(e) => setSearchQuery(e.target.value)} className="pl-10 pr-4 py-2.5 w-full sm:w-64 text-sm rounded-lg border border-slate-300 bg-white" />
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
              </div>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="bg-slate-50 border-b border-slate-200">
                <tr>
                  {["SI", "Title", "Cashback", "Min order", "Per customer", "Duration", "Paid", "Status", "Action"].map((h) => (
                    <th key={h} className="px-4 py-3 text-left text-[10px] font-bold text-slate-700 uppercase tracking-wider">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="bg-white divide-y divide-slate-100">
                {loading ? (
                  <tr><td colSpan={9} className="px-6 py-10 text-center text-sm text-slate-500"><Loader2 className="w-5 h-5 animate-spin inline mr-2" />Loading...</td></tr>
                ) : filtered.length === 0 ? (
                  <tr><td colSpan={9} className="px-6 py-10 text-center text-sm text-slate-500">No cashback offers yet</td></tr>
                ) : filtered.map((o, i) => (
                  <tr key={o.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3 text-sm text-slate-700">{i + 1}</td>
                    <td className="px-4 py-3 text-sm font-medium text-slate-900">{o.title}{o.firstOrderOnly && <span className="ml-2 text-[10px] px-2 py-0.5 rounded bg-blue-50 text-blue-700">First order</span>}</td>
                    <td className="px-4 py-3 text-sm text-slate-700">{o.cashbackType === "percentage" ? `${o.cashbackValue}%${o.maxCashback ? ` (max ₹${o.maxCashback})` : ""}` : `₹${o.cashbackValue}`}</td>
                    <td className="px-4 py-3 text-sm text-slate-700">₹{o.minOrderValue || 0}</td>
                    <td className="px-4 py-3 text-sm text-slate-700">{o.perUserLimit ? `${o.perUserLimit} time(s)` : "No limit"}</td>
                    <td className="px-4 py-3 text-sm text-slate-700">{showDate(o.startDate)} - {showDate(o.endDate)}</td>
                    <td className="px-4 py-3 text-sm text-slate-700">{o.awardedCount || 0} / ₹{o.awardedAmount || 0}</td>
                    <td className="px-4 py-3">
                      <button type="button" onClick={() => toggle(o)} className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${o.status ? "bg-blue-600" : "bg-slate-300"}`} aria-label="Switch on or off">
                        <span className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${o.status ? "translate-x-6" : "translate-x-1"}`} />
                      </button>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <button type="button" onClick={() => edit(o)} className="p-1.5 rounded text-blue-600 hover:bg-blue-50" title="Edit"><Edit className="w-4 h-4" /></button>
                        <button type="button" onClick={() => remove(o)} className="p-1.5 rounded text-red-600 hover:bg-red-50" title="Delete"><Trash2 className="w-4 h-4" /></button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  )
}
