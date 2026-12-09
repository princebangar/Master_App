import { useCallback, useEffect, useState } from "react"
import { useLocation } from "react-router-dom"
import { AlertTriangle, ArrowDown, ArrowUp, Loader2, Plus, RefreshCw, Save, Trash2 } from "lucide-react"
import { toast } from "sonner"
import { Card } from "@food/components/ui/card"
import { Switch } from "@food/components/ui/switch"
import { adminAPI } from "@food/api"
import { confirmDialog } from "@/core/components/confirm/confirmDialog"
import { currentAdminBase } from "@food/components/admin/AdminSidebar"

/*
 * What a restaurant (Food panel) or a store (Quick Commerce panel) uploads when it signs up in the Partner app.
 * PAN, GST and FSSAI are built in (payouts, tax invoices and food law read them): they can be renamed, made optional or
 * switched off, but not removed. Anything else the admin adds is asked as a photo, with a number and an expiry date if set.
 * The same screen serves both panels; the API prefix is swapped in axios.
 */

const BUILTIN = ["pan", "gst", "fssai"]
const BUILTIN_NOTE = {
  pan: "Built in. Used for payouts.",
  gst: "Built in. Used for GST tax invoices.",
  fssai: "Built in. The food licence.",
}
const inputCls = "w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100 disabled:bg-slate-50 disabled:text-slate-500"

const toKey = (label) => label.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").replace(/^(\d)/, "d$1").slice(0, 40)
const blankRow = () => ({ key: "", label: "", required: true, active: true, askNumber: false, numberLabel: "", askExpiry: false, foodOnly: false, isNew: true })
const fromServer = (list) => (Array.isArray(list) ? list : []).map((d) => ({ ...d, numberLabel: d.numberLabel || "", isNew: false }))

function Toggle({ label, checked, onChange, disabled }) {
  return (
    <label className={`flex items-center gap-2 text-sm ${disabled ? "text-slate-400" : "text-slate-700"}`}>
      <Switch checked={!!checked} onCheckedChange={onChange} disabled={disabled} /> {label}
    </label>
  )
}

