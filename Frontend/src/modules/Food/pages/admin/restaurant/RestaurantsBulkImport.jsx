import { useState } from "react"
import { FileSpreadsheet, Download, Upload, FileCheck, ArrowRight, RefreshCw, Loader2, CheckCircle2, XCircle } from "lucide-react"
import { toast } from "sonner"
import { adminAPI } from "@food/api"
import { saveBlob } from "@food/utils/saveBlob"

const MAX_ROWS = 500
const MAX_BYTES = 5 * 1024 * 1024
const REQUIRED_COLUMNS = ["restaurantName", "ownerName", "ownerPhone", "latitude", "longitude"]

/** Reads the first sheet of a .csv / .xlsx / .xls into rows keyed by the header cells. Blank rows are dropped. */
const readSheet = async (file) => {
  const XLSX = await import("xlsx")
  const book = XLSX.read(await file.arrayBuffer(), { type: "array", cellDates: true })
  const sheet = book.Sheets[book.SheetNames[0]]
  if (!sheet) throw new Error("The file has no sheet")
  const raw = XLSX.utils.sheet_to_json(sheet, { defval: "", raw: false, dateNF: "yyyy-mm-dd" })
  return raw
    .map((row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [String(k).trim(), typeof v === "string" ? v.trim() : v])))
    .filter((row) => Object.values(row).some((v) => String(v ?? "").trim() !== ""))
}

