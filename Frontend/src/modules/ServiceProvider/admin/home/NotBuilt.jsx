import { Construction } from "lucide-react"
import { PageHeader } from "./common"

/*
 * A menu entry whose page is planned but has no services backend yet. It says so plainly instead of showing an empty or made-up list.
 */
const PAGES = {
  notifications: { title: "Notifications", plan: ["Send a notification to customers or workers", "Notification history"] },
}

export default function NotBuilt({ kind }) {
  const page = PAGES[kind] || { title: "Coming soon", plan: [] }
  return (
    <div className="p-4 lg:p-6 space-y-4">
      <PageHeader title={page.title} />
      <div className="bg-white border border-slate-200 rounded-xl p-8 text-center max-w-xl">
        <Construction className="h-8 w-8 text-amber-500 mx-auto mb-3" />
        <p className="font-medium text-slate-900">This page is not built yet</p>
        <p className="text-sm text-slate-500 mt-1">The home-services backend does not have this feature yet, so there is nothing to show here.</p>
        {page.plan.length ? (
          <div className="text-left mt-5">
            <p className="text-xs font-medium text-slate-500 mb-2">PLANNED</p>
            <ul className="text-sm text-slate-700 list-disc pl-5 space-y-1">{page.plan.map((p) => <li key={p}>{p}</li>)}</ul>
          </div>
        ) : null}
      </div>
    </div>
  )
}
