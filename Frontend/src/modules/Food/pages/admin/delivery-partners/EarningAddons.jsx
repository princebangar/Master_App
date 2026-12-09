import { useCallback, useEffect, useMemo, useState } from "react"
import { Target, Plus, Pencil, Trash2, Loader2, Search, RefreshCw, CheckCircle2, XCircle, Clock, Trophy, Wallet, Folder } from "lucide-react"
import { toast } from "sonner"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@food/components/ui/dialog"
import { adminAPI } from "@food/api"
import { confirmDialog } from "@/core/components/confirm/confirmDialog"

/**
 * Earning add-ons: "deliver N orders between two dates, earn Rs X".
 * Offers (create, edit, pause, delete) and the completions riders reached: credit (pays the rider's wallet once) or cancel.
 * Completions are recorded automatically after every delivery; "Check now" re-checks every rider.
 */
const rupee = (n) => `₹${Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`
const day = (d) => (d ? new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "-")
const when = (d) => (d ? new Date(d).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "-")
/** The IST calendar day of a stored timestamp, for the date inputs. */
const istDay = (d) => (d ? new Date(new Date(d).getTime() + 5.5 * 3600_000).toISOString().slice(0, 10) : "")
const errorOf = (e, fallback) => e?.response?.data?.message || fallback

const EMPTY = { title: "", description: "", requiredOrders: "", earningAmount: "", startDate: "", endDate: "", maxRedemptions: "" }

const STATUS_STYLE = {
  active: "bg-emerald-50 text-emerald-700 border-emerald-200",
  inactive: "bg-slate-100 text-slate-600 border-slate-200",
  expired: "bg-amber-50 text-amber-700 border-amber-200",
  pending: "bg-amber-50 text-amber-700 border-amber-200",
  credited: "bg-emerald-50 text-emerald-700 border-emerald-200",
  cancelled: "bg-rose-50 text-rose-700 border-rose-200",
  failed: "bg-rose-50 text-rose-700 border-rose-200",
}
const Pill = ({ status }) => (
  <span className={`inline-flex items-center px-2.5 py-1 rounded-full text-xs font-semibold border capitalize ${STATUS_STYLE[status] || STATUS_STYLE.inactive}`}>{status}</span>
)

const Stat = ({ icon: Icon, label, value, tone }) => (
  <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-5 flex items-center gap-4">
    <div className={`w-11 h-11 rounded-xl flex items-center justify-center ${tone}`}><Icon className="w-5 h-5" /></div>
    <div>
      <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">{label}</p>
      <p className="text-2xl font-bold text-slate-900">{value}</p>
    </div>
  </div>
)

const Empty = ({ text }) => (
  <div className="flex flex-col items-center justify-center py-16">
    <div className="w-24 h-24 bg-gradient-to-br from-slate-100 to-slate-200 rounded-2xl flex items-center justify-center mb-4 shadow-inner">
      <Folder className="w-10 h-10 text-slate-400" />
    </div>
    <p className="text-base font-semibold text-slate-700">{text}</p>
  </div>
)

/** A labelled form field (module level, so its input keeps focus while typing). */
const Field = ({ label, error, required, children }) => (
  <div>
    <label className="block text-sm font-semibold text-slate-700 mb-2">{label} {required && <span className="text-red-500">*</span>}</label>
    {children}
    {error && <p className="text-xs text-red-500 mt-1">{error}</p>}
  </div>
)

const RowSkeleton = ({ cols }) => (
  <tr>{Array.from({ length: cols }).map((_, i) => <td key={i} className="px-6 py-4"><div className="h-4 bg-slate-100 rounded animate-pulse" /></td>)}</tr>
)

