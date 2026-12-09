import { useCallback, useEffect, useMemo, useState } from "react"
import { Search, Wallet, Edit, Trash2, Loader2 } from "lucide-react"
import { toast } from "sonner"
import { adminAPI } from "@food/api"
import { confirmDialog } from "@/core/components/confirm/confirmDialog"

const EMPTY = { bonusTitle: "", shortDescription: "", bonusType: "percentage", bonusAmount: "", minAddMoney: "", maxBonus: "", startDate: "", expireDate: "" }
const dataOf = (res) => res?.data?.data || {}
const errOf = (err, fallback) => err?.response?.data?.message || fallback
const day = (d) => (d ? new Date(d).toISOString().slice(0, 10) : "")
const showDate = (d) => (d ? new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "-")

/**
 * Wallet top-up bonus. When a customer adds money, the live bonus that gives them the most is added to the wallet
 * as a separate entry (paid by the platform), once per payment.
 */
export default function Bonus() {
  const [bonuses, setBonuses] = useState([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [form, setForm] = useState(EMPTY)
  const [editingId, setEditingId] = useState(null)
  const [searchQuery, setSearchQuery] = useState("")

  const load = useCallback(async () => {
    setLoading(true)
    try {
      setBonuses(dataOf(await adminAPI.getWalletBonuses()).bonuses || [])
    } catch (err) {
      toast.error(errOf(err, "Could not load wallet bonuses"))
    } finally {
      setLoading(false)
    }
  }, [])
  useEffect(() => { load() }, [load])

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    return q ? bonuses.filter((b) => (b.bonusTitle || "").toLowerCase().includes(q)) : bonuses
  }, [bonuses, searchQuery])

  const set = (field, value) => setForm((f) => ({ ...f, [field]: value }))
  const reset = () => { setForm(EMPTY); setEditingId(null) }

  const submit = async (e) => {
    e.preventDefault()
    if (!form.bonusTitle.trim()) return toast.error("Give the bonus a title")
    if (!(Number(form.bonusAmount) > 0)) return toast.error("Enter the bonus amount")
    const payload = {
      bonusTitle: form.bonusTitle.trim(), shortDescription: form.shortDescription.trim(), bonusType: form.bonusType,
      bonusAmount: Number(form.bonusAmount), minAddMoney: Number(form.minAddMoney || 0),
      maxBonus: form.bonusType === "percentage" ? Number(form.maxBonus || 0) : 0,
      startDate: form.startDate || null, expireDate: form.expireDate || null,
    }
    setSaving(true)
    try {
      if (editingId) await adminAPI.updateWalletBonus(editingId, payload)
      else await adminAPI.createWalletBonus(payload)
      toast.success(editingId ? "Wallet bonus updated" : "Wallet bonus created")
      reset()
      load()
    } catch (err) {
      toast.error(errOf(err, "Could not save the bonus"))
    } finally {
      setSaving(false)
    }
  }

  const edit = (b) => {
    setEditingId(b.id)
    setForm({
      bonusTitle: b.bonusTitle || "", shortDescription: b.shortDescription || "", bonusType: b.bonusType, bonusAmount: String(b.bonusAmount ?? ""),
      minAddMoney: String(b.minAddMoney ?? ""), maxBonus: String(b.maxBonus ?? ""), startDate: day(b.startDate), expireDate: day(b.expireDate),
    })
    window.scrollTo({ top: 0, behavior: "smooth" })
  }
  const toggle = async (b) => {
    try {
      await adminAPI.setWalletBonusStatus(b.id, !b.status)
      setBonuses((list) => list.map((x) => (x.id === b.id ? { ...x, status: !b.status, isEnabled: !b.status } : x)))
    } catch (err) {
      toast.error(errOf(err, "Could not change the status"))
    }
  }
  const remove = async (b) => {
    if (!await confirmDialog(`Delete "${b.bonusTitle}"?`)) return
    try {
      await adminAPI.deleteWalletBonus(b.id)
      toast.success("Wallet bonus deleted")
      if (editingId === b.id) reset()
      load()
    } catch (err) {
      toast.error(errOf(err, "Could not delete the bonus"))
    }
  }

  const input = "w-full px-4 py-2.5 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm"
  const label = "block text-sm font-semibold text-slate-700 mb-2"

  return (
    <div className="p-4 lg:p-6 bg-slate-50 min-h-screen">
      <div className="max-w-7xl mx-auto">
        <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-6 mb-6">
          <div className="flex items-center gap-3 mb-2">
            <div className="w-10 h-10 rounded-lg bg-blue-500 flex items-center justify-center"><Wallet className="w-5 h-5 text-white" /></div>
            <h1 className="text-2xl font-bold text-slate-900">{editingId ? "Edit Wallet Bonus" : "Wallet Bonus Setup"}</h1>
          </div>
          <p className="text-sm text-slate-500 mb-6">Added to the customer's wallet when they add money. If more than one bonus applies, the customer gets the bigger one.</p>
          <form onSubmit={submit}>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6 mb-6">
              <div>
                <label className={label}>Bonus title <span className="text-red-500">*</span></label>
                <input className={input} maxLength={120} value={form.bonusTitle} onChange={(e) => set("bonusTitle", e.target.value)} placeholder="Add ₹500, get 10%" />
              </div>
              <div className="lg:col-span-2">
                <label className={label}>Short description</label>
                <input className={input} maxLength={300} value={form.shortDescription} onChange={(e) => set("shortDescription", e.target.value)} />
              </div>
              <div>
                <label className={label}>Bonus type</label>
                <select className={`${input} bg-white`} value={form.bonusType} onChange={(e) => set("bonusType", e.target.value)}>
                  <option value="percentage">Percentage (%) of the amount added</option>
                  <option value="flat">Flat amount (₹)</option>
                </select>
              </div>
              <div>
                <label className={label}>{form.bonusType === "percentage" ? "Bonus (%)" : "Bonus (₹)"} <span className="text-red-500">*</span></label>
                <input type="number" min="0" step="0.01" className={input} value={form.bonusAmount} onChange={(e) => set("bonusAmount", e.target.value)} />
              </div>
              <div>
                <label className={label}>Minimum amount added (₹)</label>
                <input type="number" min="0" step="0.01" className={input} value={form.minAddMoney} onChange={(e) => set("minAddMoney", e.target.value)} placeholder="0" />
              </div>
              <div>
                <label className={label}>Maximum bonus (₹)</label>
                <input type="number" min="0" step="0.01" className={input} disabled={form.bonusType !== "percentage"} value={form.bonusType === "percentage" ? form.maxBonus : ""} onChange={(e) => set("maxBonus", e.target.value)} placeholder="0 = no cap" />
              </div>
              <div>
                <label className={label}>Start date</label>
                <input type="date" className={input} value={form.startDate} onChange={(e) => set("startDate", e.target.value)} />
              </div>
              <div>
                <label className={label}>Expire date</label>
                <input type="date" className={input} value={form.expireDate} onChange={(e) => set("expireDate", e.target.value)} />
              </div>
            </div>
            <div className="flex justify-end gap-3">
              <button type="button" onClick={reset} className="px-6 py-2.5 text-sm font-medium rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50">{editingId ? "Cancel" : "Reset"}</button>
              <button type="submit" disabled={saving} className="px-6 py-2.5 text-sm font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-60 flex items-center gap-2">
                {saving && <Loader2 className="w-4 h-4 animate-spin" />}{editingId ? "Update" : "Submit"}
              </button>
            </div>
          </form>
        </div>

        <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-6">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-6">
            <div className="flex items-center gap-3">
              <h2 className="text-xl font-bold text-slate-900">Bonus List</h2>
              <span className="px-3 py-1 rounded-full text-sm font-semibold bg-slate-100 text-slate-700">{filtered.length}</span>
            </div>
            <div className="relative">
              <input type="text" placeholder="Search by title" value={searchQuery} onChange={(e) => setSearchQuery(e.target.value)} className="pl-10 pr-4 py-2.5 w-full sm:w-64 text-sm rounded-lg border border-slate-300 bg-white" />
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="bg-slate-50 border-b border-slate-200">
                <tr>{["SI", "Title", "Bonus", "Min add", "Duration", "Status", "Action"].map((h) => <th key={h} className="px-4 py-3 text-left text-[10px] font-bold text-slate-700 uppercase tracking-wider">{h}</th>)}</tr>
              </thead>
              <tbody className="bg-white divide-y divide-slate-100">
                {loading ? (
                  <tr><td colSpan={7} className="px-6 py-10 text-center text-sm text-slate-500"><Loader2 className="w-5 h-5 animate-spin inline mr-2" />Loading...</td></tr>
                ) : filtered.length === 0 ? (
                  <tr><td colSpan={7} className="px-6 py-10 text-center text-sm text-slate-500">No wallet bonuses yet</td></tr>
                ) : filtered.map((b, i) => (
                  <tr key={b.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3 text-sm text-slate-700">{i + 1}</td>
                    <td className="px-4 py-3 text-sm"><div className="font-medium text-slate-900">{b.bonusTitle}</div>{b.shortDescription && <div className="text-xs text-slate-500">{b.shortDescription}</div>}</td>
                    <td className="px-4 py-3 text-sm text-slate-700">{b.bonusType === "percentage" ? `${b.bonusAmount}%${b.maxBonus ? ` (max ₹${b.maxBonus})` : ""}` : `₹${b.bonusAmount}`}</td>
                    <td className="px-4 py-3 text-sm text-slate-700">₹{b.minAddMoney || 0}</td>
                    <td className="px-4 py-3 text-sm text-slate-700">{showDate(b.startDate)} - {showDate(b.expireDate)}</td>
                    <td className="px-4 py-3">
                      <button type="button" onClick={() => toggle(b)} className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${b.status ? "bg-blue-600" : "bg-slate-300"}`} aria-label="Switch on or off">
                        <span className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${b.status ? "translate-x-6" : "translate-x-1"}`} />
                      </button>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <button type="button" onClick={() => edit(b)} className="p-1.5 rounded text-blue-600 hover:bg-blue-50" title="Edit"><Edit className="w-4 h-4" /></button>
                        <button type="button" onClick={() => remove(b)} className="p-1.5 rounded text-red-600 hover:bg-red-50" title="Delete"><Trash2 className="w-4 h-4" /></button>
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
