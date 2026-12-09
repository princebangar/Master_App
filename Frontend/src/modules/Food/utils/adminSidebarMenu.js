// /**
//  * Food & Quick-Commerce Admin Sidebar Navigation Menu
//  *
//  * Professional Zomato/Swiggy-level architecture with clear separation of:
//  * - Orders Lifecycle Management (Pending -> Accepted -> Preparing -> Ready -> Out for delivery -> Delivered)
//  * - Payments & Settlements Management (Pending -> Successful -> Offline -> Refund)
//  * Every path maps to an active route registered in AdminRouter.
//  */

// export const adminSidebarMenu = [
//   {
//     type: "section",
//     label: "FOOD",
//     items: [
//       {
//         type: "link",
//         label: "Dashboard",
//         path: "/admin/food",
//         icon: "LayoutDashboard",
//       },
//       {
//         type: "link",
//         label: "Real Time Status",
//         path: "/admin/food/status-monitor",
//         icon: "MapPin",
//       },

//       // ── ORDER MANAGEMENT: Order Lifecycle ─────────────────────────
//       {
//         type: "expandable",
//         label: "Orders",
//         icon: "Package",
//         subItems: [
//           { label: "All Orders", path: "/admin/food/orders/all" },
//           { label: "Scheduled", path: "/admin/food/orders/scheduled" },
//           { label: "Pending", path: "/admin/food/orders/pending" },
//           { label: "Accepted", path: "/admin/food/orders/accepted" },
//           { label: "Rejected", path: "/admin/food/orders/rejected" },
//           { label: "Preparing", path: "/admin/food/orders/preparing" },
//           { label: "Ready for Pickup", path: "/admin/food/orders/ready-for-pickup" },
//           { label: "Assigned to Delivery", path: "/admin/food/orders/assigned-to-delivery" },
//           { label: "Out for Delivery", path: "/admin/food/orders/out-for-delivery" },
//           { label: "Delivered", path: "/admin/food/orders/delivered" },
//           { label: "Cancellation Requested", path: "/admin/food/orders/cancellation-requested" },
//           { label: "Cancelled", path: "/admin/food/orders/canceled" },
//         ],
//       },

//       // ── ORDER MANAGEMENT: Payments & Refunds ──────────────────────
//       {
//         type: "expandable",
//         label: "Payments",
//         icon: "CreditCard",
//         subItems: [
//           { label: "All Payments", path: "/admin/food/payments/all" },
//           { label: "Payment Pending", path: "/admin/food/payments/pending" },
//           { label: "Payment Failed", path: "/admin/food/payments/failed" },
//           { label: "Successful Payments", path: "/admin/food/payments/successful" },
//           { label: "Offline Payments", path: "/admin/food/payments/offline" },
//           { label: "Refund Pending", path: "/admin/food/payments/refund-pending" },
//           { label: "Refunded", path: "/admin/food/payments/refunded" },
//         ],
//       },

//       // ── Restaurant Management ────────────────────────────────────
//       {
//         type: "expandable",
//         label: "Restaurants",
//         icon: "Building2",
//         subItems: [
//           { label: "All Restaurants", path: "/admin/food/restaurants" },
//           { label: "Add Restaurant", path: "/admin/food/restaurants/add" },
//           { label: "Joining Requests", path: "/admin/food/restaurants/joining-request" },
//           { label: "Commission Settings", path: "/admin/food/restaurants/commission" },
//         ],
//       },

//       // ── Menu & Food Catalog ──────────────────────────────────────
//       {
//         type: "expandable",
//         label: "Menu & Foods",
//         icon: "Utensils",
//         subItems: [
//           { label: "Categories", path: "/admin/food/categories" },
//           { label: "Food Items", path: "/admin/food/foods" },
//           { label: "Food Approvals", path: "/admin/food/food-approval" },
//           { label: "Add-ons & Options", path: "/admin/food/addons" },
//         ],
//       },

//       // ── Rider & Fleet Logistics ──────────────────────────────────
//       {
//         type: "expandable",
//         label: "Riders & Fleet",
//         icon: "Bike",
//         subItems: [
//           { label: "All Riders", path: "/admin/food/delivery-partners" },
//           { label: "Add New Rider", path: "/admin/food/delivery-partners/add" },
//           { label: "Rider Join Requests", path: "/admin/food/delivery-partners/join-request" },
//           { label: "Live Rider Map", path: "/admin/food/zone-setup/delivery-boy-view" },
//           { label: "Cash Settlement", path: "/admin/food/cash-limit-settlement" },
//         ],
//       },

