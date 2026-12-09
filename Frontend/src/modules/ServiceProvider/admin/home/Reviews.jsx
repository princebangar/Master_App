import { useCallback, useEffect, useState } from "react"
import { Star } from "lucide-react"
import { svAdmin, apiError } from "./api"
import { Card, ListState, PageHeader, btnGhost } from "./common"

/* Reviews: what customers said about the workers after a finished job, newest first. Filter by stars to find the bad ones. */
const STARS = [{ key: "", label: "All" }, { key: "5", label: "5" }, { key: "4", label: "4" }, { key: "3", label: "3" }, { key: "2", label: "2" }, { key: "1", label: "1" }]
const when = (d) => new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })

export default function Reviews() {
  const [rows, setRows] = useState([])
  const [total, setTotal] = useState(0)
  const [average, setAverage] = useState(null)
  const [stars, setStars] = useState("")
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")

  const load = useCallback(async () => {
    setLoading(true)
    setError("")
    try {
      const res = await svAdmin.reviews.list({ stars: stars || undefined, limit: 100 })
      setRows(res?.data?.data?.reviews || [])
      setTotal(res?.data?.data?.total || 0)
      setAverage(res?.data?.data?.average ?? null)
    } catch (err) { setError(apiError(err, "Could not load the reviews.")) } finally { setLoading(false) }
  }, [stars])
  useEffect(() => { load() }, [load])

  return (
    <div className="p-4 lg:p-6 space-y-4">
      <PageHeader title="Reviews" subtitle="Customers rate a worker once, after a finished job."
        action={average ? <div className="flex items-center gap-1 text-slate-900 font-semibold"><Star className="h-5 w-5 text-amber-500 fill-amber-500" />{average}<span className="text-sm font-normal text-slate-500 ml-1">from {total} review{total === 1 ? "" : "s"}</span></div> : null} />
      <div className="flex flex-wrap items-center gap-3">
        <div className="inline-flex rounded-lg border border-slate-200 overflow-hidden" role="group" aria-label="Filter by stars">
          {STARS.map((s) => (
            <button key={s.key} type="button" onClick={() => setStars(s.key)} className={`px-3 py-2 text-sm ${stars === s.key ? "bg-slate-900 text-white" : "bg-white text-slate-700 hover:bg-slate-50"}`}>{s.key ? `${s.label} ★` : s.label}</button>
          ))}
        </div>
        <button type="button" onClick={load} className={btnGhost}>Refresh</button>
      </div>
      <Card>
        <ListState loading={loading} error={error} onRetry={load} empty={rows.length === 0} emptyText={stars ? "No review with that many stars." : "No reviews yet."}>
          <ul className="divide-y divide-slate-100">
            {rows.map((r) => (
              <li key={r.bookingId} className="p-4 flex flex-col gap-1">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-1" aria-label={`${r.stars} out of 5`}>
                    {[1, 2, 3, 4, 5].map((n) => <Star key={n} className={`h-4 w-4 ${n <= r.stars ? "text-amber-500 fill-amber-500" : "text-slate-300"}`} />)}
                  </div>
                  <span className="text-xs text-slate-500">{when(r.at)}</span>
                </div>
                {r.comment ? <p className="text-sm text-slate-800">{r.comment}</p> : <p className="text-sm text-slate-400">No comment</p>}
                <p className="text-xs text-slate-500">{r.worker || "—"} · {r.service} · {r.customer || "customer"} · {r.number}</p>
              </li>
            ))}
          </ul>
        </ListState>
      </Card>
    </div>
  )
}
