import { useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import { AlertTriangle, Flag, Loader2 } from "lucide-react"
import { Switch } from "@food/components/ui/switch"
import { setFeatureFlagsLocal } from "@/config/featureFlags"
import { developerAPI, errText } from "../api"
import { LoadState, PageHeader, Panel, RefreshButton, useLoad } from "../components/Page"

/**
 * Switches a whole module on or off for this deployment. Off, the module is gone everywhere: its API answers 404,
 * and the admin panel, the website and the three apps hide it. Nothing is deleted; on again, everything is back.
 */

const MODULES = [
  { key: "food", label: "Food", hint: "Restaurants, food orders, dining. Master settings, customers and admin sign-in stay." },
  { key: "taxi", label: "Taxi (Rides)", hint: "Bike taxi, parcel, outstation, rental, drivers." },
  { key: "qc", label: "Quick Commerce (Dailyneeds)", hint: "Grocery and medical stores, their products and orders." },
  { key: "services", label: "Home Services", hint: "Service providers (workers) and their bookings." },
]

export default function FeatureFlags() {
  const state = useLoad(developerAPI.getFeatureFlags, "Could not load feature flags")
  const { data, setData, loading, reload } = state
  const [values, setValues] = useState(null)
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false) // guards a double click before the button re-renders as disabled

  const saved = data?.flags
  useEffect(() => { if (saved) setValues(saved) }, [saved])

  const changed = values && saved ? MODULES.filter((m) => values[m.key] !== saved[m.key]).map((m) => m.key) : []
  const allOff = values ? MODULES.every((m) => values[m.key] === false) : false

  const save = async () => {
    if (savingRef.current || !changed.length) return
    savingRef.current = true
    setSaving(true)
    try {
      const next = await developerAPI.updateFeatureFlags(Object.fromEntries(changed.map((k) => [k, values[k] === true])))
      setData(next)
      setFeatureFlagsLocal(next.flags) // the rest of the site in this browser follows at once
      toast.success("Feature flags saved")
    } catch (err) {
      toast.error(errText(err, "Could not save feature flags"))
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  return (
    <>
      <PageHeader
        icon={Flag} title="Feature Flags"
        description="Which modules this platform offers. A module switched off disappears from the admin panel, the website and all three apps, and its API stops answering. No data is deleted. Apps pick up a change the next time they open or come to the front."
        action={<RefreshButton loading={loading || saving} onClick={reload} />}
      />
      <LoadState {...state}>
        {() => (
          <Panel className="space-y-3">
            {MODULES.map((m) => (
              <label key={m.key} className="flex cursor-pointer items-center justify-between gap-4 rounded-xl border border-neutral-200 px-4 py-3">
                <span>
                  <span className="block text-sm font-medium text-neutral-900">{m.label}</span>
                  <span className="block text-xs text-neutral-500">{m.hint}</span>
                </span>
                <Switch
                  checked={values?.[m.key] === true}
                  disabled={saving || loading}
                  onCheckedChange={(on) => setValues((v) => ({ ...v, [m.key]: on }))}
                  aria-label={m.label}
                />
              </label>
            ))}

            {allOff && (
              <p className="flex items-center gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                Every module is off: the apps will show "service not available" and the admin panel keeps only Master.
              </p>
            )}

            <div className="flex items-center justify-end gap-3 pt-1">
              {changed.length > 0 && <span className="text-xs text-neutral-500">{changed.length} unsaved change{changed.length > 1 ? "s" : ""}</span>}
              <button
                type="button"
                onClick={save}
                disabled={saving || loading || changed.length === 0}
                className="inline-flex items-center gap-2 rounded-lg bg-neutral-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
              >
                {saving && <Loader2 className="h-4 w-4 animate-spin" />}
                Save
              </button>
            </div>
          </Panel>
        )}
      </LoadState>
    </>
  )
}
