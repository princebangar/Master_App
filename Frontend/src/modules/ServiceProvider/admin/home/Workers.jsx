import { useCallback, useEffect, useState } from "react"
import { useNavigate, useParams } from "react-router-dom"
import { Check, ExternalLink, FileText, Loader2, UserRound, X } from "lucide-react"
import { toast } from "sonner"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@food/components/ui/dialog"
import { confirmDialog } from "@/core/components/confirm/confirmDialog"
import { svAdmin, apiError } from "./api"
import { Card, Field, ListState, PageHeader, btnGhost, btnPrimary, inputCls } from "./common"

/*
 * Workers: the people who go to the customer's address. A worker signs up in the Partner app, picks the services they give and
 * uploads the documents the Settings page asks for. Here the admin checks each document on its own (so only a bad one is sent
 * again), then approves, turns the application away, or later suspends. The admin can also change which services a worker gives.
 */

const TABS = [
  { key: "pending", label: "Waiting" },
  { key: "approved", label: "Approved" },
  { key: "rejected", label: "Turned away" },
  { key: "suspended", label: "Suspended" },
  { key: "", label: "All" },
]
const BADGE = {
  pending: "bg-amber-50 text-amber-700", approved: "bg-emerald-50 text-emerald-700", rejected: "bg-red-50 text-red-700",
  suspended: "bg-slate-200 text-slate-700", deactivated: "bg-slate-100 text-slate-500",
}
const DOC_BADGE = { pending: "bg-amber-50 text-amber-700", approved: "bg-emerald-50 text-emerald-700", rejected: "bg-red-50 text-red-700" }
const when = (d) => (d ? new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "—")
const isPdf = (url) => /\.pdf(\?|$)/i.test(url || "")

function ReasonDialog({ open, title, confirmLabel, onClose, onConfirm }) {
  const [reason, setReason] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  useEffect(() => { if (open) { setReason(""); setError("") } }, [open])
  const go = async (e) => {
    e.preventDefault()
    if (busy) return
    if (reason.trim().length < 3) return setError("Write a reason (at least 3 characters). The worker will see it.")
    setBusy(true)
    setError("")
    try { await onConfirm(reason.trim()) } catch (err) { setError(apiError(err, "Could not do that. Please try again.")) } finally { setBusy(false) }
  }
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o && !busy) onClose() }}>
      <DialogContent className="max-w-md bg-white p-6 sm:p-7">
        <DialogHeader className="mb-4 pr-8"><DialogTitle>{title}</DialogTitle></DialogHeader>
        <form onSubmit={go} className="space-y-4">
          <Field label="Reason"><textarea autoFocus rows={3} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} className={inputCls} placeholder="e.g. The photo is blurry" /></Field>
          {error ? <p role="alert" className="text-sm text-red-600">{error}</p> : null}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={onClose} disabled={busy} className={btnGhost}>Cancel</button>
            <button type="submit" disabled={busy || reason.trim().length < 3} title={reason.trim().length < 3 ? "Write a reason first (at least 3 characters)" : undefined} className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-red-600 text-white text-sm font-medium hover:bg-red-700 disabled:opacity-60 disabled:cursor-not-allowed">
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}{confirmLabel}
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function ServicesEditor({ worker, onSaved }) {
  const [groups, setGroups] = useState([])
  const [picked, setPicked] = useState(worker.serviceIds)
  const [saving, setSaving] = useState(false)
  useEffect(() => setPicked(worker.serviceIds), [worker.id, worker.serviceIds])
  useEffect(() => {
    Promise.all([svAdmin.categories.list({ limit: 200 }), svAdmin.services.list({ limit: 200 })]).then(([c, s]) => {
      const cats = c?.data?.data?.categories || []
      const svcs = s?.data?.data?.services || []
      setGroups(cats.map((cat) => ({ ...cat, services: svcs.filter((x) => x.categoryId === cat.id) })).filter((g) => g.services.length))
    }).catch(() => {})
  }, [])
  const toggle = (id) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]))
  const changed = picked.length !== worker.serviceIds.length || picked.some((x) => !worker.serviceIds.includes(x))
  const save = async () => {
    if (saving) return
    setSaving(true)
    try {
      const res = await svAdmin.workers.setServices(worker.id, picked)
      toast.success("Services updated")
      onSaved(res?.data?.data?.worker)
    } catch (err) { toast.error(apiError(err, "Could not update the services.")) } finally { setSaving(false) }
  }
  return (
    <div className="space-y-3">
      {groups.length === 0 ? <p className="text-sm text-slate-500">No services in the catalogue yet.</p> : groups.map((g) => (
        <div key={g.id}>
          <div className="text-xs font-medium text-slate-500 mb-1">{g.name}</div>
          <div className="flex flex-wrap gap-2">
            {g.services.map((s) => (
              <label key={s.id} className={`px-3 py-1.5 rounded-full border text-sm cursor-pointer ${picked.includes(s.id) ? "bg-slate-900 text-white border-slate-900" : "bg-white text-slate-700 border-slate-300"}`}>
                <input type="checkbox" className="sr-only" checked={picked.includes(s.id)} onChange={() => toggle(s.id)} />{s.name}
              </label>
            ))}
          </div>
        </div>
      ))}
      {changed ? <button type="button" onClick={save} disabled={saving} className={btnPrimary}>{saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null} Save services</button> : null}
    </div>
  )
}

