import { useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import { AlertTriangle, Copy, Eye, EyeOff, History, Loader2, Plus, Smartphone, Trash2, Upload } from "lucide-react"
import { developerAPI, errText } from "../api"
import { LoadState, PageHeader, Panel, RefreshButton, useLoad } from "../components/Page"

/** The signing passwords and other keys of the three Android apps. The .jks files are in the repository (keystores/). */

const FIELDS = [
  { key: "storePassword", label: "Keystore (store) password", secret: true },
  { key: "keyAlias", label: "Key alias" },
  { key: "keyPassword", label: "Key password", secret: true },
  { key: "mapsApiKey", label: "Android Maps API key", secret: true },
  { key: "sha1", label: "SHA-1 fingerprint" },
  { key: "sha256", label: "SHA-256 fingerprint" },
  { key: "googleServicesJson", label: "google-services.json", area: true, file: ".json" },
  { key: "notes", label: "Notes", area: true },
]
const LABELS = Object.fromEntries(FIELDS.map((f) => [f.key, f.label]))

const INPUT = "w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-900 outline-none focus:border-neutral-900"
const ICON_BUTTON = "inline-flex shrink-0 items-center justify-center rounded-lg border border-neutral-300 bg-white p-2 text-neutral-700 hover:bg-neutral-100 disabled:opacity-40"

const copy = async (text, what) => {
  try {
    await navigator.clipboard.writeText(text)
    toast.success(`${what} copied`)
  } catch {
    toast.error("Could not copy")
  }
}

/** The lines the release build reads from ~/.gradle/gradle.properties. */
const gradleLines = (app, fields) => [
  `${app.prefix}_UPLOAD_STORE_FILE=<path to this repository>/keystores/${app.keystore}`,
  `${app.prefix}_UPLOAD_STORE_PASSWORD=${fields.storePassword}`,
  `${app.prefix}_UPLOAD_KEY_ALIAS=${fields.keyAlias}`,
  `${app.prefix}_UPLOAD_KEY_PASSWORD=${fields.keyPassword}`,
].join("\n")

const draftOf = (app) => ({ fields: { ...app.fields }, custom: app.custom.map((c) => ({ ...c })) })

function SecretInput({ value, onChange, secret, label, ...rest }) {
  const [shown, setShown] = useState(false)
  return (
    <div className="flex items-center gap-2">
      <input
        className={INPUT} aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}
        type={secret && !shown ? "password" : "text"} autoComplete="new-password" spellCheck={false} {...rest}
      />
      {secret && (
        <button type="button" className={ICON_BUTTON} onClick={() => setShown((s) => !s)} aria-label={`${shown ? "Hide" : "Show"} ${label}`}>
          {shown ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
        </button>
      )}
      <button type="button" className={ICON_BUTTON} disabled={!value} onClick={() => copy(value, label)} aria-label={`Copy ${label}`}>
        <Copy className="h-4 w-4" />
      </button>
    </div>
  )
}

function AppForm({ app, canSave, onSaved }) {
  const [draft, setDraft] = useState(() => draftOf(app))
  const [saving, setSaving] = useState(false)
  const [history, setHistory] = useState(null)
  const savingRef = useRef(false) // guards a double click before the button re-renders as disabled

  useEffect(() => { setDraft(draftOf(app)) }, [app])

  const dirty = JSON.stringify(draft) !== JSON.stringify(draftOf(app))
  const setField = (key, value) => setDraft((d) => ({ ...d, fields: { ...d.fields, [key]: value } }))
  const setCustom = (index, patch) => setDraft((d) => ({ ...d, custom: d.custom.map((c, i) => (i === index ? { ...c, ...patch } : c)) }))

  const readFile = async (key, file) => {
    if (!file) return
    if (file.size > 50000) return toast.error("That file is too large")
    setField(key, await file.text())
  }

  const save = async () => {
    if (savingRef.current) return
    const custom = draft.custom.filter((c) => c.label.trim() || c.value.trim())
    if (custom.some((c) => !c.label.trim() || (!c.value.trim() && !app.unreadable.includes(c.label)))) return toast.error("Every extra key needs a name and a value")
    const fields = Object.fromEntries(Object.entries(draft.fields).filter(([k, v]) => v !== app.fields[k]))
    savingRef.current = true
    setSaving(true)
    try {
      const result = await developerAPI.saveAppKeys(app.id, { fields, custom: custom.filter((c) => c.value.trim()) })
      onSaved(result.app)
      setHistory(null)
      toast.success(result.changed.length ? "Saved" : "Nothing changed")
    } catch (err) {
      toast.error(errText(err, "Could not save"))
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  const showHistory = async () => {
    if (history) return setHistory(null)
    try {
      setHistory((await developerAPI.appKeyHistory(app.id)).history)
    } catch (err) {
      toast.error(errText(err, "Could not load old values"))
    }
  }

  return (
    <Panel className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-neutral-500">
        <span>Package <b className="text-neutral-800">{app.packageName}</b> · Keystore file <b className="text-neutral-800">keystores/{app.keystore}</b></span>
        {app.updatedAt && <span>Last saved {new Date(app.updatedAt).toLocaleString()}</span>}
      </div>

      {app.unreadable.length > 0 && (
        <p className="flex items-center gap-2 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          Saved but unreadable with this server's ENCRYPTION_KEY: {app.unreadable.map((k) => LABELS[k] || k).join(", ")}
        </p>
      )}

      <div className="grid gap-3 md:grid-cols-2">
        {FIELDS.map((f) => (
          <div key={f.key} className={f.area ? "md:col-span-2" : ""}>
            <div className="mb-1 flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-neutral-700">{f.label}</span>
              {f.area && (
                <span className="flex items-center gap-3 text-xs text-neutral-600">
                  {f.file && (
                    <label className="inline-flex cursor-pointer items-center gap-1 hover:text-neutral-900">
                      <Upload className="h-3.5 w-3.5" /> Choose file
                      <input type="file" accept={f.file} className="hidden" onChange={(e) => { readFile(f.key, e.target.files?.[0]); e.target.value = "" }} />
                    </label>
                  )}
                  <button type="button" disabled={!draft.fields[f.key]} onClick={() => copy(draft.fields[f.key], f.label)} className="inline-flex items-center gap-1 hover:text-neutral-900 disabled:opacity-40">
                    <Copy className="h-3.5 w-3.5" /> Copy
                  </button>
                </span>
              )}
            </div>
            {f.area
              ? <textarea className={`${INPUT} min-h-24 font-mono text-xs`} aria-label={f.label} spellCheck={false} value={draft.fields[f.key]} onChange={(e) => setField(f.key, e.target.value)} />
              : <SecretInput label={f.label} secret={f.secret} value={draft.fields[f.key]} onChange={(v) => setField(f.key, v)} />}
          </div>
        ))}
      </div>

      <div className="space-y-2">
        <span className="block text-xs font-medium text-neutral-700">Extra keys and passwords</span>
        {draft.custom.map((c, i) => (
          <div key={i} className="grid gap-2 md:grid-cols-[1fr_2fr_auto]">
            <input className={INPUT} aria-label="Name" placeholder="Name" value={c.label} onChange={(e) => setCustom(i, { label: e.target.value })} />
            <SecretInput label={c.label || "Value"} secret placeholder="Value" value={c.value} onChange={(v) => setCustom(i, { value: v })} />
            <button type="button" className={ICON_BUTTON} aria-label="Remove" onClick={() => setDraft((d) => ({ ...d, custom: d.custom.filter((_, n) => n !== i) }))}>
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
        ))}
        <button type="button" onClick={() => setDraft((d) => ({ ...d, custom: [...d.custom, { label: "", value: "" }] }))} className="inline-flex items-center gap-1 text-sm text-neutral-700 hover:text-neutral-900">
          <Plus className="h-4 w-4" /> Add key
        </button>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-neutral-200 pt-3">
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => copy(gradleLines(app, draft.fields), "gradle.properties lines")} className="inline-flex items-center gap-2 rounded-lg border border-neutral-300 bg-white px-3 py-1.5 text-sm text-neutral-800 hover:bg-neutral-100">
            <Copy className="h-4 w-4" /> Copy gradle.properties lines
          </button>
          <button type="button" onClick={showHistory} disabled={!app.historyCount} className="inline-flex items-center gap-2 rounded-lg border border-neutral-300 bg-white px-3 py-1.5 text-sm text-neutral-800 hover:bg-neutral-100 disabled:opacity-40">
            <History className="h-4 w-4" /> {history ? "Hide old values" : `Old values (${app.historyCount})`}
          </button>
        </div>
        <div className="flex items-center gap-3">
          {dirty && <span className="text-xs text-neutral-500">Unsaved changes</span>}
          <button type="button" onClick={save} disabled={!canSave || !dirty || saving} className="inline-flex items-center gap-2 rounded-lg bg-neutral-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50">
            {saving && <Loader2 className="h-4 w-4 animate-spin" />}
            Save
          </button>
        </div>
      </div>

      {history && (
        <div className="space-y-2">
          {history.map((h, i) => (
            <div key={i} className="grid items-center gap-2 md:grid-cols-[1fr_2fr]">
              <span className="text-xs text-neutral-600">{LABELS[h.label] || h.label} · {new Date(h.at).toLocaleString()} · {h.by}</span>
              {h.value === null
                ? <span className="text-xs text-red-600">Unreadable with this server's ENCRYPTION_KEY</span>
                : <SecretInput label={LABELS[h.label] || h.label} secret value={h.value} onChange={() => {}} readOnly />}
            </div>
          ))}
        </div>
      )}
    </Panel>
  )
}

export default function AppKeys() {
  const state = useLoad(developerAPI.appKeys, "Could not load app keys")
  const { data, setData, loading, reload } = state
  const [tab, setTab] = useState("user")

  return (
    <>
      <PageHeader
        icon={Smartphone} title="Mobile App Keys"
        description="Signing passwords and keys of the three Android apps, stored encrypted in the database. A replaced or removed value is kept under Old values. The .jks files stay in the repository's keystores folder."
        action={<RefreshButton loading={loading} onClick={reload} />}
      />
      <LoadState {...state}>
        {() => (
          <>
            {!data.canSave && (
              <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">ENCRYPTION_KEY is not set in the server .env, so nothing can be saved.</p>
            )}
            <div className="flex flex-wrap gap-2">
              {data.apps.map((a) => (
                <button key={a.id} type="button" onClick={() => setTab(a.id)} className={`rounded-lg border px-4 py-2 text-sm font-medium ${tab === a.id ? "border-neutral-900 bg-neutral-900 text-white" : "border-neutral-300 bg-white text-neutral-700 hover:bg-neutral-100"}`}>
                  {a.name}
                </button>
              ))}
            </div>
            {/* every form stays mounted, so switching tabs keeps what has been typed */}
            {data.apps.map((a) => (
              <div key={a.id} hidden={tab !== a.id}>
                <AppForm app={a} canSave={data.canSave} onSaved={(next) => setData((d) => ({ ...d, apps: d.apps.map((x) => (x.id === next.id ? next : x)) }))} />
              </div>
            ))}
          </>
        )}
      </LoadState>
    </>
  )
}
