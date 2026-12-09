import { useEffect } from "react"
import "./adminTheme.css"

/*
 * Turns on the Aodo admin theme (adminTheme.css) while an admin layout is mounted. The class goes on <body> so
 * dialogs and popovers rendered in portals get the theme too, and the customer site keeps its own look.
 * Food, Taxi and Service admin each have their own layout; a count keeps the class on while any of them is open.
 */
let mounted = 0

export function useAdminTheme() {
  useEffect(() => {
    mounted += 1
    document.body.classList.add("aodo-admin")
    document.documentElement.classList.add("admin-compact")
    return () => {
      mounted -= 1
      if (mounted === 0) {
        document.body.classList.remove("aodo-admin")
        document.documentElement.classList.remove("admin-compact")
      }
    }
  }, [])
}
