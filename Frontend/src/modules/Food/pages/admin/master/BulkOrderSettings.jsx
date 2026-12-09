import { useState, useEffect, useCallback, useMemo } from "react"
import { platformSettingsAPI } from "@food/api"
import { toast } from "sonner"
import { Loader2, Boxes, Search, Trash2, Pencil, Store, MapPin, Info } from "lucide-react"
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@food/components/ui/dialog"

/**
 * Bulk orders: when an order counts as bulk and how it is handled.
 *
 *   Global default  ->  Module (Quick Commerce)  ->  one zone  ->  one store          (the most specific one wins)
 *
 * Off until switched on. An order is bulk when its subtotal reaches the amount, or ONE item (same size) reaches the quantity.
 * Everything is copied onto the order when it is PLACED, so a save here reaches new orders only.
 * Server side: core/orders/bulkSetting.js (setting key orders.bulk).
 */
const KEY = "orders.bulk"

const MODULES = [{ key: "quickCommerce", label: "Quick Commerce" }]
const MODULE_LABEL = { food: "Food", quickCommerce: "Quick Commerce" }

const when = (d) => (d ? new Date(d).toLocaleString("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }) : "")
const rupees = (n) => `₹${Number(n).toLocaleString("en-IN")}`

const summary = (v, vehicleLabel = {}) => {
  if (!v) return ""
  if (!v.enabled) return "Bulk orders off"
  const triggers = [v.minAmount != null ? `subtotal ${rupees(v.minAmount)}+` : null, v.minQuantity != null ? `${v.minQuantity}+ of one item` : null].filter(Boolean).join(" or ")
  const parts = [
    `Bulk when ${triggers}`,
    v.requiresApproval === false ? "no store approval" : `store approves within ${v.approvalTimeoutMin ?? 10} min`,
    `up to ${v.maxDiscountPercent ?? 15}% bulk discount`,
    v.allowedVehicleTypes?.length ? `vehicles: ${v.allowedVehicleTypes.map((t) => vehicleLabel[t] || t).join(", ")}` : "any rider",
  ]
  return parts.join(" · ")
}

function Switch({ checked, onChange, label, hint, disabled }) {
  return (
    <div className="flex items-center justify-between rounded-lg bg-neutral-50 px-3 py-2">
      <div>
        <p className="text-sm font-medium text-neutral-800">{label}</p>
        {hint && <p className="text-xs text-neutral-500">{hint}</p>}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={`relative h-6 w-11 shrink-0 rounded-full transition ${checked ? "bg-neutral-900" : "bg-neutral-300"} disabled:opacity-60`}
      >
        <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${checked ? "left-[22px]" : "left-0.5"}`} />
      </button>
    </div>
  )
}

function NumberField({ id, label, hint, value, onChange, prefix, suffix, disabled, placeholder }) {
  return (
    <div>
      <label htmlFor={id} className="text-sm font-medium text-neutral-800">{label}</label>
      {hint && <span className="block text-xs text-neutral-500">{hint}</span>}
      <div className="mt-1 flex items-center gap-2">
        {prefix && <span className="text-sm text-neutral-500">{prefix}</span>}
        <input
          id={id}
          type="number"
          inputMode="decimal"
          min="0"
          value={value}
          placeholder={placeholder}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
          className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm disabled:bg-neutral-50"
        />
        {suffix && <span className="text-sm text-neutral-500">{suffix}</span>}
      </div>
    </div>
  )
}

const blank = (v) => (v === null || v === undefined ? "" : String(v))
const num = (s) => (String(s).trim() === "" ? null : Number(s))

/** The editor for one level. Calls `onSave(value)`; the server checks it again and says what is wrong. */
function LevelEditor({ initial, vehicleTypes, busy, onSave, onCancel }) {
  const [enabled, setEnabled] = useState(Boolean(initial?.enabled))
  const [minAmount, setMinAmount] = useState(blank(initial?.minAmount))
  const [minQuantity, setMinQuantity] = useState(blank(initial?.minQuantity))
  const [requiresApproval, setRequiresApproval] = useState(initial?.requiresApproval !== false)
  const [timeout, setTimeoutMin] = useState(blank(initial?.approvalTimeoutMin ?? 10))
  const [maxDiscount, setMaxDiscount] = useState(blank(initial?.maxDiscountPercent ?? 15))
  const [vehicles, setVehicles] = useState(initial?.allowedVehicleTypes || [])
  const noTrigger = enabled && num(minAmount) === null && num(minQuantity) === null
  const toggleVehicle = (k) => setVehicles((v) => (v.includes(k) ? v.filter((x) => x !== k) : [...v, k]))

  return (
    <div className="space-y-4">
      <Switch checked={enabled} onChange={setEnabled} disabled={busy} label="Bulk orders" hint="Off: every order is an ordinary order and bulk prices are not applied." />
      <div className={`space-y-4 ${enabled ? "" : "pointer-events-none opacity-50"}`}>
        <div className="grid gap-3 sm:grid-cols-2">
          <NumberField id="bulk-min-amount" label="Order is bulk from" hint="Subtotal at or above this. Empty = amount does not count." prefix="₹" value={minAmount} onChange={setMinAmount} disabled={busy} placeholder="e.g. 3000" />
          <NumberField id="bulk-min-qty" label="Or when one item reaches" hint="Same item and size. 20 different items of one each is not bulk." suffix="units" value={minQuantity} onChange={setMinQuantity} disabled={busy} placeholder="e.g. 20" />
        </div>
        {noTrigger && <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">Set an amount or a quantity, or no order will ever count as bulk.</p>}
        <Switch checked={requiresApproval} onChange={setRequiresApproval} disabled={busy} label="Store must approve a bulk order" hint="The order waits for the store. Off: the store answers it like any order, on the usual wait." />
        <div className="grid gap-3 sm:grid-cols-2">
          <NumberField id="bulk-timeout" label="Time to approve" hint="After this the order is cancelled and refunded." suffix="minutes" value={timeout} onChange={setTimeoutMin} disabled={busy || !requiresApproval} />
          <NumberField id="bulk-max-discount" label="Deepest bulk discount a seller may set" hint="Percent off the normal price." suffix="%" value={maxDiscount} onChange={setMaxDiscount} disabled={busy} />
        </div>
        <fieldset>
          <legend className="text-sm font-medium text-neutral-800">Vehicles that may carry a bulk order</legend>
          <span className="block text-xs text-neutral-500">None ticked = any rider. Otherwise only riders on these vehicles are offered it.</span>
          <div className="mt-2 flex flex-wrap gap-2">
            {(vehicleTypes || []).map((t) => {
              const on = vehicles.includes(t.key)
              return (
                <label key={t.key} className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-1.5 text-sm ${on ? "border-neutral-900 bg-neutral-50 font-medium" : "border-neutral-200 bg-white"}`}>
                  <input type="checkbox" checked={on} disabled={busy} onChange={() => toggleVehicle(t.key)} className="accent-neutral-900" />
                  {t.label}
                </label>
              )
            })}
          </div>
        </fieldset>
      </div>
      <div className="flex justify-end gap-2">
        {onCancel && (
          <button type="button" onClick={onCancel} disabled={busy} className="rounded-lg border border-neutral-300 px-4 py-2 text-sm font-medium text-neutral-700 hover:bg-neutral-50">Cancel</button>
        )}
        <button
          type="button"
          disabled={busy || noTrigger}
          onClick={() => onSave({
            enabled,
            minAmount: num(minAmount),
            minQuantity: num(minQuantity),
            requiresApproval,
            approvalTimeoutMin: num(timeout) ?? 10,
            maxDiscountPercent: num(maxDiscount) ?? 15,
            allowedVehicleTypes: vehicles,
          })}
          className="inline-flex items-center gap-1 rounded-lg bg-neutral-900 px-4 py-2 text-sm font-semibold text-white hover:bg-neutral-800 disabled:bg-neutral-300"
        >
          {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          Save
        </button>
      </div>
    </div>
  )
}

