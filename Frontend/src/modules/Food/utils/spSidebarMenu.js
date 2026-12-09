/**
 * Service Provider (home services) admin sidebar menu.
 * The pages live in modules/ServiceProvider/admin/home and are mounted at /admin/sp/* (see AdminRouter).
 * A group's submenu items are the status tabs of the page (bookings/<status>, workers/<status>, money/<status>), so the sidebar and
 * the tabs on the page are the same thing.
 * Badges: AdminSidebar reads `spBadge` ("workersPending" | "payoutsPending" | "ticketsWaiting" | "ticketsOpen" | "refundOpen") instead of
 * guessing from the label, so these labels never pick up a Food count (a label with "withdrawal" in it used to show the restaurants'
 * withdrawal count).
 * Notifications opens a "not built yet" page: the services backend has no API for it yet.
 */
export const spSidebarMenu = [
  {
    type: "section",
    label: "SERVICE PROVIDER",
    items: [
      { type: "link", label: "Dashboard", path: "/admin/sp/dashboard", icon: "LayoutDashboard" },
      {
        type: "expandable",
        label: "Workers",
        icon: "HardHat",
        spBadge: "workersPending",
        subItems: [
          { label: "Pending approval", path: "/admin/sp/workers/pending", spBadge: "workersPending" },
          { label: "Approved", path: "/admin/sp/workers/approved" },
          { label: "Rejected", path: "/admin/sp/workers/rejected" },
          { label: "Suspended", path: "/admin/sp/workers/suspended" },
          { label: "All workers", path: "/admin/sp/workers/all" },
        ],
      },
      {
        type: "expandable",
        label: "Customers",
        icon: "Users",
        subItems: [
          { label: "All customers", path: "/admin/sp/customers/all" },
          { label: "Blocked customers", path: "/admin/sp/customers/blocked" },
        ],
      },
      {
        type: "expandable",
        label: "Bookings",
        icon: "CalendarCheck",
        subItems: [
          { label: "All bookings", path: "/admin/sp/bookings/all" },
          { label: "Pending (searching)", path: "/admin/sp/bookings/searching" },
          { label: "Ongoing", path: "/admin/sp/bookings/ongoing" },
          { label: "Completed", path: "/admin/sp/bookings/completed" },
          { label: "Cancelled", path: "/admin/sp/bookings/cancelled" },
          { label: "No worker found", path: "/admin/sp/bookings/no_worker" },
        ],
      },
      { type: "link", label: "Service Category", path: "/admin/sp/categories", icon: "Shapes" },
      { type: "link", label: "Services", path: "/admin/sp/services", icon: "Wrench" },
      { type: "link", label: "Zones", path: "/admin/sp/zones", icon: "MapPin" },
      {
        type: "expandable",
        label: "Payouts",
        icon: "Wallet",
        spBadge: "payoutsPending",
        subItems: [
          { label: "Requests waiting", path: "/admin/sp/money/pending", spBadge: "payoutsPending" },
          { label: "Approved", path: "/admin/sp/money/approved" },
          { label: "Paid", path: "/admin/sp/money/processed" },
          { label: "Rejected", path: "/admin/sp/money/rejected" },
          { label: "All requests", path: "/admin/sp/money/all" },
        ],
      },
      { type: "link", label: "Finance", path: "/admin/sp/finance", icon: "IndianRupee" },
      {
        type: "expandable",
        label: "Reports",
        icon: "FileText",
        subItems: [
          { label: "Booking report", path: "/admin/sp/reports/bookings" },
          { label: "Revenue report", path: "/admin/sp/reports/revenue" },
          { label: "Worker performance", path: "/admin/sp/reports/workers" },
          { label: "Cancellation report", path: "/admin/sp/reports/cancellations" },
        ],
      },
      {
        type: "expandable",
        label: "Support Tickets",
        icon: "Ticket",
        spBadge: "ticketsWaiting",
        subItems: [
          { label: "Open", path: "/admin/sp/support/open", spBadge: "ticketsOpen" },
          { label: "In progress", path: "/admin/sp/support/in_progress" },
          { label: "Closed", path: "/admin/sp/support/closed" },
          { label: "Refund requests", path: "/admin/sp/support/refund", spBadge: "refundOpen" },
          { label: "All tickets", path: "/admin/sp/support/all" },
        ],
      },
      { type: "link", label: "Reviews", path: "/admin/sp/reviews", icon: "Star" },
      { type: "link", label: "Notifications", path: "/admin/sp/notifications", icon: "Bell" },
      { type: "link", label: "Settings", path: "/admin/sp/settings", icon: "Settings" },
    ],
  },
]
