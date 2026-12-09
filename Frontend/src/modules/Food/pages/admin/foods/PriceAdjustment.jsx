import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { AlertTriangle, ArrowRight, History, Loader2, Percent, Undo2 } from "lucide-react"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@food/components/ui/dialog"
import { Button } from "@food/components/ui/button"
import { adminAPI } from "@food/api"
import { toast } from "sonner"

/**
 * Raise or cut the prices of many dishes at once.
 *
 * Every run really changes what customers are charged (price, base price and every size, together), so it is always previewed
 * first and applied with a one-time key: a double click or a retry is the same run, never two. A run can be reverted, newest first.
 */
const MIN = -50
const MAX = 100
const QUICK = [-20, -10, -5, 5, 10, 20]
const money = (n) => `₹${Number(n).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`
const signed = (n) => `${Number(n) > 0 ? "+" : ""}${Number(n)}%`
const when = (d) => new Date(d).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })
const apiMessage = (error, fallback) => error?.response?.data?.message || error?.response?.data?.error || fallback
const newKey = () => (globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`)

export default function PriceAdjustment() {
  const [percent, setPercent] = useState("")
  const [restaurantId, setRestaurantId] = useState("")
  const [zoneId, setZoneId] = useState("")
  const [categoryId, setCategoryId] = useState("")
  const [restaurants, setRestaurants] = useState([])
  const [zones, setZones] = useState([])
  const [categories, setCategories] = useState([])
  const [preview, setPreview] = useState(null)
  const [previewing, setPreviewing] = useState(false)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [applying, setApplying] = useState(false)
  const applyKey = useRef(null)
  const [history, setHistory] = useState([])
  const [standing, setStanding] = useState([])
  const [loading, setLoading] = useState(true)
  const [toRevert, setToRevert] = useState(null)
  const [reverting, setReverting] = useState(false)

  const loadHistory = useCallback(async () => {
    try {
      const [h, s] = await Promise.all([adminAPI.getPriceAdjustments({ limit: 30 }), adminAPI.getStandingPriceAdjustments()])
      setHistory(h?.data?.data?.adjustments || [])
      setStanding((s?.data?.data?.standing || []).filter((r) => Number(r.netPercent) !== 0))
    } catch (error) {
      toast.error(apiMessage(error, "Failed to load the adjustment history"))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { loadHistory() }, [loadHistory])
  useEffect(() => {
    adminAPI.getRestaurants({ limit: 1000 }).then((res) => setRestaurants((res?.data?.data?.restaurants || []).map((r) => ({ id: String(r._id || r.id), name: r.restaurantName || r.name || "Restaurant" })).sort((a, b) => a.name.localeCompare(b.name)))).catch(() => {})
    adminAPI.getZones({ limit: 1000 }).then((res) => { const l = res?.data?.data?.zones || []; setZones(l.map((z) => ({ id: String(z._id || z.id), name: z.name || z.zoneName || "Zone" }))) }).catch(() => {})
    adminAPI.getCategories({ limit: 1000 }).then((res) => { const l = res?.data?.data?.categories || []; setCategories(l.map((c) => ({ id: String(c._id || c.id), name: String(c.name || "").trim() })).filter((c) => c.name).sort((a, b) => a.name.localeCompare(b.name))) }).catch(() => {})
  }, [])

  const value = Number(percent)
  const valid = percent !== "" && Number.isFinite(value) && value !== 0 && value >= MIN && value <= MAX
  const scope = useMemo(() => ({ ...(restaurantId ? { restaurantId } : {}), ...(zoneId ? { zoneId } : {}), ...(categoryId ? { categoryId } : {}) }), [restaurantId, zoneId, categoryId])

  // Anything that changes the request makes an earlier preview stale: it must be looked at again before applying.
  useEffect(() => { setPreview(null) }, [percent, restaurantId, zoneId, categoryId])

  const runPreview = async () => {
    if (!valid) return toast.error(`Enter a percent between ${MIN} and ${MAX}, other than 0`)
    try {
      setPreviewing(true)
      const res = await adminAPI.previewPriceAdjustment({ percent: value, ...scope })
      setPreview(res?.data?.data || null)
    } catch (error) {
      toast.error(apiMessage(error, "Could not preview the adjustment"))
    } finally {
      setPreviewing(false)
    }
  }

  const openConfirm = () => { applyKey.current = newKey(); setConfirmOpen(true) }
  const apply = async () => {
    try {
      setApplying(true)
      const res = await adminAPI.applyPriceAdjustment({ percent: value, ...scope }, applyKey.current)
      const d = res?.data?.data
      toast.success(`${signed(value)} applied to ${d?.itemsUpdated ?? 0} dishes${d?.itemsSkipped ? ` (${d.itemsSkipped} left as they were)` : ""}`)
      setConfirmOpen(false)
      setPreview(null)
      setPercent("")
      await loadHistory()
    } catch (error) {
      toast.error(apiMessage(error, "The adjustment could not be applied"))
      await loadHistory()
    } finally {
      setApplying(false)
    }
  }

  const revert = async () => {
    try {
      setReverting(true)
      const res = await adminAPI.revertPriceAdjustment(toRevert._id || toRevert.id)
      const d = res?.data?.data
      toast.success(`Reverted: ${d?.itemsRestored ?? 0} dishes restored${d?.itemsSkipped ? `, ${d.itemsSkipped} edited since and left alone` : ""}`)
      setToRevert(null)
      await loadHistory()
    } catch (error) {
      toast.error(apiMessage(error, "Could not revert the adjustment"))
    } finally {
      setReverting(false)
    }
  }

  const selectCls = "w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm focus:border-transparent focus:outline-none focus:ring-2 focus:ring-slate-900"
  const scopeText = preview?.scope ? [preview.scope.restaurantId ? preview.scope.restaurantName : null, preview.scope.zoneName && `zone ${preview.scope.zoneName}`, preview.scope.categoryName && `category ${preview.scope.categoryName}`].filter(Boolean).join(", ") || "all restaurants" : ""

  return (
    <div className="p-6 space-y-6 max-w-5xl">
      <div className="flex items-center gap-3">
        <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-slate-100"><Percent className="h-5 w-5 text-slate-700" /></div>
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Global Price Adjustment</h1>
          <p className="text-sm text-slate-500">Raise or cut the prices of many dishes at once.</p>
        </div>
      </div>

      <div className="flex gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
        <p>This changes what customers are charged, straight away. Charged price, base price and every size move together, so a dish that is 20% off stays 20% off. Combos, dishes waiting for approval and deleted restaurants are not touched. Preview first; a run can be reverted until a newer one covers the same dishes.</p>
      </div>

      <div className="rounded-2xl border border-slate-200 bg-white p-6 space-y-5">
        <div>
          <label className="mb-1 block text-sm font-semibold text-slate-800">Change prices by (%)</label>
          <div className="flex flex-wrap items-center gap-2">
            <input type="number" step="0.5" min={MIN} max={MAX} value={percent} onChange={(e) => setPercent(e.target.value)} placeholder="e.g. 10 or -10" className="w-40 rounded-lg border border-slate-300 px-4 py-2.5 text-sm focus:border-transparent focus:outline-none focus:ring-2 focus:ring-slate-900" />
            {QUICK.map((q) => (
              <button key={q} type="button" onClick={() => setPercent(String(q))} className={`rounded-full px-3 py-1.5 text-xs font-semibold ${Number(percent) === q ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-700 hover:bg-slate-200"}`}>{signed(q)}</button>
            ))}
          </div>
          <p className="mt-1 text-xs text-slate-500">One run can move prices from {MIN}% to +{MAX}%. A dish's total change across all runs stays between −90% and +300%.</p>
        </div>

        <div className="grid gap-4 md:grid-cols-3">
          <div>
            <label className="mb-1 block text-sm font-medium text-slate-700">Restaurant</label>
            <select value={restaurantId} onChange={(e) => setRestaurantId(e.target.value)} className={selectCls}>
              <option value="">All restaurants</option>
              {restaurants.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-sm font-medium text-slate-700">Zone</label>
            <select value={zoneId} onChange={(e) => setZoneId(e.target.value)} className={selectCls}>
              <option value="">Every zone</option>
              {zones.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-sm font-medium text-slate-700">Category</label>
            <select value={categoryId} onChange={(e) => setCategoryId(e.target.value)} className={selectCls}>
              <option value="">Every category</option>
              {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>
        </div>

        <div className="flex justify-end border-t border-slate-100 pt-4">
          <Button onClick={runPreview} disabled={previewing || !valid}>{previewing ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}Preview</Button>
        </div>
      </div>

      {preview && (
        <div className="rounded-2xl border border-slate-200 bg-white p-6 space-y-4">
          <div className="flex flex-col gap-1 md:flex-row md:items-center md:justify-between">
            <h2 className="text-lg font-bold text-slate-900">{signed(preview.percent)} on {scopeText}</h2>
            <p className="text-sm text-slate-600"><span className="font-semibold text-slate-900">{preview.itemCount}</span> dishes{preview.sizeCount ? `, ${preview.sizeCount} sizes` : ""} would change</p>
          </div>
          {(preview.itemsSkipped > 0 || preview.store99?.leaving > 0 || preview.store99?.joining > 0) && (
            <ul className="space-y-1 rounded-xl bg-slate-50 p-4 text-xs text-slate-700">
              {preview.itemsOverLimit > 0 && <li>{preview.itemsOverLimit} dishes would pass the −90% / +300% total limit and are left as they are.</li>}
              {preview.itemsSkipped - (preview.itemsOverLimit || 0) > 0 && <li>{preview.itemsSkipped - (preview.itemsOverLimit || 0)} dishes have no price and are left as they are.</li>}
              {preview.store99?.leaving > 0 && <li>{preview.store99.leaving} dishes would rise above the {money(preview.store99.ceiling)} store ceiling and leave that shelf.</li>}
              {preview.store99?.joining > 0 && <li>{preview.store99.joining} dishes would drop under the {money(preview.store99.ceiling)} ceiling and become eligible for that shelf.</li>}
            </ul>
          )}
          {preview.samples?.length ? (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="text-xs uppercase tracking-wide text-slate-500"><tr><th className="py-2 pr-4 font-semibold">Dish</th><th className="py-2 pr-4 font-semibold">Restaurant</th><th className="py-2 font-semibold">Customers pay</th></tr></thead>
                <tbody className="divide-y divide-slate-100">
                  {preview.samples.map((s, i) => (
                    <tr key={`${s.name}-${i}`}>
                      <td className="py-2 pr-4 font-medium text-slate-900">{s.name}{s.sizes ? <span className="ml-2 text-xs text-slate-500">{s.sizes} sizes</span> : null}</td>
                      <td className="py-2 pr-4 text-slate-600">{s.restaurantName}</td>
                      <td className="py-2"><span className="text-slate-500">{money(s.current)}</span> <ArrowRight className="mx-1 inline h-3.5 w-3.5 text-slate-400" /> <span className="font-semibold text-slate-900">{money(s.next)}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="mt-1 text-xs text-slate-500">A few dishes as examples.</p>
            </div>
          ) : null}
          <div className="flex justify-end border-t border-slate-100 pt-4">
            <Button onClick={openConfirm} disabled={preview.itemCount === 0}>Apply to {preview.itemCount} dishes…</Button>
          </div>
        </div>
      )}

      {standing.length > 0 && (
        <div className="rounded-2xl border border-slate-200 bg-white p-6">
          <h2 className="text-sm font-semibold text-slate-900">Menus currently on an adjustment</h2>
          <p className="mt-1 text-xs text-slate-500">What each restaurant's approved dishes carry now, so a new run is not stacked blindly on top.</p>
          <div className="mt-3 divide-y divide-slate-100">
            {standing.map((r) => (
              <div key={r.restaurantId} className="flex items-center justify-between py-2 text-sm">
                <span className="font-medium text-slate-800">{r.restaurantName}</span>
                <span className="flex items-center gap-2">
                  {r.isMixed && <span className="rounded-full bg-amber-50 px-2 py-0.5 text-xs font-semibold text-amber-700 ring-1 ring-amber-200">mixed menu</span>}
                  <span className={`font-semibold ${r.netPercent > 0 ? "text-rose-600" : "text-emerald-600"}`}>{signed(r.netPercent)}</span>
                  <span className="text-xs text-slate-500">{r.onThisAdjustment} of {r.totalItems} dishes</span>
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="rounded-2xl border border-slate-200 bg-white">
        <div className="flex items-center gap-2 border-b border-slate-100 p-4"><History className="h-4 w-4 text-slate-500" /><h2 className="text-sm font-semibold text-slate-900">History</h2></div>
        {loading ? (
          <div className="flex items-center justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-slate-400" /></div>
        ) : history.length === 0 ? (
          <p className="px-6 py-12 text-center text-sm text-slate-500">No adjustment has been run yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                <tr><th className="px-4 py-3 font-semibold">When</th><th className="px-4 py-3 font-semibold">Change</th><th className="px-4 py-3 font-semibold">Covered</th><th className="px-4 py-3 font-semibold">Dishes</th><th className="px-4 py-3 font-semibold">By</th><th className="px-4 py-3 font-semibold">Status</th><th className="px-4 py-3" /></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {history.map((h) => {
                  const undo = Boolean(h.revertsAdjustmentId)
                  return (
                    <tr key={h._id}>
                      <td className="whitespace-nowrap px-4 py-3 text-slate-600">{when(h.createdAt)}</td>
                      <td className={`px-4 py-3 font-semibold ${undo ? "text-slate-500" : h.percent > 0 ? "text-rose-600" : "text-emerald-600"}`}>{undo ? "Undo " : ""}{signed(h.percent)}</td>
                      <td className="px-4 py-3 text-slate-700">{[h.restaurantName, h.zoneName && `zone ${h.zoneName}`, h.categoryName && `category ${h.categoryName}`].filter(Boolean).join(", ")}</td>
                      <td className="px-4 py-3 text-slate-700">{h.itemsUpdated}{h.itemsSkipped ? <span className="text-xs text-slate-500"> (+{h.itemsSkipped} left)</span> : null}</td>
                      <td className="px-4 py-3 text-slate-600">{h.appliedByName || "-"}</td>
                      <td className="px-4 py-3">
                        {h.isReverted ? <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-600">reverted</span>
                          : h.status === "failed" ? <span className="rounded-full bg-red-50 px-2.5 py-1 text-xs font-semibold text-red-700">stopped part-way</span>
                          : h.status === "applying" ? <span className="rounded-full bg-sky-50 px-2.5 py-1 text-xs font-semibold text-sky-700">applying…</span>
                          : <span className="rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-700">{undo ? "done" : "applied"}</span>}
                      </td>
                      <td className="px-4 py-3 text-right">
                        {h.canRevert ? (
                          <button type="button" onClick={() => setToRevert(h)} className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"><Undo2 className="h-3.5 w-3.5" />Revert</button>
                        ) : null}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <Dialog open={confirmOpen} onOpenChange={(open) => { if (!applying) setConfirmOpen(open) }}>
        <DialogContent className="max-w-md bg-white">
          <DialogHeader>
            <DialogTitle>Change prices by {signed(value)}?</DialogTitle>
            <DialogDescription>
              {preview?.itemCount} dishes on {scopeText} will be charged {Number(value) > 0 ? "more" : "less"} straight away. You can revert this until a newer adjustment covers the same dishes.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmOpen(false)} disabled={applying}>Not yet</Button>
            <Button onClick={apply} disabled={applying}>{applying ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}Yes, change prices</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(toRevert)} onOpenChange={(open) => { if (!open && !reverting) setToRevert(null) }}>
        <DialogContent className="max-w-md bg-white">
          <DialogHeader>
            <DialogTitle>Revert the {toRevert ? signed(toRevert.percent) : ""} adjustment?</DialogTitle>
            <DialogDescription>Every dish it changed goes back to exactly the price it had before. A dish whose price was edited since stays as it was edited.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setToRevert(null)} disabled={reverting}>Keep it</Button>
            <Button onClick={revert} disabled={reverting}>{reverting ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}Revert</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
