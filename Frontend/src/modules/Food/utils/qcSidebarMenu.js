/**
 * Quick Commerce (QC) Dedicated Admin Sidebar Navigation Menu
 *
 * Tailored specifically for Grocery / Dark-Store / Instant-Delivery operations:
 * - Direct Dashboard & Live Operations
 * - Order Lifecycle: Pending -> Accepted -> Picking/Preparing -> Packed/Ready -> Out for Delivery -> Delivered
 * - Core Inventory & Stock Management (Stock Overview, Low Stock Alerts, Out of Stock)
 * - Seller Management & Approvals
 * - Products & Catalog Management
 * - Fleet Logistics & Delivery Partners
 * - Customer Care & Support
 * - Payments, Refunds & Settlements
 * - Promotions & Campaigns
 * - Analytics & Store Settings
 */

export const qcSidebarMenu = [
  {
    type: "section",
    label: "QUICK COMMERCE",
    items: [
      {
        type: "link",
        label: "Dashboard",
        path: "/admin/quick-commerce",
        icon: "LayoutDashboard",
      },
      {
        type: "link",
        label: "Live Operations",
        path: "/admin/quick-commerce/status-monitor",
        icon: "Activity",
      },

      // ── 1. ORDER MANAGEMENT ───────────────────────────────────────
      {
        type: "expandable",
        label: "Order Management",
        icon: "ShoppingBag",
        subItems: [
          { label: "All Orders", path: "/admin/quick-commerce/orders/all" },
          { label: "Pending", path: "/admin/quick-commerce/orders/pending" },
          { label: "Accepted", path: "/admin/quick-commerce/orders/accepted" },
          { label: "Processing / Picking", path: "/admin/quick-commerce/orders/preparing" },
          { label: "Packed / Ready", path: "/admin/quick-commerce/orders/ready-for-pickup" },
          { label: "Assigned to Delivery", path: "/admin/quick-commerce/orders/assigned-to-delivery" },
          { label: "Out for Delivery", path: "/admin/quick-commerce/orders/out-for-delivery" },
          { label: "Delivered", path: "/admin/quick-commerce/orders/delivered" },
          { label: "Cancellation Requests", path: "/admin/quick-commerce/orders/cancellation-requested" },
          { label: "Cancelled", path: "/admin/quick-commerce/orders/canceled" },
        ],
      },

      // ── 2. STORE MANAGEMENT ───────────────────────────────────────
      {
        type: "expandable",
        label: "Seller Management",
        icon: "Store",
        subItems: [
          { label: "All Sellers", path: "/admin/quick-commerce/stores" },
          { label: "Add Seller", path: "/admin/quick-commerce/stores/add" },
          { label: "Seller Approvals", path: "/admin/quick-commerce/stores/joining-request" },
          { label: "Sign-up Documents", path: "/admin/quick-commerce/stores/sign-up-documents" },
          { label: "Seller Commission", path: "/admin/quick-commerce/stores/commission" },
          { label: "Seller Reviews", path: "/admin/quick-commerce/stores/reviews" },
          { label: "Seller Complaints", path: "/admin/quick-commerce/stores/complaints" },
        ],
      },

      // ── 3. PRODUCT & CATALOG ─────────────────────────────────────
      {
        type: "expandable",
        label: "Product Management",
        icon: "ShoppingBasket",
        subItems: [
          { label: "Categories", path: "/admin/quick-commerce/categories" },
          { label: "All Products", path: "/admin/quick-commerce/foods" },
          { label: "Product Approvals", path: "/admin/quick-commerce/food-approval" },
          { label: "Price Adjustment", path: "/admin/quick-commerce/price-adjustment" },
        ],
      },

      // ── 4. INVENTORY MANAGEMENT (Core for QC) ─────────────────────
      {
        type: "expandable",
        label: "Inventory Management",
        icon: "Boxes",
        subItems: [
          { label: "Stock Overview", path: "/admin/quick-commerce/stock" },
          { label: "Low Stock Alert", path: "/admin/quick-commerce/stock?filter=low" },
          { label: "Out of Stock", path: "/admin/quick-commerce/stock?filter=out" },
        ],
      },

      // ── 5. DELIVERY MANAGEMENT ────────────────────────────────────
      {
        type: "expandable",
        label: "Delivery Management",
        icon: "Bike",
        subItems: [
          { label: "Delivery Partners", path: "/admin/quick-commerce/delivery-partners" },
          { label: "Join Requests", path: "/admin/quick-commerce/delivery-partners/join-request" },
          { label: "Delivery Cash Limit", path: "/admin/quick-commerce/delivery-cash-limit" },
          { label: "Cash Settlements", path: "/admin/quick-commerce/cash-limit-settlement" },
          { label: "Partner Reviews", path: "/admin/quick-commerce/delivery-partners/reviews" },
          { label: "Partner Earnings", path: "/admin/quick-commerce/delivery-partners/earnings" },
        ],
      },

      // ── 6. CUSTOMER MANAGEMENT ────────────────────────────────────
      {
        type: "expandable",
        label: "Customer Management",
        icon: "Users",
        subItems: [
          { label: "Customer List", path: "/admin/quick-commerce/customers" },
          { label: "Subscribed Users", path: "/admin/quick-commerce/subscribed-mail-list" },
        ],
      },

      // ── 7. PAYMENTS & REFUNDS ─────────────────────────────────────
      {
        type: "expandable",
        label: "Payments & Refunds",
        icon: "CreditCard",
        subItems: [
          { label: "All Payments", path: "/admin/quick-commerce/payments/all" },
          { label: "Payment Pending", path: "/admin/quick-commerce/payments/pending" },
          { label: "Successful Payments", path: "/admin/quick-commerce/payments/successful" },
          { label: "Payment Failed", path: "/admin/quick-commerce/payments/failed" },
          { label: "Offline Payments", path: "/admin/quick-commerce/payments/offline" },
          { label: "Refund Pending", path: "/admin/quick-commerce/payments/refund-pending" },
          { label: "Refunded", path: "/admin/quick-commerce/payments/refunded" },
        ],
      },

      // ── 8. FINANCE & SETTLEMENTS ──────────────────────────────────
      {
        type: "expandable",
        label: "Finance & Settlements",
        icon: "Wallet",
        subItems: [
          { label: "Seller Withdrawals", path: "/admin/quick-commerce/restaurant-withdraws" },
          { label: "Delivery Withdrawals", path: "/admin/quick-commerce/delivery-withdrawal" },
          { label: "Withdrawal Methods", path: "/admin/quick-commerce/withdraw-method" },
          { label: "Expense Report", path: "/admin/quick-commerce/expense-report" },
        ],
      },

      // ── 9. MARKETING & PROMOTIONS ─────────────────────────────────
      {
        type: "expandable",
        label: "Marketing & Promotions",
        icon: "Megaphone",
        subItems: [
          { label: "Basic Campaigns", path: "/admin/quick-commerce/campaigns/basic" },
          { label: "Product Campaigns", path: "/admin/quick-commerce/campaigns/food" },
          { label: "Coupons & Discounts", path: "/admin/quick-commerce/coupons" },
          { label: "Promotional Banners", path: "/admin/quick-commerce/banners" },
          { label: "Cashback Offers", path: "/admin/quick-commerce/cashback" },
        ],
      },

      // ── 10. REPORTS & ANALYTICS ───────────────────────────────────
      {
        type: "expandable",
        label: "Reports & Analytics",
        icon: "BarChart3",
        subItems: [
          { label: "Transaction Report", path: "/admin/quick-commerce/transaction-report" },
          { label: "Order Report", path: "/admin/quick-commerce/order-report/regular" },
          { label: "Seller Sales Report", path: "/admin/quick-commerce/restaurant-report" },
          { label: "Customer Feedback Report", path: "/admin/quick-commerce/customer-report/feedback-experience" },
          { label: "Tax Report", path: "/admin/quick-commerce/tax-report" },
        ],
      },

      // ── 11. SUPPORT & SETTINGS ────────────────────────────────────
      {
        type: "expandable",
        label: "Support & Settings",
        icon: "Settings",
        subItems: [
          { label: "Support Tickets", path: "/admin/quick-commerce/support-tickets" },
          { label: "Contact Messages", path: "/admin/quick-commerce/contact-messages" },
          { label: "Safety & Emergency", path: "/admin/quick-commerce/safety-emergency-reports" },
          { label: "Store Setup & Settings", path: "/admin/quick-commerce/business-setup" },
        ],
      },
    ],
  },
]

