import { useCallback, useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import { RefreshCw, Inbox, Send, CheckCircle2, Phone, Hash, Clock, LifeBuoy, CircleDot, Loader2, Lock, MessageSquareText, Tag, ShoppingBag, X } from "lucide-react"
import { adminAPI, supportAPI } from "@food/api"
import {
  PageShell, StatGrid, StatCard, Tabs, Toolbar, SearchField, Panel, PanelHeader, Pill, Btn, HeroButton, EmptyState,
  SkeletonList, TicketRowSkeleton, Pager, Avatar, useDebounced, timeAgo, fieldCls, panelCls,
} from "./supportUi"

/**
 * Master > Help & Support > All Tickets.
 *
 * One inbox for everyone who can raise a ticket. Customers, riders and restaurants
 * are three audiences of the same ticket store, so each tab is the same screen
 * pointed at a different list. Taxi joins as a fourth tab once its backend exists.
 */
const TABS = [
  {
    key: "user",
    label: "Customers",
    list: (params) => supportAPI.getSupportTicketsAdmin({ ...params, source: "user" }),
    update: (id, body) => supportAPI.updateSupportTicketAdmin(id, body),
  },
  {
    key: "delivery",
    label: "Riders",
    list: (params) => adminAPI.getDeliverySupportTickets(params),
    update: (id, body) => adminAPI.updateDeliverySupportTicket(id, body),
  },
  {
    key: "restaurant",
    label: "Restaurants",
    list: (params) => supportAPI.getSupportTicketsAdmin({ ...params, source: "restaurant" }),
    update: (id, body) => supportAPI.updateSupportTicketAdmin(id, body),
  },
]

const STATUSES = [
  { value: "open", label: "Open" },
  { value: "in_progress", label: "In progress" },
  { value: "resolved", label: "Resolved" },
  { value: "closed", label: "Closed" },
]
const PRIORITIES = [
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
  { value: "urgent", label: "Urgent" },
]

// Full class names, so Tailwind can see them.
const STATUS_STYLE = {
  open: "bg-amber-50 text-amber-700 ring-amber-200",
  in_progress: "bg-sky-50 text-sky-700 ring-sky-200",
  resolved: "bg-emerald-50 text-emerald-700 ring-emerald-200",
  closed: "bg-slate-100 text-slate-600 ring-slate-200",
}
const PRIORITY_BAR = { low: "bg-slate-300", medium: "bg-sky-400", high: "bg-orange-500", urgent: "bg-red-600" }
const PRIORITY_TEXT = { low: "text-slate-500", medium: "text-sky-600", high: "text-orange-600", urgent: "text-red-600" }

const PAGE_SIZE = 20
const REFRESH_MS = 30000

const statusKey = (s) => (s === "in-progress" ? "in_progress" : s)
const labelOf = (list, value) => list.find((x) => x.value === value)?.label || value || "-"
const totalOf = (res) => {
  const d = res?.data?.data || res?.data || {}
  return Number(d.total ?? d.pagination?.total ?? 0)
}
const whoOf = (t) => t.userName || t.restaurantName || t.deliveryPartner?.name || "Unknown"
const phoneOf = (t) => t.userPhone || t.deliveryPartner?.phone || ""

const StatusPill = ({ status }) => <Pill className={STATUS_STYLE[status] || STATUS_STYLE.closed}>{labelOf(STATUSES, status)}</Pill>

export default function MasterTickets() {
  const [tabKey, setTabKey] = useState("user")
  const [status, setStatus] = useState("")
  const [priority, setPriority] = useState("")
  const [search, setSearch] = useState("")
  const [page, setPage] = useState(1)
  const [tickets, setTickets] = useState([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [openByTab, setOpenByTab] = useState({})
  const [byStatus, setByStatus] = useState({})
  const [selectedId, setSelectedId] = useState(null)
  const [reply, setReply] = useState("")
  const [saving, setSaving] = useState(false)
  const seq = useRef(0)
  const q = useDebounced(search.trim())

  const tab = TABS.find((t) => t.key === tabKey) || TABS[0]
  const selected = tickets.find((t) => String(t.id || t._id) === String(selectedId)) || null

  useEffect(() => setPage(1), [q, status, priority])

  // Open count on every tab, and the four status counts for the tab being viewed.
  const loadCounts = useCallback(async () => {
    const count = async (t, st) => {
      try {
        return totalOf(await t.list({ status: st, page: 1, limit: 1 }))
      } catch {
        return null
      }
    }
    const [opens, mine] = await Promise.all([
      Promise.all(TABS.map(async (t) => [t.key, await count(t, "open")])),
      Promise.all(STATUSES.map(async (s) => [s.value, await count(tab, s.value)])),
    ])
    setOpenByTab(Object.fromEntries(opens))
    setByStatus(Object.fromEntries(mine))
  }, [tab])

  const load = useCallback(
    async ({ silent = false } = {}) => {
      const mineSeq = ++seq.current
      if (!silent) setLoading(true)
      try {
        const params = { page, limit: PAGE_SIZE }
        if (status) params.status = status
        if (priority) params.priority = priority
        if (q) params.search = q
        const res = await tab.list(params)
        if (mineSeq !== seq.current) return // a newer request owns the screen
        const d = res?.data?.data || res?.data || {}
        setTickets((d.tickets || []).map((t) => ({ ...t, status: statusKey(t.status) })))
        setTotal(totalOf(res))
      } catch {
        if (!silent && mineSeq === seq.current) toast.error("Could not load tickets")
      } finally {
        if (mineSeq === seq.current) setLoading(false)
      }
    },
    [tab, page, status, priority, q],
  )

  useEffect(() => {
    load()
  }, [load])
  useEffect(() => {
    loadCounts()
  }, [loadCounts])

  // Keep the inbox live while it is open.
  useEffect(() => {
    const timer = setInterval(() => {
      load({ silent: true })
      loadCounts()
    }, REFRESH_MS)
    return () => clearInterval(timer)
  }, [load, loadCounts])

  // A different ticket: start with an empty reply box.
  useEffect(() => setReply(""), [selectedId])

  const changeTab = (key) => {
    setTabKey(key)
    setPage(1)
    setSelectedId(null)
    setByStatus({})
  }

  const patch = async (body, okMessage) => {
    if (!selected || saving) return
    setSaving(true)
    try {
      const res = await tab.update(selected.id || selected._id, body)
      const next = res?.data?.data?.ticket
      setTickets((list) =>
        list.map((t) =>
          String(t.id || t._id) === String(selected.id || selected._id)
            ? { ...t, ...(next || body), status: statusKey(next?.status ?? body.status ?? t.status) }
            : t,
        ),
      )
      if (body.adminResponse !== undefined) setReply("")
      toast.success(okMessage)
      loadCounts()
    } catch (err) {
      toast.error(err?.response?.data?.message || "Could not update the ticket")
    } finally {
      setSaving(false)
    }
  }

  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE))
  const filtered = Boolean(status || priority || q)
  const pick = (value) => setStatus(status === value ? "" : value)

  return (
    <PageShell
      icon={LifeBuoy}
      accent="indigo"
      title="All Tickets"
      subtitle="Every support request from customers, riders and restaurants, in one inbox."
      actions={
        <HeroButton
          onClick={() => {
            load()
            loadCounts()
          }}
        >
          <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} /> Refresh
        </HeroButton>
      }
      stats={
        <StatGrid>
          <StatCard label="Open" value={byStatus.open} accent="amber" icon={CircleDot} active={status === "open"} onClick={() => pick("open")} />
          <StatCard label="In progress" value={byStatus.in_progress} accent="sky" icon={Loader2} active={status === "in_progress"} onClick={() => pick("in_progress")} />
          <StatCard label="Resolved" value={byStatus.resolved} accent="emerald" icon={CheckCircle2} active={status === "resolved"} onClick={() => pick("resolved")} />
          <StatCard label="Closed" value={byStatus.closed} accent="slate" icon={Lock} active={status === "closed"} onClick={() => pick("closed")} />
        </StatGrid>
      }
    >
      <div className="flex flex-wrap items-center gap-3">
        <Tabs
          accent="indigo"
          value={tabKey}
          onChange={changeTab}
          tabs={TABS.map((t) => ({ key: t.key, label: t.label, badge: openByTab[t.key] }))}
        />
        <div className="min-w-[280px] flex-1">
          <Toolbar>
            <SearchField value={search} onChange={setSearch} placeholder="Search ticket ID, subject or message" />
            <select value={priority} onChange={(e) => setPriority(e.target.value)} className={fieldCls} aria-label="Priority">
              <option value="">All priority</option>
              {PRIORITIES.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label}
                </option>
              ))}
            </select>
            {filtered && (
              <Btn
                variant="ghost"
                size="sm"
                onClick={() => {
                  setStatus("")
                  setPriority("")
                  setSearch("")
                }}
              >
                <X className="h-3.5 w-3.5" /> Clear
              </Btn>
            )}
          </Toolbar>
        </div>
      </div>

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_27rem]">
        {/* List */}
        <Panel className={`overflow-hidden transition-opacity ${loading && tickets.length > 0 ? "opacity-60" : ""}`}>
          <PanelHeader title={`${tab.label}' tickets`} count={total} right={filtered ? <span className="text-xs font-medium text-indigo-600">Filtered</span> : null} />
          {loading && tickets.length === 0 ? (
            <SkeletonList row={TicketRowSkeleton} rows={7} />
          ) : tickets.length === 0 ? (
            <EmptyState icon={Inbox} title="No tickets here" text={filtered ? "Try clearing a filter." : `No ${tab.label.toLowerCase()} have raised a ticket yet.`} />
          ) : (
            <ul className="divide-y divide-slate-100">
              {tickets.map((t) => {
                const id = String(t.id || t._id)
                const active = id === String(selectedId)
                const done = t.status === "resolved" || t.status === "closed"
                return (
                  <li key={id} className="flex">
                    <span aria-hidden="true" title={`${labelOf(PRIORITIES, t.priority)} priority`} className={`w-1 shrink-0 ${PRIORITY_BAR[t.priority] || PRIORITY_BAR.medium} ${done ? "opacity-30" : ""}`} />
                    <button
                      type="button"
                      onClick={() => setSelectedId(id)}
                      aria-current={active ? "true" : undefined}
                      className={`flex min-w-0 flex-1 items-start gap-3.5 px-5 py-4 text-left transition-colors ${active ? "bg-gradient-to-r from-indigo-50 to-white" : "hover:bg-slate-50"}`}
                    >
                      <Avatar name={whoOf(t)} size="h-11 w-11" />
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-2">
                          <span className="truncate text-sm font-semibold text-slate-900">{t.subject || t.issueType || "No subject"}</span>
                          <span className="shrink-0 rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold tracking-wide text-slate-500">{t.ticketId || `#${id.slice(-6)}`}</span>
                        </span>
                        <span className="mt-1 block truncate text-sm text-slate-500">{t.description}</span>
                        <span className="mt-1.5 flex items-center gap-2 text-xs text-slate-400">
                          <span className="truncate font-medium text-slate-600">{whoOf(t)}</span>
                          <span aria-hidden="true">·</span>
                          <span className="shrink-0">{timeAgo(t.createdAt)}</span>
                          {t.adminResponse && (
                            <span className="inline-flex shrink-0 items-center gap-1 font-medium text-indigo-500">
                              <MessageSquareText className="h-3 w-3" /> Replied
                            </span>
                          )}
                        </span>
                      </span>
                      <span className="flex shrink-0 flex-col items-end gap-1.5">
                        <StatusPill status={t.status} />
                        <span className={`text-[11px] font-semibold ${PRIORITY_TEXT[t.priority] || PRIORITY_TEXT.medium}`}>{labelOf(PRIORITIES, t.priority)}</span>
                      </span>
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
          <Pager page={page} pages={pages} total={total} noun="tickets" onPage={setPage} />
        </Panel>

        {/* Detail and reply */}
        <aside className={`${panelCls} overflow-hidden lg:sticky lg:top-24`}>
          {!selected ? (
            <EmptyState icon={Inbox} title="Select a ticket" text="Open one from the list to read it, reply, and change its status." />
          ) : (
            <div>
              <div className="border-b border-slate-100 bg-gradient-to-br from-indigo-50 via-white to-white p-5">
                <div className="flex items-start gap-3.5">
                  <Avatar name={whoOf(selected)} size="h-12 w-12" />
                  <div className="min-w-0 flex-1">
                    <h2 className="text-base font-bold leading-snug text-slate-900">{selected.subject || selected.issueType || "No subject"}</h2>
                    <div className="mt-1.5 flex flex-wrap items-center gap-2">
                      <StatusPill status={selected.status} />
                      <span className="inline-flex items-center gap-1 text-xs font-semibold text-slate-400">
                        <Hash className="h-3 w-3" />
                        {selected.ticketId || String(selected.id || selected._id).slice(-6)}
                      </span>
                    </div>
                  </div>
                </div>
                <dl className="mt-4 grid grid-cols-2 gap-2.5 text-sm">
                  {[
                    { k: "From", v: whoOf(selected), icon: null },
                    { k: "Phone", v: phoneOf(selected), icon: Phone, href: phoneOf(selected) ? `tel:${phoneOf(selected)}` : "" },
                    { k: "Category", v: selected.category || selected.issueType || "other", icon: Tag, cap: true },
                    { k: "Order", v: selected.orderRef, icon: ShoppingBag },
                  ].map((x) => (
                    <div key={x.k} className="rounded-2xl bg-white/80 p-3 ring-1 ring-slate-900/5">
                      <dt className="text-[11px] font-medium uppercase tracking-wide text-slate-400">{x.k}</dt>
                      <dd className={`mt-0.5 flex items-center gap-1.5 truncate font-semibold text-slate-800 ${x.cap ? "capitalize" : ""}`}>
                        {x.icon ? <x.icon className="h-3.5 w-3.5 shrink-0 text-slate-400" /> : null}
                        {x.href ? (
                          <a href={x.href} className="text-indigo-600 hover:underline">
                            {x.v}
                          </a>
                        ) : (
                          x.v || "-"
                        )}
                      </dd>
                    </div>
                  ))}
                </dl>
              </div>

              <div className="space-y-4 p-5">
                {/* The conversation: what they wrote, and what we answered */}
                <div className="space-y-3">
                  <div className="max-w-[92%]">
                    <div className="rounded-2xl rounded-tl-md bg-slate-100 px-4 py-3 text-sm leading-relaxed text-slate-700">
                      <p className="whitespace-pre-wrap">{selected.description || "-"}</p>
                    </div>
                    <p className="mt-1 flex items-center gap-1 pl-1 text-[11px] text-slate-400">
                      <Clock className="h-3 w-3" /> {whoOf(selected)} · {timeAgo(selected.createdAt)}
                    </p>
                  </div>
                  {selected.adminResponse && (
                    <div className="ml-auto max-w-[92%]">
                      <div className="rounded-2xl rounded-tr-md bg-gradient-to-br from-indigo-600 to-violet-600 px-4 py-3 text-sm leading-relaxed text-white shadow-md shadow-indigo-600/20">
                        <p className="whitespace-pre-wrap">{selected.adminResponse}</p>
                      </div>
                      <p className="mt-1 pr-1 text-right text-[11px] text-slate-400">You{selected.respondedAt ? ` · ${timeAgo(selected.respondedAt)}` : ""}</p>
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <label className="text-xs font-semibold text-slate-500">
                    Status
                    <select value={selected.status} disabled={saving} onChange={(e) => patch({ status: e.target.value }, "Status updated")} className={`${fieldCls} mt-1 w-full`}>
                      {STATUSES.map((s) => (
                        <option key={s.value} value={s.value}>
                          {s.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="text-xs font-semibold text-slate-500">
                    Priority
                    <select value={selected.priority || "medium"} disabled={saving} onChange={(e) => patch({ priority: e.target.value }, "Priority updated")} className={`${fieldCls} mt-1 w-full`}>
                      {PRIORITIES.map((p) => (
                        <option key={p.value} value={p.value}>
                          {p.label}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <div className="rounded-2xl bg-slate-50 p-3 ring-1 ring-slate-900/5">
                  <label htmlFor="ticket-reply" className="sr-only">
                    Write a reply
                  </label>
                  <textarea
                    id="ticket-reply"
                    rows={4}
                    value={reply}
                    onChange={(e) => setReply(e.target.value)}
                    placeholder="Write a reply. The person who raised this will see it."
                    className="w-full resize-none rounded-xl border-0 bg-white p-3 text-sm text-slate-700 shadow-sm ring-1 ring-slate-200 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                  <div className="mt-2.5 flex flex-wrap items-center gap-2">
                    <Btn variant="primary" disabled={saving || reply.trim().length < 2} onClick={() => patch({ adminResponse: reply.trim() }, "Reply sent")}>
                      <Send className="h-4 w-4" /> Send reply
                    </Btn>
                    <Btn variant="success" disabled={saving || reply.trim().length < 2} onClick={() => patch({ adminResponse: reply.trim(), status: "resolved" }, "Replied and resolved")}>
                      <CheckCircle2 className="h-4 w-4" /> Reply & resolve
                    </Btn>
                  </div>
                </div>
              </div>
            </div>
          )}
        </aside>
      </div>
    </PageShell>
  )
}