//       // ── Customers ────────────────────────────────────────────────
//       {
//         type: "expandable",
//         label: "Customers",
//         icon: "Users",
//         subItems: [
//           { label: "All Customers", path: "/admin/food/customers" },
//           { label: "Wallet & Funds", path: "/admin/food/wallet/add-fund" },
//         ],
//       },

//       // ── Promotions & Marketing ───────────────────────────────────
//       {
//         type: "expandable",
//         label: "Promotions & Offers",
//         icon: "Megaphone",
//         subItems: [
//           { label: "Banners & Sliders", path: "/admin/food/banners" },
//           { label: "Coupons & Discounts", path: "/admin/food/coupons" },
//           { label: "Cashback Offers", path: "/admin/food/cashback" },
//           { label: "Refer & Earn", path: "/admin/food/referral-settings" },
//         ],
//       },

//       // ── Finance & Payouts ────────────────────────────────────────
//       {
//         type: "expandable",
//         label: "Finance & Payouts",
//         icon: "Wallet",
//         subItems: [
//           { label: "Restaurant Withdrawals", path: "/admin/food/restaurant-withdraws" },
//           { label: "Rider Withdrawals", path: "/admin/food/delivery-withdrawal" },
//           { label: "Transaction History", path: "/admin/food/transaction-report" },
//         ],
//       },

//       // ── Zones & Charges ──────────────────────────────────────────
//       {
//         type: "expandable",
//         label: "Zones & Charges",
//         icon: "DollarSign",
//         subItems: [
//           { label: "Delivery Zones", path: "/admin/food/zone-setup" },
//           { label: "Delivery & Platform Fee", path: "/admin/food/fee-settings" },
//           { label: "Free Delivery Setup", path: "/admin/food/free-delivery" },
//           { label: "Packaging Charges", path: "/admin/food/packaging-charges" },
//         ],
//       },

//       // ── Reports & Analytics ──────────────────────────────────────
//       {
//         type: "expandable",
//         label: "Reports & Analytics",
//         icon: "FileText",
//         subItems: [
//           { label: "Order Report", path: "/admin/food/order-report/regular" },
//           { label: "Restaurant Sales Report", path: "/admin/food/restaurant-report" },
//           { label: "Tax & GST Report", path: "/admin/food/tax-report" },
//           { label: "Expense Report", path: "/admin/food/expense-report" },
//         ],
//       },

//       // ── Support & Safety ─────────────────────────────────────────
//       {
//         type: "expandable",
//         label: "Support & Safety",
//         icon: "MessageSquare",
//         subItems: [
//           { label: "Support Tickets", path: "/admin/food/support/tickets" },
//           { label: "Enquiries & Messages", path: "/admin/food/support/enquiries" },
//           { label: "Reviews & Ratings", path: "/admin/food/support/reviews" },
//           { label: "Safety & Emergency", path: "/admin/food/support/safety" },
//         ],
//       },

//       // ── Settings & Configuration ─────────────────────────────────
//       {
//         type: "expandable",
//         label: "Settings",
//         icon: "Settings",
//         subItems: [
//           { label: "Business Setup", path: "/admin/food/business-setup" },
//           { label: "Brand & Contact", path: "/admin/food/platform-settings/brand" },
//           { label: "Payment & Integrations", path: "/admin/food/platform-settings/integrations" },
//           { label: "Google Maps Key", path: "/admin/food/map-settings" },
//           { label: "Push Notifications (Firebase)", path: "/admin/food/3rd-party-configurations/firebase" },
//           { label: "Legal & Policy Pages", path: "/admin/food/platform-settings/legal" },
//           { label: "Admin Accounts", path: "/admin/food/management/admins" },
//         ],
//       },
//     ],
//   },
// ]

/**
 * FOOD DELIVERY - MASTER ADMIN SIDEBAR
 *
 * Scope:
 * Complete Food Marketplace Administration
 *
 * Architecture:
 * Dashboard
 * Live Operations
 * Orders
 * Restaurants
 * Food Catalog
 * Delivery Partners
 * Customers
 * Payments & Refunds
 * Finance & Settlements
 * Marketing
 * Zones & Pricing
 * Support & Disputes
 * Reports
 * Settings & Access Control
 */

