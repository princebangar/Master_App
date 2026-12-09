import { useCallback, useEffect, useState } from "react"
import { toast } from "sonner"
import apiClient from "@/services/api/axios"
import { confirmDialog } from "@/core/components/confirm/confirmDialog"
import { useFeatureFlags, moduleOn } from "@/config/featureFlags"

/**
 * The services one driver works on: Food, Quick Commerce, Rides, Parcel. Shows each with its approval status and lets the admin
 * add one (approved straight away, the driver's profile is copied) or remove one. Used on the Food rider page and the Taxi driver page.
 *
 *   kind="rider"  id = the Food rider's id      -> /food/admin/delivery/:id/services
 *   kind="taxi"   id = the taxi driver's id     -> /taxi/admin/drivers/:id/services
 *
 * Rides and Parcel need a vehicle type and a city when the driver is not on the taxi side yet: the ride engine matches drivers on them.
 */
const ROWS = [
  ["food", "Food delivery"],
  ["qc", "Quick Commerce"],
  ["rides", "Rides (taxi)"],
  ["parcel", "Parcel"],
  ["outstation", "Outstation (trips to other cities)"],
]
const STATUS = {
  approved: "bg-green-100 text-green-700",
  pending: "bg-blue-100 text-blue-700",
  rejected: "bg-red-100 text-red-700",
  suspended: "bg-red-100 text-red-700",
  deactivated: "bg-slate-100 text-slate-600",
}
const listOf = (res) => {
  const d = res?.data?.data
  return Array.isArray(d) ? d : d?.results || d?.vehicle_types || d?.service_locations || []
}
const errText = (e, fallback) => e?.response?.data?.message || e?.message || fallback

