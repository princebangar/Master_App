import { useEffect } from "react"
import { Navigate, Outlet, Route, Routes } from "react-router-dom"
import { useSignedIn } from "./api"
import DeveloperLayout from "./components/DeveloperLayout"
import Accounts from "./pages/Accounts"
import AppKeys from "./pages/AppKeys"
import Dashboard from "./pages/Dashboard"
import ImageStorage from "./pages/ImageStorage"
import FeatureFlags from "./pages/FeatureFlags"
import Keys from "./pages/Keys"
import Login from "./pages/Login"
import "./developer.css"

/**
 * The developer panel at /developer. Its own sign-in, layout and session; nothing in the admin panel links to it.
 * The server is the gate (core/developer): these route guards only decide which screen to draw.
 */
export default function DeveloperApp() {
  const signedIn = useSignedIn()

  useEffect(() => {
    const before = document.title
    document.title = "Developer Panel"
    document.documentElement.classList.add("developer-compact")
    return () => {
      document.title = before
      document.documentElement.classList.remove("developer-compact")
    }
  }, [])

  return (
    <Routes>
      <Route path="login" element={signedIn ? <Navigate to="/developer" replace /> : <Login />} />
      <Route element={signedIn ? <Outlet /> : <Navigate to="/developer/login" replace />}>
        <Route element={<DeveloperLayout />}>
          <Route index element={<Dashboard />} />
          <Route path="feature-flags" element={<FeatureFlags />} />
          <Route path="keys" element={<Keys />} />
          <Route path="app-keys" element={<AppKeys />} />
          <Route path="image-storage" element={<ImageStorage />} />
          <Route path="accounts" element={<Accounts />} />
        </Route>
      </Route>
      <Route path="*" element={<Navigate to="/developer" replace />} />
    </Routes>
  )
}
