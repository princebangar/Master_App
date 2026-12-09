import { useEffect, useState } from "react"
import { getCachedSettings, loadBusinessSettings, normalizeCompanyName } from "@food/utils/businessSettings"
import defaultLogo from "@food/assets/super-app-logo.png"
import { useSettings } from "../Taxi/shared/context/SettingsContext"

const shape = (s) => ({ name: s?.companyName ? normalizeCompanyName(s.companyName) : "Aodo", logo: s?.logo?.url || defaultLogo })

/** The platform's name and logo, as the admin panel shows them. */
export function useBrand() {
  const { activeLogo } = useSettings() || {} // the admin sidebar prefers this one, so the two panels show the same logo
  const [brand, setBrand] = useState(() => shape(getCachedSettings()))
  useEffect(() => {
    let live = true
    Promise.resolve(loadBusinessSettings()).then((s) => { if (live && s) setBrand(shape(s)) }).catch(() => {})
    return () => { live = false }
  }, [])
  return {
    ...brand,
    logo: activeLogo || brand.logo,
    onLogoError: (event) => { if (event.target.src !== defaultLogo) event.target.src = defaultLogo },
  }
}
