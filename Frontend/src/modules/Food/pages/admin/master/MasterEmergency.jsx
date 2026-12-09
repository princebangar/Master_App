import { useCallback, useEffect, useMemo, useState } from "react"
import { toast } from "sonner"
import { Ambulance, Siren, ShieldAlert, ShieldCheck, Mail, StickyNote, PhoneCall, Save, Undo2, Loader2, CheckCircle2, Circle, Lock } from "lucide-react"
import { adminAPI } from "@food/api"
import { PageShell, StatGrid, StatCard, HeroButton, EmergencySkeleton, fieldCls, panelCls, tone } from "./supportUi"

/**
 * Master > Help & Support > Emergency Contacts.
 *
 * The helpline numbers a rider sees in their app when something goes wrong on a delivery.
 * One record for the whole platform; the phone on the right shows how the numbers will read.
 */
const FIELDS = [
  { key: "medicalEmergency", label: "Medical emergency", hint: "Ambulance or hospital helpline", icon: Ambulance, accent: "red", kind: "phone", placeholder: "e.g. 108" },
  { key: "accidentHelpline", label: "Accident helpline", hint: "For a crash or breakdown on the road", icon: Siren, accent: "amber", kind: "phone", placeholder: "e.g. 1073" },
  { key: "contactPolice", label: "Police", hint: "Theft, threats or a fight", icon: ShieldAlert, accent: "indigo", kind: "phone", placeholder: "e.g. 100" },
  { key: "insurance", label: "Insurance helpline", hint: "Claims under the riders' accident cover", icon: ShieldCheck, accent: "emerald", kind: "phone", placeholder: "e.g. 1800 123 4567" },
  { key: "supportEmail", label: "Support email", hint: "Where riders can write for help", icon: Mail, accent: "sky", kind: "email", placeholder: "help@yourcompany.com" },
  { key: "note", label: "Note for riders", hint: "A short line shown above the numbers", icon: StickyNote, accent: "slate", kind: "note", placeholder: "e.g. In danger? Call the police first, then us." },
]
const PHONES = FIELDS.filter((f) => f.kind === "phone")
const EMPTY = Object.fromEntries(FIELDS.map((f) => [f.key, ""]))
const NOTE_MAX = 500

const check = (kind, value) => {
  const v = value.trim()
  if (!v) return ""
  if (kind === "phone") {
    const digits = v.replace(/\D/g, "")
    if (!/^\+?[\d\s-]+$/.test(v) || digits.length < 3 || digits.length > 15) return "Enter a phone number of 3 to 15 digits"
    if (v.length > 30) return "Too long"
  }
  if (kind === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) return "Enter a valid email address"
  if (kind === "note" && v.length > NOTE_MAX) return `Keep it under ${NOTE_MAX} characters`
  return ""
}

