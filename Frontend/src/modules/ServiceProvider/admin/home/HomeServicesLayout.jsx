import { Outlet } from "react-router-dom"

/*
 * The home-services admin pages render inside the main admin layout, whose sidebar carries the menu
 * (Frontend/src/modules/Food/utils/spSidebarMenu.js). This wrapper only hosts the nested routes.
 * (The old vendor-based pages in ../pages are no longer routed; see ../routes/index.jsx.)
 */
export default function HomeServicesLayout() {
  return (
    <div className="min-h-full bg-slate-50">
      <Outlet />
    </div>
  )
}