function Meta({ row }) {
  if (!row) return null
  return (
    <p className="text-xs text-neutral-500">
      Last updated {when(row.updatedAt)}
      {row.updatedByName ? ` by ${row.updatedByName}` : ""}
    </p>
  )
}

const STAT_LABELS = [
  ["total", "Bulk orders"],
  ["waiting", "Waiting for the store"],
  ["accepted", "Approved"],
  ["rejected", "Rejected"],
  ["timeout", "Timed out"],
  ["noRider", "No rider found"],
]

export default function BulkOrderSettings() {
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const [data, setData] = useState(null)
  const [busy, setBusy] = useState(false)
  const [editing, setEditing] = useState(null) // { level, scopeId, label, initial }
  const [confirmAsk, setConfirmAsk] = useState(null) // { level, scopeId, value, label }
  const [zones, setZones] = useState([])
  const [zonePick, setZonePick] = useState("")
  const [find, setFind] = useState({ text: "", results: [], loading: false })

  const load = useCallback(async () => {
    setError("")
    try {
      const res = await platformSettingsAPI.bulkOrders()
      setData(res?.data?.data || null)
    } catch (err) {
      setError(err?.response?.data?.message || "Could not load the bulk order settings.")
    } finally {
      setLoading(false)
    }
  }, [])
  useEffect(() => { load() }, [load])

  useEffect(() => {
    let live = true
    platformSettingsAPI.zones("quickCommerce").then((res) => {
      const d = res?.data?.data
      if (live) setZones(Array.isArray(d) ? d : d?.zones || [])
    }).catch(() => {})
    return () => { live = false }
  }, [])

  const rows = data?.rows || []
  const vehicleTypes = data?.vehicleTypes || []
  const vehicleLabel = useMemo(() => Object.fromEntries(vehicleTypes.map((t) => [t.key, t.label])), [vehicleTypes])
  const zoneName = useMemo(() => Object.fromEntries(zones.map((z) => [String(z.id || z._id), z.name])), [zones])
  const globalRow = useMemo(() => rows.find((r) => r.level === "global"), [rows])
  const moduleRow = (m) => rows.find((r) => r.level === "vertical" && r.scopeId === m)
  const zoneRows = useMemo(() => rows.filter((r) => r.level === "zone"), [rows])
  const partnerRows = useMemo(() => rows.filter((r) => r.level === "partner"), [rows])
  const stats = data?.activity || {}

  const doSave = async () => {
    if (!confirmAsk) return
    setBusy(true)
    try {
      await platformSettingsAPI.set(KEY, { level: confirmAsk.level, scopeId: confirmAsk.scopeId, value: confirmAsk.value })
      await platformSettingsAPI.invalidateCache().catch(() => {})
      toast.success(confirmAsk.value === null ? "Override removed. New orders use the next level." : "Saved. New orders will use these rules.")
      setConfirmAsk(null)
      setEditing(null)
      await load()
    } catch (err) {
      setConfirmAsk(null)
      toast.error(err?.response?.data?.message || "Could not save")
    } finally {
      setBusy(false)
    }
  }
  const askSave = (level, scopeId, label, value) => setConfirmAsk({ level, scopeId, label, value })

  // Looking up a store for a new override (waits a moment after typing).
  useEffect(() => {
    const text = find.text.trim()
    if (text.length < 2) {
      setFind((f) => ({ ...f, results: [], loading: false }))
      return undefined
    }
    setFind((f) => ({ ...f, loading: true }))
    const t = setTimeout(async () => {
      try {
        const res = await platformSettingsAPI.searchPartners("quickCommerce", text)
        const d = res?.data?.data || {}
        const list = d.restaurants || d.sellers || d.data || d.items || []
        setFind((f) => ({ ...f, results: list.slice(0, 8), loading: false }))
      } catch {
        setFind((f) => ({ ...f, results: [], loading: false }))
      }
    }, 350)
    return () => clearTimeout(t)
  }, [find.text])

  if (loading) {
    return <div className="flex h-64 items-center justify-center text-neutral-500"><Loader2 className="h-5 w-5 animate-spin" /></div>
  }

  const editor = (level, scopeId, label, initial) => (
    <div className="mt-3 border-t border-neutral-100 pt-3">
      <LevelEditor initial={initial} vehicleTypes={vehicleTypes} busy={busy} onCancel={() => setEditing(null)} onSave={(v) => askSave(level, scopeId, label, v)} />
    </div>
  )
  const isEditing = (level, scopeId) => editing?.level === level && (editing.scopeId || "") === (scopeId || "")

  return (
    <div className="mx-auto max-w-4xl space-y-5 p-4 sm:p-6">
      <header>
        <h1 className="flex items-center gap-2 text-xl font-bold text-neutral-900"><Boxes className="h-5 w-5" /> Bulk orders</h1>
        <p className="mt-1 text-sm text-neutral-600">
          Decide when a big order counts as bulk and how it is handled: whether the store must approve it, how deep a seller's bulk discount may go, and which vehicles carry it.
          Bulk orders are off until you switch them on. Today they work for Quick Commerce; Food does not use these rules yet.
        </p>
      </header>

      {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}

      <section className="rounded-xl border border-neutral-200 bg-white px-5 py-4">
        <h2 className="font-semibold text-neutral-900">Last 7 days</h2>
        <dl className="mt-2 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          {STAT_LABELS.map(([k, label]) => (
            <div key={k} className={`rounded-lg px-3 py-2 ${k === "noRider" && stats[k] > 0 ? "bg-red-50" : "bg-neutral-50"}`}>
              <dt className="text-xs text-neutral-500">{label}</dt>
              <dd className={`text-lg font-semibold ${k === "noRider" && stats[k] > 0 ? "text-red-700" : "text-neutral-900"}`}>{stats[k] ?? 0}</dd>
            </div>
          ))}
        </dl>
        {stats.noRider > 0 && <p className="mt-2 text-xs text-red-700">Some bulk orders have no rider on an allowed vehicle nearby. Bring one online, or widen the vehicle list.</p>}
      </section>

      <section className="rounded-xl border border-neutral-200 bg-white px-5 py-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="font-semibold text-neutral-900">Global default</h2>
            <p className="text-sm text-neutral-600">{globalRow ? summary(globalRow.value, vehicleLabel) : "Not set: bulk orders are off."}</p>
            <Meta row={globalRow} />
          </div>
          {!isEditing("global", "") && (
            <button type="button" onClick={() => setEditing({ level: "global", initial: globalRow?.value })} className="inline-flex items-center gap-1 rounded-lg border border-neutral-300 px-3 py-1.5 text-sm font-medium text-neutral-800 hover:bg-neutral-50">
              <Pencil className="h-3.5 w-3.5" /> {globalRow ? "Change" : "Set up"}
            </button>
          )}
        </div>
        {isEditing("global", "") && editor("global", undefined, "Global default", editing.initial)}
      </section>

      <section className="rounded-xl border border-neutral-200 bg-white px-5 py-4">
        <h2 className="font-semibold text-neutral-900">Module-wise</h2>
        <ul className="mt-2 divide-y divide-neutral-100">
          {MODULES.map((m) => {
            const row = moduleRow(m.key)
            return (
              <li key={m.key} className="py-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <p className="text-sm font-medium text-neutral-900">{m.label}</p>
                    <p className="text-sm text-neutral-600">{row ? summary(row.value, vehicleLabel) : "Uses the global default."}</p>
                    <Meta row={row} />
                  </div>
                  <div className="flex gap-2">
                    {!isEditing("vertical", m.key) && (
                      <button type="button" onClick={() => setEditing({ level: "vertical", scopeId: m.key, initial: row?.value || globalRow?.value })} className="inline-flex items-center gap-1 rounded-lg border border-neutral-300 px-3 py-1.5 text-sm font-medium hover:bg-neutral-50">
                        <Pencil className="h-3.5 w-3.5" /> {row ? "Change" : "Set for this module"}
                      </button>
                    )}
                    {row && <button type="button" onClick={() => askSave("vertical", m.key, m.label, null)} className="rounded-lg px-3 py-1.5 text-sm font-medium text-red-600 hover:bg-red-50">Remove</button>}
                  </div>
                </div>
                {isEditing("vertical", m.key) && editor("vertical", m.key, m.label, editing.initial)}
              </li>
            )
          })}
        </ul>
      </section>

      <section className="rounded-xl border border-neutral-200 bg-white px-5 py-4">
        <h2 className="flex items-center gap-2 font-semibold text-neutral-900"><MapPin className="h-4 w-4 text-neutral-500" /> Zone overrides</h2>
        <p className="text-sm text-neutral-600">Switch bulk off in a zone where no big vehicle runs, or give a zone its own rules.</p>
        {zoneRows.length === 0 ? (
          <p className="mt-2 text-sm text-neutral-500">No zone has its own rules.</p>
        ) : (
          <ul className="mt-2 divide-y divide-neutral-100 rounded-lg border border-neutral-100">
            {zoneRows.map((r) => (
              <li key={r.scopeId} className="px-3 py-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-sm font-medium text-neutral-900">{zoneName[r.scopeId] || `Zone ${r.scopeId.slice(-6)}`}</p>
                    <p className="text-xs text-neutral-600">{summary(r.value, vehicleLabel)}</p>
                    <Meta row={r} />
                  </div>
                  <div className="flex gap-2">
                    <button type="button" onClick={() => setEditing({ level: "zone", scopeId: r.scopeId, label: zoneName[r.scopeId], initial: r.value })} className="rounded-lg border border-neutral-300 px-2.5 py-1 text-xs font-medium hover:bg-neutral-50">Change</button>
                    <button type="button" onClick={() => askSave("zone", r.scopeId, zoneName[r.scopeId] || "this zone", null)} className="rounded-lg px-2.5 py-1 text-xs font-medium text-red-600 hover:bg-red-50"><Trash2 className="inline h-3 w-3" /> Remove</button>
                  </div>
                </div>
                {isEditing("zone", r.scopeId) && editor("zone", r.scopeId, zoneName[r.scopeId] || "this zone", editing.initial)}
              </li>
            ))}
          </ul>
        )}
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <label htmlFor="bulk-zone-pick" className="sr-only">Zone</label>
          <select id="bulk-zone-pick" value={zonePick} onChange={(e) => setZonePick(e.target.value)} className="rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm">
            <option value="">Add a zone...</option>
            {zones.filter((z) => !zoneRows.some((r) => r.scopeId === String(z.id || z._id))).map((z) => <option key={z.id || z._id} value={String(z.id || z._id)}>{z.name}</option>)}
          </select>
          <button
            type="button"
            disabled={!zonePick}
            onClick={() => { setEditing({ level: "zone", scopeId: zonePick, label: zoneName[zonePick], initial: moduleRow("quickCommerce")?.value || globalRow?.value }); setZonePick("") }}
            className="rounded-lg border border-neutral-300 px-3 py-2 text-sm font-medium hover:bg-neutral-50 disabled:opacity-50"
          >
            Set rules
          </button>
        </div>
        {editing?.level === "zone" && !zoneRows.some((r) => r.scopeId === editing.scopeId) && (
          <div className="mt-3 rounded-lg border border-neutral-200 p-3">
            <p className="mb-2 text-sm font-medium">{zoneName[editing.scopeId] || "New zone"}</p>
            <LevelEditor initial={editing.initial} vehicleTypes={vehicleTypes} busy={busy} onCancel={() => setEditing(null)} onSave={(v) => askSave("zone", editing.scopeId, zoneName[editing.scopeId] || "this zone", v)} />
          </div>
        )}
      </section>

      <section className="rounded-xl border border-neutral-200 bg-white px-5 py-4">
        <h2 className="flex items-center gap-2 font-semibold text-neutral-900"><Store className="h-4 w-4 text-neutral-500" /> Store overrides</h2>
        {partnerRows.length === 0 ? (
          <p className="mt-2 text-sm text-neutral-500">No store has its own rules.</p>
        ) : (
          <ul className="mt-2 divide-y divide-neutral-100 rounded-lg border border-neutral-100">
            {partnerRows.map((r) => (
              <li key={r.scopeId} className="px-3 py-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-sm font-medium text-neutral-900">{r.restaurantName || `Store ${r.scopeId.slice(-6)}`} {r.module && <span className="text-xs font-normal text-neutral-500">· {MODULE_LABEL[r.module] || r.module}</span>}</p>
                    <p className="text-xs text-neutral-600">{summary(r.value, vehicleLabel)}</p>
                    <Meta row={r} />
                  </div>
                  <div className="flex gap-2">
                    <button type="button" onClick={() => setEditing({ level: "partner", scopeId: r.scopeId, label: r.restaurantName, initial: r.value })} className="rounded-lg border border-neutral-300 px-2.5 py-1 text-xs font-medium hover:bg-neutral-50">Change</button>
                    <button type="button" onClick={() => askSave("partner", r.scopeId, r.restaurantName || "this store", null)} className="rounded-lg px-2.5 py-1 text-xs font-medium text-red-600 hover:bg-red-50">Remove</button>
                  </div>
                </div>
                {isEditing("partner", r.scopeId) && editor("partner", r.scopeId, r.restaurantName || "this store", editing.initial)}
              </li>
            ))}
          </ul>
        )}
        <div className="relative mt-3 max-w-sm">
          <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-neutral-400" />
          <input
            type="search"
            aria-label="Find a store"
            value={find.text}
            onChange={(e) => setFind((f) => ({ ...f, text: e.target.value }))}
            placeholder="Find a store to give its own rules"
            className="w-full rounded-lg border border-neutral-300 bg-white py-2 pl-9 pr-3 text-sm"
          />
        </div>
        {find.loading && <p className="mt-2 text-xs text-neutral-500">Searching...</p>}
        {find.results.length > 0 && (
          <ul className="mt-2 max-w-sm divide-y divide-neutral-100 rounded-lg border border-neutral-200">
            {find.results.map((s) => (
              <li key={s._id || s.id}>
                <button
                  type="button"
                  onClick={() => {
                    setEditing({ level: "partner", scopeId: String(s._id || s.id), label: s.restaurantName || s.name, initial: moduleRow("quickCommerce")?.value || globalRow?.value })
                    setFind({ text: "", results: [], loading: false })
                  }}
                  className="w-full px-3 py-2 text-left text-sm hover:bg-neutral-50"
                >
                  {s.restaurantName || s.name}
                </button>
              </li>
            ))}
          </ul>
        )}
        {editing?.level === "partner" && !partnerRows.some((r) => r.scopeId === editing.scopeId) && (
          <div className="mt-3 rounded-lg border border-neutral-200 p-3">
            <p className="mb-2 text-sm font-medium">{editing.label || "New store"}</p>
            <LevelEditor initial={editing.initial} vehicleTypes={vehicleTypes} busy={busy} onCancel={() => setEditing(null)} onSave={(v) => askSave("partner", editing.scopeId, editing.label || "this store", v)} />
          </div>
        )}
      </section>

      <p className="flex items-start gap-2 text-xs text-neutral-500"><Info className="mt-0.5 h-3.5 w-3.5 shrink-0" /> Sellers set their own bulk prices on each product size, within the discount limit above. A coupon cannot be used on a bulk order.</p>

      <Dialog open={Boolean(confirmAsk)} onOpenChange={(o) => !o && !busy && setConfirmAsk(null)}>
        <DialogContent aria-describedby={undefined} className="max-w-md bg-white p-0">
          <DialogHeader className="px-6 pt-6 pb-2">
            <DialogTitle>{confirmAsk?.value === null ? "Remove this setting?" : "Save bulk order rules?"}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 px-6 pb-4 text-sm text-neutral-700">
            <p>
              <b>{confirmAsk?.label}</b>
              {confirmAsk?.value ? `: ${summary(confirmAsk.value, vehicleLabel)}` : confirmAsk?.value === null ? ": the setting is removed and the next level is used." : ""}
            </p>
            <p className="rounded-lg bg-amber-50 px-3 py-2 text-amber-900">This applies to <b>new orders only</b>. Orders already placed keep the rules they were placed under.</p>
          </div>
          <DialogFooter className="px-6 pb-6">
            <button type="button" disabled={busy} onClick={() => setConfirmAsk(null)} className="rounded-lg border border-neutral-300 px-4 py-2 text-sm font-medium text-neutral-700 hover:bg-neutral-50">Cancel</button>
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