export default function EarningAddons() {
  const [offers, setOffers] = useState([])
  const [history, setHistory] = useState([])
  const [loadingOffers, setLoadingOffers] = useState(true)
  const [loadingHistory, setLoadingHistory] = useState(true)
  const [tab, setTab] = useState("pending")
  const [search, setSearch] = useState("")
  const [form, setForm] = useState(EMPTY)
  const [formErrors, setFormErrors] = useState({})
  const [editing, setEditing] = useState(null) // offer id, or "new"
  const [saving, setSaving] = useState(false)
  const [busy, setBusy] = useState("") // id of the row being acted on
  const [decision, setDecision] = useState(null) // { row, action: 'credit' | 'cancel' }
  const [note, setNote] = useState("")
  const [checking, setChecking] = useState(false)

  const loadOffers = useCallback(async () => {
    setLoadingOffers(true)
    try {
      const r = await adminAPI.getEarningAddons()
      setOffers(r?.data?.data?.earningAddons || [])
    } catch (e) {
      toast.error(errorOf(e, "Could not load earning add-ons"))
    } finally {
      setLoadingOffers(false)
    }
  }, [])

  const loadHistory = useCallback(async () => {
    setLoadingHistory(true)
    try {
      const r = await adminAPI.getEarningAddonHistory({ limit: 500, ...(tab !== "all" ? { status: tab } : {}), ...(search.trim() ? { search: search.trim() } : {}) })
      setHistory(r?.data?.data?.history || [])
    } catch (e) {
      toast.error(errorOf(e, "Could not load completions"))
    } finally {
      setLoadingHistory(false)
    }
  }, [tab, search])

  useEffect(() => { loadOffers() }, [loadOffers])
  useEffect(() => {
    const t = setTimeout(loadHistory, 300) // search as you type, without a request per key
    return () => clearTimeout(t)
  }, [loadHistory])

  const stats = useMemo(() => ({
    live: offers.filter((o) => o.isValid).length,
    pending: tab === "pending" ? history.length : null,
    redemptions: offers.reduce((s, o) => s + (o.currentRedemptions || 0), 0),
  }), [offers, history, tab])

  // ------------------------------------------------------------------ offer form
  const openNew = () => { setForm(EMPTY); setFormErrors({}); setEditing("new") }
  const openEdit = (o) => {
    setForm({
      title: o.title || "", description: o.description || "", requiredOrders: String(o.requiredOrders ?? ""), earningAmount: String(o.earningAmount ?? ""),
      startDate: istDay(o.startDate), endDate: istDay(o.endDate), maxRedemptions: o.maxRedemptions ? String(o.maxRedemptions) : "",
    })
    setFormErrors({})
    setEditing(o.id || o._id)
  }
  const validate = () => {
    const e = {}
    if (!form.title.trim()) e.title = "Title is required"
    if (!(Number.isInteger(Number(form.requiredOrders)) && Number(form.requiredOrders) >= 1)) e.requiredOrders = "At least 1 order"
    if (!(Number(form.earningAmount) > 0)) e.earningAmount = "Enter an amount above 0"
    if (!form.startDate) e.startDate = "Start date is required"
    if (!form.endDate) e.endDate = "End date is required"
    if (form.startDate && form.endDate && form.endDate < form.startDate) e.endDate = "End date must not be before the start date"
    if (form.maxRedemptions && !(Number.isInteger(Number(form.maxRedemptions)) && Number(form.maxRedemptions) >= 1)) e.maxRedemptions = "Leave empty for no limit, or 1 or more"
    setFormErrors(e)
    return !Object.keys(e).length
  }
  const save = async (ev) => {
    ev.preventDefault()
    if (!validate()) return
    setSaving(true)
    const body = {
      title: form.title.trim(), description: form.description.trim(), requiredOrders: Number(form.requiredOrders), earningAmount: Number(form.earningAmount),
      startDate: form.startDate, endDate: form.endDate, maxRedemptions: form.maxRedemptions ? Number(form.maxRedemptions) : null,
    }
    try {
      if (editing === "new") await adminAPI.createEarningAddon(body)
      else await adminAPI.updateEarningAddon(editing, body)
      toast.success(editing === "new" ? "Earning add-on created" : "Earning add-on updated")
      setEditing(null)
      loadOffers()
    } catch (e) {
      toast.error(errorOf(e, "Could not save"))
    } finally {
      setSaving(false)
    }
  }

  const toggle = async (o) => {
    const id = o.id || o._id
    setBusy(id)
    try {
      await adminAPI.setEarningAddonStatus(id, o.status === "active" ? "inactive" : "active")
      loadOffers()
    } catch (e) {
      toast.error(errorOf(e, "Could not change the status"))
    } finally {
      setBusy("")
    }
  }

  const remove = async (o) => {
    if (!await confirmDialog(`Delete "${o.title}"? Credited rewards stay in the history.`)) return
    const id = o.id || o._id
    setBusy(id)
    try {
      await adminAPI.deleteEarningAddon(id)
      toast.success("Earning add-on deleted")
      loadOffers()
    } catch (e) {
      toast.error(errorOf(e, "Could not delete"))
    } finally {
      setBusy("")
    }
  }

  // ------------------------------------------------------------------ completions
  const decide = async () => {
    const { row, action } = decision
    setBusy(row.id)
    try {
      const r = action === "credit" ? await adminAPI.creditEarningAddonHistory(row.id, note) : await adminAPI.cancelEarningAddonHistory(row.id, note)
      toast.success(r?.data?.message || "Done")
      setDecision(null)
      setNote("")
      loadHistory()
      loadOffers()
    } catch (e) {
      toast.error(errorOf(e, "Could not update"))
    } finally {
      setBusy("")
    }
  }

  const checkNow = async () => {
    setChecking(true)
    try {
      const r = await adminAPI.checkEarningAddonCompletions("all")
      const n = r?.data?.data?.completionsFound || 0
      toast.success(n ? `${n} new completion${n === 1 ? "" : "s"} found` : "No new completions")
      loadHistory()
      loadOffers()
    } catch (e) {
      toast.error(errorOf(e, "Could not check completions"))
    } finally {
      setChecking(false)
    }
  }

  const input = (field, extra = {}) => ({
    value: form[field],
    onChange: (e) => { setForm((f) => ({ ...f, [field]: e.target.value })); if (formErrors[field]) setFormErrors((x) => ({ ...x, [field]: "" })) },
    className: `w-full px-4 py-2.5 border rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm ${formErrors[field] ? "border-red-500" : "border-slate-300"}`,
    disabled: saving,
    ...extra,
  })

  return (
    <div className="p-4 lg:p-6 bg-slate-50 min-h-screen">
      <div className="max-w-7xl mx-auto space-y-6">
        {/* Header */}
        <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-6 flex flex-col md:flex-row md:items-center md:justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-xl bg-blue-50 flex items-center justify-center"><Target className="w-5 h-5 text-blue-600" /></div>
            <div>
              <h1 className="text-2xl font-bold text-slate-900">Earning Add-ons</h1>
              <p className="text-sm text-slate-500">Reward riders for reaching an order target between two dates.</p>
            </div>
          </div>
          <button onClick={openNew} className="px-5 py-2.5 text-sm font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 transition-all shadow-md flex items-center gap-2 self-start md:self-auto">
            <Plus className="w-4 h-4" /> New add-on
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <Stat icon={Trophy} label="Live offers" value={loadingOffers ? "-" : stats.live} tone="bg-emerald-50 text-emerald-600" />
          <Stat icon={Clock} label="Waiting for review" value={stats.pending ?? "-"} tone="bg-amber-50 text-amber-600" />
          <Stat icon={Wallet} label="Targets reached" value={loadingOffers ? "-" : stats.redemptions} tone="bg-blue-50 text-blue-600" />
        </div>

        {/* Offers */}
        <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-6">
          <div className="flex items-center gap-2 mb-4">
            <h2 className="text-xl font-bold text-slate-900">Offers</h2>
            <span className="px-3 py-1 rounded-full text-sm font-semibold bg-slate-100 text-slate-700">{offers.length}</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="bg-slate-50 border-b border-slate-200">
                <tr>
                  {["Title", "Target", "Reward", "Runs", "Taken", "Status", "Actions"].map((h) => (
                    <th key={h} className="px-6 py-4 text-left text-[10px] font-bold text-slate-700 uppercase tracking-wider">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="bg-white divide-y divide-slate-100">
                {loadingOffers ? [0, 1, 2].map((i) => <RowSkeleton key={i} cols={7} />) : offers.map((o) => {
                  const id = o.id || o._id
                  return (
                    <tr key={id} className="hover:bg-slate-50 transition-colors">
                      <td className="px-6 py-4">
                        <p className="text-sm font-semibold text-slate-900">{o.title}</p>
                        {o.description && <p className="text-xs text-slate-500 line-clamp-1">{o.description}</p>}
                      </td>
                      <td className="px-6 py-4 text-sm text-slate-700 whitespace-nowrap">{o.requiredOrders} orders</td>
                      <td className="px-6 py-4 text-sm font-semibold text-slate-900 whitespace-nowrap">{rupee(o.earningAmount)}</td>
                      <td className="px-6 py-4 text-sm text-slate-700 whitespace-nowrap">{day(o.startDate)} - {day(o.endDate)}</td>
                      <td className="px-6 py-4 text-sm text-slate-700 whitespace-nowrap">{o.currentRedemptions || 0}{o.maxRedemptions ? ` / ${o.maxRedemptions}` : ""}</td>
                      <td className="px-6 py-4"><Pill status={o.status} /></td>
                      <td className="px-6 py-4">
                        <div className="flex items-center gap-2">
                          {o.status !== "expired" && (
                            <button onClick={() => toggle(o)} disabled={busy === id} className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 disabled:opacity-50">
                              {busy === id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : o.status === "active" ? "Pause" : "Activate"}
                            </button>
                          )}
                          <button onClick={() => openEdit(o)} className="p-2 rounded-lg hover:bg-blue-50 text-blue-600" title="Edit"><Pencil className="w-4 h-4" /></button>
                          <button onClick={() => remove(o)} disabled={busy === id} className="p-2 rounded-lg hover:bg-rose-50 text-rose-600 disabled:opacity-50" title="Delete"><Trash2 className="w-4 h-4" /></button>
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
            {!loadingOffers && !offers.length && <Empty text="No earning add-ons yet" />}
          </div>
        </div>

        {/* Completions */}
        <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-6">
          <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 mb-4">
            <div className="flex items-center gap-2">
              <h2 className="text-xl font-bold text-slate-900">Completions</h2>
              <span className="px-3 py-1 rounded-full text-sm font-semibold bg-slate-100 text-slate-700">{history.length}</span>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex rounded-lg border border-slate-200 p-1 bg-slate-50">
                {["pending", "credited", "cancelled", "all"].map((t) => (
                  <button key={t} onClick={() => setTab(t)} className={`px-3 py-1.5 text-xs font-semibold rounded-md capitalize transition-all ${tab === t ? "bg-white shadow-sm text-slate-900" : "text-slate-500 hover:text-slate-700"}`}>{t}</button>
                ))}
              </div>
              <div className="relative min-w-[220px]">
                <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search rider or offer" className="pl-10 pr-4 py-2.5 w-full text-sm rounded-lg border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-slate-400" />
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
              </div>
              <button onClick={checkNow} disabled={checking} className="px-4 py-2.5 text-sm font-medium rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 flex items-center gap-2 disabled:opacity-50">
                <RefreshCw className={`w-4 h-4 ${checking ? "animate-spin" : ""}`} /> Check now
              </button>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="bg-slate-50 border-b border-slate-200">
                <tr>
                  {["SI", "Rider", "Offer", "Orders", "Reward", "Reached", "Status", "Actions"].map((h) => (
                    <th key={h} className="px-6 py-4 text-left text-[10px] font-bold text-slate-700 uppercase tracking-wider">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="bg-white divide-y divide-slate-100">
                {loadingHistory ? [0, 1, 2].map((i) => <RowSkeleton key={i} cols={8} />) : history.map((h) => (
                  <tr key={h.id} className="hover:bg-slate-50 transition-colors">
                    <td className="px-6 py-4 text-sm font-medium text-slate-700">{h.sl}</td>
                    <td className="px-6 py-4">
                      <p className="text-sm font-semibold text-slate-900">{h.deliveryman || "-"}</p>
                      <p className="text-xs text-slate-500">{h.deliveryId} · {h.deliveryPhone}</p>
                    </td>
                    <td className="px-6 py-4 text-sm text-slate-700">{h.offerTitle}</td>
                    <td className="px-6 py-4 text-sm text-slate-700 whitespace-nowrap">{h.ordersCompleted} / {h.ordersRequired}</td>
                    <td className="px-6 py-4 text-sm font-semibold text-slate-900 whitespace-nowrap">{rupee(h.earningAmount)}</td>
                    <td className="px-6 py-4 text-sm text-slate-700 whitespace-nowrap">{when(h.completedAt)}</td>
                    <td className="px-6 py-4">
                      <Pill status={h.status} />
                      {h.cancelReason && <p className="text-xs text-slate-500 mt-1 line-clamp-1">{h.cancelReason}</p>}
                    </td>
                    <td className="px-6 py-4">
                      {h.status === "pending" ? (
                        <div className="flex items-center gap-2">
                          <button onClick={() => { setNote(""); setDecision({ row: h, action: "credit" }) }} disabled={busy === h.id} className="px-3 py-1.5 text-xs font-medium rounded-lg bg-emerald-500 text-white hover:bg-emerald-600 shadow-sm flex items-center gap-1 disabled:opacity-50">
                            <CheckCircle2 className="w-3.5 h-3.5" /> Credit
                          </button>
                          <button onClick={() => { setNote(""); setDecision({ row: h, action: "cancel" }) }} disabled={busy === h.id} className="px-3 py-1.5 text-xs font-medium rounded-lg border border-rose-200 text-rose-600 hover:bg-rose-50 flex items-center gap-1 disabled:opacity-50">
                            <XCircle className="w-3.5 h-3.5" /> Cancel
                          </button>
                        </div>
                      ) : <span className="text-xs text-slate-400">{h.status === "credited" ? when(h.creditedAt) : "-"}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!loadingHistory && !history.length && <Empty text={tab === "pending" ? "Nothing waiting for review" : "No completions found"} />}
          </div>
        </div>
      </div>

      {/* Create / edit */}
      <Dialog open={Boolean(editing)} onOpenChange={(o) => { if (!o && !saving) setEditing(null) }}>
        <DialogContent aria-describedby={undefined} className="max-w-2xl bg-white p-0">
          <DialogHeader className="px-6 pt-6 pb-2">
            <DialogTitle className="flex items-center gap-2"><Target className="w-5 h-5 text-blue-600" />{editing === "new" ? "New earning add-on" : "Edit earning add-on"}</DialogTitle>
          </DialogHeader>
          <form onSubmit={save} className="px-6 pb-6">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              <div className="md:col-span-2"><Field label="Title" error={formErrors.title} required><input {...input("title", { placeholder: "e.g. Weekend rush: 20 orders" })} /></Field></div>
              <div className="md:col-span-2"><Field label="Description" error={formErrors.description}><input {...input("description", { placeholder: "Shown to riders (optional)" })} /></Field></div>
              <Field label="Orders to deliver" error={formErrors.requiredOrders} required><input {...input("requiredOrders", { type: "number", min: 1, step: 1 })} /></Field>
              <Field label="Reward (₹)" error={formErrors.earningAmount} required><input {...input("earningAmount", { type: "number", min: 0, step: "0.01" })} /></Field>
              <Field label="Start date" error={formErrors.startDate} required><input {...input("startDate", { type: "date" })} /></Field>
              <Field label="End date (included)" error={formErrors.endDate} required><input {...input("endDate", { type: "date" })} /></Field>
              <div className="md:col-span-2"><Field label="Most riders who can earn it" error={formErrors.maxRedemptions}><input {...input("maxRedemptions", { type: "number", min: 1, step: 1, placeholder: "No limit" })} /></Field></div>
            </div>
            <div className="flex items-center justify-end gap-3 mt-6">
              <button type="button" onClick={() => setEditing(null)} disabled={saving} className="px-5 py-2.5 text-sm font-medium rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-50">Close</button>
              <button type="submit" disabled={saving} className="px-5 py-2.5 text-sm font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 shadow-md flex items-center gap-2 disabled:opacity-50">
                {saving && <Loader2 className="w-4 h-4 animate-spin" />}{saving ? "Saving..." : "Save"}
              </button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Credit / cancel */}
      <Dialog open={Boolean(decision)} onOpenChange={(o) => { if (!o && !busy) setDecision(null) }}>
        <DialogContent aria-describedby={undefined} className="max-w-md bg-white p-0">
          <DialogHeader className="px-6 pt-6 pb-2">
            <DialogTitle className={decision?.action === "credit" ? "text-emerald-600" : "text-rose-600"}>{decision?.action === "credit" ? "Credit reward" : "Cancel completion"}</DialogTitle>
          </DialogHeader>
          {decision && (
            <div className="px-6 pb-6 space-y-4">
              <p className="text-sm text-slate-700">
                {decision.action === "credit"
                  ? <>Pay <b>{rupee(decision.row.earningAmount)}</b> to <b>{decision.row.deliveryman}</b> for "{decision.row.offerTitle}". It goes to the rider's wallet once.</>
                  : <>Turn down <b>{decision.row.deliveryman}</b>'s completion of "{decision.row.offerTitle}". This is final for this rider and frees the slot.</>}
              </p>
              <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} maxLength={500} placeholder={decision.action === "credit" ? "Note (optional)" : "Reason shown to the rider (optional)"} className="w-full px-4 py-2.5 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
              <div className="flex items-center justify-end gap-3">
                <button onClick={() => setDecision(null)} disabled={Boolean(busy)} className="px-4 py-2 text-sm font-medium rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-50">Back</button>
                <button onClick={decide} disabled={Boolean(busy)} className={`px-4 py-2 text-sm font-medium rounded-lg text-white shadow-md flex items-center gap-2 disabled:opacity-50 ${decision.action === "credit" ? "bg-emerald-500 hover:bg-emerald-600" : "bg-rose-500 hover:bg-rose-600"}`}>
                  {busy && <Loader2 className="w-4 h-4 animate-spin" />}{decision.action === "credit" ? "Credit" : "Cancel completion"}
                </button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}
