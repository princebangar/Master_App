import { useEffect, useMemo, useRef, useState } from "react"
import { verticalAdminPath } from "../../../components/admin/AdminSidebar"
import { useLocation, useNavigate } from "react-router-dom"
import { Building2, CheckCircle2, Loader2, Upload, X } from "lucide-react"
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@food/components/ui/dialog"
import { Input } from "@food/components/ui/input"
import { Label } from "@food/components/ui/label"
import { Button } from "@food/components/ui/button"
import { adminAPI, uploadAPI } from "@food/api"
import { toast } from "sonner"
import { DEFAULT_STORE_TYPE, STORE_TYPES, isQuickCommerceAdminPath } from "@food/utils/quickCommerceStoreType"
import { IMAGE_SIZES } from "@food/constants/imageSizes"

/**
 * Add a restaurant (or, under /admin/quick-commerce, a store). A restaurant is the business: identity, owner, tax
 * documents and bank. Address, map pin, zone, cuisines and timings belong to its outlet and are set afterwards from Edit.
 * The partner app asks for exactly the same things, in the same three steps.
 */
const STEPS = [{ title: "Restaurant & owner" }, { title: "Documents" }, { title: "Bank" }]

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const PHONE_REGEX = /^[6-9]\d{9}$/
const PAN_REGEX = /^[A-Z]{5}[0-9]{4}[A-Z]$/
const FSSAI_REGEX = /^\d{14}$/
const ACCOUNT_NUMBER_REGEX = /^\d{9,18}$/
const IFSC_REGEX = /^[A-Z]{4}0[A-Z0-9]{6}$/
const GST_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/
const UPI_REGEX = /^[\w.-]{2,64}@[\w.-]{2,64}$/
const NAME_REGEX = /^[A-Za-z][A-Za-z\s.'-]*$/
const digits = (v = "") => v.replace(/\D/g, "")
const upper = (v = "", max) => v.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, max)
const todayYMD = () => new Date().toISOString().split("T")[0]

const EMPTY = {
  restaurantName: "", logo: null, description: "", storeType: DEFAULT_STORE_TYPE,
  ownerName: "", ownerEmail: "", ownerPhone: "", primaryContactNumber: "", portalPassword: "",
  panNumber: "", nameOnPan: "", panImage: null,
  gstRegistered: false, gstNumber: "", gstImage: null,
  fssaiNumber: "", fssaiExpiry: "", fssaiImage: null,
  bankName: "", ifscCode: "", accountNumber: "", confirmAccountNumber: "", accountType: "savings", upiId: "",
}

/** One required-or-not image: pick a file, see a preview, remove it. */
function ImageField({ label, file, onChange, hint }) {
  const inputRef = useRef(null)
  const preview = useMemo(() => (file instanceof File ? URL.createObjectURL(file) : ""), [file])
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview) }, [preview])
  return (
    <div>
      <Label className="text-sm font-semibold text-slate-700">{label}</Label>
      <div className="mt-1 flex items-center gap-3">
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          className="flex h-20 w-20 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-dashed border-slate-300 bg-slate-50 text-slate-400 hover:border-indigo-400"
        >
          {preview ? <img src={preview} alt="" className="h-full w-full object-cover" /> : <Upload className="h-5 w-5" />}
        </button>
        <div className="min-w-0 text-xs text-slate-500">
          {file ? <span className="block truncate font-medium text-slate-700">{file.name}</span> : <span>{hint || "PNG or JPG"}</span>}
          {file && (
            <button type="button" onClick={() => onChange(null)} className="mt-1 inline-flex items-center gap-1 text-rose-600 hover:underline">
              <X className="h-3 w-3" /> Remove
            </button>
          )}
        </div>
      </div>
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0]
          if (f) onChange(f)
          e.target.value = ""
        }}
      />
    </div>
  )
}

const Card = ({ title, children }) => (
  <section className="bg-white p-5 sm:p-7 rounded-2xl border border-slate-200 shadow-sm space-y-4">
    {title && <h2 className="text-base font-semibold text-slate-900">{title}</h2>}
    {children}
  </section>
)

const Field = ({ label, children }) => (
  <div>
    <Label className="text-sm font-semibold text-slate-700">{label}</Label>
    <div className="mt-1">{children}</div>
  </div>
)