export default function RestaurantsBulkImport() {
  const [selectedFile, setSelectedFile] = useState(null)
  const [rows, setRows] = useState([])
  const [busy, setBusy] = useState("")
  const [result, setResult] = useState(null)

  const reset = () => {
    setSelectedFile(null)
    setRows([])
    setResult(null)
  }

  const handleFileChange = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = "" // choosing the same file again must fire a change
    if (!file) return
    reset()
    if (!/\.(csv|xlsx|xls)$/i.test(file.name)) {
      toast.error("Choose a .csv, .xlsx or .xls file")
      return
    }
    if (file.size > MAX_BYTES) {
      toast.error("That file is over 5 MB")
      return
    }
    setBusy("read")
    try {
      const parsed = await readSheet(file)
      if (!parsed.length) {
        toast.error("The file has no restaurant rows")
        return
      }
      const have = new Set(Object.keys(parsed[0]))
      const missing = REQUIRED_COLUMNS.filter((c) => !have.has(c))
      if (missing.length) {
        toast.error(`The first row must be the column names from the template. Missing: ${missing.join(", ")}`)
        return
      }
      if (parsed.length > MAX_ROWS) {
        toast.error(`The file has ${parsed.length} rows. Import at most ${MAX_ROWS} at a time.`)
        return
      }
      setSelectedFile(file)
      setRows(parsed)
    } catch (err) {
      toast.error(err?.message || "Could not read that file")
    } finally {
      setBusy("")
    }
  }

  const download = async (kind) => {
    setBusy(kind)
    try {
      const res = kind === "template" ? await adminAPI.restaurantImportTemplate() : await adminAPI.exportRestaurants()
      saveBlob(res.data, kind === "template" ? "restaurants-import-template.csv" : "restaurants.csv")
    } catch {
      toast.error("Could not download the file")
    } finally {
      setBusy("")
    }
  }

  const run = async (dryRun) => {
    if (!rows.length) {
      toast.error("Please select a file to import")
      return
    }
    setBusy(dryRun ? "check" : "import")
    try {
      const res = await adminAPI.bulkImportRestaurants(rows, dryRun)
      const data = res?.data?.data
      setResult(data)
      if (dryRun) {
        if (data.failed) toast.warning(`${data.created} row(s) are fine, ${data.failed} need fixing`)
        else toast.success("All rows look good. Press Import to add them.")
      } else if (data.created) {
        toast.success(`Imported ${data.created} restaurant${data.created === 1 ? "" : "s"}${data.failed ? `, ${data.failed} failed` : ""}`)
        if (!data.failed) reset()
      } else {
        toast.error("Nothing was imported")
      }
    } catch (err) {
      toast.error(err?.response?.data?.message || "Import failed")
    } finally {
      setBusy("")
    }
  }

  const failures = (result?.results || []).filter((r) => !r.ok)

  return (
    <div className="p-4 lg:p-6 bg-slate-50 min-h-screen">
      <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-6 mb-6">
        <div className="flex items-center gap-3">
          <div className="p-2 bg-emerald-50 rounded-lg">
            <FileSpreadsheet className="w-5 h-5 text-emerald-600" />
          </div>
          <div>
            <h1 className="text-2xl font-bold text-slate-900">Bulk Import</h1>
            <p className="text-sm text-slate-500 mt-1">Import restaurants in bulk from a spreadsheet</p>
          </div>
        </div>
      </div>

      <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-6 mb-6">
        <div className="flex items-start gap-6">
          <div className="flex-1">
            <div className="flex items-center gap-3 mb-4">
              <div className="w-10 h-10 rounded-full bg-emerald-500 text-white flex items-center justify-center font-bold text-lg">1</div>
              <h2 className="text-xl font-bold text-slate-900">Download the sheet</h2>
            </div>
            <div className="space-y-2 text-sm text-slate-600 ml-14 mb-6">
              <p>• Download the empty template and fill one restaurant per row. The first row is an example.</p>
              <p>• <b>restaurantName</b>, <b>ownerName</b>, <b>ownerPhone</b>, <b>latitude</b> and <b>longitude</b> are required.</p>
              <p>• <b>zone</b> is the zone's name. Leave it blank to use the zone that covers the position.</p>
              <p>• Write yes or no for pureVegRestaurant and gstRegistered, dates as YYYY-MM-DD, several cuisines separated by ;</p>
              <p>• A restaurant with the same name and phone number as an existing one is skipped.</p>
            </div>
            <div className="ml-14 flex gap-3">
              <button disabled={Boolean(busy)} onClick={() => download("current")} className="px-4 py-2 text-sm font-medium rounded-lg border border-blue-500 text-blue-600 bg-white hover:bg-blue-50 transition-all flex items-center gap-2 disabled:opacity-50">
                {busy === "current" ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
                With Current Data
              </button>
              <button disabled={Boolean(busy)} onClick={() => download("template")} className="px-4 py-2 text-sm font-medium rounded-lg bg-blue-500 text-white hover:bg-blue-600 transition-all flex items-center gap-2 disabled:opacity-50">
                {busy === "template" ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
                Without Any Data
              </button>
            </div>
          </div>
          <div className="p-6 bg-blue-50 rounded-lg hidden md:block">
            <div className="flex items-center gap-2">
              <FileSpreadsheet className="w-12 h-12 text-blue-600" />
              <ArrowRight className="w-8 h-8 text-blue-600" />
              <FileCheck className="w-12 h-12 text-blue-600" />
            </div>
          </div>
        </div>
      </div>

      <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-6">
        <div className="flex items-center gap-3 mb-4">
          <div className="w-10 h-10 rounded-full bg-blue-500 text-white flex items-center justify-center font-bold text-lg">2</div>
          <h2 className="text-xl font-bold text-slate-900">Upload, check, import</h2>
        </div>

        <div className="mb-6">
          <input type="file" id="file-upload" accept=".csv,.xlsx,.xls" onChange={handleFileChange} className="hidden" disabled={Boolean(busy)} />
          <label htmlFor="file-upload" className="flex flex-col items-center justify-center w-full h-40 border-2 border-dashed border-slate-300 rounded-lg bg-slate-50 cursor-pointer hover:bg-slate-100 transition-colors">
            {busy === "read" ? (
              <Loader2 className="w-8 h-8 animate-spin text-slate-400" />
            ) : selectedFile ? (
              <div className="flex flex-col items-center gap-2">
                <FileCheck className="w-10 h-10 text-emerald-600" />
                <p className="text-sm font-medium text-emerald-600">{selectedFile.name}</p>
                <p className="text-xs text-slate-500">{rows.length} restaurant row{rows.length === 1 ? "" : "s"} found. Click to change the file.</p>
              </div>
            ) : (
              <div className="flex flex-col items-center gap-2">
                <Upload className="w-8 h-8 text-slate-400" />
                <p className="text-sm font-medium text-slate-700">Choose the filled .csv or .xlsx file</p>
                <p className="text-xs text-slate-500">Up to {MAX_ROWS} restaurants, 5 MB</p>
              </div>
            )}
          </label>
        </div>

        {result && (
          <div className="mb-6 rounded-lg border border-slate-200">
            <div className="flex flex-wrap items-center gap-4 border-b border-slate-100 bg-slate-50 px-4 py-3 text-sm">
              <span className="font-semibold text-slate-800">{result.dryRun ? "Check result" : "Import result"}</span>
              <span className="inline-flex items-center gap-1 text-emerald-700"><CheckCircle2 className="w-4 h-4" />{result.created} {result.dryRun ? "ready" : "imported"}</span>
              <span className={`inline-flex items-center gap-1 ${result.failed ? "text-red-700" : "text-slate-500"}`}><XCircle className="w-4 h-4" />{result.failed} failed</span>
            </div>
            {failures.length > 0 && (
              <div className="max-h-72 overflow-auto">
                <table className="min-w-full text-sm">
                  <thead className="bg-white text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                    <tr><th className="px-4 py-2">Sheet row</th><th className="px-4 py-2">Restaurant</th><th className="px-4 py-2">Problem</th></tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {failures.map((f) => (
                      <tr key={f.row}><td className="px-4 py-2 text-slate-600">{f.row}</td><td className="px-4 py-2 text-slate-800">{f.name || "—"}</td><td className="px-4 py-2 text-red-700">{f.error}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        <div className="flex items-center justify-end gap-3">
          <button onClick={reset} disabled={Boolean(busy)} className="px-6 py-2.5 text-sm font-medium rounded-lg bg-slate-600 text-white hover:bg-slate-700 transition-all flex items-center gap-2 disabled:opacity-50">
            <RefreshCw className="w-4 h-4" />
            Reset
          </button>
          <button onClick={() => run(true)} disabled={Boolean(busy) || !rows.length} className="px-6 py-2.5 text-sm font-medium rounded-lg border border-blue-500 text-blue-600 bg-white hover:bg-blue-50 transition-all flex items-center gap-2 disabled:opacity-50">
            {busy === "check" ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileCheck className="w-4 h-4" />}
            Check file
          </button>
          <button onClick={() => run(false)} disabled={Boolean(busy) || !rows.length} className="px-6 py-2.5 text-sm font-medium rounded-lg bg-blue-500 text-white hover:bg-blue-600 transition-all flex items-center gap-2 shadow-md disabled:opacity-50">
            {busy === "import" ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
            Import
          </button>
        </div>
      </div>
    </div>
  )
}
