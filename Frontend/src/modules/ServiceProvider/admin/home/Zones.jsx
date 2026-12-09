import { useCallback, useEffect, useState } from "react"
import { Loader2, MapPin, Pencil, Plus, Trash2 } from "lucide-react"
import { toast } from "sonner"
import { Switch } from "@food/components/ui/switch"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@food/components/ui/dialog"
import { confirmDialog } from "@/core/components/confirm/confirmDialog"
import { svAdmin, apiError } from "./api"
import { Card, Field, ListState, PageHeader, Toolbar, btnGhost, btnPrimary, inputCls } from "./common"
import ZoneMap from "./ZoneMap"

/* The areas where home services are offered. A service can be limited to some zones; with none picked it is offered everywhere. */

const toText = (pts) => (pts || []).map((p) => `${p.latitude}, ${p.longitude}`).join("\n")
const fromText = (text) => {
  const out = []
  for (const line of String(text || "").split("\n")) {
    const m = line.trim().match(/^(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)$/)
    if (m) out.push({ latitude: Number(m[1]), longitude: Number(m[2]) })
  }
  return out
}

function ZoneDialog({ open, zone, onClose, onSaved }) {
  const [name, setName] = useState("")
  const [active, setActive] = useState(true)
  const [points, setPoints] = useState([])
  const [text, setText] = useState("")
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")
  useEffect(() => {
    if (!open) return
    setError("")
    setName(zone?.name || "")
    setActive(zone ? zone.status !== "inactive" : true)
    const pts = (zone?.coordinates || []).map((p) => ({ latitude: p.latitude, longitude: p.longitude }))
    setPoints(pts)
    setText(toText(pts))
  }, [open, zone])

  const setBoth = (pts) => { setPoints(pts); setText(toText(pts)) }

  const submit = async (e) => {
    e.preventDefault()
    if (saving) return
    if (name.trim().length < 2) return setError("Enter the zone name (at least 2 characters).")
    if (points.length < 3) return setError("Draw at least 3 corners on the map.")
    setSaving(true)
    setError("")
    const body = { name: name.trim(), coordinates: points, status: active ? "active" : "inactive" }
    try {
      if (zone) await svAdmin.zones.update(zone.id, body)
      else await svAdmin.zones.create(body)
      toast.success(zone ? "Zone updated" : "Zone created")
      onSaved()
    } catch (err) {
      setError(apiError(err, "Could not save the zone. Please try again."))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o && !saving) onClose() }}>
      <DialogContent className="max-w-2xl bg-white p-6 sm:p-7 max-h-[92vh] overflow-y-auto">
        <DialogHeader className="mb-4 pr-8"><DialogTitle>{zone ? "Edit zone" : "Add zone"}</DialogTitle></DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto] gap-3 items-end">
            <Field label="Zone name">
              <input autoFocus type="text" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Indore" className={inputCls} />
            </Field>
            <label className="flex items-center justify-between gap-3 px-3 py-2.5 border border-slate-200 rounded-lg text-sm text-slate-700">
              Active
              <Switch checked={active} onCheckedChange={setActive} />
            </label>
          </div>
          <Field label="Area" hint="Click the map to add a corner, drag a corner to move it. At least 3 corners.">
            <ZoneMap points={points} onChange={setBoth} />
          </Field>
          <div className="flex items-center justify-between text-sm">
            <span className="text-slate-600">{points.length} corner{points.length === 1 ? "" : "s"}</span>
            <div className="flex gap-3">
              <button type="button" onClick={() => setBoth(points.slice(0, -1))} disabled={!points.length} className="text-slate-600 hover:text-slate-900 disabled:opacity-40">Undo last</button>
              <button type="button" onClick={() => setBoth([])} disabled={!points.length} className="text-red-600 hover:text-red-700 disabled:opacity-40">Clear</button>
            </div>
          </div>
          <Field label="Corners as text (latitude, longitude, one per line)">
            <textarea rows={4} value={text} onChange={(e) => { setText(e.target.value); setPoints(fromText(e.target.value)) }} className={`${inputCls} font-mono text-xs`} />
          </Field>
          {error ? <p role="alert" className="text-sm text-red-600">{error}</p> : null}
          <div className="flex justify-end gap-2 pt-1">
            <button type="button" onClick={onClose} disabled={saving} className={btnGhost}>Cancel</button>
            <button type="submit" disabled={saving} className={btnPrimary}>
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              {zone ? "Save changes" : "Add zone"}
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export default function Zones() {
  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const [search, setSearch] = useState("")
  const [status, setStatus] = useState("")
  const [dialog, setDialog] = useState({ open: false, zone: null })
  const [busyId, setBusyId] = useState("")

  const load = useCallback(async () => {
    setLoading(true)
    setError("")
    try {
      const res = await svAdmin.zones.list({ search: search.trim() || undefined, status: status || undefined, limit: 200 })
      setRows(res?.data?.data?.zones || [])
    } catch (err) {
      setError(apiError(err, "Could not load the zones."))
    } finally {
      setLoading(false)
    }
  }, [search, status])

  useEffect(() => {
    const t = setTimeout(load, 250)
    return () => clearTimeout(t)
  }, [load])

  const toggle = async (z, next) => {
    if (busyId) return
    setBusyId(z.id)
    try {
      await svAdmin.zones.update(z.id, { status: next ? "active" : "inactive" })
      setRows((list) => list.map((x) => (x.id === z.id ? { ...x, status: next ? "active" : "inactive" } : x)))
    } catch (err) {
      toast.error(apiError(err, "Could not change the zone."))
    } finally {
      setBusyId("")
    }
  }

  const remove = async (z) => {
    if (busyId) return
    if (!(await confirmDialog(`Remove the zone "${z.name}"? This cannot be undone.`))) return
    setBusyId(z.id)
    try {
      await svAdmin.zones.remove(z.id)
      toast.success("Zone removed")
      setRows((list) => list.filter((x) => x.id !== z.id))
    } catch (err) {
      toast.error(apiError(err, "Could not remove the zone."))
    } finally {
      setBusyId("")
    }
  }

  return (
    <div className="p-4 lg:p-6 space-y-4">
      <PageHeader title="Zones" subtitle="The areas where home services are offered. A customer only sees services of the zone their address is in."
        action={<button type="button" onClick={() => setDialog({ open: true, zone: null })} className={btnPrimary}><Plus className="h-4 w-4" /> Add zone</button>} />
      <Toolbar search={search} onSearch={setSearch} status={status} onStatus={setStatus} onRefresh={load} placeholder="Search zones" />
      <Card>
        <ListState loading={loading} error={error} onRetry={load} empty={rows.length === 0} emptyText={search || status ? "No zone matches." : "No zones yet. Draw the first area on the map."}>
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-slate-500">
              <tr>
                <th className="text-left font-medium px-4 py-3">Zone</th>
                <th className="text-left font-medium px-4 py-3">Corners</th>
                <th className="text-left font-medium px-4 py-3">Active</th>
                <th className="text-right font-medium px-4 py-3">Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((z) => (
                <tr key={z.id} className="border-t border-slate-100">
                  <td className="px-4 py-3"><div className="flex items-center gap-2 font-medium text-slate-900"><MapPin className="h-4 w-4 text-slate-400" />{z.name}</div></td>
                  <td className="px-4 py-3 text-slate-700">{z.coordinates?.length ?? 0}</td>
                  <td className="px-4 py-3"><Switch checked={z.status !== "inactive"} disabled={busyId === z.id} onCheckedChange={(v) => toggle(z, v)} /></td>
                  <td className="px-4 py-3">
                    <div className="flex justify-end gap-1">
                      <button type="button" onClick={() => setDialog({ open: true, zone: z })} className="p-2 rounded-lg text-slate-600 hover:bg-slate-100" aria-label={`Edit ${z.name}`}><Pencil className="h-4 w-4" /></button>
                      <button type="button" onClick={() => remove(z)} disabled={busyId === z.id} className="p-2 rounded-lg text-red-600 hover:bg-red-50 disabled:opacity-50" aria-label={`Remove ${z.name}`}><Trash2 className="h-4 w-4" /></button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ListState>
      </Card>
      <ZoneDialog open={dialog.open} zone={dialog.zone} onClose={() => setDialog({ open: false, zone: null })}
        onSaved={() => { setDialog({ open: false, zone: null }); load() }} />
    </div>
  )
}
