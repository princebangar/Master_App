// Compact before -> after list for a waiting edit of a live dish/category.
// `edits` is [{ key, label, kind: 'text' | 'images', before, after }].

export function EditBadge({ noun = "item" }) {
  return (
    <span className="inline-flex items-center rounded-full border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[11px] font-semibold text-indigo-700 whitespace-nowrap">
      Edit of a live {noun}
    </span>
  )
}

const show = (v) => (v === null || v === undefined || v === "" ? "(empty)" : String(v))

function Thumbs({ urls, after }) {
  const list = Array.isArray(urls) ? urls.filter(Boolean) : []
  if (list.length === 0) return <span className="text-xs italic text-gray-400">(none)</span>
  return (
    <span className="flex flex-wrap gap-1">
      {list.map((src, i) => (
        <img
          key={`${src}-${i}`}
          src={src}
          alt=""
          className={`h-9 w-9 rounded-md object-cover border ${after ? "border-emerald-400 ring-1 ring-emerald-300" : "border-gray-200 opacity-50"}`}
          onError={(e) => { e.target.style.display = "none" }}
        />
      ))}
    </span>
  )
}

export function EditDiff({ edits }) {
  if (!Array.isArray(edits) || edits.length === 0) return null
  return (
    <div className="mt-1.5 space-y-1 rounded-lg border border-indigo-100 bg-indigo-50/50 p-2 text-left whitespace-normal">
      {edits.map((e, i) => (
        <div key={e.key || i} className="text-xs">
          <span className="font-semibold text-gray-600">{e.label || e.key}: </span>
          {e.kind === "images" ? (
            <span className="flex flex-wrap items-center gap-2 mt-0.5">
              <Thumbs urls={e.before} />
              <span className="text-gray-400">→</span>
              <Thumbs urls={e.after} after />
            </span>
          ) : (
            <>
              <span className="text-gray-400 line-through">{show(e.before)}</span>
              <span className="mx-1 text-gray-400">→</span>
              <span className="font-bold text-emerald-700">{show(e.after)}</span>
            </>
          )}
        </div>
      ))}
    </div>
  )
}
