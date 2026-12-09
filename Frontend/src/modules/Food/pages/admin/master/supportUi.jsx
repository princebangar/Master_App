import { useEffect, useState } from "react"
import { ChevronLeft, ChevronRight, Search, Star } from "lucide-react"

/**
 * Design kit for the six Master > Help & Support screens, so they read as one premium product:
 * a gradient hero with the page's numbers floating over its edge, soft layered shadows, rounded
 * panels, gradient icon tiles and buttons. Class names are written out in full for Tailwind.
 */

/* ------------------------------------------------------------------ tokens */

const TONES = {
  indigo: { hero: "from-indigo-600 via-indigo-600 to-violet-600", tile: "from-indigo-500 to-violet-500", glow: "shadow-indigo-500/30", soft: "bg-indigo-50 text-indigo-600", ring: "ring-indigo-500", dot: "bg-indigo-500", text: "text-indigo-600" },
  red: { hero: "from-rose-600 via-red-600 to-orange-500", tile: "from-rose-500 to-red-500", glow: "shadow-red-500/30", soft: "bg-red-50 text-red-600", ring: "ring-red-500", dot: "bg-red-500", text: "text-red-600" },
  amber: { hero: "from-amber-500 via-orange-500 to-rose-500", tile: "from-amber-400 to-orange-500", glow: "shadow-amber-500/30", soft: "bg-amber-50 text-amber-600", ring: "ring-amber-500", dot: "bg-amber-500", text: "text-amber-600" },
  sky: { hero: "from-sky-600 via-blue-600 to-indigo-600", tile: "from-sky-500 to-blue-500", glow: "shadow-sky-500/30", soft: "bg-sky-50 text-sky-600", ring: "ring-sky-500", dot: "bg-sky-500", text: "text-sky-600" },
  emerald: { hero: "from-emerald-600 via-emerald-600 to-teal-600", tile: "from-emerald-500 to-teal-500", glow: "shadow-emerald-500/30", soft: "bg-emerald-50 text-emerald-600", ring: "ring-emerald-500", dot: "bg-emerald-500", text: "text-emerald-600" },
  slate: { hero: "from-slate-700 via-slate-700 to-slate-900", tile: "from-slate-500 to-slate-700", glow: "shadow-slate-500/30", soft: "bg-slate-100 text-slate-600", ring: "ring-slate-400", dot: "bg-slate-400", text: "text-slate-600" },
}
export const tone = (name) => TONES[name] || TONES.indigo

/** The raised white surface everything sits on. */
export const panelCls = "rounded-3xl bg-white ring-1 ring-slate-900/5 shadow-[0_1px_2px_rgba(15,23,42,0.04),0_16px_40px_-20px_rgba(15,23,42,0.22)]"

/** Inputs and selects: a soft filled well that turns white and ringed on focus. */
export const fieldCls =
  "rounded-xl border border-transparent bg-slate-100/80 px-3 py-2 text-sm text-slate-700 placeholder:text-slate-400 transition focus:border-indigo-500 focus:bg-white focus:outline-none focus:ring-4 focus:ring-indigo-500/15 disabled:opacity-60"

export const timeAgo = (value) => {
  const t = new Date(value).getTime()
  if (!t) return ""
  const mins = Math.max(0, Math.round((Date.now() - t) / 60000))
  if (mins < 1) return "just now"
  if (mins < 60) return `${mins} min ago`
  const hrs = Math.round(mins / 60)
  if (hrs < 24) return `${hrs} hr ago`
  const days = Math.round(hrs / 24)
  return days < 30 ? `${days} day${days === 1 ? "" : "s"} ago` : new Date(t).toLocaleDateString()
}

/** A value that follows `value` after the user stops typing. */
export function useDebounced(value, ms = 300) {
  const [v, setV] = useState(value)
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms)
    return () => clearTimeout(t)
  }, [value, ms])
  return v
}

/* ------------------------------------------------------------------ page frame */

