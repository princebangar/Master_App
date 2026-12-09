import { useEffect, useState } from "react"
import { Link } from "react-router-dom"
import { Loader2 } from "lucide-react"
import { toast } from "sonner"
import { adminAPI } from "@food/api"

/*
 * Which brand a restaurant belongs to, and its outlet name inside that brand. Saved on its own (not with the
 * details form) because an outlet name renames the restaurant for customers ("<brand> - <outlet>"), and the
 * details form would otherwise send the old name back over it. Food only: a Quick Commerce store has no brand.
 */
export default function RestaurantBrandCard({ restaurantId, restaurant, onSaved }) {
  const [brands, setBrands] = useState([])
  const [loading, setLoading] = useState(true)
  const [brandId, setBrandId] = useState("")
  const [outletName, setOutletName] = useState("")
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    setBrandId(restaurant?.brandId ? String(restaurant.brandId?._id || restaurant.brandId) : "")
    setOutletName(restaurant?.outletName || "")
  }, [restaurant?.brandId, restaurant?.outletName])

  useEffect(() => {
    let alive = true
    adminAPI.getBrands({ limit: 200 })
      .then((res) => { if (alive) setBrands(res?.data?.data?.brands || []) })
      .catch(() => { if (alive) setBrands([]) })
      .finally(() => { if (alive) setLoading(false) })
    return () => { alive = false }
  }, [])

  const current = restaurant?.brandId ? String(restaurant.brandId?._id || restaurant.brandId) : ""
  const brand = brands.find((b) => b.id === brandId)
  const changed = brandId !== current || (brandId && outletName.trim() !== (restaurant?.outletName || ""))

  const save = async () => {
    if (saving || !changed) return
    if (brandId && brand && brand.status !== "active" && brandId !== current) return toast.error("That brand is inactive. Activate it first.")
    setSaving(true)
    try {
      const body = brandId ? { brandId, outletName: outletName.trim() } : { brandId: "" }
      const res = await adminAPI.updateRestaurant(restaurantId, body)
      const updated = res?.data?.data?.restaurant || null
      toast.success(brandId ? `Saved as an outlet of ${brand?.name || "the brand"}` : "Now a standalone restaurant")
      onSaved?.(updated)
    } catch (err) {
      toast.error(err?.response?.data?.message || "Could not save the brand")
    }
    setSaving(false)
  }

  return (
    <section className="bg-white rounded-xl border border-slate-200 p-6">
      <div className="mb-4">
        <h2 className="text-lg font-semibold text-slate-900">Brand &amp; outlet</h2>
        <p className="text-sm text-slate-500">Group this restaurant with the other outlets of the same business. Its menu, orders and wallet stay its own.</p>
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <label className="block">
          <span className="text-sm font-medium text-slate-700">Brand</span>
          <select value={brandId} onChange={(e) => setBrandId(e.target.value)} disabled={loading} className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm">
            <option value="">No brand (standalone)</option>
            {brands.map((b) => <option key={b.id} value={b.id}>{b.name}{b.status !== "active" ? " (inactive)" : ""}</option>)}
          </select>
        </label>
        <label className="block">
          <span className="text-sm font-medium text-slate-700">Outlet name</span>
          <input value={outletName} onChange={(e) => setOutletName(e.target.value)} disabled={!brandId} maxLength={100} placeholder="e.g. Vijay Nagar" className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-50" />
        </label>
      </div>
      {brandId && outletName.trim() && <p className="mt-2 text-xs text-slate-500">Customers will see it as "{brand?.name || "Brand"} - {outletName.trim()}".</p>}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
        {current ? <Link to={`/admin/food/brands/${current}`} className="text-sm text-indigo-600 hover:underline">Open the brand</Link> : <Link to="/admin/food/brands" className="text-sm text-indigo-600 hover:underline">Manage brands</Link>}
        <button onClick={save} disabled={!changed || saving} className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50">
          {saving && <Loader2 className="h-4 w-4 animate-spin" />} Save brand
        </button>
      </div>
    </section>
  )
}
