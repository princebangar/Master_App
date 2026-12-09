import { useEffect, useState } from "react"
import { Link } from "react-router-dom"
import { getCachedSettings, loadBusinessSettings, normalizeCompanyName } from "@food/utils/businessSettings"
import fallbackLogo from "@food/assets/super-app-logo.png"

const shape = (s) => ({ name: s?.companyName ? normalizeCompanyName(s.companyName) : "Aodo", logo: s?.logo?.url || fallbackLogo })

/** Logo and company name at the left of an admin header. */
export default function AdminBrand({ to }) {
  const [brand, setBrand] = useState(() => shape(getCachedSettings()))
  useEffect(() => {
    let live = true
    Promise.resolve(loadBusinessSettings()).then((s) => { if (live && s) setBrand(shape(s)) }).catch(() => {})
    return () => { live = false }
  }, [])
  return (
    <Link to={to} className="flex min-w-0 items-center">
      <span className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-white">
        <img src={brand.logo} alt={brand.name} className="h-9 w-9 object-contain" />
      </span>
      <span className="ml-1 hidden max-w-40 truncate text-xl font-extrabold tracking-tight text-red-600 sm:block">{brand.name}</span>
    </Link>
  )
}
