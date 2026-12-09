import { Users } from "lucide-react"
import { developerAPI } from "../api"
import { LoadState, PageHeader, Panel, RefreshButton, useLoad } from "../components/Page"

export default function Accounts() {
  const state = useLoad(developerAPI.accounts, "Could not load developer accounts")
  const { data, loading, reload } = state

  return (
    <>
      <PageHeader
        icon={Users} title="Developers"
        description="Accounts that can open this panel. Access is given or removed only on the server: npm run admin:developer -- <email> (add --off to remove)."
        action={<RefreshButton loading={loading} onClick={reload} />}
      />
      <LoadState {...state}>
        {() => (
          <Panel className="overflow-x-auto p-0">
            {data.accounts.length === 0 ? (
              <p className="p-4 text-sm text-neutral-500">No developer accounts.</p>
            ) : (
              <table className="w-full text-left text-sm">
                <thead className="text-xs text-neutral-500">
                  <tr>{["Name", "Email", "Status", "Last sign-in"].map((h) => <th key={h} className="px-4 py-3 font-medium">{h}</th>)}</tr>
                </thead>
                <tbody>
                  {data.accounts.map((a) => (
                    <tr key={a.id} className="border-t border-neutral-100">
                      <td className="px-4 py-3">{a.name}</td>
                      <td className="px-4 py-3">{a.email}</td>
                      <td className="px-4 py-3">{a.isActive ? "Active" : "Deactivated"}</td>
                      <td className="px-4 py-3 text-neutral-500">{a.lastLoginAt ? new Date(a.lastLoginAt).toLocaleString() : "Never"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Panel>
        )}
      </LoadState>
    </>
  )
}
