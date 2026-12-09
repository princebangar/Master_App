import { useCallback, useEffect, useMemo, useState } from "react"
import { Search, Download, ChevronDown, Settings, FileText, FileSpreadsheet, Code, Edit, Loader2, CheckCircle } from "lucide-react"
import { toast } from "sonner"
import { adminAPI } from "@food/api"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@food/components/ui/dropdown-menu"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@food/components/ui/dialog"
import { Input } from "@food/components/ui/input"
import { Label } from "@food/components/ui/label"
import { Textarea } from "@food/components/ui/textarea"
import { exportSEOPagesToCSV, exportSEOPagesToExcel, exportSEOPagesToPDF, exportSEOPagesToJSON } from "@food/components/admin/seo/seoExportUtils"

const PAGE_NAMES = {
  restaurant_list: "Restaurant list", category_list: "Category list", campaign: "Campaign", cuisine_list: "Cuisine list", home: "Home page",
  contact_us: "Contact us page", about_us: "About us page", restaurant_join: "Restaurant join page", deliveryman_join: "Deliveryman join page",
  terms: "Terms and conditions page", privacy: "Privacy policy page", refund: "Refund policy page", cancellation: "Cancellation policy page", shipping: "Shipping policy page",
}
const FIELDS = ["title", "description", "keywords", "metaTitle", "metaDescription", "ogTitle", "ogDescription", "ogImage"]
const LIMITS = { title: 120, description: 500, keywords: 500, metaTitle: 120, metaDescription: 320, ogTitle: 120, ogDescription: 320, ogImage: 1000 }
const dataOf = (res) => res?.data?.data || {}
const errOf = (err, fallback) => err?.response?.data?.message || fallback

