import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { adminAPI } from "@food/api";
import { dispatchAdminNotificationsUpdated } from "@food/hooks/useAdminNotifications";
import { webPushConfig } from "@/config/runtimeEnv";

const TOKEN_KEY = "fcm_web_registered_token_admin";

const readConfig = webPushConfig;

const isPushPossible = () => {
  if (typeof window === "undefined") return false;
  if (typeof Notification === "undefined" || !("serviceWorker" in navigator)) return false;
  const { firebaseConfig, vapidKey } = readConfig();
  return Boolean(vapidKey) && Object.values(firebaseConfig).every(Boolean);
};

/**
 * Admin web push. Never prompts on its own: `status === "prompt"` means the navbar should offer an
 * "Enable notifications" button that calls `enable()`. When permission is already granted the token is
 * fetched silently and sent to the backend. All failures are silent (push is optional).
 * Call only while the admin is signed in.
 */
export default function useAdminPush() {
  const supported = isPushPossible();
  const [status, setStatus] = useState(() =>
    supported ? (Notification.permission === "default" ? "prompt" : Notification.permission) : "unsupported",
  );
  const unsubRef = useRef(null);
  const busyRef = useRef(false);

  const register = useCallback(async () => {
    if (!isPushPossible() || Notification.permission !== "granted") return;
    if (busyRef.current) return;
    busyRef.current = true;
    try {
      const { firebaseConfig, vapidKey } = readConfig();
      const [{ getApps, initializeApp }, { getMessaging, getToken, isSupported, onMessage }] = await Promise.all([
        import("firebase/app"),
        import("firebase/messaging"),
      ]);
      if (!(await isSupported().catch(() => false))) return;
      const app = getApps()[0] || initializeApp(firebaseConfig);
      const registration = await navigator.serviceWorker.register("/firebase-messaging-sw.js");
      const messaging = getMessaging(app);
      const token = String(
        (await getToken(messaging, { vapidKey, serviceWorkerRegistration: registration })) || "",
      ).trim();
      if (token.length < 20) return;

      if (localStorage.getItem(TOKEN_KEY) !== token || !sessionStorage.getItem("admin_push_synced")) {
        await adminAPI.saveAdminPushToken(token);
        localStorage.setItem(TOKEN_KEY, token);
        try { sessionStorage.setItem("admin_push_synced", "1"); } catch { /* ignore */ }
      }

      if (!unsubRef.current) {
        unsubRef.current = onMessage(messaging, (payload) => {
          const title = payload?.notification?.title || payload?.data?.title || "New request";
          const body = payload?.notification?.body || payload?.data?.body || "";
          toast(title, { description: body || undefined });
          dispatchAdminNotificationsUpdated();
        });
      }
    } catch {
      // Push is optional.
    } finally {
      busyRef.current = false;
    }
  }, []);

  useEffect(() => {
    if (supported && Notification.permission === "granted") register();
    return () => {
      if (unsubRef.current) {
        try { unsubRef.current(); } catch { /* ignore */ }
        unsubRef.current = null;
      }
    };
  }, [supported, register]);

  const enable = useCallback(async () => {
    if (!supported) return;
    try {
      const permission = await Notification.requestPermission();
      setStatus(permission === "default" ? "prompt" : permission);
      if (permission === "granted") await register();
    } catch {
      // ignore
    }
  }, [supported, register]);

  return { status, enable };
}

/** Best-effort: drop this browser's token on logout. */
export async function removeAdminPushToken() {
  try {
    const token = localStorage.getItem(TOKEN_KEY);
    if (!token) return;
    await adminAPI.removeAdminPushToken(token);
    localStorage.removeItem(TOKEN_KEY);
    sessionStorage.removeItem("admin_push_synced");
  } catch {
    // ignore
  }
}
