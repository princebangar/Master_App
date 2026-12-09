import { useState, useEffect, useCallback, useMemo } from "react"
import { platformSettingsAPI } from "@food/api"
import { toast } from "sonner"
import { Loader2, KeyRound, QrCode, Camera, MousePointerClick, ShieldCheck, Search, Trash2, Pencil, X, Store, Info } from "lucide-react"
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@food/components/ui/dialog"

/**
 * Pickup verification: how a delivery partner proves they collected the right order at the restaurant or store.
 *
 *   Global default  ->  Module (Food / Quick Commerce)  ->  one restaurant / store          (the most specific one wins)
 *
 * Nothing set anywhere = the built-in default, OTP verification. The method is copied onto each
 * order when it is PLACED, so every save here asks for a confirmation that it reaches new orders only.
 * Server side: core/orders/pickupVerification.js (setting key orders.pickupVerification).
 */
const KEY = "orders.pickupVerification"

const METHODS = [
  { key: "otp", title: "OTP verification", tag: "Secure", Icon: KeyRound, text: "Restaurant staff shares a 4-digit OTP with the rider. The rider enters it to confirm pickup." },
  { key: "qr", title: "QR code verification", tag: "Secure", Icon: QrCode, text: "The rider scans the order's QR code shown in the Restaurant Partner app." },
  { key: "image", title: "Image upload verification", tag: "Proof", Icon: Camera, text: "The rider takes a photo of the collected order as pickup proof." },
  { key: "direct", title: "Direct confirmation", tag: "Fastest", Icon: MousePointerClick, text: "The rider taps \"Confirm pickup\" once the restaurant or store has marked the order Ready. No OTP, QR or image (it is still recorded)." },
]
const LABEL = Object.fromEntries(METHODS.map((m) => [m.key, m.title]))
const MODULES = [
  { key: "food", label: "Food" },
  { key: "quickCommerce", label: "Quick Commerce" },
]
const MODULE_LABEL = { food: "Food", quickCommerce: "Quick Commerce" }