/**
 * The frame of every screen: a gradient hero (icon, title, actions, optional `hero` content) with
 * the `stats` row floating over its bottom edge, then the page's own content.
 */
export function PageShell({ icon: Icon, accent = "indigo", eyebrow = "Help & Support", title, subtitle, actions, hero, stats, children }) {
  const t = tone(accent)
  return (
    <div className="min-h-screen bg-gradient-to-b from-slate-100/70 via-slate-50 to-white">
      <div className="mx-auto max-w-7xl space-y-6 p-4 lg:p-6">
        <div>
          <header className={`relative overflow-hidden rounded-3xl bg-gradient-to-br ${t.hero} px-6 pt-6 text-white shadow-xl shadow-slate-900/10 ${stats ? "pb-16" : "pb-6"}`}>
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 opacity-30 [background-image:radial-gradient(circle_at_1px_1px,rgba(255,255,255,0.6)_1px,transparent_0)] [background-size:22px_22px] [mask-image:linear-gradient(to_bottom_left,black,transparent_70%)]"
            />
            <div aria-hidden="true" className="pointer-events-none absolute -right-16 -top-20 h-72 w-72 rounded-full bg-white/20 blur-3xl" />
            <div aria-hidden="true" className="pointer-events-none absolute -bottom-24 left-1/3 h-60 w-60 rounded-full bg-black/10 blur-3xl" />
            <div className="relative flex flex-wrap items-start justify-between gap-4">
              <div className="flex items-center gap-4">
                <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-white/15 shadow-inner ring-1 ring-white/30 backdrop-blur-sm">
                  <Icon className="h-7 w-7" aria-hidden="true" />
                </span>
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-white/70">{eyebrow}</p>
                  <h1 className="text-2xl font-bold tracking-tight">{title}</h1>
                  <p className="mt-1 max-w-xl text-sm text-white/80">{subtitle}</p>
                </div>
              </div>
              {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
            </div>
            {hero ? <div className="relative mt-5">{hero}</div> : null}
          </header>
          {stats ? <div className="relative z-10 -mt-10 px-3 sm:px-5">{stats}</div> : null}
        </div>
        {children}
      </div>
    </div>
  )
}

const BTN_BASE = "inline-flex items-center justify-center gap-2 rounded-xl text-sm font-semibold transition-all duration-150 focus-visible:outline-none focus-visible:ring-4 disabled:cursor-not-allowed disabled:opacity-50"

/** Buttons that sit on the hero: frosted glass, or solid white for the main action. */
export function HeroButton({ variant = "glass", className = "", ...props }) {
  const v =
    variant === "solid"
      ? "bg-white text-slate-900 shadow-lg shadow-black/10 hover:bg-white/90 focus-visible:ring-white/40"
      : "bg-white/15 text-white ring-1 ring-white/30 backdrop-blur-sm hover:bg-white/25 focus-visible:ring-white/30"
  return <button type="button" className={`${BTN_BASE} px-3.5 py-2 ${v} ${className}`} {...props} />
}

/** Buttons on white surfaces. */
export function Btn({ variant = "soft", size = "md", className = "", ...props }) {
  const v = {
    primary: "bg-gradient-to-br from-indigo-600 to-violet-600 text-white shadow-md shadow-indigo-600/25 hover:brightness-110 focus-visible:ring-indigo-500/30",
    success: "bg-gradient-to-br from-emerald-500 to-emerald-600 text-white shadow-md shadow-emerald-600/25 hover:brightness-110 focus-visible:ring-emerald-500/30",
    danger: "bg-gradient-to-br from-rose-500 to-red-600 text-white shadow-md shadow-red-600/25 hover:brightness-110 focus-visible:ring-red-500/30",
    soft: "bg-white text-slate-700 ring-1 ring-slate-200 shadow-sm hover:bg-slate-50 focus-visible:ring-slate-300/50",
    ghost: "text-slate-500 hover:bg-slate-100 hover:text-slate-800 focus-visible:ring-slate-300/50",
    ghostDanger: "text-slate-500 hover:bg-red-50 hover:text-red-600 focus-visible:ring-red-300/50",
  }[variant]
  const s = size === "sm" ? "px-3 py-1.5 text-xs" : "px-4 py-2"
  return <button type="button" className={`${BTN_BASE} ${s} ${v} ${className}`} {...props} />
}

/* ------------------------------------------------------------------ building blocks */

/** A number that doubles as a filter. Pass `onClick` to make it one. */
export function StatCard({ label, value, hint, accent = "slate", icon: Icon, active, onClick, pulse }) {
  const t = tone(accent)
  const Tag = onClick ? "button" : "div"
  return (
    <Tag
      type={onClick ? "button" : undefined}
      onClick={onClick}
      aria-pressed={onClick ? Boolean(active) : undefined}
      className={`group relative overflow-hidden rounded-2xl bg-white p-4 text-left shadow-lg shadow-slate-900/5 transition-all duration-200 ${
        onClick ? "hover:-translate-y-0.5 hover:shadow-xl hover:shadow-slate-900/10" : ""
      } ${active ? `ring-2 ${t.ring}` : "ring-1 ring-slate-900/5"}`}
    >
      <span aria-hidden="true" className={`pointer-events-none absolute -right-7 -top-7 h-24 w-24 rounded-full bg-gradient-to-br opacity-[0.13] transition-opacity group-hover:opacity-20 ${t.tile}`} />
      <div className="relative flex items-center gap-3.5">
        <span className={`relative flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br text-white shadow-md ${t.tile} ${t.glow}`}>
          <Icon className="h-5 w-5" aria-hidden="true" />
          {pulse ? <span className={`absolute -right-1 -top-1 h-3 w-3 animate-pulse rounded-full ring-2 ring-white ${t.dot}`} /> : null}
        </span>
        <span className="min-w-0">
          {value === undefined ? <Bar className="h-7 w-12" /> : <span className="block text-[28px] font-bold leading-none tracking-tight tabular-nums text-slate-900">{value ?? "–"}</span>}
          <span className="mt-1.5 block truncate text-xs font-medium text-slate-500">{label}</span>
          {hint ? <span className="block truncate text-[11px] text-slate-400">{hint}</span> : null}
        </span>
      </div>
    </Tag>
  )
}

/** The grid the stat cards sit in. */
export function StatGrid({ children, cols = 4 }) {
  const c = cols === 3 ? "lg:grid-cols-3" : "lg:grid-cols-4"
  return <div className={`grid grid-cols-2 gap-3 ${c}`}>{children}</div>
}

/** A raised white surface. */
export function Panel({ className = "", children, ...rest }) {
  return (
    <section className={`${panelCls} ${className}`} {...rest}>
      {children}
    </section>
  )
}

/** The strip at the top of a panel: what it shows, and its count. */
export function PanelHeader({ title, count, right }) {
  return (
    <div className="flex items-center justify-between gap-3 border-b border-slate-100 px-5 py-3.5">
      <div className="flex items-center gap-2.5">
        <h2 className="text-sm font-semibold text-slate-900">{title}</h2>
        {count !== undefined ? <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-semibold tabular-nums text-slate-600">{count}</span> : null}
      </div>
      {right}
    </div>
  )
}

/** Search and filters, on one raised bar. */
export function Toolbar({ children }) {
  return <div className="flex flex-wrap items-center gap-2 rounded-2xl bg-white p-2 shadow-sm ring-1 ring-slate-900/5">{children}</div>
}

export function SearchField({ value, onChange, placeholder }) {
  return (
    <div className="relative min-w-[220px] flex-1">
      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" aria-hidden="true" />
      <input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} aria-label={placeholder} className={`${fieldCls} w-full pl-9`} />
    </div>
  )
}

/** Segmented tabs. Each tab: { key, label, icon?, badge? }. */
export function Tabs({ tabs, value, onChange, accent = "indigo" }) {
  const t = tone(accent)
  return (
    <div role="tablist" className="inline-flex gap-1 rounded-2xl bg-white p-1 shadow-sm ring-1 ring-slate-900/5">
      {tabs.map((x) => {
        const active = x.key === value
        const Icon = x.icon
        return (
          <button
            key={x.key}
            role="tab"
            type="button"
            aria-selected={active}
            onClick={() => onChange(x.key)}
            className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-sm font-semibold transition-all duration-200 ${
              active ? `bg-gradient-to-br text-white shadow-md ${t.tile} ${t.glow}` : "text-slate-600 hover:bg-slate-50 hover:text-slate-900"
            }`}
          >
            {Icon ? <Icon className="h-4 w-4" aria-hidden="true" /> : null}
            {x.label}
            {x.badge > 0 ? <span className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold ${active ? "bg-white/25 text-white" : "bg-red-600 text-white"}`}>{x.badge > 99 ? "99+" : x.badge}</span> : null}
          </button>
        )
      })}
    </div>
  )
}

