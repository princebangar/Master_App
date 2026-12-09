import { useCallback, useEffect, useRef, useState } from "react"
import { useNavigate, useParams } from "react-router-dom"
import { ImagePlus, Loader2, X } from "lucide-react"
import { toast } from "sonner"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@food/components/ui/dialog"
import { svAdmin, apiError } from "./api"
import { Card, ListState, PageHeader, btnGhost, inputCls } from "./common"
import { API_BASE_URL } from "@food/api/config"
import useSupportLive from "./useSupportLive"

/*
 * Support tickets raised by customers and workers about home services (kept apart from the Food inbox).
 * The tab is the URL (/admin/sp/support/<tab>): open | in_progress | closed | refund | all. Open a ticket to read the
 * conversation, answer (an open ticket then becomes "in progress"), send or read photos, hand the ticket to one support admin,
 * change the priority, close or reopen it. New tickets and messages arrive live (socket); a slow refresh covers a dropped connection.
 */
const MAX_PHOTOS = 3
// an upload address can be relative to the API host (/api/v1/files/public/...): show it from there
const photoSrc = (u) => { try { return /^\//.test(u) ? new URL(u, API_BASE_URL).href : u } catch { return u } }
const TABS = [
  { key: "open", label: "Open" },
  { key: "in_progress", label: "In progress" },
  { key: "closed", label: "Closed" },
  { key: "refund", label: "Refund requests" },
  { key: "all", label: "All" },
]
const PRIORITIES = ["low", "medium", "high", "urgent"]
const STATUS_BADGE = { open: "bg-amber-50 text-amber-700", in_progress: "bg-blue-50 text-blue-700", closed: "bg-slate-200 text-slate-700" }
const PRIO_BADGE = { low: "bg-slate-100 text-slate-600", medium: "bg-slate-100 text-slate-700", high: "bg-orange-50 text-orange-700", urgent: "bg-red-50 text-red-700" }
const label = (s) => String(s || "").replace(/_/g, " ")
const time = (d) => (d ? new Date(d).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "numeric", minute: "2-digit" }) : "—")

