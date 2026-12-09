import * as AlertDialog from "@radix-ui/react-alert-dialog"
import { AlertTriangle, HelpCircle, LogOut, Trash2 } from "lucide-react"

const ICONS = { trash: Trash2, alert: AlertTriangle, logout: LogOut, help: HelpCircle }

/**
 * The one look for every "are you sure?" popup. Controlled: the screen owns `open`.
 * Use it directly when the action takes time (pass `loading`: both buttons lock, Escape and an outside click are ignored,
 * so a delete cannot be dismissed or sent twice mid-request). For a quick yes/no, call confirmDialog() instead.
 */
export default function ConfirmModal({
  open,
  title = "Please confirm",
  message = "",
  confirmText = "Confirm",
  cancelText = "Cancel",
  loadingText,
  tone = "default", // "danger" | "default"
  icon = "help", // trash | alert | logout | help
  loading = false,
  onConfirm,
  onCancel,
}) {
  const danger = tone === "danger"
  const Icon = ICONS[icon] || HelpCircle
  return (
    <AlertDialog.Root open={open} onOpenChange={(o) => { if (!o && !loading) onCancel?.() }}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="fixed inset-0 z-[1000] bg-slate-900/50 backdrop-blur-[2px] data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0" />
        <AlertDialog.Content
          onEscapeKeyDown={(e) => { if (loading) e.preventDefault() }}
          className="fixed left-1/2 top-1/2 z-[1001] w-[calc(100vw-32px)] max-w-[420px] -translate-x-1/2 -translate-y-1/2 rounded-2xl bg-white p-6 shadow-2xl outline-none data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95"
        >
          <div className={`mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full ${danger ? "bg-red-50 text-red-600" : "bg-blue-50 text-blue-600"}`}>
            <Icon className="h-6 w-6" aria-hidden="true" />
          </div>
          <AlertDialog.Title className="text-center text-lg font-bold text-slate-900">{title}</AlertDialog.Title>
          <AlertDialog.Description className="mt-2 whitespace-pre-line break-words text-center text-sm leading-relaxed text-slate-600">
            {message}
          </AlertDialog.Description>
          <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-center">
            {/* Cancel is first in the focus order: Enter on a fresh dialog must never delete by accident. */}
            <AlertDialog.Cancel asChild>
              <button
                type="button"
                disabled={loading}
                className="h-11 flex-1 rounded-xl border border-slate-200 bg-white px-4 text-sm font-semibold text-slate-700 transition-colors hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-300 disabled:cursor-not-allowed disabled:opacity-50 sm:min-w-[120px] sm:flex-none"
              >
                {cancelText}
              </button>
            </AlertDialog.Cancel>
            <button
              type="button"
              onClick={() => { if (!loading) onConfirm?.() }}
              disabled={loading}
              aria-busy={loading || undefined}
              className={`h-11 flex-1 rounded-xl px-4 text-sm font-semibold text-white transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60 sm:min-w-[120px] sm:flex-none ${danger ? "bg-red-600 hover:bg-red-700 focus-visible:ring-red-400" : "bg-blue-600 hover:bg-blue-700 focus-visible:ring-blue-400"}`}
            >
              {loading ? loadingText || "Please wait..." : confirmText}
            </button>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  )
}
