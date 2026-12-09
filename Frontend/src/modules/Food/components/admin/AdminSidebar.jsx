import { useState, useEffect, useMemo } from "react"
import { Link, useLocation, useNavigate } from "react-router-dom"
import {
  Search,
  FileText,
  Calendar,
  Clock,
  Receipt,
  AlertTriangle,
  CheckCircle2,
  MapPin,
  Link as LinkIcon,
  UtensilsCrossed,
  Building2,
  FolderTree,
  Plus,
  Utensils,
  Megaphone,
  Send,
  ChevronDown,
  ChevronRight,
  ChevronLeft,
  X,
  LayoutDashboard,
  Gift,
  DollarSign,
  Image,
  Bell,
  MessageSquare,
  Mail,
  Users,
  Wallet,
  Award,
  Truck,
  Wrench,
  CalendarCheck,
  Shapes,
  HardHat,
  Star,
  Package,
  CreditCard,
  Settings,
  SlidersHorizontal,
  LayoutGrid,
  UserCog,
  Bike,
  Ticket,
  User,
  Globe,
  Palette,
  Camera,
  LogIn,
  Database,
  Zap,
  Phone,
  IndianRupee,
  PiggyBank,
  Lock,
  ShoppingBasket,
  Pill,
  Percent,
  ShieldCheck,
} from "lucide-react"
import AdminModuleTabs from "./AdminModuleTabs"
import AdminSidebarBrand from "./AdminSidebarBrand"
import { cn } from "@food/utils/utils"
import { Input } from "@food/components/ui/input"

import { adminSidebarMenu } from "@food/utils/adminSidebarMenu"
import { masterSidebarMenu, getMasterSidebarMenu } from "@food/utils/masterSidebarMenu"
import { inMasterContext, rememberPanel } from "@food/utils/masterContext"
import { taxiSidebarMenu } from "@food/utils/taxiSidebarMenu"
import { qcSidebarMenu } from "@food/utils/qcSidebarMenu"
import { spSidebarMenu } from "@food/utils/spSidebarMenu"
import { withHeadings } from "@food/utils/menuHeadings"
import { adminAPI } from "@food/api"
import { svAdmin } from "@/modules/ServiceProvider/admin/home/api"
import { rulesFor, VERTICAL } from "@food/utils/verticalVocabulary"
import { getCachedSettings, loadBusinessSettings } from "@food/utils/businessSettings"
import quickSpicyLogo from "@food/assets/super-app-logo.png"
import { useSettings } from "../../../Taxi/shared/context/SettingsContext"
import { useAdminAccess, filterMenuForAccess, hasPanel, isRestricted } from "@food/utils/adminAccess"
import { useFeatureFlags } from "@/config/featureFlags"
/**
 * Which service tabs this admin may see.
 *
 * Reads servicesAccess off the stored admin session. Fails OPEN on purpose: if the
 * session predates this field, or is unparseable, show every tab rather than hide a
 * service from someone entitled to it. The backend is the real gate -- an admin
 * without access gets 403 from the API regardless of what the sidebar renders.
 */
const useServiceAccess = () =>
  useMemo(() => {
    const showAll = { food: true, taxi: true, serviceProvider: true, quickCommerce: true }
    try {
      const raw = localStorage.getItem("admin_user") || sessionStorage.getItem("admin_user")
      if (!raw) return showAll
      const admin = JSON.parse(raw)
      const access = admin?.servicesAccess
      if (!Array.isArray(access) || access.length === 0) return showAll
      if (admin?.adminLevel === "platform_superadmin") return showAll
      return {
        food: access.includes("food"),
        taxi: access.includes("taxi"),
        serviceProvider: access.includes("serviceProvider"),
        quickCommerce: access.includes("quickCommerce"),
      }
    } catch {
      return showAll
    }
  }, [])

/**
 * One quiet look for every group: the icon takes the muted text colour, and only the group that holds the current
 * page shows the accent. Groups are told apart by name and icon, not by ten different colours.
 */
const NEUTRAL_TONE = { chip: "text-[var(--sb-ink-faint)]", on: "text-[var(--sb-accent)]" }
const MASTER_TONES = {}
const DEFAULT_TONE = NEUTRAL_TONE
/** Master's groups have their own colour; any other label (Food's sections and groups) gets a steady one from its name. */
const toneForLabel = (label = "") => MASTER_TONES[label] || DEFAULT_TONE

const debugLog = (...args) => {}
const debugWarn = (...args) => {}
const debugError = (...args) => {}


// Icon mapping
const iconMap = {
  // Registered explicitly: an unmapped name falls back to Utensils, so a missing
  // entry shows a fork beside Platform Settings rather than failing visibly.
  SlidersHorizontal,
  LayoutGrid,
  LayoutDashboard,
  Bike,
  Ticket,
  Percent,
  ShieldCheck,
  Pill,
  UtensilsCrossed,
  Building2,
  FileText,
  Calendar,
  Clock,
  Receipt,
  AlertTriangle,
  CheckCircle2,
  MapPin,
  Link: LinkIcon,
  FolderTree,
  Plus,
  Utensils,
  Megaphone,
  Send,
  Gift,
  DollarSign,
  Image,
  Bell,
  MessageSquare,
  Mail,
  Users,
  Wallet,
  Award,
  Truck,
  Package,
  CreditCard,
  Settings,
  UserCog,
  User,
  Globe,
  Palette,
  Camera,
  LogIn,
  Database,
  Zap,
  Phone,
  IndianRupee,
  PiggyBank,
  CalendarCheck,
  Shapes,
  Wrench,
  HardHat,
  Star,
  Lock,
  X,
}

/**
 * Which vertical's admin the operator is currently in.
 *
 * The menu in adminSidebarMenu hardcodes 68 /admin/food/... paths. Quick-commerce
 * renders these SAME screens (see AdminRouter), so without rebasing, its sidebar shows
 * food's links and clicking any of them navigates the operator back out into food.
 *
 * Add a base here when another vertical starts reusing these screens.
 */
const FOOD_ADMIN_BASE = "/admin/food"
const REUSED_ADMIN_BASES = ["/admin/quick-commerce"]

export const currentAdminBase = (pathname = "") =>
  REUSED_ADMIN_BASES.find((base) => pathname.startsWith(base)) || FOOD_ADMIN_BASE