function WorkerDialog({ id, onClose, onChanged }) {
  const [worker, setWorker] = useState(null)
  const [error, setError] = useState("")
  const [busy, setBusy] = useState("")
  const [reasonFor, setReasonFor] = useState(null) // { kind: 'reject' | 'suspend' | 'doc', key? }

  const load = useCallback(async () => {
    setError("")
    try { setWorker((await svAdmin.workers.get(id))?.data?.data?.worker) } catch (err) { setError(apiError(err, "Could not load this worker.")) }
  }, [id])
  useEffect(() => { setWorker(null); if (id) load() }, [id, load])

  const run = async (name, fn, okText) => {
    if (busy) return
    setBusy(name)
    try {
      const res = await fn()
      setWorker(res?.data?.data?.worker || worker)
      toast.success(okText)
      onChanged()
    } catch (err) { toast.error(apiError(err, "Could not do that. Please try again.")) } finally { setBusy("") }
  }

  const w = worker
  const open = Boolean(id)
  const openApp = w && (w.status === "pending" || w.status === "rejected")
  const rejectedDocs = (w?.documents || []).filter((d) => d.status === "rejected")

  return (
    <>
      <Dialog open={open} onOpenChange={(o) => { if (!o && !busy) onClose() }}>
        <DialogContent className="max-w-3xl bg-white p-6 sm:p-7 max-h-[92vh] overflow-y-auto">
          <DialogHeader className="mb-4 pr-8"><DialogTitle>{w ? w.name : "Worker"}</DialogTitle></DialogHeader>
          {error ? <div className="py-6 text-center"><p className="text-sm text-red-600 mb-3">{error}</p><button type="button" onClick={load} className={btnGhost}>Try again</button></div>
            : !w ? <div className="py-10 flex justify-center"><Loader2 className="h-6 w-6 animate-spin text-slate-400" /></div> : (
            <div className="space-y-5">
              <div className="flex items-start gap-4">
                <div className="h-20 w-20 rounded-xl border border-slate-200 bg-slate-50 overflow-hidden flex items-center justify-center shrink-0">
                  {w.profilePhoto ? <img src={w.profilePhoto} alt="" className="h-full w-full object-cover" /> : <UserRound className="h-8 w-8 text-slate-300" />}
                </div>
                <div className="text-sm space-y-0.5 min-w-0">
                  <div className="flex items-center gap-2"><span className="font-semibold text-slate-900 text-base">{w.name}</span><span className={`px-2 py-0.5 rounded-full text-xs ${BADGE[w.status] || ""}`}>{w.status}</span></div>
                  <div className="text-slate-600">{w.phone}{w.email ? ` · ${w.email}` : ""}</div>
                  <div className="text-slate-600">{[w.address, w.city].filter(Boolean).join(", ") || "No address"}</div>
                  <div className="text-slate-500">Applied {when(w.createdAt)}{w.approvedAt ? ` · approved ${when(w.approvedAt)}` : ""}</div>
                  {w.ratingCount || w.cancelCount ? <div className="text-slate-500">{w.ratingCount ? `Rating ${w.rating} (${w.ratingCount})` : "No ratings yet"} · {w.cancelCount || 0} job{w.cancelCount === 1 ? "" : "s"} given back</div> : null}
                  {w.status === "rejected" && w.rejectionReason ? <div className="text-red-600">Turned away: {w.rejectionReason}</div> : null}
                  {w.status === "suspended" && w.suspendedReason ? <div className="text-slate-700">Suspended: {w.suspendedReason}</div> : null}
                </div>
              </div>

              <section>
                <h3 className="font-semibold text-slate-900 mb-2">Bank details</h3>
                {w.bank ? (
                  <div className="border border-slate-200 rounded-xl p-3 text-sm grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1">
                    <div><span className="text-slate-500">Account holder </span><span className="text-slate-900">{w.bank.holderName}</span></div>
                    <div><span className="text-slate-500">Account number </span><span className="text-slate-900">{"•••• " + w.bank.accountNumberLast4}</span></div>
                    <div><span className="text-slate-500">IFSC </span><span className="text-slate-900">{w.bank.ifsc}</span></div>
                    <div><span className="text-slate-500">UPI </span><span className="text-slate-900">{w.bank.upiId || "—"}</span></div>
                  </div>
                ) : <p className="text-sm text-slate-500">The worker has not added bank details yet.</p>}
              </section>

              <section>
                <h3 className="font-semibold text-slate-900 mb-2">Documents</h3>
                {w.documents.length === 0 ? <p className="text-sm text-slate-500">No documents were asked for.</p> : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {w.documents.map((d) => (
                      <div key={d.key} className="border border-slate-200 rounded-xl p-3 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-sm text-slate-900">{d.label || d.key}</span>
                          <span className={`px-2 py-0.5 rounded-full text-xs ${DOC_BADGE[d.status] || ""}`}>{d.status}</span>
                        </div>
                        <a href={d.url || "#"} target="_blank" rel="noreferrer" className="block h-36 rounded-lg border border-slate-200 bg-slate-50 overflow-hidden">
                          {isPdf(d.url) || !d.url ? <div className="h-full flex items-center justify-center text-slate-400"><FileText className="h-8 w-8" /></div> : <img src={d.url} alt={d.label} className="h-full w-full object-contain" />}
                        </a>
                        {d.status === "rejected" && d.rejectionReason ? <p className="text-xs text-red-600">{d.rejectionReason}</p> : null}
                        <div className="flex items-center justify-between">
                          {d.url ? <a href={d.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-800"><ExternalLink className="h-3 w-3" />Open</a> : <span />}
                          {openApp ? (
                            <div className="flex gap-1">
                              <button type="button" disabled={Boolean(busy) || d.status === "approved"} onClick={() => run(`ok-${d.key}`, () => svAdmin.workers.approveDoc(w.id, d.key), "Document accepted")} className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs text-emerald-700 hover:bg-emerald-50 disabled:opacity-40"><Check className="h-3 w-3" />Accept</button>
                              <button type="button" disabled={Boolean(busy) || d.status === "rejected"} onClick={() => setReasonFor({ kind: "doc", key: d.key, label: d.label || d.key })} className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs text-red-600 hover:bg-red-50 disabled:opacity-40"><X className="h-3 w-3" />Turn away</button>
                            </div>
                          ) : null}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              <section>
                <h3 className="font-semibold text-slate-900 mb-2">Services this worker gives</h3>
                <ServicesEditor worker={w} onSaved={(nw) => { if (nw) setWorker(nw); onChanged() }} />
              </section>

              <div className="flex flex-wrap justify-end gap-2 pt-2 border-t border-slate-100">
                {openApp ? (
                  <>
                    {w.status === "pending" ? <button type="button" disabled={Boolean(busy)} onClick={() => setReasonFor({ kind: "reject" })} className="px-4 py-2 rounded-lg border border-red-200 text-red-600 text-sm hover:bg-red-50 disabled:opacity-60">Turn away application</button> : null}
                    <button type="button" disabled={Boolean(busy) || rejectedDocs.length > 0} title={rejectedDocs.length ? "A document is turned away: wait for the worker to send it again" : ""}
                      onClick={() => run("approve", () => svAdmin.workers.approve(w.id), "Worker approved")} className={btnPrimary}>
                      {busy === "approve" ? <Loader2 className="h-4 w-4 animate-spin" /> : null}Approve worker
                    </button>
                  </>
                ) : null}
                {w.status === "approved" ? <button type="button" disabled={Boolean(busy)} onClick={() => setReasonFor({ kind: "suspend" })} className="px-4 py-2 rounded-lg border border-slate-300 text-slate-700 text-sm hover:bg-slate-50 disabled:opacity-60">Suspend</button> : null}
                {w.status === "suspended" ? (
                  <button type="button" disabled={Boolean(busy)} className={btnPrimary} onClick={async () => { if (await confirmDialog(`Let ${w.name} take jobs again?`)) run("reactivate", () => svAdmin.workers.reactivate(w.id), "Worker reactivated") }}>Reactivate</button>
                ) : null}
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <ReasonDialog open={Boolean(reasonFor)} onClose={() => setReasonFor(null)}
        title={reasonFor?.kind === "doc" ? `Turn away: ${reasonFor.label}` : reasonFor?.kind === "suspend" ? "Suspend this worker" : "Turn away this application"}
        confirmLabel={reasonFor?.kind === "suspend" ? "Suspend" : "Turn away"}
        onConfirm={async (reason) => {
          const r = reasonFor
          const res = r.kind === "doc" ? await svAdmin.workers.rejectDoc(w.id, r.key, reason) : r.kind === "suspend" ? await svAdmin.workers.suspend(w.id, reason) : await svAdmin.workers.reject(w.id, reason)
          setWorker(res?.data?.data?.worker || w)
          setReasonFor(null)
          toast.success(r.kind === "doc" ? "Document turned away" : r.kind === "suspend" ? "Worker suspended" : "Application turned away")
          onChanged()
        }} />
    </>
  )
}

export default function Workers() {
  const [rows, setRows] = useState([])
  const [counts, setCounts] = useState({})
  // the status tab is the URL (/admin/sp/workers/<status>), so the sidebar submenu and the tabs are the same thing
  const { status } = useParams()
  const navigate = useNavigate()
  const tab = status === undefined ? "pending" : status === "all" ? "" : status
  const setTab = (k) => navigate(`/admin/sp/workers/${k || "all"}`)
  const [search, setSearch] = useState("")
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const [openId, setOpenId] = useState("")

  const load = useCallback(async () => {
    setLoading(true)
    setError("")
    try {
      const res = await svAdmin.workers.list({ status: tab || undefined, search: search.trim() || undefined, limit: 100 })
      setRows(res?.data?.data?.workers || [])
      setCounts(res?.data?.data?.counts || {})
    } catch (err) { setError(apiError(err, "Could not load the workers.")) } finally { setLoading(false) }
  }, [tab, search])

  useEffect(() => { const t = setTimeout(load, 250); return () => clearTimeout(t) }, [load])

  return (
    <div className="p-4 lg:p-6 space-y-4">
      <PageHeader title="Workers" subtitle="People who sign up in the Partner app to give services. Check their documents, approve them, and choose which services they give." />
      <div className="flex flex-wrap items-center gap-3">
        <div className="inline-flex rounded-lg border border-slate-200 overflow-hidden">
          {TABS.map((t) => (
            <button key={t.key} type="button" onClick={() => setTab(t.key)} className={`px-3 py-2 text-sm ${tab === t.key ? "bg-slate-900 text-white" : "bg-white text-slate-700 hover:bg-slate-50"}`}>
              {t.label}{t.key && counts[t.key] ? <span className={`ml-1.5 text-xs ${tab === t.key ? "text-slate-300" : "text-slate-400"}`}>{counts[t.key]}</span> : null}
            </button>
          ))}
        </div>
        <input type="text" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name or phone" className="px-3 py-2 w-64 border border-slate-300 rounded-lg text-sm bg-white" />
      </div>
      <Card>
        <ListState loading={loading} error={error} onRetry={load} empty={rows.length === 0} emptyText={search ? "No worker matches." : tab === "pending" ? "No applications are waiting." : "No workers here."}>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-slate-500">
                <tr>
                  <th className="text-left font-medium px-4 py-3">Worker</th>
                  <th className="text-left font-medium px-4 py-3">City</th>
                  <th className="text-left font-medium px-4 py-3">Services</th>
                  <th className="text-left font-medium px-4 py-3">Documents</th>
                  <th className="text-left font-medium px-4 py-3">Status</th>
                  <th className="text-left font-medium px-4 py-3">Applied</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((w) => {
                  const bad = w.documents.filter((d) => d.status === "rejected").length
                  return (
                    <tr key={w.id} onClick={() => setOpenId(w.id)} className="border-t border-slate-100 hover:bg-slate-50 cursor-pointer">
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-3">
                          <div className="h-10 w-10 rounded-full border border-slate-200 bg-slate-50 overflow-hidden flex items-center justify-center shrink-0">
                            {w.profilePhoto ? <img src={w.profilePhoto} alt="" className="h-full w-full object-cover" /> : <UserRound className="h-5 w-5 text-slate-300" />}
                          </div>
                          <div className="min-w-0"><div className="font-medium text-slate-900 truncate">{w.name}</div><div className="text-xs text-slate-500">{w.phone}</div></div>
                        </div>
                      </td>
                      <td className="px-4 py-3 text-slate-700">{w.city || "—"}</td>
                      <td className="px-4 py-3 text-slate-700 max-w-[14rem] truncate">{w.serviceNames.join(", ") || "—"}</td>
                      <td className="px-4 py-3 text-slate-700">{w.documents.length}{bad ? <span className="ml-1 text-red-600">({bad} turned away)</span> : null}</td>
                      <td className="px-4 py-3"><span className={`px-2 py-0.5 rounded-full text-xs ${BADGE[w.status] || ""}`}>{w.status}</span></td>
                      <td className="px-4 py-3 text-slate-500">{when(w.createdAt)}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </ListState>
      </Card>
      <WorkerDialog id={openId} onClose={() => setOpenId("")} onChanged={load} />
    </div>
  )
}
