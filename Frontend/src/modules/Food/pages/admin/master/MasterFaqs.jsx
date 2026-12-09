import { useCallback, useEffect, useMemo, useState } from "react"
import { toast } from "sonner"
import { HelpCircle, Car, Utensils, CreditCard, Plus, Trash2, ChevronUp, ChevronDown, Save, Undo2, Loader2, FolderOpen, ListChecks, Mail, Phone, Lock } from "lucide-react"
import { adminAPI } from "@food/api"
import { PageShell, StatGrid, StatCard, HeroButton, Btn, FaqSkeleton, Panel, PanelHeader, fieldCls, panelCls, tone } from "./supportUi"

/**
 * Master > Help & Support > FAQs.
 *
 * The questions and answers in the apps' Help screen: grouped in categories, each category
 * holding its FAQs. This edits the same `help_support` page the apps read, and saves it in one go.
 */
const ICONS = [
  { value: "HelpCircle", label: "General", icon: HelpCircle },
  { value: "Car", label: "Rides", icon: Car },
  { value: "Utensils", label: "Food", icon: Utensils },
  { value: "CreditCard", label: "Payments", icon: CreditCard },
]
const iconOf = (name) => ICONS.find((i) => i.value === name)?.icon || HelpCircle
const BLANK = { title: "Help & Support", description: "We are here to help you.", contactEmail: "", contactPhone: "", categories: [] }
const Q_MAX = 300
const A_MAX = 3000

const normalise = (d = {}) => ({
  title: d.title || BLANK.title,
  description: d.description || BLANK.description,
  contactEmail: d.contactEmail || "",
  contactPhone: d.contactPhone || "",
  categories: (Array.isArray(d.categories) ? d.categories : []).map((c) => ({
    ...c,
    title: String(c?.title ?? ""),
    icon: c?.icon || "HelpCircle",
    faqs: (Array.isArray(c?.faqs) ? c.faqs : []).map((f) => ({ question: String(f?.question ?? ""), answer: String(f?.answer ?? "") })),
  })),
})

/** A stat-card-shaped box you can type in. */
function ContactCard({ icon: Icon, accent, label, type, value, onChange, placeholder }) {
  const t = tone(accent)
  return (
    <label className="group relative flex cursor-text items-center gap-3.5 overflow-hidden rounded-2xl bg-white p-4 shadow-lg shadow-slate-900/5 ring-1 ring-slate-900/5 transition-all focus-within:ring-2 focus-within:ring-indigo-400">
      <span aria-hidden="true" className={`pointer-events-none absolute -right-7 -top-7 h-24 w-24 rounded-full bg-gradient-to-br opacity-[0.13] ${t.tile}`} />
      <span className={`relative flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br text-white shadow-md ${t.tile} ${t.glow}`}>
        <Icon className="h-5 w-5" />
      </span>
      <span className="relative min-w-0 flex-1">
        <span className="block text-xs font-medium text-slate-500">{label}</span>
        <input type={type} value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} className="mt-0.5 w-full bg-transparent text-sm font-semibold text-slate-900 placeholder:font-normal placeholder:text-slate-300 focus:outline-none" />
      </span>
    </label>
  )
}

