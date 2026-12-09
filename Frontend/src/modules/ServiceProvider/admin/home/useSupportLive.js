import { useEffect, useRef, useState } from "react"
import io from "socket.io-client"
import { API_BASE_URL } from "@food/api/config"
import { getModuleToken } from "@food/utils/auth"

/*
 * Live support tickets for the services admin. The server puts a signed-in admin who may read `sv_support` into the
 * `admin:sv_support` room by itself (from the token), and announces every new ticket, message, status, priority and
 * assignment as `sv_support:ticket` = { kind: 'created' | 'message' | 'updated', ticket, message? }.
 *
 * Returns { connected }. While it is false the screen keeps a slow refresh, so a dropped connection costs freshness, never correctness.
 */
const originOf = () => {
  try {
    if (!API_BASE_URL) return ""
    return new URL(API_BASE_URL, typeof window !== "undefined" ? window.location.origin : undefined).origin
  } catch {
    return ""
  }
}

export default function useSupportLive(onEvent) {
  const ref = useRef(onEvent)
  const [connected, setConnected] = useState(false)
  useEffect(() => { ref.current = onEvent }, [onEvent])
  useEffect(() => {
    const origin = originOf()
    const token = getModuleToken("admin")
    if (!origin || !token) return undefined
    const socket = io(origin, { auth: { token }, transports: ["websocket", "polling"], reconnection: true, reconnectionDelay: 2000, reconnectionDelayMax: 15000, timeout: 20000 })
    socket.on("connect", () => setConnected(true))
    socket.on("disconnect", () => setConnected(false))
    socket.on("connect_error", () => setConnected(false))
    socket.on("sv_support:ticket", (payload) => { try { ref.current?.(payload || {}) } catch { /* the screen's own problem */ } })
    return () => { socket.removeAllListeners(); socket.disconnect(); setConnected(false) }
  }, [])
  return { connected }
}
