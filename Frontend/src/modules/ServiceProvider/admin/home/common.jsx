import { Loader2, RefreshCw, Search } from "lucide-react"

/* Small pieces every home-services admin page shares, so the pages look and behave the same. */

export const inputCls = "w-full px-3 py-2.5 border border-slate-300 rounded-lg text-sm bg-white"
export const btnPrimary = "inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-slate-900 text-white text-sm font-medium hover:bg-slate-800 disabled:opacity-60"
export const btnGhost = "px-4 py-2 rounded-lg border border-slate-300 text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-60"

export const STATUS_FILTER = [
  { key: "", label: "All" },
  { key: "active", label: "Active" },
  { key: "inactive", label: "Inactive" },
]

export function Field({ label, hint, children }) {
  return (
    <div>
      <label className="block text-sm font-medium text-slate-700 mb-1">{label}</label>
      {children}
      {hint ? <p className="text-xs text-slate-500 mt-1">{hint}</p> : null}
    </div>
  )
}

export function PageHeader({ title, subtitle, action }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h1 className="text-xl font-semibold text-slate-900">{title}</h1>
        {subtitle ? <p className="text-sm text-slate-500 max-w-2xl">{subtitle}</p> : null}
      </div>
      {action}
    </div>
  )
}

export function Toolbar({ search, onSearch, status, onStatus, onRefresh, placeholder = "Search", children }) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <div className="relative">
        <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
        <input type="text" value={search} onChange={(e) => onSearch(e.target.value)} placeholder={placeholder}
          className="pl-9 pr-3 py-2 w-64 border border-slate-300 rounded-lg text-sm bg-white" />
      </div>
      <div className="inline-flex rounded-lg border border-slate-200 overflow-hidden">
        {STATUS_FILTER.map((s) => (
          <button key={s.key} type="button" onClick={() => onStatus(s.key)}
            className={`px-3 py-2 text-sm ${status === s.key ? "bg-slate-900 text-white" : "bg-white text-slate-700 hover:bg-slate-50"}`}>{s.label}</button>
        ))}
      </div>
      {children}
      <button type="button" onClick={onRefresh} className="p-2 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50" aria-label="Refresh">
        <RefreshCw className="h-4 w-4" />
      </button>
    </div>
  )
}

/** The four states every list needs: loading, error (with retry), empty, and the rows. */
export function ListState({ loading, error, onRetry, empty, emptyText, children }) {
  if (loading) return <div className="p-10 flex justify-center"><Loader2 className="h-6 w-6 animate-spin text-slate-400" /></div>
  if (error) {
    return (
      <div className="p-10 text-center">
        <p className="text-sm text-red-600 mb-3">{error}</p>
        <button type="button" onClick={onRetry} className={btnGhost}>Try again</button>
      </div>
    )
  }
  if (empty) return <div className="p-10 text-center text-sm text-slate-500">{emptyText}</div>
  return children
}

export const Card = ({ children }) => <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">{children}</div>
