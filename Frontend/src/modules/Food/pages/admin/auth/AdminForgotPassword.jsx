import { useState, useRef, useEffect } from "react"
import { useNavigate } from "react-router-dom"
import { toast } from "sonner"
import { Button } from "@food/components/ui/button"
import { Input } from "@food/components/ui/input"
import { Label } from "@food/components/ui/label"
import { ArrowLeft, Eye, EyeOff, Loader2 } from "lucide-react"
import AdminAuthShell, { AUTH_INPUT, AUTH_LABEL, AUTH_BUTTON, AUTH_EYE } from "./AdminAuthShell"
import brandLogo from "@food/assets/super-app-logo.png"
import { adminAPI } from "@food/api"
import { useCompanyName } from "@food/hooks/useCompanyName"
import { loadBusinessSettings, getCachedSettings, normalizeCompanyName } from "@food/utils/businessSettings"
import { useSettings } from "../../../../Taxi/shared/context/SettingsContext"

export default function AdminForgotPassword() {
  const companyName = useCompanyName()
  const navigate = useNavigate()
  const { activeLogo, settings: taxiSettings } = useSettings() || {}
  const [step, setStep] = useState(1) // 1: email, 2: OTP, 3: new password
  const [email, setEmail] = useState("")
  const [otp, setOtp] = useState(["", "", "", "", "", ""])
  const [newPassword, setNewPassword] = useState("")
  const [confirmPassword, setConfirmPassword] = useState("")
  const [showPassword, setShowPassword] = useState(false)
  const [showConfirmPassword, setShowConfirmPassword] = useState(false)
  const [isLoading, setIsLoading] = useState(false)
  // Errors are shown as a top-right toast instead of an inline banner
  const setError = (message) => {
    if (message) toast.error(message, { position: "top-right" })
  }
  const [resendTimer, setResendTimer] = useState(0)
  const [businessLogo, setBusinessLogo] = useState(() => getCachedSettings()?.logo?.url || null)
  const inputRefs = useRef(Array(6).fill(null).map(() => null))

  const resolvedLogo = activeLogo ||
    taxiSettings?.customization?.logos?.admin ||
    taxiSettings?.logos?.admin ||
    taxiSettings?.customization?.logos?.landing ||
    taxiSettings?.logos?.landing ||
    taxiSettings?.general?.logo ||
    businessLogo;

  // Fetch business settings logo on mount
  useEffect(() => {
    const fetchLogo = async () => {
      try {
        const settings = await loadBusinessSettings()
        if (settings?.logo?.url) {
          setBusinessLogo(settings.logo.url)
        }
      } catch (error) {
        // Silently fail
      }
    }
    fetchLogo()

    // Listen for business settings updates
    const handleSettingsUpdate = async () => {
      const settings = await loadBusinessSettings();
      if (settings?.logo?.url) {
        setBusinessLogo(settings.logo.url);
      }
    };
    window.addEventListener('businessSettingsUpdated', handleSettingsUpdate);
    return () => window.removeEventListener('businessSettingsUpdated', handleSettingsUpdate);
  }, [])

  const handleEmailSubmit = async (e) => {
    e.preventDefault()
    setError("")

    const trimmedEmail = email.trim().toLowerCase()
    if (!trimmedEmail) {
      setError("Email is required")
      return
    }

    setIsLoading(true)
    try {
      await adminAPI.requestForgotPasswordOtp(trimmedEmail)
      setEmail(trimmedEmail)
      toast.success(`Verification code sent to ${trimmedEmail}`)
      setStep(2)
      setResendTimer(60)
      const timer = setInterval(() => {
        setResendTimer((prev) => {
          if (prev <= 1) {
            clearInterval(timer)
            return 0
          }
          return prev - 1
        })
      }, 1000)
    } catch (err) {
      const message =
        err?.response?.data?.message ||
        err?.response?.data?.error ||
        err?.message ||
        "This email is not registered as an admin account or something went wrong."
      setError(message)
    } finally {
      setIsLoading(false)
    }
  }

  const handleOtpChange = (index, value) => {
    if (!/^\d*$/.test(value)) return

    const newOtp = [...otp]
    newOtp[index] = value.slice(-1)
    setOtp(newOtp)

    if (value && index < 5) {
      inputRefs.current[index + 1]?.focus()
    }
  }

  const handleOtpKeyDown = (index, e) => {
    if (e.key === "Backspace" && !otp[index] && index > 0) {
      inputRefs.current[index - 1]?.focus()
    }
  }

  const handleOtpPaste = (e) => {
    e.preventDefault()
    const pastedData = e.clipboardData.getData("text")
    const digits = pastedData.replace(/\D/g, "").slice(0, 6).split("")
    const newOtp = [...otp]
    digits.forEach((digit, i) => {
      if (i < 6) {
        newOtp[i] = digit
      }
    })
    setOtp(newOtp)
    if (digits.length === 6) {
      inputRefs.current[5]?.focus()
    } else {
      inputRefs.current[digits.length]?.focus()
    }
  }

  const handleOtpSubmit = (e) => {
    e.preventDefault()
    setError("")

    const otpCode = otp.join("")
    if (otpCode.length !== 6) {
      setError("Please enter the complete 6-digit OTP")
      return
    }
    toast.info("Code entered. Now set your new password.")
    setStep(3)
  }

  const handleResendOtp = async () => {
    if (resendTimer > 0) return

    setIsLoading(true)
    setError("")
    try {
      await adminAPI.requestForgotPasswordOtp(email)
      toast.success("A new verification code has been sent")
      setResendTimer(60)
      const timer = setInterval(() => {
        setResendTimer((prev) => {
          if (prev <= 1) {
            clearInterval(timer)
            return 0
          }
          return prev - 1
        })
      }, 1000)
    } catch (err) {
      const message =
        err?.response?.data?.message ||
        err?.response?.data?.error ||
        err?.message ||
        "Failed to resend OTP. Please try again."
      setError(message)
    } finally {
      setIsLoading(false)
    }
  }

  const handlePasswordSubmit = async (e) => {
    e.preventDefault()
    setError("")

    if (!newPassword || !confirmPassword) {
      setError("Please fill in all fields")
      return
    }

    if (newPassword.length < 6) {
      setError("Password must be at least 6 characters long")
      return
    }

    if (newPassword !== confirmPassword) {
      setError("Passwords do not match")
      return
    }

    setIsLoading(true)
    try {
      await adminAPI.resetPasswordWithOtp(email, otp.join(""), newPassword)

      navigate("/admin/login", {
        state: { message: "Password reset successfully. Please login with your new password." },
      })
    } catch (err) {
      const message =
        err?.response?.data?.message ||
        err?.response?.data?.error ||
        err?.message ||
        "Failed to reset password. Please try again."
      setError(message)
    } finally {
      setIsLoading(false)
    }
  }

  const logoSrc = resolvedLogo || brandLogo
  const name = companyName || "Aodo"
  const titles = ["Reset your password", "Check your email", "Set a new password"]
  const subtitles = [
    "Enter your admin email and we will send a 6-digit code",
    `Enter the 6-digit code sent to ${email}`,
    "Use at least 6 characters you have not used before",
  ]
  const spin = isLoading && <Loader2 className="mr-2 h-4 w-4 animate-spin" strokeWidth={1.5} />

  return (
    <AdminAuthShell logo={logoSrc} name={name}>
      <button
        type="button"
        onClick={() => (step === 2 ? setStep(1) : navigate("/admin/login"))}
        className="mb-8 inline-flex items-center gap-2 text-sm text-neutral-500 transition-colors hover:text-neutral-900 disabled:opacity-50"
        disabled={isLoading}
      >
        <ArrowLeft className="h-4 w-4" strokeWidth={1.5} />
        {step === 2 ? "Change email" : "Back to sign in"}
      </button>

      <p className="font-mono text-xs text-neutral-400 tabular-nums">Step {step} of 3</p>
      <h2 className="mt-2 text-2xl font-semibold tracking-tight">{titles[step - 1]}</h2>
      <p className="mt-2 break-words text-sm text-neutral-500">{subtitles[step - 1]}</p>

      {step === 1 && (
        <form onSubmit={handleEmailSubmit} className="mt-8 space-y-5" noValidate>
          <div className="space-y-2">
            <Label htmlFor="email" className={AUTH_LABEL}>Email</Label>
            <Input
              id="email"
              type="email"
              placeholder="admin@company.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              disabled={isLoading}
              autoComplete="email"
              required
              className={AUTH_INPUT}
            />
          </div>
          <Button type="submit" className={AUTH_BUTTON} disabled={isLoading}>
            {spin}
            {isLoading ? "Sending code" : "Send code"}
          </Button>
        </form>
      )}

      {step === 2 && (
        <form onSubmit={handleOtpSubmit} className="mt-8 space-y-5" noValidate>
          <div className="space-y-2">
            <Label className={`block ${AUTH_LABEL}`}>Verification code</Label>
            <div className="grid grid-cols-6 gap-2">
              {otp.map((digit, index) => (
                <Input
                  key={index}
                  ref={(el) => {
                    if (inputRefs.current) {
                      inputRefs.current[index] = el
                    }
                  }}
                  type="text"
                  inputMode="numeric"
                  autoComplete={index === 0 ? "one-time-code" : "off"}
                  maxLength={1}
                  value={digit}
                  onChange={(e) => handleOtpChange(index, e.target.value)}
                  onKeyDown={(e) => handleOtpKeyDown(index, e)}
                  onPaste={index === 0 ? handleOtpPaste : undefined}
                  aria-label={`Digit ${index + 1}`}
                  className="h-12 w-full min-w-0 rounded-lg border-neutral-300 bg-white px-0 text-center font-mono text-lg text-neutral-900 shadow-none focus-visible:border-neutral-500 focus-visible:ring-2 focus-visible:ring-[#c2410c]/20"
                  disabled={isLoading}
                />
              ))}
            </div>
          </div>

          <Button type="submit" className={AUTH_BUTTON} disabled={isLoading}>
            Continue
          </Button>

          <p className="text-center text-sm text-neutral-500">
            No code?{" "}
            <button
              type="button"
              onClick={handleResendOtp}
              disabled={resendTimer > 0 || isLoading}
              className="text-neutral-900 underline-offset-4 hover:underline disabled:text-neutral-400 disabled:no-underline"
            >
              {resendTimer > 0 ? <span className="font-mono tabular-nums">Resend in {resendTimer}s</span> : "Send it again"}
            </button>
          </p>
        </form>
      )}

      {step === 3 && (
        <form onSubmit={handlePasswordSubmit} className="mt-8 space-y-5" noValidate>
          <div className="space-y-2">
            <Label htmlFor="newPassword" className={AUTH_LABEL}>New password</Label>
            <div className="relative">
              <Input
                id="newPassword"
                type={showPassword ? "text" : "password"}
                placeholder="At least 6 characters"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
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

          <div className="space-y-2">
            <Label htmlFor="confirmPassword" className={AUTH_LABEL}>Confirm password</Label>
            <div className="relative">
              <Input
                id="confirmPassword"
                type={showConfirmPassword ? "text" : "password"}
                placeholder="Same password again"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                disabled={isLoading}
                autoComplete="new-password"
                required
                className={`${AUTH_INPUT} pr-11`}
              />
              <button
                type="button"
                onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                aria-label={showConfirmPassword ? "Hide password" : "Show password"}
                className={AUTH_EYE}
                disabled={isLoading}
              >
                {showConfirmPassword ? <EyeOff className="h-4 w-4" strokeWidth={1.5} /> : <Eye className="h-4 w-4" strokeWidth={1.5} />}
              </button>
            </div>
          </div>

          <Button type="submit" className={AUTH_BUTTON} disabled={isLoading}>
            {spin}
            {isLoading ? "Saving" : "Save new password"}
          </Button>
        </form>
      )}
    </AdminAuthShell>
  )
}
