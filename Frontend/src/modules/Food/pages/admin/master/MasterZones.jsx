import { Link } from "react-router-dom"
import { ArrowUpRight, Bike, Car, ShoppingBasket, UtensilsCrossed, Wrench } from "lucide-react"
import { useFeatureFlags, adminModuleOn } from "@/config/featureFlags"
import { useAdminAccess, hasPanel } from "@food/utils/adminAccess"

/*
 * Master > System > Zones. Zones are not shared: Food, Quick Commerce, Taxi and Home services each keep their own
 * (FoodZone, QCZone, TaxiZone, SVZone on the server) with their own rules. This page says so and opens each module's
 * zone screen. A module switched off, or outside a sub-admin's panels, is not listed.
 */
const MODULES = [
  {
    key: "food",
    panel: "food",
    name: "Food",
    icon: UtensilsCrossed,
    use: "Where customers can order food and which restaurants deliver there",
    to: "/admin/food/zone-setup",
  },
  {
    key: "quickCommerce",
    panel: "quickCommerce",
    name: "Quick Commerce",
    icon: ShoppingBasket,
    use: "Where grocery orders are taken and which store serves them",
    to: "/admin/quick-commerce/zone-setup",
  },
  {
    key: "taxi",
    panel: "taxi",
    name: "Taxi",
    icon: Car,
    use: "Where rides can be booked, with each zone's fares",
    to: "/taxi/admin/pricing/zone",
  },
  {
    key: "serviceProvider",
    panel: "serviceProvider",
    name: "Home services",
    icon: Wrench,
    use: "Where workers take bookings",
    to: "/admin/sp/zones",
  },
]

export default function MasterZones() {
  const flags = useFeatureFlags()
  const access = useAdminAccess()
  const shown = MODULES.filter((m) => adminModuleOn(flags, m.key) && hasPanel(access, m.panel))

  return (
    <div className="min-h-full bg-slate-50 p-4 lg:p-6">
      <div className="mx-auto max-w-4xl space-y-4">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">Zones</h1>
          <p className="mt-1 max-w-2xl text-sm text-slate-500">
            Each module draws its own areas, so a zone made for Food does not cover Taxi or Home services. Open the module whose zones you want to change.
          </p>
        </div>

        {shown.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-300 bg-white px-6 py-12 text-center text-sm text-slate-500">
            No module with zones is switched on for you
          </div>
        ) : (
          <div className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white">
            {shown.map(({ key, name, icon: Icon, use, to }) => (
              <Link
                key={key}
                to={to}
                className="group flex items-center gap-4 px-5 py-4 transition-colors first:rounded-t-xl last:rounded-b-xl hover:bg-slate-50"
              >
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-500">
                  <Icon className="h-4 w-4" strokeWidth={1.5} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium text-slate-900">{name} zones</span>
                  <span className="block truncate text-sm text-slate-500">{use}</span>
                </span>
                <span className="hidden font-mono text-xs text-slate-400 sm:inline">{to}</span>
                <ArrowUpRight className="h-4 w-4 shrink-0 text-slate-300 transition-colors group-hover:text-slate-600" strokeWidth={1.5} />
              </Link>
            ))}
          </div>
        )}

        <p className="flex items-start gap-2 text-xs text-slate-500">
          <Bike className="mt-0.5 h-3.5 w-3.5 shrink-0" strokeWidth={1.5} />
          Delivery riders shared by Food and Quick Commerce follow the zones of the order they carry.
        </p>
      </div>
    </div>
  )
}