export default function MasterFaqs() {
  const [data, setData] = useState(BLANK)
  const [saved, setSaved] = useState(JSON.stringify(BLANK))
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [denied, setDenied] = useState(false)
  const [active, setActive] = useState(0)
  const [newCategory, setNewCategory] = useState("")
  const [confirm, setConfirm] = useState(null) // "cat" or "faq-<index>": a delete waiting for its second click
  const [showErrors, setShowErrors] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const res = await adminAPI.getHelpSupportContent()
      const next = normalise(res?.data?.data)
      setData(next)
      setSaved(JSON.stringify(next))
      setDenied(false)
    } catch (err) {
      if (err?.response?.status === 403) setDenied(true)
      else toast.error("Could not load the FAQs")
    } finally {
      setLoading(false)
    }
  }, [])
  useEffect(() => {
    load()
  }, [load])

  // A delete asks twice; the second ask lapses on its own.
  useEffect(() => {
    if (!confirm) return undefined
    const t = setTimeout(() => setConfirm(null), 4000)
    return () => clearTimeout(t)
  }, [confirm])

  const dirty = JSON.stringify(data) !== saved
  const cats = data.categories
  const cat = cats[Math.min(active, Math.max(0, cats.length - 1))]
  const catIndex = cat ? cats.indexOf(cat) : -1
  const faqCount = useMemo(() => cats.reduce((a, c) => a + c.faqs.length, 0), [cats])

  const setCats = (fn) => setData((d) => ({ ...d, categories: fn(d.categories) }))
  const patchCat = (i, patch) => setCats((list) => list.map((c, k) => (k === i ? { ...c, ...patch } : c)))
  const patchFaq = (j, patch) => setCats((list) => list.map((c, k) => (k === catIndex ? { ...c, faqs: c.faqs.map((f, m) => (m === j ? { ...f, ...patch } : f)) } : c)))

  const addCategory = () => {
    const title = newCategory.trim()
    if (!title) return toast.error("Give the category a name")
    setCats((list) => [...list, { title, icon: "HelpCircle", faqs: [] }])
    setActive(cats.length)
    setNewCategory("")
  }
  const removeCategory = () => {
    if (confirm !== "cat") return setConfirm("cat")
    setConfirm(null)
    setCats((list) => list.filter((_, k) => k !== catIndex))
    setActive(0)
  }
  const addFaq = () => patchCat(catIndex, { faqs: [...cat.faqs, { question: "", answer: "" }] })
  const moveFaq = (j, dir) => {
    const to = j + dir
    if (to < 0 || to >= cat.faqs.length) return
    const next = [...cat.faqs]
    ;[next[j], next[to]] = [next[to], next[j]]
    patchCat(catIndex, { faqs: next })
  }
  const removeFaq = (j) => {
    if (confirm !== `faq-${j}`) return setConfirm(`faq-${j}`)
    setConfirm(null)
    patchCat(catIndex, { faqs: cat.faqs.filter((_, m) => m !== j) })
  }

  const problems = useMemo(() => {
    const out = []
    cats.forEach((c, i) => {
      if (!c.title.trim()) out.push(`Category ${i + 1} needs a name`)
      c.faqs.forEach((f, j) => {
        if (!f.question.trim() || !f.answer.trim()) out.push(`${c.title.trim() || `Category ${i + 1}`}: FAQ ${j + 1} needs a question and an answer`)
      })
    })
    return out
  }, [cats])

  const save = async () => {
    if (!dirty || saving) return
    if (problems.length) {
      setShowErrors(true)
      return toast.error(problems[0])
    }
    setSaving(true)
    try {
      const body = {
        ...data,
        title: data.title.trim(),
        description: data.description.trim(),
        contactEmail: data.contactEmail.trim(),
        contactPhone: data.contactPhone.trim(),
        categories: cats.map((c) => ({ ...c, title: c.title.trim(), faqs: c.faqs.map((f) => ({ question: f.question.trim(), answer: f.answer.trim() })) })),
      }
      const res = await adminAPI.saveHelpSupportContent(body)
      const next = normalise(res?.data?.data || body)
      setData(next)
      setSaved(JSON.stringify(next))
      setShowErrors(false)
      toast.success("FAQs saved. The apps show them right away.")
    } catch (err) {
      toast.error(err?.response?.data?.message || "Could not save the FAQs")
    } finally {
      setSaving(false)
    }
  }
  const discard = () => {
    setData(JSON.parse(saved))
    setShowErrors(false)
    setConfirm(null)
  }

  const CatIcon = cat ? iconOf(cat.icon) : HelpCircle

  return (
    <PageShell
      icon={HelpCircle}
      accent="amber"
      title="FAQs"
      subtitle="The questions and answers in the apps' Help screen, grouped by topic."
      actions={
        denied || loading ? null : (
          <>
            <HeroButton disabled={!dirty || saving} onClick={discard}>
              <Undo2 className="h-4 w-4" /> Discard
            </HeroButton>
            <HeroButton variant="solid" disabled={!dirty || saving} onClick={save}>
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} Save changes
            </HeroButton>
          </>
        )
      }
      stats={
        denied ? null : (
          <StatGrid>
            <StatCard label="Categories" value={loading ? undefined : cats.length} accent="amber" icon={FolderOpen} />
            <StatCard label="FAQs in total" value={loading ? undefined : faqCount} accent="indigo" icon={ListChecks} />
            <ContactCard icon={Mail} accent="sky" label="Help email" type="email" value={data.contactEmail} onChange={(v) => setData((d) => ({ ...d, contactEmail: v }))} placeholder="help@yourcompany.com" />
            <ContactCard icon={Phone} accent="emerald" label="Help phone" type="tel" value={data.contactPhone} onChange={(v) => setData((d) => ({ ...d, contactPhone: v }))} placeholder="+91 98765 43210" />
          </StatGrid>
        )
      }
    >
      {denied ? (
        <div className={`${panelCls} flex items-center gap-4 p-6`}>
          <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-50 text-amber-600">
            <Lock className="h-6 w-6" />
          </span>
          <p className="text-sm text-slate-600">You do not have access to edit Help content.</p>
        </div>
      ) : loading ? (
        <FaqSkeleton />
      ) : (
        <>
          <div className="grid items-start gap-6 lg:grid-cols-[19rem_minmax(0,1fr)]">
            {/* Categories */}
            <Panel className="overflow-hidden lg:sticky lg:top-24">
              <PanelHeader title="Categories" count={cats.length} />
              <div className="space-y-1 p-2.5">
                {cats.length === 0 && <p className="px-2 py-6 text-center text-sm text-slate-400">No categories yet.</p>}
                {cats.map((c, i) => {
                  const Icon = iconOf(c.icon)
                  const isActive = i === catIndex
                  const bad = showErrors && !c.title.trim()
                  return (
                    <button
                      key={i}
                      type="button"
                      onClick={() => {
                        setActive(i)
                        setConfirm(null)
                      }}
                      aria-current={isActive ? "true" : undefined}
                      className={`flex w-full items-center gap-3 rounded-2xl p-2.5 text-left transition-all ${isActive ? "bg-gradient-to-r from-amber-50 to-white shadow-sm ring-1 ring-amber-200" : "hover:bg-slate-50"} ${bad ? "!ring-2 !ring-red-400" : ""}`}
                    >
                      <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl transition-all ${isActive ? "bg-gradient-to-br from-amber-400 to-orange-500 text-white shadow-md shadow-amber-500/30" : "bg-slate-100 text-slate-500"}`}>
                        <Icon className="h-5 w-5" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-semibold text-slate-900">{c.title || "Untitled"}</span>
                        <span className="block text-xs text-slate-500">
                          {c.faqs.length} FAQ{c.faqs.length === 1 ? "" : "s"}
                        </span>
                      </span>
                    </button>
                  )
                })}
              </div>
              <div className="flex gap-2 border-t border-slate-100 p-3">
                <input value={newCategory} onChange={(e) => setNewCategory(e.target.value)} onKeyDown={(e) => e.key === "Enter" && addCategory()} placeholder="New category" className={`${fieldCls} min-w-0 flex-1 py-2`} />
                <Btn variant="primary" onClick={addCategory} aria-label="Add category">
                  <Plus className="h-4 w-4" /> Add
                </Btn>
              </div>
            </Panel>

            {/* The open category and its FAQs */}
            <section className="space-y-4">
              {!cat ? (
                <Panel className="flex flex-col items-center gap-3 px-6 py-16 text-center">
                  <span className="relative flex h-20 w-20 items-center justify-center">
                    <span aria-hidden="true" className="absolute inset-0 rounded-3xl bg-gradient-to-br from-amber-400 to-orange-500 opacity-10" />
                    <span aria-hidden="true" className="absolute inset-2 rounded-2xl bg-white shadow-sm ring-1 ring-slate-900/5" />
                    <FolderOpen className="relative h-8 w-8 text-amber-600" />
                  </span>
                  <p className="text-base font-semibold text-slate-800">Start with a category</p>
                  <p className="max-w-sm text-sm leading-relaxed text-slate-500">A category is a topic, like Payments or Orders. Add one on the left, then put its questions inside.</p>
                </Panel>
              ) : (
                <>
                  <Panel className="flex flex-wrap items-center gap-4 p-5">
                    <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-amber-400 to-orange-500 text-white shadow-lg shadow-amber-500/30">
                      <CatIcon className="h-7 w-7" />
                    </span>
                    <div className="min-w-[12rem] flex-1">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Category name</span>
                      <input
                        value={cat.title}
                        onChange={(e) => patchCat(catIndex, { title: e.target.value })}
                        placeholder="e.g. Payments"
                        aria-label="Category name"
                        className={`mt-0.5 block w-full rounded-lg border-b-2 bg-transparent px-1 py-0.5 text-xl font-bold tracking-tight text-slate-900 transition-colors placeholder:font-normal placeholder:text-slate-300 focus:border-indigo-500 focus:outline-none ${showErrors && !cat.title.trim() ? "border-red-400" : "border-transparent hover:border-slate-200"}`}
                      />
                    </div>
                    <div className="inline-flex gap-1 rounded-xl bg-slate-100/80 p-1" role="group" aria-label="Icon">
                      {ICONS.map((o) => {
                        const Icon = o.icon
                        const on = cat.icon === o.value
                        return (
                          <button key={o.value} type="button" title={o.label} aria-pressed={on} onClick={() => patchCat(catIndex, { icon: o.value })} className={`rounded-lg p-2.5 transition-all ${on ? "bg-white text-amber-600 shadow-sm" : "text-slate-500 hover:text-slate-800"}`}>
                            <Icon className="h-4 w-4" />
                          </button>
                        )
                      })}
                    </div>
                    <Btn variant={confirm === "cat" ? "danger" : "ghostDanger"} size="sm" onClick={removeCategory}>
                      <Trash2 className="h-3.5 w-3.5" /> {confirm === "cat" ? "Click again to delete" : "Delete"}
                    </Btn>
                  </Panel>

                  {cat.faqs.map((f, j) => {
                    const badQ = showErrors && !f.question.trim()
                    const badA = showErrors && !f.answer.trim()
                    return (
                      <Panel key={j} className="overflow-hidden">
                        <div className="flex items-center gap-3 border-b border-slate-100 bg-gradient-to-r from-amber-50/70 to-white px-5 py-3">
                          <span className="flex h-7 w-7 items-center justify-center rounded-full bg-gradient-to-br from-amber-400 to-orange-500 text-xs font-bold text-white shadow-sm shadow-amber-500/30">{j + 1}</span>
                          <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">FAQ</span>
                          <span className="ml-auto flex items-center gap-1">
                            <Btn variant="ghost" size="sm" disabled={j === 0} onClick={() => moveFaq(j, -1)} aria-label="Move up">
                              <ChevronUp className="h-4 w-4" />
                            </Btn>
                            <Btn variant="ghost" size="sm" disabled={j === cat.faqs.length - 1} onClick={() => moveFaq(j, 1)} aria-label="Move down">
                              <ChevronDown className="h-4 w-4" />
                            </Btn>
                            <Btn variant={confirm === `faq-${j}` ? "danger" : "ghostDanger"} size="sm" onClick={() => removeFaq(j)} aria-label="Delete FAQ">
                              <Trash2 className="h-3.5 w-3.5" /> {confirm === `faq-${j}` ? "Click again" : ""}
                            </Btn>
                          </span>
                        </div>
                        <div className="space-y-4 p-5">
                          <div>
                            <div className="mb-1.5 flex items-center justify-between">
                              <label className="text-xs font-semibold uppercase tracking-wider text-slate-400">Question</label>
                              <span className="text-[11px] tabular-nums text-slate-400">
                                {f.question.length}/{Q_MAX}
                              </span>
                            </div>
                            <input value={f.question} maxLength={Q_MAX} onChange={(e) => patchFaq(j, { question: e.target.value })} placeholder="e.g. How do I track my order?" className={`${fieldCls} h-12 w-full text-base font-semibold ${badQ ? "!border-red-400" : ""}`} />
                          </div>
                          <div>
                            <div className="mb-1.5 flex items-center justify-between">
                              <label className="text-xs font-semibold uppercase tracking-wider text-slate-400">Answer</label>
                              <span className="text-[11px] tabular-nums text-slate-400">
                                {f.answer.length}/{A_MAX}
                              </span>
                            </div>
                            <textarea value={f.answer} rows={4} maxLength={A_MAX} onChange={(e) => patchFaq(j, { answer: e.target.value })} placeholder="Write the answer the way you would tell a customer." className={`${fieldCls} w-full resize-y leading-relaxed ${badA ? "!border-red-400" : ""}`} />
                          </div>
                          {(badQ || badA) && <p className="text-xs font-medium text-red-600">Fill in both the question and the answer, or delete this FAQ.</p>}
                        </div>
                      </Panel>
                    )
                  })}

                  <button
                    type="button"
                    onClick={addFaq}
                    className="flex w-full items-center justify-center gap-2 rounded-3xl border-2 border-dashed border-slate-300 bg-white/60 py-5 text-sm font-semibold text-slate-600 transition-all hover:border-amber-400 hover:bg-amber-50 hover:text-amber-700"
                  >
                    <span className="flex h-7 w-7 items-center justify-center rounded-full bg-slate-100 text-slate-500 transition-colors group-hover:bg-amber-100">
                      <Plus className="h-4 w-4" />
                    </span>
                    Add a FAQ to {cat.title.trim() || "this category"}
                  </button>
                </>
              )}
            </section>
          </div>

          {dirty && (
            <div className="sticky bottom-4 z-20 flex flex-wrap items-center gap-3 rounded-2xl bg-white/95 px-5 py-3.5 shadow-2xl shadow-slate-900/20 ring-1 ring-indigo-200 backdrop-blur">
              <span className="relative flex h-2.5 w-2.5">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-amber-400 opacity-75" />
                <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-amber-500" />
              </span>
              <p className="min-w-0 flex-1 text-sm font-medium text-slate-700">You have unsaved changes.{showErrors && problems.length ? ` ${problems[0]}.` : ""}</p>
              <Btn onClick={discard} disabled={saving}>
                <Undo2 className="h-4 w-4" /> Discard
              </Btn>
              <Btn variant="primary" onClick={save} disabled={saving}>
                {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} Save changes
              </Btn>
            </div>
          )}
        </>
      )}
    </PageShell>
  )
}
