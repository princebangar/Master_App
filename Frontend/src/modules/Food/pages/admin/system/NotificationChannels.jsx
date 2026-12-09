import { useCallback, useEffect, useMemo, useState } from "react"
import { Bell, Info, Loader2, Lock } from "lucide-react"
import { toast } from "sonner"
import { adminAPI } from "@food/api"

const TABS = [
  { key: "customer", label: "Customer" },
  { key: "restaurant", label: "Restaurant" },
  { key: "rider", label: "Delivery partner" },
]
const dataOf = (res) => res?.data?.data || {}
const errOf = (err, fallback) => err?.response?.data?.message || fallback

/**
 * Which notifications the system sends. These events are sent as a push notification (with an in-app inbox entry);
 * switching one off stops both. No SMS or e-mail is sent for them (SMS is used for sign-in codes only), so those
 * columns are informational. The restaurant's new-order alert and the rider's delivery request cannot be switched off.
 */
export default function NotificationChannels() {
  const [tab, setTab] = useState("customer")
  const [channels, setChannels] = useState([])
  const [draft, setDraft] = useState({})
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const list = dataOf(await adminAPI.getNotificationChannels()).channels || []
      setChannels(list)
      setDraft(Object.fromEntries(list.map((c) => [c.key, c.push])))
    } catch (err) {
      toast.error(errOf(err, "Could not load notification settings"))
    } finally {
      setLoading(false)
    }
  }, [])
  useEffect(() => { load() }, [load])

  const rows = useMemo(() => channels.filter((c) => c.audience === tab), [channels, tab])
  const changed = useMemo(() => channels.filter((c) => !c.locked && draft[c.key] !== c.push), [channels, draft])

  const save = async () => {
    if (!changed.length) return toast.info("Nothing changed")
    setSaving(true)
    try {
      const list = dataOf(await adminAPI.saveNotificationChannels(Object.fromEntries(changed.map((c) => [c.key, { push: Boolean(draft[c.key]) }])))).channels || []
      setChannels(list)
      setDraft(Object.fromEntries(list.map((c) => [c.key, c.push])))
      toast.success("Notification settings saved")
    } catch (err) {
      toast.error(errOf(err, "Could not save"))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="p-4 lg:p-6 bg-slate-50 min-h-screen">
      <div className="max-w-6xl mx-auto">
        <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-6 mb-6">
          <div className="flex items-center gap-3 mb-2">
            <div className="w-10 h-10 rounded-lg bg-blue-500 flex items-center justify-center"><Bell className="w-5 h-5 text-white" /></div>
            <h1 className="text-2xl font-bold text-slate-900">Notification Channels</h1>
          </div>
          <div className="flex items-start gap-2 text-sm text-slate-600 bg-blue-50 border border-blue-100 rounded-lg p-3">
            <Info className="w-4 h-4 mt-0.5 text-blue-600 shrink-0" />
            <span>These are the notifications the system sends, as a push notification with an entry in the app's inbox. Switching one off stops both. SMS and e-mail are not sent for these events.</span>
          </div>
        </div>

        <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-6">
          <div className="flex items-center gap-2 border-b border-slate-200 mb-4">
            {TABS.map((t) => (
              <button key={t.key} type="button" onClick={() => setTab(t.key)} className={`px-4 py-2 text-sm font-medium border-b-2 transition-colors ${tab === t.key ? "border-blue-600 text-blue-600" : "border-transparent text-slate-600 hover:text-slate-900"}`}>{t.label}</button>
            ))}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="bg-slate-50 border-b border-slate-200">
                <tr>{["Topic", "Push notification", "SMS", "Mail"].map((h) => <th key={h} className="px-4 py-3 text-left text-[10px] font-bold text-slate-700 uppercase tracking-wider">{h}</th>)}</tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loading ? (
                  <tr><td colSpan={4} className="px-6 py-10 text-center text-sm text-slate-500"><Loader2 className="w-5 h-5 animate-spin inline mr-2" />Loading...</td></tr>
                ) : rows.map((c) => {
                  const on = c.locked ? true : Boolean(draft[c.key])
                  return (
                    <tr key={c.key}>
                      <td className="px-4 py-3">
                        <div className="text-sm font-medium text-slate-900">{c.topic}</div>
                        <div className="text-xs text-slate-500">{c.description}</div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2">
                          <button type="button" disabled={c.locked} onClick={() => setDraft((d) => ({ ...d, [c.key]: !d[c.key] }))} className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${on ? "bg-blue-600" : "bg-slate-300"} ${c.locked ? "opacity-60 cursor-not-allowed" : ""}`} aria-label={`${c.topic} push`}>
                            <span className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${on ? "translate-x-6" : "translate-x-1"}`} />
                          </button>
                          {c.locked && <span className="flex items-center gap-1 text-[11px] text-slate-500"><Lock className="w-3 h-3" />Always on</span>}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-400">Not sent</td>
                      <td className="px-4 py-3 text-xs text-slate-400">Not sent</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          <div className="flex justify-end gap-3 mt-6">
            <button type="button" onClick={() => setDraft(Object.fromEntries(channels.map((c) => [c.key, c.push])))} className="px-6 py-2.5 text-sm font-medium rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50">Reset</button>
            <button type="button" onClick={save} disabled={saving} className="px-6 py-2.5 text-sm font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-60 flex items-center gap-2">{saving && <Loader2 className="w-4 h-4 animate-spin" />}Save{changed.length ? ` (${changed.length})` : ""}</button>
          </div>
        </div>
      </div>
    </div>
  )
}
