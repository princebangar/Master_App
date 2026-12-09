import { useCallback, useEffect, useMemo, useState } from "react"
import { CalendarClock, Edit, Loader2, Pause, Percent, Play, Plus, Trash2, IndianRupee, Search } from "lucide-react"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@food/components/ui/dialog"
import { Button } from "@food/components/ui/button"
import { adminAPI } from "@food/api"
import { toast } from "sonner"

/**
 * Dated commission rates: a festive week, a launch promotion, a renegotiated month.
 *
 * A schedule belongs to one restaurant or to all of them. For an order, the rate in force when it was PLACED is used:
 * the restaurant's own schedule first, then a platform-wide one, then the restaurant's standing commission.
 */
const STATES = [
  { id: "", label: "All" },
  { id: "active", label: "Active" },
  { id: "upcoming", label: "Upcoming" },
  { id: "expired", label: "Expired" },
  { id: "paused", label: "Paused" },
]
const BADGE = {
  active: "bg-emerald-50 text-emerald-700 ring-emerald-200",
  upcoming: "bg-sky-50 text-sky-700 ring-sky-200",
  expired: "bg-slate-100 text-slate-600 ring-slate-200",
  paused: "bg-amber-50 text-amber-700 ring-amber-200",
}
const SOURCE_TEXT = {
  schedule_restaurant: "this restaurant's own schedule",
  schedule_platform: "a platform-wide schedule",
  restaurant_default: "the restaurant's standing commission",
  plan_mode: "plan billing (no per-order commission)",
  none: "no commission configured",
}

const pad = (n) => String(n).padStart(2, "0")
const toLocalInput = (value) => {
  const d = value ? new Date(value) : null
  if (!d || Number.isNaN(d.getTime())) return ""
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}
const toIso = (local) => {
  const d = new Date(local)
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}
const fmt = (value) => new Date(value).toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })
const rateText = (c) => (c?.type === "amount" ? `₹${Number(c.value)} flat` : `${Number(c?.value || 0)}%`)
const apiMessage = (error, fallback) => error?.response?.data?.message || error?.response?.data?.error || fallback

const emptyForm = () => {
  const start = new Date()
  start.setMinutes(0, 0, 0)
  const end = new Date(start.getTime() + 7 * 86400000)
  return { id: "", restaurantId: "", label: "", type: "percentage", value: "", startsAt: toLocalInput(start), endsAt: toLocalInput(end), notes: "", status: true }
}

