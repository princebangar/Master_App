// /**
//  * The Taxi admin's menu, in the same format as adminSidebarMenu.js so the one admin shell
//  * (AdminSidebar) draws it: groups by job (trips, drivers, fare, money, support).
//  *
//  * Every path is an existing route in TaxiApp. Rental, Bus and Pooling stay out of the menu
//  * (their pages and routes remain, reachable by URL).
//  *
//  * Also out of the menu, because the backend does not serve them yet (pages and routes remain):
//  *   Owners & Fleet           no owner / fleet API (only the driver-needed-document templates exist)
//  *   Drivers / Passengers > Subscription   no subscription API
//  *   Trips > Delivery Requests, Fleet & Fare > Goods Types   parcels are not implemented
//  *   Fleet & Fare > Bid Ride Settings        bidding rides are refused by the ride engine
//  *   Reports > Fleet Finance Report          owners / fleet are not implemented
//  */
// export const taxiSidebarMenu = [
//   {
//     type: "section",
//     label: "TAXI",
//     items: [
//       { type: "link", label: "Dashboard", path: "/taxi/admin/dashboard", icon: "LayoutDashboard" },
//       {
//         type: "expandable",
//         label: "Live Map",
//         icon: "MapPin",
//         subItems: [
//           { label: "God's Eye (Live)", path: "/taxi/admin/geo/gods-eye" },
//           { label: "Heat Map", path: "/taxi/admin/geo/heatmap" },
//           { label: "Peak Zone", path: "/taxi/admin/geo/peak-zone" },
//         ],
//       },
//       {
//         type: "expandable",
//         label: "Trips",
//         icon: "Package",
//         subItems: [
//           { label: "Trip Requests", path: "/taxi/admin/trips" },
//           { label: "Ongoing Requests", path: "/taxi/admin/ongoing" },
//         ],
//       },
//       {
//         type: "expandable",
//         label: "Drivers",
//         icon: "Truck",
//         subItems: [
//           { label: "Join Requests", path: "/taxi/admin/drivers/pending" },
//           { label: "Approved Drivers", path: "/taxi/admin/drivers" },
//           { label: "Active Drivers", path: "/taxi/admin/drivers/active" },
//           { label: "Document Review (KYC)", path: "/taxi/admin/drivers/documents" },
//           { label: "Ratings", path: "/taxi/admin/drivers/ratings" },
//           { label: "Delete Requests", path: "/taxi/admin/drivers/delete-requests" },
//           { label: "Bulk Upload", path: "/taxi/admin/drivers/bulk-upload" },
//         ],
//       },
//       {
//         type: "expandable",
//         label: "Passengers",
//         icon: "Users",
//         subItems: [
//           { label: "All Passengers", path: "/taxi/admin/users" },
//           { label: "Delete Requests", path: "/taxi/admin/users/delete-requests" },
//           { label: "Bulk Upload", path: "/taxi/admin/users/bulk-upload" },
//         ],
//       },
//       {
//         type: "expandable",
//         label: "Fleet & Fare",
//         icon: "IndianRupee",
//         subItems: [
//           { label: "Vehicle Types", path: "/taxi/admin/pricing/vehicle-type" },
//           { label: "Fare Rules (Set Price)", path: "/taxi/admin/pricing/set-price" },
//           { label: "Surge Time Slots", path: "/taxi/admin/pricing/surge" },
//           { label: "Service Location", path: "/taxi/admin/pricing/service-location" },
//           { label: "Zones", path: "/taxi/admin/pricing/zone" },
//           { label: "Airport", path: "/taxi/admin/pricing/airport" },
//           { label: "Ride Insurance", path: "/taxi/admin/pricing/ride-insurance" },
//           { label: "App Modules", path: "/taxi/admin/pricing/app-modules" },
//           { label: "Cancellation & Ride Rules", path: "/taxi/admin/settings/business/transport-ride" },
//         ],
//       },
//       {
//         type: "expandable",
//         label: "Promotions",
//         icon: "Gift",
//         subItems: [
//           { label: "Promo Codes", path: "/taxi/admin/promotions/promo-codes" },
//           { label: "Referral Dashboard", path: "/taxi/admin/referrals/dashboard" },
//           { label: "User Referral Settings", path: "/taxi/admin/referrals/user-settings" },
//           { label: "Driver Referral Settings", path: "/taxi/admin/referrals/driver-settings" },
//           { label: "Referral Translation", path: "/taxi/admin/referrals/translation" },
//         ],
//       },
//       {
//         type: "expandable",
//         label: "Finance",
//         icon: "Wallet",
//         subItems: [
//           { label: "Admin Earnings", path: "/taxi/admin/earnings" },
//           { label: "Passenger Wallet Payments", path: "/taxi/admin/wallet/payment" },
//           { label: "Driver Withdrawals", path: "/taxi/admin/drivers/wallet/withdrawals" },
//           { label: "Negative Balance Drivers", path: "/taxi/admin/drivers/wallet/negative" },
//           { label: "Payment Methods", path: "/taxi/admin/drivers/payment-methods" },
//           { label: "Wallet Settings", path: "/taxi/admin/settings/app/wallet" },
//           { label: "Tip Settings", path: "/taxi/admin/settings/app/tip" },
//         ],
//       },
//       {
//         type: "expandable",
//         label: "Reports & Analytics",
//         icon: "FileText",
//         subItems: [
//           { label: "User Report", path: "/taxi/admin/reports/user" },
//           { label: "Driver Report", path: "/taxi/admin/reports/driver" },
//           { label: "Driver Duty Report", path: "/taxi/admin/reports/driver-duty" },
//           { label: "Finance Report", path: "/taxi/admin/reports/finance" },
//         ],
//       },
//       {
//         type: "expandable",
//         label: "Support & Safety",
//         icon: "ShieldCheck",
//         subItems: [
//           { label: "Support Tickets", path: "/taxi/admin/support/tickets" },
//           { label: "Ticket Title", path: "/taxi/admin/support/ticket-title" },
//           { label: "Live SOS Dashboard", path: "/taxi/admin/safety/sos" },
//           { label: "Safety Settings", path: "/taxi/admin/safety/settings" },
//           { label: "Chat", path: "/taxi/admin/chat" },
//         ],
//       },
//       {
//         type: "expandable",
//         label: "Content & Notifications",
//         icon: "Megaphone",
//         subItems: [
//           { label: "Push Notifications", path: "/taxi/admin/promotions/send-notification" },
//           { label: "Header-Footer", path: "/taxi/admin/settings/cms/header-footer" },
//           { label: "Home", path: "/taxi/admin/settings/cms/home" },
//           { label: "About Us", path: "/taxi/admin/settings/cms/about" },
//           { label: "Driver", path: "/taxi/admin/settings/cms/driver" },
//           { label: "User", path: "/taxi/admin/settings/cms/user" },
//           { label: "Contact", path: "/taxi/admin/settings/cms/contact" },
//           { label: "Privacy Policy, T&C and DMV", path: "/taxi/admin/settings/cms/legal" },
//           { label: "App Onboarding Screens", path: "/taxi/admin/settings/app/onboard" },
//           { label: "Language", path: "/taxi/admin/masters/languages" },
//         ],
//       },
//       {
//         type: "expandable",
//         label: "Settings",
//         icon: "Settings",
//         subItems: [
//           { label: "General Settings", path: "/taxi/admin/settings/business/general" },
//           { label: "Customization", path: "/taxi/admin/settings/business/customization" },
//           { label: "Logo Management", path: "/taxi/admin/settings/business/logos" },
//           { label: "Payments, SMS & Email (Master)", path: "/admin/master/settings" },
//           { label: "Firebase Settings", path: "/taxi/admin/settings/third-party/firebase" },
//           { label: "Map and Map APIs Settings", path: "/taxi/admin/settings/third-party/map-apis" },
//           { label: "Admin Accounts", path: "/admin/master/admins" },
//         ],
//       },
//     ],
//   },
// ]



