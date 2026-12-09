import { useCallback, useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import { Mail, MailOpen, RefreshCw, Inbox, CheckCircle2, Star, Phone, Clock, RotateCcw, Reply, MessageSquare, X } from "lucide-react"
import { adminAPI } from "@food/api"
import {
  PageShell, StatGrid, StatCard, Toolbar, SearchField, Panel, PanelHeader, Pill, Btn, HeroButton, EmptyState,
  SkeletonList, MessageRowSkeleton, Pager, Avatar, Stars, useDebounced, timeAgo,
} from "./supportUi"

/**
 * Master > Help & Support > Enquiries.
 *
 * What visitors send through the website's enquiry form. They are not tickets (the sender
 * never logged in), so each enquiry just moves new -> read -> resolved.
 */
const STATUS_CHIP = {
  new: "bg-indigo-50 text-indigo-700 ring-indigo-200",
  read: "bg-slate-100 text-slate-600 ring-slate-200",
  resolved: "bg-emerald-50 text-emerald-700 ring-emerald-200",
}
const STATUS_LABEL = { new: "New", read: "Read", resolved: "Resolved" }
const PAGE_SIZE = 10
const REFRESH_MS = 30000
const LONG = 220

export default function MasterEnquiries() {
  const [items, setItems] = useState([])
  const [stats, setStats] = useState(null)
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [page, setPage] = useState(1)
  const [status, setStatus] = useState("")
  const [rating, setRating] = useState("")
  const [search, setSearch] = useState("")
  const [busyId, setBusyId] = useState(null)
  const [openIds, setOpenIds] = useState({})
  const seq = useRef(0)
  const q = useDebounced(search.trim())

  useEffect(() => setPage(1), [q, status, rating])

  const load = useCallback(
    async ({ silent = false } = {}) => {
      const mine = ++seq.current
      if (!silent) setLoading(true)
      try {
        const params = { page, limit: PAGE_SIZE }
        if (status) params.status = status
        if (rating) params.rating = rating
        if (q) params.search = q
        const res = await adminAPI.getContactMessages(params)
        if (mine !== seq.current) return
        const d = res?.data?.data || {}
        setItems(d.reviews || [])
        setTotal(Number(d.total || 0))
        setStats(d.stats || null)
      } catch {
        if (!silent && mine === seq.current) toast.error("Could not load enquiries")
      } finally {
        if (mine === seq.current) setLoading(false)
      }
    },
    [page, status, rating, q],
  )

  useEffect(() => {
    load()
  }, [load])
  useEffect(() => {
    const t = setInterval(() => load({ silent: true }), REFRESH_MS)
    return () => clearInterval(t)
  }, [load])

  const setMessageStatus = async (m, next, message) => {
    if (busyId) return
    setBusyId(m.id)
    try {
      await adminAPI.updateContactMessageStatus(m.id, next)
      setItems((list) => list.map((x) => (x.id === m.id ? { ...x, status: next } : x)))
      toast.success(message)
      load({ silent: true }) // counts, and a filtered list, may have changed
    } catch (err) {
      toast.error(err?.response?.data?.message || "Could not update the enquiry")
    } finally {
      setBusyId(null)
    }
  }

  const all = stats ? stats.new + stats.read + stats.resolved : undefined
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE))
  const filtered = Boolean(status || rating || q)
  const pick = (value) => setStatus(status === value ? "" : value)

  return (
    <PageShell
      icon={MessageSquare}
      accent="sky"
      title="Enquiries"
      subtitle="Questions and messages visitors send through the website's enquiry form."
      actions={
        <HeroButton onClick={() => load()}>
          <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} /> Refresh
        </HeroButton>
      }
      stats={
        <StatGrid>
          <StatCard label="All enquiries" value={all} accent="slate" icon={Inbox} active={!status} onClick={() => setStatus("")} />
          <StatCard label="New" value={stats?.new} accent="indigo" icon={Mail} pulse={(stats?.new || 0) > 0} active={status === "new"} onClick={() => pick("new")} />
          <StatCard label="Read" value={stats?.read} accent="sky" icon={MailOpen} active={status === "read"} onClick={() => pick("read")} />
          <StatCard label="Resolved" value={stats?.resolved} accent="emerald" icon={CheckCircle2} active={status === "resolved"} onClick={() => pick("resolved")} />
        </StatGrid>
      }
    >
      <Toolbar>
        <SearchField value={search} onChange={setSearch} placeholder="Search name, email or enquiry" />
        <div className="inline-flex items-center gap-1 rounded-xl bg-slate-100/80 p-1" role="group" aria-label="Rating">
          <button type="button" onClick={() => setRating("")} className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-all ${!rating ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-800"}`}>
            Any rating
          </button>
          {[5, 4, 3, 2, 1].map((n) => (
            <button
              key={n}
              type="button"
              onClick={() => setRating(rating === String(n) ? "" : String(n))}
              aria-pressed={rating === String(n)}
              className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-all ${
                rating === String(n) ? "bg-gradient-to-br from-amber-400 to-orange-500 text-white shadow-md shadow-amber-500/30" : "text-slate-500 hover:bg-white hover:text-slate-800"
              }`}
            >
              {n}
              <Star className={`h-3 w-3 ${rating === String(n) ? "fill-white text-white" : "fill-amber-400 text-amber-400"}`} />
            </button>
          ))}
        </div>
        {filtered && (
          <Btn
            variant="ghost"
            size="sm"
            onClick={() => {
              setStatus("")
              setRating("")
              setSearch("")
            }}
          >
            <X className="h-3.5 w-3.5" /> Clear
          </Btn>
        )}
      </Toolbar>

      <Panel className={`overflow-hidden transition-opacity ${loading && items.length > 0 ? "opacity-60" : ""}`}>
        <PanelHeader title="Enquiries" count={total} />
        {loading && items.length === 0 ? (
          <SkeletonList row={MessageRowSkeleton} rows={5} />
        ) : items.length === 0 ? (
          <EmptyState accent="sky" icon={Inbox} title={filtered ? "No enquiries match" : "No enquiries yet"} text={filtered ? "Try clearing a filter." : "Enquiries sent from the website's form will show up here."} />
        ) : (
          <ul className="divide-y divide-slate-100">
            {items.map((m) => {
              const busy = busyId === m.id
              const text = m.message || ""
              const long = text.length > LONG
              const open = Boolean(openIds[m.id])
              const isNew = m.status === "new"
              return (
                <li key={m.id} className={`flex gap-3.5 p-5 transition-colors ${isNew ? "bg-gradient-to-r from-indigo-50/60 to-white" : ""}`}>
                  <div className="relative h-fit">
                    <Avatar name={m.name || m.email} size="h-11 w-11" />
                    {isNew && <span aria-label="New" className="absolute -right-0.5 -top-0.5 h-3.5 w-3.5 rounded-full bg-indigo-600 ring-2 ring-white" />}
                  </div>
                  <div className="min-w-0 flex-1 space-y-2.5">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span className="text-sm font-semibold text-slate-900">{m.name || "Anonymous"}</span>
                      <Stars value={m.rating} />
                      <Pill className={STATUS_CHIP[m.status] || STATUS_CHIP.new}>{STATUS_LABEL[m.status] || m.status}</Pill>
                      <span className="ml-auto inline-flex items-center gap-1 text-xs text-slate-400" title={new Date(m.createdAt).toLocaleString()}>
                        <Clock className="h-3 w-3" /> {timeAgo(m.createdAt)}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
                      {m.email && (
                        <a href={`mailto:${m.email}`} className="inline-flex items-center gap-1 font-medium text-indigo-600 hover:underline">
                          <Mail className="h-3 w-3" /> {m.email}
                        </a>
                      )}
                      {m.phone && (
                        <a href={`tel:${m.phone}`} className="inline-flex items-center gap-1 font-medium text-indigo-600 hover:underline">
                          <Phone className="h-3 w-3" /> {m.phone}
                        </a>
                      )}
                    </div>

                    <div className="rounded-2xl rounded-tl-md bg-slate-100/80 px-4 py-3">
                      <p className="whitespace-pre-wrap text-sm leading-relaxed text-slate-700">{long && !open ? `${text.slice(0, LONG).trimEnd()}…` : text}</p>
                      {long && (
                        <button type="button" onClick={() => setOpenIds((o) => ({ ...o, [m.id]: !open }))} className="mt-1 text-xs font-semibold text-indigo-600 hover:underline">
                          {open ? "Show less" : "Read more"}
                        </button>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 pt-0.5">
                      {m.email && (
                        <a
                          href={`mailto:${m.email}?subject=${encodeURIComponent("Re: your enquiry")}`}
                          className="inline-flex items-center gap-2 rounded-xl bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 shadow-sm ring-1 ring-slate-200 transition hover:bg-slate-50"
                        >
                          <Reply className="h-3.5 w-3.5" /> Reply by email
                        </a>
                      )}
                      {isNew && (
                        <Btn size="sm" disabled={busy} onClick={() => setMessageStatus(m, "read", "Marked as read")}>
                          <MailOpen className="h-3.5 w-3.5" /> Mark read
                        </Btn>
                      )}
                      {m.status !== "resolved" ? (
                        <Btn size="sm" variant="success" disabled={busy} onClick={() => setMessageStatus(m, "resolved", "Marked as resolved")}>
                          <CheckCircle2 className="h-3.5 w-3.5" /> Resolve
                        </Btn>
                      ) : (
                        <Btn size="sm" disabled={busy} onClick={() => setMessageStatus(m, "read", "Enquiry reopened")}>
                          <RotateCcw className="h-3.5 w-3.5" /> Reopen
                        </Btn>
                      )}
                    </div>
                  </div>
                </li>
              )
            })}
          </ul>
        )}
        <Pager page={page} pages={pages} total={total} noun="enquiries" onPage={setPage} />
      </Panel>
    </PageShell>
  )
}
