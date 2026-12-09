import { useState, useEffect, useCallback, useRef } from "react"
import { useNavigate, useParams, useLocation } from "react-router-dom"
import { platformSettingsAPI, uploadAPI } from "@food/api"
import { toast } from "sonner"
import { Loader2, Building2, Smartphone, Bike, Wallet, ExternalLink, ImagePlus, Volume2 } from "lucide-react"
import CashLimitSettings from "./CashLimitSettings"
import { useFeatureFlags } from "@/config/featureFlags"
import { IMAGE_SIZES } from "@food/constants/imageSizes"

/**
 * Master settings: what every service shares, set once for the whole platform
 * (core/settings/platformProfile.service.js on the server).
 *
 * Empty means "not managed here": each service keeps showing its own value
 * until one is saved here. Saving a value makes every app use it. Payment, SMS, email,
 * push and map keys are not here: they are managed in the developer panel.
 */

const TABS = [
  { key: "brand", label: "Brand & contact", icon: Building2 },
  { key: "partnerApp", label: "Partner app", icon: Smartphone },
  { key: "deliveryApp", label: "Delivery app", icon: Bike },
  { key: "customerApp", label: "Customer app", icon: Smartphone },
  { key: "money", label: "Money rules", icon: Wallet },
]

const inputCls =
  "w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm focus:border-neutral-900 focus:outline-none focus:ring-2 focus:ring-neutral-900/10 disabled:bg-neutral-50"
const btnCls =
  "inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:bg-neutral-200 disabled:text-neutral-500"
const ghostCls =
  "inline-flex items-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-700 hover:bg-neutral-50 disabled:opacity-50"

const errText = (err, fallback) => err?.response?.data?.message || err?.message || fallback

function Field({ label, hint, children, wide }) {
  return (
    <label className={`block ${wide ? "sm:col-span-2" : ""}`}>
      <span className="text-sm font-medium text-neutral-800">{label}</span>
      {hint && <span className="block text-xs text-neutral-500">{hint}</span>}
      <div className="mt-1.5">{children}</div>
    </label>
  )
}

function Card({ title, description, children, footer }) {
  return (
    <section className="overflow-hidden rounded-xl border border-neutral-200 bg-white">
      <div className="border-b border-neutral-100 px-5 py-4">
        <h2 className="text-base font-medium text-neutral-900">{title}</h2>
        {description && <p className="mt-0.5 text-sm text-neutral-500">{description}</p>}
      </div>
      <div className="px-5 py-4">{children}</div>
      {footer && <div className="flex flex-wrap items-center justify-end gap-2 border-t border-neutral-100 bg-neutral-50 px-5 py-3">{footer}</div>}
    </section>
  )
}

