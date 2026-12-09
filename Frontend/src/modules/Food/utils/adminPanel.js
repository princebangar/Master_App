/**
 * Which admin panel is open: food (restaurants) or quick-commerce (stores). They render the same screens; the API calls of
 * quick-commerce are rewritten from /food to /qc (services/api/axios.js).
 */
export const adminPanelOf = (pathname = typeof window !== "undefined" ? window.location.pathname : "") => {
  if (pathname.startsWith("/admin/quick-commerce")) return { base: "/admin/quick-commerce", vertical: "qc", pharmacyOnly: false }
  return { base: "/admin/food", vertical: "food", pharmacyOnly: false }
}
