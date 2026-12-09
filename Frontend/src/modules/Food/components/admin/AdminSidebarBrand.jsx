/** The top of every admin sidebar: logo, a divider, then the app name over the signed-in admin's kind. */
export default function AdminSidebarBrand({ logo, name, role, onError }) {
  return (
    <div className="flex min-w-0 flex-1 items-center gap-3">
      <span className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-lg">
        <img src={logo} alt="" className="h-full w-full object-contain" onError={onError} />
      </span>
      <span aria-hidden="true" className="h-9 w-px shrink-0 bg-neutral-700" />
      <span className="min-w-0">
        <span className="block truncate text-base font-bold leading-tight text-white">{name}</span>
        <span className="block truncate text-xs text-neutral-400">{role}</span>
      </span>
    </div>
  )
}