export default function CommissionSchedules() {
  const [schedules, setSchedules] = useState([])
  const [restaurants, setRestaurants] = useState([])
  const [loading, setLoading] = useState(true)
  const [stateFilter, setStateFilter] = useState("")
  const [restaurantFilter, setRestaurantFilter] = useState("")
  const [formOpen, setFormOpen] = useState(false)
  const [form, setForm] = useState(emptyForm())
  const [saving, setSaving] = useState(false)
  const [toDelete, setToDelete] = useState(null)
  const [deleting, setDeleting] = useState(false)
  const [explain, setExplain] = useState({ restaurantId: "", at: toLocalInput(new Date()), result: null, busy: false })

  const load = useCallback(async () => {
    try {
      setLoading(true)
      const res = await adminAPI.getCommissionSchedules({ ...(stateFilter ? { state: stateFilter } : {}), ...(restaurantFilter ? { restaurantId: restaurantFilter } : {}) })
      setSchedules(res?.data?.data?.schedules || [])
    } catch (error) {
      toast.error(apiMessage(error, "Failed to load commission schedules"))
    } finally {
      setLoading(false)
    }
  }, [stateFilter, restaurantFilter])

  useEffect(() => { load() }, [load])
  useEffect(() => {
    adminAPI.getRestaurants({ limit: 1000 })
      .then((res) => setRestaurants((res?.data?.data?.restaurants || []).map((r) => ({ id: String(r._id || r.id), name: r.restaurantName || r.name || "Restaurant" })).sort((a, b) => a.name.localeCompare(b.name))))
      .catch(() => setRestaurants([]))
  }, [])

  const counts = useMemo(() => schedules.reduce((acc, s) => ({ ...acc, [s.state]: (acc[s.state] || 0) + 1 }), {}), [schedules])

  const openCreate = () => { setForm(emptyForm()); setFormOpen(true) }
  const openEdit = (s) => {
    setForm({ id: s.id, restaurantId: s.restaurantId ? String(s.restaurantId) : "", label: s.label || "", type: s.commission?.type || "percentage", value: String(s.commission?.value ?? ""), startsAt: toLocalInput(s.startsAt), endsAt: toLocalInput(s.endsAt), notes: s.notes || "", status: s.status !== false })
    setFormOpen(true)
  }

  const save = async () => {
    const value = Number(form.value)
    if (form.value === "" || !Number.isFinite(value) || value < 0) return toast.error("Enter the commission as 0 or more")
    if (form.type === "percentage" && value > 100) return toast.error("A percentage cannot be more than 100")
    const startsAt = toIso(form.startsAt)
    const endsAt = toIso(form.endsAt)
    if (!startsAt || !endsAt) return toast.error("Pick the start and end date")
    if (new Date(endsAt) <= new Date(startsAt)) return toast.error("The end date must be after the start date")
    const body = { restaurantId: form.restaurantId || null, label: form.label.trim(), commission: { type: form.type, value }, startsAt, endsAt, notes: form.notes.trim(), status: form.status }
    try {
      setSaving(true)
      if (form.id) await adminAPI.updateCommissionSchedule(form.id, body)
      else await adminAPI.createCommissionSchedule(body)
      toast.success(form.id ? "Schedule updated" : "Schedule created")
      setFormOpen(false)
      await load()
    } catch (error) {
      toast.error(apiMessage(error, "Failed to save the schedule"))
    } finally {
      setSaving(false)
    }
  }

  const togglePaused = async (s) => {
    try {
      await adminAPI.updateCommissionSchedule(s.id, { status: s.status === false })
      toast.success(s.status === false ? "Schedule resumed" : "Schedule paused")
      await load()
    } catch (error) {
      toast.error(apiMessage(error, "Failed to update the schedule"))
    }
  }

  const remove = async () => {
    try {
      setDeleting(true)
      await adminAPI.deleteCommissionSchedule(toDelete.id)
      toast.success("Schedule deleted")
      setToDelete(null)
      await load()
    } catch (error) {
      toast.error(apiMessage(error, "Failed to delete the schedule"))
    } finally {
      setDeleting(false)
    }
  }

  const runExplain = async () => {
    if (!explain.restaurantId) return toast.error("Pick a restaurant")
    const at = toIso(explain.at)
    if (!at) return toast.error("Pick a date and time")
    try {
      setExplain((e) => ({ ...e, busy: true }))
      const res = await adminAPI.resolveCommissionRate(explain.restaurantId, at)
      setExplain((e) => ({ ...e, result: res?.data?.data || null }))
    } catch (error) {
      toast.error(apiMessage(error, "Could not work out the rate"))
    } finally {
      setExplain((e) => ({ ...e, busy: false }))
    }
  }

  const inputCls = "w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm focus:border-transparent focus:outline-none focus:ring-2 focus:ring-slate-900"

  return (
    <div className="p-6 space-y-6">
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-slate-100">
            <CalendarClock className="h-5 w-5 text-slate-700" />
          </div>
          <div>
            <h1 className="text-2xl font-bold text-slate-900">Commission Schedules</h1>
            <p className="text-sm text-slate-500">A commission rate for a period: a festive week, a launch offer, a new deal. Orders use the rate in force when they were placed.</p>
          </div>
        </div>
        <Button onClick={openCreate}><Plus className="mr-2 h-4 w-4" />New schedule</Button>
      </div>

      <div className="rounded-2xl border border-slate-200 bg-white">
        <div className="flex flex-col gap-3 border-b border-slate-100 p-4 md:flex-row md:items-center md:justify-between">
          <div className="flex flex-wrap gap-2">
            {STATES.map((s) => (
              <button
                key={s.id || "all"}
                type="button"
                onClick={() => setStateFilter(s.id)}
                className={`rounded-full px-3 py-1.5 text-xs font-semibold transition-colors ${stateFilter === s.id ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200"}`}
              >
                {s.label}{s.id && counts[s.id] ? ` (${counts[s.id]})` : ""}
              </button>
            ))}
          </div>
          <select value={restaurantFilter} onChange={(e) => setRestaurantFilter(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-sm md:w-72">
            <option value="">All restaurants</option>
            {restaurants.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select>
        </div>

        {loading ? (
          <div className="flex items-center justify-center py-16"><Loader2 className="h-7 w-7 animate-spin text-slate-400" /></div>
        ) : schedules.length === 0 ? (
          <div className="px-6 py-16 text-center">
            <CalendarClock className="mx-auto h-9 w-9 text-slate-300" />
            <p className="mt-3 text-sm font-semibold text-slate-700">No commission schedules{stateFilter ? ` that are ${stateFilter}` : ""}</p>
            <p className="mt-1 text-xs text-slate-500">Without one, every restaurant pays its standing commission.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-4 py-3 font-semibold">Schedule</th>
                  <th className="px-4 py-3 font-semibold">Applies to</th>
                  <th className="px-4 py-3 font-semibold">Rate</th>
                  <th className="px-4 py-3 font-semibold">Runs</th>
                  <th className="px-4 py-3 font-semibold">State</th>
                  <th className="px-4 py-3 text-right font-semibold">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {schedules.map((s) => (
                  <tr key={s.id} className="hover:bg-slate-50/60">
                    <td className="px-4 py-3">
                      <p className="font-semibold text-slate-900">{s.label || "Untitled schedule"}</p>
                      {s.notes ? <p className="max-w-xs truncate text-xs text-slate-500">{s.notes}</p> : null}
                    </td>
                    <td className="px-4 py-3 text-slate-700">{s.restaurantName}</td>
                    <td className="px-4 py-3">
                      <span className="inline-flex items-center gap-1 font-semibold text-slate-900">
                        {s.commission?.type === "amount" ? <IndianRupee className="h-3.5 w-3.5 text-slate-400" /> : <Percent className="h-3.5 w-3.5 text-slate-400" />}
                        {s.commission?.type === "amount" ? `${Number(s.commission.value)} flat` : Number(s.commission?.value || 0)}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-600">{fmt(s.startsAt)}<br />to {fmt(s.endsAt)}</td>
                    <td className="px-4 py-3">
                      <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ${BADGE[s.state] || BADGE.expired}`}>{s.state}</span>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex justify-end gap-1">
                        {s.state !== "expired" && (
                          <button type="button" title={s.status === false ? "Resume" : "Pause"} onClick={() => togglePaused(s)} className="rounded-lg p-2 text-slate-500 hover:bg-slate-100">
                            {s.status === false ? <Play className="h-4 w-4" /> : <Pause className="h-4 w-4" />}
                          </button>
                        )}
                        <button type="button" title="Edit" onClick={() => openEdit(s)} className="rounded-lg p-2 text-slate-500 hover:bg-slate-100"><Edit className="h-4 w-4" /></button>
                        <button type="button" title="Delete" onClick={() => setToDelete(s)} className="rounded-lg p-2 text-red-500 hover:bg-red-50"><Trash2 className="h-4 w-4" /></button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="rounded-2xl border border-slate-200 bg-white p-6">
        <div className="flex items-center gap-2">
          <Search className="h-4 w-4 text-slate-500" />
          <h2 className="text-sm font-semibold text-slate-900">Which rate applies?</h2>
        </div>
        <p className="mt-1 text-xs text-slate-500">Pick a restaurant and the moment an order is placed. This is the same rule settlement uses.</p>
        <div className="mt-4 flex flex-col gap-3 md:flex-row md:items-end">
          <div className="md:w-72">
            <label className="mb-1 block text-xs font-medium text-slate-600">Restaurant</label>
            <select value={explain.restaurantId} onChange={(e) => setExplain((x) => ({ ...x, restaurantId: e.target.value, result: null }))} className={inputCls}>
              <option value="">Choose…</option>
              {restaurants.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600">Order placed at</label>
            <input type="datetime-local" value={explain.at} onChange={(e) => setExplain((x) => ({ ...x, at: e.target.value, result: null }))} className={inputCls} />
          </div>
          <Button onClick={runExplain} disabled={explain.busy} variant="outline">{explain.busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}Check</Button>
        </div>
        {explain.result && (
          <p className="mt-4 rounded-xl bg-slate-50 p-4 text-sm text-slate-800">
            {explain.result.restaurantName} pays <span className="font-bold">{rateText(explain.result.rate)}</span> on food, from {SOURCE_TEXT[explain.result.rate.source] || explain.result.rate.source}
            {explain.result.rate.label ? ` (${explain.result.rate.label})` : ""}.
          </p>
        )}
      </div>

      <Dialog open={formOpen} onOpenChange={setFormOpen}>
        <DialogContent className="max-w-xl bg-white">
          <DialogHeader>
            <DialogTitle>{form.id ? "Edit commission schedule" : "New commission schedule"}</DialogTitle>
            <DialogDescription>Orders placed inside these dates are charged this rate instead of the restaurant's standing commission.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div>
              <label className="mb-1 block text-sm font-medium text-slate-700">Applies to</label>
              <select value={form.restaurantId} onChange={(e) => setForm((f) => ({ ...f, restaurantId: e.target.value }))} className={inputCls}>
                <option value="">All restaurants</option>
                {restaurants.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
              </select>
              <p className="mt-1 text-xs text-slate-500">A restaurant's own schedule wins over an all-restaurants one for the same dates.</p>
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-slate-700">Name (optional)</label>
              <input value={form.label} maxLength={120} onChange={(e) => setForm((f) => ({ ...f, label: e.target.value }))} placeholder="e.g. Diwali week" className={inputCls} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-sm font-medium text-slate-700">Rate type</label>
                <select value={form.type} onChange={(e) => setForm((f) => ({ ...f, type: e.target.value }))} className={inputCls}>
                  <option value="percentage">Percentage of the food bill</option>
                  <option value="amount">Flat amount per order</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-sm font-medium text-slate-700">{form.type === "amount" ? "Amount (₹)" : "Percent (%)"}</label>
                <input type="number" min="0" max={form.type === "percentage" ? 100 : undefined} step="0.01" value={form.value} onChange={(e) => setForm((f) => ({ ...f, value: e.target.value }))} className={inputCls} />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-sm font-medium text-slate-700">Starts</label>
                <input type="datetime-local" value={form.startsAt} onChange={(e) => setForm((f) => ({ ...f, startsAt: e.target.value }))} className={inputCls} />
              </div>
              <div>
                <label className="mb-1 block text-sm font-medium text-slate-700">Ends (not included)</label>
                <input type="datetime-local" value={form.endsAt} onChange={(e) => setForm((f) => ({ ...f, endsAt: e.target.value }))} className={inputCls} />
              </div>
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-slate-700">Notes (optional)</label>
              <textarea rows={2} maxLength={500} value={form.notes} onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))} className={inputCls} />
            </div>
            <label className="flex items-center gap-2 text-sm text-slate-700">
              <input type="checkbox" checked={form.status} onChange={(e) => setForm((f) => ({ ...f, status: e.target.checked }))} />
              Active (untick to keep it saved but not used)
            </label>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setFormOpen(false)} disabled={saving}>Cancel</Button>
            <Button onClick={save} disabled={saving}>{saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}{form.id ? "Save changes" : "Create schedule"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(toDelete)} onOpenChange={(open) => { if (!open) setToDelete(null) }}>
        <DialogContent className="max-w-md bg-white">
          <DialogHeader>
            <DialogTitle>Delete this schedule?</DialogTitle>
            <DialogDescription>
              "{toDelete?.label || "Untitled schedule"}" will stop applying to new settlements. Orders already settled keep the rate they were charged.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setToDelete(null)} disabled={deleting}>Keep it</Button>
            <Button onClick={remove} disabled={deleting} className="bg-red-600 text-white hover:bg-red-700">{deleting ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}Delete</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
