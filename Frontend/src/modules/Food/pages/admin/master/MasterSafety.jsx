import { useCallback, useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import { Siren, RefreshCw, ShieldAlert, Clock, CheckCircle2, Loader2, User, Bike, Store, Phone, MapPin, Trash2, RotateCcw, Hash, X } from "lucide-react"
import { adminAPI } from "@food/api"
import {
  PageShell, StatGrid, StatCard, Toolbar, SearchField, Panel, PanelHeader, Pill, Btn, HeroButton, EmptyState,
  SkeletonList, SafetyRowSkeleton, Pager, useDebounced, timeAgo, fieldCls,
} from "./supportUi"

/**
 * Master > Help & Support > SOS & Safety.
 *
 * Emergency reports from customers, riders and restaurants. They come back most urgent
 * first (unresolved before resolved, then critical down to low, then newest), so the top
 * of the list is always what needs a person right now.
 */
const STATUSES = [
  { value: "open", label: "Open" },
  { value: "in_progress", label: "In progress" },
  { value: "resolved", label: "Resolved" },
]
const PRIORITIES = [
  { value: "critical", label: "Critical" },
  { value: "high", label: "High" },
  { value: "medium", label: "Medium" },
  { value: "low", label: "Low" },
]
const ROLES = {
  USER: { label: "Customer", icon: User, cls: "bg-indigo-50 text-indigo-700 ring-indigo-200" },
  DELIVERY_PARTNER: { label: "Rider", icon: Bike, cls: "bg-amber-50 text-amber-700 ring-amber-200" },
  RESTAURANT: { label: "Restaurant", icon: Store, cls: "bg-emerald-50 text-emerald-700 ring-emerald-200" },
}
// Full class names, so Tailwind can see them.
const SEVERITY_BAR = { critical: "bg-red-600", high: "bg-orange-500", medium: "bg-amber-400", low: "bg-slate-300" }
const PRIORITY_CHIP = {
  critical: "bg-red-600 text-white ring-red-600 shadow-sm shadow-red-600/30",
  high: "bg-orange-50 text-orange-700 ring-orange-200",
  medium: "bg-amber-50 text-amber-700 ring-amber-200",
  low: "bg-slate-100 text-slate-600 ring-slate-200",
}
const STATUS_CHIP = {
  open: "bg-amber-50 text-amber-700 ring-amber-200",
  in_progress: "bg-sky-50 text-sky-700 ring-sky-200",
  resolved: "bg-emerald-50 text-emerald-700 ring-emerald-200",
}

const PAGE_SIZE = 12
const REFRESH_MS = 20000
const labelOf = (list, v) => list.find((x) => x.value === v)?.label || v

const mapsUrl = (loc) => {
  const [lng, lat] = loc?.coordinates || []
  return Number.isFinite(lat) && Number.isFinite(lng) ? `https://www.google.com/maps?q=${lat},${lng}` : ""
}

export default function MasterSafety() {
  const [reports, setReports] = useState([])
  const [stats, setStats] = useState(null)
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [page, setPage] = useState(1)
  const [status, setStatus] = useState("")
  const [priority, setPriority] = useState("")
  const [search, setSearch] = useState("")
  const [busyId, setBusyId] = useState(null)
  const [confirmId, setConfirmId] = useState(null)
  const seq = useRef(0)
  const q = useDebounced(search.trim())

  useEffect(() => setPage(1), [q, status, priority])

  const load = useCallback(
    async ({ silent = false } = {}) => {
      const mine = ++seq.current
      if (!silent) setLoading(true)
      try {
        const params = { page, limit: PAGE_SIZE }
        if (status) params.status = status
        if (priority) params.priority = priority
        if (q) params.search = q
        const res = await adminAPI.getSafetyEmergencyReports(params)
        if (mine !== seq.current) return
        const d = res?.data?.data || {}
        setReports(d.reports || [])
        setTotal(Number(d.total || 0))
        setStats(d.stats || null)
      } catch {
        if (!silent && mine === seq.current) toast.error("Could not load safety reports")
      } finally {
        if (mine === seq.current) setLoading(false)
      }
    },
    [page, status, priority, q],
  )

  useEffect(() => {
    load()
  }, [load])
  useEffect(() => {
    const t = setInterval(() => load({ silent: true }), REFRESH_MS)
    return () => clearInterval(t)
  }, [load])

  // A delete asks twice; the second ask lapses on its own.
  useEffect(() => {
    if (!confirmId) return undefined
    const t = setTimeout(() => setConfirmId(null), 4000)
    return () => clearTimeout(t)
  }, [confirmId])

  const act = async (report, run, patch, message) => {
    if (busyId) return
    setBusyId(report.id)
    try {
      await run()
      setReports((list) => list.map((r) => (r.id === report.id ? { ...r, ...patch } : r)))
      toast.success(message)
      load({ silent: true }) // order and counts may have changed
    } catch (err) {
      toast.error(err?.response?.data?.message || "Could not update the report")
    } finally {
      setBusyId(null)
    }
  }
  const setReportStatus = (r, v, msg = "Status updated") => act(r, () => adminAPI.updateSafetyEmergencyStatus(r.id, v), { status: v }, msg)
  const setReportPriority = (r, v) => act(r, () => adminAPI.updateSafetyEmergencyPriority(r.id, v), { priority: v }, "Priority updated")
  const remove = async (r) => {
    if (confirmId !== r.id) return setConfirmId(r.id)
    setConfirmId(null)
    setBusyId(r.id)
    try {
      await adminAPI.deleteSafetyEmergencyReport(r.id)
      toast.success("Report deleted")
      await load({ silent: true })
    } catch (err) {
      toast.error(err?.response?.data?.message || "Could not delete the report")
    } finally {
      setBusyId(null)
    }
  }

  const criticalOpen = stats?.criticalOpen || 0
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE))
  const clearFilters = () => {
    setStatus("")
    setPriority("")
    setSearch("")
  }
  const filtered = Boolean(status || priority || q)

  return (
    <PageShell
      icon={Siren}
      accent="red"
      title="SOS & Safety"
      subtitle="Emergency reports from customers, riders and restaurants. Most urgent first."
      actions={
        <HeroButton onClick={() => load()}>
          <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} /> Refresh
        </HeroButton>
      }
      hero={
        criticalOpen > 0 ? (
          <div role="alert" className="flex flex-wrap items-center gap-3 rounded-2xl bg-black/20 p-3.5 ring-1 ring-white/25 backdrop-blur-sm">
            <span className="relative flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white text-red-600 shadow-lg">
              <ShieldAlert className="h-5 w-5" />
              <span className="absolute -right-1 -top-1 h-3 w-3 animate-ping rounded-full bg-white" />
            </span>
            <p className="min-w-0 flex-1 text-sm text-white">
              <span className="font-bold">
                {criticalOpen} critical report{criticalOpen === 1 ? " is" : "s are"} still open.
              </span>{" "}
              <span className="text-white/80">Someone may be in danger. Handle these first.</span>
            </p>
            <HeroButton
              variant="solid"
              onClick={() => {
                setPriority("critical")
                setStatus("")
              }}
            >
              Show them
            </HeroButton>
          </div>
        ) : null
      }
      stats={
        <StatGrid>
          <StatCard label="Open" value={stats?.open} accent="amber" icon={Clock} active={status === "open"} onClick={() => setStatus(status === "open" ? "" : "open")} />
          <StatCard label="In progress" value={stats?.inProgress} accent="sky" icon={Loader2} active={status === "in_progress"} onClick={() => setStatus(status === "in_progress" ? "" : "in_progress")} />
          <StatCard label="Resolved" value={stats?.resolved} accent="emerald" icon={CheckCircle2} active={status === "resolved"} onClick={() => setStatus(status === "resolved" ? "" : "resolved")} />
          <StatCard label="Critical & open" value={stats?.criticalOpen} accent="red" icon={Siren} pulse={criticalOpen > 0} active={priority === "critical"} onClick={() => setPriority(priority === "critical" ? "" : "critical")} />
        </StatGrid>
      }
    >
      <Toolbar>
        <SearchField value={search} onChange={setSearch} placeholder="Search message, category or order" />
        <select value={priority} onChange={(e) => setPriority(e.target.value)} className={fieldCls} aria-label="Priority">
          <option value="">All priority</option>
          {PRIORITIES.map((p) => (
            <option key={p.value} value={p.value}>
              {p.label}
            </option>
          ))}
        </select>
        <select value={status} onChange={(e) => setStatus(e.target.value)} className={fieldCls} aria-label="Status">
          <option value="">All status</option>
          {STATUSES.map((s) => (
            <option key={s.value} value={s.value}>
              {s.label}
            </option>
          ))}
        </select>
        {filtered && (
          <Btn variant="ghost" size="sm" onClick={clearFilters}>
            <X className="h-3.5 w-3.5" /> Clear
          </Btn>
        )}
      </Toolbar>

      <Panel className={`overflow-hidden transition-opacity ${loading && reports.length > 0 ? "opacity-60" : ""}`}>
        <PanelHeader title="Reports" count={total} right={<span className="hidden text-xs text-slate-400 sm:block">Updates every 20 seconds</span>} />
        {loading && reports.length === 0 ? (
          <SkeletonList row={SafetyRowSkeleton} rows={4} />
        ) : reports.length === 0 ? (
          <EmptyState accent="red" icon={ShieldAlert} title={filtered ? "No reports match" : "No safety reports"} text={filtered ? "Try clearing a filter." : "Nobody has raised an emergency. That is good news."} />
        ) : (
          <ul className="divide-y divide-slate-100">
            {reports.map((r) => {
              const role = ROLES[r.reporterType] || ROLES.USER
              const RoleIcon = role.icon
              const map = mapsUrl(r.location)
              const busy = busyId === r.id
              const done = r.status === "resolved"
              return (
                <li key={r.id} className={`flex ${done ? "bg-slate-50/60" : r.priority === "critical" ? "bg-gradient-to-r from-red-50/70 to-white" : ""}`}>
                  <span aria-hidden="true" className={`w-1 shrink-0 ${SEVERITY_BAR[r.priority] || SEVERITY_BAR.medium} ${done ? "opacity-30" : ""}`} />
                  <div className="min-w-0 flex-1 space-y-3.5 p-5">
                    <div className="flex flex-wrap items-center gap-2">
                      <Pill className={role.cls}>
                        <RoleIcon className="h-3 w-3" /> {role.label}
                      </Pill>
                      <span className="text-sm font-semibold text-slate-900">{r.reporterName || "Unknown reporter"}</span>
                      {r.reporterPhone && (
                        <a href={`tel:${r.reporterPhone}`} className="inline-flex items-center gap-1 text-sm text-indigo-600 hover:underline">
                          <Phone className="h-3 w-3" /> {r.reporterPhone}
                        </a>
                      )}
                      <span className="ml-auto flex items-center gap-2">
                        <Pill className={`uppercase tracking-wide ${PRIORITY_CHIP[r.priority] || PRIORITY_CHIP.medium}`}>{labelOf(PRIORITIES, r.priority)}</Pill>
                        <Pill className={STATUS_CHIP[r.status] || STATUS_CHIP.open}>{labelOf(STATUSES, r.status)}</Pill>
                      </span>
                    </div>

                    <p className="whitespace-pre-wrap text-[15px] leading-relaxed text-slate-800">{r.description || "No description given."}</p>

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-slate-500">
                      {r.category && r.category !== "other" && <span className="rounded-md bg-slate-100 px-2 py-0.5 font-medium capitalize text-slate-600">{r.category}</span>}
                      {r.orderRef && (
                        <span className="inline-flex items-center gap-1">
                          <Hash className="h-3 w-3" /> Order {r.orderRef}
                        </span>
                      )}
                      <span className="inline-flex items-center gap-1" title={new Date(r.createdAt).toLocaleString()}>
                        <Clock className="h-3 w-3" /> {timeAgo(r.createdAt)}
                      </span>
                      {map && (
                        <a href={map} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-semibold text-indigo-600 hover:underline">
                          <MapPin className="h-3 w-3" /> View location
                        </a>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3.5">
                      <select value={r.status} disabled={busy} onChange={(e) => setReportStatus(r, e.target.value)} className={`${fieldCls} py-1.5 text-xs`} aria-label="Change status">
                        {STATUSES.map((s) => (
                          <option key={s.value} value={s.value}>
                            {s.label}
                          </option>
                        ))}
                      </select>
                      <select value={r.priority} disabled={busy} onChange={(e) => setReportPriority(r, e.target.value)} className={`${fieldCls} py-1.5 text-xs`} aria-label="Change priority">
                        {PRIORITIES.map((p) => (
                          <option key={p.value} value={p.value}>
                            {p.label}
                          </option>
                        ))}
                      </select>
                      {done ? (
                        <Btn size="sm" disabled={busy} onClick={() => setReportStatus(r, "open", "Report reopened")}>
                          <RotateCcw className="h-3.5 w-3.5" /> Reopen
                        </Btn>
                      ) : (
                        <Btn size="sm" variant="success" disabled={busy} onClick={() => setReportStatus(r, "resolved", "Marked as resolved")}>
                          <CheckCircle2 className="h-3.5 w-3.5" /> Mark resolved
                        </Btn>
                      )}
                      <Btn size="sm" variant={confirmId === r.id ? "danger" : "ghostDanger"} disabled={busy} className="ml-auto" onClick={() => remove(r)}>
                        <Trash2 className="h-3.5 w-3.5" /> {confirmId === r.id ? "Click again to delete" : "Delete"}
                      </Btn>
                    </div>
                  </div>
                </li>
              )
            })}
          </ul>
        )}
        <Pager page={page} pages={pages} total={total} noun="reports" onPage={setPage} />
      </Panel>
    </PageShell>
  )
}