/** SEO words for each public page, saved per page. The website reads them from /food/page-meta/:page. */
export default function PageMetaData() {
  const [pages, setPages] = useState([])
  const [loading, setLoading] = useState(true)
  const [searchQuery, setSearchQuery] = useState("")
  const [editing, setEditing] = useState(null)
  const [form, setForm] = useState({})
  const [saving, setSaving] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      setPages((dataOf(await adminAPI.getPageMeta()).pages || []).map((p) => ({ ...p, name: PAGE_NAMES[p.pageKey] || p.pageKey })))
    } catch (err) {
      toast.error(errOf(err, "Could not load the pages"))
    } finally {
      setLoading(false)
    }
  }, [])
  useEffect(() => { load() }, [load])

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    return q ? pages.filter((p) => p.name.toLowerCase().includes(q)) : pages
  }, [pages, searchQuery])

  const open = (p) => { setEditing(p); setForm(Object.fromEntries(FIELDS.map((f) => [f, p[f] || ""]))) }
  const save = async () => {
    if (form.ogImage && !/^https?:\/\//i.test(form.ogImage)) return toast.error("The OG image must be a full https:// link")
    setSaving(true)
    try {
      await adminAPI.savePageMeta(editing.pageKey, Object.fromEntries(FIELDS.map((f) => [f, (form[f] || "").trim()])))
      toast.success(`SEO saved for ${editing.name}`)
      setEditing(null)
      load()
    } catch (err) {
      toast.error(errOf(err, "Could not save"))
    } finally {
      setSaving(false)
    }
  }

  const handleExport = (format) => {
    if (!filtered.length) return toast.error("No data to export")
    if (format === "csv") exportSEOPagesToCSV(filtered)
    else if (format === "excel") exportSEOPagesToExcel(filtered)
    else if (format === "pdf") exportSEOPagesToPDF(filtered)
    else exportSEOPagesToJSON(filtered)
  }

  const field = (key, labelText, area = false) => (
    <div className="space-y-1.5">
      <Label className="text-xs font-semibold text-slate-700">{labelText}</Label>
      {area
        ? <Textarea rows={3} maxLength={LIMITS[key]} value={form[key] || ""} onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))} />
        : <Input maxLength={LIMITS[key]} value={form[key] || ""} onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))} />}
      <div className="text-[10px] text-slate-400 text-right">{(form[key] || "").length}/{LIMITS[key]}</div>
    </div>
  )

  return (
    <div className="p-2 lg:p-3 bg-slate-50 min-h-screen">
      <div className="w-full mx-auto max-w-6xl">
        <div className="bg-white rounded-lg shadow-sm border border-slate-200 p-3 mb-3">
          <div className="flex items-center gap-2">
            <div className="w-7 h-7 rounded-lg bg-blue-500 flex items-center justify-center"><Settings className="w-3.5 h-3.5 text-white" /></div>
            <h1 className="text-lg font-bold text-slate-900">Manage Page SEO</h1>
          </div>
        </div>

        <div className="bg-white rounded-lg shadow-sm border border-slate-200 p-3 mb-3">
          <div className="flex flex-col sm:flex-row sm:items-center gap-2">
            <div className="relative flex-1 min-w-[250px]">
              <input type="text" placeholder="Search by page name..." value={searchQuery} onChange={(e) => setSearchQuery(e.target.value)} className="pl-7 pr-2 py-1.5 w-full text-xs rounded-lg border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-blue-500" />
              <Search className="absolute left-2 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-slate-400" />
            </div>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button type="button" className="px-4 py-1.5 text-xs font-medium rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 flex items-center gap-1"><Download className="w-3.5 h-3.5" /><span className="font-bold">Export</span><ChevronDown className="w-3 h-3" /></button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-48 bg-white border border-slate-200 rounded-lg shadow-lg z-50">
                <DropdownMenuLabel>Export format</DropdownMenuLabel>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => handleExport("csv")} className="cursor-pointer"><FileText className="w-4 h-4 mr-2" />CSV</DropdownMenuItem>
                <DropdownMenuItem onClick={() => handleExport("excel")} className="cursor-pointer"><FileSpreadsheet className="w-4 h-4 mr-2" />Excel</DropdownMenuItem>
                <DropdownMenuItem onClick={() => handleExport("pdf")} className="cursor-pointer"><FileText className="w-4 h-4 mr-2" />PDF</DropdownMenuItem>
                <DropdownMenuItem onClick={() => handleExport("json")} className="cursor-pointer"><Code className="w-4 h-4 mr-2" />JSON</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>

        <div className="bg-white rounded-lg shadow-sm border border-slate-200 overflow-hidden">
          <table className="w-full">
            <thead className="bg-slate-50 border-b border-slate-200">
              <tr>{["SI", "Pages", "Meta title", "Saved", "Actions"].map((h) => <th key={h} className="px-4 py-2.5 text-left text-[10px] font-bold text-slate-700 uppercase tracking-wider">{h}</th>)}</tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr><td colSpan={5} className="px-6 py-10 text-center text-sm text-slate-500"><Loader2 className="w-5 h-5 animate-spin inline mr-2" />Loading...</td></tr>
              ) : filtered.map((p, i) => (
                <tr key={p.pageKey} className="hover:bg-slate-50">
                  <td className="px-4 py-2.5 text-xs text-slate-700">{i + 1}</td>
                  <td className="px-4 py-2.5 text-xs font-medium text-slate-900">{p.name}</td>
                  <td className="px-4 py-2.5 text-xs text-slate-600 truncate max-w-xs">{p.metaTitle || "-"}</td>
                  <td className="px-4 py-2.5 text-xs">{p.saved ? <CheckCircle className="w-4 h-4 text-green-600" /> : <span className="text-slate-400">Not set</span>}</td>
                  <td className="px-4 py-2.5">
                    <button type="button" onClick={() => open(p)} className="p-1.5 rounded text-blue-600 hover:bg-blue-50" title="Edit SEO"><Edit className="w-3.5 h-3.5" /></button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <Dialog open={Boolean(editing)} onOpenChange={(v) => { if (!v) setEditing(null) }}>
        <DialogContent className="max-w-2xl bg-white p-0 max-h-[90vh] overflow-y-auto">
          <DialogHeader className="px-6 pt-6 pb-3 border-b border-slate-200">
            <DialogTitle>SEO for {editing?.name}</DialogTitle>
          </DialogHeader>
          <div className="px-6 py-4 grid grid-cols-1 md:grid-cols-2 gap-4">
            {field("title", "Title")}
            {field("keywords", "Keywords (comma separated)")}
            <div className="md:col-span-2">{field("description", "Description", true)}</div>
            {field("metaTitle", "Meta title")}
            {field("ogTitle", "OG title")}
            {field("metaDescription", "Meta description", true)}
            {field("ogDescription", "OG description", true)}
            <div className="md:col-span-2">{field("ogImage", "OG image link (https://...)")}</div>
          </div>
          <div className="px-6 pb-6 flex justify-end gap-3">
            <button type="button" onClick={() => setEditing(null)} className="px-5 py-2 text-sm rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50">Cancel</button>
            <button type="button" onClick={save} disabled={saving} className="px-5 py-2 text-sm rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-60 flex items-center gap-2">{saving && <Loader2 className="w-4 h-4 animate-spin" />}Save</button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