import { CMS_PAGES } from "./cmsPages.js"

export const adminSidebarMenu = [
  {
    type: "section",
    label: "FOOD DELIVERY",
    items: [
      // 1. OVERVIEW
      { type: "link", label: "Dashboard", path: "/admin/food", icon: "LayoutDashboard" },
      { type: "link", label: "Live Operations", path: "/admin/food/status-monitor", icon: "Activity" },

      // 2. ORDERS
      {
        type: "expandable",
        label: "Orders",
        icon: "ShoppingBag",
        subItems: [
          { label: "Overview", path: "/admin/food/orders/overview" },
          { label: "All Orders", path: "/admin/food/orders/all" },
          { label: "Pending Orders", path: "/admin/food/orders/pending" },
          { label: "Delivered Orders", path: "/admin/food/orders/delivered" },
          // Bulk orders (Quick Commerce today): all of them, the ones waiting for the store, and the ones no allowed vehicle was found for.
          { label: "Bulk Orders", path: "/admin/food/orders/bulk" },
          { label: "Bulk: Waiting for Store", path: "/admin/food/orders/bulk-waiting" },
          { label: "Bulk: No Rider Found", path: "/admin/food/orders/bulk-no-rider" },
        ],
      },

      // 3. RESTAURANTS
      {
        type: "expandable",
        label: "Restaurants",
        icon: "Store",
        subItems: [
          { label: "All Restaurants", path: "/admin/food/restaurants" },
          { label: "Joining Requests", path: "/admin/food/restaurants/joining-request" },
          { label: "Document Reviews", path: "/admin/food/restaurants/document-reviews" },
          { label: "Sign-up Documents", path: "/admin/food/restaurants/sign-up-documents" },
          { label: "Commission Rates", path: "/admin/food/restaurants/commission" },
        ],
      },

      // 4. MENU
      {
        type: "expandable",
        label: "Menu & Food",
        icon: "Utensils",
        subItems: [
          { label: "Categories", path: "/admin/food/categories" },
          { label: "Food Items", path: "/admin/food/foods" },
          { label: "Food Variants", path: "/admin/food/foods/variants" },
          { label: "Item Brands", path: "/admin/food/item-brands" },
          { label: "Add-ons", path: "/admin/food/addons" },
          { label: "Combo Offers", path: "/admin/food/combos" },
          { label: "Store 99", path: "/admin/food/store-99" },
          { label: "Dish Availability", path: "/admin/food/stock" },
          { label: "Food Approvals", path: "/admin/food/food-approval" },
        ],
      },

      // 5. DELIVERY PARTNERS
      {
        type: "expandable",
        label: "Delivery Partners",
        icon: "Bike",
        subItems: [
          { label: "All Delivery Partners", path: "/admin/food/delivery-partners" },
          { label: "Joining Requests", path: "/admin/food/delivery-partners/join-request" },
          { label: "Partner Documents", path: "/admin/food/delivery-partners/documents" },
          { label: "Live Map", path: "/admin/food/zone-setup/delivery-boy-view" },
          { label: "Order Assignments", path: "/admin/food/delivery-partners/assignments" },
          { label: "Order Help Requests", path: "/admin/food/delivery-partners/order-help" },
          { label: "Delivery History", path: "/admin/food/delivery-partners/history" },
          { label: "Performance & Ratings", path: "/admin/food/delivery-partners/performance" },
          { label: "Cash Collection", path: "/admin/food/cash-limit-settlement" },
        ],
      },

      // 6. CUSTOMERS
      {
        type: "expandable",
        label: "Customers",
        icon: "Users",
        subItems: [
          { label: "All Customers", path: "/admin/food/customers" },
          { label: "Customer Complaints", path: "/admin/food/customers/complaints" },
          { label: "Blocked Customers", path: "/admin/food/customers/blocked" },
        ],
      },

      // 7. PAYMENTS
      {
        type: "expandable",
        label: "Payments",
        icon: "CreditCard",
        subItems: [
          { label: "Overview", path: "/admin/food/payments/overview" },
          { label: "All Payments", path: "/admin/food/payments/all" },
          { label: "Offline Payments", path: "/admin/food/payments/offline" },
          { label: "Refunded Payments", path: "/admin/food/payments/refunded" },
          { label: "Payment Gateway Settings", path: "/admin/food/platform-settings/integrations" },
        ],
      },

      // 8. FINANCE & SETTLEMENTS
      {
        type: "expandable",
        label: "Finance & Settlements",
        icon: "Wallet",
        subItems: [
          { label: "Overview", path: "/admin/food/finance" },
          { label: "Restaurant Settlements", path: "/admin/food/restaurant-withdraws" },
          { label: "Delivery Partner Settlements", path: "/admin/food/delivery-withdrawal" },
          { label: "Cash Reconciliation", path: "/admin/food/finance/cash-reconciliation" },
          { label: "Commission Reports", path: "/admin/food/finance/commissions" },
          { label: "Tax & GST", path: "/admin/food/finance/tax" },
          { label: "Transaction History", path: "/admin/food/transaction-report" },
        ],
      },

      // 9. MARKETING
      {
        type: "expandable",
        label: "Marketing & Promotions",
        icon: "Megaphone",
        subItems: [
          { label: "Banners & Sliders", path: "/admin/food/banners" },
          { label: "Coupons & Discounts", path: "/admin/food/coupons" },
          { label: "Cashback Offers", path: "/admin/food/cashback" },
          { label: "Refer & Earn", path: "/admin/food/referral-settings" },
        ],
      },

      // 10. ZONES & PRICING
      {
        type: "expandable",
        label: "Zones & Pricing",
        icon: "Map",
        subItems: [
          { label: "Delivery Zones", path: "/admin/food/zone-setup" },
          { label: "Delivery & Platform Fees", path: "/admin/food/fee-settings" },
        ],
      },

      // 11. REPORTS
      {
        type: "expandable",
        label: "Reports & Analytics",
        icon: "ChartNoAxesCombined",
        subItems: [
          { label: "Business Overview", path: "/admin/food/reports/overview" },
          { label: "Order Reports", path: "/admin/food/order-report/regular" },
          { label: "Restaurant Sales", path: "/admin/food/restaurant-report" },
          { label: "Revenue & Commission", path: "/admin/food/reports/revenue" },
          { label: "Delivery Performance", path: "/admin/food/reports/delivery" },
          { label: "Customer Analytics", path: "/admin/food/reports/customers" },
          { label: "Expense Reports", path: "/admin/food/expense-report" },
          { label: "Tax Reports", path: "/admin/food/tax-report" },
        ],
      },

      // 12. SUPPORT
      {
        type: "expandable",
        label: "Help & Support",
        icon: "Headset",
        subItems: [
          { label: "Support Tickets", path: "/admin/food/support/tickets" },
          { label: "Enquiries & Messages", path: "/admin/food/support/enquiries" },
          { label: "Ratings & Reviews", path: "/admin/food/support/reviews" },
        ],
      },

      // 13. COMMUNICATION: send a notification to a chosen audience
      { type: "link", label: "Notifications", path: "/admin/food/broadcast-notification", icon: "Bell" },

      // 14. CMS: policy and information pages shown in the apps
      {
        type: "expandable",
        label: "CMS Pages",
        icon: "FileText",
        subItems: CMS_PAGES.map((p) => ({ label: p.title, path: `/admin/food/cms/${p.slug}` })),
      },

      // 15. SETTINGS & ACCESS CONTROL
      {
        type: "expandable",
        label: "Settings & Configuration",
        icon: "Settings",
        subItems: [
          { label: "Business Setup", path: "/admin/food/business-setup" },
          { label: "Brand & Contact", path: "/admin/food/platform-settings/brand" },
          { label: "Order Configuration", path: "/admin/food/fee-settings" },
          { label: "Cancellation Policies", path: "/admin/food/order-cancellation" },
          { label: "Push Messages", path: "/admin/food/3rd-party-configurations/firebase" },
          { label: "Notification Templates", path: "/admin/food/notification-channels" },
          { label: "Legal & Policy Pages", path: `/admin/food/cms/${CMS_PAGES[0].slug}` },
          { label: "Admin Users & Roles", path: "/admin/food/management/admins" },
        ],
      },
    ],
  },
];
