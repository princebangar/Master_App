/**
 * The words on a Food home banner, set up in the admin: subtext, badge, button, where the block sits, the wash behind it and the
 * colours, plus a live preview that lays them over the picture the way the customer app does.
 * `value` holds the fields (see BANNER_TEXT_DEFAULTS); `onChange(field, v)` updates one. `title` is the heading (set in the form above).
 */
export const BANNER_TEXT_DEFAULTS = {
  subtitle: "",
  badge: "",
  ctaText: "",
  textPosition: "center-left",
  textColor: "#FFFFFF",
  accentColor: "#FF6B00",
  overlay: "gradient",
  showCountdown: false,
  endDate: "",
}

const POSITIONS = [
  ["top-left", "top-center", "top-right"],
  ["center-left", "center", "center-right"],
  ["bottom-left", "bottom-center", "bottom-right"],
]

const OVERLAYS = [
  { value: "gradient", label: "Gradient (darkens the text side)" },
  { value: "dark", label: "Dark wash" },
  { value: "light", label: "Light wash (use dark text)" },
  { value: "none", label: "None" },
]

const parts = (pos) => (pos === "center" ? ["center", "center"] : pos.split("-"))
const JUSTIFY = { top: "flex-start", center: "center", bottom: "flex-end" }
const ALIGN = { left: "flex-start", center: "center", right: "flex-end" }

/** The same wash the app draws, as a CSS background. */
function washStyle(overlay, position) {
  if (overlay === "none") return {}
  if (overlay === "dark") return { background: "rgba(0,0,0,0.42)" }
  if (overlay === "light") return { background: "rgba(255,255,255,0.6)" }
  const [row, col] = parts(position)
  if (row === "center" && col === "center") return { background: "rgba(0,0,0,0.5)" }
  // the wash is darkest at the block's own corner or edge and fades toward the far side
  const to = [row === "top" ? "bottom" : row === "bottom" ? "top" : "", col === "left" ? "right" : col === "right" ? "left" : ""].filter(Boolean).join(" ")
  return { background: `linear-gradient(${to ? `to ${to}` : "to bottom"}, rgba(0,0,0,0.8), rgba(0,0,0,0.45) 50%, rgba(0,0,0,0))` }
}

export function BannerPreview({ image, title, value }) {
  const [row, col] = parts(value.textPosition)
  const light = value.overlay === "light"
  return (
    <div
      className="relative w-full overflow-hidden rounded-2xl bg-slate-200"
      style={{ aspectRatio: "1.92 / 1", maxWidth: 520 }}
    >
      {image ? <img src={image} alt="" className="absolute inset-0 w-full h-full object-cover" /> : (
        <div className="absolute inset-0 flex items-center justify-center text-xs text-slate-500">Pick a picture to preview</div>
      )}
      <div className="absolute inset-0" style={washStyle(value.overlay, value.textPosition)} />
      <div className="absolute inset-0 flex p-3.5" style={{ justifyContent: ALIGN[col], alignItems: JUSTIFY[row] }}>
        <div className="flex flex-col gap-1.5" style={{ maxWidth: col === "center" ? "86%" : "66%", alignItems: ALIGN[col], textAlign: col }}>
          {(value.badge || value.showCountdown) && (
            <div className="flex flex-wrap items-center gap-1.5" style={{ justifyContent: ALIGN[col] }}>
              {value.badge && (
                <span className="rounded px-2 py-0.5 text-[10px] font-extrabold tracking-widest text-white" style={{ background: value.accentColor }}>
                  {value.badge}
                </span>
              )}
              {value.showCountdown && value.endDate && (
                <span className="rounded px-1.5 py-0.5 text-[10px] font-bold" style={{ background: light ? "rgba(255,255,255,0.75)" : "rgba(0,0,0,0.45)", color: light ? "#111827" : "#fff" }}>
                  Ends in …
                </span>
              )}
            </div>
          )}
          {title && (
            <div className="text-lg font-extrabold leading-snug" style={{ color: value.textColor, textShadow: light ? "none" : "0 1px 6px rgba(0,0,0,0.4)" }}>
              {title}
            </div>
          )}
          {value.subtitle && (
            <div className="text-[11.5px] leading-snug font-medium opacity-95" style={{ color: value.textColor, textShadow: light ? "none" : "0 1px 6px rgba(0,0,0,0.4)" }}>
              {value.subtitle}
            </div>
          )}
          {value.ctaText && (
            <span className="mt-0.5 inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-xs font-extrabold text-white" style={{ background: value.accentColor }}>
              {value.ctaText} →
            </span>
          )}
        </div>
      </div>
    </div>
  )
}

