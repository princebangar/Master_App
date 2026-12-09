import { useState, useEffect, useMemo } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { motion, AnimatePresence } from "framer-motion";
import {
  FiHome,
  FiUsers,
  FiBriefcase,
  FiUser,
  FiShoppingBag,
  FiGrid,
  FiDollarSign,
  FiFileText,
  FiBell,
  FiSettings,
  FiChevronDown,
  FiX,
  FiPackage,
  FiTrash2,
  FiStar,
  FiShield,
} from "react-icons/fi";
import { UtensilsCrossed, Truck, Wrench, ShoppingBasket, Pill, ChevronDown } from "lucide-react";
import adminMenu from "../../config/adminMenu.json";
import dashboardService from "../../services/dashboardService";
import { getSettings } from "../../services/settingsService";
import { getCachedSettings, loadBusinessSettings, normalizeCompanyName } from "@food/utils/businessSettings";
import { useSettings } from "../../../../Taxi/shared/context/SettingsContext";
import quickSpicyLogo from "@food/assets/super-app-logo.png";
import { useAdminAccess, hasPanel, canOpenPath, isRestricted } from "@food/utils/adminAccess";
import AdminModuleTabs from "@food/components/admin/AdminModuleTabs";
import AdminSidebarBrand from "@food/components/admin/AdminSidebarBrand";
import { useFeatureFlags } from "@/config/featureFlags";
import { MEDICAL_ADMIN_ENABLED } from "@/config/features";

// Icon mapping for menu items
const iconMap = {
  Dashboard: FiHome,
  Users: FiUsers,
  Vendors: FiBriefcase,
  Workers: FiUser,
  Bookings: FiShoppingBag,
  "User Catalog": FiGrid,
  "Vendor Services": FiGrid,
  "Vendor Parts": FiPackage,
  Payments: FiDollarSign,
  Reports: FiFileText,
  Notifications: FiBell,
  "Scrap Items": FiTrash2,
  Reviews: FiStar,
  Settlements: FiDollarSign,
  Settings: FiSettings,
  Plans: FiPackage,
  "Worker Plans": FiBriefcase,
  Legal: FiShield,
};

// Helper function to convert child name to route path
const getChildRoute = (parentRoute, childName) => {
  const routeMap = {
    "/admin/sp/users": {
      "All Users": "/admin/sp/users/all",
      "User Bookings": "/admin/sp/users/bookings",
      "Transactions": "/admin/sp/users/transactions",
      "User Analytics": "/admin/sp/users/analytics",
    },
    "/admin/sp/vendors": {
      "All Vendors": "/admin/sp/vendors/all",
      "Vendor Bookings": "/admin/sp/vendors/bookings",
      "Vendor Analytics": "/admin/sp/vendors/analytics",
      "Vendor Payments": "/admin/sp/vendors/payments",
    },
    "/admin/sp/workers": {
      "All Workers": "/admin/sp/workers/all",
      "Worker Jobs": "/admin/sp/workers/jobs",
      "Worker Analytics": "/admin/sp/workers/analytics",
      "Worker Payments": "/admin/sp/workers/payments",
    },
    "/admin/sp/bookings": {
      "All Bookings": "/admin/sp/bookings",
      "Booking Tracking": "/admin/sp/bookings/tracking",
      "Booking Notifications": "/admin/sp/bookings/notifications",
    },
    "/admin/sp/user-categories": {
      "Home": "/admin/sp/user-categories/home",
      "Manage Categories": "/admin/sp/user-categories/categories",
      "Manage Brands": "/admin/sp/user-categories/brands",
      "Manage Services": "/admin/sp/user-categories/sections",
    },
    "/admin/sp/payments": {
      "Payment Overview": "/admin/sp/payments/overview",
      "User Payments": "/admin/sp/payments/users",
      "Worker Payments": "/admin/sp/payments/workers",
      "Vendor Payments": "/admin/sp/payments/vendors",
      "Admin Revenue": "/admin/sp/payments/revenue",
      "Payment Reports": "/admin/sp/payments/reports",
    },
    "/admin/sp/reports": {
      "Revenue Report": "/admin/sp/reports/revenue",
      "Booking Report": "/admin/sp/reports/bookings",
      "Payment Report": "/admin/sp/payments/reports",
    },
    "/admin/sp/notifications": {
      "Push Notifications": "/admin/sp/notifications/push",
      "Custom Messages": "/admin/sp/notifications/messages",
      "Notification Settings": "/admin/sp/notifications/settings",
    },
    "/admin/sp/settings": {
      "General Settings": "/admin/sp/settings/general",
      "Worker Assignment": "/admin/sp/settings/worker-assignment",
      "Service Configuration": "/admin/sp/settings/service-config",
      "System Settings": "/admin/sp/settings/system",
    },
    "/admin/sp/settlements": {
      "Pending": "/admin/sp/settlements/pending",
      "Withdrawals": "/admin/sp/settlements/withdrawals",
      "Vendors with Due": "/admin/sp/settlements/vendors",
      "History": "/admin/sp/settlements/history",
    },
    "/admin/sp/legal": {
      "Terms & Conditions": "/admin/sp/legal/terms",
      "Privacy Policy": "/admin/sp/legal/privacy",
      "Support": "/admin/sp/legal/support",
    },
  };

  return routeMap[parentRoute]?.[childName] || parentRoute;
};

