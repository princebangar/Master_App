import { useCallback, useEffect, useState } from "react"
import { Loader2, RefreshCw } from "lucide-react"
import { errText } from "../api"

/** Loads one thing for a page: { data, setData, loading, error, reload }. `fetcher` must be stable. */
export function useLoad(fetcher, failText) {
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")

  const reload = useCallback(async () => {
    setLoading(true)
    setError("")
    try {
      setData(await fetcher())
    } catch (err) {
      setError(errText(err, failText))
    } finally {
      setLoading(false)
    }
  }, [fetcher, failText])

  useEffect(() => { reload() }, [reload])

  return { data, setData, loading, error, reload }
}

export function PageHeader({ icon: Icon, title, description, action }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="flex items-center gap-3">
        {Icon && <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-slate-900 text-white"><Icon className="h-5 w-5" /></span>}
        <div>
          <h1 className="text-xl font-bold text-slate-900 lg:text-2xl">{title}</h1>
          {description && <p className="mt-0.5 max-w-3xl text-sm text-slate-500">{description}</p>}
        </div>
      </div>
      {action}
    </div>
  )
}

export function RefreshButton({ loading, onClick, label = "Refresh" }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={loading}
      className="inline-flex items-center gap-2 rounded-lg border border-neutral-300 bg-white px-3 py-1.5 text-sm text-neutral-800 hover:bg-neutral-100 disabled:opacity-50"
    >
      <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} /> {label}
    </button>
  )
}

export function Panel({ className = "", children }) {
  return <div className={`rounded-xl border border-slate-200 bg-white p-4 shadow-sm ${className}`}>{children}</div>
}

/** The loading and error states of a page; renders `children()` only once there is data. */
export function LoadState({ data, loading, error, reload, children }) {
  if (data) {
    return (
      <>
        {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
        {children()}
      </>
    )
  }
  if (loading) {
    return <Panel className="flex items-center gap-2 text-sm text-neutral-500"><Loader2 className="h-4 w-4 animate-spin" /> Loading</Panel>
  }
  return (
    <Panel className="flex flex-col items-start gap-3">
      <p className="text-sm text-red-600">{error}</p>
      <RefreshButton onClick={reload} label="Try again" />
    </Panel>
  )
}
