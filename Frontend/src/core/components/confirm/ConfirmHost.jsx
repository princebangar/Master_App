import { useEffect, useState } from "react"
import ConfirmModal from "./ConfirmModal"
import { attach, settle } from "./confirmDialog"

/** Draws every confirmDialog() call. Mount once, near the root. */
export default function ConfirmHost() {
  const [item, setItem] = useState(null)
  const [last, setLast] = useState(null) // kept while the closing animation plays
  useEffect(() => attach((it) => { setItem(it); if (it) setLast(it) }), [])
  const shown = item || last || {}
  return (
    <ConfirmModal
      open={Boolean(item)}
      title={shown.title}
      message={shown.message}
      confirmText={shown.confirmText}
      cancelText={shown.cancelText}
      tone={shown.tone}
      icon={shown.icon}
      onConfirm={() => settle(true)}
      onCancel={() => settle(false)}
    />
  )
}
