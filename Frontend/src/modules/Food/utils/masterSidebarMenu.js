import { adminModuleOn } from "@/config/featureFlags"

/**
 * The Master panel's menu: what is managed ONCE for the whole company, in ten groups.
 * Order: support and content first, then people and money, set-once setup last.
 *
 * The rule for what belongs here: a value or record that is the same for every
 * module (admins, customers, brand, payment keys, legal pages, the support inbox).
 * Anything that is one module's own business rule (a menu, a restaurant's
 * commission, a taxi fare) stays in that module's panel.
 *
 * Two kinds of entry:
 *  - /admin/master/* screens hold ONE value for every module.
 *  - "Food · ...", "Taxi · ..." entries are the modules' own screens, gathered here so
 *    each group is managed from one place.
 *
 * `modules: [...]` on an entry: shown while at least one of those modules is on
 * (switched in the developer panel).
 *
 * Every entry is still filtered by the admin's permissions (filterMenuForAccess),
 * so a sub-admin sees only the screens they can open, and links into a panel that is
 * switched off are pruned below.
 */
const fullMasterSidebarMenu = [
  {
    type: "section",
    label: "MASTER",
    items: [
      {
        type: "expandable",
        label: "Help & Support",
        icon: "MessageSquare",
        subItems: [
          // Customers, riders and restaurants are tabs of one inbox. Taxi joins it when its backend exists.
          { label: "All Tickets", path: "/admin/master/support/tickets" },
          { label: "SOS & Safety", path: "/admin/master/support/safety" },
          { label: "Enquiries", path: "/admin/master/support/enquiries" },
          { label: "Emergency Contacts", path: "/admin/master/support/emergency" },
          { label: "Reviews & Ratings", path: "/admin/master/support/reviews" },
          { label: "FAQs", path: "/admin/master/support/faqs" },
        ],
      },
      {
        type: "expandable",
        label: "CMS - Pages",
        icon: "FileText",
        subItems: [
          { label: "Terms & Conditions", path: "/admin/food/pages-social-media/terms" },
          { label: "Privacy Policy", path: "/admin/food/pages-social-media/privacy" },
          { label: "Refund Policy", path: "/admin/food/pages-social-media/refund" },
          { label: "Cancellation Policy", path: "/admin/food/pages-social-media/cancellation" },
          { label: "About Us", path: "/admin/food/pages-social-media/about" },
          { label: "Help & Support Content", path: "/admin/food/pages-social-media/help-support" },
          { label: "Taxi · User Pages", path: "/taxi/admin/settings/cms/user" },
          { label: "Taxi · Driver Pages", path: "/taxi/admin/settings/cms/driver" },
          { label: "Landing Page", path: "/admin/food/hero-banner-management" },
          { label: "Home Banners", path: "/admin/food/banners" },
          { label: "Promotional Banners", path: "/admin/food/promotional-banner" },
          { label: "Taxi · Onboarding Screens", path: "/taxi/admin/settings/app/onboard" },
          { label: "Page Meta Data (SEO)", path: "/admin/food/page-meta-data" },
        ],
      },
      {
        type: "expandable",
        label: "Customers",
        icon: "Users",
        subItems: [
          // Customers are one `users` collection for every app, so one list.
          { label: "All Customers", path: "/admin/food/customers", countKey: "masterCustomers" },
          { label: "Wallet · Add Fund", path: "/admin/food/wallet/add-fund" },
          { label: "Wallet · Bonus", path: "/admin/food/wallet/bonus" },
          { label: "Payment Monitor", path: "/admin/food/payment-monitor" },
          { label: "Account Deletion Requests", path: "/taxi/admin/users/delete-requests", alertKey: "masterDeletionRequests" },
        ],
      },
      {
        type: "expandable",
        label: "Partners",
        icon: "Truck",
        subItems: [
          // Food, Quick and Medical share one rider pool; Taxi drivers are a separate pool.
          // countKey / alertKey name the sidebar-badges total shown beside the entry.
          { label: "Delivery Partners", path: "/admin/master/delivery-partners", countKey: "masterRiders", modules: ["food", "qc"] },
          { label: "Delivery Join Requests", path: "/admin/master/delivery-partners/join-requests", alertKey: "masterRiderRequests", modules: ["food", "qc"] },
          { label: "Taxi Drivers", path: "/admin/master/taxi-drivers", countKey: "masterTaxiDrivers" },
          { label: "Taxi Pending Drivers", path: "/admin/master/taxi-drivers/pending", alertKey: "masterTaxiPending" },
          // One catalogue for every partner's sign-up documents, filtered by vehicle class.
          { label: "Partner Documents", path: "/admin/master/partner-documents" },
          // How a rider proves they collected the right order at the restaurant: OTP, QR, photo or a plain confirm.
          { label: "Pickup Verification", path: "/admin/master/pickup-verification", modules: ["food", "qc"] },
          // When a big order counts as bulk, whether the store must approve it, seller discount limit, which vehicles carry it.
          { label: "Bulk Orders", path: "/admin/master/bulk-orders", modules: ["food", "qc"] },
          // Which payment methods (cash, wallet, online) the customer app offers for Food and Quick Commerce.
          { label: "Payment Methods", path: "/admin/master/payment-methods", modules: ["food", "qc"] },
          { label: "Delivery Withdrawals", path: "/admin/food/delivery-withdrawal", modules: ["food", "qc"] },
          { label: "Cash Settlements", path: "/admin/food/cash-limit-settlement", modules: ["food", "qc"] },
        ],
      },
      {
        type: "expandable",
        label: "Finance",
        icon: "Receipt",
        subItems: [
          { label: "Delivery Earnings", path: "/admin/master/delivery-earnings", modules: ["food", "qc"] },
          { label: "Food · Transactions", path: "/admin/food/transaction-report" },
          { label: "Food · Restaurant Payouts", path: "/admin/food/disbursement-report/restaurants" },
          { label: "Food · Rider Payouts", path: "/admin/food/disbursement-report/deliverymen" },
          { label: "Food · Restaurant Withdrawals", path: "/admin/food/restaurant-withdraws" },
          { label: "Food · Tax Report", path: "/admin/food/tax-report" },
          { label: "Taxi · Finance", path: "/taxi/admin/reports/finance" },
        ],
      },
      {
        type: "expandable",
        label: "Offers & Referral",
        icon: "Gift",
        subItems: [
          { label: "Food · Referral", path: "/admin/food/referral-settings" },
          { label: "Taxi · User Referral", path: "/taxi/admin/referrals/user-settings" },
          { label: "Taxi · Driver Referral", path: "/taxi/admin/referrals/driver-settings" },
          { label: "Food · Coupons & Offers", path: "/admin/food/coupons" },
          { label: "Food · Cashback", path: "/admin/food/cashback" },
          { label: "Taxi · Promo Codes", path: "/taxi/admin/promotions/promo-codes" },
        ],
      },
      {
        type: "expandable",
        label: "Notifications",
        icon: "Bell",
        subItems: [
          { label: "Food · Broadcast", path: "/admin/food/broadcast-notification" },
          { label: "Taxi · Push Notifications", path: "/taxi/admin/promotions/send-notification" },
          { label: "Notification Channels", path: "/admin/food/notification-channels" },
          { label: "Push Messages", path: "/admin/food/3rd-party-configurations/firebase" },
          { label: "Admin Alerts", path: "/admin/food/notifications" },
        ],
      },
      {
        type: "expandable",
        label: "Master Settings",
        icon: "SlidersHorizontal",
        subItems: [
          { label: "Brand & Contact", path: "/admin/master/settings/brand" },
          { label: "Partner App (Login Banners & Theme)", path: "/admin/master/settings/partnerApp" },
          { label: "Delivery App (Banners & Theme)", path: "/admin/master/settings/deliveryApp" },
          { label: "Customer App (Home Pictures)", path: "/admin/master/settings/customerApp" },
          { label: "Payments & Messages", path: "/admin/master/settings/integrations" },
          { label: "Money Rules & Cash Limit", path: "/admin/master/settings/money" },
          { label: "Food · Platform Fee & GST", path: "/admin/food/fee-settings" },
          { label: "Quick · Platform Fee & GST", path: "/admin/quick-commerce/fee-settings" },
          { label: "Food · Order Cancellation", path: "/admin/food/order-cancellation" },
          { label: "Quick · Order Cancellation", path: "/admin/quick-commerce/order-cancellation" },
          { label: "Promo Limits", path: "/admin/master/promotions" },
        ],
      },
      {
        type: "expandable",
        label: "Admin & Access",
        icon: "UserCog",
        subItems: [
          { label: "Admin Accounts", path: "/admin/master/admins" },
        ],
      },
      {
        type: "expandable",
        label: "System",
        icon: "Settings",
        subItems: [
          { label: "Zones", path: "/admin/master/zones" },
          { label: "Business Setup", path: "/admin/food/business-setup" },
          { label: "Order Batching", path: "/admin/master/order-batching", modules: ["food", "qc"] },
          { label: "Taxi · Wallet Settings", path: "/taxi/admin/settings/app/wallet" },
        ],
      },
    ],
  },
]

