import { Suspense, useState, useEffect, useCallback } from "react"
import { Outlet, useLocation } from "react-router-dom"
import AdminSidebar from "./AdminSidebar"
import AdminNavbar from "./AdminNavbar"
import AdminPageGate from "./AdminPageGate"
import { API_BASE_URL } from "@food/api/config"
import { useAdminTheme } from "./useAdminTheme"

const debugLog = (...args) => {}
const debugWarn = (...args) => {}
const debugError = (...args) => {}

/**
 * Shown only while a page's code is still downloading: a slim moving line, not a skeleton.
 * The page draws its own skeleton once it is here, so there is exactly one.
 */
function RouteLoadingBar() {
  return (
    <div role="progressbar" aria-label="Loading page" className="relative h-0.5 w-full overflow-hidden bg-indigo-100">
      <style>{`@keyframes admin-route-bar{0%{left:-35%}100%{left:100%}}`}</style>
      <div className="absolute inset-y-0 w-1/3 rounded-full bg-indigo-600" style={{ animation: "admin-route-bar 1s ease-in-out infinite" }} />
    </div>
  )
}

export default function AdminLayout() {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
  const location = useLocation();

  // Get initial collapsed state from localStorage to set initial margin
  useEffect(() => {
    try {
      const saved = localStorage.getItem('admin_sidebar_state')
      if (saved !== null) {
        const state = JSON.parse(saved)
        if (state && typeof state.isCollapsed !== 'undefined') {
          setIsSidebarCollapsed(state.isCollapsed)
        }
      }
    } catch (e) {
      debugError('Error loading sidebar collapsed state:', e)
    }
  }, [])

  // Stable identity: the sidebar re-runs its save effect whenever this changes.
  const handleCollapseChange = useCallback((collapsed) => {
    setIsSidebarCollapsed(collapsed)
  }, [])
  const closeSidebar = useCallback(() => setSidebarOpen(false), [])
  const toggleSidebar = useCallback(() => setSidebarOpen((open) => !open), [])

  useAdminTheme()

  // The mobile drawer closes on navigation and on Escape.
  useEffect(() => { setSidebarOpen(false) }, [location.pathname])
  useEffect(() => {
    if (!sidebarOpen) return undefined
    const onKey = (e) => { if (e.key === 'Escape') setSidebarOpen(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [sidebarOpen])

  return (
    <div className="h-[100dvh] bg-neutral-200 flex overflow-hidden">
      {/* Mobile Overlay */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 bg-gray-900/50 z-[60] lg:hidden"
          onClick={closeSidebar}
        />
      )}

      {/* Sidebar */}
      <AdminSidebar
        isOpen={sidebarOpen}
        onClose={closeSidebar}
        onCollapseChange={handleCollapseChange}
      />

      {/* Main Content Area */}
      <div className={`
        flex-1 flex min-h-0 flex-col min-w-0 transition-[margin] duration-300 ease-in-out
        ${isSidebarCollapsed ? 'lg:ml-20 lg:[--admin-sidebar:5rem]' : 'lg:ml-80 lg:[--admin-sidebar:20rem]'}
      `}>
        {/* Top Navbar */}
        <AdminNavbar onMenuClick={toggleSidebar} isSidebarCollapsed={isSidebarCollapsed} />

        {/* Backend disconnected banner */}
        {!API_BASE_URL && (
          <div className="w-full bg-amber-100 border-b border-amber-300 px-4 py-2 text-center text-sm text-amber-900">
            Backend disconnected. Data is not live.
          </div>
        )}

        {/* Page Content */}
        <main className="flex-1 min-h-0 w-full max-w-full overflow-x-hidden overflow-y-auto bg-neutral-100">
          <AdminPageGate>
            {/* Keyed by path so each page mounts fresh, as it did when the artificial skeleton swapped it out. */}
            <Suspense key={location.pathname} fallback={<RouteLoadingBar />}>
              <Outlet />
            </Suspense>
          </AdminPageGate>
        </main>
      </div>
    </div>
  );
}

