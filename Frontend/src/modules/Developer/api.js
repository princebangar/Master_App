import { useSyncExternalStore } from "react"
import axios from "axios"
import apiClient from "@/services/api/axios"

/**
 * The developer panel's own API client and session. Kept apart from the shared apiClient on purpose: the developer
 * token has its own storage keys and its own refresh route, and signing in or out here never touches an admin,
 * restaurant or customer session in the same browser.
 */

const ACCESS = "developer_accessToken"
const REFRESH = "developer_refreshToken"
const USER = "developer_user"

const baseURL = `${apiClient.defaults.baseURL || "/api/v1"}/developer`
const http = axios.create({ baseURL, timeout: 30000 })

const read = (key) => {
  try { return localStorage.getItem(key) || "" } catch { return "" }
}

const listeners = new Set()
const emit = () => listeners.forEach((fn) => fn())
const subscribe = (fn) => {
  listeners.add(fn)
  window.addEventListener("storage", fn) // signed out in another tab
  return () => {
    listeners.delete(fn)
    window.removeEventListener("storage", fn)
  }
}

/** True while this browser holds a developer session; re-renders on sign-in and sign-out. */
export const useSignedIn = () => useSyncExternalStore(subscribe, () => Boolean(read(REFRESH)))

export const storedUser = () => {
  try { return JSON.parse(read(USER) || "null") } catch { return null }
}

const saveSession = ({ accessToken, refreshToken, user }) => {
  localStorage.setItem(ACCESS, accessToken)
  localStorage.setItem(REFRESH, refreshToken)
  localStorage.setItem(USER, JSON.stringify(user || null))
  emit()
}

const clearSession = () => {
  try {
    ;[ACCESS, REFRESH, USER].forEach((k) => localStorage.removeItem(k))
  } catch { /* storage unavailable */ }
  emit()
}

/** The server looked at the session and said no (not a network or server fault). */
const refused = (err) => [400, 401, 403].includes(err?.response?.status)

let refreshing = null
const refreshAccess = () => {
  refreshing ||= http
    .post("/auth/refresh", { refreshToken: read(REFRESH) })
    .then((res) => localStorage.setItem(ACCESS, res.data.data.accessToken))
    .finally(() => { refreshing = null })
  return refreshing
}

http.interceptors.request.use((config) => {
  const token = read(ACCESS)
  if (token && !config.url.startsWith("/auth/")) config.headers.Authorization = `Bearer ${token}`
  return config
})

http.interceptors.response.use(undefined, async (error) => {
  const { config, response } = error
  if (!config || config.url.startsWith("/auth/")) throw error
  if (response?.status === 403) clearSession() // developer access was removed
  if (response?.status !== 401) throw error
  if (config.retried) {
    clearSession()
    throw error
  }
  try {
    await refreshAccess()
  } catch (err) {
    if (refused(err)) clearSession()
    throw err
  }
  return http({ ...config, retried: true })
})

const data = (res) => res.data?.data

export const developerAPI = {
  login: async (email, password) => saveSession(data(await http.post("/auth/login", { email, password }))),
  logout: async () => {
    const refreshToken = read(REFRESH)
    clearSession()
    await http.post("/auth/logout", { refreshToken }).catch(() => {}) // signed out here even if the server is unreachable
  },
  me: async () => data(await http.get("/me")),
  overview: async () => data(await http.get("/overview")),
  getFeatureFlags: async () => data(await http.get("/feature-flags")),
  updateFeatureFlags: async (patch) => data(await http.patch("/feature-flags", patch)),
  accounts: async () => data(await http.get("/accounts")),
  appKeys: async () => data(await http.get("/apps")),
  saveAppKeys: async (app, body) => data(await http.put(`/apps/${app}`, body)),
  appKeyHistory: async (app) => data(await http.get(`/apps/${app}/history`)),
  imageStorage: async () => data(await http.get("/image-storage")),
  setImageStorage: async (provider) => data(await http.put("/image-storage", { provider })),
  testImageStorage: async () => data(await http.post("/image-storage/test")),
}

/** Environment & Keys. These give the whole response, which is what the page reads. */
export const developerEnvAPI = {
  getEnvSettings: () => http.get("/env"),
  updateEnvSettings: (data) => http.put("/env", data),
  getServerEnv: (reveal = false) => http.get("/env/server", { params: reveal ? { reveal: 1 } : {} }),
  updateServerEnv: (data) => http.put("/env/server", data),
  reloadServers: () => http.post("/env/reload"),
}

export const errText = (err, fallback) => err?.response?.data?.message || err?.message || fallback
