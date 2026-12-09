import { useCallback, useEffect, useRef, useState } from "react"
import { Navigate, useParams } from "react-router-dom"
import { toast } from "sonner"
import api from "@food/api"
import { Textarea } from "@food/components/ui/textarea"
import { legalHtmlToPlainText, plainTextToLegalHtml } from "@food/utils/legalContentFormat"
import { CMS_PAGES, cmsPageBySlug } from "@food/utils/cmsPages"

/**
 * One editor for every CMS page in the Food admin (see utils/cmsPages.js).
 * The page is stored by key on the server, so a new page needs only an entry in that list.
 */
export default function CmsPageEditor() {
  const { slug } = useParams()
  const page = cmsPageBySlug(slug)
  if (!page) return <Navigate to={`/admin/food/cms/${CMS_PAGES[0].slug}`} replace />
  // key={slug}: switching pages in the sidebar starts a fresh editor, never showing the previous page's text.
  return <Editor key={page.key} page={page} />
}

function Editor({ page }) {
  const endpoint = `/food/admin/pages-social-media/${page.key}`
  const [state, setState] = useState("loading") // loading | ready | error
  const [saving, setSaving] = useState(false)
  const [mode, setMode] = useState("edit") // edit | preview
  const [title, setTitle] = useState(page.title)
  const [content, setContent] = useState("")
  const [updatedAt, setUpdatedAt] = useState(null)
  const saved = useRef({ title: page.title, content: "" })
  const savingRef = useRef(false)

  const load = useCallback(async () => {
    setState("loading")
    try {
      const res = await api.get(endpoint, { contextModule: "admin" })
      const data = res?.data?.data || {}
      const text = legalHtmlToPlainText(data.content || "")
      const t = data.title || page.title
      setTitle(t)
      setContent(text)
      setUpdatedAt(data.updatedAt || null)
      saved.current = { title: t, content: text }
      setState("ready")
    } catch {
      setState("error")
    }
  }, [endpoint, page.title])

  useEffect(() => {
    load()
  }, [load])

  const dirty = title !== saved.current.title || content !== saved.current.content

  const save = async () => {
    if (savingRef.current) return
    if (!title.trim()) {
      toast.error("Give the page a title")
      return
    }
    savingRef.current = true
    setSaving(true)
    try {
      const res = await api.put(endpoint, { title: title.trim(), content: plainTextToLegalHtml(content) }, { contextModule: "admin" })
      const data = res?.data?.data || {}
      setUpdatedAt(data.updatedAt || new Date().toISOString())
      saved.current = { title: title.trim(), content }
      setTitle(title.trim())
      toast.success(`${page.title} saved`)
    } catch (error) {
      toast.error(error?.response?.data?.message || `Could not save ${page.title}. Try again.`)
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  if (state === "loading") {
    return (
      <div className="flex h-full items-center justify-center bg-slate-50 p-6">
        <div className="text-center">
          <div className="mx-auto h-10 w-10 animate-spin rounded-full border-b-2 border-blue-600" />
          <p className="mt-3 text-sm text-slate-600">Loading {page.title}...</p>
        </div>
      </div>
    )
  }

  if (state === "error") {
    return (
      <div className="flex h-full items-center justify-center bg-slate-50 p-6">
        <div className="max-w-sm text-center">
          <p className="font-semibold text-slate-900">Could not load {page.title}</p>
          <p className="mt-1 text-sm text-slate-600">Check your connection and try again.</p>
          <button type="button" onClick={load} className="mt-4 rounded-lg bg-blue-600 px-5 py-2 text-sm font-medium text-white hover:bg-blue-700">
            Retry
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="h-full overflow-y-auto bg-slate-50 p-4 lg:p-6">
      <div className="mx-auto max-w-5xl">
        <div className="mb-5">
          <h1 className="text-2xl font-bold text-slate-900">{page.title}</h1>
          <p className="mt-1 text-sm text-slate-600">{page.hint}</p>
          <p className="mt-1 text-xs text-slate-500">
            {updatedAt ? `Last saved ${new Date(updatedAt).toLocaleString()}. ` : "Not published yet. "}
            Shown in the apps from the page <span className="font-mono">/food/pages/{page.key}</span>.
          </p>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
          <label className="block">
            <span className="text-sm font-semibold text-slate-700">Page title</span>
            <input
              value={title}
              maxLength={200}
              onChange={(e) => setTitle(e.target.value)}
              className="mt-2 w-full rounded-lg border border-slate-200 px-3 py-2.5 text-sm outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
            />
          </label>

          <div className="mb-3 mt-5 flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-slate-600">
              Use <span className="font-mono">#</span>, <span className="font-mono">##</span> for headings, <span className="font-mono">- </span> for bullet points and{" "}
              <span className="font-mono">**text**</span> for bold. A blank line starts a new paragraph.
            </p>
            <div className="inline-flex overflow-hidden rounded-lg border border-slate-200">
              {["edit", "preview"].map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setMode(m)}
                  className={`px-3 py-1.5 text-sm font-medium capitalize ${mode === m ? "bg-slate-900 text-white" : "bg-white text-slate-700 hover:bg-slate-50"}`}
                >
                  {m}
                </button>
              ))}
            </div>
          </div>

          {mode === "edit" ? (
            <Textarea
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder={`Write the ${page.title} here...`}
              className="min-h-[520px] w-full resize-y text-sm leading-relaxed text-slate-700"
              dir="ltr"
            />
          ) : (
            <div className="min-h-[520px] w-full rounded-md border border-slate-200 bg-white p-4">
              {content.trim() ? (
                <div
                  className="prose prose-slate max-w-none leading-relaxed prose-headings:text-slate-900 prose-p:text-slate-700 prose-strong:text-slate-900 prose-li:my-1"
                  dangerouslySetInnerHTML={{ __html: plainTextToLegalHtml(content) }}
                />
              ) : (
                <p className="text-sm text-slate-500">Nothing written yet.</p>
              )}
            </div>
          )}
        </div>

        <div className="mt-5 flex items-center justify-end gap-3">
          {dirty && <span className="text-xs text-amber-600">Unsaved changes</span>}
          <button
            type="button"
            onClick={save}
            disabled={saving || !dirty}
            className="rounded-lg bg-blue-600 px-6 py-2.5 text-sm font-medium text-white transition-colors hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {saving ? "Saving..." : "Save changes"}
          </button>
        </div>
      </div>
    </div>
  )
}