/**
 * A food admin path as it lives in the panel for `base`. Quick Commerce calls
 * its sellers stores, so /restaurants there is /stores (see AdminRouter).
 */
export const rebaseAdminPath = (path, base) => {
  if (typeof path !== "string" || !path.startsWith(FOOD_ADMIN_BASE) || base === FOOD_ADMIN_BASE) return path
  const rest = path.slice(FOOD_ADMIN_BASE.length)
  return `${base}${rest.replace(/^\/restaurants(?=\/|$|\?)/, "/stores")}`
}

/** The same, for the panel the operator is in now: for in-page links on shared screens. */
export const verticalAdminPath = (path) =>
  rebaseAdminPath(path, currentAdminBase(typeof window === "undefined" ? "" : window.location.pathname))

export const getVerticalTitle = (base = "", customName = "") => {
  const name = (customName || "Aodo").trim()
  if (base === "/admin/quick-commerce") {
    return name.toLowerCase().endsWith("quick") ? name : `${name} Quick`
  }
  if (base === "/admin/food") {
    return name.toLowerCase().endsWith("food") ? name : `${name} Food`
  }
  return name
}

/**
 * What the panel calls itself per vertical. The screens are shared; the words on them
 * must not be, or the operator cannot tell which vertical they are editing -- which is
 * exactly how quick-commerce banner uploads ended up in food.
 */
const VERTICAL_BRANDING = {
  "/admin/food": { title: "Aodo Food", labels: {} },
  "/admin/quick-commerce": {
    title: "Aodo Quick",
    labels: {
      "FOOD MANAGEMENT": "PRODUCT MANAGEMENT",
      "RESTAURANT MANAGEMENT": "SELLER MANAGEMENT",
    },
    // Word-level rewrites applied to EVERY menu label, not just section headers.
    // The first branding pass only mapped the two headers, so the items under them
    // ("Food Approval", "Restaurants List") still read as the food vertical.
    //
    // Sourced from verticalVocabulary.js rather than listed here, so the sidebar and
    // the in-page shim cannot drift apart -- this copy had only the title-case half
    // of the table and would have missed a lower-case label.
    words: rulesFor(VERTICAL.QUICK_COMMERCE),
    // A restaurant's delivery radius exists only on the food API; the
    // quick-commerce fork has no such route, so the link would open a page
    // that can only fail.
    // Food only: the cancellation window lives on the food API.
    // Outlets sit under a restaurant (brand); a quick-commerce seller has one store and no outlets.
    hiddenPaths: ['/admin/food/delivery-radius', '/admin/food/order-cancellation', '/admin/food/outlets', '/admin/food/outlets/documents', '/admin/food/stock'],
    hiddenSections: ['CMS Pages'], // food only: the pages are the food apps' policies
    // Stock is counted per product size in quick commerce; food dishes are not.
    // First in the menu: it is what a grocery operator checks most.
    extraSectionsFirst: true,
    extraSections: [
      {
        type: "section",
        label: "INVENTORY",
        items: [{ type: "link", label: "Stock", path: "/admin/quick-commerce/stock", icon: "Package" }],
      },
    ],
  },
}

export const brandingFor = (base) => VERTICAL_BRANDING[base] || VERTICAL_BRANDING[FOOD_ADMIN_BASE]

/** Re-point every menu path at `base`. Returns the menu untouched for food. */
export const rebaseAdminMenu = (nodes, base) => {
  if (base === FOOD_ADMIN_BASE || !Array.isArray(nodes)) return nodes
  const rebase = (path) => rebaseAdminPath(path, base)
  const { labels, words = [], hiddenPaths = [], hiddenSections = [], onlyPaths } = brandingFor(base)
  const relabel = (label) => {
    if (!label) return label
    if (labels[label]) return labels[label]
    return words.reduce((text, [pattern, replacement]) => text.replace(pattern, replacement), label)
  }
  /*
   * A vertical that names `onlyPaths` gets those links and nothing else.
   *
   * Applied before rebasing, so the list is written in the food paths the
   * shared menu actually holds. A section or an expandable survives only if
   * something inside it did -- otherwise the menu keeps empty headings, which
   * read as broken rather than as deliberately spare.
   */
  const keeps = (node) => {
    if (!onlyPaths) return true
    if (node.path) return onlyPaths.includes(node.path)
    const children = node.items || node.subItems
    return Array.isArray(children) && children.some(keeps)
  }

  const rebased = nodes
    .filter((node) => !(node.path && hiddenPaths.includes(node.path)))
    .filter((node) => !(node.label && hiddenSections.includes(node.label)))
    .filter(keeps)
    .map((node) => ({
      ...node,
      ...(node.path ? { path: rebase(node.path) } : {}),
      ...(node.label ? { label: relabel(node.label) } : {}),
      ...(node.items ? { items: rebaseAdminMenu(node.items, base) } : {}),
      ...(node.subItems ? { subItems: rebaseAdminMenu(node.subItems, base) } : {}),
    }))
  // Only at the top level: a nested call would append the vertical's own
  // sections inside every expandable item it recursed into.
  const { extraSections = [], extraSectionsFirst = false } = brandingFor(base)
  if (nodes !== adminSidebarMenu || extraSections.length === 0) return rebased
  if (!extraSectionsFirst) return [...rebased, ...extraSections]
  // Keep MASTER (platform-wide screens) above everything, then this vertical's own.
  const masterAt = rebased.findIndex((n) => n.label === "MASTER")
  return masterAt === -1
    ? [...extraSections, ...rebased]
    : [...rebased.slice(0, masterAt + 1), ...extraSections, ...rebased.slice(masterAt + 1)]
}

