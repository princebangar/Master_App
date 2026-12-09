import { useCallback, useEffect, useState } from "react"
import { Loader2, Plus, Save, Trash2 } from "lucide-react"
import { toast } from "sonner"
import { Switch } from "@food/components/ui/switch"
import { svAdmin, apiError } from "./api"
import { Card, Field, PageHeader, btnGhost, btnPrimary, inputCls } from "./common"

/*
 * Home-services rules the admin controls: commission, how the search for a worker runs, the gap kept between a worker's jobs, the
 * days and arrival windows a customer can schedule in, the cash a worker may hold, what a cancellation costs at each stage, and which documents a worker must upload. Nothing here is fixed in code.
 */

const STAGES = [
  { key: "accepted", label: "After a worker accepted", hint: "Worker has accepted but not left yet." },
  { key: "onTheWay", label: "After the worker is on the way", hint: "Worker has started travelling." },
  { key: "arrived", label: "After the worker arrived", hint: "Worker is at the customer's address." },
]

const fromServer = (s) => ({
  commissionPercent: String(s.commissionPercent), waveSeconds: String(s.waveSeconds), maxSearchMinutes: String(s.maxSearchMinutes),
  slotBufferMinutes: String(s.slotBufferMinutes), cashLimit: String(s.cashLimit),
  cancelCharges: Object.fromEntries(STAGES.map((st) => [st.key, { type: s.cancelCharges[st.key].type, value: String(s.cancelCharges[st.key].value) }])),
  workerDocuments: s.workerDocuments.map((d) => ({ ...d })),
  bookingDaysAhead: String(s.bookingDaysAhead ?? 10),
  timeWindows: (s.timeWindows || []).map((w) => ({ ...w })),
})

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/
const toMin = (v) => Number(v.slice(0, 2)) * 60 + Number(v.slice(3, 5))
const ampm = (v) => {
  if (!HHMM.test(v) && v !== "24:00") return v || "--"
  const h = Number(v.slice(0, 2)) % 24
  return `${h % 12 || 12}:${v.slice(3, 5)} ${h < 12 ? "am" : "pm"}`
}

const whole = (v, min, max, label) => {
  const n = Number(v)
  if (!/^\d+$/.test(String(v).trim()) || n < min || n > max) throw new Error(`${label}: enter a whole number from ${min} to ${max}.`)
  return n
}
const amount = (v, label) => {
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(String(v).trim())) throw new Error(`${label}: enter an amount with at most two decimals.`)
  return String(v).trim()
}