export default function DriverServicesPanel({ kind = "rider", id }) {
  const flags = useFeatureFlags()
  const base = kind === "taxi" ? `/taxi/admin/drivers/${id}/services` : `/food/admin/delivery/${id}/services`
  const [services, setServices] = useState(null)
  const [error, setError] = useState("")
  const [busy, setBusy] = useState("")
  const [setup, setSetup] = useState(null) // { service, vehicles, locations, vehicleTypeId, serviceLocationId }

  const load = useCallback(async () => {
    setError("")
    try {
      const res = await apiClient.get(base, { contextModule: "admin" })
      setServices(res?.data?.data?.services || {})
    } catch (e) {
      setServices(null)
      setError(errText(e, "Could not load this driver's services"))
    }
  }, [base])

  useEffect(() => { setSetup(null); load() }, [load])

  const openSetup = async (service) => {
    try {
      const [v, l] = await Promise.all([
        apiClient.get("/taxi/admin/types/vehicle-types", { contextModule: "admin" }),
        apiClient.get("/taxi/admin/service-locations", { contextModule: "admin" }),
      ])
      const vehicles = listOf(v).filter((x) => x.active !== false)
      const locations = listOf(l).filter((x) => x.active !== false)
      setSetup({ service, vehicles, locations, vehicleTypeId: vehicles[0]?.id || vehicles[0]?._id || "", serviceLocationId: locations[0]?.id || locations[0]?._id || "" })
    } catch (e) {
      toast.error(errText(e, "Could not load vehicle types and cities"))
    }
  }

  // Add (or approve a pending one). Rides / Parcel on a driver with no vehicle or city on the taxi side answer TAXI_SETUP_REQUIRED:
  // then the admin picks them and the same call is sent again.
  const post = async (service, extra = {}) => {
    if (busy) return
    setBusy(service)
    try {
      const res = await apiClient.post(base, { service, ...extra }, { contextModule: "admin" })
      setServices(res?.data?.data?.services || {})
      setSetup(null)
      toast.success(services?.[service] ? "Service approved" : "Service added")
    } catch (e) {
      if (e?.response?.data?.code === "TAXI_SETUP_REQUIRED") await openSetup(service)
      else toast.error(errText(e, "Could not add the service"))
    } finally {
      setBusy("")
    }
  }

  const remove = async (service, label) => {
    if (busy) return
    if (!(await confirmDialog(`Remove ${label} for this driver? Their other services stay.`))) return
    setBusy(service)
    try {
      const res = await apiClient.delete(`${base}/${service}`, { contextModule: "admin" })
      setServices(res?.data?.data?.services || {})
      toast.success("Service removed")
    } catch (e) {
      toast.error(errText(e, "Could not remove the service"))
    } finally {
      setBusy("")
    }
  }

  return (
    <div className="col-span-2">
      <label className="text-xs font-semibold text-slate-500 uppercase">Services</label>
      {error ? (
        <div className="mt-1 flex items-center gap-3 text-sm text-red-600">
          {error}
          <button type="button" onClick={load} className="px-2 py-1 rounded border border-slate-300 text-slate-700">Retry</button>
        </div>
      ) : !services ? (
        <p className="mt-1 text-sm text-slate-500">Loading...</p>
      ) : (
        <div className="mt-1 divide-y divide-slate-100 rounded-lg border border-slate-200">
          {ROWS.filter(([key]) => moduleOn(flags, key)).map(([key, label]) => {
            const s = services[key]
            return (
              <div key={key} className="flex items-center justify-between gap-3 px-3 py-2">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium text-slate-900">{label}</span>
                  {s ? (
                    <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${STATUS[s.status] || "bg-slate-100 text-slate-700"}`}>
                      {s.status.charAt(0).toUpperCase() + s.status.slice(1)}
                    </span>
                  ) : (
                    <span className="text-xs text-slate-400">Not on this service</span>
                  )}
                </div>
                {s ? (
                  <div className="flex gap-2">
                    {s.status !== "approved" ? (
                      <button type="button" disabled={Boolean(busy)} onClick={() => post(key)} className="px-3 py-1 rounded-lg bg-green-600 text-white text-sm disabled:opacity-50">
                        {busy === key ? "Please wait..." : "Approve"}
                      </button>
                    ) : null}
                    <button type="button" disabled={Boolean(busy)} onClick={() => remove(key, label)} className="px-3 py-1 rounded-lg border border-red-200 text-red-600 text-sm disabled:opacity-50">
                      {busy === key ? "Please wait..." : "Remove"}
                    </button>
                  </div>
                ) : (
                  <button type="button" disabled={Boolean(busy)} onClick={() => post(key)} className="px-3 py-1 rounded-lg bg-slate-900 text-white text-sm disabled:opacity-50">
                    {busy === key ? "Please wait..." : "Add"}
                  </button>
                )}
              </div>
            )
          })}
        </div>
      )}
      {setup ? (
        <div className="mt-2 rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2">
          <p className="text-xs text-slate-600">This driver has no vehicle or city on the taxi side yet. Choose them for {setup.service === "rides" ? "Rides" : setup.service === "outstation" ? "Outstation" : "Parcel"}. A vehicle or city the driver already has is kept as it is.</p>
          <select value={setup.vehicleTypeId} onChange={(e) => setSetup((p) => ({ ...p, vehicleTypeId: e.target.value }))} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm">
            {setup.vehicles.length === 0 ? <option value="">No vehicle types yet</option> : null}
            {setup.vehicles.map((v) => <option key={v.id || v._id} value={v.id || v._id}>{v.name}</option>)}
          </select>
          <select value={setup.serviceLocationId} onChange={(e) => setSetup((p) => ({ ...p, serviceLocationId: e.target.value }))} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm">
            {setup.locations.length === 0 ? <option value="">No cities yet</option> : null}
            {setup.locations.map((l) => <option key={l.id || l._id} value={l.id || l._id}>{l.name}</option>)}
          </select>
          <div className="flex gap-2">
            <button type="button" disabled={Boolean(busy) || !setup.vehicleTypeId || !setup.serviceLocationId} onClick={() => post(setup.service, { vehicleTypeId: setup.vehicleTypeId, serviceLocationId: setup.serviceLocationId })} className="px-3 py-1.5 rounded-lg bg-green-600 text-white text-sm font-medium disabled:opacity-50">
              {busy ? "Please wait..." : "Add service"}
            </button>
            <button type="button" disabled={Boolean(busy)} onClick={() => setSetup(null)} className="px-3 py-1.5 rounded-lg border border-slate-300 text-sm text-slate-700">Cancel</button>
          </div>
        </div>
      ) : null}
    </div>
  )
}
