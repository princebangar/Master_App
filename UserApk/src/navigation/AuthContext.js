import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { closeAuthScreens, navigationRef } from './ref';
import { loadSession, setOnSessionLost } from '../api/client';
import { fetchMe, logout } from '../api/auth';
import { dropCache } from '../hooks/useAsync';
const AuthCtx = createContext({
  user: null,
  requireAuth: () => {},
  completeLogin: () => {},
  signOut: () => {},
  updateUser: () => {},
  cancelPending: () => {},
});
/** The signed-in customer. Tokens are kept on the device and restored at launch; the server is the source of truth for the profile. */
export function AuthProvider({ children, initialUser = null }) {
  const [user, setUser] = useState(initialUser);
  const pending = useRef(null);

  // Restore a saved session at launch; an expired one simply leaves the app in guest mode.
  useEffect(() => {
    let alive = true;
    (async () => {
      const sess = await loadSession();
      if (!sess) return;
      try {
        const me = await fetchMe();
        // the same profile again must not look like a new user: every provider below reloads its data when the user changes
        if (alive && me?.user) setUser(cur => (cur && JSON.stringify(cur) === JSON.stringify(me.user) ? cur : me.user));
      } catch (_) {
        /* offline or expired: stay a guest, the client clears a dead session itself */
      }
    })();
    setOnSessionLost(() => setUser(null));
    return () => {
      alive = false;
      setOnSessionLost(() => {});
    };
  }, []);

  const requireAuth = useCallback(
    action => {
      if (user) return action();
      pending.current = action;
      navigationRef.navigate('Login');
    },
    [user],
  );
  const completeLogin = useCallback(u => {
    dropCache(); // nothing cached for another account may show
    setUser(u);
    const run = pending.current;
    pending.current = null;
    closeAuthScreens();
    if (run) setTimeout(run, 0);
  }, []);
  const signOut = useCallback(() => {
    dropCache();
    logout(); // revokes the refresh token on the server; the device forgets it either way
    setUser(null);
    pending.current = null;
    if (navigationRef.isReady()) {
      navigationRef.reset({ index: 0, routes: [{ name: 'Tabs', params: { screen: 'Home' } }] });
    }
  }, []);
  const updateUser = useCallback(patch => setUser(u => ({ ...u, ...patch })), []);
  /** Drops the action that was waiting for a login (the guest closed the Login screen). */
  const cancelPending = useCallback(() => {
    pending.current = null;
  }, []);
  const value = useMemo(
    () => ({ user, requireAuth, completeLogin, signOut, updateUser, cancelPending }),
    [user, requireAuth, completeLogin, signOut, updateUser, cancelPending],
  );
  return <AuthCtx.Provider value={value}>{children}</AuthCtx.Provider>;
}
export const useAuth = () => useContext(AuthCtx);
