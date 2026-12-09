import { Routes, Route, Navigate, useLocation, useNavigate } from 'react-router-dom'
import { Suspense, lazy, useEffect, useLayoutEffect, useState, useRef } from 'react'
import { applyFoodUserTheme, applySavedTheme, applyTheme } from '../shared/utils/theme.js'

const NATIVE_LAST_ROUTE_KEY = 'native_last_route'

// Eagerly import the Food and Taxi service modules for fast, smooth transitions without reloads
import FoodApp from '../modules/Food/routes'
import TaxiApp from '../modules/Taxi/TaxiApp'
const AuthApp = lazy(() => import('../modules/auth/routes'))
const HelpSupportPage = lazy(() => import('../modules/auth/pages/HelpSupportPage'))
const TermsPage = lazy(() => import('../modules/auth/pages/TermsPage'))
const PrivacyPage = lazy(() => import('../modules/auth/pages/PrivacyPage'))
const PartnerApp = lazy(() => import('../modules/partner/PartnerApp'))
const DeveloperApp = lazy(() => import('../modules/Developer/DeveloperApp'))
const LandingPage = lazy(() => import('../modules/landing/LandingPage'))
const PartnerPage = lazy(() => import('../modules/landing/PartnerPage'))
import ProtectedRoute from '@food/components/ProtectedRoute'
import { useFeatureFlags } from '../config/featureFlags'

const PageLoader = () => (
  <div className="fixed top-0 left-0 right-0 z-[9999] h-1 w-full overflow-hidden bg-slate-100/60 pointer-events-none">
    <style>{`@keyframes top-load-bar{0%{left:-40%;width:40%}50%{left:20%;width:60%}100%{left:100%;width:40%}}`}</style>
    <div
      className="absolute inset-y-0 bg-gradient-to-r from-orange-500 to-[#FF6B00] rounded-full"
      style={{ animation: 'top-load-bar 1s ease-in-out infinite' }}
    />
  </div>
)

/**
 * FoodAppWrapper — Quick-spicy App. को /food prefix के साथ render करता है.
 * 
 * Quick-spicy की App.jsx में routes /restaurant, /usermain, /admin, /delivery
 * जैसे hain (bina /food prefix ke). Yahan hum useLocation se /food ke baad wala
 * path nikalne ke baad FoodApp render karte hain. FoodApp internally BrowserRouter
 * nahi use karta (sirf Routes use karta hai), isliye ye directly kaam karta hai.
 */
/*
 * Master > Feature flags: a module switched off is gone from the site too.
 *  - Taxi off: all of /taxi (the rider pages and the Taxi admin) goes to the start page.
 *  - Food off: the customer and rider pages go; /food/restaurant stays only for a Quick Commerce store signed in
 *    there (the same panel serves both, see RESTAURANT_VERTICAL_KEY in services/api/axios.js), the rest goes to /partner.
 *  - Quick Commerce off: a store's panel goes to /partner.
 */
const restaurantOnQc = () => {
  try { return localStorage.getItem('restaurant_vertical') === 'qc' } catch { return false }
}

const FoodAppWrapper = () => {
  const flags = useFeatureFlags()
  const { pathname } = useLocation()
  const inRestaurant = /^\/food\/restaurant(\/|$)/.test(pathname)
  if (inRestaurant) {
    const onQc = restaurantOnQc()
    if ((onQc && !flags.qc) || (!onQc && !flags.food)) return <Navigate to="/partner" replace />
  } else if (!flags.food) {
    return <Navigate to="/" replace />
  }
  return (
    <Suspense fallback={<PageLoader />}>
      <FoodApp />
    </Suspense>
  )
}

const TaxiAppWrapper = () => {
  const flags = useFeatureFlags()
  if (!flags.taxi) return <Navigate to="/" replace />
  return (
    <Suspense fallback={<PageLoader />}>
      <TaxiApp />
    </Suspense>
  )
}

const RedirectToFood = () => {
  const location = useLocation();
  // We safely replace the exact current pathname with a /food prefixed pathname
  // This effectively catches programmatic navigation to absolute paths like '/restaurant/login'
  // and turns them into '/food/restaurant/login'
  return <Navigate to={`/food${location.pathname}${location.search}`} replace />;
};


const AdminRouter = lazy(() => import('../modules/Food/components/admin/AdminRouter'))

