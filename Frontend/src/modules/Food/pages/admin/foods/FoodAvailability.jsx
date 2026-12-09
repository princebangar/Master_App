import { useCallback, useEffect, useRef, useState } from "react"
import { Search, Loader2, ChevronLeft, ChevronRight, UtensilsCrossed, Info } from "lucide-react"
import { adminAPI } from "@food/api"
import { toast } from "sonner"

/**
 * Availability of every dish in one place. A dish that is switched off cannot be ordered (the customer app shows it as "not available"),
 * whoever switched it: the restaurant from its app, or the admin here. Food dishes are not counted per size, so there is no stock number.
 * Everything is read from, and saved to, the server; a switch that fails goes back.
 */
const PAGE_SIZE = 50
const TABS = [
  { id: "all", label: "All dishes" },
  { id: "on", label: "Available" },
  { id: "off", label: "Switched off" },
]

const errText = (err, fallback) => err?.response?.data?.message || err?.message || fallback

function Toggle({ checked, busy, onChange, label }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={busy}
      onClick={onChange}
      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 disabled:opacity-60 ${checked ? "bg-emerald-500" : "bg-slate-300"}`}
    >
      <span className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${checked ? "translate-x-5" : "translate-x-0.5"}`} />
    </button>
  )
}

export default function FoodAvailability() {
  const [tab, setTab] = useState("all")
  const [search, setSearch] = useState("")
  const [query, setQuery] = useState("") // what is actually searched (after a short pause in typing)
  const [restaurantId, setRestaurantId] = useState("")
  const [restaurants, setRestaurants] = useState([])
  const [page, setPage] = useState(1)
  const [rows, setRows] = useState([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const [busy, setBusy] = useState({}) // dish id -> a save is running
  const seq = useRef(0)

  useEffect(() => {
    const t = setTimeout(() => { setQuery(search.trim()); setPage(1) }, 350)
    return () => clearTimeout(t)
  }, [search])

  useEffect(() => {
    let live = true
    adminAPI.getApprovedRestaurants({ page: 1, limit: 1000 })
      .then((res) => {
        const body = res?.data?.data
        const list = Array.isArray(body?.restaurants) ? body.restaurants : Array.isArray(body) ? body : []
        if (live) setRestaurants(list.map((r) => ({ id: String(r._id || r.id), name: r.restaurantName || r.name || "Restaurant" })).sort((a, b) => a.name.localeCompare(b.name)))
      })
      .catch(() => {}) // the filter is optional: the list still works without it
    return () => { live = false }
  }, [])

  const load = useCallback(async () => {
    const mine = ++seq.current
    setLoading(true)
    setError("")
    try {
      const params = { page, limit: PAGE_SIZE }
      if (query) params.search = query
      if (restaurantId) params.restaurantId = restaurantId
      if (tab === "on") params.isAvailable = true
      if (tab === "off") params.isAvailable = false
      const res = await adminAPI.getFoods(params)
      if (mine !== seq.current) return // a newer request is on its way
      const data = res?.data?.data || {}
      setRows(Array.isArray(data.foods) ? data.foods : [])
      setTotal(Number(data.total) || 0)
    } catch (err) {
      if (mine !== seq.current) return
      setError(errText(err, "Could not load the dishes."))
    } finally {
      if (mine === seq.current) setLoading(false)
    }
  }, [page, query, restaurantId, tab])

  useEffect(() => { load() }, [load])

  const toggle = async (dish) => {
    const id = String(dish.id || dish._id)
    if (busy[id]) return
    const next = dish.isAvailable === false // off -> on, on -> off
    setBusy((b) => ({ ...b, [id]: true }))
    const apply = (value) => setRows((list) => list.map((d) => (String(d.id || d._id) === id ? { ...d, isAvailable: value } : d)))
    apply(next)
    try {
      await adminAPI.updateFood(id, { isAvailable: next })
      toast.success(`${dish.name} is ${next ? "available" : "switched off"}`)
      // On a filtered tab the dish no longer belongs here: refresh so the list and the count stay true.
      if (tab !== "all") load()
    } catch (err) {
      apply(!next)
      toast.error(errText(err, "Could not change the dish. Try again."))
    } finally {
      setBusy((b) => { const { [id]: _done, ...rest } = b; return rest })
    }
  }

  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE))

  return (
    <div className="p-4 lg:p-6">
      <div className="max-w-7xl mx-auto">
        <div className="mb-5">
          <h1 className="text-2xl font-bold text-slate-900">Dish Availability</h1>
          <p className="text-sm text-slate-500 mt-1">Switch a dish off to stop customers ordering it, and on again when it is back. Changes apply at once.</p>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 shadow-sm">
          <div className="p-4 flex flex-col lg:flex-row lg:items-center gap-3 border-b border-slate-100">
            <div className="flex rounded-lg bg-slate-100 p-1 shrink-0" role="tablist">
              {TABS.map((t) => (
                <button
                  key={t.id}
                  role="tab"
                  aria-selected={tab === t.id}
                  onClick={() => { setTab(t.id); setPage(1) }}
                  className={`px-3 py-1.5 text-sm font-medium rounded-md transition-colors ${tab === t.id ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-700"}`}
                >
                  {t.label}
                </button>
              ))}
            </div>
            <div className="relative flex-1 min-w-0">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search a dish"
                aria-label="Search a dish"
                className="w-full pl-9 pr-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
              />
            </div>
            <select
              value={restaurantId}
              onChange={(e) => { setRestaurantId(e.target.value); setPage(1) }}
              aria-label="Restaurant"
              className="py-2 px-3 text-sm border border-slate-200 rounded-lg bg-white lg:w-64 focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
            >
              <option value="">All restaurants</option>
              {restaurants.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
          </div>

          {error ? (
            <div className="p-10 text-center">
              <p className="text-sm text-red-600 mb-3">{error}</p>
              <button onClick={load} className="px-4 py-2 text-sm font-medium rounded-lg bg-slate-900 text-white">Try again</button>
            </div>
          ) : loading && rows.length === 0 ? (
            <div className="p-12 flex justify-center"><Loader2 className="w-6 h-6 animate-spin text-slate-400" /></div>
          ) : rows.length === 0 ? (
            <div className="p-12 text-center text-sm text-slate-500">
              <UtensilsCrossed className="w-8 h-8 mx-auto mb-2 text-slate-300" />
              {tab === "off" && !query && !restaurantId ? "No dish is switched off." : "No dish matches."}
            </div>
          ) : (
            <div className={`overflow-x-auto ${loading ? "opacity-60" : ""}`}>
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs uppercase tracking-wide text-slate-500 border-b border-slate-100">
                    <th className="px-4 py-3 font-semibold">Dish</th>
                    <th className="px-4 py-3 font-semibold">Restaurant</th>
                    <th className="px-4 py-3 font-semibold hidden md:table-cell">Category</th>
                    <th className="px-4 py-3 font-semibold text-right">Price</th>
                    <th className="px-4 py-3 font-semibold text-center">Available</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((d) => {
                    const id = String(d.id || d._id)
                    const on = d.isAvailable !== false
                    const live = String(d.approvalStatus || "approved").toLowerCase() === "approved" && d.isActive !== false
                    return (
                      <tr key={id} className="border-b border-slate-50 last:border-0 hover:bg-slate-50/60">
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2">
                            <span className={`w-3 h-3 rounded-sm border-2 shrink-0 ${d.foodType === "Veg" ? "border-emerald-600" : "border-red-600"}`} title={d.foodType} />
                            <span className="font-medium text-slate-900">{d.name}</span>
                          </div>
                          {!live && (
                            <p className="mt-1 flex items-center gap-1 text-xs text-amber-600">
                              <Info className="w-3 h-3" /> Not live on the menu yet ({String(d.approvalStatus || "inactive").toLowerCase()})
                            </p>
                          )}
                        </td>
                        <td className="px-4 py-3 text-slate-600">{d.restaurantName || "—"}</td>
                        <td className="px-4 py-3 text-slate-600 hidden md:table-cell">{d.categoryName || "—"}</td>
                        <td className="px-4 py-3 text-right text-slate-700">{typeof d.price === "number" ? `₹${d.price}` : "—"}</td>
                        <td className="px-4 py-3">
                          <div className="flex items-center justify-center gap-2">
                            <Toggle checked={on} busy={!!busy[id]} onChange={() => toggle(d)} label={`${d.name} is ${on ? "available" : "switched off"}`} />
                            <span className={`text-xs w-16 ${on ? "text-emerald-600" : "text-slate-400"}`}>{on ? "Available" : "Off"}</span>
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}

          {!error && total > 0 && (
            <div className="p-3 flex items-center justify-between text-sm text-slate-500 border-t border-slate-100">
              <span>{total} {total === 1 ? "dish" : "dishes"}</span>
              <div className="flex items-center gap-2">
                <button onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={page <= 1 || loading} aria-label="Previous page" className="p-1.5 rounded-md border border-slate-200 disabled:opacity-40"><ChevronLeft className="w-4 h-4" /></button>
                <span>Page {page} of {pages}</span>
                <button onClick={() => setPage((p) => Math.min(pages, p + 1))} disabled={page >= pages || loading} aria-label="Next page" className="p-1.5 rounded-md border border-slate-200 disabled:opacity-40"><ChevronRight className="w-4 h-4" /></button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