export default function SettingsPage() {
  const [form, setForm] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const [saving, setSaving] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    setError("")
    try {
      const res = await svAdmin.getSettings()
      setForm(fromServer(res?.data?.data?.settings))
    } catch (err) {
      setError(apiError(err, "Could not load the settings."))
    } finally {
      setLoading(false)
    }
  }, [])
  useEffect(() => { load() }, [load])

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }))
  const setCharge = (stage, patch) => setForm((f) => ({ ...f, cancelCharges: { ...f.cancelCharges, [stage]: { ...f.cancelCharges[stage], ...patch } } }))
  const setWin = (i, patch) => setForm((f) => ({ ...f, timeWindows: f.timeWindows.map((w, j) => (j === i ? { ...w, ...patch } : w)) }))
  const setDoc = (i, patch) => setForm((f) => ({ ...f, workerDocuments: f.workerDocuments.map((d, j) => (j === i ? { ...d, ...patch } : d)) }))

  const save = async (e) => {
    e.preventDefault()
    if (saving) return
    let body
    try {
      const commission = Number(form.commissionPercent)
      if (!/^\d{1,3}(\.\d{1,2})?$/.test(form.commissionPercent.trim()) || commission > 100) throw new Error("Commission: enter a percent from 0 to 100.")
      body = {
        commissionPercent: commission,
        waveSeconds: whole(form.waveSeconds, 10, 600, "Seconds per wave"),
        maxSearchMinutes: whole(form.maxSearchMinutes, 1, 60, "Search time"),
        slotBufferMinutes: whole(form.slotBufferMinutes, 0, 480, "Gap between jobs"),
        cashLimit: amount(form.cashLimit, "Cash limit"),
        cancelCharges: Object.fromEntries(STAGES.map((st) => {
          const c = form.cancelCharges[st.key]
          const value = amount(c.value, st.label)
          if (c.type === "percent" && Number(value) > 100) throw new Error(`${st.label}: a percent cannot be more than 100.`)
          return [st.key, { type: c.type, value }]
        })),
        workerDocuments: form.workerDocuments.map((d, i) => {
          if (!/^[a-z0-9_]{2,30}$/.test(d.key.trim().toLowerCase())) throw new Error(`Document ${i + 1}: the key needs 2 to 30 letters, numbers or underscores.`)
          if (d.label.trim().length < 2) throw new Error(`Document ${i + 1}: enter a name.`)
          return { key: d.key.trim().toLowerCase(), label: d.label.trim(), required: !!d.required, active: !!d.active }
        }),
      }
      body.bookingDaysAhead = whole(form.bookingDaysAhead, 1, 30, "Days a customer can book ahead")
      if (!form.timeWindows.length) throw new Error("Time slots: keep at least one.")
      body.timeWindows = form.timeWindows.map((w, i) => {
        const start = w.start.trim(); const end = w.end.trim()
        if (!HHMM.test(start) || !(HHMM.test(end) || end === "24:00")) throw new Error(`Time slot ${i + 1}: pick a start and an end time.`)
        if (toMin(end) <= toMin(start)) throw new Error(`Time slot ${i + 1}: the end must be after the start.`)
        return { start, end, active: !!w.active }
      })
      if (new Set(body.timeWindows.map((w) => w.start)).size !== body.timeWindows.length) throw new Error("Two time slots start at the same time.")
      if (!body.timeWindows.some((w) => w.active)) throw new Error("Time slots: keep at least one switched on.")
      const keys = body.workerDocuments.map((d) => d.key)
      if (new Set(keys).size !== keys.length) throw new Error("Two documents share the same key.")
    } catch (err) {
      return toast.error(err.message)
    }
    setSaving(true)
    try {
      const res = await svAdmin.saveSettings(body)
      setForm(fromServer(res?.data?.data?.settings))
      toast.success("Settings saved")
    } catch (err) {
      toast.error(apiError(err, "Could not save the settings."))
    } finally {
      setSaving(false)
    }
  }

  if (loading) return <div className="p-10 flex justify-center"><Loader2 className="h-6 w-6 animate-spin text-slate-400" /></div>
  if (error || !form) {
    return <div className="p-10 text-center"><p className="text-sm text-red-600 mb-3">{error || "Could not load the settings."}</p><button type="button" onClick={load} className={btnGhost}>Try again</button></div>
  }

  return (
    <form onSubmit={save} className="p-4 lg:p-6 space-y-6 max-w-3xl">
      <PageHeader title="Settings" subtitle="The rules for home services. A change applies to bookings made after you save." />

      <Card>
        <div className="p-5 space-y-4">
          <h2 className="font-semibold text-slate-900">Money</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Field label="Commission (%)" hint="The platform's cut of each completed job."><input type="text" inputMode="decimal" value={form.commissionPercent} onChange={set("commissionPercent")} className={inputCls} /></Field>
            <Field label="Cash limit (₹)" hint="Cash a worker may owe the platform before new jobs stop. 0 means no limit."><input type="text" inputMode="decimal" value={form.cashLimit} onChange={set("cashLimit")} className={inputCls} /></Field>
          </div>
        </div>
      </Card>

      <Card>
        <div className="p-5 space-y-4">
          <h2 className="font-semibold text-slate-900">Finding a worker</h2>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <Field label="Seconds per wave" hint="How long each group of nearby workers has to accept."><input type="number" value={form.waveSeconds} onChange={set("waveSeconds")} className={inputCls} /></Field>
            <Field label="Stop searching after (min)" hint="Then the booking fails and prepaid money is refunded."><input type="number" value={form.maxSearchMinutes} onChange={set("maxSearchMinutes")} className={inputCls} /></Field>
            <Field label="Gap between jobs (min)" hint="Kept after a job, on top of the service's own time."><input type="number" value={form.slotBufferMinutes} onChange={set("slotBufferMinutes")} className={inputCls} /></Field>
          </div>
        </div>
      </Card>

      <Card>
        <div className="p-5 space-y-4">
          <div>
            <h2 className="font-semibold text-slate-900">Booking schedule</h2>
            <p className="text-sm text-slate-500">When a customer schedules a service, they pick a day and an arrival window, e.g. "1:00 pm - 3:00 pm". Times are India time. A window is shown only while its start is at least 30 minutes away.</p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <Field label="Days a customer can book ahead" hint="Today counts as day 1. From 1 to 30."><input type="number" min={1} max={30} value={form.bookingDaysAhead} onChange={set("bookingDaysAhead")} className={inputCls} /></Field>
          </div>
          <div className="space-y-3">
            <div className="text-sm font-medium text-slate-800">Arrival windows</div>
            {form.timeWindows.length === 0 ? <p className="text-sm text-slate-500">No time slots. Add one so customers can schedule.</p> : null}
            {form.timeWindows.map((w, i) => (
              <div key={i} className="grid grid-cols-2 sm:grid-cols-[9rem_9rem_1fr_auto_auto] gap-3 items-center">
                <input type="time" step={60} value={w.start} onChange={(e) => setWin(i, { start: e.target.value })} className={inputCls} aria-label={`Time slot ${i + 1}: start`} />
                <input type="time" step={60} value={w.end === "24:00" ? "23:59" : w.end} onChange={(e) => setWin(i, { end: e.target.value })} className={inputCls} aria-label={`Time slot ${i + 1}: end`} />
                <span className="text-sm text-slate-600">{ampm(w.start)} - {ampm(w.end)}</span>
                <label className="flex items-center gap-2 text-sm text-slate-700">Active <Switch checked={!!w.active} onCheckedChange={(v) => setWin(i, { active: v })} /></label>
                <button type="button" onClick={() => setForm((f) => ({ ...f, timeWindows: f.timeWindows.filter((_, j) => j !== i) }))} className="p-2 rounded-lg text-red-600 hover:bg-red-50" aria-label={`Remove time slot ${i + 1}`}><Trash2 className="h-4 w-4" /></button>
              </div>
            ))}
            {form.timeWindows.length < 24 ? <button type="button" onClick={() => setForm((f) => ({ ...f, timeWindows: [...f.timeWindows, { start: "", end: "", active: true }] }))} className={`${btnGhost} inline-flex items-center gap-2`}><Plus className="h-4 w-4" /> Add time slot</button> : null}
          </div>
        </div>
      </Card>

      <Card>
        <div className="p-5 space-y-4">
          <div>
            <h2 className="font-semibold text-slate-900">Cancellation charge</h2>
            <p className="text-sm text-slate-500">What the customer pays if they cancel. Cancelling before a worker accepts is always free.</p>
          </div>
          {STAGES.map((st) => {
            const c = form.cancelCharges[st.key]
            return (
              <div key={st.key} className="grid grid-cols-1 sm:grid-cols-[1fr_9rem_8rem] gap-3 items-end">
                <div><div className="text-sm font-medium text-slate-800">{st.label}</div><div className="text-xs text-slate-500">{st.hint}</div></div>
                <select value={c.type} onChange={(e) => setCharge(st.key, { type: e.target.value })} className={inputCls} aria-label={`${st.label}: type`}>
                  <option value="flat">Flat (₹)</option>
                  <option value="percent">Percent (%)</option>
                </select>
                <input type="text" inputMode="decimal" value={c.value} onChange={(e) => setCharge(st.key, { value: e.target.value })} className={inputCls} aria-label={`${st.label}: amount`} />
              </div>
            )
          })}
        </div>
      </Card>

      <Card>
        <div className="p-5 space-y-4">
          <div>
            <h2 className="font-semibold text-slate-900">Worker documents</h2>
            <p className="text-sm text-slate-500">What a worker uploads when signing up. "Required" ones must be given; "Active" ones are shown in the Partner app.</p>
          </div>
          {form.workerDocuments.length === 0 ? <p className="text-sm text-slate-500">No documents. Workers will only give their name and photo.</p> : null}
          {form.workerDocuments.map((d, i) => (
            <div key={i} className="grid grid-cols-2 sm:grid-cols-[9rem_1fr_auto_auto_auto] gap-3 items-center">
              <input type="text" value={d.key} maxLength={30} onChange={(e) => setDoc(i, { key: e.target.value })} placeholder="key" className={`${inputCls} font-mono text-xs`} aria-label="Document key" />
              <input type="text" value={d.label} maxLength={60} onChange={(e) => setDoc(i, { label: e.target.value })} placeholder="Name shown to the worker" className={inputCls} aria-label="Document name" />
              <label className="flex items-center gap-2 text-sm text-slate-700">Required <Switch checked={!!d.required} onCheckedChange={(v) => setDoc(i, { required: v })} /></label>
              <label className="flex items-center gap-2 text-sm text-slate-700">Active <Switch checked={!!d.active} onCheckedChange={(v) => setDoc(i, { active: v })} /></label>
              <button type="button" onClick={() => setForm((f) => ({ ...f, workerDocuments: f.workerDocuments.filter((_, j) => j !== i) }))} className="p-2 rounded-lg text-red-600 hover:bg-red-50" aria-label={`Remove document ${i + 1}`}><Trash2 className="h-4 w-4" /></button>
            </div>
          ))}
          <button type="button" onClick={() => setForm((f) => ({ ...f, workerDocuments: [...f.workerDocuments, { key: "", label: "", required: false, active: true }] }))} className={`${btnGhost} inline-flex items-center gap-2`}><Plus className="h-4 w-4" /> Add document</button>
        </div>
      </Card>

      <div className="flex justify-end">
        <button type="submit" disabled={saving} className={btnPrimary}>{saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} Save settings</button>
      </div>
    </form>
  )
}