const AdminSidebar = ({ isOpen, onClose }) => {
  const location = useLocation();
  const navigate = useNavigate();
  // Module switcher: same rule as the Food and Taxi panels. A module switched off in
  // Master > Feature flags, off in this build, or outside a sub-admin's panels has no tile.
  const panelAccess = useAdminAccess();
  const flags = useFeatureFlags();
  const flagFor = { food: flags.food, quickCommerce: flags.qc, medical: flags.qc, serviceProvider: flags.services, taxi: flags.taxi };
  const showPanel = (service) => flagFor[service] !== false && hasPanel(panelAccess, service);
  const masterEntry = ["/admin/master/settings", "/admin/master/admins"].find((path) => canOpenPath(panelAccess, path)) || null;
  const [expandedItems, setExpandedItems] = useState({});
  const [isMobile, setIsMobile] = useState(false);
  const [adminUser, setAdminUser] = useState({ name: 'Admin', email: '', role: 'admin' });
  const [counts, setCounts] = useState({
    bookings: 0,
    vendors: 0,
    withdrawals: 0,
    pendingSettlements: 0,
    scraps: 0
  });
  const [isWorkerMode, setIsWorkerMode] = useState(false);
  const [businessCompanyName, setBusinessCompanyName] = useState(() => {
    const cached = getCachedSettings();
    return normalizeCompanyName(cached?.companyName) || 'Aodo';
  });
  const [logoUrl, setLogoUrl] = useState(() => getCachedSettings()?.logo?.url || null);

  useEffect(() => {
    const syncName = () => {
      const cached = getCachedSettings();
      if (cached?.companyName) {
        setBusinessCompanyName(normalizeCompanyName(cached.companyName));
      }
      if (cached?.logo?.url) {
        setLogoUrl(cached.logo.url);
      }
    };
    syncName();
    loadBusinessSettings().then((s) => {
      if (s?.companyName) {
        setBusinessCompanyName(normalizeCompanyName(s.companyName));
      }
      if (s?.logo?.url) {
        setLogoUrl(s.logo.url);
      }
    }).catch(() => {});
    window.addEventListener('businessSettingsUpdated', syncName);
    return () => window.removeEventListener('businessSettingsUpdated', syncName);
  }, []);

  const servicesTitle = businessCompanyName.toLowerCase().endsWith('services')
    ? businessCompanyName
    : `${businessCompanyName} Services`;

  useEffect(() => {
    const fetchSettings = async () => {
      try {
        const res = await getSettings();
        if (res.success && res.settings) {
          setIsWorkerMode(res.settings.bookingModel === 'worker');
        }
      } catch (error) {
        console.error("Error fetching settings for sidebar:", error);
      }
    };
    fetchSettings();
  }, []);

  // Load admin user from storage
  useEffect(() => {
    try {
      const storedData = sessionStorage.getItem('adminData') || localStorage.getItem('adminData');
      const stored = JSON.parse(storedData || '{}');
      if (stored.name || stored.email) {
        setAdminUser({
          name: stored.name || 'Admin',
          email: stored.email || '',
          role: stored.role || 'admin'
        });
      }
    } catch (e) {
      console.error('Failed to parse admin data:', e);
    }
  }, []);

  // Filter menu items by role and settings
  const filteredMenu = useMemo(() => {
    return adminMenu.filter(item => {
      if (item.isHidden) return false;
      if (item.title === 'Scrap Items' || item.title === 'Plans') return false; // Hiding Scrap Items and Plans
      if (isWorkerMode && (item.title === 'Vendors' || item.title === 'Vendor Services' || item.title === 'Vendor Parts')) {
        return false;
      }
      if (!item.allowedRoles) return true;
      return item.allowedRoles.includes(adminUser.role);
    }).map(item => {
      if (isWorkerMode && item.children) {
        return {
          ...item,
          children: item.children.filter(child =>
            !child.includes('Vendor') &&
            child !== 'Vendors with Due'
          )
        };
      }
      return item;
    });
  }, [adminUser.role, isWorkerMode]);

  // Fetch pending counts for badges
  useEffect(() => {
    const fetchCounts = async () => {
      try {
        const response = await dashboardService.getStats();
        if (response.success && response.data?.stats) {
          const stats = response.data.stats;
          setCounts({
            bookings: stats.pendingBookings || 0,
            vendors: stats.pendingVendors || 0,
            withdrawals: stats.pendingWithdrawals || 0,
            pendingSettlements: stats.pendingSettlements || 0,
            scraps: stats.pendingScraps || 0
          });
        }
      } catch (error) {
        console.error("Error fetching sidebar counts:", error);
      }
    };

    fetchCounts();
    // Refresh every 30 seconds
    const interval = setInterval(fetchCounts, 30000);
    return () => clearInterval(interval);
  }, []);

  // Check if mobile on mount and resize
  useEffect(() => {
    const checkMobile = () => {
      setIsMobile(window.innerWidth < 1024);
    };
    checkMobile();
    window.addEventListener("resize", checkMobile);
    return () => window.removeEventListener("resize", checkMobile);
  }, []);

  // Auto-close sidebar on mobile when route changes
  // Auto-close sidebar on mobile when route changes
  useEffect(() => {
    // Only close if screen is small (mobile)
    if (window.innerWidth < 1024) {
      onClose();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.pathname]); // Remove onClose to prevent re-triggering when parent re-renders

  // Auto-expand menu items when their route is active
  useEffect(() => {
    const activeItem = filteredMenu.find((item) => {
      if (item.route === "/admin/sp/dashboard") {
        return location.pathname === "/admin/sp/dashboard";
      }
      const isChildRoute =
        location.pathname.startsWith(item.route) &&
        location.pathname !== item.route;
      return isChildRoute;
    });
    if (activeItem && activeItem.children && activeItem.children.length > 0) {
      setExpandedItems((prev) => {
        if (prev[activeItem.title]) {
          return prev;
        }
        return {
          [activeItem.title]: true,
        };
      });
    }
  }, [location.pathname, filteredMenu]);

  // Check if a menu item is active
  const isActive = (route) => {
    if (route === "/admin/sp/dashboard") {
      return location.pathname === "/admin/sp/dashboard";
    }

    // Special case for User Catalog to avoid overlap with Vendor Services/Parts
    if (route === "/admin/sp/user-categories") {
      if (location.pathname.startsWith("/admin/sp/user-categories/vendor-")) {
        return false;
      }
    }

    // Strict prefix check: either exact match OR followed by a slash
    return location.pathname === route || location.pathname.startsWith(route + '/');
  };

  // Toggle expanded state for menu items with children
  const toggleExpand = (title, closeOthers = true) => {
    setExpandedItems((prev) => {
      if (closeOthers) {
        return {
          [title]: !prev[title],
        };
      } else {
        return {
          ...prev,
          [title]: !prev[title],
        };
      }
    });
  };

  // Handle menu item click
  const handleMenuItemClick = (route, parentTitle = null) => {
    if (parentTitle) {
      setExpandedItems((prev) => {
        return {
          [parentTitle]: true,
        };
      });
    }
    navigate(route);
    if (window.innerWidth < 1024) {
      onClose();
    }
  };

  // Render menu item
  const renderMenuItem = (item) => {
    const Icon = iconMap[item.title] || FiHome;
    const hasChildren = item.children && item.children.length > 0;
    const isExpanded = expandedItems[item.title];
    const active = isActive(item.route);

    return (
      <div key={item.route} className="mb-1">
        {/* Main Menu Item */}
        <div
          className={`
            flex h-9 items-center gap-2.5 px-3 rounded-lg transition-colors cursor-pointer text-sm
            ${active
              ? "bg-[#FFF3EB] font-semibold text-[#FF6A00]"
              : "text-[#f5f5f5] hover:text-white hover:bg-white/[0.05]"
            }
          `}
          onClick={() => {
            if (hasChildren) {
              toggleExpand(item.title, true);
            } else {
              handleMenuItemClick(item.route);
            }
          }}>
          <Icon
            className={`h-4 w-4 flex-shrink-0 ${active ? "text-[#FF6A00]" : "text-[#d4d4d4]"
              }`}
          />
          <span className="flex-1 truncate text-sm font-medium">{item.title}</span>

          {/* Badge Display */}
          {item.title === "Bookings" && counts.bookings > 0 && (
            <span className="mr-1 rounded-full bg-orange-500 px-1.5 py-0.5 font-mono text-[11px] font-medium tabular-nums text-white">
              {counts.bookings > 99 ? '99+' : counts.bookings}
            </span>
          )}
          {item.title === "Vendors" && counts.vendors > 0 && (
            <span className="mr-1 rounded-full bg-orange-500 px-1.5 py-0.5 font-mono text-[11px] font-medium tabular-nums text-white">
              {counts.vendors > 99 ? '99+' : counts.vendors}
            </span>
          )}
          {item.title === "Settlements" && (counts.withdrawals + counts.pendingSettlements) > 0 && (
            <span className="mr-1 rounded-full bg-orange-500 px-1.5 py-0.5 font-mono text-[11px] font-medium tabular-nums text-white">
              {(counts.withdrawals + counts.pendingSettlements) > 99 ? '99+' : (counts.withdrawals + counts.pendingSettlements)}
            </span>
          )}
          {item.title === "Scrap Items" && counts.scraps > 0 && (
            <span className="mr-1 rounded-full bg-orange-500 px-1.5 py-0.5 font-mono text-[11px] font-medium tabular-nums text-white">
              {counts.scraps > 99 ? '99+' : counts.scraps}
            </span>
          )}

          {hasChildren && (
            <motion.div
              animate={{ rotate: isExpanded ? 180 : 0 }}
              transition={{ duration: 0.2 }}>
              <ChevronDown className="h-3.5 w-3.5 text-[#d4d4d4]" />
            </motion.div>
          )}
        </div>

        {/* Children Items */}
        <AnimatePresence>
          {hasChildren && isExpanded && (
            <motion.div
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ duration: 0.2 }}
              className="overflow-hidden">
              <div className="ml-5 mt-0.5 space-y-0.5 border-l border-white/[0.08] pl-3">
                {item.children.map((child, index) => {
                  const childRoute = getChildRoute(item.route, child);
                  const isChildActive =
                    location.pathname === childRoute ||
                    (childRoute !== item.route &&
                      location.pathname.startsWith(childRoute));

                  return (
                    <div
                      key={index}
                      onClick={() =>
                        handleMenuItemClick(childRoute, item.title)
                      }
                      className={`
                        flex min-h-8 cursor-pointer items-center justify-between rounded-md px-3 py-1.5 text-sm font-medium transition-colors
                        ${isChildActive
                          ? "bg-[#FFF3EB] font-semibold text-[#FF6A00]"
                          : "text-[#d4d4d4] hover:bg-white/[0.05] hover:text-white"
                        }
                      `}>
                      <span>{child}</span>
                      {item.title === "Settlements" && child === "Pending" && counts.pendingSettlements > 0 && (
                        <span className="rounded-full bg-orange-500 px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-white">
                          {counts.pendingSettlements}
                        </span>
                      )}
                      {item.title === "Settlements" && child === "Withdrawals" && counts.withdrawals > 0 && (
                        <span className="rounded-full bg-orange-500 px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-white">
                          {counts.withdrawals}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    );
  };

  const { activeLogo, settings: appSettings } = useSettings() || {};
  const effectiveLogo = activeLogo || appSettings?.customization?.logos?.admin || appSettings?.logos?.admin || appSettings?.customization?.logos?.landing || logoUrl || quickSpicyLogo;

  // Sidebar content
  const sidebarContent = (
    <div className="h-full w-full flex flex-col bg-[#000000] border-r border-white/[0.08] overflow-hidden">
      {/* Header Section */}
      <div className="shrink-0 px-3 py-3 border-b border-white/[0.08] bg-[#000000]">
        <div className="flex items-center justify-between mb-3">
          <AdminSidebarBrand
            logo={effectiveLogo}
            name={servicesTitle}
            role={isRestricted(panelAccess) ? "Sub-admin" : "System admin"}
            onError={(e) => {
              if (e.target.src !== quickSpicyLogo) e.target.src = quickSpicyLogo;
            }}
          />

          {/* Close Button - Mobile Only */}
          <button
            onClick={onClose}
            className="p-1.5 hover:bg-white/[0.05] rounded-lg transition-colors flex-shrink-0 lg:hidden text-[#d4d4d4] hover:text-white"
            aria-label="Close sidebar">
            <FiX className="text-xl" />
          </button>
        </div>

        {/* Module switcher */}
        <div className="mb-1">
          <AdminModuleTabs
            modules={[
              showPanel("food") && { key: "food", label: "Food", onClick: () => navigate("/admin/food") },
              showPanel("quickCommerce") && { key: "quick", label: "Quick", onClick: () => navigate("/admin/quick-commerce") },
              showPanel("taxi") && { key: "taxi", label: "Taxi", onClick: () => navigate("/taxi/admin/dashboard") },
              { key: "services", label: "Services", active: true, onClick: () => navigate("/admin/sp/dashboard") },
              MEDICAL_ADMIN_ENABLED && showPanel("medical") && { key: "medical", label: "Medical", onClick: () => navigate("/admin/medical") },
            ]}
            master={masterEntry ? { onClick: () => navigate(masterEntry) } : null}
          />
        </div>
      </div>

      {/* Navigation Menu */}
      <nav className="flex-1 overflow-y-auto p-3 admin-sidebar-scroll lg:pb-3 space-y-1">
        {filteredMenu.map((item) => renderMenuItem(item))}
      </nav>
    </div>
  );

  return (
    <>
      <style>{`
        .admin-sidebar-scroll {
          scrollbar-width: thin;
          scrollbar-color: rgba(255, 255, 255, 0.16) transparent;
        }
      `}</style>

      {/* Mobile: Overlay Backdrop */}
      <AnimatePresence>
        {isOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
            className="fixed inset-0 bg-black/40 z-[99998] lg:hidden"
          />
        )}
      </AnimatePresence>

      {/* Sidebar - Mobile Drawer */}
      <AnimatePresence>
        {isOpen && (
          <motion.div
            initial={{ x: "-100%" }}
            animate={{ x: 0 }}
            exit={{ x: "-100%" }}
            transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
            className="fixed left-0 top-0 bottom-0 w-80 z-[99999] lg:hidden shadow-[0_8px_24px_rgba(0,0,0,0.12)]"
          >
            {sidebarContent}
          </motion.div>
        )}
      </AnimatePresence>

      {/* Sidebar - Desktop Fixed */}
      <div
        className="hidden lg:flex fixed left-0 top-0 bottom-0 z-30 w-80"
      >
        {sidebarContent}
      </div>
    </>
  );
};

export default AdminSidebar;