const when = (d) => (d ? new Date(d).toLocaleString("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }) : "")
const summary = (v) => (v ? `${v.enabled === false ? "Verification off (direct confirm)" : LABEL[v.method] || v.method}${v.bulkMethod ? ` · bulk orders: ${LABEL[v.bulkMethod]}` : ""}` : "")

function Meta({ row }) {
  if (!row) return null
  return (
    <p className="text-xs text-neutral-500">
      Last updated {when(row.updatedAt)}
      {row.updatedByName || row.updatedBy ? ` by ${row.updatedByName || "an admin"}` : ""}
    </p>
  )
}

function MethodPicker({ value, onChange, disabled }) {
  return (
    <div role="radiogroup" aria-label="Pickup verification method" className="grid gap-2 sm:grid-cols-2">
      {METHODS.map(({ key, title, tag, Icon, text }) => {
        const on = value === key
        return (
          <button
            key={key}
            type="button"
            role="radio"
            aria-checked={on}
            disabled={disabled}
            onClick={() => onChange(key)}
            className={`flex items-start gap-3 rounded-xl border p-3 text-left transition ${on ? "border-neutral-900 bg-neutral-50 ring-1 ring-neutral-900" : "border-neutral-200 bg-white hover:border-neutral-400"} disabled:opacity-60`}
          >
            <span className={`mt-0.5 rounded-lg p-2 ${on ? "bg-neutral-900 text-white" : "bg-neutral-100 text-neutral-700"}`}>
              <Icon className="h-4 w-4" />
            </span>
            <span className="min-w-0">
              <span className="flex items-center gap-2 text-sm font-semibold text-neutral-900">
                {title}
                <span className="rounded-full bg-neutral-100 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-neutral-600">{tag}</span>
              </span>
              <span className="mt-0.5 block text-xs text-neutral-500">{text}</span>
            </span>
          </button>
        )
      })}
    </div>
  )
}

/** The editor for one level: on/off, the method, and the bulk-order method. Calls `onSave(value)`. */
function LevelEditor({ initial, busy, onSave, onCancel, saveLabel = "Save" }) {
  const [enabled, setEnabled] = useState(initial?.enabled !== false)
  const [method, setMethod] = useState(initial?.method || "otp")
  const [bulk, setBulk] = useState(initial?.bulkMethod || "")
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between rounded-lg bg-neutral-50 px-3 py-2">
        <div>
          <p className="text-sm font-medium text-neutral-800">Enable pickup verification</p>
          <p className="text-xs text-neutral-500">Off: the rider only taps confirm, after the order is marked Ready (still recorded).</p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          onClick={() => setEnabled((v) => !v)}
          className={`relative h-6 w-11 rounded-full transition ${enabled ? "bg-neutral-900" : "bg-neutral-300"}`}
        >
          <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${enabled ? "left-[22px]" : "left-0.5"}`} />
        </button>
      </div>
      <div className={enabled ? "" : "pointer-events-none opacity-50"}>
        <MethodPicker value={method} onChange={setMethod} disabled={busy} />
      </div>
      <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
        <label htmlFor="bulk-method" className="text-sm text-neutral-700">
          Bulk orders
          <span className="block text-xs text-neutral-500">Used once bulk orders are available. Empty = same as above.</span>
        </label>
        <select
          id="bulk-method"
          value={bulk}
          disabled={busy || !enabled}
          onChange={(e) => setBulk(e.target.value)}
          className="rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm"
        >
          <option value="">Same as above</option>
          {METHODS.map((m) => (
            <option key={m.key} value={m.key}>
              {m.title}
            </option>
          ))}
        </select>
      </div>
      <div className="flex justify-end gap-2">
        {onCancel && (
          <button type="button" onClick={onCancel} disabled={busy} className="rounded-lg border border-neutral-300 px-4 py-2 text-sm font-medium text-neutral-700 hover:bg-neutral-50">
            Cancel
          </button>
        )}
        <button
          type="button"
          disabled={busy || !method}
          onClick={() => onSave({ enabled, method, bulkMethod: bulk || null })}
          className="inline-flex items-center gap-1 rounded-lg bg-neutral-900 px-4 py-2 text-sm font-semibold text-white hover:bg-neutral-800 disabled:bg-neutral-300"
        >
          {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          {saveLabel}
        </button>
      </div>
    </div>
  )
}

export default function PickupVerificationSettings() {
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const [data, setData] = useState(null)
  const [busy, setBusy] = useState(false)
  const [editing, setEditing] = useState(null) // { level, scopeId, label, initial }
  const [confirmAsk, setConfirmAsk] = useState(null) // { level, scopeId, value, label }
  const [find, setFind] = useState({ module: "food", text: "", results: [], loading: false })

  const load = useCallback(async () => {
    setError("")
    try {
      const res = await platformSettingsAPI.pickupVerification()
      setData(res?.data?.data || null)
    } catch (err) {
      setError(err?.response?.data?.message || "Could not load the pickup verification settings.")
    } finally {
      setLoading(false)
    }
  }, [])
  useEffect(() => {
    load()
  }, [load])

  const rows = data?.rows || []
  const globalRow = useMemo(() => rows.find((r) => r.level === "global"), [rows])
  const moduleRow = (m) => rows.find((r) => r.level === "vertical" && r.scopeId === m)
  const partnerRows = useMemo(() => rows.filter((r) => r.level === "partner"), [rows])

  const doSave = async () => {
    if (!confirmAsk) return
    setBusy(true)
    try {
      await platformSettingsAPI.set(KEY, { level: confirmAsk.level, scopeId: confirmAsk.scopeId, value: confirmAsk.value })
      await platformSettingsAPI.invalidateCache().catch(() => {})
      toast.success(confirmAsk.value === null ? "Override removed. New orders use the next level." : "Saved. New orders will use this method.")
      setConfirmAsk(null)
      setEditing(null)
      await load()
    } catch (err) {
      toast.error(err?.response?.data?.message || "Could not save")
    } finally {
      setBusy(false)
    }
  }

  // Looking up a restaurant / store for a new override (waits a moment after typing).
  useEffect(() => {
    const text = find.text.trim()
    if (text.length < 2) {
      setFind((f) => ({ ...f, results: [], loading: false }))
      return undefined
    }
    setFind((f) => ({ ...f, loading: true }))
    const t = setTimeout(async () => {
      try {
        const res = await platformSettingsAPI.searchPartners(find.module, text)
        const d = res?.data?.data || {}
        const list = d.restaurants || d.sellers || d.data || d.items || []
        setFind((f) => ({ ...f, results: list.slice(0, 8), loading: false }))
      } catch {
        setFind((f) => ({ ...f, results: [], loading: false }))
      }
    }, 350)
    return () => clearTimeout(t)
  }, [find.text, find.module])

  const askSave = (level, scopeId, label, value) => setConfirmAsk({ level, scopeId, label, value })

  if (loading) {
    return (
      <div className="flex items-center gap-2 py-10 text-neutral-500">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading pickup verification
      </div>
    )
  }
  if (error) {
    return (
      <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">
        {error}{" "}
        <button type="button" onClick={() => { setLoading(true); load() }} className="font-semibold underline">
          Try again
        </button>
      </div>
    )
  }

  const verifiedTotal = (data?.activity || []).filter((a) => a.result === "verified").reduce((n, a) => n + a.count, 0)
  const failedTotal = (data?.activity || []).filter((a) => a.result !== "verified").reduce((n, a) => n + a.count, 0)

  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <div>
        <h1 className="flex items-center gap-2 text-xl font-bold text-neutral-900">
          <ShieldCheck className="h-5 w-5" /> Pickup Verification
        </h1>
        <p className="mt-1 text-sm text-neutral-500">Choose how delivery partners confirm they collected the right order from the restaurant or store.</p>
      </div>

      <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
        <Info className="mt-0.5 h-4 w-4 shrink-0" />
        <p>The method is fixed when an order is placed. A change you save here applies to <b>new orders only</b>; orders already placed, including ones being delivered right now, keep their current method.</p>
      </div>

      <section className="rounded-xl border border-neutral-200 bg-white">
        <div className="flex flex-wrap items-start justify-between gap-2 border-b border-neutral-100 px-5 py-4">
          <div>
            <h2 className="font-semibold text-neutral-900">Global default</h2>
            <p className="text-sm text-neutral-500">Used by every module that has no setting of its own.</p>
          </div>
          <div className="text-right">
            <p className="text-sm font-medium text-neutral-800">{globalRow ? summary(globalRow.value) : "OTP verification (built-in default)"}</p>
            <Meta row={globalRow} />
          </div>
        </div>
        <div className="px-5 py-4">
          {editing?.level === "global" ? (
            <LevelEditor initial={editing.initial} busy={busy} onCancel={() => setEditing(null)} onSave={(v) => askSave("global", "*", "Global default", v)} />
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" onClick={() => setEditing({ level: "global", initial: globalRow?.value })} className="inline-flex items-center gap-1 rounded-lg border border-neutral-300 px-3 py-1.5 text-sm font-medium text-neutral-800 hover:bg-neutral-50">
                <Pencil className="h-3.5 w-3.5" /> {globalRow ? "Change" : "Set a default"}
              </button>
              {globalRow && (
                <button type="button" onClick={() => askSave("global", "*", "Global default", null)} className="inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-sm font-medium text-red-600 hover:bg-red-50">
                  <Trash2 className="h-3.5 w-3.5" /> Clear
                </button>
              )}
              {!globalRow && <span className="text-xs text-neutral-500">Until you set one, every new order uses OTP verification.</span>}
            </div>
          )}
        </div>
      </section>

      <section className="rounded-xl border border-neutral-200 bg-white">
        <div className="border-b border-neutral-100 px-5 py-4">
          <h2 className="font-semibold text-neutral-900">Module-wise</h2>
          <p className="text-sm text-neutral-500">A module can use a different method from the global default. Taxi has no restaurant pickup, so it is not listed.</p>
        </div>
        <div className="divide-y divide-neutral-100">
          {MODULES.map((m) => {
            const row = moduleRow(m.key)
            const open = editing?.level === "vertical" && editing.scopeId === m.key
            return (
              <div key={m.key} className="px-5 py-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-sm font-semibold text-neutral-900">{m.label}</p>
                    <p className="text-sm text-neutral-600">{row ? summary(row.value) : `Uses ${globalRow ? "the global default" : "the built-in default (OTP)"}`}</p>
                    <Meta row={row} />
                  </div>
                  {!open && (
                    <div className="flex gap-2">
                      <button type="button" onClick={() => setEditing({ level: "vertical", scopeId: m.key, initial: row?.value || globalRow?.value })} className="inline-flex items-center gap-1 rounded-lg border border-neutral-300 px-3 py-1.5 text-sm font-medium hover:bg-neutral-50">
                        <Pencil className="h-3.5 w-3.5" /> {row ? "Change" : "Set for " + m.label}
                      </button>
                      {row && (
                        <button type="button" onClick={() => askSave("vertical", m.key, m.label, null)} className="inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-sm font-medium text-red-600 hover:bg-red-50">
                          <Trash2 className="h-3.5 w-3.5" /> Remove
                        </button>
                      )}
                    </div>
                  )}
                </div>
                {open && (
                  <div className="mt-3">
                    <LevelEditor initial={editing.initial} busy={busy} onCancel={() => setEditing(null)} onSave={(v) => askSave("vertical", m.key, m.label, v)} />
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </section>

      <section className="rounded-xl border border-neutral-200 bg-white">
        <div className="border-b border-neutral-100 px-5 py-4">
          <h2 className="font-semibold text-neutral-900">Restaurant / store overrides</h2>
          <p className="text-sm text-neutral-500">A single restaurant or store can use its own method. This beats the module and the global default.</p>
        </div>
        <div className="space-y-4 px-5 py-4">
          {partnerRows.length === 0 ? (
            <p className="text-sm text-neutral-500">No overrides yet.</p>
          ) : (
            <ul className="divide-y divide-neutral-100 rounded-lg border border-neutral-200">
              {partnerRows.map((r) => (
                <li key={r.scopeId} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
                  <div className="min-w-0">
                    <p className="flex items-center gap-1.5 text-sm font-medium text-neutral-900">
                      <Store className="h-3.5 w-3.5 text-neutral-400" /> {r.restaurantName || `Restaurant ${r.scopeId.slice(-6)}`}
                      {r.module && <span className="rounded-full bg-neutral-100 px-2 py-0.5 text-[10px] text-neutral-600">{MODULE_LABEL[r.module] || r.module}</span>}
                    </p>
                    <p className="text-sm text-neutral-600">{summary(r.value)}</p>
                    <Meta row={r} />
                  </div>
                  <div className="flex gap-1">
                    <button type="button" onClick={() => setEditing({ level: "partner", scopeId: r.scopeId, label: r.restaurantName, initial: r.value })} className="rounded-lg border border-neutral-300 px-2.5 py-1 text-xs font-medium hover:bg-neutral-50">Change</button>
                    <button type="button" onClick={() => askSave("partner", r.scopeId, r.restaurantName || "this restaurant", null)} className="rounded-lg px-2.5 py-1 text-xs font-medium text-red-600 hover:bg-red-50">Remove</button>
                  </div>
                </li>
              ))}
            </ul>
          )}

          {editing?.level === "partner" && (
            <div className="rounded-lg border border-neutral-200 p-3">
              <div className="mb-3 flex items-center justify-between">
                <p className="text-sm font-semibold text-neutral-900">{editing.label || "Restaurant"}</p>
                <button type="button" aria-label="Close" onClick={() => setEditing(null)}><X className="h-4 w-4 text-neutral-500" /></button>
              </div>
              <LevelEditor initial={editing.initial} busy={busy} onCancel={() => setEditing(null)} onSave={(v) => askSave("partner", editing.scopeId, editing.label || "this restaurant", v)} />
            </div>
          )}

          <div className="rounded-lg bg-neutral-50 p-3">
            <p className="mb-2 text-sm font-medium text-neutral-800">Add an override</p>
            <div className="flex flex-col gap-2 sm:flex-row">
              <select value={find.module} onChange={(e) => setFind({ module: e.target.value, text: "", results: [], loading: false })} className="rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm">
                {MODULES.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}
              </select>
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-neutral-400" />
                <input
                  value={find.text}
                  onChange={(e) => setFind((f) => ({ ...f, text: e.target.value }))}
                  placeholder={find.module === "food" ? "Search a restaurant by name" : "Search a store by name"}
                  className="w-full rounded-lg border border-neutral-300 bg-white py-2 pl-9 pr-3 text-sm"
                />
              </div>
            </div>
            {find.loading && <p className="mt-2 text-xs text-neutral-500">Searching…</p>}
            {!find.loading && find.text.trim().length >= 2 && find.results.length === 0 && <p className="mt-2 text-xs text-neutral-500">Nothing found.</p>}
            {find.results.length > 0 && (
              <ul className="mt-2 divide-y divide-neutral-200 rounded-lg border border-neutral-200 bg-white">
                {find.results.map((r) => (
                  <li key={r._id || r.id}>
                    <button
                      type="button"
                      onClick={() => {
                        setEditing({ level: "partner", scopeId: String(r._id || r.id), label: r.restaurantName || r.name, initial: moduleRow(find.module)?.value || globalRow?.value })
                        setFind((f) => ({ ...f, text: "", results: [] }))
                      }}
                      className="flex w-full items-center justify-between px-3 py-2 text-left text-sm hover:bg-neutral-50"
                    >
                      <span>{r.restaurantName || r.name}</span>
                      <span className="text-xs text-neutral-500">{[r.area, r.city].filter(Boolean).join(", ")}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </section>

      <section className="rounded-xl border border-neutral-200 bg-white px-5 py-4">
        <h2 className="font-semibold text-neutral-900">Last 7 days</h2>
        {verifiedTotal + failedTotal === 0 ? (
          <p className="mt-1 text-sm text-neutral-500">No pickups were verified with a method yet.</p>
        ) : (
          <>
            <p className="mt-1 text-sm text-neutral-600"><b>{verifiedTotal}</b> verified · <b>{failedTotal}</b> refused (wrong code, expired, missing photo...)</p>
            <ul className="mt-2 grid gap-1 text-sm text-neutral-600 sm:grid-cols-2">
              {(data?.methods || []).map((m) => {
                const v = (data.activity || []).filter((a) => a.method === m.key && a.result === "verified").reduce((n, a) => n + a.count, 0)
                const f = (data.activity || []).filter((a) => a.method === m.key && a.result !== "verified").reduce((n, a) => n + a.count, 0)
                return v + f === 0 ? null : <li key={m.key}>{m.label}: {v} verified, {f} refused</li>
              })}
            </ul>
          </>
        )}
      </section>

      <Dialog open={Boolean(confirmAsk)} onOpenChange={(o) => !o && !busy && setConfirmAsk(null)}>
        <DialogContent aria-describedby={undefined} className="max-w-md bg-white p-0">
          <DialogHeader className="px-6 pt-6 pb-2">
            <DialogTitle>{confirmAsk?.value === null ? "Remove this setting?" : "Save pickup verification?"}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 px-6 pb-4 text-sm text-neutral-700">
            <p>
              <b>{confirmAsk?.label}</b>
              {confirmAsk?.value ? `: ${summary(confirmAsk.value)}` : confirmAsk?.value === null ? ": the setting is removed and the next level is used." : ""}
            </p>
            <p className="rounded-lg bg-amber-50 px-3 py-2 text-amber-900">This applies to <b>new orders only</b>. Orders already placed, and deliveries in progress, keep the method they were created with.</p>
          </div>
          <DialogFooter className="px-6 pb-6">
            <button type="button" disabled={busy} onClick={() => setConfirmAsk(null)} className="rounded-lg border border-neutral-300 px-4 py-2 text-sm font-medium text-neutral-700 hover:bg-neutral-50">
              Cancel
            </button>
            <button type="button" disabled={busy} onClick={doSave} className="inline-flex items-center gap-1 rounded-lg bg-neutral-900 px-4 py-2 text-sm font-semibold text-white hover:bg-neutral-800 disabled:opacity-60">
              {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {confirmAsk?.value === null ? "Remove" : "Save for new orders"}
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