export default function AdminSidebar({ isOpen = false, onClose, onCollapseChange }) {
  const { activeLogo } = useSettings()
  const location = useLocation()
  const adminBase = currentAdminBase(location.pathname)
  const access = useAdminAccess()
  // Master > Feature flags: a module switched off is gone from the panel (its tile, its menu, its links in Master).
  const flags = useFeatureFlags()
  // A sub-admin sees only what they were given. The server refuses the rest
  // anyway; hiding it here is what makes the panel usable rather than a wall of
  // "no access" screens.
  /*
   * Master is its OWN panel, not a section bolted on top of food's menu.
   *
   * Its paths live under /admin/master, which currentAdminBase does not
   * recognise, so it falls back to the food base and the whole food menu --
   * orders, restaurants, riders -- rendered underneath the three Master links.
   * An operator who switched to Master was still looking at Food.
   *
   * While inside Master the menu is the MASTER section and nothing else, and
   * everywhere else that section is gone: it was repeated at the top of Food,
   * Quick and Medical, so the same five screens appeared in four places. The
   * switcher tab is how you reach Master now, exactly as for every other panel.
   */
  // Master also covers the module-hosted screens it links to, when they were opened from Master (utils/masterContext.js).
  const inMaster = inMasterContext(location.pathname)
  useEffect(() => { rememberPanel(location.pathname) }, [location.pathname])
  // Taxi has its own menu (utils/taxiSidebarMenu.js), never rebased: its paths are /taxi/admin/...
  const inTaxi = location.pathname.startsWith("/taxi/admin")
  // Quick Commerce has its dedicated menu (utils/qcSidebarMenu.js) tailored for grocery/dark-store operations
  const inQC = location.pathname.startsWith("/admin/quick-commerce")
  const allowedTaxi = useMemo(() => filterMenuForAccess(taxiSidebarMenu, access) || [], [access])
  const allowedQC = useMemo(() => filterMenuForAccess(qcSidebarMenu, access) || [], [access])
  // Service Provider (home services) has its own menu (utils/spSidebarMenu.js); its pages are mounted at /admin/sp/*
  const inSP = location.pathname.startsWith("/admin/sp")
  const allowedSP = useMemo(() => filterMenuForAccess(spSidebarMenu, access) || [], [access])
  const allowedMenu = useMemo(
    () => filterMenuForAccess(rebaseAdminMenu(adminSidebarMenu, adminBase), access) || [],
    [adminBase, access],
  )
  /*
   * The Master screens this admin may actually open, already filtered by their
   * permissions. Derived rather than gated on "is an owner": /admin/master/admins
   * resolves to the `subadmins` permission, not __owner__, so a sub-admin who
   * was given it can open Admin Accounts. Taking the section out of Food while
   * hiding the Master tab from them would strand that screen with no way in.
   */
  // Master has its own menu (utils/masterSidebarMenu.js), never rebased: its
  // links point at named services and must stay put whichever panel you came from.
  const allowedMaster = useMemo(
    () => filterMenuForAccess(getMasterSidebarMenu({ flags }), access) || [],
    [access, flags],
  )
  const masterItems = useMemo(
    () =>
      allowedMaster
        .flatMap((section) => section.items || [])
        .flatMap((item) => (item.path ? [item] : item.subItems || [])),
    [allowedMaster],
  )
  const verticalMenu = useMemo(
    // Food switched off: the shared screens Master links to under /admin/food keep the Master menu, not Food's.
    () => (inMaster || !flags.food ? allowedMaster : inTaxi ? allowedTaxi : inQC ? allowedQC : inSP ? allowedSP : allowedMenu.filter((node) => node.label !== "MASTER")),
    [allowedMenu, allowedMaster, allowedTaxi, allowedQC, allowedSP, inMaster, inTaxi, inQC, inSP, flags.food],
  )
  const navigate = useNavigate()
  const storedAccess = useServiceAccess()
  const serviceAccess = isRestricted(access)
    ? {
        food: hasPanel(access, "food"),
        taxi: hasPanel(access, "taxi"),
        serviceProvider: hasPanel(access, "serviceProvider"),
        quickCommerce: hasPanel(access, "quickCommerce"),
      }
    : { ...storedAccess, serviceProvider: storedAccess.serviceProvider !== false }
  const [searchQuery, setSearchQuery] = useState("")
  const [badges, setBadges] = useState({})
  // The four modules. A module switched off in Master > Feature flags is not shown at all; of the rest, only
  // the ones this build has switched on (and this admin may open) are clickable, the others stay visible but disabled.
  const flagOf = { food: flags.food, taxi: flags.taxi, quick: flags.qc, services: flags.services }
  const moduleTiles = [
    { key: "food", label: "Food", short: "Food", icon: UtensilsCrossed, to: "/admin/food", enabled: Boolean(serviceAccess.food), active: !inMaster && (location.pathname.includes("/admin/food") || location.pathname === "/admin" || location.pathname === "/admin/") },
    { key: "taxi", label: "Taxi", short: "Taxi", icon: Truck, to: "/taxi/admin/dashboard", enabled: Boolean(serviceAccess.taxi), active: location.pathname.startsWith("/taxi") },
    { key: "quick", label: "Quick Commerce", short: "Quick", icon: ShoppingBasket, to: "/admin/quick-commerce", enabled: Boolean(serviceAccess.quickCommerce), active: location.pathname.startsWith("/admin/quick-commerce") },
    { key: "services", label: "Service Provider", short: "Services", icon: Wrench, to: "/admin/sp/dashboard", enabled: Boolean(serviceAccess.serviceProvider), active: location.pathname.startsWith("/admin/sp") },
  ].filter((m) => flagOf[m.key] !== false)

  useEffect(() => {
    const fetchBadges = async () => {
      try {
        const res = await adminAPI.getSidebarBadges()
        if (res?.data?.success) {
          setBadges(res.data.counts || {})
        }
      } catch (error) {
        debugError("Error fetching sidebar badges:", error)
      }
    }
    fetchBadges()
    const timer = setInterval(fetchBadges, 60000)
    return () => clearInterval(timer)
  }, [])

  // Home services keeps its own counts (pending workers, waiting withdrawals); fetched only while the admin is in /admin/sp.
  const [spBadges, setSpBadges] = useState({})
  useEffect(() => {
    if (!inSP) return undefined
    const fetchSp = async () => {
      const [w, p, t] = await Promise.allSettled([
        svAdmin.workers.list({ limit: 1 }), svAdmin.finance.payouts({ status: "pending", limit: 1 }), svAdmin.tickets.list({ waiting: "1", limit: 1 }),
      ])
      const td = t.status === "fulfilled" ? t.value?.data?.data : null
      setSpBadges({
        workersPending: w.status === "fulfilled" ? w.value?.data?.data?.counts?.pending || 0 : 0,
        payoutsPending: p.status === "fulfilled" ? p.value?.data?.data?.counts?.pending?.count || 0 : 0,
        ticketsWaiting: td?.total || 0, // not closed, and the customer or worker spoke last
        ticketsOpen: td?.counts?.open || 0,
        refundOpen: td?.counts?.refundOpen || 0,
      })
    }
    fetchSp()
    const timer = setInterval(fetchSp, 60000)
    return () => clearInterval(timer)
  }, [inSP])
  const spBadgeKeys = useMemo(() => {
    const byPath = new Map()
    const byLabel = new Map()
    for (const section of spSidebarMenu) for (const item of section.items || []) {
      if (item.spBadge) (item.path ? byPath.set(item.path, item.spBadge) : byLabel.set(item.label, item.spBadge))
      for (const sub of item.subItems || []) if (sub.spBadge) byPath.set(sub.path, sub.spBadge)
    }
    return { byPath, byLabel }
  }, [])

  const getBadgeCount = (label = "", path = "") => {
    // In home services only its own counts show: its labels ("Support Tickets", "Requests waiting") must not pick up Food's counts.
    if (inSP) {
      const key = (path && spBadgeKeys.byPath.get(path)) || (!path && spBadgeKeys.byLabel.get(label))
      return key ? spBadges[key] || 0 : 0
    }
    const l = label.toLowerCase()
    const p = path?.toLowerCase() || ""

    if (p.includes("restaurants/joining-request")) return badges.restaurants
    if (p.includes("delivery-partners/join-request")) return badges.deliveryPartners
    if (p.includes("support/tickets")) return (badges.userSupportTickets || 0) + (badges.deliverySupportTickets || 0)
    if (p.includes("support/safety")) return badges.safetyReports
    if (p.includes("delivery-withdrawal")) return badges.deliveryWithdrawals
    if (p.includes("restaurant-withdraws")) return badges.restaurantWithdrawals
    if (l.includes("food approval")) return badges.foodApprovals
    if (l === "foods") return badges.foods
    if (l === "restaurants" || l.includes("new joining request")) return badges.restaurants
    if (l.includes("restaurant complaints")) return badges.restaurantComplaints
    if (p.includes("orders/pending")) return badges.orders
    if (p.includes("offline-payments")) return badges.offlinePayments
    if (l.includes("support tickets")) return l.includes("delivery") ? badges.deliverySupportTickets : badges.userSupportTickets
    if (l.includes("withdrawal")) return l.includes("delivery") ? badges.deliveryWithdrawals : badges.restaurantWithdrawals
    if (l.includes("emergency help")) return badges.emergencyHelp
    if (l.includes("earning addon history")) return badges.earningAddons
    if (l.includes("safety emergency reports")) return badges.safetyReports
    if (l === "deliveryman" && !p.includes("join-request")) return badges.deliveryPartners // expandable parent
    if (l.includes("join-request")) return badges.deliveryPartners
    return 0
  }
  const [logoUrl, setLogoUrl] = useState(() => getCachedSettings()?.logo?.url || null)
  const [companyName, setCompanyName] = useState(() => getCachedSettings()?.companyName || null)
  // In Master the heading names the panel, not the vertical whose base the
  // path happened to fall back to.
  const displayTitle = inMaster ? "Global" : inSP ? "Home Services" : inTaxi ? ((n) => (n.toLowerCase().endsWith("taxi") ? n : `${n} Taxi`))(getVerticalTitle("", companyName)) : getVerticalTitle(adminBase, companyName)

  // Business settings ship logo.url as "" until an operator uploads one, so on a fresh
  // install both activeLogo and logoUrl are empty and the expanded rail rendered
  // <img src="">, which paints a broken-image icon. Resolve the source once, fall back
  // to the bundled mark, and let a dead remote URL fall back the same way.
  const logoSrc = activeLogo || logoUrl || quickSpicyLogo
  const handleLogoError = (e) => {
    if (e.target.src !== quickSpicyLogo) e.target.src = quickSpicyLogo
  }

  // Load business settings logo
  useEffect(() => {
    const loadLogo = async () => {
      try {
        // First check cache
        let cached = getCachedSettings()
        if (cached) {
          if (cached.logo?.url) {
            setLogoUrl(cached.logo.url)
          }
          if (cached.companyName) {
            setCompanyName(cached.companyName)
          }
        }

        // Always try to load fresh data to ensure we have the latest
        const settings = await loadBusinessSettings()
        if (settings) {
          if (settings.logo?.url) {
            setLogoUrl(settings.logo.url)
          }
          if (settings.companyName) {
            setCompanyName(settings.companyName)
          }
        }
      } catch (error) {
        debugError('Error loading logo:', error)
      }
    }

    // Load immediately
    loadLogo()

    // Also try after a small delay to ensure DOM is ready
    const timeoutId = setTimeout(() => {
      loadLogo()
    }, 100)

    // Listen for business settings updates
    const handleSettingsUpdate = () => {
      const cached = getCachedSettings()
      if (cached) {
        if (cached.logo?.url) {
          setLogoUrl(cached.logo.url)
        }
        if (cached.companyName) {
          setCompanyName(cached.companyName)
        }
      }
    }
    window.addEventListener('businessSettingsUpdated', handleSettingsUpdate)

    return () => {
      clearTimeout(timeoutId)
      window.removeEventListener('businessSettingsUpdated', handleSettingsUpdate)
    }
  }, [])

  // Get initial states from consolidated admin_sidebar_state
  const getInitialStates = () => {
    try {
      const saved = localStorage.getItem('admin_sidebar_state')
      if (saved) {
        return JSON.parse(saved)
      }
    } catch (e) {
      debugError('Error loading sidebar state:', e)
    }
    return { isCollapsed: false, expandedSections: {} }
  }

  // The collapsed (icon-only) rail is a desktop feature. On a phone the sidebar is a drawer and must always
  // show labels, even if the admin collapsed it on desktop and that preference was saved.
  const [collapsedPref, setIsCollapsed] = useState(() => Boolean(getInitialStates().isCollapsed))
  const [isDesktop, setIsDesktop] = useState(() => typeof window === 'undefined' || window.matchMedia('(min-width: 1024px)').matches)
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1024px)')
    const onChange = (e) => setIsDesktop(e.matches)
    setIsDesktop(mq.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])
  const isCollapsed = collapsedPref && isDesktop
  const [expandedSections, setExpandedSections] = useState(() => {
    const initialState = getInitialStates().expandedSections
    if (Object.keys(initialState || {}).length > 0) return initialState

    // Generate defaults if empty
    const state = {}
    adminSidebarMenu.forEach((item) => {
      if (item.type === "section") {
        item.items.forEach((subItem) => {
          if (subItem.type === "expandable") {
            state[subItem.label.toLowerCase().replace(/\s+/g, "")] = false
          }
        })
      }
    })
    return state
  })

  // Save states to consolidated localStorage and notify parent
  useEffect(() => {
    try {
      const currentState = JSON.parse(localStorage.getItem('admin_sidebar_state') || '{}')
      localStorage.setItem('admin_sidebar_state', JSON.stringify({
        ...currentState,
        isCollapsed: collapsedPref
      }))
      if (onCollapseChange) {
        onCollapseChange(collapsedPref)
      }
    } catch (e) {
      debugError('Error saving sidebar collapsed state:', e)
    }
  }, [collapsedPref, onCollapseChange])

  // While the rail changes width, every descendant's hover/colour transition would be re-evaluated on each
  // frame (measured: ~6x the style-recalc time of the whole toggle). Freeze them for the length of the slide.
  const [resizing, setResizing] = useState(false)
  useEffect(() => {
    if (!resizing) return undefined
    const t = setTimeout(() => setResizing(false), 260)
    return () => clearTimeout(t)
  }, [resizing])
  const toggleCollapse = () => {
    setResizing(true)
    setIsCollapsed(prev => !prev)
  }

  // expandedSections state is initialized above in getInitialStates consolidation


  // Filter menu items based on search query
  const headedMenu = useMemo(() => withHeadings(verticalMenu), [verticalMenu])
  const filteredMenuData = useMemo(() => {
    if (!searchQuery.trim()) {
      return headedMenu
    }

    const query = searchQuery.toLowerCase().trim()
    const filtered = []

    headedMenu.forEach((item) => {
      if (item.type === "link") {
        if (item.label.toLowerCase().includes(query)) {
          filtered.push(item)
        }
      } else if (item.type === "section") {
        const filteredItems = []

        item.items.forEach((subItem) => {
          if (subItem.type === "link") {
            if (subItem.label.toLowerCase().includes(query)) {
              filteredItems.push(subItem)
            }
          } else if (subItem.type === "expandable") {
            const matchesLabel = subItem.label.toLowerCase().includes(query)
            const matchingSubItems = subItem.subItems?.filter(
              (si) => si.label.toLowerCase().includes(query)
            ) || []

            if (matchesLabel || matchingSubItems.length > 0) {
              filteredItems.push({
                ...subItem,
                subItems: matchesLabel ? subItem.subItems : matchingSubItems,
              })
            }
          }
        })

        if (filteredItems.length > 0) {
          filtered.push({
            ...item,
            items: filteredItems,
          })
        }
      }
    })

    return filtered
  }, [searchQuery, headedMenu])

  // Auto-expand sections with matches when searching
  useEffect(() => {
    if (searchQuery.trim()) {
      const query = searchQuery.toLowerCase().trim()

      setExpandedSections((prev) => {
        const newExpandedState = { ...prev }

        ;[...adminSidebarMenu, ...masterSidebarMenu, ...taxiSidebarMenu, ...qcSidebarMenu, ...spSidebarMenu].forEach((item) => {
          if (item.type === "section") {
            item.items.forEach((subItem) => {
              if (subItem.type === "expandable") {
                const matchesLabel = subItem.label.toLowerCase().includes(query)
                const hasMatchingSubItems = subItem.subItems?.some(
                  (si) => si.label.toLowerCase().includes(query)
                )

                if (matchesLabel || hasMatchingSubItems) {
                  const sectionKey = subItem.label.toLowerCase().replace(/\s+/g, "")
                  newExpandedState[sectionKey] = true
                }
              }
            })
          }
        })

        return newExpandedState
      })
    }
  }, [searchQuery])

  const isActive = (path, allPaths = []) => {
    const currentPath = location.pathname.replace(/\/+$/, "") || "/"
    const targetPath = String(path || "").replace(/\/+$/, "") || "/"
    const matchesPath = (candidatePath) =>
      currentPath === candidatePath || currentPath.startsWith(`${candidatePath}/`)

    if (targetPath === "/admin" || targetPath === adminBase) {
      return currentPath === targetPath
    }

    // For subItems, check if this is the most specific match
    if (allPaths.length > 0) {
      // Sort paths by length (longest first) to find most specific match
      const sortedPaths = [...allPaths].sort((a, b) => b.length - a.length)
      const bestMatch = sortedPaths.find((candidatePath) =>
        matchesPath(String(candidatePath || "").replace(/\/+$/, "") || "/")
      )
      return (String(bestMatch || "").replace(/\/+$/, "") || "/") === targetPath
    }

    return matchesPath(targetPath)
  }

  useEffect(() => {
    try {
      const currentState = JSON.parse(localStorage.getItem('admin_sidebar_state') || '{}')
      localStorage.setItem('admin_sidebar_state', JSON.stringify({
        ...currentState,
        expandedSections
      }))
    } catch (e) {
      debugError('Error saving sidebar state:', e)
    }
  }, [expandedSections])

  // In Master, open the group that holds the page being viewed.
  useEffect(() => {
    if (!inMaster && !inTaxi && !inQC && !inSP) return
    const currentAllowed = inMaster ? allowedMaster : inTaxi ? allowedTaxi : inSP ? allowedSP : allowedQC
    const group = currentAllowed
      .flatMap((section) => section.items || [])
      .find((g) => g.subItems?.some((si) => isActive(si.path, g.subItems.map((x) => x.path))))
    if (group) setExpandedSections({ [group.label.toLowerCase().replace(/\s+/g, "")]: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inMaster, inTaxi, inQC, inSP, location.pathname])

  const toggleSection = (sectionKey) => {
    setExpandedSections((prev) => {
      const isCurrentlyOpen = Boolean(prev[sectionKey])

      // Accordion behavior:
      // 1) If current section is open -> close it.
      // 2) If current section is closed -> open it and close all others.
      if (isCurrentlyOpen) {
        return {
          ...prev,
          [sectionKey]: false,
        }
      }

      const next = { [sectionKey]: true }
      Object.keys(prev).forEach((key) => {
        if (key !== sectionKey) {
          next[key] = false
        }
      })
      return next
    })
  }

  // Captions and a shared colour per section only make sense when there is more than one section.
  const multiSection = filteredMenuData.filter((n) => n.type === "section").length > 1

  const renderMenuItem = (item, index, isInSection = false, toneOverride) => {
    if (item.type === "link") {
      const Icon = iconMap[item.icon] || Utensils
      if (!isCollapsed) {
        const tn = toneOverride || toneForLabel(item.label)
        const on = isActive(item.path)
        const count = getBadgeCount(item.label, item.path)
        return (
          <Link
            key={index}
            to={item.path}
            onClick={() => {
              if (window.innerWidth < 1024 && onClose) onClose()
            }}
            aria-current={on ? "page" : undefined}
            className={cn(
              "group flex h-9 items-center gap-2.5 rounded-lg px-2.5 text-left transition-colors duration-150",
              on ? "border border-white/15 bg-[var(--sb-active-bg)]" : "border border-transparent hover:bg-white/5"
            )}
            style={{ animationDelay: `${Math.min(Number(String(index).split("-").pop()) || 0, 12) * 0.03}s` }}
          >
            <span
              className={cn(
                "flex h-4 w-4 shrink-0 items-center justify-center",
                on ? tn.on : tn.chip
              )}
            >
              <Icon aria-hidden="true" className="h-4 w-4" />
            </span>
            <span className={cn("flex-1 truncate text-base font-bold", on ? "text-[var(--sb-active-ink)]" : "text-[var(--sb-ink-soft)] group-hover:text-[var(--sb-ink)]")}>{item.label}</span>
            {count > 0 && <span className="shrink-0 rounded-full bg-red-600 px-1.5 py-0.5 text-[11px] font-medium leading-none tabular-nums text-white">{count > 99 ? "99+" : count}</span>}
          </Link>
        )
      }
      return (
        <Link
          key={index}
          to={item.path}
          onClick={() => {
            if (window.innerWidth < 1024 && onClose) {
              onClose()
            }
          }}
          className={cn(
            "flex h-9 items-center gap-2.5 px-2.5 rounded-lg transition-colors duration-150 text-left text-base font-bold",
            isActive(item.path)
              ? "bg-[var(--sb-active-bg)] text-[var(--sb-active-ink)]"
              : "text-[var(--sb-ink-soft)] hover:bg-[var(--sb-hover)] hover:text-[var(--sb-ink)]",
            isCollapsed && "justify-center px-2"
          )}
          style={{ animationDelay: `${Math.min(index, 6) * 0.03}s` }}
          title={isCollapsed ? item.label : undefined}
          // Which item is current was conveyed by colour alone, so a screen reader
          // announced ~90 identical links. "page" is the correct token here because
          // these are route destinations.
          aria-current={isActive(item.path) ? "page" : undefined}
        >
          <Icon
            aria-hidden="true"
            className={cn(
              "shrink-0 w-4 h-4",
              isActive(item.path) ? "text-[var(--sb-accent)]" : "text-[var(--sb-ink-faint)]"
            )}
          />
          {!isCollapsed && (
            <div className="flex-1 flex items-center justify-between overflow-hidden">
              <span className="text-left truncate">
                {item.label}
              </span>
              {getBadgeCount(item.label, item.path) > 0 && (
                <span className="shrink-0 bg-red-600 text-white text-[11px] font-medium leading-none tabular-nums px-1.5 py-0.5 rounded-full ml-1 min-w-5 text-center">
                  {getBadgeCount(item.label, item.path) > 99 ? "99+" : getBadgeCount(item.label, item.path)}
                </span>
              )}
            </div>
          )}
          {isCollapsed && getBadgeCount(item.label, item.path) > 0 && (
            <span className="absolute -top-1 -right-1 w-2.5 h-2.5 bg-red-600 rounded-full border-2 border-[var(--sb-surface)]" />
          )}
        </Link>
      )
    }

    if (item.type === "expandable") {
      const Icon = iconMap[item.icon] || Utensils
      const sectionKey = item.label.toLowerCase().replace(/\s+/g, "")
      const isExpanded = expandedSections[sectionKey] || false

      if (isCollapsed) {
        return (
          <div key={index} className="menu-item-animate" style={{ animationDelay: `${Math.min(index, 6) * 0.03}s` }}>
            <button
              onClick={() => toggleSection(sectionKey)}
              className={cn(
                "w-full flex h-9 items-center justify-center px-2 rounded-lg transition-colors duration-150 text-base font-bold",
                "text-[var(--sb-ink)] hover:bg-[var(--sb-hover)]"
              )}
              title={item.label}
            >
              <div className="relative">
                <Icon className="w-4 h-4 shrink-0 text-[var(--sb-ink-faint)]" />
                {getBadgeCount(item.label, item.path) > 0 && (
                  <span className="absolute -top-1 -right-1 w-2.5 h-2.5 bg-red-600 rounded-full border-2 border-[var(--sb-surface)]" />
                )}
              </div>
            </button>
          </div>
        )
      }

      // An icon chip per group, the group holding the current page marked, and a guide
      // line down the open list. The same look in Master and in every module.
      const allSubPaths = (item.subItems || []).map((si) => si.path)
      const groupActive = allSubPaths.some((p) => isActive(p, allSubPaths))
      const tone = toneOverride || toneForLabel(item.label)
      return (
        <div key={index} className="menu-item-animate" style={{ animationDelay: `${Math.min(index, 6) * 0.03}s` }}>
          <button
            type="button"
            onClick={() => toggleSection(sectionKey)}
            aria-expanded={isExpanded}
            className={cn(
              "group w-full flex h-9 items-center gap-2.5 rounded-lg px-2.5 text-left transition-colors duration-150",
              "hover:bg-[var(--sb-hover)]"
            )}
          >
            <span
              className={cn(
                "flex h-4 w-4 shrink-0 items-center justify-center",
                groupActive ? tone.on : tone.chip
              )}
            >
              <Icon aria-hidden="true" className="h-4 w-4" />
            </span>
            <span
              className={cn(
                "flex-1 truncate text-base font-bold",
                groupActive ? "text-[var(--sb-ink)]" : "text-[var(--sb-ink-soft)] group-hover:text-[var(--sb-ink)]"
              )}
            >
              {item.label}
            </span>
            {getBadgeCount(item.label, item.path) > 0 && (
              <span className="shrink-0 rounded-full bg-red-600 px-1.5 py-0.5 text-[11px] font-medium leading-none tabular-nums text-white">
                {getBadgeCount(item.label, item.path) > 99 ? "99+" : getBadgeCount(item.label, item.path)}
              </span>
            )}
            <ChevronDown
              aria-hidden="true"
              className={cn(
                "h-4 w-4 shrink-0 text-[var(--sb-ink-faint)] transition-transform duration-200",
                isExpanded ? "rotate-0" : "-rotate-90"
              )}
            />
          </button>
          {isExpanded && item.subItems && (
            <div className="ml-5 mt-1 mb-1 space-y-1 pl-3">
              {item.subItems.map((subItem, subIndex) => {
                const active = isActive(subItem.path, allSubPaths)
                return (
                  <Link
                    key={subIndex}
                    to={subItem.path}
                    onClick={() => {
                      if (window.innerWidth < 1024 && onClose) onClose()
                    }}
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "relative flex min-h-8 items-center gap-2 rounded-md px-3 py-1.5 text-base font-bold transition-colors duration-150",
                      active
                        ? "bg-[var(--sb-active-bg)] text-white"
                        : "text-[var(--sb-ink-soft)] hover:bg-[var(--sb-hover)] hover:text-[var(--sb-ink)]"
                    )}
                  >
                    <span aria-hidden="true" className={cn("h-1.5 w-1.5 shrink-0 rounded-full", active ? "scale-125 bg-white" : "bg-neutral-400")} />
                    <span className="flex-1 truncate">{subItem.label}</span>
                    {subItem.countKey && badges[subItem.countKey] > 0 && (
                      <span className="shrink-0 font-mono text-[11px] tabular-nums text-[var(--sb-ink-faint)]">
                        {badges[subItem.countKey] > 999 ? "999+" : badges[subItem.countKey]}
                      </span>
                    )}
                    {subItem.alertKey && badges[subItem.alertKey] > 0 && (
                      <span className="shrink-0 rounded-full bg-red-600 px-1.5 py-0.5 text-[11px] font-medium leading-none tabular-nums text-white">
                        {badges[subItem.alertKey] > 99 ? "99+" : badges[subItem.alertKey]}
                      </span>
                    )}
                    {!subItem.countKey && !subItem.alertKey && getBadgeCount(subItem.label, subItem.path) > 0 && (
                      <span className="shrink-0 rounded-full bg-red-600 px-1.5 py-0.5 text-[11px] font-medium leading-none tabular-nums text-white">
                        {getBadgeCount(subItem.label, subItem.path) > 99 ? "99+" : getBadgeCount(subItem.label, subItem.path)}
                      </span>
                    )}
                  </Link>
                )
              })}
            </div>
          )}
        </div>
      )
    }

    return null
  }

  return (
    <>
      <style>{`
        /*
         * Sidebar palette.
         *
         * Every colour in this component resolves through one of these, so the rail
         * can be retuned here rather than across ~86 utility classes.
         *
         * Warm, not grey. The admin canvas is already light (AdminLayout uses
         * bg-neutral-100 on bg-neutral-200) and only this rail was dark, which left
         * the panel reading as two products bolted together. Warming the neutrals a
         * few degrees off pure grey separates the rail from the canvas without a hard
         * colour change, and reads as chosen rather than defaulted.
         *
         * The active state inverts to a dark pill: on a light ground a lightly tinted
         * fill is easy to miss, and this panel has ~90 destinations to scan.
         */
        .admin-sidebar-root {
 /* Black rail, white ink. */
 --sb-surface: #000000;
 --sb-surface-raised: #171717;
 --sb-border: rgba(64, 64, 64, 0.6);
 --sb-border-strong: rgba(255, 255, 255, 0.2);
 --sb-hover: #111111;

 --sb-ink: #ffffff;
 --sb-ink-soft: #f5f5f5;
 --sb-ink-faint: #d4d4d4;

 --sb-active-bg: rgba(255, 255, 255, 0.1);
 --sb-active-ink: #ffffff;
 --sb-accent: #ffffff;
 --sb-accent-fill: #404040;
        }

        @keyframes slideIn {
          from {
            opacity: 0;
            transform: translateX(-10px);
          }
          to {
            opacity: 1;
            transform: translateX(0);
          }
        }
        
        @keyframes fadeIn {
          from {
            opacity: 0;
          }
          to {
            opacity: 1;
          }
        }
        
        @keyframes expandDown {
          from {
            opacity: 0;
            max-height: 0;
            transform: translateY(-10px);
          }
          to {
            opacity: 1;
            max-height: 500px;
            transform: translateY(0);
          }
        }
        
 /* The rail opens dozens of times a day: no entrance animations on its items. */
 .menu-item-animate,
        .submenu-animate {
 animation: none;
        }
        
        .admin-sidebar-root[data-resizing="true"] * {
          transition: none !important;
        }

        /*
         * Only the rail itself animates (its width/slide). Per-item transitions made
         * the browser recalculate style for ~90 items on every collapse/expand
         * (measured: ~6x more style work), which is what made the toggle stutter.
         */
        .admin-sidebar-root * {
          transition: none !important;
        }

        .admin-sidebar-scroll {
 font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', 'Roboto', 'Oxygen', 'Ubuntu', 'Cantarell', sans-serif;
        }
        
        /* Thin graphite bar on no track, like the rest of the panel (adminTheme.css). Set
           with the standard properties: when they are set the browser ignores ::-webkit
           rules, which is why an older ::-webkit-only bar drew as a fat grey strip. */
        .admin-sidebar-scroll {
          scrollbar-width: thin;
          scrollbar-color: rgba(255, 255, 255, 0.16) transparent;
        }

        /*
         * Keyboard focus.
         *
         * Only the search input had a focus style, so tabbing through ~90 nav items
         * moved an invisible cursor. focus-visible rather than focus, so a mouse
         * click does not leave a ring behind.
         */
        .admin-sidebar-root a:focus-visible,
        .admin-sidebar-root button:focus-visible {
          outline: 2px solid var(--sb-ink);
          outline-offset: 2px;
          border-radius: 0.5rem;
        }

        /*
         * Respect a reduced-motion preference.
         *
         * The rail runs five staggered entrance animations plus a submenu expand on
         * every mount. For a vestibular disorder that is not decoration, it is a
         * symptom trigger -- and an operator opens this panel dozens of times a day.
         * The end state is identical; only the travel is removed.
         */
        @media (prefers-reduced-motion: reduce) {
          .admin-sidebar-root *,
          .admin-sidebar-root *::before,
          .admin-sidebar-root *::after {
            animation-duration: 0.01ms !important;
            animation-iteration-count: 1 !important;
            transition-duration: 0.01ms !important;
            scroll-behavior: auto !important;
          }
          .admin-sidebar-root .menu-item-animate,
          .admin-sidebar-root .submenu-animate {
            animation: none !important;
            opacity: 1 !important;
            max-height: none !important;
            transform: none !important;
          }
        }
      `}</style>
      <div
        data-resizing={resizing ? "true" : undefined}
        // admin-sidebar-root is where the palette custom properties are defined, so
        // every var(--sb-*) below resolves from here. It also scopes the focus-ring
        // and reduced-motion rules to this rail rather than the whole document.
        className={cn(
          "admin-sidebar-root",
          "bg-[var(--sb-surface)] border-r border-[var(--sb-border)] h-[100dvh] fixed left-0 top-0 z-[70] lg:z-50 flex flex-col overflow-hidden",
          "transform transition-[transform,width] duration-200 ease-out [contain:layout_paint]",
          "lg:translate-x-0",
          isOpen ? "translate-x-0" : "-translate-x-full",
          isCollapsed ? "w-20" : "w-[min(20rem,calc(100vw-1.5rem))] lg:w-80"
        )}
      >
        {/* Header with Logo and Brand */}
        <div className="shrink-0 px-3 pt-3 pb-3 border-b border-[var(--sb-border)]">
          <div className={cn("flex items-center mb-3", isCollapsed ? "flex-col gap-2" : "justify-between")}>
            {!isCollapsed && (
              <AdminSidebarBrand logo={logoSrc} name={displayTitle} role={isRestricted(access) ? "Sub-admin" : "System admin"} onError={handleLogoError} />
            )}
            {isCollapsed && (
              <div className="w-full flex items-center justify-center">
                <div className="w-10 h-10 rounded-lg bg-white/5 flex items-center justify-center ring-1 ring-white/10">
                  <img
                    src={logoSrc}
                    alt={displayTitle}
                    className="w-10 h-10 object-contain"
                    loading="lazy"
                    onError={handleLogoError}
                  />
                </div>
              </div>
            )}
            <div className="flex items-center gap-2">
              <button
                onClick={toggleCollapse}
                className="text-[var(--sb-ink-faint)] hover:text-[var(--sb-ink)] transition-colors duration-150 p-1.5 rounded-lg hover:bg-[var(--sb-hover)]"
                title={isCollapsed ? "Expand sidebar" : "Collapse sidebar"}
              >
                {isCollapsed ? (
                  <ChevronRight className="w-4 h-4" />
                ) : (
                  <ChevronLeft className="w-4 h-4" />
                )}
              </button>
              <button
                onClick={onClose}
                className="lg:hidden text-[var(--sb-ink-faint)] hover:text-[var(--sb-ink)] transition-colors duration-150"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
          </div>

          {!isCollapsed && (
            <div className="mb-3">
              <AdminModuleTabs
                modules={moduleTiles.map((m) => ({ key: m.key, label: m.short, active: m.active, disabled: !m.enabled, onClick: () => m.enabled && navigate(m.to) }))}
                master={masterItems.length > 0 ? {
                  active: inMaster,
                  onClick: () => navigate((masterItems.find((item) => item.path.startsWith("/admin/master")) || masterItems[0]).path),
                } : null}
              />
            </div>
          )}

          {/* Search Bar */}
          {!isCollapsed && (
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--sb-ink-faint)] w-4 h-4 z-10" />
              <Input
                type="text"
                placeholder="Search Menu..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className={cn(
                  "w-full h-10 pl-9 bg-[#111111] border border-[#262626] rounded-lg text-sm text-white placeholder:text-neutral-400 focus:outline-none focus:ring-2 focus:ring-white/40 focus:border-white/40 transition-colors duration-150 text-left",
                  searchQuery ? "pr-9" : "pr-3"
                )}
              />
              {searchQuery && (
                <button
                  onClick={() => setSearchQuery("")}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-[var(--sb-ink-faint)] hover:text-[var(--sb-ink)] transition-colors duration-150 z-10"
                  aria-label="Clear search"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
          )}
        </div>

        {/* Navigation Menu */}
        <nav className="admin-sidebar-scroll flex-1 min-h-0 overflow-y-auto overscroll-y-contain px-3 pt-3 pb-6 space-y-0.5">
          {filteredMenuData.length === 0 && searchQuery.trim() ? (
            <div className="px-3 py-12 text-left">
              <p className="text-[var(--sb-ink-soft)] text-sm font-medium text-left">No menu items found</p>
              <p className="text-[var(--sb-ink-faint)] text-sm mt-2 text-left">Try a different search term</p>
            </div>
          ) : (
            filteredMenuData.map((item, index) => {
              if (item.type === "link") {
                return renderMenuItem(item, index)
              }

              if (item.type === "section") {
                return (
                  <div
                    key={index}
                    className={cn(
                      index > 0 ? "mt-4 border-t border-neutral-800/60 pt-4" : ""
                    )}
                    style={{ animationDelay: `${Math.min(index, 6) * 0.03}s` }}
                  >
                    {!isCollapsed && item.label && (
                      <div className="mb-2 px-3 py-2">
                        <span className="text-base font-semibold text-neutral-300">{item.label}</span>
                      </div>
                    )}
                    <div className="space-y-0.5">
                      {item.items.map((subItem, subIndex) => renderMenuItem(subItem, `${index}-${subIndex}`, true, inMaster || !multiSection ? undefined : toneForLabel(item.label)))}
                    </div>
                  </div>
                )
              }

              return null
            })
          )}
        </nav>
        {/* Fades the list out at the bottom so it reads as scrollable without a scrollbar. */}
        <div aria-hidden="true" className="pointer-events-none relative z-10 -mt-6 h-6 shrink-0 bg-[var(--sb-surface)]" />
      </div>
    </>
  )
}