/** A phone showing the numbers the way a rider will meet them. */
function PhonePreview({ form, errors }) {
  const shown = PHONES.filter((f) => form[f.key].trim())
  const note = form.note.trim()
  const email = form.supportEmail.trim()
  return (
    <div className="mx-auto w-[17rem] rounded-[2.75rem] bg-slate-900 p-3 shadow-2xl shadow-slate-900/30 ring-1 ring-slate-700">
      <div className="relative overflow-hidden rounded-[2.1rem] bg-slate-50">
        <div aria-hidden="true" className="absolute left-1/2 top-2.5 z-10 h-5 w-24 -translate-x-1/2 rounded-full bg-slate-900" />
        <div className="bg-gradient-to-br from-rose-600 via-red-600 to-orange-500 px-5 pb-5 pt-11 text-white">
          <div className="flex items-center gap-2">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-white/20 ring-1 ring-white/30">
              <Siren className="h-4 w-4" />
            </span>
            <span className="text-base font-bold">Emergency help</span>
          </div>
          {note ? <p className="mt-2.5 text-xs leading-relaxed text-white/90">{note}</p> : <p className="mt-2.5 text-xs text-white/70">Tap a number to call.</p>}
        </div>
        <div className="min-h-[13rem] space-y-2.5 p-4">
          {shown.length === 0 ? (
            <div className="flex h-44 flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-slate-200 text-center">
              <PhoneCall className="h-6 w-6 text-slate-300" />
              <p className="px-4 text-xs text-slate-400">Add a number on the left and it appears here.</p>
            </div>
          ) : (
            shown.map((f) => {
              const Icon = f.icon
              const t = tone(f.accent)
              return (
                <div key={f.key} className="flex items-center gap-3 rounded-2xl bg-white p-2.5 shadow-sm ring-1 ring-slate-900/5">
                  <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br text-white shadow-md ${t.tile} ${t.glow}`}>
                    <Icon className="h-5 w-5" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs font-semibold text-slate-800">{f.label}</span>
                    <span className="block truncate text-sm font-bold tabular-nums text-slate-900">{form[f.key].trim()}</span>
                  </span>
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-emerald-400 to-emerald-600 text-white shadow-md shadow-emerald-600/30">
                    <PhoneCall className="h-4 w-4" />
                  </span>
                </div>
              )
            })
          )}
        </div>
        {email && !errors.supportEmail && (
          <div className="flex items-center gap-2 border-t border-slate-200 bg-white px-4 py-3 text-xs text-slate-500">
            <Mail className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{email}</span>
          </div>
        )}
      </div>
    </div>
  )
}

export default function MasterEmergency() {
  const [saved, setSaved] = useState(EMPTY)
  const [form, setForm] = useState(EMPTY)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [denied, setDenied] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const res = await adminAPI.getEmergencyHelp()
      const d = res?.data?.data?.emergencyHelp || res?.data?.data || {}
      const next = Object.fromEntries(FIELDS.map((f) => [f.key, String(d[f.key] ?? "")]))
      setSaved(next)
      setForm(next)
      setDenied(false)
    } catch (err) {
      if (err?.response?.status === 403) setDenied(true)
      else toast.error("Could not load emergency contacts")
    } finally {
      setLoading(false)
    }
  }, [])
  useEffect(() => {
    load()
  }, [load])

  const errors = useMemo(() => Object.fromEntries(FIELDS.map((f) => [f.key, check(f.kind, form[f.key])])), [form])
  const hasErrors = Object.values(errors).some(Boolean)
  const edited = FIELDS.filter((f) => form[f.key].trim() !== saved[f.key].trim()).length
  const dirty = edited > 0

  const save = async () => {
    if (!dirty || hasErrors || saving) return
    setSaving(true)
    try {
      const body = Object.fromEntries(FIELDS.map((f) => [f.key, form[f.key].trim()]))
      const res = await adminAPI.createOrUpdateEmergencyHelp(body)
      const d = res?.data?.data?.emergencyHelp || body
      const next = Object.fromEntries(FIELDS.map((f) => [f.key, String(d[f.key] ?? "")]))
      setSaved(next)
      setForm(next)
      toast.success("Emergency contacts saved. Riders see them right away.")
    } catch (err) {
      toast.error(err?.response?.data?.message || "Could not save")
    } finally {
      setSaving(false)
    }
  }

  const phonesSet = PHONES.filter((f) => saved[f.key].trim()).length

  return (
    <PageShell
      icon={PhoneCall}
      accent="red"
      title="Emergency Contacts"
      subtitle="The helpline numbers riders see in their app when something goes wrong."
      actions={
        denied || loading ? null : (
          <>
            <HeroButton disabled={!dirty || saving} onClick={() => setForm(saved)}>
              <Undo2 className="h-4 w-4" /> Discard
            </HeroButton>
            <HeroButton variant="solid" disabled={!dirty || hasErrors || saving} onClick={save}>
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} Save changes
            </HeroButton>
          </>
        )
      }
      stats={
        denied ? null : (
          <StatGrid cols={3}>
            <StatCard label="Helplines set" value={loading ? undefined : `${phonesSet} of ${PHONES.length}`} hint="Numbers riders can call" accent="emerald" icon={PhoneCall} />
            <StatCard label="Support email" value={loading ? undefined : saved.supportEmail.trim() ? "Added" : "Missing"} hint={saved.supportEmail.trim() || "Riders have no email to write to"} accent="sky" icon={Mail} />
            <StatCard label="Changes" value={loading ? undefined : dirty ? `${edited} unsaved` : "All saved"} hint={dirty ? "Save to publish to riders" : "Riders see what you see here"} accent={dirty ? "amber" : "indigo"} icon={dirty ? Save : CheckCircle2} pulse={dirty} />
          </StatGrid>
        )
      }
    >
      {denied ? (
        <div className={`${panelCls} flex items-center gap-4 p-6`}>
          <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-50 text-amber-600">
            <Lock className="h-6 w-6" />
          </span>
          <p className="text-sm text-slate-600">You do not have access to rider settings, so these numbers cannot be shown.</p>
        </div>
      ) : loading ? (
        <EmergencySkeleton />
      ) : (
        <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_24rem]">
          <div className="grid gap-4 sm:grid-cols-2">
            {FIELDS.map((f) => {
              const t = tone(f.accent)
              const Icon = f.icon
              const err = errors[f.key]
              const changed = form[f.key].trim() !== saved[f.key].trim()
              const isSet = saved[f.key].trim() !== ""
              return (
                <div key={f.key} className={`${panelCls} p-5 transition-all ${f.kind === "note" ? "sm:col-span-2" : ""} ${err ? "!ring-2 !ring-red-400" : changed ? "!ring-2 !ring-indigo-400" : ""}`}>
                  <div className="flex items-start gap-3.5">
                    <span className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br text-white shadow-lg ${t.tile} ${t.glow}`}>
                      <Icon className="h-6 w-6" aria-hidden="true" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <label htmlFor={`em-${f.key}`} className="block text-sm font-bold text-slate-900">
                        {f.label}
                      </label>
                      <p className="mt-0.5 text-xs leading-relaxed text-slate-500">{f.hint}</p>
                    </div>
                    {changed ? (
                      <span className="shrink-0 rounded-full bg-indigo-50 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-indigo-600">Edited</span>
                    ) : isSet ? (
                      <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-semibold text-emerald-600">
                        <CheckCircle2 className="h-3.5 w-3.5" /> Set
                      </span>
                    ) : (
                      <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-slate-400">
                        <Circle className="h-3.5 w-3.5" /> Not set
                      </span>
                    )}
                  </div>
                  {f.kind === "note" ? (
                    <>
                      <textarea
                        id={`em-${f.key}`}
                        rows={3}
                        maxLength={NOTE_MAX + 50}
                        value={form[f.key]}
                        onChange={(e) => setForm((s) => ({ ...s, [f.key]: e.target.value }))}
                        placeholder={f.placeholder}
                        className={`${fieldCls} mt-4 w-full resize-none`}
                      />
                      <p className="mt-1 text-right text-[11px] tabular-nums text-slate-400">
                        {form[f.key].length}/{NOTE_MAX}
                      </p>
                    </>
                  ) : (
                    <input
                      id={`em-${f.key}`}
                      type={f.kind === "email" ? "email" : "tel"}
                      inputMode={f.kind === "email" ? "email" : "tel"}
                      value={form[f.key]}
                      onChange={(e) => setForm((s) => ({ ...s, [f.key]: e.target.value }))}
                      placeholder={f.placeholder}
                      className={`${fieldCls} mt-4 h-12 w-full text-base ${f.kind === "phone" ? "font-semibold tabular-nums tracking-wide" : ""}`}
                    />
                  )}
                  {err && <p className="mt-2 text-xs font-medium text-red-600">{err}</p>}
                </div>
              )
            })}
          </div>

          {/* What a rider sees */}
          <aside className={`${panelCls} p-6 lg:sticky lg:top-24`}>
            <div className="mb-5 flex items-center justify-between">
              <h2 className="text-sm font-bold text-slate-900">Rider app preview</h2>
              <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-emerald-600">Live as you type</span>
            </div>
            <PhonePreview form={form} errors={errors} />
            <p className="mt-5 text-center text-xs leading-relaxed text-slate-400">An illustration of how the numbers will read. The app's real layout may differ a little.</p>
          </aside>
        </div>
      )}
    </PageShell>
  )
}