const AppRoutes = () => {
  const location = useLocation()

  useLayoutEffect(() => {
    const syncThemeForCurrentRoute = () => {
      if (location.pathname.startsWith('/taxi/user')) {
        applyTheme('light')
        return
      }

      if (location.pathname.startsWith('/food/user')) {
        applyFoodUserTheme()
        return
      }

      applySavedTheme()
    }

    // Taxi user screens are currently designed as light-only. Keep the shared
    // user preference light so returning to Food does not create a mismatch.
    syncThemeForCurrentRoute()
    window.addEventListener('pageshow', syncThemeForCurrentRoute)

    return () => {
      window.removeEventListener('pageshow', syncThemeForCurrentRoute)
    }
  }, [location.pathname])

  useEffect(() => {
    if (typeof window === 'undefined') return

    const protocol = String(window.location?.protocol || '').toLowerCase()
    const userAgent = String(window.navigator?.userAgent || '').toLowerCase()
    const isNativeLikeShell =
      Boolean(window.flutter_inappwebview) ||
      Boolean(window.ReactNativeWebView) ||
      protocol === 'file:' ||
      userAgent.includes(' wv') ||
      userAgent.includes('; wv')

    if (!isNativeLikeShell) return

    const route = `${location.pathname || ''}${location.search || ''}`
    if (route.startsWith('/taxi/') || route.startsWith('/food/') || route.startsWith('/admin')) {
      localStorage.setItem(NATIVE_LAST_ROUTE_KEY, route)
    }
  }, [location.pathname, location.search])

  const [isTransitioning, setIsTransitioning] = useState(false)
  const prevPathRef = useRef(location.pathname)

  useEffect(() => {
    const prevPath = prevPathRef.current
    const currentPath = location.pathname

    const getModule = (path) => {
      if (path.startsWith('/taxi')) return 'taxi'
      if (path.startsWith('/food') || path.startsWith('/admin')) return 'food'
      return 'other'
    }

    const prevModule = getModule(prevPath)
    const currentModule = getModule(currentPath)

    if (prevModule !== currentModule) {
      setIsTransitioning(true)
      const timer = setTimeout(() => {
        setIsTransitioning(false)
      }, 600)
      prevPathRef.current = currentPath
      return () => clearTimeout(timer)
    }

    prevPathRef.current = currentPath
  }, [location.pathname])

  return (
    <>
      <Routes>
        {/* Root → public landing page (Food and Daily needs only) */}
        <Route path="/" element={<Suspense fallback={<div style={{ position: 'fixed', inset: 0, background: '#050916' }} />}><LandingPage /></Suspense>} />
        <Route path="/restaurant-partner" element={<Suspense fallback={<div style={{ position: 'fixed', inset: 0, background: '#050916' }} />}><PartnerPage kind="restaurant" /></Suspense>} />
        <Route path="/delivery-partner" element={<Suspense fallback={<div style={{ position: 'fixed', inset: 0, background: '#050916' }} />}><PartnerPage kind="delivery" /></Suspense>} />

        {/* Auth Module */}
        <Route path="/login/*" element={<Suspense fallback={<PageLoader />}><AuthApp /></Suspense>} />

        {/* Partner sign-in and registration: restaurant, store, medical store */}
        <Route path="/partner/*" element={<Suspense fallback={<PageLoader />}><PartnerApp /></Suspense>} />

        {/* Developer panel: its own sign-in and session, linked from nowhere else */}
        <Route path="/developer/*" element={<Suspense fallback={<PageLoader />}><DeveloperApp /></Suspense>} />

        {/* Support Module */}
        <Route path="/support" element={<Suspense fallback={<PageLoader />}><HelpSupportPage /></Suspense>} />

        {/* Legal & Policy Modules */}
        <Route path="/terms" element={<Suspense fallback={<PageLoader />}><TermsPage /></Suspense>} />
        <Route path="/privacy" element={<Suspense fallback={<PageLoader />}><PrivacyPage /></Suspense>} />


        {/* Food Module */}
        <Route path="/food/*" element={<FoodAppWrapper />} />

        {/* Taxi Module */}
        <Route path="/taxi/*" element={<TaxiAppWrapper />} />

        {/* Global Admin Portal - AdminRouter handles its own protection for sub-routes */}
        <Route
          path="/admin/*"
          element={
            <Suspense fallback={<PageLoader />}>
              <AdminRouter />
            </Suspense>
          }
        />

        {/* Dynamic intercept redirects for bare paths (accessed programmatically) */}
        <Route path="/user/*" element={<RedirectToFood />} />
        <Route path="/restaurant/*" element={<RedirectToFood />} />
        <Route path="/delivery/*" element={<RedirectToFood />} />
        <Route path="/usermain/*" element={<RedirectToFood />} />
        <Route path="/profile/*" element={<RedirectToFood />} />
        <Route path="/cart/*" element={<Navigate to="/food/user/cart" replace />} />
        <Route path="/orders/*" element={<RedirectToFood />} />

        {/* Fallback 404 */}
        <Route path="*" element={<Navigate to="/admin/login" replace />} />
      </Routes>
    </>
  )
}

      export default AppRoutes
