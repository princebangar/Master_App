import { useCallback, useEffect, useMemo, useState } from "react"
import { Cloud, Info, Loader2, RotateCcw } from "lucide-react"
import { toast } from "sonner"
import { adminAPI } from "@food/api"

const dataOf = (res) => res?.data?.data || {}
const errOf = (err, fallback) => err?.response?.data?.message || fallback

/**
 * The push notification the customer gets when their order changes status. Leave a line empty to use the built-in
 * words; switch a status off to send nothing for it. {orderId} and {reason} are filled in when the message is sent.
 * The Firebase server credentials themselves are set on the server (environment), not here.
 */
export default function FirebaseNotification() {
  const [templates, setTemplates] = useState([])
  const [draft, setDraft] = useState({})
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)

  const asDraft = (list) => Object.fromEntries(list.map((t) => [t.status, { enabled: t.enabled, title: t.title, message: t.message }]))
  const load = useCallback(async () => {
    setLoading(true)
    try {
      const list = dataOf(await adminAPI.getPushTemplates()).templates || []
      setTemplates(list)
      setDraft(asDraft(list))
    } catch (err) {
      toast.error(errOf(err, "Could not load the messages"))
    } finally {
      setLoading(false)
    }
  }, [])
  useEffect(() => { load() }, [load])

  const changed = useMemo(() => templates.filter((t) => {
    const d = draft[t.status] || {}
    return d.enabled !== t.enabled || (d.title || "") !== (t.title || "") || (d.message || "") !== (t.message || "")
  }), [templates, draft])
  const set = (status, field, value) => setDraft((d) => ({ ...d, [status]: { ...d[status], [field]: value } }))

  const save = async () => {
    if (!changed.length) return toast.info("Nothing changed")
    setSaving(true)
    try {
      const list = dataOf(await adminAPI.savePushTemplates(Object.fromEntries(changed.map((t) => [t.status, { enabled: Boolean(draft[t.status].enabled), title: (draft[t.status].title || "").trim(), message: (draft[t.status].message || "").trim() }])))).templates || []
      setTemplates(list)
      setDraft(asDraft(list))
      toast.success("Messages saved")
    } catch (err) {
      toast.error(errOf(err, "Could not save"))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="p-4 lg:p-6 bg-slate-50 min-h-screen">
      <div className="max-w-5xl mx-auto">
        <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-6 mb-6">
          <div className="flex items-center gap-3 mb-2">
            <div className="w-10 h-10 rounded-lg bg-orange-500 flex items-center justify-center"><Cloud className="w-5 h-5 text-white" /></div>
            <h1 className="text-2xl font-bold text-slate-900">Push Notification Messages</h1>
          </div>
          <div className="flex items-start gap-2 text-sm text-slate-600 bg-blue-50 border border-blue-100 rounded-lg p-3">
            <Info className="w-4 h-4 mt-0.5 text-blue-600 shrink-0" />
            <span>What the customer reads when their order changes. Leave a line empty to keep the built-in words. You can use <code className="px-1 bg-white rounded">{"{orderId}"}</code> and <code className="px-1 bg-white rounded">{"{reason}"}</code>.</span>
          </div>
        </div>

        <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-6">
          {loading ? (
            <div className="py-10 text-center text-sm text-slate-500"><Loader2 className="w-5 h-5 animate-spin inline mr-2" />Loading...</div>
          ) : (
            <div className="space-y-5">
              {templates.map((t) => {
                const d = draft[t.status] || {}
                return (
                  <div key={t.status} className="border border-slate-200 rounded-lg p-4">
                    <div className="flex items-center justify-between mb-3">
                      <div className="text-sm font-semibold text-slate-900">{t.label}</div>
                      <div className="flex items-center gap-3">
                        {(d.title || d.message) && (
                          <button type="button" onClick={() => setDraft((x) => ({ ...x, [t.status]: { ...x[t.status], title: "", message: "" } }))} className="flex items-center gap-1 text-xs text-slate-500 hover:text-slate-800"><RotateCcw className="w-3 h-3" />Use built-in words</button>
                        )}
                        <button type="button" onClick={() => set(t.status, "enabled", !d.enabled)} className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${d.enabled ? "bg-blue-600" : "bg-slate-300"}`} aria-label={`${t.label} on or off`}>
                          <span className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${d.enabled ? "translate-x-6" : "translate-x-1"}`} />
                        </button>
                      </div>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                      <input disabled={!d.enabled} maxLength={80} value={d.title || ""} onChange={(e) => set(t.status, "title", e.target.value)} placeholder={`${t.defaultTitle} (#{orderId})`} className="px-3 py-2 border border-slate-300 rounded-lg text-sm disabled:bg-slate-50" />
                      <input disabled={!d.enabled} maxLength={240} value={d.message || ""} onChange={(e) => set(t.status, "message", e.target.value)} placeholder={t.defaultMessage} className="md:col-span-2 px-3 py-2 border border-slate-300 rounded-lg text-sm disabled:bg-slate-50" />
                    </div>
                  </div>
                )
              })}
            </div>
          )}
          <div className="flex justify-end gap-3 mt-6">
            <button type="button" onClick={() => setDraft(asDraft(templates))} className="px-6 py-2.5 text-sm font-medium rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50">Reset</button>
            <button type="button" onClick={save} disabled={saving} className="px-6 py-2.5 text-sm font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-60 flex items-center gap-2">{saving && <Loader2 className="w-4 h-4 animate-spin" />}Save{changed.length ? ` (${changed.length})` : ""}</button>
          </div>
        </div>
      </div>
    </div>
  )
}
