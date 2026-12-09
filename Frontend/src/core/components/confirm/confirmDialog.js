/**
 * A promise-based replacement for window.confirm, drawn by <ConfirmHost /> (mounted once in AppProviders).
 *
 *   if (!(await confirmDialog("Delete this banner?"))) return
 *   if (!(await confirmDialog({ title: "Delete banner?", message: "...", confirmText: "Delete", tone: "danger" }))) return
 *
 * A plain string is enough: the tone (danger / default), the title, the icon and the confirm button's words are worked out from it.
 * Resolves true on confirm, false on Cancel, Escape or a click outside. Without a host on the page it falls back to window.confirm.
 */
let listener = null
const queue = []
let current = null

const VERBS = [
  [/\b(delete|deleting)\b/i, { title: "Delete this?", confirmText: "Yes, delete", tone: "danger", icon: "trash" }],
  [/\b(remove|take .* out of|detach|unlink)\b/i, { title: "Remove this?", confirmText: "Yes, remove", tone: "danger", icon: "trash" }],
  [/\b(reject|decline)\b/i, { title: "Reject this?", confirmText: "Yes, reject", tone: "danger", icon: "alert" }],
  [/\b(block|suspend|deactivate|disable|revoke)\b/i, { title: "Please confirm", confirmText: "Yes, continue", tone: "danger", icon: "alert" }],
  [/\b(log ?out|sign ?out)\b/i, { title: "Log out?", confirmText: "Log out", tone: "default", icon: "logout" }],
  [/\b(cancel|clear|reset|discard|cannot be undone|permanently)\b/i, { title: "Are you sure?", confirmText: "Yes, continue", tone: "danger", icon: "alert" }],
]
const DEFAULT = { title: "Please confirm", confirmText: "Confirm", tone: "default", icon: "help" }

/** Words for the dialog, taken from a plain message. Exported for the host and for tests. */
export function describe(input) {
  const o = typeof input === "string" ? { message: input } : { ...(input || {}) }
  const message = String(o.message ?? "")
  const hit = VERBS.find(([re]) => re.test(message))
  const base = hit ? hit[1] : DEFAULT
  return {
    title: o.title || base.title,
    message,
    confirmText: o.confirmText || base.confirmText,
    cancelText: o.cancelText || "Cancel",
    tone: o.tone || base.tone,
    icon: o.icon || base.icon,
  }
}

const next = () => {
  if (current || !queue.length || !listener) return
  current = queue.shift()
  listener(current)
}

export function confirmDialog(input) {
  if (!listener) {
    // No host mounted (a screen rendered outside the app shell): keep the old behaviour rather than silently confirming.
    return Promise.resolve(typeof window !== "undefined" ? window.confirm(typeof input === "string" ? input : input?.message || "Are you sure?") : false)
  }
  return new Promise((resolve) => {
    queue.push({ ...describe(input), resolve })
    next()
  })
}

/** Called by the host. */
export function settle(value) {
  const item = current
  current = null
  if (item) item.resolve(value)
  listener?.(null)
  // The next one waits a tick so the closing animation of this one is not cut short.
  setTimeout(next, 120)
}

export function attach(fn) {
  listener = fn
  return () => {
    if (listener === fn) listener = null
    // A host that goes away must not leave a caller waiting forever.
    if (current) { current.resolve(false); current = null }
    while (queue.length) queue.shift().resolve(false)
  }
}