/**
 * The menu without links into panels that are switched off, so Master never
 * points at a Taxi / Quick / Food screen on a site that has none: off in this
 * build (config/features.js) or switched off in the developer panel's feature flags.
 *
 *   flags        { food, taxi, qc, services } (config/featureFlags.js); all on if not given
 */
const ALL_ON = { food: true, taxi: true, qc: true, services: true }
const taxiDriverPath = /^\/admin\/master\/taxi-drivers/

const makeIsOff = (flags) => {
  const taxiOn = adminModuleOn(flags, "taxi")
  const qcOn = adminModuleOn(flags, "quickCommerce")
  const foodOn = adminModuleOn(flags, "food")
  const on = { food: foodOn, qc: qcOn, taxi: taxiOn }
  return (node) => {
    if (Array.isArray(node.modules) && !node.modules.some((m) => on[m])) return true
    if (!foodOn && typeof node.label === "string" && node.label.startsWith("Food ·")) return true
    const path = node.path
    if (typeof path !== "string") return false
    if (!taxiOn && (path.startsWith("/taxi") || taxiDriverPath.test(path))) return true
    if (!qcOn && path.startsWith("/admin/quick-commerce")) return true
    return false
  }
}

const prune = (nodes, isOff) =>
  nodes
    .filter((node) => !isOff(node))
    .map((node) => {
      const next = { ...node }
      if (node.items) next.items = prune(node.items, isOff)
      if (node.subItems) next.subItems = prune(node.subItems, isOff)
      return next
    })
    .filter((node) => !((node.items || node.subItems) && !(node.items || node.subItems).length))

export const getMasterSidebarMenu = ({ flags = ALL_ON } = {}) =>
  prune(fullMasterSidebarMenu, makeIsOff(flags))

/** The menu with every module this build has (search index, route lookups): no runtime flags. */
export const masterSidebarMenu = getMasterSidebarMenu()
