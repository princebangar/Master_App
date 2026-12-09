import { LayoutDashboard } from "lucide-react"
import { developerAPI } from "../api"
import { LoadState, PageHeader, Panel, RefreshButton, useLoad } from "../components/Page"

const TONE = {
  good: "bg-emerald-50 text-emerald-700",
  warn: "bg-amber-50 text-amber-700",
  bad: "bg-red-50 text-red-700",
  idle: "bg-neutral-100 text-neutral-600",
}
const TONE_OF = { UP: "good", connected: "good", ok: "good", on: "good", DEGRADED: "warn", disabled: "idle", off: "idle" }

const Badge = ({ value }) => <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${TONE[TONE_OF[value] || "bad"]}`}>{value}</span>

const Row = ({ label, children }) => (
  <div className="flex items-center justify-between gap-4 border-b border-neutral-100 py-2 text-sm last:border-0">
    <span className="text-neutral-500">{label}</span>
    <span className="text-right text-neutral-900">{children}</span>
  </div>
)

const uptime = (s) => {
  const d = Math.floor(s / 86400)
  const h = Math.floor((s % 86400) / 3600)
  const m = Math.floor((s % 3600) / 60)
  return [d && `${d}d`, (d || h) && `${h}h`, `${m}m`].filter(Boolean).join(" ")
}

const MODULES = { food: "Food", taxi: "Taxi (Rides)", qc: "Quick Commerce", services: "Home Services" }

export default function Dashboard() {
  const state = useLoad(developerAPI.overview, "Could not load the server status")
  const { data, loading, reload } = state

  return (
    <>
      <PageHeader icon={LayoutDashboard} title="Dashboard" description="Live status of the API server that answered this request." action={<RefreshButton loading={loading} onClick={reload} />} />
      <LoadState {...state}>
        {() => (
          <div className="grid gap-4 md:grid-cols-2">
            <Panel>
              <h2 className="mb-1 text-sm font-semibold">Health</h2>
              <Row label="API"><Badge value={data.health.status} /></Row>
              <Row label="Database (MongoDB)"><Badge value={data.health.mongo} /></Row>
              <Row label="Redis"><Badge value={data.health.redis} /></Row>
            </Panel>
            <Panel>
              <h2 className="mb-1 text-sm font-semibold">Server</h2>
              <Row label="Version">{data.server.version}</Row>
              <Row label="Environment">{data.server.environment}</Row>
              <Row label="Node">{data.server.node}</Row>
              <Row label="Uptime">{uptime(data.server.uptimeSeconds)}</Row>
              <Row label="Memory">{data.server.memoryMb} MB</Row>
              <Row label="Server time">{new Date(data.server.time).toLocaleString()}</Row>
            </Panel>
            <Panel className="md:col-span-2">
              <h2 className="mb-1 text-sm font-semibold">Modules</h2>
              {Object.entries(MODULES).map(([key, label]) => (
                <Row key={key} label={label}><Badge value={data.flags[key] ? "on" : "off"} /></Row>
              ))}
            </Panel>
          </div>
        )}
      </LoadState>
    </>
  )
}
