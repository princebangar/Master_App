import { Flag, ImageIcon, KeyRound, LayoutDashboard, Smartphone, Users } from "lucide-react"

/** The sidebar and the header search both read this. */
export const MENU = [
  { items: [{ to: "/developer", label: "Dashboard", icon: LayoutDashboard, end: true }] },
  { section: "PLATFORM", items: [{ to: "/developer/feature-flags", label: "Feature Flags", icon: Flag }] },
  { section: "CONFIGURATION", items: [{ to: "/developer/keys", label: "Environment & Keys", icon: KeyRound }, { to: "/developer/app-keys", label: "Mobile App Keys", icon: Smartphone }, { to: "/developer/image-storage", label: "Image Storage", icon: ImageIcon }] },
  { section: "ACCESS", items: [{ to: "/developer/accounts", label: "Developers", icon: Users }] },
]

export const searchMenu = (query) => {
  const q = query.trim().toLowerCase()
  return MENU.map((group) => ({ ...group, items: group.items.filter((i) => !q || `${group.section || ""} ${i.label}`.toLowerCase().includes(q)) }))
    .filter((group) => group.items.length)
}