/** A small coloured label. Pass the colour classes in `className`. */
export function Pill({ className = "", children }) {
  return <span className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ${className}`}>{children}</span>
}

export function EmptyState({ icon: Icon, title, text, accent = "indigo" }) {
  const t = tone(accent)
  return (
    <div className="flex flex-col items-center gap-3 px-6 py-16 text-center">
      <span className="relative flex h-20 w-20 items-center justify-center">
        <span aria-hidden="true" className={`absolute inset-0 rounded-3xl bg-gradient-to-br opacity-10 ${t.tile}`} />
        <span aria-hidden="true" className="absolute inset-2 rounded-2xl bg-white shadow-sm ring-1 ring-slate-900/5" />
        <Icon className={`relative h-8 w-8 ${t.text}`} aria-hidden="true" />
      </span>
      <p className="text-base font-semibold text-slate-800">{title}</p>
      {text ? <p className="max-w-xs text-sm leading-relaxed text-slate-500">{text}</p> : null}
    </div>
  )
}

export function Pager({ page, pages, total, noun = "items", onPage }) {
  if (pages <= 1) return null
  const btn = "rounded-xl bg-white p-2 text-slate-600 ring-1 ring-slate-200 transition hover:bg-slate-50 disabled:opacity-40"
  return (
    <div className="flex items-center justify-between border-t border-slate-100 px-5 py-3 text-sm text-slate-500">
      <span>
        Page <b className="font-semibold text-slate-700">{page}</b> of {pages} · {total} {noun}
      </span>
      <div className="flex gap-1.5">
        <button type="button" disabled={page <= 1} onClick={() => onPage(page - 1)} className={btn} aria-label="Previous page">
          <ChevronLeft className="h-4 w-4" />
        </button>
        <button type="button" disabled={page >= pages} onClick={() => onPage(page + 1)} className={btn} aria-label="Next page">
          <ChevronRight className="h-4 w-4" />
        </button>
      </div>
    </div>
  )
}

/** Initials in a gradient disc, tinted by the name so one person keeps one colour. */
const AVATARS = [
  "from-indigo-500 to-violet-500",
  "from-emerald-500 to-teal-500",
  "from-amber-500 to-orange-500",
  "from-sky-500 to-blue-500",
  "from-pink-500 to-rose-500",
  "from-slate-500 to-slate-700",
]
export function Avatar({ name = "", size = "h-10 w-10" }) {
  const initials = String(name).trim().split(/\s+/).map((w) => w[0]).filter(Boolean).slice(0, 2).join("").toUpperCase() || "?"
  const hash = [...String(name)].reduce((a, c) => a + c.charCodeAt(0), 0)
  return (
    <span className={`flex ${size} shrink-0 items-center justify-center rounded-full bg-gradient-to-br text-xs font-bold text-white shadow-sm ring-2 ring-white ${AVATARS[hash % AVATARS.length]}`}>
      {initials}
    </span>
  )
}

/** Five stars, `value` of them filled. */
export function Stars({ value, size = "h-3.5 w-3.5" }) {
  if (!value) return null
  return (
    <span className="inline-flex items-center gap-0.5" aria-label={`${value} out of 5`}>
      {[1, 2, 3, 4, 5].map((n) => (
        <Star key={n} className={`${size} ${n <= value ? "fill-amber-400 text-amber-400" : "fill-slate-100 text-slate-200"}`} />
      ))}
    </span>
  )
}

/* ------------------------------------------------------------------ loading placeholders */

/** A shimmering block. Pass the size and shape with className. */
export function Bar({ className = "" }) {
  return <div aria-hidden="true" className={`animate-pulse rounded-md bg-slate-200/70 ${className}`} />
}

/** `rows` copies of one row skeleton, inside the list element the real rows use. */
export function SkeletonList({ row: Row, rows = 5 }) {
  return (
    <ul className="divide-y divide-slate-100" aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }).map((_, i) => (
        <Row key={i} />
      ))}
    </ul>
  )
}

export function TicketRowSkeleton() {
  return (
    <li className="flex" aria-hidden="true">
      <span className="w-1 shrink-0 bg-slate-200" />
      <div className="flex min-w-0 flex-1 items-start gap-3.5 px-5 py-4">
        <Bar className="h-11 w-11 shrink-0 !rounded-full" />
        <div className="min-w-0 flex-1 space-y-2.5">
          <div className="flex items-center gap-2">
            <Bar className="h-4 w-2/5" />
            <Bar className="h-3 w-14" />
          </div>
          <Bar className="h-3.5 w-4/5" />
          <Bar className="h-3 w-1/3" />
        </div>
        <Bar className="h-6 w-20 shrink-0 !rounded-full" />
      </div>
    </li>
  )
}

export function SafetyRowSkeleton() {
  return (
    <li className="flex" aria-hidden="true">
      <span className="w-1 shrink-0 bg-slate-200" />
      <div className="min-w-0 flex-1 space-y-3.5 p-5">
        <div className="flex flex-wrap items-center gap-2">
          <Bar className="h-6 w-24 !rounded-full" />
          <Bar className="h-4 w-32" />
          <Bar className="h-4 w-24" />
          <span className="ml-auto flex items-center gap-2">
            <Bar className="h-6 w-16 !rounded-full" />
            <Bar className="h-6 w-16 !rounded-full" />
          </span>
        </div>
        <div className="space-y-2">
          <Bar className="h-3.5 w-full" />
          <Bar className="h-3.5 w-3/4" />
        </div>
        <div className="flex items-center gap-4">
          <Bar className="h-3 w-16" />
          <Bar className="h-3 w-20" />
          <Bar className="h-3 w-24" />
        </div>
        <div className="flex items-center gap-2 border-t border-slate-100 pt-3.5">
          <Bar className="h-9 w-28 !rounded-xl" />
          <Bar className="h-9 w-24 !rounded-xl" />
          <Bar className="h-9 w-32 !rounded-xl" />
          <Bar className="ml-auto h-9 w-20 !rounded-xl" />
        </div>
      </div>
    </li>
  )
}

export function MessageRowSkeleton() {
  return (
    <li className="flex gap-3.5 p-5" aria-hidden="true">
      <Bar className="h-11 w-11 shrink-0 !rounded-full" />
      <div className="min-w-0 flex-1 space-y-3">
        <div className="flex flex-wrap items-center gap-3">
          <Bar className="h-4 w-28" />
          <Bar className="h-3.5 w-20" />
          <Bar className="h-6 w-16 !rounded-full" />
          <Bar className="ml-auto h-3 w-16" />
        </div>
        <div className="flex items-center gap-4">
          <Bar className="h-3 w-36" />
          <Bar className="h-3 w-24" />
        </div>
        <div className="space-y-2">
          <Bar className="h-3.5 w-full" />
          <Bar className="h-3.5 w-5/6" />
        </div>
        <div className="flex items-center gap-2 pt-1">
          <Bar className="h-9 w-36 !rounded-xl" />
          <Bar className="h-9 w-24 !rounded-xl" />
        </div>
      </div>
    </li>
  )
}

/** Emergency Contacts: the six cards and the phone preview. */
export function EmergencySkeleton() {
  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_24rem]" aria-busy="true" aria-label="Loading">
      <div className="grid gap-4 sm:grid-cols-2">
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className={`${panelCls} space-y-4 p-5`}>
            <div className="flex items-center gap-3.5">
              <Bar className="h-12 w-12 !rounded-2xl" />
              <div className="flex-1 space-y-2">
                <Bar className="h-4 w-1/2" />
                <Bar className="h-3 w-3/4" />
              </div>
            </div>
            <Bar className="h-12 w-full !rounded-xl" />
          </div>
        ))}
      </div>
      <div className={`${panelCls} flex justify-center p-6`}>
        <Bar className="h-[30rem] w-60 !rounded-[2.5rem]" />
      </div>
    </div>
  )
}

/** Reviews: one review card. */
export function ReviewRowSkeleton() {
  return (
    <li className="p-5" aria-hidden="true">
      <div className="flex gap-3.5">
        <Bar className="h-11 w-11 shrink-0 !rounded-full" />
        <div className="min-w-0 flex-1 space-y-3">
          <div className="flex items-center gap-3">
            <Bar className="h-4 w-28" />
            <Bar className="h-3.5 w-24" />
            <Bar className="ml-auto h-3 w-16" />
          </div>
          <Bar className="h-3.5 w-full" />
          <Bar className="h-3.5 w-2/3" />
          <div className="flex items-center gap-2">
            <Bar className="h-6 w-28 !rounded-full" />
            <Bar className="h-6 w-20 !rounded-full" />
          </div>
        </div>
      </div>
    </li>
  )
}

/** Reviews: the rating summary card. */
export function RatingSummarySkeleton() {
  return (
    <div className={`${panelCls} space-y-4 p-6`} aria-hidden="true">
      <div className="flex items-end gap-4">
        <Bar className="h-16 w-24" />
        <div className="space-y-2">
          <Bar className="h-4 w-24" />
          <Bar className="h-3 w-32" />
        </div>
      </div>
      {Array.from({ length: 5 }).map((_, i) => (
        <div key={i} className="flex items-center gap-3">
          <Bar className="h-3 w-8" />
          <Bar className="h-3 flex-1 !rounded-full" />
          <Bar className="h-3 w-8" />
        </div>
      ))}
    </div>
  )
}

/** FAQs: the category list and the question cards. */
export function FaqSkeleton() {
  return (
    <div className="grid items-start gap-6 lg:grid-cols-[19rem_minmax(0,1fr)]" aria-busy="true" aria-label="Loading">
      <div className={`${panelCls} space-y-2 p-3`}>
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="flex items-center gap-3 rounded-2xl p-2.5">
            <Bar className="h-10 w-10 !rounded-xl" />
            <div className="flex-1 space-y-2">
              <Bar className="h-3.5 w-2/3" />
              <Bar className="h-3 w-1/3" />
            </div>
          </div>
        ))}
      </div>
      <div className="space-y-4">
        <div className={`${panelCls} p-4`}>
          <Bar className="h-11 w-full !rounded-xl" />
        </div>
        {Array.from({ length: 3 }).map((_, i) => (
          <div key={i} className={`${panelCls} space-y-3 p-5`}>
            <Bar className="h-11 w-full !rounded-xl" />
            <Bar className="h-24 w-full !rounded-xl" />
          </div>
        ))}
      </div>
    </div>
  )
}
