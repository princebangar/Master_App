import { useCallback, useEffect, useState } from "react"
import { Search, Download, ChevronDown, FileText, FileSpreadsheet, Code, Loader2, ChevronLeft, ChevronRight } from "lucide-react"
import { toast } from "sonner"
import { adminAPI } from "@food/api"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@food/components/ui/dropdown-menu"
import { exportReportsToCSV, exportReportsToExcel, exportReportsToPDF, exportReportsToJSON } from "@food/components/admin/reports/reportsExportUtils"

const dataOf = (res) => res?.data?.data || {}
const errOf = (err, fallback) => err?.response?.data?.message || fallback
const rupees = (n) => `₹${(Number(n) || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`
const TYPES = [
  { value: "all", label: "All types" },
  { value: "coupon_discount", label: "Coupon discount" },
  { value: "free_delivery", label: "Free delivery" },
  { value: "cashback", label: "Cashback" },
  { value: "admin_fund", label: "Wallet fund by admin" },
  { value: "wallet_bonus", label: "Wallet top-up bonus" },
]

/**
 * What the platform paid for: coupons it funded, delivery fees it waived, cashback, wallet gifts and top-up bonuses.
 * Coupons and free delivery count delivered orders only. Restaurant-funded discounts are not platform expenses.
 */
