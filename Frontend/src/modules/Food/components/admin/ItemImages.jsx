import { useRef, useState } from "react"
import { ChevronLeft, ChevronRight, ImagePlus, Star, X } from "lucide-react"
import { toast } from "sonner"
import { IMAGE_SIZES } from "@food/constants/imageSizes"

/**
 * Multi-photo control for a dish / product (admin panel).
 * The first photo is the cover (the item's `image`); the whole list goes out as `images` (max MAX_ITEM_IMAGES).
 * State shape: entries = [{ id, url?, file?, preview }] -- `url` is a photo the server already holds, `file` is a new
 * photo that is uploaded on save (see uploadImageEntries), so nothing is sent until the admin presses Save.
 */
export const MAX_ITEM_IMAGES = 6
const MAX_BYTES = 10 * 1024 * 1024

let seq = 0
const nextId = () => `img-${Date.now()}-${seq++}`

/** Photos an item already has: `images` when the server sent a list, else the single `image` (older items). */
export const itemImageUrls = (item, placeholders = []) => {
  const list = Array.isArray(item?.images) ? item.images : []
  const urls = (list.length ? list : [item?.image]).filter((u) => typeof u === "string" && u.trim() && !placeholders.includes(u))
  return [...new Set(urls)].slice(0, MAX_ITEM_IMAGES)
}

export const entriesFromUrls = (urls = []) => urls.map((url) => ({ id: nextId(), url, preview: url }))

/** Uploads the new photos (in order) and returns the final list of urls, cover first. `upload(file)` resolves to a url. */
export async function uploadImageEntries(entries, upload) {
  const urls = []
  for (const e of entries) {
    if (e.file) {
      const url = await upload(e.file)
      if (!url) throw new Error("A photo could not be uploaded")
      urls.push(url)
    } else if (e.url) {
      urls.push(e.url)
    }
  }
  return urls
}

