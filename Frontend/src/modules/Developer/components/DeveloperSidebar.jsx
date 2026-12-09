import { useState } from "react"
import { NavLink } from "react-router-dom"
import { ChevronLeft, ChevronRight, LogOut, Search, X } from "lucide-react"
import { developerAPI } from "../api"
import { searchMenu } from "../menu"
import AdminSidebarBrand from "@food/components/admin/AdminSidebarBrand"

const itemCls = "flex items-center gap-2.5 rounded-lg px-3 py-2 text-left text-base font-bold transition-all duration-300"

export default function DeveloperSidebar({ brand, open, collapsed, onClose, onToggleCollapse }) {
  const [query, setQuery] = useState("")
  const narrow = collapsed && !open // the mobile drawer is always full width
  const groups = searchMenu(narrow ? "" : query)

  return (
    <aside
      className={`fixed left-0 top-0 z-[70] flex h-[100dvh] w-[min(20rem,calc(100vw-1.5rem))] flex-col overflow-hidden border-r border-neutral-800 bg-black transition-all duration-300 ease-in-out lg:z-40 lg:translate-x-0 ${open ? "translate-x-0" : "-translate-x-full"} ${collapsed ? "lg:w-20" : "lg:w-80"}`}
    >
      <div className="shrink-0 border-b border-neutral-800 bg-black px-3 py-3">
        <div className="mb-3 flex items-center justify-between gap-1">
          {!narrow && <AdminSidebarBrand logo={brand.logo} name={brand.name} role="Developer" onError={brand.onLogoError} />}
          {narrow && (
            <span className="mx-auto flex h-10 w-10 items-center justify-center rounded-lg bg-white/5 ring-1 ring-white/10">
              <img src={brand.logo} alt={brand.name} className="h-10 w-10 object-contain" />
            </span>
          )}
          <button
            type="button"
            onClick={onToggleCollapse}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            className={`hidden rounded-lg p-1.5 text-neutral-300 hover:bg-white/5 hover:text-white lg:inline-flex`}
          >
            {collapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronLeft className="h-4 w-4" />}
          </button>
          <button type="button" onClick={onClose} aria-label="Close menu" className="text-neutral-300 hover:text-white lg:hidden">
            <X className="h-5 w-5" />
          </button>
        </div>
        {!narrow && (
          <>
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-neutral-400" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search Menu..."
                autoComplete="off"
                spellCheck={false}
                className="h-10 w-full rounded-lg border border-[#262626] bg-[#111111] pl-9 pr-9 text-sm text-white placeholder:text-neutral-400 focus:border-white/40 focus:outline-none focus:ring-2 focus:ring-white/40"
              />
              {query && (
                <button type="button" onClick={() => setQuery("")} aria-label="Clear search" className="absolute right-3 top-1/2 -translate-y-1/2 text-neutral-400 hover:text-white">
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>
          </>
        )}
      </div>

      <nav className="developer-sidebar-scroll min-h-0 flex-1 space-y-2 overflow-y-auto overscroll-y-contain px-3 py-3">
        {!groups.length && <p className="px-3 py-12 text-sm font-medium text-neutral-300">No menu items found</p>}
        {groups.map((group, i) => (
          <div key={group.section || "top"} className={i > 0 ? "mt-4 border-t border-neutral-800/60 pt-4" : ""}>
            {group.section && !narrow && <p className="mb-2 px-3 py-2 text-base font-semibold text-neutral-300">{group.section}</p>}
            <div className="space-y-1">
              {group.items.map(({ to, label, icon: Icon, end }) => (
                <NavLink
                  key={to}
                  to={to}
                  end={end}
                  onClick={onClose}
                  title={narrow ? label : undefined}
                  className={({ isActive }) => `${itemCls} border ${isActive ? "border-white/15 bg-white/10 text-white" : "border-transparent text-neutral-100 hover:bg-white/5 hover:text-white"} ${narrow ? "justify-center px-2" : ""}`}
                >
                  {({ isActive }) => (
                    <>
                      <Icon className={`h-4 w-4 shrink-0 transition-all duration-300 ${isActive ? "scale-110 text-white" : "text-neutral-300"}`} />
                      {!narrow && <span>{label}</span>}
                    </>
                  )}
                </NavLink>
              ))}
            </div>
          </div>
        ))}
        <div className="mt-4 border-t border-neutral-800/60 pt-4">
          <button type="button" onClick={developerAPI.logout} title={narrow ? "Log out" : undefined} className={`${itemCls} w-full text-red-500 hover:bg-red-500/10 hover:text-red-400 ${narrow ? "justify-center px-2" : ""}`}>
            <LogOut className="h-4 w-4 shrink-0" />
            {!narrow && <span>Log out</span>}
          </button>
        </div>
      </nav>
    </aside>
  )
}