function ImageField({ label, hint, value, onChange, folder }) {
  const [busy, setBusy] = useState(false)
  const upload = async (file) => {
    if (!file) return
    setBusy(true)
    try {
      const res = await uploadAPI.uploadMedia(file, { folder })
      const url = res?.data?.data?.url || res?.data?.url
      if (!url) throw new Error("Upload returned no link")
      onChange(url)
    } catch (err) {
      toast.error(errText(err, "Upload failed"))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Field label={label} hint={hint}>
      <div className="flex items-center gap-3">
        <div className="flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-neutral-200 bg-neutral-50">
          {value ? <img src={value} alt="" className="h-full w-full object-contain" /> : <ImagePlus className="h-5 w-5 text-neutral-400" />}
        </div>
        <label className={`${ghostCls} cursor-pointer`}>
          {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          {value ? "Replace" : "Upload"}
          <input type="file" accept="image/*" className="hidden" onChange={(e) => upload(e.target.files?.[0])} />
        </label>
        {value && (
          <button type="button" className="text-xs text-neutral-500 hover:text-neutral-900" onClick={() => onChange("")}>
            Remove
          </button>
        )}
      </div>
    </Field>
  )
}

function AudioField({ label, hint, value, onChange, folder }) {
  const [busy, setBusy] = useState(false)
  const upload = async (file) => {
    if (!file) return
    if (file.size > 2 * 1024 * 1024) return toast.error("Sound is too large. Keep it under 2 MB.")
    setBusy(true)
    try {
      const res = await uploadAPI.uploadAudio(file, { folder })
      const url = res?.data?.data?.url || res?.data?.url
      if (!url) throw new Error("Upload returned no link")
      onChange(url)
    } catch (err) {
      toast.error(errText(err, "Upload failed. Use an MP3, WAV or OGG file."))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Field label={label} hint={hint}>
      <div className="space-y-2">
        {value ? <audio controls preload="none" src={value} className="h-10 w-full" /> : <p className="flex items-center gap-1.5 text-xs text-neutral-500"><Volume2 className="h-4 w-4" />Built-in ring is used</p>}
        <div className="flex items-center gap-3">
          <label className={`${ghostCls} cursor-pointer`}>
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {value ? "Replace sound" : "Upload sound"}
            <input type="file" accept="audio/mpeg,audio/wav,audio/ogg,.mp3,.wav,.ogg" className="hidden" onChange={(e) => { upload(e.target.files?.[0]); e.target.value = "" }} />
          </label>
          {value && (
            <button type="button" className="text-xs text-neutral-500 hover:text-neutral-900" onClick={() => onChange("")}>
              Use built-in ring
            </button>
          )}
        </div>
      </div>
    </Field>
  )
}

/* ---------------------------------------------------------------- Brand -- */

function BrandTab({ profile, onSaved }) {
  const [brand, setBrand] = useState(profile.brand)
  const [contact, setContact] = useState(profile.contact)
  const [business, setBusiness] = useState(profile.business)
  const [busy, setBusy] = useState(false)
  const setB = (k) => (v) => setBrand((o) => ({ ...o, [k]: v }))
  const setC = (k) => (e) => setContact((o) => ({ ...o, [k]: e.target.value }))
  const setBiz = (k) => (e) => setBusiness((o) => ({ ...o, [k]: e.target.value }))

  const save = async () => {
    setBusy(true)
    try {
      await onSaved(await platformSettingsAPI.updateProfile({ brand, contact, business }), "Saved. Every app now shows these details.")
    } catch (err) {
      toast.error(errText(err, "Could not save"))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-5">
      <Card title="Brand" description="One name and logo for Food, Quick Commerce and Taxi.">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="App name" hint="Shown in every app, email and SMS" wide>
            <input className={inputCls} value={brand.name} placeholder="Aodo" onChange={(e) => setB("name")(e.target.value)} />
          </Field>
          <ImageField label="Logo" hint={IMAGE_SIZES.logo} value={brand.logoUrl} onChange={setB("logoUrl")} folder="platform/brand" />
          <ImageField label="Favicon" hint={`The small icon in the browser tab. ${IMAGE_SIZES.favicon}`} value={brand.faviconUrl} onChange={setB("faviconUrl")} folder="platform/brand" />
        </div>
        <a href="/admin/food/business-setup" className="mt-4 inline-flex items-center gap-1 text-xs text-neutral-500 hover:text-neutral-900">
          Separate logos for the driver, restaurant and delivery apps <ExternalLink className="h-3 w-3" />
        </a>
      </Card>

      <Card title="Contact" description="Where customers and partners reach you.">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Support email">
            <input type="email" className={inputCls} value={contact.email} placeholder="support@quickdropsindia.com" onChange={setC("email")} />
          </Field>
          <Field label="Support phone">
            <div className="flex gap-2">
              <input className={`${inputCls} w-20`} value={contact.phoneCountryCode} placeholder="+91" onChange={setC("phoneCountryCode")} />
              <input className={inputCls} inputMode="numeric" value={contact.phone} placeholder="9876543210" onChange={setC("phone")} />
            </div>
          </Field>
          <Field label="WhatsApp number">
            <input className={inputCls} inputMode="numeric" value={contact.whatsapp} placeholder="9876543210" onChange={setC("whatsapp")} />
          </Field>
          <Field label="City">
            <input className={inputCls} value={contact.city} onChange={setC("city")} />
          </Field>
          <Field label="Address" wide>
            <input className={inputCls} value={contact.address} onChange={setC("address")} />
          </Field>
          <Field label="State">
            <input className={inputCls} value={contact.state} onChange={setC("state")} />
          </Field>
          <Field label="Pincode">
            <input className={inputCls} inputMode="numeric" value={contact.pincode} onChange={setC("pincode")} />
          </Field>
        </div>
      </Card>

      <Card
        title="Business details"
        description="Printed on invoices."
        footer={
          <button type="button" className={btnCls} disabled={busy} onClick={save}>
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Save brand & contact
          </button>
        }
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Registered company name" wide>
            <input className={inputCls} value={business.legalName} placeholder="Aodo India Pvt Ltd" onChange={setBiz("legalName")} />
          </Field>
          <Field label="GSTIN">
            <input className={inputCls} value={business.gstin} onChange={setBiz("gstin")} />
          </Field>
          <Field label="PAN">
            <input className={inputCls} value={business.pan} onChange={setBiz("pan")} />
          </Field>
          <Field label="Currency code">
            <input className={inputCls} value={business.currencyCode} placeholder="INR" onChange={setBiz("currencyCode")} />
          </Field>
          <Field label="Currency symbol">
            <input className={inputCls} value={business.currencySymbol} placeholder="₹" onChange={setBiz("currencySymbol")} />
          </Field>
        </div>
      </Card>
      <p className="text-xs text-neutral-500">Leave a field empty to let each service keep showing its own value.</p>
    </div>
  )
}

/* ------------------------------------------------------------- App tabs -- */

const COLOR_RE = /^#[0-9a-fA-F]{6}$/

function PartnerAppTab({ profile, onSaved }) {
  const [v, setV] = useState(profile.partnerApp)
  const [busy, setBusy] = useState(false)
  const set = (k) => (val) => setV((o) => ({ ...o, [k]: val }))
  const okHex = (x) => !x || COLOR_RE.test(x)
  const colorOk = okHex(v.primaryColor) && okHex(v.headerColorFrom) && okHex(v.headerColorTo)

  const save = async () => {
    if (!colorOk) return toast.error("Colour must look like #0F8F7D")
    setBusy(true)
    try {
      await onSaved(await platformSettingsAPI.updateProfile({ partnerApp: v }), "Saved. The partner app picks this up the next time it opens.")
    } catch (err) {
      toast.error(errText(err, "Could not save"))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-5">
      <Card
        title="Partner app look"
        description="The picture and colour on the restaurant and grocery partner app's login and verify screens. Leave empty to keep the built-in look."
        footer={
          <button type="button" className={btnCls} disabled={busy || !colorOk} onClick={save}>
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Save partner app
          </button>
        }
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <ImageField label="Login screen picture" hint="Best size 1080 x 1000 px (almost square). Keep the main subject in the centre; the bottom third is darkened for the title. JPG, PNG or WebP, under 2 MB." value={v.loginImageUrl} onChange={set("loginImageUrl")} folder="platform/partner-app" />
          <ImageField label="Verify screen picture" hint="Best size 1080 x 640 px (wide). This screen shows a short banner, so the sides and bottom may be trimmed. Empty = same as the login picture." value={v.verifyImageUrl} onChange={set("verifyImageUrl")} folder="platform/partner-app" />
          <ImageField label="Join as a partner picture" hint="Best size 1080 x 1000 px (almost square), same as the login picture. Shown above the Restaurant / Grocery choice. Empty = login picture." value={v.welcomeImageUrl} onChange={set("welcomeImageUrl")} folder="platform/partner-app" />
          <Field label="Theme colour" hint="Buttons, highlights and the header. Empty = emerald (#0F8F7D)">
            <div className="flex items-center gap-2">
              <input
                type="color"
                aria-label="Pick colour"
                className="h-9 w-12 cursor-pointer rounded border border-neutral-300 bg-white p-1"
                value={COLOR_RE.test(v.primaryColor) ? v.primaryColor : "#0f8f7d"}
                onChange={(e) => set("primaryColor")(e.target.value)}
              />
              <input className={inputCls} value={v.primaryColor} placeholder="#0F8F7D" maxLength={7} onChange={(e) => set("primaryColor")(e.target.value.trim())} />
            </div>
            {!okHex(v.primaryColor) && <p className="mt-1 text-xs text-red-600">Use six hex digits, like #0F8F7D</p>}
          </Field>
          {[["headerColorFrom", "Top bar colour: start", "#062C2B"], ["headerColorTo", "Top bar colour: end", "#0E5A52"]].map(([key, label, ph]) => (
            <Field key={key} label={label} hint={`The top bar is a gradient from the start colour to the end colour. Empty = ${ph}`}>
              <div className="flex items-center gap-2">
                <input type="color" aria-label={label} className="h-9 w-12 cursor-pointer rounded border border-neutral-300 bg-white p-1" value={COLOR_RE.test(v[key] || "") ? v[key] : ph.toLowerCase()} onChange={(e) => set(key)(e.target.value)} />
                <input className={inputCls} value={v[key] || ""} placeholder={ph} maxLength={7} onChange={(e) => set(key)(e.target.value.trim())} />
              </div>
              {!okHex(v[key]) && <p className="mt-1 text-xs text-red-600">Use six hex digits, like {ph}</p>}
            </Field>
          ))}
          <Field label="Tagline" hint="One line under the restaurant's name on the app's home screen, like Delicious Food, Great Mood. Empty = the restaurant's cuisines.">
            <input className={inputCls} value={v.tagline || ""} maxLength={80} placeholder="Delicious Food, Great Mood" onChange={(e) => set("tagline")(e.target.value)} />
          </Field>
          <Field label="Promo banner: title" hint="Big line on the home banner, like Flat 20% OFF. Empty = no banner from you (the app shows the restaurant's own best coupon instead).">
            <input className={inputCls} value={v.promoTitle || ""} maxLength={60} placeholder="Flat 20% OFF" onChange={(e) => set("promoTitle")(e.target.value)} />
          </Field>
          <Field label="Promo banner: second line">
            <input className={inputCls} value={v.promoSubtitle || ""} maxLength={80} placeholder="on your first order" onChange={(e) => set("promoSubtitle")(e.target.value)} />
          </Field>
          <Field label="Promo banner: button">
            <input className={inputCls} value={v.promoButton || ""} maxLength={24} placeholder="Offers" onChange={(e) => set("promoButton")(e.target.value)} />
          </Field>
          <ImageField label="Promo banner picture" hint="Best size 600 x 400 px, a plate of food on a plain or transparent background. PNG or WebP." value={v.promoImageUrl || ""} onChange={set("promoImageUrl")} folder="platform/partner-app" />
          <div className="sm:col-span-2">
            <p className="mb-1 text-xs font-medium text-neutral-600">Top bar preview</p>
            <div
              className="flex items-center gap-3 rounded-xl px-4 py-3 text-white"
              style={{ background: `linear-gradient(135deg, ${COLOR_RE.test(v.headerColorFrom || "") ? v.headerColorFrom : "#062C2B"}, ${COLOR_RE.test(v.headerColorTo || "") ? v.headerColorTo : "#0E5A52"})` }}
            >
              <span className="flex h-9 w-9 items-center justify-center rounded-xl text-sm font-semibold" style={{ background: COLOR_RE.test(v.primaryColor || "") ? v.primaryColor : "#0F8F7D" }}>RT</span>
              <span className="text-sm font-semibold">Aman Kuril Test Dhaba</span>
            </div>
          </div>
        </div>
      </Card>

      <Card
        title="Alert sounds"
        description="The ring that plays on partners' phones. Upload an MP3, WAV or OGG (under 2 MB, a few seconds long; it repeats until the alert is answered). Remember to press Save. Empty = the built-in ring."
        footer={
          <button type="button" className={btnCls} disabled={busy || !colorOk} onClick={save}>
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Save partner app
          </button>
        }
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <AudioField label="New order ring" hint="Restaurant and store app, when a new order arrives." value={v.orderSoundUrl || ""} onChange={set("orderSoundUrl")} folder="platform/sounds" />
          <AudioField label="Ride request ring" hint="Taxi driver app, when a ride request comes in." value={v.rideSoundUrl || ""} onChange={set("rideSoundUrl")} folder="platform/sounds" />
        </div>
      </Card>
    </div>
  )
}

function DeliveryAppTab({ profile, onSaved }) {
  const [v, setV] = useState(profile.deliveryApp)
  const [busy, setBusy] = useState(false)
  const set = (k) => (val) => setV((o) => ({ ...o, [k]: val }))
  const okHex = (x) => !x || COLOR_RE.test(x)
  const colorOk = okHex(v.primaryColor) && okHex(v.headerColorFrom) && okHex(v.headerColorTo)

  const save = async () => {
    if (!colorOk) return toast.error("Colour must look like #059669")
    setBusy(true)
    try {
      await onSaved(await platformSettingsAPI.updateProfile({ deliveryApp: v }), "Saved. The delivery app picks this up the next time it opens.")
    } catch (err) {
      toast.error(errText(err, "Could not save"))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-5">
      <Card
        title="Delivery app look"
        description="The pictures, brand colour and top bar of the delivery partner app (Food and Quick Commerce riders). Riders pick light or dark themselves; your colours apply to both. Leave empty to keep the built-in look."
        footer={
          <button type="button" className={btnCls} disabled={busy || !colorOk} onClick={save}>
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Save delivery app
          </button>
        }
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <ImageField label="Welcome screen picture" hint="Best size 1080 x 800 px (wide). Shown at the top of the first screen, above Get started. JPG, PNG or WebP, under 2 MB." value={v.welcomeImageUrl} onChange={set("welcomeImageUrl")} folder="platform/delivery-app" />
          <ImageField label="Login screen picture" hint="Best size 1080 x 640 px (wide). A banner above the mobile number field. Empty = same as the welcome picture." value={v.loginImageUrl} onChange={set("loginImageUrl")} folder="platform/delivery-app" />
          <ImageField label="Verify screen picture" hint="Best size 1080 x 640 px (wide). A banner above the code boxes. Empty = same as the login picture." value={v.verifyImageUrl} onChange={set("verifyImageUrl")} folder="platform/delivery-app" />
          <Field label="Theme colour" hint="Buttons, highlights and tab bar. Empty = emerald (#059669)">
            <div className="flex items-center gap-2">
              <input type="color" aria-label="Pick colour" className="h-9 w-12 cursor-pointer rounded border border-neutral-300 bg-white p-1" value={COLOR_RE.test(v.primaryColor) ? v.primaryColor : "#059669"} onChange={(e) => set("primaryColor")(e.target.value)} />
              <input className={inputCls} value={v.primaryColor} placeholder="#059669" maxLength={7} onChange={(e) => set("primaryColor")(e.target.value.trim())} />
            </div>
            {!okHex(v.primaryColor) && <p className="mt-1 text-xs text-red-600">Use six hex digits, like #059669</p>}
          </Field>
          {[["headerColorFrom", "Top bar colour: start", "#064E3B"], ["headerColorTo", "Top bar colour: end", "#059669"]].map(([key, label, ph]) => (
            <Field key={key} label={label} hint={`The top bar is a gradient from the start colour to the end colour. Empty = ${ph}`}>
              <div className="flex items-center gap-2">
                <input type="color" aria-label={label} className="h-9 w-12 cursor-pointer rounded border border-neutral-300 bg-white p-1" value={COLOR_RE.test(v[key] || "") ? v[key] : ph.toLowerCase()} onChange={(e) => set(key)(e.target.value)} />
                <input className={inputCls} value={v[key] || ""} placeholder={ph} maxLength={7} onChange={(e) => set(key)(e.target.value.trim())} />
              </div>
              {!okHex(v[key]) && <p className="mt-1 text-xs text-red-600">Use six hex digits, like {ph}</p>}
            </Field>
          ))}
          <Field label="Tagline" hint="One line under the greeting in the app's top bar, like Deliver. Earn. Repeat. Empty = none.">
            <input className={inputCls} value={v.tagline || ""} maxLength={80} placeholder="Deliver. Earn. Repeat." onChange={(e) => set("tagline")(e.target.value)} />
          </Field>
          <AudioField label="New delivery request ring" hint="Plays on the rider's phone, even when the app is closed, until the request is answered. MP3, WAV or OGG, under 2 MB, a few seconds. Remember to press Save. Empty = the phone's alarm tone." value={v.requestSoundUrl || ""} onChange={set("requestSoundUrl")} folder="platform/sounds" />
          <Field label="Google Maps key" hint="Optional: a key just for the delivery app. Empty = the platform Google Maps key (Map APIs settings, then the server env), so the delivery app always shows Google Maps. The Maps JavaScript API must be enabled for the key in Google Cloud. Takes effect the next time the rider opens the app.">
            <input className={inputCls} value={v.mapsApiKey || ""} maxLength={100} placeholder="AIza..." autoComplete="off" onChange={(e) => set("mapsApiKey")(e.target.value.trim())} />
          </Field>
          <Field label="Welcome headline" hint="Big text over the picture on the first screen. Empty = the tagline above, then Deliver. Earn. Repeat.">
            <input className={inputCls} value={v.welcomeTitle || ""} maxLength={60} placeholder="Deliver. Earn. Repeat." onChange={(e) => set("welcomeTitle")(e.target.value)} />
          </Field>
          <Field label="Welcome line" hint="One or two sentences under the headline. Empty = a built-in line.">
            <input className={inputCls} value={v.welcomeSubtitle || ""} maxLength={140} placeholder="Carry food and groceries in your area." onChange={(e) => set("welcomeSubtitle")(e.target.value)} />
          </Field>
          {[1, 2, 3].map((n) => (
            <Field key={n} label={`Welcome point ${n}`} hint={n === 1 ? "Short chips on the first screen (up to 3). Leave all three empty for the built-in ones." : undefined}>
              <input className={inputCls} value={v[`welcomePerk${n}`] || ""} maxLength={28} placeholder={["Weekly payouts", "Your own hours", "Food + Quick Commerce"][n - 1]} onChange={(e) => set(`welcomePerk${n}`)(e.target.value)} />
            </Field>
          ))}
          <div className="sm:col-span-2">
            <p className="mb-1 text-xs font-medium text-neutral-600">Top bar preview</p>
            <div
              className="flex items-center gap-3 rounded-xl px-4 py-3 text-white"
              style={{ background: `linear-gradient(135deg, ${COLOR_RE.test(v.headerColorFrom || "") ? v.headerColorFrom : "#064E3B"}, ${COLOR_RE.test(v.headerColorTo || "") ? v.headerColorTo : "#059669"})` }}
            >
              <span className="flex h-9 w-9 items-center justify-center rounded-full bg-white/20 text-sm font-semibold">RK</span>
              <span>
                <span className="block text-sm font-semibold">Good morning, Rider</span>
                <span className="block text-xs opacity-80">{v.tagline || "Deliver. Earn. Repeat."}</span>
              </span>
            </div>
          </div>
        </div>
      </Card>
    </div>
  )
}

function CustomerAppTab({ profile, onSaved }) {
  const [v, setV] = useState({ enabledServices: { food: true, rides: true, dailyneeds: true, services: true }, rideServices: { bikeTaxi: true, parcel: true, outstation: true, rental: true }, foodHeroUrl: "", ridesHeroUrl: "", dailyneedsHeroUrl: "", footerEnabled: true, footerBrand: "", footerFoodTagline: "", footerDailyneedsTagline: "", footerRidesTagline: "", grocerySearchHint: "", groceryListHeading: "", loginImageUrl: "", signupImageUrl: "", verifyImageUrl: "", authPrimaryColor: "", authButtonFrom: "", authButtonTo: "", ...(profile.customerApp || {}) })
  const [busy, setBusy] = useState(false)
  const set = (k) => (val) => setV((o) => ({ ...o, [k]: val }))
  // the four tiles at the top of the Rides tab: a missing flag counts as on
  const rideOn = (k) => v.rideServices?.[k] !== false
  const setRide = (k) => (on) => setV((o) => ({ ...o, rideServices: { bikeTaxi: true, parcel: true, outstation: true, rental: true, ...(o.rideServices || {}), [k]: on } }))
  const svcOn = (k) => v.enabledServices?.[k] !== false
  // A module switched off in Master > Feature flags is gone: its switch is not offered here.
  const flags = useFeatureFlags()
  const flagOfSvc = { food: flags.food, rides: flags.taxi, dailyneeds: flags.qc, services: flags.services }
  const setSvc = (k) => (on) => setV((o) => ({ ...o, enabledServices: { food: true, rides: true, dailyneeds: true, services: true, ...(o.enabledServices || {}), [k]: on } }))
  const okHex = (x) => !x || COLOR_RE.test(x)
  const colorsOk = okHex(v.authPrimaryColor) && okHex(v.authButtonFrom) && okHex(v.authButtonTo)

  const save = async () => {
    if (!colorsOk) return toast.error("Colour must look like #E53935")
    setBusy(true)
    try {
      await onSaved(await platformSettingsAPI.updateProfile({ customerApp: v }), "Saved. The customer app picks this up the next time it opens.")
    } catch (err) {
      toast.error(errText(err, "Could not save"))
    } finally {
      setBusy(false)
    }
  }

  const hint = (what) => `${what} Best size 1440 x 900 px (wide, landscape), at least 1080 px wide. Keep the main subject in the centre; the top and bottom are darkened for the text. JPG, PNG or WebP. Kept in high definition. Empty = a plain colour background.`

  return (
    <div className="space-y-5">
      <Card
        title="Customer app home pictures"
        description="The picture behind the top of the customer app's home screen, one for each tab. Customers see the new picture the next time they open the app."
        footer={
          <button type="button" className={btnCls} disabled={busy || !colorsOk} onClick={save}>
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Save customer app
          </button>
        }
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <ImageField label="Food tab picture" hint={hint("Shown behind the top of the Food tab.")} value={v.foodHeroUrl} onChange={set("foodHeroUrl")} folder="platform/customer-app" />
          <ImageField label="Rides tab picture" hint={hint("Shown behind the top of the Rides tab.")} value={v.ridesHeroUrl} onChange={set("ridesHeroUrl")} folder="platform/customer-app" />
          <ImageField label="Dailyneeds tab picture" hint={hint("Shown behind the top of the Dailyneeds tab.")} value={v.dailyneedsHeroUrl} onChange={set("dailyneedsHeroUrl")} folder="platform/customer-app" />
        </div>
      </Card>

      <Card
        title="Services on / off"
        description="Switch a whole service on or off for the customer app. Off: its tab disappears from Home. The app picks this up the next time it opens or comes to the front."
        footer={
          <button type="button" className={btnCls} disabled={busy || !colorsOk} onClick={save}>
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Save customer app
          </button>
        }
      >
        <div className="grid gap-3 sm:grid-cols-2">
          {[["food", "Food", "Restaurant food delivery"], ["rides", "Rides", "Bike taxi, parcel, outstation, rental"], ["dailyneeds", "Dailyneeds", "Grocery and quick commerce"], ["services", "Service providers", "Home services (workers)"]].filter(([key]) => flagOfSvc[key] !== false).map(([key, label, sub]) => (
            <label key={key} className="flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-neutral-200 px-4 py-3">
              <span>
                <span className="block text-sm font-medium text-neutral-800">{label}</span>
                <span className="block text-xs text-neutral-500">{sub}</span>
              </span>
              <input type="checkbox" className="h-5 w-5" checked={svcOn(key)} onChange={(e) => setSvc(key)(e.target.checked)} />
            </label>
          ))}
        </div>
        {!["food", "rides", "dailyneeds", "services"].some((k) => flagOfSvc[k] !== false && svcOn(k)) ? <p className="mt-2 text-xs text-red-600">Every service is off: customers will see nothing to order.</p> : null}
      </Card>

      {flags.taxi !== false && (
      <Card
        title="Rides services"
        description="The four tiles at the top of the Rides tab. Switch one off and it disappears from the app the next time it opens. Bike Taxi and Parcel open their booking; Outstation and Rental show a coming-soon note for now. The banners under the tiles are set in Banners > Rides."
        footer={
          <button type="button" className={btnCls} disabled={busy || !colorsOk} onClick={save}>
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Save customer app
          </button>
        }
      >
        <div className="grid gap-3 sm:grid-cols-2">
          {[["bikeTaxi", "Bike Taxi", "Book a bike ride"], ["parcel", "Parcel", "Send anything across the city"], ["outstation", "Outstation", "Trips to other cities"], ["rental", "Rental", "Hire a car by the hour"]].map(([key, label, sub]) => (
            <label key={key} className="flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-neutral-200 px-4 py-3">
              <span>
                <span className="block text-sm font-medium text-neutral-800">{label}</span>
                <span className="block text-xs text-neutral-500">{sub}</span>
              </span>
              <input type="checkbox" className="h-5 w-5" checked={rideOn(key)} onChange={(e) => setRide(key)(e.target.checked)} />
            </label>
          ))}
        </div>
      </Card>
      )}

      <Card
        title="Home page footer"
        description="The closing line at the very bottom of the Food, Dailyneeds and Rides home pages: the brand name in large faint letters, with a tagline under it. Empty fields use the built-in words."
        footer={
          <button type="button" className={btnCls} disabled={busy || !colorsOk} onClick={save}>
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Save customer app
          </button>
        }
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="flex items-center gap-2 text-sm text-neutral-700 sm:col-span-2">
            <input type="checkbox" checked={v.footerEnabled !== false} onChange={(e) => set("footerEnabled")(e.target.checked)} />
            Show the footer
          </label>
          <Field label="Brand name" hint="Up to 24 characters. Empty = aodo">
            <input className={inputCls} value={v.footerBrand || ""} maxLength={24} placeholder="aodo" onChange={(e) => set("footerBrand")(e.target.value)} />
          </Field>
          <span />
          <Field label="Food tagline" hint="Up to 80 characters. Empty = Great food, delivered to your door.">
            <input className={inputCls} value={v.footerFoodTagline || ""} maxLength={80} placeholder="Great food, delivered to your door." onChange={(e) => set("footerFoodTagline")(e.target.value)} />
          </Field>
          <Field label="Dailyneeds tagline" hint="Up to 80 characters. Empty = Fresh essentials, delivered to your doorstep.">
            <input className={inputCls} value={v.footerDailyneedsTagline || ""} maxLength={80} placeholder="Fresh essentials, delivered to your doorstep." onChange={(e) => set("footerDailyneedsTagline")(e.target.value)} />
          </Field>
          <Field label="Rides tagline" hint="Up to 80 characters. Empty = Safe rides, wherever you are going.">
            <input className={inputCls} value={v.footerRidesTagline || ""} maxLength={80} placeholder="Safe rides, wherever you are going." onChange={(e) => set("footerRidesTagline")(e.target.value)} />
          </Field>
          <div className="sm:col-span-2">
            <p className="mb-1 text-xs font-medium text-neutral-600">Preview (Dailyneeds)</p>
            <div className="rounded-xl border border-neutral-200 bg-neutral-50 px-4 py-8 text-center">
              <div className="text-5xl font-semibold tracking-tight text-neutral-900/15">{v.footerBrand || "aodo"}</div>
              <div className="mx-auto mt-2 h-0.5 w-8 rounded bg-emerald-600" />
              <div className="mt-3 text-sm text-neutral-500">{v.footerDailyneedsTagline || "Fresh essentials, delivered to your doorstep."}</div>
            </div>
          </div>
        </div>
      </Card>

      <Card
        title="Grocery list screen"
        description="The words on the Grocery list screen (opened by View All on the Dailyneeds home). Empty fields use the built-in words."
        footer={
          <button type="button" className={btnCls} disabled={busy || !colorsOk} onClick={save}>
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Save customer app
          </button>
        }
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Search box hint" hint="Up to 40 characters. Empty = Search for products...">
            <input className={inputCls} value={v.grocerySearchHint || ""} maxLength={40} placeholder="Search for products..." onChange={(e) => set("grocerySearchHint")(e.target.value)} />
          </Field>
          <Field label="List heading" hint="Shown above the products when no category is chosen. Up to 40 characters. Empty = Popular Products">
            <input className={inputCls} value={v.groceryListHeading || ""} maxLength={40} placeholder="Popular Products" onChange={(e) => set("groceryListHeading")(e.target.value)} />
          </Field>
        </div>
      </Card>

      <Card
        title="Log in and sign up screens"
        description="The picture, brand colour and button of the customer app's log in and sign up screens. The Terms and Privacy checkbox always shows; the pages it opens are the ones you write in Brand & contact. Leave a field empty to keep the app's built-in look."
        footer={
          <button type="button" className={btnCls} disabled={busy || !colorsOk} onClick={save}>
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Save customer app
          </button>
        }
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <ImageField label="Log in picture" hint={hint("Shown behind the top of the log in screen.")} value={v.loginImageUrl} onChange={set("loginImageUrl")} folder="platform/customer-app" />
          <ImageField label="Sign up picture" hint={hint("Shown behind the top of the sign up screen.") + " Empty = same as the log in picture."} value={v.signupImageUrl} onChange={set("signupImageUrl")} folder="platform/customer-app" />
          <ImageField label="Verify OTP picture" hint={hint("Shown behind the top of the enter-the-code screen, after log in or sign up.") + " Empty = the picture of the screen it came from."} value={v.verifyImageUrl} onChange={set("verifyImageUrl")} folder="platform/customer-app" />
          <Field label="Brand colour" hint="Links, the active field outline and highlights on both screens. Empty = the app's orange (#FF6B00)">
            <div className="flex items-center gap-2">
              <input type="color" aria-label="Pick colour" className="h-9 w-12 cursor-pointer rounded border border-neutral-300 bg-white p-1" value={COLOR_RE.test(v.authPrimaryColor || "") ? v.authPrimaryColor : "#ff6b00"} onChange={(e) => set("authPrimaryColor")(e.target.value)} />
              <input className={inputCls} value={v.authPrimaryColor || ""} placeholder="#FF6B00" maxLength={7} onChange={(e) => set("authPrimaryColor")(e.target.value.trim())} />
            </div>
            {!okHex(v.authPrimaryColor) && <p className="mt-1 text-xs text-red-600">Use six hex digits, like #FF6B00</p>}
          </Field>
          {[["authButtonFrom", "Button colour: start", "#FF8A3D"], ["authButtonTo", "Button colour: end", "#FF6B00"]].map(([key, label, ph]) => (
            <Field key={key} label={label} hint={`The button is a gradient from the start colour to the end colour. Empty = the brand colour`}>
              <div className="flex items-center gap-2">
                <input type="color" aria-label={label} className="h-9 w-12 cursor-pointer rounded border border-neutral-300 bg-white p-1" value={COLOR_RE.test(v[key] || "") ? v[key] : ph.toLowerCase()} onChange={(e) => set(key)(e.target.value)} />
                <input className={inputCls} value={v[key] || ""} placeholder={ph} maxLength={7} onChange={(e) => set(key)(e.target.value.trim())} />
              </div>
              {!okHex(v[key]) && <p className="mt-1 text-xs text-red-600">Use six hex digits, like {ph}</p>}
            </Field>
          ))}
          <div className="sm:col-span-2">
            <p className="mb-1 text-xs font-medium text-neutral-600">Preview</p>
            <div className="overflow-hidden rounded-xl border border-neutral-200">
              <div className="h-24 bg-neutral-800 bg-cover bg-center" style={v.loginImageUrl ? { backgroundImage: `linear-gradient(rgba(0,0,0,.45),rgba(0,0,0,.45)), url(${v.loginImageUrl})` } : undefined} />
              <div className="space-y-2 bg-white p-4">
                <div className="h-9 rounded-lg border-2" style={{ borderColor: COLOR_RE.test(v.authPrimaryColor || "") ? v.authPrimaryColor : "#FF6B00" }} />
                <div
                  className="flex h-10 items-center justify-center rounded-full text-sm font-semibold text-white"
                  style={{ background: `linear-gradient(90deg, ${COLOR_RE.test(v.authButtonFrom || "") ? v.authButtonFrom : (COLOR_RE.test(v.authPrimaryColor || "") ? v.authPrimaryColor : "#FF8A3D")}, ${COLOR_RE.test(v.authButtonTo || "") ? v.authButtonTo : (COLOR_RE.test(v.authPrimaryColor || "") ? v.authPrimaryColor : "#FF6B00")})` }}
                >
                  Send OTP
                </div>
              </div>
            </div>
          </div>
        </div>
      </Card>
    </div>
  )
}

/* ----------------------------------------------------------------- Page -- */

export default function PlatformSettings() {
  // The tab is in the URL (/admin/master/settings/brand) so the Master sidebar
  // can link straight to one, and a reload stays on it.
  const { tab: tabParam } = useParams()
  const navigate = useNavigate()
  const tab = TABS.some((t) => t.key === tabParam) ? tabParam : "brand"
  const { pathname } = useLocation()
  const tabBase = pathname.startsWith("/admin/food") ? "/admin/food/platform-settings" : "/admin/master/settings"
  const setTab = (key) => navigate(`${tabBase}/${key}`, { replace: true })
  const [profile, setProfile] = useState(null)
  const tabsRef = useRef(null)
  useEffect(() => {
    tabsRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" })
  }, [tab])
  const [version, setVersion] = useState(0)

  const load = useCallback(async () => {
    try {
      const res = await platformSettingsAPI.getProfile()
      setProfile(res?.data?.data)
      setVersion((v) => v + 1)
    } catch (err) {
      toast.error(errText(err, "Could not load master settings"))
    }
  }, [])

  useEffect(() => {
    load()
  }, [load])

  const onSaved = async (res, message) => {
    setProfile(res?.data?.data)
    setVersion((v) => v + 1)
    toast.success(message)
  }

  return (
    <div className="min-h-full bg-neutral-50 p-4 lg:p-6">
      <div className="mx-auto max-w-4xl space-y-5">
        <div>
          <h1 className="text-2xl font-semibold text-neutral-900">Master settings</h1>
          <p className="mt-1 text-sm text-neutral-600">Set once here for Food, Quick Commerce and Taxi.</p>
        </div>

        <div ref={tabsRef} role="tablist" className="scrollbar-hide flex gap-1 overflow-x-auto rounded-lg bg-neutral-200/70 p-1">
          {/* shrink-0, not flex-1: with nowrap labels flex-1 squeezed each tab
              below its text width and they drew over one another. */}
          {TABS.map(({ key, label, icon: Icon }) => (
            <button
              key={key}
              type="button"
              onClick={() => setTab(key)}
              role="tab"
              aria-selected={tab === key}
              className={`flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-sm transition-colors ${tab === key ? "bg-white font-medium text-neutral-900 shadow-[0_1px_2px_rgba(0,0,0,0.08)]" : "text-neutral-600 hover:bg-white/60 hover:text-neutral-900"}`}
            >
              <Icon className={`h-4 w-4 shrink-0 ${tab === key ? "text-indigo-600" : "text-neutral-500"}`} strokeWidth={1.5} />
              {label}
            </button>
          ))}
        </div>

        {tab === "money" ? (
          <CashLimitSettings />

        ) : !profile ? (
          <div className="flex items-center gap-2 py-10 text-neutral-500">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading settings
          </div>
        ) : tab === "brand" ? (
          <BrandTab key={version} profile={profile} onSaved={onSaved} />
        ) : tab === "partnerApp" ? (
          <PartnerAppTab key={version} profile={profile} onSaved={onSaved} />
        ) : tab === "deliveryApp" ? (
          <DeliveryAppTab key={version} profile={profile} onSaved={onSaved} />
        ) : (
          <CustomerAppTab key={version} profile={profile} onSaved={onSaved} />
        )}
      </div>
    </div>
  )
}