export function ItemImagesField({ value = [], onChange, max = MAX_ITEM_IMAGES, disabled = false }) {
  const input = useRef(null)
  const entries = Array.isArray(value) ? value : []

  const add = (fileList) => {
    const room = max - entries.length
    const picked = Array.from(fileList || [])
    if (picked.length === 0) return
    const ok = []
    for (const f of picked) {
      if (!String(f.type || "").startsWith("image/")) { toast.error(`${f.name} is not an image`); continue }
      if (f.size > MAX_BYTES) { toast.error(`${f.name} is larger than 10 MB`); continue }
      ok.push(f)
    }
    if (ok.length > room) toast.error(`You can add up to ${max} photos`)
    const take = ok.slice(0, Math.max(0, room)).map((file) => ({ id: nextId(), file, preview: URL.createObjectURL(file) }))
    if (take.length) onChange([...entries, ...take])
    if (input.current) input.current.value = ""
  }
  const remove = (id) => {
    const gone = entries.find((e) => e.id === id)
    if (gone?.file && gone.preview) URL.revokeObjectURL(gone.preview)
    onChange(entries.filter((e) => e.id !== id))
  }
  const makeCover = (id) => {
    const pick = entries.find((e) => e.id === id)
    if (pick) onChange([pick, ...entries.filter((e) => e.id !== id)])
  }

  return (
    <div>
      <div className="mb-1 flex items-center justify-between">
        <label className="block text-sm font-medium text-slate-700">
          Photos <span className="text-red-600">*</span> <span className="font-normal text-slate-400">({entries.length}/{max}, the first one is the cover)</span>
        </label>
      </div>
      <div className="flex flex-wrap gap-3">
        {entries.map((e, i) => (
          <div key={e.id} className="relative h-24 w-24 overflow-hidden rounded-lg border border-slate-200 bg-slate-50">
            <img src={e.preview} alt={`Photo ${i + 1}`} className="h-full w-full object-cover" />
            {i === 0 ? (
              <span className="absolute left-1 top-1 rounded bg-slate-900/80 px-1.5 py-0.5 text-[10px] font-semibold text-white">Cover</span>
            ) : (
              <button
                type="button"
                disabled={disabled}
                onClick={() => makeCover(e.id)}
                title="Make cover"
                aria-label={`Make photo ${i + 1} the cover`}
                className="absolute left-1 top-1 flex h-6 w-6 items-center justify-center rounded-full bg-white/90 text-amber-600 shadow hover:bg-white"
              >
                <Star className="h-3.5 w-3.5" />
              </button>
            )}
            <button
              type="button"
              disabled={disabled}
              onClick={() => remove(e.id)}
              title="Remove photo"
              aria-label={`Remove photo ${i + 1}`}
              className="absolute right-1 top-1 flex h-6 w-6 items-center justify-center rounded-full bg-white/90 text-red-600 shadow hover:bg-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        ))}
        {entries.length < max ? (
          <button
            type="button"
            disabled={disabled}
            onClick={() => input.current?.click()}
            className="flex h-24 w-24 flex-col items-center justify-center gap-1 rounded-lg border-2 border-dashed border-slate-300 text-xs font-medium text-slate-500 hover:border-slate-400 hover:bg-slate-50"
          >
            <ImagePlus className="h-5 w-5" />
            Add photo
          </button>
        ) : null}
      </div>
      <p className="mt-1 text-xs text-slate-500">{IMAGE_SIZES.dish}</p>
      <input ref={input} type="file" accept="image/*" multiple className="hidden" onChange={(e) => add(e.target.files)} />
    </div>
  )
}

/** Read-only gallery: a big photo with arrows and swipe, and a strip of thumbnails under it. One photo = just the photo. */
export function ItemGallery({ urls = [], alt = "Item photo", className = "", onError }) {
  const list = (Array.isArray(urls) ? urls : []).filter(Boolean)
  const [at, setAt] = useState(0)
  const touch = useRef(null)
  if (list.length === 0) return null
  const idx = Math.min(at, list.length - 1)
  const go = (d) => setAt((cur) => (Math.min(cur, list.length - 1) + d + list.length) % list.length)
  return (
    <div className={className}>
      <div
        className="relative overflow-hidden rounded-xl border border-slate-200 bg-slate-50"
        onTouchStart={(e) => { touch.current = e.touches[0].clientX }}
        onTouchEnd={(e) => {
          if (touch.current == null || list.length < 2) return
          const dx = e.changedTouches[0].clientX - touch.current
          touch.current = null
          if (Math.abs(dx) > 40) go(dx < 0 ? 1 : -1)
        }}
      >
        <img src={list[idx]} alt={`${alt} ${idx + 1} of ${list.length}`} onError={onError} className="h-56 w-full object-cover" />
        {list.length > 1 ? (
          <>
            <button type="button" onClick={() => go(-1)} aria-label="Previous photo" className="absolute left-2 top-1/2 -translate-y-1/2 rounded-full bg-black/45 p-1.5 text-white hover:bg-black/60">
              <ChevronLeft className="h-4 w-4" />
            </button>
            <button type="button" onClick={() => go(1)} aria-label="Next photo" className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full bg-black/45 p-1.5 text-white hover:bg-black/60">
              <ChevronRight className="h-4 w-4" />
            </button>
            <span className="absolute bottom-2 right-2 rounded-full bg-black/55 px-2 py-0.5 text-[11px] font-semibold text-white">{idx + 1}/{list.length}</span>
          </>
        ) : null}
      </div>
      {list.length > 1 ? (
        <div className="mt-2 flex gap-2 overflow-x-auto pb-1">
          {list.map((u, i) => (
            <button
              key={`${u}-${i}`}
              type="button"
              onClick={() => setAt(i)}
              aria-label={`Show photo ${i + 1}`}
              className={`h-14 w-14 shrink-0 overflow-hidden rounded-lg border-2 ${i === idx ? "border-slate-900" : "border-transparent opacity-70"}`}
            >
              <img src={u} alt="" className="h-full w-full object-cover" />
            </button>
          ))}
        </div>
      ) : null}
    </div>
  )
}
