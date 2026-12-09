import { useCallback, useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import { Star, RefreshCw, MessageSquareText, Store, Bike, Hash, Clock, Lock, Quote, ThumbsUp, TriangleAlert, Users, X } from "lucide-react"
import { adminAPI } from "@food/api"
import {
  PageShell, StatGrid, StatCard, Tabs, Panel, PanelHeader, Pill, HeroButton, EmptyState, SkeletonList, ReviewRowSkeleton,
  RatingSummarySkeleton, Pager, Avatar, Stars, timeAgo, panelCls,
} from "./supportUi"

/**
 * Master > Help & Support > Reviews & Ratings.
 *
 * What customers rated and wrote after an order, for the restaurant and for the rider who
 * delivered it. The summary shows how many reviews sit at each star level; click a row to
 * read only those.
 */
const TABS = [
  { key: "restaurant", label: "Restaurants", noun: "restaurant", icon: Store, load: (p) => adminAPI.getRestaurantReviews(p) },
  { key: "rider", label: "Riders", noun: "rider", icon: Bike, load: (p) => adminAPI.getDeliverymanReviews(p) },
]
const PAGE_SIZE = 10
const STAR_LEVELS = [5, 4, 3, 2, 1]
// Full class names, so Tailwind can see them.
const FILL = {
  5: "from-emerald-400 to-emerald-500",
  4: "from-lime-400 to-lime-500",
  3: "from-amber-300 to-amber-400",
  2: "from-orange-400 to-orange-500",
  1: "from-red-400 to-red-500",
}
const EDGE = { 5: "bg-emerald-500", 4: "bg-lime-500", 3: "bg-amber-400", 2: "bg-orange-500", 1: "bg-red-500" }
const MOOD = {
  5: { label: "Loved it", cls: "bg-emerald-50 text-emerald-700 ring-emerald-200" },
  4: { label: "Good", cls: "bg-lime-50 text-lime-700 ring-lime-200" },
  3: { label: "Okay", cls: "bg-amber-50 text-amber-700 ring-amber-200" },
  2: { label: "Poor", cls: "bg-orange-50 text-orange-700 ring-orange-200" },
  1: { label: "Bad", cls: "bg-red-50 text-red-700 ring-red-200" },
}

const dataOf = (res) => res?.data?.data || res?.data || {}
const verdict = (avg) => {
  if (avg >= 4.5) return { label: "Excellent", cls: "bg-emerald-50 text-emerald-700 ring-emerald-200" }
  if (avg >= 4) return { label: "Very good", cls: "bg-lime-50 text-lime-700 ring-lime-200" }
  if (avg >= 3) return { label: "Average", cls: "bg-amber-50 text-amber-700 ring-amber-200" }
  return { label: "Needs work", cls: "bg-red-50 text-red-700 ring-red-200" }
}

export default function MasterReviews() {
  const [tabKey, setTabKey] = useState("restaurant")
  const [rating, setRating] = useState("")
  const [page, setPage] = useState(1)
  const [reviews, setReviews] = useState([])
  const [total, setTotal] = useState(0)
  const [dist, setDist] = useState(null) // { 5: n, 4: n, ... }
  const [loading, setLoading] = useState(true)
  const [denied, setDenied] = useState({})
  const seq = useRef(0)
  const tab = TABS.find((t) => t.key === tabKey)

  // How many reviews at each star level: one cheap count per level.
  const loadSummary = useCallback(async () => {
    const mine = ++seq.current
    setDist(null)
    try {
      const counts = await Promise.all(STAR_LEVELS.map(async (n) => [n, Number(dataOf(await tab.load({ page: 1, limit: 1, rating: n })).total || 0)]))
      if (mine === seq.current) setDist(Object.fromEntries(counts))
    } catch (err) {
      if (err?.response?.status === 403) setDenied((d) => ({ ...d, [tab.key]: true }))
    }
  }, [tab])

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const params = { page, limit: PAGE_SIZE }
      if (rating) params.rating = rating
      const d = dataOf(await tab.load(params))
      setReviews(d.reviews || [])
      setTotal(Number(d.total || 0))
      setDenied((x) => ({ ...x, [tab.key]: false }))
    } catch (err) {
      if (err?.response?.status === 403) setDenied((x) => ({ ...x, [tab.key]: true }))
      else toast.error("Could not load reviews")
      setReviews([])
      setTotal(0)
    } finally {
      setLoading(false)
    }
  }, [tab, page, rating])

  useEffect(() => {
    load()
  }, [load])
  useEffect(() => {
    loadSummary()
  }, [loadSummary])

  const changeTab = (key) => {
    setTabKey(key)
    setRating("")
    setPage(1)
    setReviews([])
  }

  const all = dist ? STAR_LEVELS.reduce((a, n) => a + dist[n], 0) : 0
  const avg = dist && all ? STAR_LEVELS.reduce((a, n) => a + n * dist[n], 0) / all : 0
  const happy = dist && all ? Math.round(((dist[5] + dist[4]) / all) * 100) : 0
  const unhappy = dist ? dist[1] + dist[2] : 0
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE))
  const isDenied = denied[tab.key]
  const Subject = tab.icon
  const mood = verdict(avg)

  return (
    <PageShell
      icon={Star}
      accent="amber"
      title="Reviews & Ratings"
      subtitle="What customers said about restaurants and riders after an order."
      actions={
        <HeroButton
          onClick={() => {
            load()
            loadSummary()
          }}
        >
          <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} /> Refresh
        </HeroButton>
      }
      stats={
        isDenied ? null : (
          <StatGrid>
            <StatCard label="Average rating" value={dist ? (all ? avg.toFixed(1) : "–") : undefined} hint="out of 5" accent="amber" icon={Star} />
            <StatCard label="Total reviews" value={dist ? all : undefined} accent="indigo" icon={Users} />
            <StatCard label="Happy (4 and 5 stars)" value={dist ? `${happy}%` : undefined} accent="emerald" icon={ThumbsUp} />
            <StatCard label="Needs attention (1 and 2 stars)" value={dist ? unhappy : undefined} accent="red" icon={TriangleAlert} pulse={unhappy > 0} />
          </StatGrid>
        )
      }
    >
      <Tabs accent="amber" value={tabKey} onChange={changeTab} tabs={TABS.map((t) => ({ key: t.key, label: t.label, icon: t.icon }))} />

      {isDenied ? (
        <div className={`${panelCls} flex items-center gap-4 p-6`}>
          <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-50 text-amber-600">
            <Lock className="h-6 w-6" />
          </span>
          <p className="text-sm text-slate-600">You do not have access to {tab.noun} reviews.</p>
        </div>
      ) : (
        <div className="grid items-start gap-6 lg:grid-cols-[21rem_minmax(0,1fr)]">
          {/* Summary: average, and how many at each star level (click to filter) */}
          {dist === null ? (
            <RatingSummarySkeleton />
          ) : (
            <Panel className="p-6 lg:sticky lg:top-24">
              <div className="flex items-end gap-4">
                <span className="bg-gradient-to-br from-amber-500 to-orange-600 bg-clip-text text-6xl font-extrabold leading-none tracking-tight text-transparent tabular-nums">{all ? avg.toFixed(1) : "–"}</span>
                <span className="pb-1.5">
                  <Stars value={Math.round(avg)} size="h-4 w-4" />
                  <span className="mt-1 block text-xs text-slate-500">
                    {all} review{all === 1 ? "" : "s"}
                  </span>
                </span>
              </div>
              {all > 0 && (
                <div className="mt-3">
                  <Pill className={mood.cls}>{mood.label}</Pill>
                </div>
              )}
              <div className="mt-6 space-y-1.5" role="group" aria-label="Filter by rating">
                {STAR_LEVELS.map((n) => {
                  const pct = all ? Math.round((dist[n] / all) * 100) : 0
                  const active = rating === String(n)
                  return (
                    <button
                      key={n}
                      type="button"
                      aria-pressed={active}
                      onClick={() => {
                        setRating(active ? "" : String(n))
                        setPage(1)
                      }}
                      className={`group flex w-full items-center gap-3 rounded-xl px-2 py-2 text-left transition-all ${active ? "bg-amber-50 ring-2 ring-amber-400" : "hover:bg-slate-50"}`}
                    >
                      <span className="flex w-9 shrink-0 items-center gap-1 text-xs font-bold text-slate-700">
                        {n}
                        <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400" />
                      </span>
                      <span className="h-3 flex-1 overflow-hidden rounded-full bg-slate-100">
                        <span className={`block h-full rounded-full bg-gradient-to-r transition-all duration-700 ${FILL[n]}`} style={{ width: `${pct}%` }} />
                      </span>
                      <span className="w-14 shrink-0 text-right text-xs tabular-nums">
                        <b className="font-bold text-slate-800">{dist[n]}</b> <span className="text-slate-400">{pct}%</span>
                      </span>
                    </button>
                  )
                })}
              </div>
              <p className="mt-4 text-xs text-slate-400">Click a row to read only those reviews.</p>
            </Panel>
          )}

          <Panel className={`overflow-hidden transition-opacity ${loading && reviews.length > 0 ? "opacity-60" : ""}`}>
            <PanelHeader
              title={`${tab.label} reviews`}
              count={total}
              right={
                rating ? (
                  <button type="button" onClick={() => setRating("")} className="inline-flex items-center gap-1.5 rounded-full bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-700 ring-1 ring-amber-200 hover:bg-amber-100">
                    {rating} star only <X className="h-3 w-3" />
                  </button>
                ) : null
              }
            />
            {loading && reviews.length === 0 ? (
              <SkeletonList row={ReviewRowSkeleton} rows={5} />
            ) : reviews.length === 0 ? (
              <EmptyState
                accent="amber"
                icon={MessageSquareText}
                title={rating ? `No ${rating}-star reviews` : "No reviews yet"}
                text={rating ? "Pick another rating, or show all." : `Ratings for ${tab.noun}s will show up here once customers start rating orders.`}
              />
            ) : (
              <ul className="divide-y divide-slate-100">
                {reviews.map((r) => {
                  const m = MOOD[r.rating] || MOOD[3]
                  return (
                    <li key={r.id} className="flex">
                      <span aria-hidden="true" className={`w-1 shrink-0 ${EDGE[r.rating] || "bg-slate-300"}`} />
                      <div className="flex min-w-0 flex-1 gap-3.5 p-5">
                        <Avatar name={r.customerName} size="h-11 w-11" />
                        <div className="min-w-0 flex-1 space-y-3">
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                            <span className="text-sm font-semibold text-slate-900">{r.customerName || "Customer"}</span>
                            <Stars value={r.rating} />
                            <Pill className={m.cls}>{m.label}</Pill>
                            <span className="ml-auto inline-flex items-center gap-1 text-xs text-slate-400" title={r.ratedAt ? new Date(r.ratedAt).toLocaleString() : ""}>
                              <Clock className="h-3 w-3" /> {timeAgo(r.ratedAt)}
                            </span>
                          </div>
                          <div className="relative rounded-2xl rounded-tl-md bg-slate-50 px-4 py-3.5">
                            <Quote aria-hidden="true" className="absolute right-3 top-3 h-5 w-5 text-slate-200" />
                            {r.comment ? <p className="whitespace-pre-wrap pr-6 text-sm leading-relaxed text-slate-700">{r.comment}</p> : <p className="text-sm italic text-slate-400">Rated without a comment.</p>}
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            {r.subject && (
                              <Pill className="bg-white text-slate-700 ring-slate-200">
                                <Subject className="h-3 w-3 text-slate-400" /> {r.subject}
                              </Pill>
                            )}
                            {r.orderId && (
                              <Pill className="bg-white text-slate-500 ring-slate-200">
                                <Hash className="h-3 w-3 text-slate-400" /> {r.orderId}
                              </Pill>
                            )}
                          </div>
                        </div>
                      </div>
                    </li>
                  )
                })}
              </ul>
            )}
            <Pager page={page} pages={pages} total={total} noun="reviews" onPage={setPage} />
          </Panel>
        </div>
      )}
    </PageShell>
  )
}