export default function BannerTextFields({ value, onChange, image, title, canHaveButton }) {
  const field = "w-full px-3 py-2 border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500 text-sm"
  const label = "block text-xs font-semibold text-slate-700 mb-1.5"
  return (
    <div className="mb-6 rounded-xl border border-slate-200 bg-slate-50/60 p-4">
      <h3 className="mb-3 text-sm font-bold text-slate-800">Words on the banner</h3>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="space-y-4">
          <div>
            <label className={label}>Subtext</label>
            <input className={field} maxLength={120} value={value.subtitle} onChange={(e) => onChange("subtitle", e.target.value)} placeholder="One short line under the heading" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={label}>Badge (small tag)</label>
              <input className={field} maxLength={30} value={value.badge} onChange={(e) => onChange("badge", e.target.value)} placeholder="BIRYANI FEST" />
            </div>
            <div>
              <label className={label}>Button text</label>
              <input
                className={field}
                maxLength={60}
                value={value.ctaText}
                onChange={(e) => onChange("ctaText", e.target.value)}
                placeholder="Order now"
                disabled={!canHaveButton}
                title={canHaveButton ? "" : "A button needs somewhere to go: pick a restaurant, or what the banner opens"}
              />
            </div>
          </div>
          {!canHaveButton && <p className="-mt-2 text-[11px] text-slate-500">The button only appears when the banner opens a restaurant or an app screen.</p>}

          <div>
            <label className={label}>Where the words sit</label>
            <div className="inline-grid grid-cols-3 gap-1.5 rounded-lg border border-slate-200 bg-white p-1.5">
              {POSITIONS.flat().map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => onChange("textPosition", p)}
                  title={p.replace("-", " ")}
                  aria-label={p.replace("-", " ")}
                  className={`h-7 w-10 rounded border text-[10px] font-bold ${value.textPosition === p ? "border-blue-600 bg-blue-600 text-white" : "border-slate-200 bg-slate-50 text-slate-500 hover:bg-slate-100"}`}
                >
                  {p === "center" ? "C" : p.split("-").map((s) => s[0].toUpperCase()).join("")}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className={label}>Text colour</label>
              <input type="color" className="h-9 w-full cursor-pointer rounded-lg border border-slate-300 bg-white p-1" value={value.textColor} onChange={(e) => onChange("textColor", e.target.value.toUpperCase())} />
            </div>
            <div>
              <label className={label}>Badge and button</label>
              <input type="color" className="h-9 w-full cursor-pointer rounded-lg border border-slate-300 bg-white p-1" value={value.accentColor} onChange={(e) => onChange("accentColor", e.target.value.toUpperCase())} />
            </div>
            <div>
              <label className={label}>Wash behind text</label>
              <select className={field} value={value.overlay} onChange={(e) => onChange("overlay", e.target.value)}>
                {OVERLAYS.map((o) => (
                  <option key={o.value} value={o.value}>{o.label}</option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 items-end">
            <div>
              <label className={label}>Offer ends (optional)</label>
              <input type="datetime-local" className={field} value={value.endDate} onChange={(e) => onChange("endDate", e.target.value)} />
            </div>
            <label className="flex items-center gap-2 pb-2 text-sm text-slate-700">
              <input type="checkbox" checked={value.showCountdown} disabled={!value.endDate} onChange={(e) => onChange("showCountdown", e.target.checked)} />
              Show "Ends in …" (last 3 days)
            </label>
          </div>
          <p className="-mt-2 text-[11px] text-slate-500">After the end time the banner leaves the app by itself.</p>
        </div>

        <div>
          <label className={label}>Preview (as the customer sees it)</label>
          <BannerPreview image={image} title={title} value={value} />
          <p className="mt-2 text-[11px] text-slate-500">Best picture: about 1080 × 560 (nearly 2 : 1), WebP or JPG under 150 KB. Keep the busy part of the photo away from where the words sit.</p>
        </div>
      </div>
    </div>
  )
}