function TicketDialog({ id, live, onClose, onChanged }) {
  const [t, setT] = useState(null)
  const [photos, setPhotos] = useState([])
  const [uploading, setUploading] = useState(false)
  const [admins, setAdmins] = useState([])
  const fileRef = useRef(null)
  const [error, setError] = useState("")
  const [text, setText] = useState("")
  const [busy, setBusy] = useState("")
  const bottom = useRef(null)
  const load = useCallback(async () => {
    setError("")
    try { setT((await svAdmin.tickets.get(id))?.data?.data?.ticket) } catch (err) { setError(apiError(err, "Could not load this ticket.")) }
  }, [id])
  useEffect(() => { setT(null); setText(""); setPhotos([]); if (id) load() }, [id, load])
  useEffect(() => {
    if (!id) return
    svAdmin.tickets.assignees().then((r) => setAdmins(r?.data?.data?.admins || [])).catch(() => {})
  }, [id])
  // a live change to this ticket: add the new message once, and take over status, priority and assignment
  useEffect(() => {
    if (!live || !id || live.ticket?.id !== id) return
    setT((cur) => {
      if (!cur) return cur
      const msgs = live.message && !cur.messages.some((m) => m.id === live.message.id) ? [...cur.messages, live.message] : cur.messages
      const { preview, messageCount, ...fields } = live.ticket
      return { ...cur, ...fields, messages: msgs }
    })
  }, [live, id])
  useEffect(() => { bottom.current?.scrollIntoView({ block: "end" }) }, [t?.messages?.length])

  const run = async (key, fn, okText) => {
    if (busy) return
    setBusy(key)
    try { const out = await fn(); setT(out?.data?.data?.ticket || t); toast.success(okText); onChanged() } catch (err) { toast.error(apiError(err, "Could not do that.")); await load() } finally { setBusy("") }
  }
  const send = (e) => {
    e.preventDefault()
    if ((!text.trim() && !photos.length) || uploading) return
    run("reply", async () => { const r = await svAdmin.tickets.reply(id, text.trim(), photos); setText(""); setPhotos([]); return r }, "Reply sent")
  }
  const pick = async (e) => {
    const files = Array.from(e.target.files || []).slice(0, MAX_PHOTOS - photos.length)
    e.target.value = ""
    if (!files.length) return
    setUploading(true)
    try {
      const urls = []
      for (const f of files) urls.push((await svAdmin.tickets.upload(f))?.data?.data?.url)
      setPhotos((p) => [...p, ...urls.filter(Boolean)].slice(0, MAX_PHOTOS))
    } catch (err) { toast.error(apiError(err, "Could not upload the photo.")) } finally { setUploading(false) }
  }

  return (
    <Dialog open={Boolean(id)} onOpenChange={(o) => { if (!o && !busy) onClose() }}>
      <DialogContent className="max-w-2xl bg-white p-6 sm:p-7 max-h-[90vh] overflow-y-auto">
        <DialogHeader className="mb-2 pr-8"><DialogTitle>{t ? `${t.number} · ${t.subject}` : "Ticket"}</DialogTitle></DialogHeader>
        {error ? <p role="alert" className="text-sm text-red-600">{error} <button type="button" onClick={load} className="underline">Try again</button></p> : null}
        {!t && !error ? <div className="p-8 flex justify-center"><Loader2 className="h-6 w-6 animate-spin text-slate-400" /></div> : null}
        {t ? (
          <div className="space-y-4 text-sm">
            <div className="flex flex-wrap items-center gap-2 text-slate-700">
              <span className={`px-2 py-0.5 rounded-full text-xs capitalize ${STATUS_BADGE[t.status] || ""}`}>{label(t.status)}</span>
              <span className="px-2 py-0.5 rounded-full text-xs bg-slate-100 text-slate-700 capitalize">{t.category}</span>
              <span>From the {t.raisedBy.type}: <span className="text-slate-900">{t.raisedBy.name || "—"}</span> {t.raisedBy.phone}</span>
              {t.bookingNumber ? <span>· Booking <span className="font-mono text-xs">{t.bookingNumber}</span></span> : null}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <label className="text-slate-600">Priority</label>
              <select value={t.priority} disabled={Boolean(busy)} onChange={(e) => run("prio", () => svAdmin.tickets.update(id, { priority: e.target.value }), "Priority changed")} className="px-2 py-1.5 border border-slate-300 rounded-lg text-sm bg-white capitalize">
                {PRIORITIES.map((p) => <option key={p} value={p}>{p}</option>)}
              </select>
              <div className="flex-1" />
              {t.status === "closed" ? (
                <button type="button" disabled={Boolean(busy)} onClick={() => run("status", () => svAdmin.tickets.update(id, { status: "open" }), "Ticket reopened")} className={btnGhost}>{busy === "status" ? "Working…" : "Reopen"}</button>
              ) : (
                <button type="button" disabled={Boolean(busy)} onClick={() => run("status", () => svAdmin.tickets.update(id, { status: "closed" }), "Ticket closed")} className={btnGhost}>{busy === "status" ? "Working…" : "Close ticket"}</button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <label className="text-slate-600">Assigned to</label>
              <select value={t.assignedTo?.id || ""} disabled={Boolean(busy)} onChange={(e) => run("assign", () => svAdmin.tickets.assign(id, e.target.value), e.target.value ? "Ticket assigned" : "Ticket unassigned")} className="px-2 py-1.5 border border-slate-300 rounded-lg text-sm bg-white">
                <option value="">Nobody yet</option>
                {t.assignedTo && !admins.some((a) => a.id === t.assignedTo.id) ? <option value={t.assignedTo.id}>{t.assignedTo.name}</option> : null}
                {admins.map((a) => <option key={a.id} value={a.id}>{a.name}{a.role ? ` · ${a.role}` : ""}</option>)}
              </select>
            </div>

            <div className="border border-slate-200 rounded-lg p-3 space-y-3 bg-slate-50 max-h-[45vh] overflow-y-auto">
              {t.messages.map((m) => (
                <div key={m.id} className={`flex ${m.by === "admin" ? "justify-end" : "justify-start"}`}>
                  <div className={`max-w-[80%] rounded-xl px-3 py-2 ${m.by === "admin" ? "bg-slate-900 text-white" : "bg-white border border-slate-200 text-slate-900"}`}>
                    {m.text ? <div className="whitespace-pre-wrap break-words">{m.text}</div> : null}
                    {m.attachments?.length ? (
                      <div className="flex flex-wrap gap-2 mt-1">
                        {m.attachments.map((u) => <a key={u} href={photoSrc(u)} target="_blank" rel="noreferrer"><img src={photoSrc(u)} alt="Attachment" loading="lazy" className="h-24 w-24 object-cover rounded-lg border border-slate-200 bg-white" /></a>)}
                      </div>
                    ) : null}
                    <div className={`text-[11px] mt-1 ${m.by === "admin" ? "text-slate-300" : "text-slate-500"}`}>{m.name || m.by} · {time(m.at)}</div>
                  </div>
                </div>
              ))}
              <div ref={bottom} />
            </div>

            {t.status === "closed" ? <p className="text-slate-500">This ticket is closed. Reopen it to answer.</p> : (
              <form onSubmit={send} className="space-y-2">
                {photos.length ? (
                  <div className="flex flex-wrap gap-2">
                    {photos.map((u) => (
                      <div key={u} className="relative">
                        <img src={photoSrc(u)} alt="To send" className="h-16 w-16 object-cover rounded-lg border border-slate-200" />
                        <button type="button" aria-label="Remove photo" onClick={() => setPhotos((p) => p.filter((x) => x !== u))} className="absolute -top-1.5 -right-1.5 h-5 w-5 rounded-full bg-slate-900 text-white flex items-center justify-center"><X className="h-3 w-3" /></button>
                      </div>
                    ))}
                  </div>
                ) : null}
                <div className="flex gap-2 items-end">
                <input ref={fileRef} type="file" accept="image/*" multiple className="hidden" onChange={pick} />
                <button type="button" aria-label="Add a photo" title="Add a photo" disabled={uploading || Boolean(busy) || photos.length >= MAX_PHOTOS} onClick={() => fileRef.current?.click()} className="h-10 w-10 shrink-0 rounded-lg border border-slate-300 text-slate-700 hover:bg-slate-50 disabled:opacity-60 flex items-center justify-center">{uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <ImagePlus className="h-4 w-4" />}</button>
                <textarea value={text} onChange={(e) => setText(e.target.value)} maxLength={2000} rows={3} placeholder={`Write to the ${t.raisedBy.type}…`} className={`${inputCls} resize-y`} />
                <button type="submit" disabled={Boolean(busy) || uploading || (!text.trim() && !photos.length)} className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-slate-900 text-white text-sm font-medium hover:bg-slate-800 disabled:opacity-60">{busy === "reply" ? <Loader2 className="h-4 w-4 animate-spin" /> : null}Send</button>
                </div>
              </form>
            )}
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

export default function Support() {
  const { tab: param } = useParams()
  const tab = TABS.some((t) => t.key === param) ? param : "open"
  const navigate = useNavigate()
  const [rows, setRows] = useState([])
  const [counts, setCounts] = useState({})
  const [from, setFrom] = useState("")
  const [assignee, setAssignee] = useState("")
  const [live, setLive] = useState(null)
  const [search, setSearch] = useState("")
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const [openId, setOpenId] = useState("")

  const load = useCallback(async () => {
    setLoading(true)
    setError("")
    try {
      const params = { from: from || undefined, assignee: assignee || undefined, search: search.trim() || undefined, limit: 100 }
      if (tab === "refund") params.category = "refund"
      else if (tab !== "all") params.status = tab
      const d = (await svAdmin.tickets.list(params))?.data?.data
      setRows(d?.tickets || []); setCounts(d?.counts || {})
    } catch (err) { setError(apiError(err, "Could not load the tickets.")) } finally { setLoading(false) }
  }, [tab, from, assignee, search])
  useEffect(() => { const t = setTimeout(load, 250); return () => clearTimeout(t) }, [load])
  // quiet reload (no spinner) for live events and the fallback refresh
  const loadRef = useRef(load)
  useEffect(() => { loadRef.current = load }, [load])
  const quiet = useCallback(async () => {
    try {
      const params = { from: from || undefined, assignee: assignee || undefined, search: search.trim() || undefined, limit: 100 }
      if (tab === "refund") params.category = "refund"
      else if (tab !== "all") params.status = tab
      const d = (await svAdmin.tickets.list(params))?.data?.data
      setRows(d?.tickets || []); setCounts(d?.counts || {})
    } catch { /* the next event or refresh tries again */ }
  }, [tab, from, assignee, search])
  const { connected } = useSupportLive((ev) => {
    setLive(ev)
    if (ev.kind === "message" && ev.message?.by !== "admin") toast.info(`New message on ${ev.ticket?.number || "a ticket"}`)
    else if (ev.kind === "created") toast.info(`New ticket ${ev.ticket?.number || ""}`)
    quiet()
  })
  useEffect(() => {
    if (connected) return undefined
    const iv = setInterval(quiet, 15000)
    return () => clearInterval(iv)
  }, [connected, quiet])
  const countOf = (k) => (k === "refund" ? counts.refundOpen : k === "all" ? 0 : counts[k])

  return (
    <div className="p-4 lg:p-6 space-y-4">
      <PageHeader title="Support Tickets" subtitle="Questions and complaints from customers and workers about home services. Open one to read and answer it." />
      <div className="flex flex-wrap items-center gap-3">
        <div className="inline-flex rounded-lg border border-slate-200 overflow-hidden">
          {TABS.map((t) => (
            <button key={t.key} type="button" onClick={() => navigate(`/admin/sp/support/${t.key}`)} className={`px-3 py-2 text-sm ${tab === t.key ? "bg-slate-900 text-white" : "bg-white text-slate-700 hover:bg-slate-50"}`}>
              {t.label}{countOf(t.key) ? <span className={`ml-1.5 text-xs ${tab === t.key ? "text-slate-300" : "text-slate-400"}`}>{countOf(t.key)}</span> : null}
            </button>
          ))}
        </div>
        <select value={from} onChange={(e) => setFrom(e.target.value)} className="px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white">
          <option value="">Customers and workers</option><option value="customer">Customers only</option><option value="worker">Workers only</option>
        </select>
        <select value={assignee} onChange={(e) => setAssignee(e.target.value)} className="px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white">
          <option value="">All tickets</option><option value="me">Assigned to me</option><option value="unassigned">Unassigned</option>
        </select>
        <input type="text" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Ticket no., subject, booking, name, phone" className="px-3 py-2 w-72 border border-slate-300 rounded-lg text-sm bg-white" />
        <button type="button" onClick={load} className={btnGhost}>Refresh</button>
        <span className={`inline-flex items-center gap-1.5 text-xs ${connected ? "text-emerald-600" : "text-slate-400"}`}><span className={`h-2 w-2 rounded-full ${connected ? "bg-emerald-500" : "bg-slate-300"}`} />{connected ? "Live" : "Refreshing every 15s"}</span>
      </div>
      <Card>
        <ListState loading={loading} error={error} onRetry={load} empty={rows.length === 0} emptyText={search ? "No ticket matches." : "No tickets here."}>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-slate-500">
                <tr>
                  <th className="text-left font-medium px-4 py-3">Ticket</th>
                  <th className="text-left font-medium px-4 py-3">Subject</th>
                  <th className="text-left font-medium px-4 py-3">From</th>
                  <th className="text-left font-medium px-4 py-3">Priority</th>
                  <th className="text-left font-medium px-4 py-3">Status</th>
                  <th className="text-left font-medium px-4 py-3">Assigned to</th>
                  <th className="text-left font-medium px-4 py-3">Last message</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((t) => (
                  <tr key={t.id} onClick={() => setOpenId(t.id)} className="border-t border-slate-100 hover:bg-slate-50 cursor-pointer">
                    <td className="px-4 py-3 font-mono text-xs text-slate-700">{t.number}{t.bookingNumber ? <div className="text-slate-400">{t.bookingNumber}</div> : null}</td>
                    <td className="px-4 py-3 text-slate-900 max-w-sm">
                      <div className="flex items-center gap-2">{t.waitingForAdmin ? <span title="Waiting for your answer" className="h-2 w-2 rounded-full bg-amber-500 shrink-0" /> : null}<span className="truncate">{t.subject}</span></div>
                      <div className="text-xs text-slate-500 truncate">{t.preview}</div>
                    </td>
                    <td className="px-4 py-3 text-slate-700">{t.raisedBy.name || "—"}<div className="text-xs text-slate-500 capitalize">{t.raisedBy.type} · {t.category}</div></td>
                    <td className="px-4 py-3"><span className={`px-2 py-0.5 rounded-full text-xs capitalize ${PRIO_BADGE[t.priority] || ""}`}>{t.priority}</span></td>
                    <td className="px-4 py-3"><span className={`px-2 py-0.5 rounded-full text-xs capitalize ${STATUS_BADGE[t.status] || ""}`}>{label(t.status)}</span></td>
                    <td className="px-4 py-3 text-slate-700">{t.assignedTo?.name || <span className="text-slate-400">Nobody</span>}</td>
                    <td className="px-4 py-3 text-slate-700">{time(t.lastAt)}<div className="text-xs text-slate-500">by {t.lastBy}</div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </ListState>
      </Card>
      <TicketDialog id={openId} live={live} onClose={() => setOpenId("")} onChanged={quiet} />
    </div>
  )
}
