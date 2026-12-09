import { useState } from "react"
import { useNavigate } from "react-router-dom"
import { Bike, Loader2, Upload, X } from "lucide-react"
import { toast } from "sonner"
import { adminAPI } from "@food/api"

const EMPTY = {
  name: "", phone: "", email: "", address: "", city: "", state: "",
  vehicleType: "bike", vehicleName: "", vehicleNumber: "", drivingLicenseNumber: "", panNumber: "", aadharNumber: "", status: "approved",
}
const DOCS = [
  { key: "profilePhoto", label: "Profile photo" },
  { key: "aadharPhoto", label: "Aadhaar photo" },
  { key: "panPhoto", label: "PAN photo" },
  { key: "drivingLicensePhoto", label: "Driving licence photo" },
]
const MAX_FILE_BYTES = 5 * 1024 * 1024
const errOf = (err, fallback) => err?.response?.data?.message || fallback

/**
 * Add a rider from the panel. Checked like the app's sign-up (phone, vehicle number, licence, PAN, Aadhaar). An approved
 * rider needs the Aadhaar, PAN and licence photos on file; "pending" saves the rider for review without them. The rider
 * signs in with an OTP on their phone, so there is no password here.
 */
export default function AddDeliveryman() {
  const navigate = useNavigate()
  const [form, setForm] = useState(EMPTY)
  const [files, setFiles] = useState({})
  const [saving, setSaving] = useState(false)

  const set = (field, value) => setForm((f) => ({ ...f, [field]: value }))
  const pickFile = (key, file) => {
    if (!file) return
    if (!/^image\/(png|jpe?g|webp)$/.test(file.type)) return toast.error("Upload a PNG, JPG or WebP image")
    if (file.size > MAX_FILE_BYTES) return toast.error("Each photo must be under 5 MB")
    setFiles((f) => ({ ...f, [key]: file }))
  }

  const submit = async (e) => {
    e.preventDefault()
    if (form.name.trim().length < 2) return toast.error("Enter the rider's name")
    if (!/^\d{10}$/.test(form.phone.replace(/\D/g, "").slice(-10))) return toast.error("Enter a 10-digit phone number")
    if (form.status === "approved" && (!files.aadharPhoto || !files.panPhoto || !files.drivingLicensePhoto)) {
      return toast.error("Upload the Aadhaar, PAN and licence photos, or save the rider as pending")
    }
    const data = new FormData()
    for (const [k, v] of Object.entries(form)) data.append(k, String(v).trim())
    for (const [k, file] of Object.entries(files)) data.append(k, file)
    setSaving(true)
    try {
      const res = await adminAPI.createDeliveryPartnerByAdmin(data)
      toast.success(res?.data?.message || "Rider added")
      navigate(form.status === "approved" ? "/admin/food/delivery-partners" : "/admin/food/delivery-partners/join-request")
    } catch (err) {
      toast.error(errOf(err, "Could not add the rider"))
    } finally {
      setSaving(false)
    }
  }

  const input = "w-full px-4 py-2.5 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm"
  const label = "block text-sm font-semibold text-slate-700 mb-2"
  const text = (key, labelText, props = {}) => (
    <div>
      <label className={label} htmlFor={key}>{labelText}</label>
      <input id={key} className={input} value={form[key]} onChange={(e) => set(key, e.target.value)} {...props} />
    </div>
  )

  return (
    <div className="p-4 lg:p-6 bg-slate-50 min-h-screen">
      <div className="max-w-5xl mx-auto">
        <form onSubmit={submit} className="bg-white rounded-xl shadow-sm border border-slate-200 p-6">
          <div className="flex items-center gap-3 mb-6">
            <div className="w-10 h-10 rounded-lg bg-blue-500 flex items-center justify-center"><Bike className="w-5 h-5 text-white" /></div>
            <h1 className="text-2xl font-bold text-slate-900">Add New Rider</h1>
          </div>

          <h2 className="text-sm font-bold text-slate-900 uppercase tracking-wide mb-3">Personal details</h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-5 mb-8">
            {text("name", "Full name *", { maxLength: 80 })}
            {text("phone", "Phone *", { inputMode: "numeric", maxLength: 14, placeholder: "10-digit mobile" })}
            {text("email", "E-mail", { type: "email", maxLength: 254 })}
            <div className="md:col-span-3">{text("address", "Address *", { maxLength: 300 })}</div>
            {text("city", "City *", { maxLength: 100 })}
            {text("state", "State", { maxLength: 100 })}
          </div>

          <h2 className="text-sm font-bold text-slate-900 uppercase tracking-wide mb-3">Vehicle and documents</h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-5 mb-8">
            <div>
              <label className={label} htmlFor="vehicleType">Vehicle type</label>
              <select id="vehicleType" className={`${input} bg-white`} value={form.vehicleType} onChange={(e) => set("vehicleType", e.target.value)}>
                <option value="bike">Bike</option>
                <option value="scooter">Scooter</option>
                <option value="cycle">Cycle</option>
                <option value="ev">Electric bike</option>
              </select>
            </div>
            {text("vehicleName", "Vehicle model", { maxLength: 60, placeholder: "Ex: Honda Activa" })}
            {text("vehicleNumber", "Vehicle number *", { maxLength: 15, placeholder: "MP09AB1234" })}
            {text("drivingLicenseNumber", "Driving licence number *", { maxLength: 20 })}
            {text("panNumber", "PAN *", { maxLength: 10, placeholder: "ABCDE1234F" })}
            {text("aadharNumber", "Aadhaar number *", { inputMode: "numeric", maxLength: 14 })}
          </div>

          <h2 className="text-sm font-bold text-slate-900 uppercase tracking-wide mb-3">Photos</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-8">
            {DOCS.map((d) => (
              <div key={d.key} className="border border-dashed border-slate-300 rounded-lg p-3">
                <div className="text-xs font-semibold text-slate-700 mb-2">{d.label}{d.key !== "profilePhoto" && form.status === "approved" ? " *" : ""}</div>
                {files[d.key] ? (
                  <div className="flex items-center justify-between gap-2 text-xs text-slate-600">
                    <span className="truncate">{files[d.key].name}</span>
                    <button type="button" onClick={() => setFiles((f) => { const n = { ...f }; delete n[d.key]; return n })} className="text-slate-400 hover:text-red-600" aria-label="Remove"><X className="w-4 h-4" /></button>
                  </div>
                ) : (
                  <label className="flex items-center justify-center gap-2 py-3 rounded bg-slate-50 hover:bg-slate-100 cursor-pointer text-xs text-slate-600">
                    <Upload className="w-4 h-4" />Choose image
                    <input type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={(e) => pickFile(d.key, e.target.files?.[0])} />
                  </label>
                )}
              </div>
            ))}
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pt-4 border-t border-slate-200">
            <div className="flex items-center gap-4 text-sm text-slate-700">
              <label className="flex items-center gap-2"><input type="radio" name="status" checked={form.status === "approved"} onChange={() => set("status", "approved")} />Approve now</label>
              <label className="flex items-center gap-2"><input type="radio" name="status" checked={form.status === "pending"} onChange={() => set("status", "pending")} />Save for review</label>
            </div>
            <div className="flex gap-3">
              <button type="button" onClick={() => { setForm(EMPTY); setFiles({}) }} className="px-6 py-2.5 text-sm font-medium rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50">Reset</button>
              <button type="submit" disabled={saving} className="px-6 py-2.5 text-sm font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-60 flex items-center gap-2">{saving && <Loader2 className="w-4 h-4 animate-spin" />}Submit</button>
            </div>
          </div>
        </form>
      </div>
    </div>
  )
}
