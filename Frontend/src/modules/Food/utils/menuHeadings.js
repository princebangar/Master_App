/**
 * Hungryman-style sidebar structure: heading, buttons, sub-buttons.
 *
 * The menu files keep one section per module (permissions and routing read them as they are). This splits that section
 * into headings just before the sidebar draws it. Items are matched by label; "" means no heading (the top buttons).
 * Anything not listed goes under the module's last heading, so a new menu item can never disappear.
 */
const HEADINGS = {
  "FOOD DELIVERY": [
    ["", ["Dashboard", "Live Operations"]],
    ["ORDER MANAGEMENT", ["Orders"]],
    ["FOOD MANAGEMENT", ["Menu & Food"]],
    ["RESTAURANT MANAGEMENT", ["Restaurants", "Zones & Pricing"]],
    ["DELIVERYMAN MANAGEMENT", ["Delivery Partners"]],
    ["CUSTOMER MANAGEMENT", ["Customers"]],
    ["TRANSACTION MANAGEMENT", ["Payments", "Finance & Settlements"]],
    ["PROMOTIONS MANAGEMENT", ["Marketing & Promotions"]],
    ["REPORT MANAGEMENT", ["Reports & Analytics"]],
    ["HELP & SUPPORT", ["Help & Support", "Notifications"]],
    ["SYSTEM SETTINGS", ["CMS Pages", "Settings & Configuration"]],
  ],
  "QUICK COMMERCE": [
    ["", ["Dashboard", "Live Operations"]],
    ["ORDER MANAGEMENT", ["Order Management"]],
    ["SELLER MANAGEMENT", ["Seller Management"]],
    ["PRODUCT MANAGEMENT", ["Product Management", "Inventory Management"]],
    ["DELIVERYMAN MANAGEMENT", ["Delivery Management"]],
    ["CUSTOMER MANAGEMENT", ["Customer Management"]],
    ["TRANSACTION MANAGEMENT", ["Payments & Refunds", "Finance & Settlements"]],
    ["PROMOTIONS MANAGEMENT", ["Marketing & Promotions"]],
    ["REPORT MANAGEMENT", ["Reports & Analytics"]],
    ["SYSTEM SETTINGS", ["Support & Settings"]],
  ],
  "SERVICE PROVIDER": [
    ["", ["Dashboard"]],
    ["BOOKING MANAGEMENT", ["Bookings"]],
    ["WORKER MANAGEMENT", ["Workers"]],
    ["CUSTOMER MANAGEMENT", ["Customers"]],
    ["SERVICE MANAGEMENT", ["Service Category", "Services", "Zones"]],
    ["TRANSACTION MANAGEMENT", ["Payouts", "Finance"]],
    ["REPORT MANAGEMENT", ["Reports"]],
    ["HELP & SUPPORT", ["Support Tickets", "Reviews", "Notifications"]],
    ["SYSTEM SETTINGS", ["Settings"]],
  ],
  MASTER: [
    ["HELP & SUPPORT", ["Help & Support"]],
    ["PAGES & CONTENT", ["CMS - Pages"]],
    ["USER MANAGEMENT", ["Customers", "Partners"]],
    ["TRANSACTION MANAGEMENT", ["Finance"]],
    ["PROMOTIONS MANAGEMENT", ["Offers & Referral"]],
    ["NOTIFICATIONS", ["Notifications"]],
    ["SYSTEM SETTINGS", []],
  ],
}

export function withHeadings(menu) {
  return menu.flatMap((node) => {
    const plan = node.type === "section" ? HEADINGS[node.label] : null
    if (!plan) return [node]
    const listed = new Set(plan.flatMap(([, labels]) => labels))
    return plan.flatMap(([heading, labels], index) => {
      const items = labels.flatMap((label) => node.items.filter((item) => item.label === label))
      if (index === plan.length - 1) items.push(...node.items.filter((item) => !listed.has(item.label)))
      if (!items.length) return []
      return heading ? [{ type: "section", label: heading, items }] : items
    })
  })
}
