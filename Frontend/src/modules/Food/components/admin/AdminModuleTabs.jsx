import { Settings } from "lucide-react"
import { cn } from "@food/utils/utils"

const COLOR = { food: "bg-orange-500", quick: "bg-green-500", taxi: "bg-red-500", services: "bg-violet-500", medical: "bg-sky-500" }
const ORDER = ["food", "quick", "taxi", "services", "medical"]

/**
 * The module switcher at the top of every admin sidebar: one row of small tabs, the open module in its own colour,
 * and Global (the Master panel) below. Which tabs exist, and where they go, is decided by each sidebar.
 */
export default function AdminModuleTabs({ modules, master }) {
  const tabs = ORDER.map((key) => modules.find((m) => m && m.key === key)).filter(Boolean)
  return (
    <div className="space-y-1.5">
      {tabs.length > 0 && (
        <div
          role="tablist"
          aria-label="Switch admin module"
          className="grid gap-0.5 rounded-lg border border-[#262626] bg-[#111111] p-0.5"
          style={{ gridTemplateColumns: `repeat(${tabs.length}, minmax(0, 1fr))` }}
        >
          {tabs.map((tab) => (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={Boolean(tab.active)}
              disabled={tab.disabled}
              title={tab.disabled ? `${tab.label} is not available yet` : tab.label}
              onClick={tab.onClick}
              className={cn(
                "h-5 min-w-0 truncate rounded px-0.5 text-[8px] font-bold uppercase leading-none tracking-wide",
                tab.disabled
                  ? "cursor-not-allowed text-neutral-600"
                  : tab.active
                    ? cn("text-white shadow-[0_3px_8px_rgba(0,0,0,0.25)]", COLOR[tab.key])
                    : "text-gray-300 hover:bg-white/10 hover:text-white"
              )}
            >
              {tab.label}
            </button>
          ))}
        </div>
      )}
      {master && (
        <button
          type="button"
          onClick={master.onClick}
          aria-current={master.active ? "page" : undefined}
          className={cn(
            "flex h-6 w-full items-center justify-center gap-1.5 rounded-md border px-2 text-[10px] font-bold uppercase tracking-wide",
            master.active
              ? "border-red-600 bg-red-600 text-white shadow-[0_3px_8px_rgba(0,0,0,0.25)]"
              : "border-red-600/50 text-red-400 hover:bg-red-600/15 hover:text-red-300"
          )}
        >
          <Settings className="h-3 w-3 shrink-0" />
          <span>Global</span>
        </button>
      )}
    </div>
  )
}