export default function PartnerDocumentsSettings() {
  const location = useLocation()
  const isQc = currentAdminBase(location.pathname) !== "/admin/food"
  const who = isQc ? "store" : "restaurant"
  const [docs, setDocs] = useState([])
  const [saved, setSaved] = useState("[]")
  const [warnings, setWarnings] = useState([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState("")
  const [saving, setSaving] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    setLoadError("")
    try {
      const res = await adminAPI.getPartnerDocuments()
      const data = res?.data?.data || {}
      const list = fromServer(data.documents)
      setDocs(list)
      setSaved(JSON.stringify(list))
      setWarnings(data.warnings || [])
    } catch (err) {
      setLoadError(err?.response?.data?.message || "Could not load the documents list.")
    } finally {
      setLoading(false)
    }
  }, [])
  useEffect(() => { load() }, [load])

  const dirty = JSON.stringify(docs) !== saved
  const setDoc = (i, patch) => setDocs((list) => list.map((d, j) => (j === i ? { ...d, ...patch } : d)))
  const move = (i, by) => setDocs((list) => {
    const j = i + by
    if (j < 0 || j >= list.length) return list
    const next = [...list]
    ;[next[i], next[j]] = [next[j], next[i]]
    return next
  })

  const save = async () => {
    if (saving) return
    let body
    try {
      body = docs.map((d, i) => {
        const label = d.label.trim()
        if (label.length < 2) throw new Error(`Document ${i + 1}: enter a name (2 letters or more).`)
        const key = d.isNew ? toKey(d.key || label) : d.key
        if (!/^[a-z][a-z0-9_]{1,39}$/.test(key)) throw new Error(`Document ${i + 1}: the name must start with a letter.`)
        if (d.askNumber && d.numberLabel.trim() && d.numberLabel.trim().length < 2) throw new Error(`${label}: the number label is too short.`)
        return {
          key, label, required: !!d.active && !!d.required, active: !!d.active,
          askNumber: !!d.askNumber, numberLabel: d.askNumber ? d.numberLabel.trim() : "", askExpiry: !!d.askExpiry, foodOnly: !!d.foodOnly,
        }
      })
      const keys = body.map((d) => d.key)
      const dup = keys.find((k, i) => keys.indexOf(k) !== i)
      if (dup) throw new Error(`Two documents have the same name (${dup}). Give each its own name.`)
    } catch (err) {
      return toast.error(err.message)
    }
    // switching a built-in off has legal / tax effects: say so before saving
    const turnedOff = BUILTIN.filter((k) => {
      const before = JSON.parse(saved).find((d) => d.key === k)
      const after = body.find((d) => d.key === k)
      return before?.active && !after?.active
    })
    if (turnedOff.length) {
      const names = turnedOff.map((k) => body.find((d) => d.key === k)?.label || k.toUpperCase()).join(", ")
      const ok = await confirmDialog({
        title: `Switch off ${names}?`,
        message: `New ${who}s will not be asked for ${names}. Without PAN, payouts cannot be reported for tax; without GST, GST invoices cannot be made; selling food without an FSSAI licence is against the law. Partners already signed up keep what they gave.`,
        confirmText: "Switch off",
        tone: "danger", icon: "alert",
      })
      if (!ok) return
    }
    setSaving(true)
    try {
      const res = await adminAPI.savePartnerDocuments(body)
      const data = res?.data?.data || {}
      const list = fromServer(data.documents)
      setDocs(list)
      setSaved(JSON.stringify(list))
      setWarnings(data.warnings || [])
      toast.success("Sign-up documents saved. The Partner app shows them from the next sign-up.")
    } catch (err) {
      toast.error(err?.response?.data?.message || "Could not save. Try again.")
    } finally {
      setSaving(false)
    }
  }

  const remove = async (i) => {
    const d = docs[i]
    if (!d.isNew) {
      const ok = await confirmDialog({
        title: `Remove ${d.label || "this document"}?`,
        message: `New ${who}s will not be asked for it. ${who === "store" ? "Stores" : "Restaurants"} that already uploaded it keep their copy. To stop asking for a while, switch it off instead.`,
        confirmText: "Remove",
        tone: "danger", icon: "alert",
      })
      if (!ok) return
    }
    setDocs((list) => list.filter((_, j) => j !== i))
  }

  return (
    <div className="space-y-4 p-4 lg:p-6 bg-slate-50 min-h-screen">
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Sign-up documents</h1>
          <p className="text-sm text-slate-500">
            What a new {who} uploads in the Partner app before you review it. Required ones must be given; switched-off ones are not asked.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button type="button" onClick={load} disabled={loading || saving} aria-label="Reload" className="rounded-lg border border-slate-200 bg-white p-2 text-slate-600 hover:bg-slate-50 disabled:opacity-50">
            <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
          </button>
          <button type="button" onClick={save} disabled={saving || loading || !!loadError || !dirty} className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50">
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} {saving ? "Saving..." : "Save"}
          </button>
        </div>
      </div>

      {warnings.length > 0 && !loading && (
        <Card className="border border-amber-200 bg-amber-50 p-4">
          <div className="flex gap-3">
            <AlertTriangle className="h-5 w-5 shrink-0 text-amber-600" />
            <ul className="space-y-1 text-sm text-amber-800">
              {warnings.map((w) => <li key={w}>{w}</li>)}
            </ul>
          </div>
        </Card>
      )}

      {loading ? (
        <div className="flex justify-center py-16"><Loader2 className="h-7 w-7 animate-spin text-blue-600" /></div>
      ) : loadError ? (
        <Card className="border border-red-200 p-8 text-center">
          <p className="text-sm text-red-700">{loadError}</p>
          <button type="button" onClick={load} className="mt-3 rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">Try again</button>
        </Card>
      ) : (
        <div className="space-y-3">
          {docs.length === 0 && <Card className="border border-slate-200 p-8 text-center text-sm text-slate-500">No documents. New {who}s will not be asked for any.</Card>}
          {docs.map((d, i) => {
            const builtin = BUILTIN.includes(d.key) && !d.isNew
            return (
              <Card key={d.isNew ? `new-${i}` : d.key} className={`border p-4 shadow-sm ${d.active ? "border-slate-200" : "border-slate-200 opacity-70"}`}>
                <div className="flex flex-col gap-3 lg:flex-row lg:items-start">
                  <div className="flex shrink-0 gap-1 lg:flex-col">
                    <button type="button" onClick={() => move(i, -1)} disabled={i === 0} aria-label="Move up" className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 disabled:opacity-30"><ArrowUp className="h-4 w-4" /></button>
                    <button type="button" onClick={() => move(i, 1)} disabled={i === docs.length - 1} aria-label="Move down" className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 disabled:opacity-30"><ArrowDown className="h-4 w-4" /></button>
                  </div>
                  <div className="min-w-0 flex-1 space-y-3">
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div>
                        <label className="mb-1 block text-xs font-medium text-slate-600">Document name (shown in the app)</label>
                        <input type="text" value={d.label} maxLength={60} onChange={(e) => setDoc(i, { label: e.target.value })} placeholder="e.g. Shop licence" className={inputCls} />
                        <p className="mt-1 text-xs text-slate-400">{builtin ? BUILTIN_NOTE[d.key] : d.isNew ? "New document" : `Key: ${d.key}`}</p>
                      </div>
                      {d.askNumber && (
                        <div>
                          <label className="mb-1 block text-xs font-medium text-slate-600">Number label</label>
                          <input type="text" value={d.numberLabel} maxLength={60} onChange={(e) => setDoc(i, { numberLabel: e.target.value })} placeholder={`${d.label || "Document"} number`} className={inputCls} />
                        </div>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-x-6 gap-y-2">
                      <Toggle label="Asked" checked={d.active} onChange={(v) => setDoc(i, { active: v, ...(v ? {} : { required: false }) })} />
                      <Toggle label="Required" checked={d.required} onChange={(v) => setDoc(i, { required: v })} disabled={!d.active} />
                      <Toggle label="Ask a number" checked={d.askNumber} onChange={(v) => setDoc(i, { askNumber: v })} disabled={builtin} />
                      <Toggle label="Ask an expiry date" checked={d.askExpiry} onChange={(v) => setDoc(i, { askExpiry: v })} disabled={builtin && d.key !== "fssai"} />
                      {isQc && <Toggle label="Only for stores selling food" checked={d.foodOnly} onChange={(v) => setDoc(i, { foodOnly: v })} />}
                    </div>
                  </div>
                  {!builtin && (
                    <button type="button" onClick={() => remove(i)} aria-label={`Remove ${d.label || "document"}`} className="self-start rounded-lg p-2 text-red-600 hover:bg-red-50"><Trash2 className="h-4 w-4" /></button>
                  )}
                </div>
              </Card>
            )
          })}
          <button type="button" onClick={() => setDocs((list) => [...list, blankRow()])} disabled={docs.length >= 20} className="inline-flex items-center gap-2 rounded-lg border border-dashed border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50">
            <Plus className="h-4 w-4" /> Add document
          </button>
          {dirty && <p className="text-xs text-amber-700">You have changes that are not saved yet.</p>}
        </div>
      )}
    </div>
  )
}