export default function AddRestaurant() {
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const isQuickCommerce = isQuickCommerceAdminPath(pathname)
  const noun = isQuickCommerce ? "store" : "restaurant"
  const Noun = isQuickCommerce ? "Store" : "Restaurant"
  const [step, setStep] = useState(1)
  const [f, setF] = useState(EMPTY)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [showSuccessDialog, setShowSuccessDialog] = useState(false)
  const [submitError, setSubmitError] = useState("")
  const sending = useRef(false)
  const mainRef = useRef(null)

  const set = (k, v) => setF((p) => ({ ...p, [k]: v }))

  useEffect(() => {
    mainRef.current?.scrollTo?.({ top: 0 })
    window.scrollTo?.({ top: 0 })
  }, [step])

  const validate = (n) => {
    const e = []
    if (n === 1) {
      if (f.restaurantName.trim().length < 2) e.push(`${Noun} name is required`)
      if (f.ownerName.trim().length < 2 || !NAME_REGEX.test(f.ownerName.trim())) e.push("Owner name is required")
      if (!EMAIL_REGEX.test(f.ownerEmail.trim())) e.push("Enter a valid owner email")
      if (!PHONE_REGEX.test(f.ownerPhone.trim())) e.push("Owner mobile must be a valid 10-digit number")
      if (!PHONE_REGEX.test(f.primaryContactNumber.trim())) e.push(`${Noun} contact number must be a valid 10-digit number`)
      if (f.description.length > 500) e.push("Description is too long (500 characters at most)")
      if (f.portalPassword && (f.portalPassword.length < 8 || !/[A-Za-z]/.test(f.portalPassword) || !/\d/.test(f.portalPassword))) {
        e.push("Portal password must be at least 8 characters with a letter and a number")
      }
    } else if (n === 2) {
      if (!PAN_REGEX.test(f.panNumber.trim())) e.push("PAN number looks wrong (like ABCDE1234F)")
      if (f.nameOnPan.trim().length < 2 || !NAME_REGEX.test(f.nameOnPan.trim())) e.push("Name on PAN is required")
      if (!f.panImage) e.push("PAN image is required")
      if (f.gstRegistered) {
        if (!GST_REGEX.test(f.gstNumber.trim())) e.push("GST number looks wrong")
        if (!f.gstImage) e.push("GST image is required when GST registered")
      }
      if (!FSSAI_REGEX.test(f.fssaiNumber.trim())) e.push("FSSAI number must be 14 digits")
      if (!f.fssaiExpiry || f.fssaiExpiry < todayYMD()) e.push("FSSAI expiry must be a future date")
      if (!f.fssaiImage) e.push("FSSAI image is required")
    } else if (n === 3) {
      if (f.bankName.trim().length < 2) e.push("Bank name is required")
      if (!IFSC_REGEX.test(f.ifscCode.trim())) e.push("IFSC looks wrong (like SBIN0001234)")
      if (!ACCOUNT_NUMBER_REGEX.test(f.accountNumber.trim())) e.push("Account number must be 9 to 18 digits")
      if (f.accountNumber !== f.confirmAccountNumber) e.push("Account numbers do not match")
      if (f.upiId.trim() && !UPI_REGEX.test(f.upiId.trim())) e.push("UPI ID looks wrong (like name@bank)")
    }
    return e
  }

  const upload = async (file, folder) => {
    try {
      const res = await uploadAPI.uploadMedia(file, { folder })
      const d = res?.data?.data || res?.data
      return { url: d.url, publicId: d.publicId }
    } catch (err) {
      throw new Error(`Image upload failed: ${err?.response?.data?.message || err?.message || "try again"}`)
    }
  }

  const handleSubmit = async () => {
    if (sending.current) return
    sending.current = true
    setIsSubmitting(true)
    setSubmitError("")
    try {
      const [logo, panImage, gstImage, fssaiImage] = await Promise.all([
        f.logo ? upload(f.logo, "restaurant/profile") : null,
        upload(f.panImage, "restaurant/pan"),
        f.gstRegistered && f.gstImage ? upload(f.gstImage, "restaurant/gst") : null,
        upload(f.fssaiImage, "restaurant/fssai"),
      ])
      const t = (v) => String(v || "").trim()
      const payload = {
        restaurantName: t(f.restaurantName),
        ...(t(f.description) ? { description: t(f.description) } : {}),
        ...(logo ? { profileImage: logo } : {}),
        ...(isQuickCommerce ? { storeType: f.storeType || DEFAULT_STORE_TYPE } : {}),
        ownerName: t(f.ownerName),
        ownerEmail: t(f.ownerEmail),
        ownerPhone: t(f.ownerPhone),
        primaryContactNumber: t(f.primaryContactNumber),
        ...(f.portalPassword ? { password: f.portalPassword } : {}),
        panNumber: t(f.panNumber),
        nameOnPan: t(f.nameOnPan),
        panImage,
        gstRegistered: f.gstRegistered,
        ...(f.gstRegistered ? { gstNumber: t(f.gstNumber), gstLegalName: t(f.restaurantName), gstImage } : {}),
        fssaiNumber: t(f.fssaiNumber),
        fssaiExpiry: f.fssaiExpiry,
        fssaiImage,
        bankName: t(f.bankName),
        ifscCode: t(f.ifscCode),
        accountNumber: t(f.accountNumber),
        accountType: f.accountType,
        ...(t(f.upiId) ? { upiId: t(f.upiId) } : {}),
      }
      const response = await adminAPI.createRestaurant(payload)
      const data = response?.data?.data ?? response?.data
      if (response?.data?.success === false || !data) throw new Error(response?.data?.message || `Failed to create ${noun}`)
      toast.success(`${Noun} created successfully!`)
      setShowSuccessDialog(true)
      // A food restaurant is not visible to customers until its outlet is set: open it on the Edit page, where the outlet card is.
      const newId = data?.restaurant?._id || data?.restaurant?.id
      setTimeout(
        () => navigate(verticalAdminPath(!isQuickCommerce && newId ? `/admin/food/restaurants/edit/${newId}` : "/admin/food/restaurants")),
        2000,
      )
    } catch (error) {
      const msg = error?.response?.data?.message || error?.message || `Failed to create ${noun}. Please try again.`
      toast.error(msg)
      setSubmitError(msg)
    } finally {
      sending.current = false
      setIsSubmitting(false)
    }
  }

  const handleNext = () => {
    setSubmitError("")
    const errors = validate(step)
    if (errors.length) {
      errors.forEach((m) => toast.error(m))
      return
    }
    if (step < STEPS.length) setStep(step + 1)
    else handleSubmit()
  }

  const step1 = (
    <>
      <Card title={`${Noun} details`}>
        <Field label={`${Noun} name*`}>
          <Input value={f.restaurantName} onChange={(e) => set("restaurantName", e.target.value)} placeholder="Customers will see this name" className="bg-white text-sm" />
        </Field>
        {isQuickCommerce && (
          <Field label="What does this store sell?*">
            <select value={f.storeType} onChange={(e) => set("storeType", e.target.value)} className="w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm">
              {STORE_TYPES.map((t) => (
                <option key={t.value} value={t.value}>{t.label}</option>
              ))}
            </select>
          </Field>
        )}
        <ImageField label="Logo (optional)" file={f.logo} onChange={(v) => set("logo", v)} hint={IMAGE_SIZES.restaurantLogo} />
        <Field label="Description (optional)">
          <textarea
            value={f.description}
            onChange={(e) => set("description", e.target.value.slice(0, 500))}
            rows={3}
            placeholder={`A line or two about the ${noun}`}
            className="w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm"
          />
        </Field>
      </Card>
      <Card title="Owner">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="Owner name*">
            <Input value={f.ownerName} onChange={(e) => set("ownerName", e.target.value.replace(/\s+/g, " ").trimStart())} placeholder="Owner full name" className="bg-white text-sm" />
          </Field>
          <Field label="Owner email*">
            <Input type="email" value={f.ownerEmail} onChange={(e) => set("ownerEmail", e.target.value)} placeholder="owner@example.com" className="bg-white text-sm" />
          </Field>
          <Field label="Owner mobile*">
            <Input value={f.ownerPhone} inputMode="numeric" maxLength={10} onChange={(e) => set("ownerPhone", digits(e.target.value).slice(0, 10))} placeholder="10-digit mobile number" className="bg-white text-sm" />
          </Field>
          <Field label={`${Noun} contact number*`}>
            <Input value={f.primaryContactNumber} inputMode="numeric" maxLength={10} onChange={(e) => set("primaryContactNumber", digits(e.target.value).slice(0, 10))} placeholder="10-digit contact number" className="bg-white text-sm" />
          </Field>
          <Field label="Portal password (optional)">
            <Input type="password" value={f.portalPassword} onChange={(e) => set("portalPassword", e.target.value)} placeholder="At least 8 characters, with a letter and a number" className="bg-white text-sm" autoComplete="new-password" />
          </Field>
        </div>
      </Card>
    </>
  )

  const step2 = (
    <>
      <Card title="PAN">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="PAN number*">
            <Input value={f.panNumber} onChange={(e) => set("panNumber", upper(e.target.value, 10))} placeholder="ABCDE1234F" maxLength={10} className="bg-white text-sm" />
          </Field>
          <Field label="Name on PAN*">
            <Input value={f.nameOnPan} onChange={(e) => set("nameOnPan", e.target.value.replace(/\s+/g, " ").trimStart())} placeholder="As printed on the PAN card" className="bg-white text-sm" />
          </Field>
        </div>
        <ImageField label="PAN image*" file={f.panImage} onChange={(v) => set("panImage", v)} />
      </Card>
      <Card title="GST">
        <div className="flex gap-6 text-sm">
          <label className="flex items-center gap-2"><input type="radio" checked={f.gstRegistered} onChange={() => set("gstRegistered", true)} /> GST registered</label>
          <label className="flex items-center gap-2"><input type="radio" checked={!f.gstRegistered} onChange={() => set("gstRegistered", false)} /> Not registered</label>
        </div>
        {f.gstRegistered && (
          <>
            <Field label="GST number*">
              <Input value={f.gstNumber} onChange={(e) => set("gstNumber", upper(e.target.value, 15))} placeholder="22ABCDE1234F1Z5" maxLength={15} className="bg-white text-sm" />
            </Field>
            <ImageField label="GST image*" file={f.gstImage} onChange={(v) => set("gstImage", v)} />
          </>
        )}
      </Card>
      <Card title="FSSAI">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="FSSAI number*">
            <Input value={f.fssaiNumber} inputMode="numeric" maxLength={14} onChange={(e) => set("fssaiNumber", digits(e.target.value).slice(0, 14))} placeholder="14-digit licence number" className="bg-white text-sm" />
          </Field>
          <Field label="FSSAI expiry date*">
            <Input type="date" min={todayYMD()} value={f.fssaiExpiry} onChange={(e) => set("fssaiExpiry", e.target.value)} className="bg-white text-sm" />
          </Field>
        </div>
        <ImageField label="FSSAI image*" file={f.fssaiImage} onChange={(v) => set("fssaiImage", v)} />
      </Card>
    </>
  )

  const step3 = (
    <Card title="Bank account">
      <p className="text-xs text-slate-500">Earnings are paid out here. The account holder name is taken from the owner name.</p>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <Field label="Bank name*">
          <Input value={f.bankName} onChange={(e) => set("bankName", e.target.value)} placeholder="e.g. HDFC Bank" className="bg-white text-sm" />
        </Field>
        <Field label="IFSC code*">
          <Input value={f.ifscCode} onChange={(e) => set("ifscCode", upper(e.target.value, 11))} placeholder="SBIN0001234" maxLength={11} className="bg-white text-sm" />
        </Field>
        <Field label="Account number*">
          <Input value={f.accountNumber} inputMode="numeric" maxLength={18} onChange={(e) => set("accountNumber", digits(e.target.value).slice(0, 18))} placeholder="9 to 18 digit account number" className="bg-white text-sm" />
        </Field>
        <Field label="Confirm account number*">
          <Input value={f.confirmAccountNumber} inputMode="numeric" maxLength={18} onChange={(e) => set("confirmAccountNumber", digits(e.target.value).slice(0, 18))} placeholder="Re-enter account number" className="bg-white text-sm" />
        </Field>
        <Field label="Account type*">
          <select value={f.accountType} onChange={(e) => set("accountType", e.target.value)} className="w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm">
            <option value="savings">Savings</option>
            <option value="current">Current</option>
          </select>
        </Field>
        <Field label="UPI ID (optional)">
          <Input value={f.upiId} onChange={(e) => set("upiId", e.target.value.trim())} placeholder="name@bank" className="bg-white text-sm" />
        </Field>
      </div>
    </Card>
  )

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      <header className="bg-white border-b border-slate-200">
        <div className="mx-auto max-w-4xl px-4 sm:px-6 pt-5 pb-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-500 to-violet-600 shadow-lg shadow-indigo-500/25">
              <Building2 className="h-5 w-5 text-white" />
            </div>
            <div>
              <div className="text-lg font-bold tracking-tight text-slate-900">Add New {Noun}</div>
              <div className="text-xs text-slate-500">Step {step} of {STEPS.length}: {STEPS[step - 1].title}</div>
            </div>
          </div>

          <ol className="mt-5 flex items-center">
            {STEPS.map((s, i) => {
              const n = i + 1
              const done = step > n
              const active = step === n
              return (
                <li key={s.title} className="flex flex-1 items-center last:flex-none">
                  <div className="flex items-center gap-2">
                    <span
                      className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-bold transition ${
                        done ? "bg-emerald-500 text-white" : active ? "bg-indigo-600 text-white ring-4 ring-indigo-600/15" : "bg-slate-200 text-slate-500"
                      }`}
                    >
                      {done ? <CheckCircle2 className="h-4 w-4" /> : n}
                    </span>
                    <span className={`hidden text-sm font-medium sm:block ${active ? "text-slate-900" : done ? "text-slate-700" : "text-slate-400"}`}>{s.title}</span>
                  </div>
                  {n < STEPS.length && <span className={`mx-3 h-0.5 flex-1 rounded ${done ? "bg-emerald-400" : "bg-slate-200"}`} />}
                </li>
              )
            })}
          </ol>
        </div>
      </header>

      <main ref={mainRef} className="flex-1 w-full mx-auto max-w-4xl px-4 sm:px-6 py-6 pb-28 space-y-4">
        {step === 1 ? step1 : step === 2 ? step2 : step3}
      </main>

      <footer className="fixed bottom-0 right-0 left-[var(--admin-sidebar,0px)] z-30 border-t border-slate-200 bg-white">
        <div className="mx-auto flex max-w-4xl items-center justify-between gap-4 px-4 sm:px-6 py-3">
          <Button variant="ghost" disabled={step === 1 || isSubmitting} onClick={() => setStep((s) => Math.max(1, s - 1))} className="text-sm text-slate-700 bg-transparent">
            Back
          </Button>
          {submitError && <div className="min-w-0 flex-1 truncate text-xs font-medium text-rose-600" title={submitError}>{submitError}</div>}
          <Button onClick={handleNext} disabled={isSubmitting} className="rounded-xl bg-indigo-600 px-6 text-sm font-semibold text-white shadow-lg shadow-indigo-600/25 hover:bg-indigo-700">
            {step === STEPS.length ? (isSubmitting ? <><Loader2 className="w-4 h-4 mr-2 animate-spin" /> Creating... </> : `Create ${Noun}`) : "Continue"}
          </Button>
        </div>
      </footer>

      <Dialog open={showSuccessDialog} onOpenChange={setShowSuccessDialog}>
        <DialogContent className="max-w-md bg-white p-0">
          <div className="p-8 text-center">
            <div className="flex justify-center mb-4">
              <div className="relative">
                <div className="absolute inset-0 bg-emerald-100 rounded-full animate-ping opacity-75"></div>
                <div className="relative bg-emerald-500 rounded-full p-4">
                  <CheckCircle2 className="w-12 h-12 text-white" />
                </div>
              </div>
            </div>
            <DialogHeader>
              <DialogTitle className="text-2xl font-bold text-slate-900 mb-2">{Noun} Created Successfully!</DialogTitle>
              <DialogDescription className="text-sm text-slate-600">
                {isQuickCommerce ? "Open it from the list to add its address, location and timings." : "Next: set its outlet (address, zone, timings, cuisines) on the page that opens."}
              </DialogDescription>
            </DialogHeader>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
