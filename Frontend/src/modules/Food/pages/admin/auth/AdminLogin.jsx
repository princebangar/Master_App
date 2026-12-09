import { useState, useEffect, useRef } from "react"
import { useNavigate, useLocation } from "react-router-dom"
import { toast } from "sonner"
import { adminAPI } from "@food/api"
import { setAuthData } from "@food/utils/auth"
import { loadBusinessSettings, getCachedSettings, normalizeCompanyName } from "@food/utils/businessSettings"
import { useSettings } from "../../../../Taxi/shared/context/SettingsContext"
import { Button } from "@food/components/ui/button"
import { Input } from "@food/components/ui/input"
import { Label } from "@food/components/ui/label"
import { Eye, EyeOff, Loader2 } from "lucide-react"
import AdminAuthShell, { AUTH_INPUT, AUTH_LABEL, AUTH_BUTTON, AUTH_EYE } from "./AdminAuthShell"
import quickSpicyLogo from "@food/assets/super-app-logo.png"
const debugLog = (...args) => {}
const debugWarn = (...args) => {}
const debugError = (...args) => {}

export default function AdminLogin() {
  const navigate = useNavigate()
  const location = useLocation()
  const { activeLogo, settings: taxiSettings } = useSettings() || {}
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [showPassword, setShowPassword] = useState(false)
  const [isLoading, setIsLoading] = useState(false)
  // Errors are shown as a top-right toast instead of an inline banner
  const setError = (message) => {
    if (message) toast.error(message, { position: "top-right" })
  }
  const [businessLogo, setBusinessLogo] = useState(() => getCachedSettings()?.logo?.url || null)
  const [companyName, setCompanyName] = useState(() => getCachedSettings()?.companyName || "Aodo")
  const submittingRef = useRef(false)

  const resolvedLogo = activeLogo ||
    taxiSettings?.customization?.logos?.admin ||
    taxiSettings?.logos?.admin ||
    taxiSettings?.customization?.logos?.landing ||
    taxiSettings?.logos?.landing ||
    taxiSettings?.general?.logo ||
    businessLogo;

  useEffect(() => {
    const message = location.state?.message
    if (message) {
      toast.success(message, { position: "top-right" })
      window.history.replaceState({}, document.title, location.pathname)
    }
  }, [location.state?.message, location.pathname])

  // Fetch business settings logo on mount
  useEffect(() => {
    const fetchLogo = async () => {
      try {
        const settings = await loadBusinessSettings()
        if (settings?.logo?.url) {
          setBusinessLogo(settings.logo.url)
        }
        if (settings?.companyName) {
          setCompanyName(normalizeCompanyName(settings.companyName))
        }
      } catch (error) {
        debugWarn("Failed to load business settings logo:", error)
      }
    }
    fetchLogo()

    // Listen for business settings updates
    const handleSettingsUpdate = async () => {
      const settings = await loadBusinessSettings();
      if (settings?.logo?.url) {
        setBusinessLogo(settings.logo.url);
      }
      if (settings?.companyName) {
        setCompanyName(normalizeCompanyName(settings.companyName));
      }
    };
    window.addEventListener('businessSettingsUpdated', handleSettingsUpdate);
    return () => window.removeEventListener('businessSettingsUpdated', handleSettingsUpdate);
  }, [])

  const handleSubmit = async (e) => {
    e.preventDefault()
    setError("")
    if (submittingRef.current) return

    const trimmedEmail = email.trim()
    if (!trimmedEmail) {
      setError("Email is required")
      return
    }
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
    if (!emailRegex.test(trimmedEmail)) {
      setError("Please enter a valid email address")
      return
    }
    if (!password) {
      setError("Password is required")
      return
    }
    if (password.length < 6) {
      setError("Password must be at least 6 characters")
      return
    }

    submittingRef.current = true
    setIsLoading(true)

    try {
      const response = await adminAPI.login(trimmedEmail, password)
      const data = response?.data?.data || response?.data || {}

      const accessToken = data.accessToken
      const adminUser = data.user || data.admin
      const refreshToken = data.refreshToken ?? null

      if (!accessToken || !adminUser) {
        throw new Error("Invalid response from server")
      }
      if (!refreshToken) {
        throw new Error("Invalid response from server: missing refresh token")
      }
      setAuthData("admin", accessToken, adminUser, refreshToken)
      toast.success("Login successful")
      navigate("/admin/food", { replace: true })
    } catch (err) {
      const message =
        err?.response?.data?.message ||
        err?.response?.data?.error ||
        err?.message ||
        "Login failed. Please check your credentials."
      setError(message)
    } finally {
      setIsLoading(false)
      submittingRef.current = false
    }
  }

  const name = companyName || "Aodo"
  const logo = resolvedLogo || quickSpicyLogo

  return (
    <AdminAuthShell logo={logo} name={name}>
      <h2 className="text-2xl font-semibold tracking-tight">Sign in</h2>
      <p className="mt-2 text-sm text-neutral-500">Use your admin email and password</p>

      <form onSubmit={handleSubmit} className="mt-8 space-y-5" noValidate>
        <div className="space-y-2">
          <Label htmlFor="email" className={AUTH_LABEL}>Email</Label>
          <Input
            id="email"
            type="email"
            placeholder="admin@company.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            disabled={isLoading}
            autoComplete="off"
            required
            className={AUTH_INPUT}
          />
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <Label htmlFor="password" className={AUTH_LABEL}>Password</Label>
            <button
              type="button"
              onClick={() => navigate("/admin/forgot-password")}
              className="text-sm text-neutral-500 transition-colors hover:text-[#c2410c] disabled:opacity-50"
              disabled={isLoading}
            >
              Forgot password?
            </button>
          </div>
          <div className="relative">
            <Input
              id="password"
              type={showPassword ? "text" : "password"}
              placeholder="Password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              disabled={isLoading}
              autoComplete="new-password"
              required
              className={`${AUTH_INPUT} pr-11`}
            />
            <button
              type="button"
              onClick={() => setShowPassword(!showPassword)}
              aria-label={showPassword ? "Hide password" : "Show password"}
              className={AUTH_EYE}
              disabled={isLoading}
            >
              {showPassword ? <EyeOff className="h-4 w-4" strokeWidth={1.5} /> : <Eye className="h-4 w-4" strokeWidth={1.5} />}
            </button>
          </div>
        </div>

        <Button type="submit" className={`mt-2 ${AUTH_BUTTON}`} disabled={isLoading}>
          {isLoading && <Loader2 className="mr-2 h-4 w-4 animate-spin" strokeWidth={1.5} />}
          {isLoading ? "Signing in" : "Sign in"}
        </Button>
      </form>
    </AdminAuthShell>
  )
}
