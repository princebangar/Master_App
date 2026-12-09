import { useEffect, useState } from "react"
import { Download, RefreshCw, FileSpreadsheet, Loader2 } from "lucide-react"
import { toast } from "sonner"
import { adminAPI } from "@food/api"
import { saveBlob } from "@food/utils/saveBlob"

const STATUSES = [
  { value: "", label: "All statuses" },
  { value: "approved", label: "Approved" },
  { value: "pending", label: "Pending" },
  { value: "rejected", label: "Rejected" },
]

export default function RestaurantsBulkExport() {
  const [status, setStatus] = useState("")
  const [zoneId, setZoneId] = useState("")
  const [search, setSearch] = useState("")
  const [zones, setZones] = useState([])
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let cancelled = false
    adminAPI
      .getZones({ limit: 1000 })
      .then((res) => {
        const list = res?.data?.data?.zones || res?.data?.data?.items || []
        if (!cancelled && Array.isArray(list)) setZones(list)
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [])

  const handleExport = async () => {
    setBusy(true)
    try {
      const res = await adminAPI.exportRestaurants({
        status: status || undefined,
        zoneId: zoneId || undefined,
        search: search.trim() || undefined,
      })
      saveBlob(res.data, "restaurants.csv")
      if (res.headers?.["x-export-truncated"] === "true") {
        toast.warning("Only the newest 5,000 restaurants were exported. Narrow the filters to get the rest.")
      } else {
        toast.success("Restaurants exported")
      }
    } catch (err) {
      toast.error(err?.response?.status === 403 ? "You do not have access to export restaurants" : "Could not export restaurants")
    } finally {
      setBusy(false)
    }
  }

  const handleReset = () => {
    setStatus("")
    setZoneId("")
    setSearch("")
  }

  return (
    <div className="p-4 lg:p-6 bg-slate-50 min-h-screen">
      <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-6 mb-6">
        <div className="flex items-center gap-3">
          <div className="p-2 bg-emerald-50 rounded-lg">
            <Download className="w-5 h-5 text-emerald-600" />
          </div>
          <div>
            <h1 className="text-2xl font-bold text-slate-900">Export Restaurants</h1>
            <p className="text-sm text-slate-500 mt-1">Export restaurant data in bulk using filters</p>
          </div>
        </div>
      </div>

      <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-6 mb-6">
        <div className="flex items-center gap-3 mb-4">
          <div className="w-10 h-10 rounded-full bg-emerald-500 text-white flex items-center justify-center font-bold text-lg">1</div>
          <h2 className="text-xl font-bold text-slate-900">Choose what to export</h2>
        </div>
        <div className="ml-14 grid grid-cols-1 gap-4 md:grid-cols-3">
          <label className="text-sm font-semibold text-slate-700">
            Status
            <select value={status} onChange={(e) => setStatus(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-normal">
              {STATUSES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
            </select>
          </label>
          <label className="text-sm font-semibold text-slate-700">
            Zone
            <select value={zoneId} onChange={(e) => setZoneId(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-normal">
              <option value="">All zones</option>
              {zones.map((z) => <option key={z._id || z.id} value={z._id || z.id}>{z.name || z.zoneName}</option>)}
            </select>
          </label>
          <label className="text-sm font-semibold text-slate-700">
            Search
            <input value={search} onChange={(e) => setSearch(e.target.value)} maxLength={80} placeholder="Name, owner, phone, city" className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-normal" />
          </label>
        </div>
        <div className="ml-14 mt-4 p-4 bg-slate-50 rounded-lg border border-slate-200">
          <div className="flex items-center gap-2 text-sm text-slate-600">
            <FileSpreadsheet className="w-4 h-4 text-emerald-600" />
            <span>Downloads a CSV (opens in Excel). Up to 5,000 restaurants. Bank details and passwords are never included.</span>
          </div>
        </div>
      </div>

      <div className="flex items-center justify-end gap-3">
        <button onClick={handleReset} disabled={busy} className="px-6 py-2.5 text-sm font-medium rounded-lg bg-slate-600 text-white hover:bg-slate-700 transition-all flex items-center gap-2 disabled:opacity-50">
          <RefreshCw className="w-4 h-4" />
          Reset
        </button>
        <button onClick={handleExport} disabled={busy} className="px-6 py-2.5 text-sm font-medium rounded-lg bg-blue-500 text-white hover:bg-blue-600 transition-all flex items-center gap-2 shadow-md disabled:opacity-50">
          {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
          Export
        </button>
      </div>
    </div>
  )
}