export default function ExpenseReport() {
  const [filters, setFilters] = useState({ type: "all", startDate: "", endDate: "", search: "" })
  const [applied, setApplied] = useState(filters)
  const [page, setPage] = useState(1)
  const [rows, setRows] = useState([])
  const [summary, setSummary] = useState({ totalAmount: 0, count: 0, byType: {} })
  const [meta, setMeta] = useState({ totalPages: 1 })
  const [truncated, setTruncated] = useState(false)
  const [loading, setLoading] = useState(true)

  const query = useCallback((q, p, limit = 25) => {
    const params = { page: p, limit }
    if (q.type !== "all") params.type = q.type
    if (q.startDate) params.startDate = q.startDate
    if (q.endDate) params.endDate = q.endDate
    if (q.search.trim()) params.search = q.search.trim()
    return adminAPI.getExpenseReport(params)
  }, [])

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const d = dataOf(await query(applied, page))
      setRows(d.expenses || [])
      setSummary(d.summary || { totalAmount: 0, count: 0, byType: {} })
      setMeta(d.meta || { totalPages: 1 })
      setTruncated(Boolean(d.truncated))
    } catch (err) {
      toast.error(errOf(err, "Could not load the expense report"))
    } finally {
      setLoading(false)
    }
  }, [applied, page, query])
  useEffect(() => { load() }, [load])

  const apply = () => { setPage(1); setApplied(filters) }
  const resetFilters = () => { const f = { type: "all", startDate: "", endDate: "", search: "" }; setFilters(f); setApplied(f); setPage(1) }

  const handleExport = async (format) => {
    try {
      const all = dataOf(await query(applied, 1, 200)).expenses || []
      if (!all.length) return toast.error("No data to export")
      const data = all.map((e, i) => ({ sl: i + 1, orderId: e.orderId || "-", dateTime: new Date(e.dateTime).toLocaleString("en-IN"), expenseType: e.expenseType, customerName: e.customerName || "-", expenseAmount: e.expenseAmount }))
      const headers = [
        { key: "sl", label: "SI" }, { key: "orderId", label: "Order ID" }, { key: "dateTime", label: "Date & Time" },
        { key: "expenseType", label: "Expense Type" }, { key: "customerName", label: "Customer Name" }, { key: "expenseAmount", label: "Expense Amount" },
      ]
      if (format === "csv") exportReportsToCSV(data, headers, "expense_report")
      else if (format === "excel") exportReportsToExcel(data, headers, "expense_report")
      else if (format === "pdf") exportReportsToPDF(data, headers, "expense_report", "Expense Report")
      else exportReportsToJSON(data, "expense_report")
      if (all.length === 200) toast.info("Exported the newest 200 rows. Narrow the dates for the rest.")
    } catch (err) {
      toast.error(errOf(err, "Could not export"))
    }
  }

  const input = "px-4 py-2.5 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm bg-white"

  return (
    <div className="p-4 lg:p-6 bg-slate-50 min-h-screen">
      <div className="max-w-7xl mx-auto space-y-6">
        <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-6">
          <h1 className="text-2xl font-bold text-slate-900 mb-1">Expense Report</h1>
          <p className="text-sm text-slate-500 mb-6">Money the platform spent on customers: coupons it funded, waived delivery fees, cashback, wallet gifts and bonuses.</p>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <select className={input} value={filters.type} onChange={(e) => setFilters((f) => ({ ...f, type: e.target.value }))}>
              {TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
            </select>
            <input type="date" className={input} value={filters.startDate} onChange={(e) => setFilters((f) => ({ ...f, startDate: e.target.value }))} aria-label="From" />
            <input type="date" className={input} value={filters.endDate} onChange={(e) => setFilters((f) => ({ ...f, endDate: e.target.value }))} aria-label="To" />
            <div className="flex gap-2">
              <button type="button" onClick={resetFilters} className="flex-1 px-4 py-2.5 text-sm font-medium rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50">Reset</button>
              <button type="button" onClick={apply} className="flex-1 px-4 py-2.5 text-sm font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700">Filter</button>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-6 gap-4">
          <div className="bg-white rounded-xl border border-slate-200 p-4 col-span-2 lg:col-span-1">
            <div className="text-xs text-slate-500">Total</div>
            <div className="text-xl font-bold text-slate-900">{rupees(summary.totalAmount)}</div>
          </div>
          {TYPES.slice(1).map((t) => (
            <div key={t.value} className="bg-white rounded-xl border border-slate-200 p-4">
              <div className="text-xs text-slate-500">{t.label}</div>
              <div className="text-lg font-semibold text-slate-900">{rupees(summary.byType?.[t.value])}</div>
            </div>
          ))}
        </div>

        <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-6">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-4">
            <div className="flex items-center gap-3">
              <h2 className="text-xl font-bold text-slate-900">Expense list</h2>
              <span className="px-3 py-1 rounded-full text-sm font-semibold bg-slate-100 text-slate-700">{summary.count}</span>
            </div>
            <div className="flex items-center gap-3">
              <form className="relative" onSubmit={(e) => { e.preventDefault(); apply() }}>
                <input type="text" placeholder="Order ID or customer" value={filters.search} onChange={(e) => setFilters((f) => ({ ...f, search: e.target.value }))} className="pl-10 pr-4 py-2.5 w-full sm:w-64 text-sm rounded-lg border border-slate-300 bg-white" />
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
              </form>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button type="button" className="px-4 py-2.5 text-sm font-medium rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 flex items-center gap-2"><Download className="w-4 h-4" />Export<ChevronDown className="w-3 h-3" /></button>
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
          {truncated && <p className="mb-3 text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded px-3 py-2">Showing the newest 5,000 entries of each kind. Narrow the dates to see older ones.</p>}
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="bg-slate-50 border-b border-slate-200">
                <tr>{["SI", "Order ID", "Date & Time", "Expense type", "Customer", "Amount"].map((h) => <th key={h} className="px-4 py-3 text-left text-[10px] font-bold text-slate-700 uppercase tracking-wider">{h}</th>)}</tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loading ? (
                  <tr><td colSpan={6} className="px-6 py-10 text-center text-sm text-slate-500"><Loader2 className="w-5 h-5 animate-spin inline mr-2" />Loading...</td></tr>
                ) : rows.length === 0 ? (
                  <tr><td colSpan={6} className="px-6 py-10 text-center text-sm text-slate-500">No expenses for these filters</td></tr>
                ) : rows.map((e) => (
                  <tr key={`${e.id}-${e.sl}`} className="hover:bg-slate-50">
                    <td className="px-4 py-3 text-sm text-slate-700">{e.sl}</td>
                    <td className="px-4 py-3 text-sm text-slate-900">{e.orderId || "-"}</td>
                    <td className="px-4 py-3 text-sm text-slate-600">{new Date(e.dateTime).toLocaleString("en-IN")}</td>
                    <td className="px-4 py-3 text-sm text-slate-700">{e.expenseType}{e.note ? <span className="text-xs text-slate-500"> ({e.note})</span> : null}</td>
                    <td className="px-4 py-3 text-sm text-slate-700">{e.customerName || "-"}</td>
                    <td className="px-4 py-3 text-sm font-medium text-slate-900">{rupees(e.expenseAmount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {meta.totalPages > 1 && (
            <div className="flex items-center justify-end gap-3 mt-4 text-sm text-slate-600">
              <button type="button" disabled={page <= 1} onClick={() => setPage((p) => p - 1)} className="p-2 rounded border border-slate-300 disabled:opacity-40" aria-label="Previous page"><ChevronLeft className="w-4 h-4" /></button>
              <span>Page {page} of {meta.totalPages}</span>
              <button type="button" disabled={page >= meta.totalPages} onClick={() => setPage((p) => p + 1)} className="p-2 rounded border border-slate-300 disabled:opacity-40" aria-label="Next page"><ChevronRight className="w-4 h-4" /></button>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
