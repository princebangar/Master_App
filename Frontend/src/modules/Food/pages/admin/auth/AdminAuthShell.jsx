import { useFeatureFlags, adminModuleOn } from "@/config/featureFlags"
import { useAdminTheme } from "@food/components/admin/useAdminTheme"

// What the console runs, shown on the brand panel; modules switched off are left out.
const MODULES = [
  { key: "food", label: "Food", note: "Restaurants and riders" },
  { key: "quickCommerce", label: "Quick", note: "Stores and groceries" },
  { key: "taxi", label: "Taxi", note: "Rides and drivers" },
  { key: "serviceProvider", label: "Home services", note: "Bookings and pros" },
]

/** Shared frame for the admin sign-in screens: charcoal brand panel (wide screens) beside a plain form column. */
export default function AdminAuthShell({ logo, name, children }) {
  useAdminTheme()
  const flags = useFeatureFlags()
  const modules = MODULES.filter((m) => adminModuleOn(flags, m.key))

  return (
    <div className="grid min-h-screen bg-white text-neutral-900 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
      {/* Brand panel: same charcoal as the admin sidebar */}
      <aside className="hidden flex-col justify-between bg-[#171717] px-12 py-10 text-[#fafafa] lg:flex">
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-white p-1.5">
            <img src={logo} alt="" className="h-full w-full object-contain" />
          </span>
          <span className="text-base font-medium">{name}</span>
        </div>

        <div className="max-w-sm">
          <p className="text-sm text-[#8f8f8f]">Admin console</p>
          <h1 className="mt-3 text-3xl font-medium leading-tight tracking-tight">
            Every order, ride and booking, run from one place
          </h1>
          {modules.length > 0 && (
            <ul className="mt-10 border-t border-white/10">
              {modules.map((m, i) => (
                <li key={m.key} className="flex items-baseline gap-4 border-b border-white/10 py-3.5">
                  <span className="w-5 font-mono text-xs text-[#8f8f8f] tabular-nums">{String(i + 1).padStart(2, "0")}</span>
                  <span className="text-sm font-medium">{m.label}</span>
                  <span className="ml-auto text-sm text-[#8f8f8f]">{m.note}</span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <p className="flex items-center gap-2 text-xs text-[#8f8f8f]">
          <span className="h-1.5 w-1.5 rounded-full bg-[#f07a3e]" />
          For {name} staff only
        </p>
      </aside>

      <main className="flex min-h-screen flex-col px-6 py-10 sm:px-12">
        <div className="flex items-center gap-3 lg:hidden">
          <img src={logo} alt="" className="h-9 w-9 object-contain" />
          <span className="text-base font-medium">{name}</span>
        </div>
        <div className="flex flex-1 items-center justify-center">
          <div className="w-full max-w-[360px] py-12">{children}</div>
        </div>
        <p className="text-xs text-neutral-400">&copy; {new Date().getFullYear()} {name}</p>
      </main>
    </div>
  )
}

/* Shared control styles for the sign-in screens */
export const AUTH_INPUT =
  "h-11 rounded-lg border-neutral-300 bg-white px-3 text-sm shadow-none placeholder:text-neutral-400 focus-visible:border-neutral-500 focus-visible:ring-2 focus-visible:ring-[#c2410c]/20 [&::-ms-reveal]:hidden [&::-webkit-password-reveal-button]:hidden"
export const AUTH_LABEL = "text-sm font-medium text-neutral-800"
export const AUTH_BUTTON =
  "h-11 w-full rounded-lg bg-[#c2410c] text-sm font-medium text-white shadow-none transition-colors hover:bg-[#9a3412] disabled:opacity-60"
export const AUTH_EYE =
  "absolute right-1 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-md text-neutral-400 transition-colors hover:text-neutral-800 disabled:opacity-50"