/**
 * TAXI ADMIN - PRODUCTION SIDEBAR
 *
 * Existing routes only.
 * Rental, Bus, Pooling, Owners & Fleet,
 * Subscription and Bid Rides excluded. Parcel Deliveries and Goods Types are in (parcels are built).
 */

export const taxiSidebarMenu = [
  {
    type: "section",
    label: "TAXI OPERATIONS",
    items: [
      // 1. OVERVIEW
      {
        type: "link",
        label: "Dashboard",
        path: "/taxi/admin/dashboard",
        icon: "LayoutDashboard",
      },

      // 2. LIVE OPERATIONS
      {
        type: "expandable",
        label: "Live Operations",
        icon: "MapPin",
        subItems: [
          { label: "Live Fleet Map", path: "/taxi/admin/geo/gods-eye" },
          { label: "Demand Heat Map", path: "/taxi/admin/geo/heatmap" },
          { label: "Peak Demand Zones", path: "/taxi/admin/geo/peak-zone" },
        ],
      },

      // 3. TRIP MANAGEMENT
      {
        type: "expandable",
        label: "Trip Management",
        icon: "CarFront",
        subItems: [
          { label: "All Trip Requests", path: "/taxi/admin/trips" },
          { label: "Ongoing Trips", path: "/taxi/admin/ongoing" },
          { label: "Parcel Deliveries", path: "/taxi/admin/deliveries" },
        ],
      },

      // 4. DRIVER MANAGEMENT
      {
        type: "expandable",
        label: "Driver Management",
        icon: "Users",
        subItems: [
          { label: "All Drivers", path: "/taxi/admin/drivers" },
          { label: "New Join Requests", path: "/taxi/admin/drivers/pending" },
          { label: "Active Drivers", path: "/taxi/admin/drivers/active" },
          { label: "Required Documents Setup", path: "/taxi/admin/drivers/documents" },
          { label: "Driver Ratings", path: "/taxi/admin/drivers/ratings" },
          { label: "Account Deletion Requests", path: "/taxi/admin/drivers/delete-requests" },
          { label: "Bulk Driver Upload", path: "/taxi/admin/drivers/bulk-upload" },
        ],
      },

      // 5. PASSENGER MANAGEMENT
      {
        type: "expandable",
        label: "Passenger Management",
        icon: "UserRound",
        subItems: [
          { label: "All Passengers", path: "/taxi/admin/users" },
          { label: "Account Deletion Requests", path: "/taxi/admin/users/delete-requests" },
          { label: "Bulk Passenger Upload", path: "/taxi/admin/users/bulk-upload" },
        ],
      },

      // 6. VEHICLE & FARE CONFIGURATION
      {
        type: "expandable",
        label: "Pricing & Service Areas",
        icon: "IndianRupee",
        subItems: [
          { label: "Vehicle Types", path: "/taxi/admin/pricing/vehicle-type" },
          { label: "Parcel Goods Types", path: "/taxi/admin/pricing/goods-types" },
          { label: "Fare Configuration", path: "/taxi/admin/pricing/set-price" },
          { label: "Surge Pricing", path: "/taxi/admin/pricing/surge" },
          { label: "Service Locations", path: "/taxi/admin/pricing/service-location" },
          { label: "Operating Zones", path: "/taxi/admin/pricing/zone" },
          { label: "Airport Configuration", path: "/taxi/admin/pricing/airport" },
          { label: "Ride Insurance", path: "/taxi/admin/pricing/ride-insurance" },
          { label: "App Module Configuration", path: "/taxi/admin/pricing/app-modules" },
          // Self-drive rental: the vehicles and stores, who has booked, what is out on the road.
          { label: "Rental Vehicles", path: "/taxi/admin/pricing/rental-vehicles" },
          { label: "Rental Packages", path: "/taxi/admin/pricing/rental-packages" },
          { label: "Service Stores", path: "/taxi/admin/pricing/service-stores" },
          { label: "Rental Requests", path: "/taxi/admin/pricing/rental-requests" },
          { label: "Rental Tracking", path: "/taxi/admin/pricing/rental-tracking" },
          { label: "Rental Quotes", path: "/taxi/admin/pricing/rental-quotes" },
          { label: "Cancellation & Ride Rules", path: "/taxi/admin/settings/business/transport-ride" },
          { label: "Cancel Reasons", path: "/taxi/admin/support/cancel-reasons" },
        ],
      },

      // 7. PROMOTIONS
      {
        type: "expandable",
        label: "Marketing & Promotions",
        icon: "Megaphone",
        subItems: [
          { label: "Promo Codes", path: "/taxi/admin/promotions/promo-codes" },
          { label: "Referral Dashboard", path: "/taxi/admin/referrals/dashboard" },
          { label: "Passenger Referral Settings", path: "/taxi/admin/referrals/user-settings" },
          { label: "Driver Referral Settings", path: "/taxi/admin/referrals/driver-settings" },
          { label: "Referral Translations", path: "/taxi/admin/referrals/translation" },
        ],
      },

      // 8. FINANCE & PAYMENTS
      {
        type: "expandable",
        label: "Finance & Payments",
        icon: "Wallet",
        subItems: [
          { label: "Admin Earnings", path: "/taxi/admin/earnings" },
          { label: "Passenger Wallet Payments", path: "/taxi/admin/wallet/payment" },
          { label: "Driver Withdrawals", path: "/taxi/admin/drivers/wallet/withdrawals" },
          { label: "Negative Balance Drivers", path: "/taxi/admin/drivers/wallet/negative" },
          { label: "Payment Methods", path: "/taxi/admin/drivers/payment-methods" },
          { label: "Cash & Wallet Settings", path: "/taxi/admin/settings/app/wallet" },
          { label: "Driver Tip Settings", path: "/taxi/admin/settings/app/tip" },
        ],
      },

      // 9. SUPPORT & SAFETY
      {
        type: "expandable",
        label: "Support & Safety",
        icon: "ShieldCheck",
        subItems: [
          { label: "Support Tickets", path: "/taxi/admin/support/tickets" },
          { label: "Ticket Categories", path: "/taxi/admin/support/ticket-title" },
          { label: "Live SOS Dashboard", path: "/taxi/admin/safety/sos" },
          { label: "Safety Configuration", path: "/taxi/admin/safety/settings" },
          { label: "Live Chat", path: "/taxi/admin/chat" },
        ],
      },

      // 10. REPORTS & ANALYTICS
      {
        type: "expandable",
        label: "Reports & Analytics",
        icon: "ChartNoAxesCombined",
        subItems: [
          { label: "Passenger Report", path: "/taxi/admin/reports/user" },
          { label: "Driver Report", path: "/taxi/admin/reports/driver" },
          { label: "Driver Duty Report", path: "/taxi/admin/reports/driver-duty" },
          { label: "Finance Report", path: "/taxi/admin/reports/finance" },
        ],
      },

      // 11. CONTENT & COMMUNICATION
      {
        type: "expandable",
        label: "Content & Communication",
        icon: "PanelsTopLeft",
        subItems: [
          { label: "Push Notifications", path: "/taxi/admin/promotions/send-notification" },
          { label: "Header & Footer", path: "/taxi/admin/settings/cms/header-footer" },
          { label: "Home Page Content", path: "/taxi/admin/settings/cms/home" },
          { label: "About Us", path: "/taxi/admin/settings/cms/about" },
          { label: "Driver Information Page", path: "/taxi/admin/settings/cms/driver" },
          { label: "Passenger Information Page", path: "/taxi/admin/settings/cms/user" },
          { label: "Contact Page", path: "/taxi/admin/settings/cms/contact" },
          { label: "Legal & Policy Pages", path: "/taxi/admin/settings/cms/legal" },
          { label: "App Onboarding Screens", path: "/taxi/admin/settings/app/onboard" },
          { label: "Languages", path: "/taxi/admin/masters/languages" },
        ],
      },

      // 12. SYSTEM CONFIGURATION
      {
        type: "expandable",
        label: "Settings & Configuration",
        icon: "Settings",
        subItems: [
          { label: "General Settings", path: "/taxi/admin/settings/business/general" },
          { label: "Business Customization", path: "/taxi/admin/settings/business/customization" },
          { label: "Logo Management", path: "/taxi/admin/settings/business/logos" },
          // Payments, SMS, email and Admin Accounts live only in Master, not in this menu.
        ],
      },
    ],
  },
];
